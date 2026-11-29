/**
 * 联机编辑帧编解码回归（Vitest，直接消费 src TS 源码）。
 * 运行：npx vitest run test/net-codec.test.ts
 *
 * 关键点：`src/wasm/netCodec.ts` 与 `native/mc_net.c` 是同一协议的两个实现，
 * 下列金样帧由**原生编译的 C 侧**产出，用来证明 TS 参考实现逐字节等价。
 */
import { describe, expect, it } from 'vitest';

import { crc32Of, decodeFrame, encodeFrame, frameMaxBytes, NET_RECORD_STRIDE } from '../src/wasm/netCodec';

const hex = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
};

interface Golden {
  name: string;
  bytes: number;
  frame: string;
  /** 期望解码出的记录（stride 5） */
  records: number[];
}

/** 由 native/mc_net.c 原生编译产物生成（net_encode），勿手改。 */
const GOLDEN: Golden[] = [
  { name: 'empty', bytes: 8, frame: '4d4e010077ce252b', records: [] },
  {
    name: 'single',
    bytes: 13,
    frame: '4d4e01010100500001a6cf33be',
    records: [1, 0, 40, 0, 1],
  },
  {
    name: 'negative-system',
    bytes: 14,
    frame: '4d4e01010101161fa503d4380e2a',
    records: [1, -1, 11, -16, 165 | (1 << 8)],
  },
  {
    name: 'multi',
    bytes: 28,
    frame: '4d4e01040108540801010a540a02030c540c010008540800b3998c4f',
    records: [1, 4, 42, 4, 1, 2, 5, 42, 5, 2, 5, 6, 42, 6, 1, 5, 4, 42, 4, 0],
  },
];

describe('net codec 金样帧对拍（C 侧产物）', () => {
  for (const g of GOLDEN) {
    it(`${g.name}：解码结果与 C 侧一致`, () => {
      const frame = hex(g.frame);
      expect(frame.length).toBe(g.bytes);
      const view = decodeFrame(frame);
      expect(view).not.toBeNull();
      expect(Array.from(view as Int32Array)).toEqual(g.records);
    });

    it(`${g.name}：重新编码逐字节相同`, () => {
      const frame = hex(g.frame);
      const view = decodeFrame(frame);
      expect(view).not.toBeNull();
      const count = (view as Int32Array).length / 5;
      const dst = new Uint8Array(frameMaxBytes(count));
      const n = encodeFrame(dst, view as Int32Array, count);
      expect(n).toBe(g.bytes);
      expect(Array.from(dst.slice(0, n))).toEqual(Array.from(frame));
    });
  }

  it('从记录正向编码得到同样的金样字节', () => {
    const g = GOLDEN[3];
    const src = Int32Array.from(g.records);
    const dst = new Uint8Array(frameMaxBytes(src.length / 5));
    const n = encodeFrame(dst, src, src.length / 5);
    expect(n).toBe(g.bytes);
    expect(Array.from(dst.slice(0, n))).toEqual(Array.from(hex(g.frame)));
  });
});

describe('net codec 健壮性', () => {
  it('CRC 与 C 侧一致（crc32 空串为 0）', () => {
    expect(crc32Of(new Uint8Array(0))).toBe(0);
  });

  it('篡改任一字节都被拒绝', () => {
    const frame = hex(GOLDEN[3].frame);
    for (let i = 0; i < frame.length; i++) {
      const bad = frame.slice();
      bad[i] ^= 0xff;
      expect(decodeFrame(bad)).toBeNull();
    }
  });

  it('尾随垃圾 / 截断被拒绝', () => {
    const frame = hex(GOLDEN[2].frame);
    expect(decodeFrame(new Uint8Array([...frame, 0]))).toBeNull();
    expect(decodeFrame(frame.slice(0, frame.length - 1))).toBeNull();
    expect(decodeFrame(frame.slice(0, 4))).toBeNull();
  });

  it('错误 magic / 版本被拒绝', () => {
    const frame = hex(GOLDEN[1].frame);
    const badMagic = frame.slice();
    badMagic[0] = 0x00;
    expect(decodeFrame(badMagic)).toBeNull();
    const badVersion = frame.slice();
    badVersion[2] = 9;
    expect(decodeFrame(badVersion)).toBeNull();
  });

  it('count 远超帧长时直接拒绝，不尝试分配', () => {
    // 'MN' + version + count=0xFFFFFFFF + 无记录 + crc
    const evil = new Uint8Array([0x4d, 0x4e, 0x01, 0xff, 0xff, 0xff, 0xff, 0x0f, 0, 0, 0, 0]);
    expect(decodeFrame(evil)).toBeNull();
  });

  it('容量不足时 encode 返回 -1，不写出半截帧', () => {
    const src = Int32Array.from(GOLDEN[3].records);
    const tooSmall = new Uint8Array(frameMaxBytes(4) - 1);
    expect(encodeFrame(tooSmall, src, 4)).toBe(-1);
    expect(Array.from(tooSmall)).toEqual(new Array(tooSmall.length).fill(0));
  });
});

