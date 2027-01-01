import * as THREE from 'three';
import { RANGED } from '../core/tuning';
import type { AtlasLike } from '../server/view/atlas';
import type { ParticlesLike } from '../server/view/particles';
import type { EventService } from '../services/events';
import type { World } from '../world/world';
import type { EntityManager } from './entity';

/**
 * 箭矢投射物（内容更新：弓箭）。
 *
 * 纯数据 + three 表现分离：飞行 / 命中判定只依赖 World 与 EntityManager.raycast，
 * 不触碰 DOM；网格几何与材质由管理器共享，命中即回收，避免逐支创建 GPU 资源。
 */

const UP = new THREE.Vector3(0, 1, 0);

/** 投射物可选参数：初速 / 重力 / 击退倍率 / 贴图 tile / 命中粒子颜色 / 射手归属 */
export interface ProjectileOpts {
  speed?: number;
  gravity?: number;
  knockback?: number;
  tile?: string;
  color?: [number, number, number];
  /** 'player'（默认）只打生物；'mob' 会额外判定玩家命中 */
  owner?: 'player' | 'mob';
  /** 发射时跳过的实体 id（怪物箭矢不命中射手自身） */
  ignoreEntityId?: number;
}

/** 怪物箭矢的玩家命中接入点：未注入时怪物箭只会插在方块 / 生物上 */
export interface PlayerTarget {
  pos: THREE.Vector3;
  width: number;
  height: number;
  onHit(damage: number, fromX: number, fromZ: number, knockback: number): void;
}

export class ArrowManager {
  private readonly arrows: Arrow[] = [];
  private readonly dir = new THREE.Vector3();
  /** 非箭投射物（如雪球）的几何与材质按需懒加载并共享 */
  private readonly projectiles = new Map<string, { geo: THREE.BufferGeometry; mat: THREE.MeshBasicMaterial }>();
  /** 怪物箭矢命中玩家所需的接入点（由组装根注入） */
  playerTarget: PlayerTarget | null = null;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly atlas: AtlasLike,
    private readonly world: World,
    private readonly entities: EntityManager,
    private readonly events: EventService,
    private readonly particles: ParticlesLike,
  ) {}

  private projectileFor(tile: string): { geo: THREE.BufferGeometry; mat: THREE.MeshBasicMaterial } {
    let p = this.projectiles.get(tile);
    if (!p) {
      p = {
        geo: this.atlas.makeItemGeometry(tile),
        mat: new THREE.MeshBasicMaterial({ map: this.atlas.texture, vertexColors: true, alphaTest: 0.5 }),
      };
      this.projectiles.set(tile, p);
    }
    return p;
  }

  get count(): number {
    return this.arrows.length;
  }

  /** 从眼睛位置沿视线射出投射物；damage 为命中生物造成的伤害，opts 覆盖初速 / 重力 / 击退 / 外观 */
  shoot(origin: THREE.Vector3, direction: THREE.Vector3, damage = RANGED.arrowDamage, opts: ProjectileOpts = {}): void {
    const proj = this.projectileFor(opts.tile ?? 'arrow');
    const dir = this.dir.copy(direction).normalize();
    const arrow = new Arrow(
      origin.clone().addScaledVector(dir, 0.6),
      dir.clone().multiplyScalar(opts.speed ?? RANGED.arrowSpeed),
      damage,
      new THREE.Mesh(proj.geo, proj.mat),
      opts.gravity ?? RANGED.arrowGravity,
      opts.knockback ?? 1,
      opts.color ?? [0.9, 0.25, 0.2],
      opts.owner ?? 'player',
      opts.ignoreEntityId,
    );
    arrow.mesh.scale.setScalar(0.16);
    arrow.orient();
    this.scene.add(arrow.mesh);
    this.arrows.push(arrow);
    this.events.emit('arrow:shoot', { x: arrow.pos.x, y: arrow.pos.y, z: arrow.pos.z });
  }

  /** 推进所有箭矢；暂停 / 标题时传 playing=false 直接跳过 */
  update(dt: number, playing: boolean): void {
    if (!playing) return;
    for (let i = this.arrows.length - 1; i >= 0; i--) {
      const arrow = this.arrows[i];
      arrow.update(dt, this.world, this.entities, this.particles, this.events, this.playerTarget);
      if (arrow.done) {
        this.scene.remove(arrow.mesh);
        this.arrows.splice(i, 1);
      }
    }
  }

  /** 退出到标题 / 读档：清场，不触发命中 */
  clear(): void {
    for (const arrow of this.arrows) this.scene.remove(arrow.mesh);
    this.arrows.length = 0;
  }

  dispose(): void {
    this.clear();
    for (const p of this.projectiles.values()) {
      p.geo.dispose();
      p.mat.dispose();
    }
    this.projectiles.clear();
  }
}

