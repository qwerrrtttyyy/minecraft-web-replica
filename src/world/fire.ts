import type * as THREE from 'three';
import { FIRE, flammableChanceOf } from '../core/tuning';
import { type BlockId, blockKey, type System } from '../core/types';
import type { ParticlesLike } from '../server/view/particles';
import type { EventService } from '../services/events';
import { AIR, type BlockRegistry } from './blocks';
import type { World } from './world';

/**
 * 火焰系统（PR3 真实火焰蔓延）。
 *
 * 热源：fire(168) 与 campfire(165)。营火永久不熄，火焰有寿命（默认 18s，±30%）。
 * 跟踪：内部 Map<key, {x,y,z,age,life}>，由玩家周围定期扫描发现 + 自身点燃直接入表。
 * 蔓延：每拍最多处理 maxPerTick 个火源，对 6 邻判定：
 *   1) 邻格本身可燃（实心方块 / 十字面植物）→ 直接引燃该格（烧尽）；
 *   2) 邻格是空气且下方是实心可燃方块 → 引燃该空气格。
 * 伤害：玩家 / 实体脚下方块是火 / 营火时，每 damageInterval 秒造成 damage 点伤害。
 * 水灭：火焰自身格或 6 邻存在液体方块（水）时立即熄灭；营火是火源，不参与水灭火判定。
 * 粒子：每拍每个热源按概率发射火星 / 烟雾，合计受 particleBudget 约束。
 *
 * 火焰是运行时状态：点燃 / 熄灭走 setBlock(..., record=false)，不写玩家编辑差分，
 * 避免污染存档（读档后火焰熄灭）。
 */

/** 扫描垂直半高：玩家脚上下各 8 格（成本受控） */
const SCAN_VERTICAL = 8;
/** 每拍最大 tick 次数，防止异常大 dt 造成单帧卡顿 */
const MAX_TICKS_PER_UPDATE = 8;
/** 6 邻方向（±x / ±y / ±z） */
const DIRS: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/** 热源方块名：火焰与营火 */
export function isHeatBlock(name: string): boolean {
  return name === 'fire' || name === 'campfire';
}

/** 火焰系统伤害回调所需的实体最小结构（Entity 结构兼容） */
export interface FireEntityLike {
  id: number;
  pos: { x: number; y: number; z: number };
  hurt(amount: number, fromX?: number, fromZ?: number): void;
}

export interface FireSystemOptions {
  world: World;
  registry: BlockRegistry;
  events: EventService;
  particles: ParticlesLike;
  /** 对玩家造成伤害（一般接 SurvivalState.damage） */
  hurtPlayer: (amount: number, cause: string) => boolean;
  /** 可注入随机源（测试用确定性 rng） */
  rng?: () => number;
  /** 实体列表提供者（伤害判定用；主装配传 EntityManager.entities） */
  getEntities?: () => readonly FireEntityLike[];
  /**
   * 玩家是否正处于「忙碌」状态（如开着烹饪面板，无法移动）。
   * 为 true 时跳过玩家灼伤，实体伤害不受影响。
   */
  isPlayerBusy?: () => boolean;
}

interface TrackedFire {
  x: number;
  y: number;
  z: number;
  age: number;
  life: number;
}

/**
 * 扫描玩家周围的热源（纯函数，只读世界，便于单测）。
 * 命中回调由调用方决定如何入表，函数本身不持有状态。
 */
export function scanHeatSources(
  world: World,
  registry: BlockRegistry,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  vertical: number,
  onFound: (x: number, y: number, z: number) => void,
): void {
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const z0 = Math.floor(cz);
  const r = Math.max(0, Math.floor(radius));
  const v = Math.max(0, Math.floor(vertical));
  // 热源方块 id 预筛：热路径每拍扫 25×17×25 格，按 id 数值比较可省去逐格
  // registry.get(id).name 的 Map 查找 + 字符串比较（非热源格是绝大多数）。
  const fireId = registry.byNameGet('fire')?.id;
  const campfireId = registry.byNameGet('campfire')?.id;
  // 遍历顺序：x / z 在外、y 在内。y 不改变区块列，把 y 放最内层可让 World.chunkAt 的
  // 单条目区块缓存（见 world.ts）在整条 y 列上命中，避免逐格换列触发 chunkKey 字符串构造 + Map 哈希。
  // 扫描集合与命中结果不变，仅 onFound 的调用顺序不同。
  for (let dx = -r; dx <= r; dx++) {
    const x = x0 + dx;
    for (let dz = -r; dz <= r; dz++) {
      const z = z0 + dz;
      for (let dy = -v; dy <= v; dy++) {
        const y = y0 + dy;
        if (y < 0) continue;
        const id = world.getBlock(x, y, z);
        if (id === AIR) continue;
        if (id === fireId || id === campfireId) onFound(x, y, z);
      }
    }
  }
}

