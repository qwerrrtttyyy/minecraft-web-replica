/**
 * 远端实体镜像池（v1.7.1-alpha.1「独乐不如众乐」PR-3）。
 *
 * 访客侧不跑任何生物 AI / 种群补充：实体的生成、移动、移除全部来自宿主的
 * ENTITY_* 帧，本类只负责**建模型、插值、摘模型**。与 `RemotePlayerRenderer`
 * 同构，但生命周期由事件驱动（spawn / despawn），位置由 ENTITY_MOVE 增量驱动。
 *
 * 模型构建经工厂注入：真实实现复用宿主同款 `MobModel` 构建器与掉落物网格；
 * 测试注入替身即可离线验证增删与插值。
 */
import * as THREE from 'three';
import type { EntityDespawnEvent, EntityMoveRecord, EntitySpawnEvent } from '../services/replay/entitySync';

/** 镜像对象的最小表现面：真实实现为 MobModel（group）或掉落物 Mesh */
export interface RemoteEntityLike {
  readonly object: THREE.Object3D;
  /** 有则按相位驱动（生物摆腿 / 扇翅）；掉落物不需要 */
  animate?(phase: number, moving: boolean): void;
  /**
   * 释放模型自己的 GPU 资源（几何 / 材质）。仅「每实例独立建模」的对象提供
   * （生物）；掉落物网格是缓存共享的，绝不能 dispose。
   */
  dispose?(): void;
}

export type EntityFactory = (event: EntitySpawnEvent) => RemoteEntityLike | null;

interface Entry {
  readonly like: RemoteEntityLike;
  /** 目标点（最新一帧网络位置） */
  readonly pos: THREE.Vector3;
  /** 目标朝向角（最新一帧网络值，不参与插值状态） */
  targetYaw: number;
  /** 动画相位：只在有位移时累加，停住即停腿 */
  animPhase: number;
  /** 基础缩放（受击反馈只会临时偏离它） */
  baseScale: number;
  /** 受击反馈截止时刻（performance.now() 毫秒） */
  hitUntil: number;
  /** 已触发死亡动画（宿主标了 fatal；此后等 DESPAWN 也不立即消失） */
  dying: boolean;
  /** 死亡动画起点（performance.now() 毫秒） */
  deadAt: number;
}

/** 受击反馈时长与幅度：短促的放大脉冲，避免遮挡模型本体 */
const HIT_FLASH_MS = 220;
const HIT_SCALE_BOOST = 1.16;
/** 死亡倒地+淡出时长 */
const DEATH_MS = 500;

/** 与玩家侧一致：新位置趋近速率 */
const APPROACH_RATE = 12;
/** 视为「在移动」的水平速度下限，用于驱动摆动动画 */
const ANIM_SPEED = 0.4;

/** 镜像对象的当前朝向角：rotation.y 里存的是展示角（yaw + π），还原时减掉 */
const currentYaw = (obj: THREE.Object3D): number => obj.rotation.y - Math.PI;

export class RemoteEntityPool {
  private readonly scene: THREE.Scene;
  private readonly factory: EntityFactory;
  private readonly entries = new Map<string, Entry>();

  constructor(scene: THREE.Scene, factory: EntityFactory) {
    this.scene = scene;
    this.factory = factory;
  }

  get size(): number {
    return this.entries.size;
  }

  /**
   * 供联机攻击 / 拾取判定（v6）：零分配遍历最新目标点。
   * 这两个调用点在访客侧都是高频（按住攻击键每帧、每 250ms 一次），
   * 因此刻意不返回 Map——避免每帧造垃圾。宿主收到意图后仍按 netId 复核结算。
   */
  eachTarget(fn: (netId: string, pos: THREE.Vector3) => void): void {
    for (const [id, entry] of this.entries) fn(id, entry.pos);
  }

  /** 宿主权威：新建一个远端实体（生物 / 掉落物） */
  applySpawn(event: EntitySpawnEvent): void {
    if (this.entries.has(event.netId)) this.applyDespawn({ kind: event.kind, netId: event.netId });
    const like = this.factory(event);
    if (!like) return;
    this.entries.set(event.netId, {
      like,
      pos: new THREE.Vector3(event.x, event.y, event.z),
      targetYaw: event.yaw,
      animPhase: 0,
      baseScale: like.object.scale.x || 1,
      hitUntil: 0,
      dying: false,
      deadAt: 0,
    });
    const entry = this.entries.get(event.netId)!;
    this.scene.add(like.object);
    like.object.position.copy(entry.pos);
    like.object.rotation.y = event.yaw + Math.PI;
  }

