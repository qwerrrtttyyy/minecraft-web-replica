import { describe, expect, it } from 'vitest';
import { MeshApplyQueue, type PendingMeshApply } from '../src/world/meshApplyQueue';
import type { MeshStats, PackedMesh } from '../src/world/meshTypes';

const emptyMesh = (): PackedMesh => ({ opaque: null, emissive: null, transparent: null, water: null });
const stats: MeshStats = { quads: 0, vertices: 0, merged: 0, ms: 0 };

const item = (key: string, cx: number, cz: number, mesh: PackedMesh = emptyMesh()): PendingMeshApply => ({
  key,
  cx,
  sy: 0,
  cz,
  mesh,
  stats,
  configRevision: 0,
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
});
