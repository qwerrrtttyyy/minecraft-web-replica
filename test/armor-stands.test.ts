/**
 * P6 盔甲架回归（纯逻辑层，零 three / DOM，直吃 src TS）。
 *
 * 覆盖：
 * 1. 仓库语义：放置唯一性 / occupies / onSupport / 转向循环 / 换物与旧物返回；
 * 2. 存档：往返一致、坏条目逐条丢弃、结构校验拒绝非法快照；
 * 3. 射线：整柱 slab 测试（命中距离可比较、方向不符不命中、取最近）。
 */
import { describe, expect, it } from 'vitest';
import {
  ARMOR_STAND_HEIGHT,
  ArmorStandStore,
  armorStandKey,
  isArmorStandsSave,
  parseArmorStandItem,
  raycastArmorStands,
} from '../src/world/armorStands';

const AT = { x: 5, y: 30, z: 7 } as const;

describe('盔甲架 · 仓库语义', () => {
  it('放置：基座格即身份，同位拒绝，revision 递增', () => {
    const s = new ArmorStandStore();
    const st = s.place(AT.x, AT.y, AT.z);
    expect(st).not.toBeNull();
    expect(st!.item).toBeNull();
    expect(st!.yaw).toBe(0);
    expect(s.size).toBe(1);
    const rev = s.revision;
    expect(s.place(AT.x, AT.y, AT.z)).toBeNull();
    expect(s.revision).toBe(rev); // 拒绝不放行、不动 revision
    expect(s.at(AT.x, AT.y, AT.z)).toBe(st);
    expect(s.has(armorStandKey(AT.x, AT.y, AT.z))).toBe(true);
  });

  it('占用判定：基座格与其头顶格都算被占', () => {
    const s = new ArmorStandStore();
    s.place(AT.x, AT.y, AT.z);
    expect(s.occupies(AT.x, AT.y, AT.z)).toBe(true);
    expect(s.occupies(AT.x, AT.y + 1, AT.z)).toBe(true); // 基座在下一格
    expect(s.occupies(AT.x, AT.y + 2, AT.z)).toBe(false);
    expect(s.occupies(AT.x, AT.y - 1, AT.z)).toBe(false);
  });

  it('转向：0..7 循环，每次 +45°', () => {
    const s = new ArmorStandStore();
    s.place(AT.x, AT.y, AT.z);
    const key = armorStandKey(AT.x, AT.y, AT.z);
    for (let i = 1; i <= 8; i++) {
      expect(s.rotate(key)).toBe(true);
      expect(s.get(key)!.yaw).toBe(i % 8);
    }
    expect(s.rotate('9,9,9')).toBe(false);
  });

  it('换物：首放返回 null，替换返回旧键，清空返回旧键', () => {
    const s = new ArmorStandStore();
    s.place(AT.x, AT.y, AT.z);
    const key = armorStandKey(AT.x, AT.y, AT.z);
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
    expect(s.setItem('9,9,9', 'i:apple')).toBeNull();
  });

  it('支撑关系：只有站在该方块顶面的架子才算依赖它', () => {
    const s = new ArmorStandStore();
    s.place(AT.x, AT.y, AT.z);
    s.place(AT.x, AT.y + 1, AT.z); // 正上方那格（脚下是 AT）
    s.place(AT.x + 2, AT.y, AT.z);
    expect(s.onSupport(AT.x, AT.y - 1, AT.z)).toHaveLength(1);
    expect(s.onSupport(AT.x, AT.y, AT.z)).toHaveLength(1); // 正上方那格的基座在其上
    expect(s.onSupport(AT.x + 1, AT.y, AT.z)).toHaveLength(0);
  });

  it('remove / clear：删除后位置可复用，revision 只在真变化时动', () => {
    const s = new ArmorStandStore();
    s.place(AT.x, AT.y, AT.z);
    const key = armorStandKey(AT.x, AT.y, AT.z);
    expect(s.remove(key)).toBe(true);
    expect(s.remove(key)).toBe(false);
    const rev = s.revision;
    s.clear();
    expect(s.revision).toBe(rev); // 已经空了
    expect(s.place(AT.x, AT.y, AT.z)).not.toBeNull();
  });
});

