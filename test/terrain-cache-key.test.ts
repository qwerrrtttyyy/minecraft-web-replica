/**
 * 地形列缓存 key 回归（性能优化守护）。
 *
 * height()/base() 曾用 `${x},${z}` 字符串 key，每列分配字符串带来稳定 GC 压力。
 * 优化为数值打包后，本测试守护两件事：
 *   1. 打包在有效坐标范围内**无碰撞、与 (x,z) 一一对应**（错配会让地形串列，是灾难性回归）；
 *   2. 越界坐标回退字符串 key，不与数值 key 冲突。
 * 性能提升的实测数据记在 docs/experience/performance-optimizations.md。
 */
import { describe, expect, it } from 'vitest';
import { columnKey } from '../src/world/generator';

const KEY_BIAS = 1 << 21;

describe('columnKey 数值打包', () => {
  it('常见坐标范围内无碰撞（与 (x,z) 一一对应）', () => {
    const seen = new Map<number | string, string>();
    // 覆盖出生区、区块边界、负值、跨 0 的符号翻转
    const coords = [-2048, -257, -16, -1, 0, 1, 15, 16, 257, 2048];
    for (const x of coords) {
      for (const z of coords) {
        const key = columnKey(x, z);
        const back = `${x},${z}`;
        expect(typeof key).toBe('number');
        expect(seen.has(key)).toBe(false);
        seen.set(key, back);
      }
    }
    expect(seen.size).toBe(coords.length * coords.length);
  });

  it('同一坐标稳定、不同坐标不串列', () => {
    expect(columnKey(5, -7)).toBe(columnKey(5, -7));
    expect(columnKey(5, -7)).not.toBe(columnKey(-7, 5));
    expect(columnKey(0, 0)).not.toBe(columnKey(1, 0));
    expect(columnKey(0, 0)).not.toBe(columnKey(0, 1));
  });

  it('打包边界不进位串列（KEY_SPAN 必须大于低位跨距）', () => {
    // 回归：KEY_SPAN 曾取 KEY_BIAS*2，z=+KEY_BIAS 时低位进位，
    // 导致 columnKey(0, KEY_BIAS) === columnKey(1, -KEY_BIAS) 两列串味。
    expect(columnKey(0, KEY_BIAS)).not.toBe(columnKey(1, -KEY_BIAS));
    expect(columnKey(-1, KEY_BIAS)).not.toBe(columnKey(0, -KEY_BIAS));
    // 整条 z 边界带逐列唯一
    const seen = new Set<number | string>();
    for (let x = -2; x <= 2; x++) {
      for (const z of [KEY_BIAS - 1, KEY_BIAS, -KEY_BIAS, -KEY_BIAS + 1]) {
        const key = columnKey(x, z);
        expect(seen.has(key)).toBe(false);
        seen.add(key);
      }
    }
  });

  it('边界坐标打包落在安全整数范围内', () => {
    const max = columnKey(KEY_BIAS, KEY_BIAS) as number;
    const min = columnKey(-KEY_BIAS, -KEY_BIAS) as number;
    expect(Number.isSafeInteger(max)).toBe(true);
    expect(Number.isSafeInteger(min)).toBe(true);
    expect(min).toBe(0);
  });

  it('越界 / 非整数坐标回退字符串 key，不与数值 key 冲突', () => {
    expect(columnKey(KEY_BIAS + 1, 0)).toBe(`${KEY_BIAS + 1},0`);
    expect(columnKey(0, -KEY_BIAS - 1)).toBe(`0,${-KEY_BIAS - 1}`);
    expect(columnKey(1.5, 2)).toBe('1.5,2');
    // 字符串回退 key 与任何数值 key 都不相等（Map 中不会误命中）
    expect(new Set([columnKey(0, 0), columnKey(KEY_BIAS + 1, 0)]).size).toBe(2);
  });
});
