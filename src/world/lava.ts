/**
 * 岩浆 / 熔岩喷涌系统（1.6.14「岩浆湖洞与熔岩喷涌」）。
 *
 * 岩浆是液体方块：既有 liquid / transparentPass / 光照管线负责渲染与游泳，
 * 危害（灼伤 / 引燃）与「熔岩喷涌口」的周期喷涌由本系统统一处理。
 *
 * 设计要点：
 * - 只扫描玩家附近已生成区块，不全图扫描；与 FireSystem 同节拍（0.25s / 0.5s）。
 * - 引燃 / 喷涌写入都走 record=false：火焰与瞬时喷涌不污染存档差分（读档后火焰熄灭、
 *   喷涌落回岩浆洞本样）。
 * - 随机走确定性整数哈希（不使用 Math.random），同一 seed + 同坐标 + 同日稳定。
 * - 喷涌口的喷涌由 lavaVentErupts 决定相位 / 强度；本系统只做「触发 + 写入 + 粒子」。
 */

import type * as THREE from 'three';
import { flammableChanceOf, LAVA } from '../core/tuning';
import { type BlockId, blockKey, type System } from '../core/types';
import type { ParticlesLike } from '../server/view/particles';
import type { EventService } from '../services/events';
import { AIR, type BlockRegistry } from './blocks';
import type { FireEntityLike } from './fire';
import { lavaVentErupts } from './lavaEruption';
import type { World } from './world';

export interface LavaSystemOptions {
  world: World;
  registry: BlockRegistry;
  events: EventService;
  particles: ParticlesLike;
  /** 玩家位置（general gameplay 系统传入；缺省时用 lastPlayerPos） */
  getEntities?: () => readonly FireEntityLike[];
  /** 对玩家造成伤害（一般接 SurvivalState.damage） */
  hurtPlayer: (amount: number, cause: string) => boolean;
  /** 玩家是否被面板占用：占用时跳过玩家自身灼伤，实体伤害不受影响 */
  isPlayerBusy?: () => boolean;
  /** 当前游戏日（喷涌相位用） */
  getDay: () => number;
  /** 世界种子（确定性哈希用） */
  seed: number;
}

export interface LavaEntityLike {
  id: number;
  pos: { x: number; y: number; z: number };
  hurt: (amount: number, fromX?: number, fromZ?: number) => void;
}