describe('盔甲架 · 存档', () => {
  it('往返一致：位置 / 朝向 / 物品都还原', () => {
    const s = new ArmorStandStore();
    s.place(AT.x, AT.y, AT.z);
    s.setItem(armorStandKey(AT.x, AT.y, AT.z), 'i:apple');
    s.rotate(armorStandKey(AT.x, AT.y, AT.z));
    s.rotate(armorStandKey(AT.x, AT.y, AT.z));
    const snapshot = s.serialize();

    const t = new ArmorStandStore();
    expect(t.restore(snapshot)).toBe(0);
    const st = t.at(AT.x, AT.y, AT.z)!;
    expect(st.item).toBe('i:apple');
    expect(st.yaw).toBe(2);
    expect(t.serialize()).toEqual(snapshot);
  });

  it('坏条目逐条丢弃：键重复 / 物品键非法 / yaw 越界', () => {
    const t = new ArmorStandStore();
    const dropped = t.restore({
      v: 1,
      list: [
        { at: [AT.x, AT.y, AT.z], k: 'i:apple', yaw: 1 },
        { at: [AT.x, AT.y, AT.z], k: 'i:apple' }, // 重复位置
        { at: [AT.x + 1, AT.y, AT.z], k: 'x:nope' }, // 非法物品键
        { at: [AT.x + 2, AT.y, AT.z], yaw: 8 }, // yaw 越界
        { at: [AT.x + 3, AT.y, AT.z] }, // 合法空架
      ],
    });
    expect(dropped).toBe(3);
    expect(t.size).toBe(2);
    expect(t.at(AT.x, AT.y, AT.z)!.item).toBe('i:apple');
    expect(t.at(AT.x + 3, AT.y, AT.z)!.yaw).toBe(0);
  });

  it('空档（undefined）不炸，直接回到空仓库', () => {
    const t = new ArmorStandStore();
    expect(t.restore(undefined)).toBe(0);
    expect(t.size).toBe(0);
  });

  it('结构校验：非法快照整体判坏（保存链路口径）', () => {
    expect(isArmorStandsSave({ v: 1, list: [] })).toBe(true);
    expect(isArmorStandsSave({ v: 1, list: [{ at: [AT.x, AT.y, AT.z], k: 'b:12', yaw: 7 }] })).toBe(true);
    expect(isArmorStandsSave({ v: 2, list: [] })).toBe(false);
    expect(isArmorStandsSave({ v: 1, list: [{ at: [AT.x, AT.y] }] })).toBe(false);
    expect(isArmorStandsSave({ v: 1, list: [{ at: [AT.x, AT.y, AT.z], k: 'bad' }] })).toBe(false);
    expect(isArmorStandsSave({ v: 1, list: [{ at: [AT.x, AT.y, AT.z], yaw: 9 }] })).toBe(false);
    expect(isArmorStandsSave(null)).toBe(false);
  });

  it('键编解码：parseArmorStandItem 只认 b: / i:', () => {
    expect(parseArmorStandItem('b:12')).toEqual({ kind: 'block', id: 12 });
    expect(parseArmorStandItem('i:apple')).toEqual({ kind: 'item', id: 'apple' });
    expect(parseArmorStandItem('b:-1')).toBeNull();
    expect(parseArmorStandItem('x:y')).toBeNull();
  });
});

describe('盔甲架 · 射线', () => {
  it('沿 -x 命中所在柱，距离可与方块射线比较', () => {
    const s = new ArmorStandStore();
    s.place(AT.x, AT.y, AT.z);
    const hit = raycastArmorStands(s, AT.x + 3.5, AT.y + 0.8, AT.z + 0.5, -1, 0, 0, 6);
    expect(hit).not.toBeNull();
    expect(hit!.key).toBe(armorStandKey(AT.x, AT.y, AT.z));
    expect(hit!.dist).toBeCloseTo(2.5, 6); // 从 x+3.5 到柱面 x+1
  });

  it('方向不符 / 超程 / 高于柱顶不命中；空仓库恒 null', () => {
    const s = new ArmorStandStore();
    s.place(AT.x, AT.y, AT.z);
    expect(raycastArmorStands(s, AT.x + 3.5, AT.y + 0.8, AT.z + 0.5, 1, 0, 0, 6)).toBeNull();
    // 从柱内出发也算命中（t=0），与展示框 slab 口径一致
    const inside = raycastArmorStands(s, AT.x + 0.5, AT.y + 0.8, AT.z + 0.5, -1, 0, 0, 0.2);
    expect(inside!.dist).toBe(0);
    // 高于柱顶（y+1.6 以上）不命中
    expect(raycastArmorStands(s, AT.x + 3.5, AT.y + 1.7, AT.z + 0.5, -1, 0, 0, 6)).toBeNull();
    const empty = new ArmorStandStore();
    expect(raycastArmorStands(empty, 0, 0, 0, 1, 0, 0, 10)).toBeNull();
  });

  it('多个架子取最近', () => {
    const s = new ArmorStandStore();
    s.place(AT.x, AT.y, AT.z);
    s.place(AT.x - 2, AT.y, AT.z);
    const hit = raycastArmorStands(s, AT.x + 5.5, AT.y + 0.8, AT.z + 0.5, -1, 0, 0, 12);
    expect(hit!.key).toBe(armorStandKey(AT.x, AT.y, AT.z));
    expect(hit!.dist).toBeCloseTo(4.5, 6);
  });

  it('高度常量与渲染柱一致（防止两侧漂移）', () => {
    expect(ARMOR_STAND_HEIGHT).toBeGreaterThan(1);
    expect(ARMOR_STAND_HEIGHT).toBeLessThanOrEqual(2);
  });
});