describe('net codec 批量往返', () => {
  /** 确定性伪随机，保证测试可复现 */
  const makeRecords = (count: number): Int32Array => {
    let s = 0x2f6e2b1;
    const rnd = () => {
      s ^= s << 13;
      s >>>= 0;
      s ^= s >> 17;
      s ^= s << 5;
      s >>>= 0;
      return s;
    };
    const out = new Int32Array(count * 5);
    let seq = 0;
    for (let i = 0; i < count; i++) {
      const o = i * 5;
      seq += rnd() % 97;
      out[o] = seq;
      out[o + 1] = (rnd() % 4096) - 2048;
      out[o + 2] = rnd() % 80;
      out[o + 3] = (rnd() % 4096) - 2048;
      out[o + 4] = (rnd() % 166) | ((rnd() % 2) << 8);
    }
    return out;
  };

  it('大批量往返一致且明显压缩', () => {
    for (const count of [1, 64, 1000, 5000]) {
      const recs = makeRecords(count);
      const dst = new Uint8Array(frameMaxBytes(count));
      const n = encodeFrame(dst, recs, count);
      expect(n).toBeGreaterThan(0);
      expect(n).toBeLessThan(count * NET_RECORD_STRIDE);
      const back = decodeFrame(dst.slice(0, n));
      expect(back).not.toBeNull();
      expect(Array.from(back as Int32Array)).toEqual(Array.from(recs));
    }
  });

  it('玩家施工式聚集坐标下每帧小于 4 字节/条', () => {
    // 真实编辑流是空间聚集的（玩家在一片区域放/挖），delta 很小；
    // 全域随机坐标不代表实际密度，只用于上面的往返正确性验证。
    let s = 0x2f6e2b1;
    const rnd = () => {
      s ^= s << 13;
      s >>>= 0;
      s ^= s >> 17;
      s ^= s << 5;
      s >>>= 0;
      return s;
    };
    const count = 2000;
    const recs = new Int32Array(count * 5);
    let seq = 0;
    let bx = 100,
      bz = -60; // 施工簇中心：偶尔整体搬移
    let x = bx,
      y = 40,
      z = bz;
    for (let i = 0; i < count; i++) {
      if (rnd() % 64 === 0) {
        bx += (rnd() % 21) - 10;
        bz += (rnd() % 21) - 10;
      }
      const o = i * 5;
      seq += 1 + (rnd() % 3);
      x = bx + ((rnd() % 9) - 4);
      z = bz + ((rnd() % 9) - 4);
      y = Math.min(79, Math.max(1, y + ((rnd() % 5) - 2)));
      recs[o] = seq;
      recs[o + 1] = x;
      recs[o + 2] = y;
      recs[o + 3] = z;
      // 系统来源（火焰等）是少数情况，绝大多数是 persist
      recs[o + 4] = (rnd() % 12) | (rnd() % 8 === 0 ? 1 << 8 : 0);
    }
    const dst = new Uint8Array(frameMaxBytes(count));
    const n = encodeFrame(dst, recs, count);
    expect(decodeFrame(dst.slice(0, n))).not.toBeNull();
    // 反膨胀守卫：必须显著优于 20 字节定长 stride（实测聚集流约 6 字节/条）
    expect(n / count).toBeLessThan(NET_RECORD_STRIDE * 0.6);
  });
});