  applyDespawn(event: EntityDespawnEvent): void {
    const entry = this.entries.get(event.netId);
    if (!entry) return;
    // 已经触发死亡动画的，交给 update 播完倒地淡出，不抢拍
    if (entry.dying) return;
    this.scene.remove(entry.like.object);
    entry.like.dispose?.();
    this.entries.delete(event.netId);
  }

  /** 致死一击（ENTITY_HURT.fatal）：开始倒地淡出，而不是等 DESPAWN 瞬间消失 */
  kill(netId: string): void {
    const entry = this.entries.get(netId);
    if (!entry || entry.dying) return;
    entry.dying = true;
    entry.deadAt = globalThis.performance?.now?.() ?? Date.now();
  }

  /** 宿主批量位移：只更新目标点，平滑交给 update */
  applyMove(records: readonly EntityMoveRecord[]): void {
    for (const r of records) {
      const entry = this.entries.get(r.netId);
      if (!entry) continue; // 尚未收到 spawn 的增量直接忽略（帧序保证 spawn 先到）
      entry.pos.set(r.x, r.y, r.z);
      entry.targetYaw = r.yaw;
    }
  }

  /**
   * 受击反馈（v6 联机）：把对应镜像短暂放大，让「打中了」在远端可见。
   * 幂等——同一实体重复触发只延长到当前时刻 + FLASH 时长。
   */
  flash(netId: string): void {
    const entry = this.entries.get(netId);
    if (!entry) return;
    entry.hitUntil = (globalThis.performance?.now?.() ?? Date.now()) + HIT_FLASH_MS;
  }

  update(dt: number): void {
    if (!(dt > 0)) return;
    const alpha = 1 - Math.exp(-APPROACH_RATE * dt);
    const twoPi = Math.PI * 2;
    const now = (globalThis.performance?.now?.() ?? Date.now()) as number;
    // 死亡动画先行：倒地 + 下沉 + 缩小，播完移除（DESPAWN 若已到则被 dying 守卫挡下）。
    // 先确认有需要播的，避免每帧都复制一份 entries 快照（update 是逐帧热路径）。
    let anyDying = false;
    for (const entry of this.entries.values()) {
      if (entry.dying) {
        anyDying = true;
        break;
      }
    }
    for (const [id, entry] of anyDying ? [...this.entries] : []) {
      if (!entry.dying) continue;
      const t = Math.min(1, (now - entry.deadAt) / DEATH_MS);
      entry.like.object.rotation.x = -Math.PI * 0.5 * t;
      entry.like.object.position.y = entry.pos.y - 0.3 * t;
      entry.like.object.scale.setScalar(Math.max(0.0001, entry.baseScale * (1 - 0.4 * t)));
      if (t >= 1) {
        this.scene.remove(entry.like.object);
        entry.like.dispose?.();
        this.entries.delete(id);
      }
    }
    for (const entry of this.entries.values()) {
      const obj = entry.like.object;
      const prevX = obj.position.x;
      const prevZ = obj.position.z;
      obj.position.x += (entry.pos.x - obj.position.x) * alpha;
      obj.position.y += (entry.pos.y - obj.position.y) * alpha;
      obj.position.z += (entry.pos.z - obj.position.z) * alpha;
      // 目标角与当前角分离：每帧都从 targetYaw 重算差值，两帧之间没有新 MOVE 帧也继续转
      const cur = currentYaw(obj);
      const dyaw = ((((entry.targetYaw - cur) % twoPi) + twoPi * 1.5) % twoPi) - Math.PI;
      obj.rotation.y = cur + dyaw * alpha + Math.PI;

      const speed = Math.hypot(obj.position.x - prevX, obj.position.z - prevZ) / Math.max(dt, 1e-4);
      if (speed > ANIM_SPEED) entry.animPhase += dt * 7;
      // 受击脉冲：仅在放大期间设置，结束后归位（不做每帧 setScalar 的常态开销）
      const flashing = now < entry.hitUntil;
      const targetScale = entry.baseScale * (flashing ? HIT_SCALE_BOOST : 1);
      if (Math.abs(obj.scale.x - targetScale) > 1e-4) obj.scale.setScalar(targetScale);
      entry.like.animate?.(entry.animPhase, speed > ANIM_SPEED);
    }
  }

  dispose(): void {
    for (const entry of this.entries.values()) {
      this.scene.remove(entry.like.object);
      entry.like.dispose?.();
    }
    this.entries.clear();
  }
}
