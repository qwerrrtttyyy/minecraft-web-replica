/**
 * 16 位方块 id 迁移：联机协议层回归（Vitest）。
 *
 * 覆盖 net-codec 金样帧未触及的上层位语义：
 *  - id>255 的方块经 editsToRecords / decodeEditsMessage 往返不截断
 *  - system 标志位从 bit8 上移到 bit16 后，与高 id 不再重叠
 *  - 信封版本升级到 3 后拒绝旧版帧（fail-fast，不做静默兼容）
 */
import { describe, expect, it } from 'vitest';
import type { NetEdit } from '../src/services/replay/editLog';
import {
  decodeEditsMessage,
  decodeMessage,
  editsToRecords,
  encodeEditsMessage,
  encodeMessage,
  PROTOCOL_VERSION,
} from '../src/services/replay/protocol';

const edit = (seq: number, k: string, id: number, source: 'persist' | 'system'): NetEdit => ({
  seq,
  k,
  id,
  source,
});

describe('16 位 id 联机协议往返', () => {
  it('协议版本已升级到 3', () => {
    expect(PROTOCOL_VERSION).toBe(3);
  });

  it('id=300 / 65535 经编码往返不截断（旧 bit8 掩码会把 300 截成 44）', () => {
    const edits: NetEdit[] = [edit(1, '1,2,3', 300, 'persist'), edit(2, '4,5,6', 65535, 'persist')];
    const msg = encodeEditsMessage(3, edits);
    const decoded = decodeEditsMessage(decodeMessage(msg)!);
    expect(decoded).not.toBeNull();
    expect(decoded!.map((e) => e.id)).toEqual([300, 65535]);
  });

  it('system 标志上移 bit16：高 id 的 system 编辑 source 不丢失', () => {
    const edits: NetEdit[] = [edit(1, '1,2,3', 400, 'system'), edit(2, '4,5,6', 400, 'persist')];
    const msg = encodeEditsMessage(3, edits);
    const decoded = decodeEditsMessage(decodeMessage(msg)!);
    expect(decoded!.map((e) => [e.id, e.source])).toEqual([
      [400, 'system'],
      [400, 'persist'],
    ]);
  });

  it('id=65535 且 system 置位时 idFlags 不溢出 int32', () => {
    const rec = editsToRecords([edit(1, '0,0,0', 65535, 'system')]);
    // 65535 | 0x10000 = 131071，仍在 varint 3 字节范围、int32 安全区
    expect(rec[4]).toBe(65535 | 0x10000);
    const msg = encodeEditsMessage(3, [edit(1, '0,0,0', 65535, 'system')]);
    const decoded = decodeEditsMessage(decodeMessage(msg)!);
    expect(decoded![0].id).toBe(65535);
    expect(decoded![0].source).toBe('system');
  });

  it('旧版（version=2）信封被拒绝，不静默兼容', () => {
    const msg = encodeMessage(3, new Uint8Array(0));
    msg[2] = 2; // 篡改版本为旧值
    expect(decodeMessage(msg)).toBeNull();
  });
});
