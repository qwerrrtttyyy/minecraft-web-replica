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