/** 半径 r（切比雪夫距离）内是否有火 / 营火，供刷怪规避用 */
export function isFireNear(world: World, x: number, y: number, z: number, r: number): boolean {
  const reg = world.registry;
  const rr = Math.max(0, Math.floor(r));
  for (let dx = -rr; dx <= rr; dx++) {
    for (let dy = -rr; dy <= rr; dy++) {
      for (let dz = -rr; dz <= rr; dz++) {
        const id = world.getBlock(x + dx, y + dy, z + dz);
        if (id !== AIR && isHeatBlock(reg.get(id).name)) return true;
      }
    }
  }
  return false;
}

export class FireSystem implements System {
  readonly name = 'fire';
  /** 设置页「火焰蔓延」开关：关闭时不蔓延、不点燃，已有火焰仍按寿命燃尽并造成伤害 */
  enabled = true;

  private readonly world: World;
  private readonly registry: BlockRegistry;
  private readonly events: EventService;
  private readonly particles: ParticlesLike;
  private readonly hurtPlayer: (amount: number, cause: string) => boolean;
  private readonly rng: () => number;
  private readonly getEntities: () => readonly FireEntityLike[];
  private readonly isPlayerBusy?: () => boolean;
  private readonly fireId: BlockId;
  private readonly campfireId: BlockId;

  /** 跟踪中的热源（火 + 营火） */
  private readonly tracked = new Map<string, TrackedFire>();
  /** 各实体下次可受伤时刻（Entity.hurt 无无敌帧，由本系统自管计时） */
  private readonly entityDamageAt = new Map<number, number>();
  private scanTimer = 0;
  private damageTimer = 0;
  private time = 0;
  private playerPos: THREE.Vector3 | null = null;

  constructor(opts: FireSystemOptions) {
    this.world = opts.world;
    this.registry = opts.registry;
    this.events = opts.events;
    this.particles = opts.particles;
    this.hurtPlayer = opts.hurtPlayer;
    this.rng = opts.rng ?? Math.random;
    this.getEntities = opts.getEntities ?? (() => []);
    this.isPlayerBusy = opts.isPlayerBusy;
    this.fireId = this.registry.byNameGet('fire')?.id ?? 168;
    this.campfireId = this.registry.byNameGet('campfire')?.id ?? 165;
  }

  /** 跟踪中的热源数量（F3 调试用） */
  get trackedCount(): number {
    return this.tracked.size;
  }

  /**
   * 系统入口。第二参数为玩家位置（main 的 gameplay 系统传入）；
   * engine 若直接调度本系统，传来的数字 elapsed 会被忽略。
   */
  update(dt: number, playerPos?: THREE.Vector3 | number): void {
    if (typeof playerPos !== 'object' || !playerPos) return;
    this.playerPos = playerPos;
    this.time += dt;
    this.scanTimer += dt;
    this.damageTimer += dt;

    // 扫描 / 蔓延 / 寿命 / 粒子：按 scanTick 节拍推进
    let guard = 0;
    while (this.scanTimer >= FIRE.scanTick && guard++ < MAX_TICKS_PER_UPDATE) {
      this.scanTimer -= FIRE.scanTick;
      this.tick();
    }
    // 伤害：按 damageInterval 节拍推进
    if (this.damageTimer >= FIRE.damageInterval) {
      this.damageTimer -= FIRE.damageInterval;
      this.applyDamage();
    }
  }

