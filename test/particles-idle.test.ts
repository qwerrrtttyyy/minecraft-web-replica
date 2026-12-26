/**
 * 粒子空转回归：没有活粒子时 update 不得再写 drawRange / needsUpdate。
 * three 的 DynamicDrawUsage 缓冲在 needsUpdate=true 时会重新上传整块数组；
 * 空闲帧持续上传是移动端（带宽 / 功耗敏感）不必要的固定开销。
 */

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Particles } from '../src/gfx/particles';

function setup(capacity = 8) {
  const scene = new THREE.Scene();
  const particles = new Particles(scene, capacity);
  const points = scene.children.find((c): c is THREE.Points => c instanceof THREE.Points);
  if (!points) throw new Error('Particles 未挂到场景');
  const geo = points.geometry;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const col = geo.getAttribute('color') as THREE.BufferAttribute;
  return { particles, geo, pos, col };
}

describe('particles idle', () => {
  it('无粒子时 update 不触碰动态缓冲', () => {
    const { particles, geo, pos, col } = setup();
    const v0 = pos.version;
    const c0 = col.version;

    particles.update(1 / 60);
    expect(geo.drawRange.count).toBe(0);
    expect(pos.version).toBe(v0);
    expect(col.version).toBe(c0);
  });

  it('有粒子时正常上传，清空后恢复空转跳过', () => {
    const { particles, geo, pos } = setup();
    const v0 = pos.version;

    particles.burst(0, 0, 0, [1, 0, 0], 3, 0.1, 1);
    particles.update(1 / 60);
    expect(geo.drawRange.count).toBe(3);
    expect(pos.version).toBeGreaterThan(v0);

    // 一次超大 dt 让全部粒子过期：最后一帧仍要写一次 drawRange=0
    particles.update(10);
    expect(geo.drawRange.count).toBe(0);
    const expiredVersion = pos.version;

    particles.update(1 / 60);
    expect(pos.version).toBe(expiredVersion);
  });

  it('关闭开关后 burst 不生成粒子，后续帧不再上传', () => {
    const { particles, geo, pos } = setup();
    const v0 = pos.version;

    particles.enabled = false;
    particles.burst(0, 0, 0, [1, 0, 0], 4, 0.1, 1);
    particles.update(1 / 60);
    expect(geo.drawRange.count).toBe(0);
    expect(pos.version).toBe(v0);
  });
});
