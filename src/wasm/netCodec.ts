/**
 * 联机编辑帧编解码（v1.6.0-beta.3 M1）——纯 TS 参考实现 + JS 回退后端。
 *
 * 与 `native/mc_net.c` 是同一套协议的两个实现：C 版编译成 WebAssembly 用于批量场景
 * （初始全量快照下发可达数千条编辑），TS 版是等价参考与无 wasm 环境下的回退。
 * 两者必须**逐字节相同**，金样帧由原生编译的 C 侧产出（见 test/net-codec.test.ts）。
 *
 * 帧格式（版本 1）：
 *   'M' 'N' | version:u8(=1) | count:varint | record* | crc32:u32-le
 *   record := seqDelta:varint | x:zigzag-varint | y:zigzag-varint | z:zigzag-varint | idFlags:varint
 *   crc32（IEEE 802.3，反射多项式 0xEDB88320）覆盖从 'M' 到最后一个 record 的全部字节。
 *
 * 记录缓冲区布局：Int32Array，stride = 20 字节 = 5 个 i32
 *   [seq, x, y, z, idFlags]，其中 idFlags = id(低16位) | (bit16 置位表示 system 瞬时写入，不入存档)。
 * 16 位 id 迁移：id 占 bit0~15，system 标志上移到 bit16，避免与 id 重叠。
 */

export const NET_CODEC_ABI = 1; // 字节格式未变（idFlags 仍是 varint u32），仅上层位语义从 bit8 上移到 bit16
export const NET_RECORD_STRIDE = 20;
export const NET_FRAME_MIN = 8;
/** 每帧固定开销上界：头 3 + count varint 最多 5 + crc 4 */
const FRAME_OVERHEAD = 12;
/** 单条记录编码上界：seqDelta 5 + 三个坐标各 5 + idFlags 3 */
const RECORD_MAX = 18;
/** 单条记录最小可能长度（5 个字段各占 1 字节 varint）：给解码时的 count 设上界用 */
const MIN_RECORD_BYTES = 5;

export function frameMaxBytes(n: number): number {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`非法记录数：${n}`);
  return FRAME_OVERHEAD + n * RECORD_MAX;
}

/** CRC-32（反射多项式），与 C 侧 `crc32()` 完全一致；返回无符号 32 位。 */
export function crc32Of(src: Uint8Array, len = src.length): number {
  let c = 0xffffffff;
  for (let i = 0; i < len; i++) {
    c ^= src[i];
    for (let k = 0; k < 8; k++) {
      const mask = -(c & 1);
      c = (c >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

const zigzag = (v: number): number => ((v << 1) ^ (v >> 31)) >>> 0;
const unzigzag = (v: number): number => ((v >>> 1) ^ -(v & 1)) | 0;

function putVarint(out: Uint8Array, at: number, v: number): number {
  let x = v >>> 0;
  while (x >= 0x80) {
    out[at++] = (x & 0x7f) | 0x80;
    x >>>= 7;
  }
  out[at++] = x;
  return at;
}

/** 越界 / 超长按 0 返回（与 C 侧一致）。 */
function getVarint(src: Uint8Array, len: number, pos: number[]): number {
  let v = 0;
  let shift = 0;
  for (let i = 0; i < 5; i++) {
    if (pos[0] >= len) return -1;
    const b = src[pos[0]++];
    if (i === 4 && (b & 0xf0) !== 0) return -1;
    v += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) return v;
    shift += 7;
  }
  return -1;
}

/**
 * 把 n 条记录编码进 dst。
 * @returns 写入字节数；dst 容量不足返回 -1（先算 `frameMaxBytes(n)`）
 */
export function encodeFrame(dst: Uint8Array, src: Int32Array, n: number): number {
  if (!Number.isInteger(n) || n < 0) return -1;
  if (dst.length < frameMaxBytes(n)) return -1;
  let at = 0;
  dst[at++] = 0x4d; /* 'M' */
  dst[at++] = 0x4e; /* 'N' */
  dst[at++] = NET_CODEC_ABI;
  at = putVarint(dst, at, n);

  let prevSeq = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 5;
    const seq = src[o];
    at = putVarint(dst, at, seq - prevSeq);
    prevSeq = seq;
    at = putVarint(dst, at, zigzag(src[o + 1]));
    at = putVarint(dst, at, zigzag(src[o + 2]));
    at = putVarint(dst, at, zigzag(src[o + 3]));
    at = putVarint(dst, at, src[o + 4] >>> 0);
  }
  const body = at;
  const crc = crc32Of(dst, body);
  dst[at++] = crc & 0xff;
  dst[at++] = (crc >>> 8) & 0xff;
  dst[at++] = (crc >>> 16) & 0xff;
  dst[at++] = (crc >>> 24) & 0xff;
  return at;
}

/**
 * 解码一帧。
 * @returns count×5 个 i32 的视图；magic / 版本 / 截断 / CRC / 尾随垃圾任一不符返回 null
 */
export function decodeFrame(src: Uint8Array): Int32Array | null {
  const len = src.length;
  if (len < NET_FRAME_MIN) return null;
  if (src[0] !== 0x4d || src[1] !== 0x4e) return null;
  if (src[2] !== NET_CODEC_ABI) return null;

  const pos = [3];
  const count = getVarint(src, len, pos);
  if (count < 0) return null;
  if (len < pos[0] + 4) return null;

  // 先按剩余长度给 count 设上界再分配：每条记录最少 MIN_RECORD_BYTES 字节。
  // 否则恶意帧用 `count=0xFFFFFFFF` 就能让这里申请几十 GB，把会话层直接打断。
  const remaining = len - pos[0] - 4; // 尾部 crc 不计入记录体
  if (count > Math.floor(remaining / MIN_RECORD_BYTES)) return null;

  let out: Int32Array;
  try {
    out = new Int32Array(count * 5);
  } catch {
    return null;
  }
  let prevSeq = 0;
  for (let i = 0; i < count; i++) {
    const dseq = getVarint(src, len, pos);
    const x = getVarint(src, len, pos);
    const y = getVarint(src, len, pos);
    const z = getVarint(src, len, pos);
    const idFlags = getVarint(src, len, pos);
    if (dseq < 0 || x < 0 || y < 0 || z < 0 || idFlags < 0) return null;
    prevSeq = (prevSeq + dseq) | 0;
    const o = i * 5;
    out[o] = prevSeq;
    out[o + 1] = unzigzag(x);
    out[o + 2] = unzigzag(y);
    out[o + 3] = unzigzag(z);
    out[o + 4] = idFlags | 0;
  }

  const body = pos[0];
  if (body + 4 !== len) return null;
  const want = src[body] | (src[body + 1] << 8) | (src[body + 2] << 16) | (src[body + 3] << 24);
  if (crc32Of(src, body) !== want >>> 0) return null;
  return out;
}