  /** 一个扫描 / 蔓延节拍 */
  private tick(): void {
    // 1) 发现玩家周围的新热源
    if (this.playerPos) {
      scanHeatSources(
        this.world,
        this.registry,
        this.playerPos.x,
        this.playerPos.y,
        this.playerPos.z,
        FIRE.scanRadius,
        SCAN_VERTICAL,
        (x, y, z) => this.track(x, y, z),
      );
    }

    // 2) 老化 + 支撑检查 + 移除已消失条目
    for (const [key, e] of this.tracked) {
      const id = this.world.getBlock(e.x, e.y, e.z);
      if (!isHeatBlock(this.registry.get(id).name)) {
        this.tracked.delete(key);
        continue;
      }
      // 营火是火源：永久不熄，也不参与水灭火判定
      if (id === this.campfireId) continue;
      // 火焰自身格或 6 邻有水（液体方块）→ 立即熄灭
      if (this.hasAdjacentLiquid(e.x, e.y, e.z)) {
        this.extinguish(e.x, e.y, e.z, 'water');
        continue;
      }
      e.age += FIRE.scanTick;
      if (e.age >= e.life) {
        this.extinguish(e.x, e.y, e.z, 'lifetime');
        continue;
      }
      // 火焰失去下方固体支撑则熄灭
      if (!this.registry.isSolid(this.world.getBlock(e.x, e.y - 1, e.z))) {
        this.extinguish(e.x, e.y, e.z, 'unsupported');
      }
    }

    // 3) 蔓延（开关关闭时只燃尽、不引燃）
    if (this.enabled) {
      // 先快照再蔓延：点燃会向 tracked 插入新条目，
      // 边遍历边插入会让新火在同一拍内连锁引爆，火势失控。
      const sources: TrackedFire[] = [];
      for (const e of this.tracked.values()) sources.push(e);
      let budget = FIRE.maxPerTick;
      for (const e of sources) {
        // 先确认源仍然有效，再占用预算：被跳过的陈旧源不该消耗蔓延额度
        if (!this.tracked.has(blockKey(e.x, e.y, e.z))) continue;
        if (budget-- <= 0) break;
        this.spreadFrom(e.x, e.y, e.z);
      }
    }

    // 4) 火源粒子氛围：火星（暖色、小概率）+ 烟雾（灰色、更慢、更长寿命，从火焰上方飘出）。
    //    每拍粒子调用合计受 particleBudget 约束，避免火势大时粒子爆炸。
    if (this.particles.enabled) {
      let budget = FIRE.particleBudget;
      for (const e of this.tracked.values()) {
        if (budget <= 0) break;
        if (this.rng() < FIRE.sparkChance) {
          this.particles.burst(e.x + 0.5, e.y + 0.6, e.z + 0.5, [1, 0.55, 0.15], 1, 0.25, 0.8);
          budget--;
        }
        if (budget <= 0) break;
        if (this.rng() < FIRE.smokeChance) {
          this.particles.burst(e.x + 0.5, e.y + 0.9, e.z + 0.5, [0.32, 0.32, 0.32], 1, 0.15, 0.3, 2.5);
          budget--;
        }
      }
    }
  }

  /** 把发现的热源加入跟踪（已存在则跳过） */
  private track(x: number, y: number, z: number): void {
    x = this.world.planet?.wrapBlock?.(x) ?? x;
    z = this.world.planet?.wrapBlock?.(z) ?? z;
    const key = blockKey(x, y, z);
    if (this.tracked.has(key)) return;
    const id = this.world.getBlock(x, y, z);
    const life = id === this.campfireId ? Number.POSITIVE_INFINITY : this.rollLife();
    this.tracked.set(key, { x, y, z, age: 0, life });
  }

  /** 火焰寿命：默认 18s，按 rng ±30% 波动 */
  private rollLife(): number {
    return FIRE.lifetime * (0.7 + this.rng() * 0.6);
  }

  /** 单个火源向 6 邻蔓延 */
  private spreadFrom(x: number, y: number, z: number): void {
    for (const [dx, dy, dz] of DIRS) {
      const nx = x + dx;
      const ny = y + dy;
      const nz = z + dz;
      const nid = this.world.getBlock(nx, ny, nz);
      if (nid === this.fireId || nid === this.campfireId) continue;

      // 1) 邻格本身可燃（原木 / 树叶 / 花草等，含十字面植物）→ 直接引燃该格。
      //    正下方除外：那是火焰的支撑，烧掉它会让火焰立刻失去立足点而自熄。
      if (dy !== -1) {
        const selfChance = flammableChanceOf(this.registry.get(nid).name);
        if (selfChance !== undefined) {
          if (this.rng() < selfChance * FIRE.spreadScale) this.igniteCell(nx, ny, nz);
          continue;
        }
      }

      // 2) 邻格是空气，且下方是实心可燃方块 → 引燃该空气格（地面火横向铺开）。
      //    dy === -1 时该分支不可达：火焰能留在 tracked 里说明正下方是实心支撑，
      //    正下方空气的火焰已在上面支撑判定中熄灭，因此这里不会再遇到 nid === AIR。
      if (nid !== AIR) continue;
      const below = this.world.getBlock(nx, ny - 1, nz);
      if (!this.registry.isSolid(below)) continue;
      const chance = flammableChanceOf(this.registry.get(below).name);
      if (chance === undefined) continue;
      if (this.rng() < chance * FIRE.spreadScale) this.igniteCell(nx, ny, nz);
    }
  }

