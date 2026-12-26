/**
 * 镜像受击反馈（v6 联机）：ENTITY_HURT 到达后镜像短暂放大再归位。
 */

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { RemoteEntityPool } from '../src/entity/remoteEntities';
import type { EntitySpawnEvent } from '../src/services/replay/entitySync';

const makePool = () => {
  const scene = new THREE.Scene();
  const pool = new RemoteEntityPool(scene, () => ({
    kind: 'mob',
    object: new THREE.Group(),
    animate: () => {},
    dispose: () => {},
  }));
  return { scene, pool };
};

const spawn = (pool: RemoteEntityPool, netId: string): void => {
  const event: EntitySpawnEvent = {
    kind: 'mob',
    netId,
    typeId: 'zombie',
    x: 0,
    y: 64,
    z: 0,
    yaw: 0,
    baby: false,
  };
  pool.applySpawn(event);
};

describe('RemoteEntityPool.flash（远端受击反馈）', () => {
  it('触发后放大，过期后回到基础缩放', async () => {
    const { pool } = makePool();
    spawn(pool, 'm-1');
    const obj = (pool as unknown as { entries: Map<string, { like: { object: THREE.Object3D } }> }).entries.get('m-1')!
      .like.object;

    pool.flash('m-1');
    pool.update(0.016);
    expect(obj.scale.x).toBeGreaterThan(1);

    await new Promise((r) => setTimeout(r, 300));
    pool.update(0.016);
    expect(Math.abs(obj.scale.x - 1)).toBeLessThan(1e-3);

    // 未知句柄静默忽略
    expect(() => pool.flash('missing')).not.toThrow();
  });

  it('致死触发倒地淡出：DESPAWN 不抢拍，动画结束后才移除', async () => {
    const { pool } = makePool();
    spawn(pool, 'm-3');
    const obj = (pool as unknown as { entries: Map<string, { like: { object: THREE.Object3D } }> }).entries.get('m-3')!
      .like.object;

    pool.kill('m-3');
    pool.update(0.016);
    expect(obj.rotation.x).toBeLessThan(0); // 正在倒
    // 宿主紧随其后的 DESPAWN 不应让它瞬间消失
    pool.applyDespawn({ kind: 0, netId: 'm-3' });
    expect((pool as unknown as { entries: Map<string, unknown> }).entries.has('m-3')).toBe(true);

    await new Promise((r) => setTimeout(r, 650));
    pool.update(0.016);
    expect((pool as unknown as { entries: Map<string, unknown> }).entries.has('m-3')).toBe(false);
  });

  it('重复触发幂等（不叠加）', () => {
    const { pool } = makePool();
    spawn(pool, 'm-2');
    const obj = (pool as unknown as { entries: Map<string, { like: { object: THREE.Object3D } }> }).entries.get('m-2')!
      .like.object;
    pool.flash('m-2');
    pool.flash('m-2');
    pool.update(0.016);
    expect(obj.scale.x).toBeCloseTo(1.16, 2);
  });
});
