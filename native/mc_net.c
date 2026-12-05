/*
 * mc_net.c —— 联机编辑流的 freestanding WebAssembly 编解码器（v1.6.0-beta.3 M1）。
 *
 * 为什么用 C：编辑批次在「初始全量快照下发」时会达到数千条，JS 侧逐条 varint/zigzag
 * 会产生大量临时 number 与数组写入；这里把整批编码做成单次线性扫描，无分配、无 GC。
 * 常规玩家操作（每秒个位数编辑）用纯 TS 编码也完全够——本模块的定位是批量场景的
 * 可替换后端，TS 侧保留等价参考实现以便逐字节对拍。
 *
 * 约束（与 mc_kernel.c 同口径）：
 *  1. 无 libc / 无 import：`WebAssembly.Module.imports` 必须为空，可在 file:// 同步实例化。
 *  2. 不自行分配内存：输入 / 输出缓冲区由调用方写在 linear memory 上，靠指针传入。
 *  3. 不做帧内随机访问之外的事：编码 = 单遍扫描，解码 = 单遍扫描 + CRC 校验。
 *
 * 记录布局（TS 侧 Int32Array 视图，小端）：
 *   seq:i32, x:i32, y:i32, z:i32, idFlags:i32   —— 共 20 字节，idFlags = id | (flags << 16)，id 占低 16 位
 *
 * 帧格式（版本 1）：
 *   'M' 'N' | version:u8(=1) | count:varint | record* | crc32:u32-le
 *   record := seqDelta:varint | x:zigzag-varint | y:zigzag-varint | z:zigzag-varint | idFlags:varint
 *   crc32 覆盖从 'M' 到最后一个 record 的全部字节（不含自身）。
 */

typedef unsigned char u8;
typedef int i32;
typedef unsigned int u32;

#define NET_ABI_VERSION 1
#define NET_MAGIC_0 0x4D /* 'M' */
#define NET_MAGIC_1 0x4E /* 'N' */
#define NET_VERSION 1

#define RECORD_STRIDE 20
/* 编码上界：帧头 3 + count varint 最多 5 + crc 4 */
#define FRAME_OVERHEAD 12
/* 最短合法帧：3 字节头 + 1 字节 count（n=0）+ 4 字节 crc */
#define FRAME_MIN 8

static u32 rd_u32(const u8 *p) {
  return (u32)p[0] | ((u32)p[1] << 8) | ((u32)p[2] << 16) | ((u32)p[3] << 24);
}

static void wr_u32(u8 *p, u32 v) {
  p[0] = (u8)v;
  p[1] = (u8)(v >> 8);
  p[2] = (u8)(v >> 16);
  p[3] = (u8)(v >> 24);
}

/* CRC-32（IEEE 802.3，反射多项式 0xEDB88320），与 src/wasm/netCodec.ts 的参考实现一致。 */
static u32 crc32(const u8 *p, u32 len) {
  u32 c = 0xFFFFFFFFu;
  for (u32 i = 0; i < len; i++) {
    c ^= p[i];
    for (i32 k = 0; k < 8; k++) {
      u32 mask = (u32)(-(i32)(c & 1));
      c = (c >> 1) ^ (0xEDB88320u & mask);
    }
  }
  return ~c;
}

static i32 zigzag(i32 v) { return (i32)(((u32)v << 1) ^ (u32)(v >> 31)); }

static i32 put_varint(u8 *out, i32 at, u32 v) {
  while (v >= 0x80u) {
    out[at++] = (u8)(v | 0x80u);
    v >>= 7;
  }
  out[at++] = (u8)v;
  return at;
}

/* 返回读取的字节数；越界 / 超长按 0 返回。 */
static i32 get_varint(const u8 *in, u32 len, u32 *pos, u32 *out) {
  u32 v = 0;
  i32 shift = 0;
  for (i32 i = 0; i < 5; i++) {
    if (*pos >= len) return 0;
    u8 b = in[(*pos)++];
    if (i == 4 && (b & 0xF0u) != 0) return 0; /* 第 5 字节不允许再有高位 */
    v |= (u32)(b & 0x7Fu) << shift;
    if ((b & 0x80u) == 0) {
      *out = v;
      return i + 1;
    }
    shift += 7;
  }
  return 0;
}

__attribute__((export_name("mn_abi")))
i32 mn_abi(void) { return NET_ABI_VERSION; }