  /** 把一个已判定为可燃（或空气）的格子变成火焰（不写编辑差分） */
  private igniteCell(x: number, y: number, z: number): void {
    const cur = this.world.getBlock(x, y, z);
    if (cur === this.fireId || cur === this.campfireId) return;
    // setBlock 在 y<1 等非法格返回 false：此时不能入表，也不能发点燃事件
    if (!this.world.setBlock(x, y, z, this.fireId, false)) return;
    x = this.world.planet?.wrapBlock?.(x) ?? x;
    z = this.world.planet?.wrapBlock?.(z) ?? z;
    this.tracked.set(blockKey(x, y, z), { x, y, z, age: 0, life: this.rollLife() });
    this.events.emit('fire:ignite', { x, y, z });
  }

  /** 火焰自身格或 6 邻是否存在液体方块（水灭火判定，只对 fire 调用） */
  private hasAdjacentLiquid(x: number, y: number, z: number): boolean {
    if (this.registry.get(this.world.getBlock(x, y, z)).liquid) return true;
    for (const [dx, dy, dz] of DIRS) {
      const id = this.world.getBlock(x + dx, y + dy, z + dz);
      if (id !== AIR && this.registry.get(id).liquid) return true;
    }
    return false;
  }

  /** 熄灭火焰（寿命到期 / 失去支撑 / 遇水），营火不会走到这里 */
  private extinguish(x: number, y: number, z: number, cause: 'lifetime' | 'unsupported' | 'water'): void {
    const key = blockKey(x, y, z);
    if (this.world.getBlock(x, y, z) === this.fireId) {
      this.world.setBlock(x, y, z, AIR, false);
      this.events.emit('fire:extinguish', { x, y, z, cause });
    }
    this.tracked.delete(key);
  }

  /** 雨天灭火：雨相当于持续的水，熄灭暴露的 fire；营火免疫（本就不在 tracked 里） */
  rainTick(intensity: number): void {
    if (!(intensity > 0)) return;
    for (const [key, f] of [...this.tracked]) {
      if (this.world.getBlock(f.x, f.y, f.z) !== this.fireId) {
        this.tracked.delete(key);
        continue;
      }
      this.extinguish(f.x, f.y, f.z, 'water');
    }
  }

  /** 玩家 / 实体灼烧伤害节拍 */
  private applyDamage(): void {
    const p = this.playerPos;
    // 玩家忙碌（烹饪面板打开、无法移动）时豁免灼伤，避免「不能动却挨打」；
    // 实体伤害不受此豁免影响。
    if (p && this.isPlayerBusy?.() !== true && this.isHeatAt(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))) {
      this.hurtPlayer(FIRE.damage, '火焰');
    }

    const entities = this.getEntities();
    // 清理过期条目，避免生物死亡 / 离场后 Map 无限增长（实体为空时也要做）
    if (this.entityDamageAt.size > 64) {
      for (const [id, at] of this.entityDamageAt) {
        if (at < this.time - 5) this.entityDamageAt.delete(id);
      }
    }
    if (entities.length === 0) return;
    for (const e of entities) {
      const bx = Math.floor(e.pos.x);
      const by = Math.floor(e.pos.y);
      const bz = Math.floor(e.pos.z);
      if (!this.isHeatAt(bx, by, bz)) continue;
      const next = this.entityDamageAt.get(e.id) ?? 0;
      if (this.time < next) continue;
      e.hurt(FIRE.damage, bx, bz);
      this.entityDamageAt.set(e.id, this.time + FIRE.damageInterval);
    }
  }

  private isHeatAt(x: number, y: number, z: number): boolean {
    const id = this.world.getBlock(x, y, z);
    return id !== AIR && isHeatBlock(this.registry.get(id).name);
  }
}
