import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MeshApplyQueue, type PendingMeshApply } from '../src/world/meshApplyQueue';
import type { MeshStats, PackedMesh } from '../src/world/meshTypes';

const emptyMesh = (): PackedMesh => ({ opaque: null, emissive: null, transparent: null, water: null });
const stats: MeshStats = { quads: 0, vertices: 0, merged: 0, ms: 0 };

const item = (
  key: string,
  cx: number,
  cz: number,
  mesh: PackedMesh = emptyMesh(),
  generation = 0,
): PendingMeshApply => ({
  key,
  cx,
  sy: 0,
  cz,
  mesh,
  stats,
  configRevision: 0,
  generation,
});

describe('MeshApplyQueue', () => {
  it('按相机距离最近优先取出', () => {
    const queue = new MeshApplyQueue();
    queue.enqueue(item('c', 2, 0));
    queue.enqueue(item('a', 0, 0));
    queue.enqueue(item('b', 1, 0));
    queue.enqueue(item('d', 0, 1));

    expect(queue.size).toBe(4);
    // 相机位于 (8, 8)：a 距离 0；b / d 同为 256；c 为 1024
    expect(queue.takeNearest(8, 8)?.key).toBe('a');
    expect(queue.takeNearest(8, 8)?.key).toBe('b');
    expect(queue.takeNearest(8, 8)?.key).toBe('d');
    expect(queue.takeNearest(8, 8)?.key).toBe('c');
    expect(queue.takeNearest(8, 8)).toBeNull();
  });

  it('同一 section 只保留最新结果', () => {
    const queue = new MeshApplyQueue();
    const first = emptyMesh();
    const second = emptyMesh();
    queue.enqueue(item('k', 0, 0, first));
    queue.enqueue(item('k', 0, 0, second));

    expect(queue.size).toBe(1);
    expect(queue.takeNearest(0, 0)?.mesh).toBe(second);
    expect(queue.size).toBe(0);
  });

  it('同距离按 key 字典序稳定', () => {
    const queue = new MeshApplyQueue();
    queue.enqueue(item('z', 0, 1));
    queue.enqueue(item('a', 0, -1));

    expect(queue.takeNearest(8, 8)?.key).toBe('a');
    expect(queue.takeNearest(8, 8)?.key).toBe('z');
  });

  it('空队列返回 null，clear 清空', () => {
    const queue = new MeshApplyQueue();
    expect(queue.takeNearest(0, 0)).toBeNull();
    queue.enqueue(item('a', 0, 0));
    queue.clear();
    expect(queue.size).toBe(0);
    expect(queue.takeNearest(0, 0)).toBeNull();
  });

  it('removeChunk 删除整列所有 section，保留其它列', () => {
    const queue = new MeshApplyQueue();
    // sectionKey 形如 cx,sy,cz
    queue.enqueue(item('3,0,4', 3, 4));
    queue.enqueue(item('3,1,4', 3, 4));
    queue.enqueue(item('3,2,4', 3, 4));
    queue.enqueue(item('5,0,4', 5, 4)); // 同 cz 不同 cx
    queue.enqueue(item('3,0,9', 3, 9)); // 同 cx 不同 cz

    expect(queue.removeChunk(3, 4)).toBe(3);
    expect(queue.size).toBe(2);
    expect(queue.has('3,0,4')).toBe(false);
    expect(queue.has('3,1,4')).toBe(false);
    expect(queue.has('3,2,4')).toBe(false);
    expect(queue.has('5,0,4')).toBe(true);
    expect(queue.has('3,0,9')).toBe(true);
  });

  it('removeChunk 对不存在的列返回 0', () => {
    const queue = new MeshApplyQueue();
    queue.enqueue(item('1,0,1', 1, 1));
    expect(queue.removeChunk(7, 7)).toBe(0);
    expect(queue.size).toBe(1);
  });
});

describe('上屏代次窗口守卫', () => {
  // 这些是浏览器/World 依赖的私有路径，无法在纯单测里实机跑；用源码守卫防止回归。
  const cm = () => readFileSync(new URL('../src/world/chunkManager.ts', import.meta.url), 'utf8');

  it('入队时携带派发代次', () => {
    expect(cm()).toMatch(/applyQueue\.enqueue\(\{[\s\S]*?generation:\s*msg\.generation/);
  });

  it('区块卸载时按列清除排队网格', () => {
    expect(cm()).toMatch(/applyQueue\.removeChunk\(chunk\.cx, chunk\.cz\)/);
  });

  it('落地时核对 section 最新代次', () => {
    expect(cm()).toMatch(/latestMeshGeneration\.get\(item\.key\)\s*!==\s*item\.generation/);
  });
});
