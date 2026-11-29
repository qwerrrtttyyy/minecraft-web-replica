/**
 * 数据通道分片（v1.6.0-beta.3 M2b）。
 *
 * RTCDataChannel 单条消息有上限（实现相关，Chrome 约 256 KiB），而全量快照帧
 * （M3）会超过它。这里在应用层把大帧切成固定大小的块，接收端重组，顺序与乱序都成立——
 * 块当前走有序通道，但以后改走无序通道时上层不用动。
 *
 * 块格式：`'C' | index:u16-le | total:u16-le | payload`（头部 5 字节）
 * 小帧不分片、原样透传（零开销）。注意：协议信封以 `'M'` 开头，所以首个字节是
 * `'C'` 就一定是被分片的块，不会和正常帧混淆。
 */
export const CHUNK_SIZE = 16 * 1024;
/** total 用 u16 表示，留出安全余量 */
export const MAX_CHUNKS = 0xfffe;

const HEADER_SIZE = 5;
const MAGIC = 0x43; /* 'C' */

export function needsChunking(data: Uint8Array, chunkSize = CHUNK_SIZE): boolean {
  return data.length > chunkSize;
}

export function splitFrame(data: Uint8Array, chunkSize = CHUNK_SIZE): Uint8Array[] {
  const total = Math.ceil(data.length / chunkSize) || 1;
  if (total > MAX_CHUNKS) throw new RangeError(`帧过大：需要 ${total} 块，超过上限 ${MAX_CHUNKS}`);
  const out: Uint8Array[] = [];
  for (let i = 0; i < total; i++) {
    const start = i * chunkSize;
    const payload = data.subarray(start, Math.min(start + chunkSize, data.length));
    const chunk = new Uint8Array(HEADER_SIZE + payload.length);
    chunk[0] = MAGIC;
    chunk[1] = i & 0xff;
    chunk[2] = (i >> 8) & 0xff;
    chunk[3] = total & 0xff;
    chunk[4] = (total >> 8) & 0xff;
    chunk.set(payload, HEADER_SIZE);
    out.push(chunk);
  }
  return out;
}

/**
 * 重组器：把收到的块喂进来，凑齐一帧就回调一次。支持乱序与重复块；
 * 同一时刻只跟踪一组帧，交错到达的其它帧会被丢弃（当前是单帧流，够用）。
 */
export function createReassembler(
  onFrame: (frame: Uint8Array) => void,
  maxBuffered = MAX_CHUNKS,
): (data: Uint8Array) => void {
  let activeTotal = 0;
  let parts: Uint8Array[] = [];
  let received = 0;

  return (data: Uint8Array) => {
    if (data[0] !== MAGIC) {
      // 未分片的小帧：整体上交
      onFrame(data);
      return;
    }
    if (data.length < HEADER_SIZE) return; // 截断的分片头

    const i = data[1] | (data[2] << 8);
    const total = data[3] | (data[4] << 8);
    if (total > maxBuffered || i >= total) return;

    if (parts.length === 0) {
      parts = new Array(total);
      activeTotal = total;
      received = 0;
    } else if (total !== activeTotal) {
      return; // 交错的旧帧块：丢弃
    }

    if (!parts[i]) {
      parts[i] = data.slice(HEADER_SIZE);
      received++;
    }
    if (received !== activeTotal) return;

    let size = 0;
    for (const p of parts) size += p.length;
    const frame = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
      frame.set(p, at);
      at += p.length;
    }
    parts = [];
    activeTotal = 0;
    received = 0;
    onFrame(frame);
  };
}
