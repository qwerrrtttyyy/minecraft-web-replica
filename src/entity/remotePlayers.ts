/**
 * 远端玩家渲染（v1.7.1-alpha.1「独乐不如众乐」PR-2）。
 *
 * 数据面来自 `MultiplayerLink.getRemotePositions()`（键 = peerId，宿主与访客同源），
 * 本类只做一件事——把最新位置**平滑趋近**到目标并驱动复用来的 `PlayerModel`。
 * 不写世界、不参与权威、不解析协议：位置是高频低价值数据，丢一帧下一帧补上。
 *
 * 某 peer 从源表消失（掉线 / 被移除）时立即摘掉它的模型；其余情况只做插值，
 * 不做外推——15Hz 采样下趋近本身已足够平滑，外推只会在卡顿时暴露假动作。
 *
 * 生命周期由插件负责（setup 时 new、注册进调度器；dispose 时摘除并销毁模型）。
 */
import * as THREE from 'three';
import type { NetPosition } from '../services/replay/position';
import { PlayerModel } from './models';

/** 新位置趋近速率（指数平滑）：越大越跟手，但抖动也越明显 */
const APPROACH_RATE = 12;

/** 远端头像的最小表现面：真实实现是复用 `PlayerModel`，测试可注入替身 */
export interface RemoteAvatarModel {
  readonly group: THREE.Group;
  update(pos: THREE.Vector3, yaw: number, walkPhase: number, moving: boolean, swing: number, pitch: number): void;
  /** 释放该实例自己的 GPU 资源；PlayerModel 每实例新建材质，离场必须调 */
  dispose?(): void;
}

interface RemoteAvatar {
  readonly model: RemoteAvatarModel;
  readonly pos: THREE.Vector3;
  yaw: number;
  pitch: number;
  moving: boolean;
  walkPhase: number;
  /** 受击反馈截止时刻（performance.now() 毫秒） */
  hitUntil: number;
}

/** 队友受击红闪（缩放脉冲）：时长与幅度同实体镜像一致 */
const HIT_FLASH_MS = 220;
const HIT_SCALE_BOOST = 1.16;

export class RemotePlayerRenderer {
  private readonly scene: THREE.Scene;
  private readonly source: () => ReadonlyMap<string, NetPosition>;
  private readonly createModel: () => RemoteAvatarModel;
  private readonly avatars = new Map<string, RemoteAvatar>();

  constructor(
    scene: THREE.Scene,
    source: () => ReadonlyMap<string, NetPosition>,
    createModel: () => RemoteAvatarModel = () => new PlayerModel(),
  ) {
    this.scene = scene;
    this.source = source;
    this.createModel = createModel;
  }

  /** 每帧调用：读最新位置表 → 增删头像 → 平滑趋近 → 驱动模型 */
  update(dt: number): void {
    if (!(dt > 0)) return;
    const latest = this.source();

    // 源里已消失的 peer：立即移除（掉线 / 成员被清理）
    for (const [id, avatar] of this.avatars) {
      if (!latest.has(id)) {
        this.scene.remove(avatar.model.group);
        avatar.model.dispose?.();
        this.avatars.delete(id);
      }
    }

    const alpha = 1 - Math.exp(-APPROACH_RATE * dt);
    const twoPi = Math.PI * 2;
    for (const [id, next] of latest) {
      let avatar = this.avatars.get(id);
      if (!avatar) {
        avatar = {
          model: this.createModel(),
          pos: new THREE.Vector3(next.x, next.y, next.z),
          yaw: next.yaw,
          pitch: next.pitch,
          moving: next.moving,
          walkPhase: 0,
          hitUntil: 0,
        };
        this.avatars.set(id, avatar);
        this.scene.add(avatar.model.group);
      }
      avatar.pos.x += (next.x - avatar.pos.x) * alpha;
      avatar.pos.y += (next.y - avatar.pos.y) * alpha;
      avatar.pos.z += (next.z - avatar.pos.z) * alpha;
      // yaw 按圆周取最短路径，避免 0 / 2π 附近绕远
      const dyaw = ((((next.yaw - avatar.yaw) % twoPi) + twoPi * 1.5) % twoPi) - Math.PI;
      avatar.yaw += dyaw * alpha;
      avatar.pitch += (next.pitch - avatar.pitch) * alpha;
      avatar.moving = next.moving;
      if (avatar.moving) avatar.walkPhase += dt * 9;
      const now = (globalThis.performance?.now?.() ?? Date.now()) as number;
      const flashing = now < avatar.hitUntil;
      const targetScale = flashing ? HIT_SCALE_BOOST : 1;
      if (Math.abs(avatar.model.group.scale.x - targetScale) > 1e-4) {
        avatar.model.group.scale.setScalar(targetScale);
      }
      avatar.model.update(avatar.pos, avatar.yaw + Math.PI, avatar.walkPhase, avatar.moving, 0, avatar.pitch);
    }
  }

  /** 队友受击反馈：该 peer 的头像短暂放大（目标未知时静默忽略） */
  flash(id: string): void {
    const avatar = this.avatars.get(id);
    if (!avatar) return;
    avatar.hitUntil = (globalThis.performance?.now?.() ?? Date.now()) + HIT_FLASH_MS;
  }

  /** 卸载：摘掉全部模型并释放各自 GPU 资源 */
  dispose(): void {
    for (const avatar of this.avatars.values()) {
      this.scene.remove(avatar.model.group);
      avatar.model.dispose?.();
    }
    this.avatars.clear();
  }
}