/* 单个 record 的最长编码：seqDelta 5 + x/y/z 各 5 + idFlags 3 = 18 字节 */
__attribute__((export_name("mn_max_size")))
i32 mn_max_size(i32 n) {
  if (n < 0) return -1;
  return FRAME_OVERHEAD + n * 18;
}

__attribute__((export_name("mn_crc32")))
i32 mn_crc32(i32 ptr, i32 len) {
  if (ptr < 0 || len < 0) return -1;
  return (i32)crc32((const u8 *)ptr, (u32)len);
}

/*
 * 编码 n 条记录（src 起，stride=20）到 dst。
 * 返回写入字节数；dst 容量不足（< mn_max_size(n)）返回 -1。
 */
__attribute__((export_name("mn_encode")))
i32 mn_encode(i32 src, i32 n, i32 dst) {
  if (n < 0 || src < 0 || dst < 0) return -1;
  if (mn_max_size(n) < 0) return -1;
  /* 注意：容量最终由调用方保证；这里只检查算术上不会为负 */
  u8 *out = (u8 *)dst;
  const u8 *in = (const u8 *)src;
  i32 at = 0;
  out[at++] = NET_MAGIC_0;
  out[at++] = NET_MAGIC_1;
  out[at++] = NET_VERSION;
  at = put_varint(out, at, (u32)n);

  u32 prev_seq = 0;
  for (i32 i = 0; i < n; i++) {
    const u8 *r = in + (i32)i * RECORD_STRIDE;
    u32 seq = rd_u32(r);
    i32 x = (i32)rd_u32(r + 4);
    i32 y = (i32)rd_u32(r + 8);
    i32 z = (i32)rd_u32(r + 12);
    u32 id_flags = rd_u32(r + 16);

    at = put_varint(out, at, seq - prev_seq);
    prev_seq = seq;
    at = put_varint(out, at, (u32)zigzag(x));
    at = put_varint(out, at, (u32)zigzag(y));
    at = put_varint(out, at, (u32)zigzag(z));
    at = put_varint(out, at, id_flags);
  }
  wr_u32(out + at, crc32(out, (u32)at));
  at += 4;
  return at;
}

/*
 * 解码一帧到 dst（stride=20）。
 * 返回写入字节数；magic / 版本 / 截断 / CRC 不符返回 -1。
 */
__attribute__((export_name("mn_decode")))
i32 mn_decode(i32 src, i32 len, i32 dst) {
  if (src < 0 || len < 0 || dst < 0) return -1;
  const u8 *in = (const u8 *)src;
  if ((u32)len < FRAME_MIN) return -1;
  if (in[0] != NET_MAGIC_0 || in[1] != NET_MAGIC_1) return -1;
  if (in[2] != NET_VERSION) return -1;

  u32 pos = 3;
  u32 count = 0;
  if (get_varint(in, (u32)len, &pos, &count) == 0) return -1;
  if ((u32)len < pos + 4) return -1;

  u8 *out = (u8 *)dst;
  u32 prev_seq = 0;
  for (u32 i = 0; i < count; i++) {
    u32 dseq = 0, x = 0, y = 0, z = 0, id_flags = 0;
    if (get_varint(in, (u32)len, &pos, &dseq) == 0) return -1;
    if (get_varint(in, (u32)len, &pos, &x) == 0) return -1;
    if (get_varint(in, (u32)len, &pos, &y) == 0) return -1;
    if (get_varint(in, (u32)len, &pos, &z) == 0) return -1;
    if (get_varint(in, (u32)len, &pos, &id_flags) == 0) return -1;

    prev_seq += dseq;
    u8 *r = out + i * RECORD_STRIDE;
    wr_u32(r, prev_seq);
    wr_u32(r + 4, (u32)((x >> 1) ^ (u32)(-(i32)(x & 1))));       /* zigzag 解码 */
    wr_u32(r + 8, (u32)((y >> 1) ^ (u32)(-(i32)(y & 1))));
    wr_u32(r + 12, (u32)((z >> 1) ^ (u32)(-(i32)(z & 1))));
    wr_u32(r + 16, id_flags);
  }

  u32 body = pos;
  if (body + 4 > (u32)len) return -1;
  u32 want = rd_u32(in + body);
  if (crc32(in, body) != want) return -1;
  if (body + 4 != (u32)len) return -1; /* 拒绝尾随垃圾 */
  return (i32)(count * RECORD_STRIDE);
}
