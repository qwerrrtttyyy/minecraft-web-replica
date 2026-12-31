/**
 * P6 展示框回归（纯逻辑层，零 three / DOM，直吃 src TS）。
 *
 * 覆盖：
 * 1. 仓库语义：放置唯一性 / inCell / onSupport / 旋转循环 / 换物与旧物返回；
 * 2. 存档：往返一致、坏条目逐条丢弃、结构校验拒绝非法快照；
 * 3. 射线：与画同口径的整格 slab 测试（命中距离可比较、方向不符不命中）。
 */
import { describe, expect, it } from 'vitest';
import {
  frameItemKey,
  frameKey,
  ItemFrameStore,
  isItemFramesSave,
  parseFrameItem,
  raycastItemFrames,
} from '../src/world/itemFrames';

const AT = { x: 5, y: 30, z: 7 } as const;

describe('展示框 · 仓库语义', () => {
  it('放置：空框朝向即身份，同格同向拒绝，revision 递增', () => {
    const s = new ItemFrameStore();
    const f = s.place(AT.x, AT.y, AT.z, 0);
    expect(f).not.toBeNull();
    expect(f!.item).toBeNull();
    expect(f!.rot).toBe(0);
    expect(s.size).toBe(1);
    const rev = s.revision;
    expect(s.place(AT.x, AT.y, AT.z, 0)).toBeNull();
    expect(s.revision).toBe(rev); // 拒绝不放行、不动 revision
    expect(s.place(AT.x, AT.y, AT.z, 1)).not.toBeNull(); // 同格不同朝向可以共存
    expect(s.at(AT.x, AT.y, AT.z, 0)).toBe(f);
    expect(s.inCell(AT.x, AT.y, AT.z)).toHaveLength(2);
  });

  it('旋转：0..7 循环，每次 +45°', () => {
    const s = new ItemFrameStore();
    s.place(AT.x, AT.y, AT.z, 2);
    const key = frameKey(AT.x, AT.y, AT.z, 2);
    for (let i = 1; i <= 8; i++) {
      expect(s.rotate(key)).toBe(true);
      expect(s.get(key)!.rot).toBe(i % 8);
    }
    expect(s.rotate('9,9,9,0')).toBe(false);
  });

  it('换物：首放返回 null，替换返回旧键，清空返回旧键', () => {
    const s = new ItemFrameStore();
    s.place(AT.x, AT.y, AT.z, 3);
    const key = frameKey(AT.x, AT.y, AT.z, 3);
    expect(s.setItem(key, 'i:apple')).toBeNull();
    expect(s.get(key)!.item).toBe('i:apple');
    expect(s.setItem(key, 'b:12')).toBe('i:apple');
    expect(s.get(key)!.item).toBe('b:12');
    expect(s.setItem(key, null)).toBe('b:12');
    expect(s.get(key)!.item).toBeNull();
    // 无变化不动 revision
    const rev = s.revision;
    expect(s.setItem(key, null)).toBeNull();
    expect(s.revision).toBe(rev);
    expect(s.setItem('9,9,9,0', 'i:apple')).toBeNull();
  });

  it('支撑关系：只有背靠该方块的框才算挂在上面', () => {
    const s = new ItemFrameStore();
    // face 0 法线 +x → 支撑在格 - (1,0,0)
    s.place(AT.x, AT.y, AT.z, 0);
    s.place(AT.x, AT.y + 1, AT.z, 0); // 正上方那格：支撑在它脚下那格 (x-1,y+1,z)
    s.place(AT.x + 2, AT.y, AT.z, 1); // 法线 -x → 支撑在 (x+3,...)
    expect(s.onSupport(AT.x - 1, AT.y, AT.z)).toHaveLength(1);
    expect(s.onSupport(AT.x, AT.y, AT.z)).toHaveLength(0);
    expect(s.onSupport(AT.x - 1, AT.y + 1, AT.z)).toHaveLength(1); // 正上方那格的支撑是它脚下那格
    expect(s.onSupport(AT.x + 3, AT.y, AT.z)).toHaveLength(1);
    expect(s.onSupport(AT.x + 1, AT.y, AT.z)).toHaveLength(0);
  });

  it('remove / clear：删除后位置可复用，revision 只在真变化时动', () => {
    const s = new ItemFrameStore();
    s.place(AT.x, AT.y, AT.z, 0);
    const key = frameKey(AT.x, AT.y, AT.z, 0);
    expect(s.remove(key)).toBe(true);
    expect(s.remove(key)).toBe(false);
    const rev = s.revision;
    s.clear();
    expect(s.revision).toBe(rev); // 已经空了
    expect(s.place(AT.x, AT.y, AT.z, 0)).not.toBeNull();
  });
});