class Arrow {
  readonly mesh: THREE.Mesh;
  done = false;
  private life = RANGED.arrowLifetime;
  private readonly step = new THREE.Vector3();
  private readonly next = new THREE.Vector3();

  constructor(
    readonly pos: THREE.Vector3,
    readonly vel: THREE.Vector3,
    readonly damage: number,
    mesh: THREE.Mesh,
    private readonly gravity: number = RANGED.arrowGravity,
    private readonly knockback = 1,
    private readonly hitColor: [number, number, number] = [0.9, 0.25, 0.2],
    private readonly owner: 'player' | 'mob' = 'player',
    private readonly ignoreEntityId?: number,
  ) {
    this.mesh = mesh;
    this.mesh.position.copy(pos);
  }

  orient(): void {
    const dir = this.step.copy(this.vel).normalize();
    this.mesh.quaternion.setFromUnitVectors(UP, dir);
  }

  update(
    dt: number,
    world: World,
    entities: EntityManager,
    particles: ParticlesLike,
    events: EventService,
    player: PlayerTarget | null = null,
  ): void {
    this.vel.y -= this.gravity * dt;
    this.step.copy(this.vel).multiplyScalar(dt);
    const dist = this.step.length();
    if (dist > 1e-6) {
      this.step.divideScalar(dist);
      const blockHit = world.raycast(this.pos, this.step, dist);
      const entityHit = entities.raycast(this.pos, this.step, dist, this.ignoreEntityId);
      const playerT =
        this.owner === 'mob' && player
          ? segmentBox(this.pos, this.step, dist, player.pos, player.width / 2, player.height)
          : null;
      const blockT = blockHit ? blockHit.dist : null;
      const entityT = entityHit ? entityHit.dist : null;
      const nearest = Math.min(blockT ?? Infinity, entityT ?? Infinity, playerT ?? Infinity);
      if (playerT !== null && player && playerT === nearest) {
        player.onHit(this.damage, this.pos.x, this.pos.z, this.knockback);
        particles.burst(player.pos.x, player.pos.y + player.height * 0.6, player.pos.z, this.hitColor, 8, 0.14, 2.2);
        events.emit('arrow:hit', { kind: 'player' });
        this.done = true;
        return;
      }
      if (entityHit && entityT === nearest) {
        entityHit.entity.hurt(this.damage, this.pos.x, this.pos.z, this.knockback, this.owner === 'player');
        particles.burst(
          entityHit.entity.pos.x,
          entityHit.entity.pos.y + entityHit.entity.height * 0.6,
          entityHit.entity.pos.z,
          this.hitColor,
          8,
          0.14,
          2.2,
        );
        events.emit('arrow:hit', { kind: 'entity', type: entityHit.entity.type.id });
        this.done = true;
        return;
      }
      if (blockHit && blockT === nearest) {
        this.next.copy(this.pos).addScaledVector(this.step, blockHit.dist);
        particles.burst(this.next.x, this.next.y, this.next.z, [0.8, 0.78, 0.7], 5, 0.1, 1.4);
        events.emit('arrow:hit', { kind: 'block', x: blockHit.x, y: blockHit.y, z: blockHit.z });
        this.done = true;
        return;
      }
    }
    this.pos.addScaledVector(this.vel, dt);
    this.mesh.position.copy(this.pos);
    this.orient();
    this.life -= dt;
    if (this.life <= 0 || this.pos.y < 0) this.done = true;
  }
}

/**
 * 射线与竖直 AABB（脚底为原点）求交：返回 [0, dist] 内的进入距离，未命中返回 null。
 * 怪物箭矢命中玩家用（玩家 AABB 每帧在变，不能复用 EntityManager.raycast）。
 */
function segmentBox(
  origin: THREE.Vector3,
  dir: THREE.Vector3,
  dist: number,
  feet: THREE.Vector3,
  half: number,
  height: number,
): number | null {
  const axes: [number, number, number, number][] = [
    [origin.x, dir.x, feet.x - half, feet.x + half],
    [origin.y, dir.y, feet.y, feet.y + height],
    [origin.z, dir.z, feet.z - half, feet.z + half],
  ];
  let tmin = 0;
  let tmax = dist;
  for (const [o, d, lo, hi] of axes) {
    if (Math.abs(d) < 1e-8) {
      if (o < lo || o > hi) return null;
      continue;
    }
    let t1 = (lo - o) / d;
    let t2 = (hi - o) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  return tmin;
}
