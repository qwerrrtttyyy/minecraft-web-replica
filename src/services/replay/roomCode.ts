/**
 * 房间短码（v1.7.1-alpha.1「独乐不如众乐」PR-5）。
 *
 * 把累积信令文本压成 6 位十六进制指纹，用途只有一个——**口头核对**：
 * 两人电话报「4f2a9c」，对上即确认拿到的是同一个房间。它不参与连接建立，
 * 丢了也不影响正确性。算法是确定性 FNV-1a（不碰 `Math.random`，守确定性红线）。
 */

export const ROOM_CODE_LENGTH = 6;

export function roomShortCode(signaling: string): string {
  if (!signaling) return '';
  let hash = 0x811c9dc5;
  for (let i = 0; i < signaling.length; i++) {
    hash ^= signaling.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0').slice(0, ROOM_CODE_LENGTH);
}