describe('展示框 · 存档', () => {
  it('往返一致：位置 / 物品 / 旋转都还原', () => {
    const s = new ItemFrameStore();
    s.place(AT.x, AT.y, AT.z, 1);
    s.setItem(frameKey(AT.x, AT.y, AT.z, 1), 'i:apple');
    s.rotate(frameKey(AT.x, AT.y, AT.z, 1));
    s.rotate(frameKey(AT.x, AT.y, AT.z, 1));
    const snapshot = s.serialize();

    const t = new ItemFrameStore();
    expect(t.restore(snapshot)).toBe(0);
    const f = t.at(AT.x, AT.y, AT.z, 1)!;
    expect(f.item).toBe('i:apple');
    expect(f.rot).toBe(2);
    expect(t.serialize()).toEqual(snapshot);
  });

  it('坏条目逐条丢弃：键重复 / 物品键非法 / rot 越界', () => {
    const t = new ItemFrameStore();
    const dropped = t.restore({
      v: 1,
      list: [
        { at: [AT.x, AT.y, AT.z, 0], k: 'i:apple', rot: 1 },
        { at: [AT.x, AT.y, AT.z, 0], k: 'i:apple' }, // 重复位置
        { at: [AT.x + 1, AT.y, AT.z, 1], k: 'x:nope' }, // 非法物品键
        { at: [AT.x + 2, AT.y, AT.z, 2], rot: 8 }, // rot 越界
        { at: [AT.x + 3, AT.y, AT.z, 3] }, // 合法空框
      ],
    });
    expect(dropped).toBe(3);
    expect(t.size).toBe(2);
    expect(t.at(AT.x, AT.y, AT.z, 0)!.item).toBe('i:apple');
    expect(t.at(AT.x + 3, AT.y, AT.z, 3)!.rot).toBe(0);
  });

  it('空档（undefined）不炸，直接回到空仓库', () => {
    const t = new ItemFrameStore();
    expect(t.restore(undefined)).toBe(0);
    expect(t.size).toBe(0);
  });

  it('结构校验：非法快照整体判坏（保存链路口径）', () => {
    expect(isItemFramesSave({ v: 1, list: [] })).toBe(true);
    expect(
      isItemFramesSave({
        v: 1,
        list: [{ at: [AT.x, AT.y, AT.z, 0], k: 'b:12', rot: 7 }],
      }),
    ).toBe(true);
    expect(isItemFramesSave({ v: 2, list: [] })).toBe(false);
    expect(isItemFramesSave({ v: 1, list: [{ at: [AT.x, AT.y, AT.z, 4] }] })).toBe(false);
    expect(isItemFramesSave({ v: 1, list: [{ at: [AT.x, AT.y, AT.z, 0], k: 'bad' }] })).toBe(false);
    expect(isItemFramesSave(null)).toBe(false);
  });

  it('键编解码：parseFrameItem / frameItemKey 只认 b: / i:', () => {
    expect(parseFrameItem('b:12')).toEqual({ kind: 'block', id: 12 });
    expect(parseFrameItem('i:apple')).toEqual({ kind: 'item', id: 'apple' });
    expect(parseFrameItem('b:-1')).toBeNull();
    expect(parseFrameItem('x:y')).toBeNull();
    expect(frameItemKey('i:apple')).toBe('i:apple');
    expect(frameItemKey('apple')).toBeNull();
  });
});

describe('展示框 · 射线', () => {
  it('沿 -x 命中所在格，距离可与方块射线比较', () => {
    const s = new ItemFrameStore();
    s.place(AT.x, AT.y, AT.z, 1); // 法线 -x，正面朝 -x
    const hit = raycastItemFrames(s, AT.x + 3.5, AT.y + 0.5, AT.z + 0.5, -1, 0, 0, 6);
    expect(hit).not.toBeNull();
    expect(hit!.key).toBe(frameKey(AT.x, AT.y, AT.z, 1));
    expect(hit!.dist).toBeCloseTo(2.5, 6); // 从 x+3.5 到格面 x+1
  });

  it('方向不符 / 超程不命中；空仓库恒 null', () => {
    const s = new ItemFrameStore();
    s.place(AT.x, AT.y, AT.z, 0);
    expect(raycastItemFrames(s, AT.x + 3.5, AT.y + 0.5, AT.z + 0.5, 1, 0, 0, 6)).toBeNull();
    // 从格内出发也算命中（t=0），与画的 slab 口径一致
    const inside = raycastItemFrames(s, AT.x + 0.5, AT.y + 0.5, AT.z + 0.5, -1, 0, 0, 0.2);
    expect(inside!.dist).toBe(0);
    // 纵向不在格内不命中
    expect(raycastItemFrames(s, AT.x + 0.5, AT.y + 1.5, AT.z + 0.5, -1, 0, 0, 6)).toBeNull();
    const empty = new ItemFrameStore();
    expect(raycastItemFrames(empty, 0, 0, 0, 1, 0, 0, 10)).toBeNull();
  });

  it('多个框取最近（墙前一格一件）', () => {
    const s = new ItemFrameStore();
    s.place(AT.x, AT.y, AT.z, 1);
    s.place(AT.x - 2, AT.y, AT.z, 1);
    const hit = raycastItemFrames(s, AT.x + 5.5, AT.y + 0.5, AT.z + 0.5, -1, 0, 0, 12);
    expect(hit!.key).toBe(frameKey(AT.x, AT.y, AT.z, 1));
    expect(hit!.dist).toBeCloseTo(4.5, 6);
  });
});
