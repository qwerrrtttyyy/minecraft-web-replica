/**
 * 分片与信令编码回归（Vitest）。
 * 运行：npx vitest run test/multiplayer-rtc.test.ts
 *
 * WebRTC 本体需要真实浏览器（M2b 双页签实测），这里先锁住两个纯逻辑件：
 *  1. 大帧分片 / 重组（含乱序、重复块、非分片透传）
 *  2. 信令消息的 base64 单行文本编解码
 */
import { describe, expect, it } from 'vitest';

import { createReassembler, splitFrame, needsChunking, CHUNK_SIZE } from '../src/services/replay/chunking';
import { decodeSignals, encodeSignals } from '../src/services/replay/rtcTransport';

const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

describe('数据通道分片', () => {
  it('小于阈值不切；大于阈值切成整数块', () => {
    const small = new Uint8Array(CHUNK_SIZE - 1).fill(7);
    expect(needsChunking(small)).toBe(false);
    expect(splitFrame(small)).toHaveLength(1);

    const big = new Uint8Array(CHUNK_SIZE * 2 + 10).fill(9);
    const chunks = splitFrame(big);
    expect(chunks).toHaveLength(3);
    expect(concat(chunks.map((c) => c.slice(5)))).toEqual(big);
  });

  it('顺序喂入重组出原帧', () => {
    const frame = new Uint8Array(CHUNK_SIZE + 123).map((_v, i) => i & 0xff);
    const frames: Uint8Array[] = [];
    const push = createReassembler((f) => frames.push(f));
    for (const c of splitFrame(frame)) push(c);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toEqual(frame);
  });

  it('乱序喂入也能重组', () => {
    const frame = new Uint8Array(CHUNK_SIZE * 2 + 5).map((_v, i) => (i * 7) & 0xff);
    const chunks = splitFrame(frame);
    const frames: Uint8Array[] = [];
    const push = createReassembler((f) => frames.push(f));
    push(chunks[2]);
    push(chunks[0]);
    expect(frames).toHaveLength(0);
    push(chunks[1]);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toEqual(frame);
  });

  it('重复块不会重复计数', () => {
    const frame = new Uint8Array(CHUNK_SIZE + 1);
    const chunks = splitFrame(frame);
    const frames: Uint8Array[] = [];
    const push = createReassembler((f) => frames.push(f));
    push(chunks[0]);
    push(chunks[0]);
    push(chunks[1]);
    expect(frames).toHaveLength(1);
  });

  it('非分片消息按整帧透传', () => {
    const raw = new Uint8Array([0x4d, 0x50, 0x01]); // 'MP' 信封，不是分片头
    const frames: Uint8Array[] = [];
    createReassembler((f) => frames.push(f))(raw);
    expect(frames).toEqual([raw]);
  });

  it('畸形块被丢弃且不崩', () => {
    const frames: Uint8Array[] = [];
    const push = createReassembler((f) => frames.push(f));
    push(new Uint8Array([0x43, 0x05, 0x00, 0x02, 0x00])); // index >= total
    push(new Uint8Array([0x43])); // 过短
    push(new Uint8Array([0x43, 0xff, 0xff, 0xff, 0xff])); // total 超限
    expect(frames).toHaveLength(0);
  });
});

describe('信令消息文本化', () => {
  it('offer / answer / candidate 可往返成单行文本', () => {
    const messages = [
      { description: { type: 'offer', sdp: 'v=0\r\na=mid:0\r\n' } },
      { description: { type: 'answer', sdp: 'v=0\r\n' } },
      { candidate: { candidate: 'candidate:1 1 UDP 1 x', sdpMid: '0', sdpMLineIndex: 0 } },
    ];
    const text = encodeSignals(messages);
    expect(text).not.toContain('\n');
    expect(decodeSignals(text)).toEqual(messages);
  });

  it('空输入与垃圾输入返回空数组', () => {
    expect(decodeSignals('')).toEqual([]);
    expect(decodeSignals('!!!not-base64!!!')).toEqual([]);
  });
});