/** 6 邻方向（±x / ±y / ±z） */
const DIRS: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/** 稳定 [0,1) 哈希：同一 seed + tick + 坐标固定 */
function hash01(seed: number, tick: number, x: number, y: number, z: number): number {
  let h = Math.imul(seed ^ 0x1a5e, 2246822519);
  h = Math.imul(h ^ Math.imul(tick + 1, 3266489917), 668265263);
  h = Math.imul(h ^ Math.imul(x + 1013, 2246822519), 668265263);
  h = Math.imul(h ^ Math.imul(y + 211, 3266489917), 668265263);
  h = Math.imul(h ^ Math.imul(z + 307, 668265263), 2246822519);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** 喷涌写入的瞬时 lava：到期后写回 air（record=false，不碰存档差分） */
interface TransientLava {
  x: number;
  y: number;
  z: number;
  expire: number;
}

export class LavaSystem implements System {
  readonly name = 'lava';
  /** 与「天气与季节」总闸联动：关闭时不灼伤 / 不点燃 / 不喷涌 */
  enabled = true;

  private readonly world: World;
  private readonly registry: BlockRegistry;
  private readonly events: EventService;
  private readonly particles: ParticlesLike;
  private readonly hurtPlayer: (amount: number, cause: string) => boolean;
  private readonly getEntities: () => readonly FireEntityLike[];
  private readonly isPlayerBusy: () => boolean;
  private readonly getDay: () => number;
  private readonly seed: number;

  private readonly lavaId: BlockId;
  private readonly magmaId: BlockId;
  private readonly fountainId: BlockId;

  private readonly transient = new Map<string, TransientLava>();
  /** 每口喷涌口已喷涌的周期 + 相位，避免同一天反复触发 */
  private readonly lastVentEruption = new Map<string, string>();
  private scanTimer = 0;
  private damageTimer = 0;
  private time = 0;
  private playerPos: THREE.Vector3 | null = null;

  constructor(opts: LavaSystemOptions) {
    this.world = opts.world;
    this.registry = opts.registry;
    this.events = opts.events;
    this.particles = opts.particles;
    this.hurtPlayer = opts.hurtPlayer;
    this.getEntities = opts.getEntities ?? (() => []);
    this.isPlayerBusy = opts.isPlayerBusy ?? (() => false);
    this.getDay = opts.getDay;
    this.seed = opts.seed;
    this.lavaId = this.registry.byNameGet('lava')?.id ?? 458;
    this.magmaId = this.registry.byNameGet('magma_block')?.id ?? 459;
    this.fountainId = this.registry.byNameGet('lava_fountain')?.id ?? 463;
  }

  /** 诊断用：当前有效的瞬时喷涌块数 */
  get transientCount(): number {
    return this.transient.size;
  }

  update(dt: number, playerPos?: THREE.Vector3 | number): void {
    if (typeof playerPos === 'number') {
      // engine 直接调度时传 elapsed 秒：忽略，保留上一次玩家位置
    } else if (playerPos) {
      this.playerPos = playerPos;
    }
    if (!this.playerPos) return;
    this.time += dt;

    // 总闸关闭时不产生新的灼伤 / 引燃 / 喷涌；已写入的瞬时 lava 仍按时清理。
    if (!this.enabled) {
      this.expireTransient();
      return;
    }

    this.scanTimer += dt;
    this.damageTimer += dt;

    let guard = 0;
    while (this.scanTimer >= LAVA.scanTick && guard++ < 8) {
      this.scanTimer -= LAVA.scanTick;
      this.scan();
    }
    if (this.damageTimer >= LAVA.damageInterval) {
      this.damageTimer -= LAVA.damageInterval;
      this.applyDamage();
    }
    this.expireTransient();
  }

  /** 一个扫描 / 引燃 / 喷涌节拍 */
  private scan(): void {
    const p = this.playerPos;
    if (!p) return;
    const x0 = Math.floor(p.x);
    const y0 = Math.floor(p.y);
    const z0 = Math.floor(p.z);
    const r = LAVA.scanRadius;
    const v = LAVA.scanVertical;
    const day = this.getDay();

    let ignited = 0;
    let particles = 0;

    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dy = -v; dy <= v; dy++) {
          const x = x0 + dx;
          const y = y0 + dy;
          const z = z0 + dz;
          if (y < 1) continue;
          const id = this.world.getBlock(x, y, z);
          if (id === this.lavaId) {
            if (particles < LAVA.particleBudget) {
              this.emitLavaParticles(x, y, z);
              particles++;
            }
            // 引燃周围可燃方块（不含岩浆本身）
            if (ignited < LAVA.maxIgnitePerTick) {
              ignited += this.igniteNeighbors(x, y, z, LAVA.maxIgnitePerTick - ignited);
            }
          } else if (id === this.fountainId) {
            // 熔岩喷涌口：按「种子 + 坐标 + 日」的相位 / 强度喷涌
            const phase = lavaVentErupts(this.seed, x, y, z, day);
            if (phase.active) {
              const ventKey = `${x},${y},${z}`;
              const triggerKey = `${phase.cycle},${phase.phase}`;
              if (this.lastVentEruption.get(ventKey) !== triggerKey) {
                this.lastVentEruption.set(ventKey, triggerKey);
                this.eruptVent(x, y, z, phase.intensity);
              }
            }
          }
        }
      }
    }
  }

  /** 引燃 6 邻内可燃方块（含空气 + 下方可燃支撑），返回本次实际点燃数 */
  private igniteNeighbors(x: number, y: number, z: number, budget: number): number {
    let ignited = 0;
    for (const [dx, dy, dz] of DIRS) {
      if (ignited >= budget) break;
      if (dy === -1) continue;
      const nx = x + dx;
      const ny = y + dy;
      const nz = z + dz;
      const id = this.world.getBlock(nx, ny, nz);
      if (id === AIR) {
        const below = this.world.getBlock(nx, ny - 1, nz);
        const chance = flammableChanceOf(this.registry.get(below).name);
        if (chance === undefined) continue;
        if (hash01(this.seed, Math.floor(this.time * 1000), nx, ny, nz) < chance * LAVA.igniteChance) {
          this.setFire(nx, ny, nz);
          ignited++;
        }
        continue;
      }
      const chance = flammableChanceOf(this.registry.get(id).name);
      if (chance === undefined) continue;
      if (hash01(this.seed, Math.floor(this.time * 1000), nx, ny, nz) < chance * LAVA.igniteChance) {
        this.setFire(nx, ny, nz);
        ignited++;
      }
    }
    return ignited;
  }

  private setFire(x: number, y: number, z: number): void {
    if (y < 1) return;
    const id = this.registry.byNameGet('fire')?.id;
    if (id === undefined) return;
    if (!this.world.setBlock(x, y, z, id, false)) return;
    this.events.emit('fire:ignite', { x, y, z });
  }

  private emitLavaParticles(x: number, y: number, z: number): void {
    if (!this.particles.enabled) return;
    this.particles.burst(x + 0.5, y + 0.6, z + 0.5, [1, 0.38, 0.06], 1, 0.4, 0.8, 0.6);
  }

  /** 熔岩喷涌口：向上 + 四周短暂喷出 lava（record=false），到期写回 air */
  private eruptVent(x: number, y: number, z: number, intensity: number): void {
    const count = Math.max(1, Math.round(2 + intensity * 2));
    const targets: [number, number, number][] = [
      [x, y + 1, z],
      [x + 1, y + 1, z],
      [x - 1, y + 1, z],
      [x, y + 2, z],
    ];
    const placed: TransientLava[] = [];
    for (let i = 0; i < Math.min(count, targets.length); i++) {
      const [tx, ty, tz] = targets[i];
      if (this.world.getBlock(tx, ty, tz) !== AIR) continue;
      if (!this.world.setBlock(tx, ty, tz, this.lavaId, false)) continue;
      placed.push({ x: tx, y: ty, z: tz, expire: this.time + 8 + (1 - intensity) * 4 });
    }
    for (const t of placed) this.transient.set(blockKey(t.x, t.y, t.z), t);

    this.events.emit('lava:vent:eruption', {
      x,
      y,
      z,
      day: this.getDay(),
      intensity,
      blocks: placed.length,
    });

    const n = this.particles.enabled ? 8 : 0;
    if (n > 0) {
      this.particles.burst(x + 0.5, y + 1.4, z + 0.5, [1, 0.45, 0.08], n, 1.4, 2.4, 1.6);
      this.particles.burst(x + 0.5, y + 0.8, z + 0.5, [1, 0.18, 0.03], Math.max(2, n - 3), 1.0, 1.6, 1.2);
    }
  }

  private expireTransient(): void {
    for (const [key, t] of this.transient) {
      if (this.time < t.expire) continue;
      this.transient.delete(key);
      // 只清理本次喷涌写入的 lava；玩家 / 其他系统改过的不再动
      if (this.world.getBlock(t.x, t.y, t.z) === this.lavaId) {
        this.world.setBlock(t.x, t.y, t.z, AIR, false);
      }
    }
  }

  private applyDamage(): void {
    const p = this.playerPos;
    if (p && !this.isPlayerBusy()) {
      const hazard = this.contactHazard(p.x, p.y, p.z);
      if (hazard) {
        this.hurtPlayer(hazard === 'lava' ? LAVA.damage : LAVA.magmaDamage, hazard === 'lava' ? '岩浆' : '岩浆块');
      }
    }

    const ents = this.getEntities();
    for (const e of ents) {
      const hazard = this.contactHazard(e.pos.x, e.pos.y, e.pos.z);
      if (!hazard) continue;
      e.hurt(hazard === 'lava' ? LAVA.damage : LAVA.magmaDamage, Math.floor(e.pos.x), Math.floor(e.pos.z));
    }
  }

  /**
   * 接触判定：岩浆检查脚 / 身体两格；岩浆块是实心地面，检查脚下与脚部格。
   * 扫描半径只负责引燃、粒子与喷涌，不能让数格之外的岩浆造成伤害。
   */
  private contactHazard(x: number, y: number, z: number): 'lava' | 'magma' | null {
    const bx = Math.floor(x);
    const bz = Math.floor(z);
    const feetY = Math.floor(y);
    const groundY = Math.floor(y - 0.05);

    for (const by of [feetY, feetY + 1]) {
      if (this.world.getBlock(bx, by, bz) === this.lavaId) return 'lava';
    }
    for (const by of [groundY, feetY]) {
      if (this.world.getBlock(bx, by, bz) === this.magmaId) return 'magma';
    }
    return null;
  }
}
