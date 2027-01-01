import { AI_PERCEPTION, BEES, BREED, MOB_AI, MOB_RANGED, RANGED, VILLAGES } from '../core/tuning';
import type { NodeConfig } from './BehaviorTree';
import type { Locomotion } from './locomotion';
import type { Memory } from './memory';
import type { TickContext } from './Node';
import { cfg, Node, NodeStatus } from './Node';
import { Perception } from './Perception';

/** 节点可挂载的 CraftAPI 视图：按权限裁剪，方法缺失时静默跳过（api 为 unknown，此处集中一次收窄）。 */
type ApiView = Partial<{
  spawnEntity(typeId: string, offset: Vec3, chance: number): void;
  breakBlock(x: number, y: number, z: number): void;
  placeBlock(x: number, y: number, z: number, blockId: number): void;
  playSound(sound: string, volume: number): void;
  findFlower(
    x: number,
    y: number,
    z: number,
    radius: number,
  ): { x: number; y: number; z: number; block: number } | null;
  isFlower(x: number, y: number, z: number): boolean;
  pollinate(x: number, y: number, z: number, amount: number): boolean;
}>;
interface Vec3 {
  x: number;
  y: number;
  z: number;
}
function apiOf(ctx: TickContext): ApiView {
  return (ctx.api as ApiView) ?? {};
}

/** 面向玩家并向前移动；距离 ≤ stopDist 时返回 Success，否则 Running。 */
export class ChasePlayer extends Node {
  readonly speed: number;
  readonly stopDist: number;
  readonly speedFar?: number;
  readonly speedClose?: number;
  readonly closeDist: number;
  /** 'player' 追玩家当前位置；'blackboard' 追黑板里记住的目标点（目标记忆） */
  readonly target: string;
  readonly blackboardKey: string;
  constructor(config: NodeConfig | number = {}, stopDist?: number) {
    super();
    if (typeof config === 'object' && config !== null) {
      this.speed = cfg(config, 'speed', 1);
      this.stopDist = cfg(config, 'stopDist', 2);
      this.speedFar = cfg<number | undefined>(config, 'speedFar', undefined);
      this.speedClose = cfg<number | undefined>(config, 'speedClose', undefined);
      this.closeDist = cfg(config, 'closeDist', 2.2);
      this.target = cfg(config, 'target', 'player');
      this.blackboardKey = cfg(config, 'blackboardKey', 'target');
    } else {
      this.speed = config;
      this.stopDist = stopDist ?? 2;
      this.closeDist = 2.2;
      this.target = 'player';
      this.blackboardKey = 'target';
    }
  }
  tick(ctx: TickContext): NodeStatus {
    let tx = ctx.playerPos.x;
    let tz = ctx.playerPos.z;
    if (this.target === 'blackboard') {
      const t = ctx.blackboard.get<{ x: number; y: number; z: number }>(this.blackboardKey);
      if (!t) {
        ctx.blackboard.set('moving', false);
        ctx.blackboard.set('moveSpeed', 0);
        return NodeStatus.Failure;
      }
      tx = t.x;
      tz = t.z;
    }
    const delta = ctx.deltaXZ?.(ctx.entity.pos.x, ctx.entity.pos.z, tx, tz);
    const dx = delta?.dx ?? tx - ctx.entity.pos.x;
    const dz = delta?.dz ?? tz - ctx.entity.pos.z;
    const d = Math.hypot(dx, dz);
    ctx.blackboard.set('moveYaw', Math.atan2(-dx, -dz));
    if (d <= this.stopDist) {
      ctx.blackboard.set('moving', false);
      ctx.blackboard.set('moveSpeed', 0);
      return NodeStatus.Success;
    }
    let spd = this.speed;
    if (this.speedFar !== undefined && this.speedClose !== undefined)
      spd = d > this.closeDist ? this.speedFar : this.speedClose;
    ctx.blackboard.set('moving', true);
    ctx.blackboard.set('moveSpeed', spd);
    return NodeStatus.Running;
  }
}

/**
 * 目标记忆：看得见玩家就把玩家位置写进黑板 `target`，丢失视线后保留 memory 秒再删除；
 * 玩家死亡立即清空。始终返回 Success，适合放在 parallel 里每帧刷新。
 */
export class TrackPlayer extends Node {
  readonly maxDist: number;
  readonly memory: number;
  readonly key: string;
  private unseen = 0;
  constructor(config: NodeConfig | number = {}) {
    super();
    this.maxDist = typeof config === 'object' && config !== null ? cfg(config, 'maxDist', 26) : config;
    this.memory = cfg(config, 'memory', MOB_AI.memory);
    this.key = cfg(config, 'key', 'target');
  }
  tick(ctx: TickContext): NodeStatus {
    if (ctx.playerDead) {
      ctx.blackboard.del(this.key);
      return NodeStatus.Success;
    }
    const seen = new Perception(ctx.world).canSee(ctx.entity, { pos: ctx.playerPos }, this.maxDist);
    if (seen) {
      this.unseen = 0;
      ctx.blackboard.set(this.key, { x: ctx.playerPos.x, y: ctx.playerPos.y, z: ctx.playerPos.z });
      return NodeStatus.Success;
    }
    if (ctx.blackboard.has(this.key)) {
      this.unseen += ctx.dt;
      if (this.unseen > this.memory) ctx.blackboard.del(this.key);
    }
    return NodeStatus.Success;
  }
  reset(): void {
    this.unseen = 0;
  }
}

/**
 * 远程射击：射程内且有视线时按冷却发 `entity:shoot` 事件（组装根交给 ArrowManager 结算）。
 * 瞄准带抛物线补偿（按飞行时间抬高目标）；冷却中返回 Running，超出射程 / 没有视线返回 Failure。
 */
export class ShootArrow extends Node {
  readonly range: number;
  readonly cooldown: number;
  readonly speed: number;
  readonly damage: number;
  readonly eyeHeight: number;
  private timer = 0;
  constructor(config: NodeConfig = {}) {
    super();
    this.range = cfg(config, 'range', MOB_RANGED.range);
    this.cooldown = cfg(config, 'cooldown', MOB_RANGED.cooldown);
    this.speed = cfg(config, 'speed', MOB_RANGED.speed);
    this.damage = cfg(config, 'damage', MOB_RANGED.damage);
    this.eyeHeight = cfg(config, 'eyeHeight', 1.6);
  }
  tick(ctx: TickContext): NodeStatus {
    this.timer = Math.max(0, this.timer - ctx.dt);
    const e = ctx.entity;
    const ox = e.pos.x;
    const oy = e.pos.y + this.eyeHeight;
    const oz = e.pos.z;
    const delta = ctx.deltaXZ?.(ox, oz, ctx.playerPos.x, ctx.playerPos.z);
    const dx = delta?.dx ?? ctx.playerPos.x - ox;
    const dz = delta?.dz ?? ctx.playerPos.z - oz;
    const d = Math.hypot(dx, dz);
    ctx.blackboard.set('moveYaw', Math.atan2(-dx, -dz));
    if (ctx.playerDead || d > this.range) return NodeStatus.Failure;
    if (!new Perception(ctx.world).canSee(e, { pos: ctx.playerPos }, this.range)) return NodeStatus.Failure;
    if (this.timer > 0) return NodeStatus.Running;
    // 抛物线补偿：箭矢按默认重力下坠，飞行时间内要抬高 gravity·t²/2
    const flight = d / this.speed;
    const dy = ctx.playerPos.y + 1.2 - oy + 0.5 * RANGED.arrowGravity * flight * flight;
    const len = Math.hypot(dx, dy, dz) || 1;
    this.timer = this.cooldown;
    ctx.events.emit('entity:shoot', {
      type: e.type.id,
      id: e.id,
      x: ox,
      y: oy,
      z: oz,
      dx: dx / len,
      dy: dy / len,
      dz: dz / len,
      damage: this.damage,
      speed: this.speed,
    });
    return NodeStatus.Success;
  }
  reset(): void {
    this.timer = 0;
  }
}

/** 远离目标直到距离 ≥ minDist 时返回 Success，否则 Running。 */
export class FleeFrom extends Node {
  readonly target: string;
  readonly speed: number;
  readonly minDist: number;
  constructor(config: NodeConfig | string = 'player', speed?: number, minDist?: number) {
    super();
    if (typeof config === 'object' && config !== null) {
      this.target = cfg(config, 'target', 'player');
      this.speed = cfg(config, 'speed', 1);
      this.minDist = cfg(config, 'minDist', 8);
    } else {
      this.target = config;
      this.speed = speed ?? 1;
      this.minDist = minDist ?? 8;
    }
  }
  tick(ctx: TickContext): NodeStatus {
    const delta = ctx.deltaXZ?.(ctx.playerPos.x, ctx.playerPos.z, ctx.entity.pos.x, ctx.entity.pos.z);
    const dx = delta?.dx ?? ctx.entity.pos.x - ctx.playerPos.x;
    const dz = delta?.dz ?? ctx.entity.pos.z - ctx.playerPos.z;
    const d = Math.hypot(dx, dz);
    if (d >= this.minDist) {
      ctx.blackboard.set('moving', false);
      ctx.blackboard.set('moveSpeed', 0);
      return NodeStatus.Success;
    }
    // 背向目标逃跑：旧实现只返回状态、不写移动意图，
    // 而实体层的兜底漫步要求「没有 AI 组件」，导致带 AI 的生物逃跑等于原地不动。
    ctx.blackboard.set('moving', true);
    ctx.blackboard.set('moveSpeed', this.speed);
    ctx.blackboard.set('moveYaw', Math.atan2(-dx, -dz));
    return NodeStatus.Running;
  }
}

/**
 * 幼崽跟随（P5-10）：在感知快照里找最近的成年同类，朝它移动。
 *
 * - 只读 `ctx.sensors.nearby`（AIService 每 refreshTicks 帧节流刷新、半径上限
 *   AI_PERCEPTION.nearbyRadius），不做每 tick 全表扫描；内部再按 recheckSec
 *   低频重选目标，两次重选之间朝缓存坐标移动；
 * - 无同类 / 同类全是幼崽 / 超时 → Failure，交回上层回落到走停 / 觅食；
 * - 简化：项目没有亲子关系数据（繁殖只推进 age，不落父引用），因此「母兽」
 *   近似为「最近的成年同类」。
 */
export class FollowKin extends Node {
  readonly speed: number;
  /** 认亲半径（受感知快照半径约束，超出部分无效） */
  readonly maxDist: number;
  /** 追上判定：距目标 ≤ stopDist 即站定 */
  readonly stopDist: number;
  /** 单次跟随最长秒数，超时放弃 */
  readonly duration: number;
  /** 目标重选节流（秒） */
  readonly recheckSec: number;
  private targetId = -1;
  private tx = 0;
  private tz = 0;
  private elapsed = 0;
  private scanTimer = 0;

  constructor(config: NodeConfig = {}) {
    super();
    const f = BREED.follow;
    this.speed = cfg(config, 'speed', f.speed);
    this.maxDist = Math.min(cfg(config, 'maxDist', f.radius), AI_PERCEPTION.nearbyRadius);
    this.stopDist = cfg(config, 'stopDist', f.stopDist);
    this.duration = cfg(config, 'duration', f.duration);
    this.recheckSec = cfg(config, 'recheckSec', f.recheckSec);
  }

  tick(ctx: TickContext): NodeStatus {
    if (ctx.entity.baby !== true) {
      this.clearTarget();
      this.stop(ctx);
      return NodeStatus.Failure;
    }
    this.elapsed += ctx.dt;
    if (this.elapsed >= this.duration) {
      this.clearTarget();
      this.stop(ctx);
      return NodeStatus.Failure;
    }
    // 低频重选：仍持有目标且未到重选时刻时，直接朝上次坐标移动
    let status: NodeStatus;
    if (this.targetId !== -1 && this.scanTimer > 0) {
      this.scanTimer -= ctx.dt;
      status = this.drive(ctx, this.tx, this.tz);
    } else {
      this.scanTimer = this.recheckSec;
      const found = this.nearestAdult(ctx);
      if (!found) {
        this.clearTarget();
        this.stop(ctx);
        return NodeStatus.Failure;
      }
      this.targetId = found.id;
      this.tx = found.pos.x;
      this.tz = found.pos.z;
      status = this.drive(ctx, this.tx, this.tz);
    }
    // 已追上：暂停超时计时，避免「贴着母兽站着」被误判为超时
    if (status === NodeStatus.Success) this.elapsed = 0;
    return status;
  }

  /** 感知快照里最近的同类成体；距离并列取 id 较小者，保证同种子结果一致。 */
  private nearestAdult(ctx: TickContext): { id: number; pos: Vec3 } | null {
    const nearby = ctx.sensors?.nearby;
    if (!nearby) return null;
    const self = ctx.entity;
    let bestId = -1;
    let bestD = Infinity;
    let bx = 0;
    let bz = 0;
    for (const e of nearby) {
      if (e.typeId !== self.type.id || e.baby === true) continue;
      const dx = e.pos.x - self.pos.x;
      const dz = e.pos.z - self.pos.z;
      const d = Math.hypot(dx, dz);
      if (d > this.maxDist) continue;
      if (d < bestD - 1e-9 || (Math.abs(d - bestD) <= 1e-9 && e.id < bestId)) {
        bestD = d;
        bestId = e.id;
        bx = e.pos.x;
        bz = e.pos.z;
      }
    }
    return bestId === -1 ? null : { id: bestId, pos: { x: bx, y: 0, z: bz } };
  }

  /** 朝目标点写移动意图；进入 stopDist 视为追上，站定并 Success。 */
  private drive(ctx: TickContext, x: number, z: number): NodeStatus {
    const dx = x - ctx.entity.pos.x;
    const dz = z - ctx.entity.pos.z;
    if (Math.hypot(dx, dz) <= this.stopDist) {
      ctx.blackboard.set('moving', false);
      ctx.blackboard.set('moveSpeed', 0);
      return NodeStatus.Success;
    }
    ctx.blackboard.set('moving', true);
    ctx.blackboard.set('moveSpeed', this.speed);
    ctx.blackboard.set('moveYaw', Math.atan2(-dx, -dz));
    return NodeStatus.Running;
  }

  /** 清空移动意图：失败退出时不留残余，避免上层回落节点读到旧速度。 */
  private stop(ctx: TickContext): void {
    ctx.blackboard.set('moving', false);
    ctx.blackboard.set('moveSpeed', 0);
  }

  private clearTarget(): void {
    this.targetId = -1;
    this.elapsed = 0;
    this.scanTimer = 0;
  }

  reset(): void {
    this.clearTarget();
  }
}

/** 冷却结束且在攻击距离内时发事件并返回 Success，否则 Running。 */
export class AttackPlayer extends Node {
  readonly damage: number;
  readonly cooldown: number;
  readonly attackRange: number;
  /** 攻击前摇（秒）：0 = 立即出手（旧行为）；> 0 时前摇期间不动，可被反击 */
  readonly windup: number;
  /** 暴击概率 0~1：命中时按此概率给出暴击标记 */
  readonly critChance: number;
  private attackTimer = 0;
  private windupTimer = 0;
  private windingUp = false;
  constructor(config: NodeConfig | number = 3, cooldown?: number, attackRange?: number) {
    super();
    if (typeof config === 'object' && config !== null) {
      this.damage = cfg(config, 'damage', 3);
      this.cooldown = cfg(config, 'cooldown', 1.05);
      this.attackRange = cfg(config, 'attackRange', 1.8);
      this.windup = cfg(config, 'windup', 0);
      this.critChance = cfg(config, 'critChance', 0);
    } else {
      this.damage = config;
      this.cooldown = cooldown ?? 1.05;
      this.attackRange = attackRange ?? 1.8;
      this.windup = 0;
      this.critChance = 0;
    }
  }
  tick(ctx: TickContext): NodeStatus {
    this.attackTimer = Math.max(0, this.attackTimer - ctx.dt);
    this.windupTimer = Math.max(0, this.windupTimer - ctx.dt);
    const delta = ctx.deltaXZ?.(ctx.entity.pos.x, ctx.entity.pos.z, ctx.playerPos.x, ctx.playerPos.z);
    const dx = delta?.dx ?? ctx.playerPos.x - ctx.entity.pos.x;
    const dz = delta?.dz ?? ctx.playerPos.z - ctx.entity.pos.z;
    const dy = Math.abs(ctx.playerPos.y - ctx.entity.pos.y);
    const d = Math.hypot(dx, dz);
    ctx.blackboard.set('moveYaw', Math.atan2(-dx, -dz));
    if (d > this.attackRange || dy >= 1.9) {
      ctx.blackboard.set('wantAttack', false);
      this.windingUp = false;
      this.windupTimer = 0;
      return NodeStatus.Failure; // 不在攻击范围，让 chase 接管
    }
    if (this.windingUp) {
      // 前摇中：站定不动，给对手反击窗口
      ctx.blackboard.set('moving', false);
      ctx.blackboard.set('moveSpeed', 0);
      ctx.blackboard.set('wantAttack', false);
      if (this.windupTimer > 0) return NodeStatus.Running;
      this.windingUp = false;
      this.attackTimer = this.cooldown;
      ctx.blackboard.set('wantAttack', true);
      ctx.blackboard.set('wantCrit', ctx.rng('crit') < this.critChance);
      return NodeStatus.Success;
    }
    if (this.attackTimer <= 0) {
      if (this.windup > 0) {
        this.windingUp = true;
        this.windupTimer = this.windup;
        ctx.blackboard.set('moving', false);
        ctx.blackboard.set('moveSpeed', 0);
        ctx.blackboard.set('wantAttack', false);
        return NodeStatus.Running;
      }
      this.attackTimer = this.cooldown;
      ctx.blackboard.set('wantAttack', true);
      ctx.blackboard.set('wantCrit', ctx.rng('crit') < this.critChance);
      return NodeStatus.Success;
    }
    ctx.blackboard.set('wantAttack', false);
    return NodeStatus.Running; // 冷却中，保持在攻击位置
  }
  reset(): void {
    this.attackTimer = 0;
    this.windupTimer = 0;
    this.windingUp = false;
  }
}

/** 随机走停，持续返回 Running。 */
export class Wander extends Node {
  readonly speed: number;
  readonly idleMin: number;
  readonly idleMax: number;
  readonly walkMin: number;
  readonly walkMax: number;
  private state: 'idle' | 'walk' = 'idle';
  private timer = 0;
  constructor(config: NodeConfig | number = 1, idleMin?: number, idleMax?: number, walkMin?: number, walkMax?: number) {
    super();
    if (typeof config === 'object' && config !== null) {
      this.speed = cfg(config, 'speed', 1);
      this.idleMin = cfg(config, 'idleMin', 1.5);
      this.idleMax = cfg(config, 'idleMax', 3.5);
      this.walkMin = cfg(config, 'walkMin', 2);
      this.walkMax = cfg(config, 'walkMax', 4);
    } else {
      this.speed = config;
      this.idleMin = idleMin ?? 1.5;
      this.idleMax = idleMax ?? 3.5;
      this.walkMin = walkMin ?? 2;
      this.walkMax = walkMax ?? 4;
    }
  }
  tick(ctx: TickContext): NodeStatus {
    this.timer -= ctx.dt;
    if (this.timer <= 0) {
      if (this.state === 'idle') {
        this.state = 'walk';
        this.timer = this.walkMin + ctx.rng('wander') * (this.walkMax - this.walkMin);
        ctx.blackboard.set('moveYaw', ctx.rng('wanderYaw') * Math.PI * 2);
      } else {
        this.state = 'idle';
        this.timer = this.idleMin + ctx.rng('wander') * (this.idleMax - this.idleMin);
      }
    }
    ctx.blackboard.set('moving', this.state === 'walk');
    ctx.blackboard.set('moveSpeed', this.state === 'walk' ? this.speed : 0);
    return NodeStatus.Running;
  }
  reset(): void {
    this.state = 'idle';
    this.timer = 0;
  }
}

/**
 * 村界内走停（1.6.3 村民与村庄）：与 Wander 同构，但不会走出村界。
 *
 * 村中心与半径来自黑板 `home`（EntityManager 落实体时写入）；缺省时退化为普通走停。
 * 两种护栏：已在界外 → 直接朝中心走；迈出下一步就出界 → 改向中心。
 */
export class VillageWander extends Node {
  readonly speed: number;
  readonly idleMin: number;
  readonly idleMax: number;
  readonly walkMin: number;
  readonly walkMax: number;
  readonly radius: number;
  private state: 'idle' | 'walk' = 'idle';
  private timer = 0;

  constructor(config: NodeConfig = {}) {
    super();
    this.speed = cfg(config, 'speed', 1);
    this.idleMin = cfg(config, 'idleMin', 2);
    this.idleMax = cfg(config, 'idleMax', 6);
    this.walkMin = cfg(config, 'walkMin', 2);
    this.walkMax = cfg(config, 'walkMax', 5);
    this.radius = cfg(config, 'radius', VILLAGES.radius);
  }

  tick(ctx: TickContext): NodeStatus {
    const home = ctx.blackboard.get<{ x: number; z: number; radius?: number }>('home');
    const hx = home?.x ?? ctx.entity.pos.x;
    const hz = home?.z ?? ctx.entity.pos.z;
    const r = home?.radius ?? this.radius;
    const dx = ctx.entity.pos.x - hx;
    const dz = ctx.entity.pos.z - hz;
    const d = Math.hypot(dx, dz);
    // 前进方向是 (-sin yaw, -cos yaw)，朝中心即 yaw = atan2(dx, dz)
    const yawToHome = Math.atan2(dx, dz);

    if (d > r) {
      ctx.blackboard.set('moving', true);
      ctx.blackboard.set('moveSpeed', this.speed);
      ctx.blackboard.set('moveYaw', yawToHome);
      this.state = 'walk';
      this.timer = 0;
      return NodeStatus.Running;
    }

    this.timer -= ctx.dt;
    if (this.timer <= 0) {
      if (this.state === 'idle') {
        this.state = 'walk';
        this.timer = this.walkMin + ctx.rng('wander') * (this.walkMax - this.walkMin);
        ctx.blackboard.set('moveYaw', ctx.rng('wanderYaw') * Math.PI * 2);
      } else {
        this.state = 'idle';
        this.timer = this.idleMin + ctx.rng('wander') * (this.idleMax - this.idleMin);
      }
    }

    let yaw = ctx.blackboard.get<number>('moveYaw') ?? 0;
    if (this.state === 'walk') {
      const nx = ctx.entity.pos.x - Math.sin(yaw) * 1.5;
      const nz = ctx.entity.pos.z - Math.cos(yaw) * 1.5;
      if (Math.hypot(nx - hx, nz - hz) > r) yaw = yawToHome;
    }
    ctx.blackboard.set('moving', this.state === 'walk');
    ctx.blackboard.set('moveSpeed', this.state === 'walk' ? this.speed : 0);
    ctx.blackboard.set('moveYaw', yaw);
    return NodeStatus.Running;
  }

  reset(): void {
    this.state = 'idle';
    this.timer = 0;
  }
}

/** 夜晚回村中心（1.6.3）：走到 stopDist 内停下并返回 Success，否则 Running。 */
export class GoHome extends Node {
  readonly speed: number;
  readonly stopDist: number;

  constructor(config: NodeConfig = {}) {
    super();
    this.speed = cfg(config, 'speed', 1);
    this.stopDist = cfg(config, 'stopDist', 5);
  }

  tick(ctx: TickContext): NodeStatus {
    const home = ctx.blackboard.get<{ x: number; z: number }>('home');
    const hx = home?.x ?? ctx.entity.pos.x;
    const hz = home?.z ?? ctx.entity.pos.z;
    const dx = hx - ctx.entity.pos.x;
    const dz = hz - ctx.entity.pos.z;
    if (Math.hypot(dx, dz) <= this.stopDist) {
      ctx.blackboard.set('moving', false);
      ctx.blackboard.set('moveSpeed', 0);
      return NodeStatus.Success;
    }
    ctx.blackboard.set('moving', true);
    ctx.blackboard.set('moveSpeed', this.speed);
    ctx.blackboard.set('moveYaw', Math.atan2(-dx, -dz));
    return NodeStatus.Running;
  }
}

/**
 * 蜜蜂访花（愿春风永续）：找最优花 → 飞过去 → 悬停授粉 → 换下一朵。
 *
 * 与普通 Wander 的区别：
 * - 移动是三维的，`flyTargetY` 交给 Entity 的飞行物理分支；
 * - 没有花时退化为低空漫游，并带着「花田记忆」偏向上一朵花的方向漂回花海；
 * - 目标花可能被玩家挖掉：每帧用 `api.isFlower` 复核，失效立即重寻；
 * - 飞行途中前下方被实心方块挡住时绕行并抬高（地面生物的「跳一格」对飞行无效）；
 * - 授粉经 CraftAPI.botany.pollinate（需 botany:register 权限），
 *   蜜蜂自身不直接改世界，插件停用 / 权限收回时行为自动失效。
 */
export class BeeForage extends Node {
  readonly radius: number;
  readonly speed: number;
  readonly pollinateTime: number;
  readonly pollinateAmount: number;
  private target: { x: number; y: number; z: number; block: number } | null = null;
  /** 花田记忆：最近一次到访/锁定过的花。目标失效或授粉完成后保留，供漫游时归巢 */
  private lastFlower: { x: number; y: number; z: number; block: number } | null = null;
  private timer = 0;
  /** 无目标时的寻花扫描节流：避免每帧 19×19×3 次方块读取 */
  private scanTimer = 0;

  constructor(config: NodeConfig = {}) {
    super();
    this.radius = cfg(config, 'radius', BEES.forageRadius);
    this.speed = cfg(config, 'speed', BEES.speed);
    this.pollinateTime = cfg(config, 'pollinateTime', BEES.pollinateTime);
    this.pollinateAmount = cfg(config, 'pollinateAmount', BEES.pollinateAmount);
  }

  /** 无花可寻时的低空漫游；有花田记忆时按概率朝上一朵花的方向漂回去 */
  private wander(ctx: TickContext, towardMemory: boolean): void {
    ctx.blackboard.set('moving', true);
    ctx.blackboard.set('moveSpeed', this.speed * 0.5);
    const mem = this.lastFlower;
    if (towardMemory && mem) {
      const dx = mem.x + 0.5 - ctx.entity.pos.x;
      const dz = mem.z + 0.5 - ctx.entity.pos.z;
      ctx.blackboard.set('moveYaw', Math.atan2(-dx, -dz) + (ctx.rng('beeDrift') - 0.5) * 1.6);
      ctx.blackboard.set('flyTargetY', mem.y + 1.4);
      return;
    }
    ctx.blackboard.set('moveYaw', ctx.rng('beeYaw') * Math.PI * 2);
    ctx.blackboard.set('flyTargetY', ctx.entity.pos.y + 1.0 + ctx.rng('beeY') * 2.4);
  }

  tick(ctx: TickContext): NodeStatus {
    const api = apiOf(ctx);
    const e = ctx.entity;

    // 目标复核：花可能被玩家 / 爆炸挖掉，失效立即放弃并重寻（防「对空气授粉」）
    if (this.target && api.isFlower && !api.isFlower(this.target.x, this.target.y, this.target.z)) {
      this.target = null;
    }

    if (!this.target) {
      this.scanTimer -= ctx.dt;
      if (this.scanTimer > 0) {
        this.wander(ctx, ctx.rng('beeHome') < 0.6);
        return NodeStatus.Running;
      }
      this.scanTimer = 0.35;
      const found = api.findFlower?.(e.pos.x, e.pos.y, e.pos.z, this.radius) ?? null;
      if (!found) {
        // 没花：低空慢速漫游，六成概率朝上一朵花的方向漂回花田
        this.wander(ctx, ctx.rng('beeHome') < 0.6);
        return NodeStatus.Running;
      }
      this.target = found;
      this.lastFlower = found;
      this.timer = 0;
    }

    const target = this.target;
    const dx = target.x + 0.5 - e.pos.x;
    const dz = target.z + 0.5 - e.pos.z;
    const dy = target.y + 0.7 - e.pos.y;
    const dist = Math.hypot(dx, dz);

    if (dist < 0.9 && Math.abs(dy) < 1.2) {
      // 到达花前：悬停并计时，授粉完成后清空目标去下一朵
      ctx.blackboard.set('moving', false);
      ctx.blackboard.set('moveSpeed', 0);
      ctx.blackboard.set('flyTargetY', target.y + 0.7);
      this.timer += ctx.dt;
      if (this.timer >= this.pollinateTime) {
        api.pollinate?.(target.x, target.y, target.z, this.pollinateAmount);
        ctx.events.emit('bee:pollinate', {
          x: target.x,
          y: target.y,
          z: target.z,
          block: target.block,
          beeId: ctx.entity.id,
        });
        this.timer = 0;
        this.target = null;
      }
      return NodeStatus.Running;
    }

    // 绕障：前下方两格都被实心方块挡住时，侧向偏航 + 抬高目标（地面生物的「跳一格」对飞行无效）
    const yawToTarget = Math.atan2(-dx, -dz);
    const aheadX = Math.floor(e.pos.x - Math.sin(yawToTarget) * 0.8);
    const aheadZ = Math.floor(e.pos.z - Math.cos(yawToTarget) * 0.8);
    const footY = Math.floor(e.pos.y);
    const blocked = ctx.world.isSolidAt(aheadX, footY, aheadZ) && ctx.world.isSolidAt(aheadX, footY + 1, aheadZ);
    let yaw = yawToTarget;
    let flyY = target.y + 0.7;
    if (blocked) {
      const side = ctx.rng(`beeSteer:${target.x},${target.z}`) < 0.5 ? 1 : -1;
      yaw = yawToTarget + side * Math.PI * 0.5;
      flyY = Math.max(flyY, footY + 1.6);
    }

    ctx.blackboard.set('moving', true);
    ctx.blackboard.set('moveSpeed', this.speed);
    ctx.blackboard.set('moveYaw', yaw);
    ctx.blackboard.set('flyTargetY', flyY);
    return NodeStatus.Running;
  }

  reset(): void {
    this.target = null;
    this.timer = 0;
    this.scanTimer = 0;
  }
}

/** 面向目标并持续指定秒数后返回 Success。 */
export class LookAt extends Node {
  readonly target: string;
  readonly duration: number;
  private timer = 0;
  constructor(config: NodeConfig | string = 'player', duration?: number) {
    super();
    if (typeof config === 'object' && config !== null) {
      this.target = cfg(config, 'target', 'player');
      this.duration = cfg(config, 'duration', 1);
    } else {
      this.target = config;
      this.duration = duration ?? 1;
    }
  }
  tick(ctx: TickContext): NodeStatus {
    this.timer += ctx.dt;
    return this.timer >= this.duration ? NodeStatus.Success : NodeStatus.Running;
  }
  reset(): void {
    this.timer = 0;
  }
}

/** 等待指定秒数后返回 Success。 */
export class Wait extends Node {
  readonly seconds: number;
  private timer = 0;
  constructor(config: NodeConfig | number = 1) {
    super();
    this.seconds = typeof config === 'object' && config !== null ? cfg(config, 'seconds', 1) : config;
  }
  tick(ctx: TickContext): NodeStatus {
    this.timer += ctx.dt;
    return this.timer >= this.seconds ? NodeStatus.Success : NodeStatus.Running;
  }
  reset(): void {
    this.timer = 0;
  }
}

/** 发送游戏事件后返回 Success。 */
export class EmitEvent extends Node {
  readonly event: string;
  readonly payload: unknown;
  constructor(config: NodeConfig | string = '', payload?: unknown) {
    super();
    if (typeof config === 'object' && config !== null) {
      this.event = cfg(config, 'event', '');
      this.payload = cfg(config, 'payload', undefined);
    } else {
      this.event = config;
      this.payload = payload;
    }
  }
  tick(ctx: TickContext): NodeStatus {
    ctx.events.emit(this.event, this.payload);
    return NodeStatus.Success;
  }
}

/** 写黑板后返回 Success。 */
export class SetBlackboard extends Node {
  readonly key: string;
  readonly value: unknown;
  constructor(config: NodeConfig | string = '', value?: unknown) {
    super();
    if (typeof config === 'object' && config !== null) {
      this.key = cfg(config, 'key', '');
      this.value = cfg(config, 'value', undefined);
    } else {
      this.key = config;
      this.value = value;
    }
  }
  tick(ctx: TickContext): NodeStatus {
    ctx.blackboard.set(this.key, this.value);
    return NodeStatus.Success;
  }
}

/** 按 chance 概率生成实体（经 api.spawnEntity，需 world:write 权限）。 */
export class SpawnEntity extends Node {
  readonly typeId: string;
  readonly offset: { x: number; y: number; z: number };
  readonly chance: number;
  constructor(config: NodeConfig | string = '', offset?: Vec3, chance?: number) {
    super();
    if (typeof config === 'object' && config !== null) {
      this.typeId = cfg(config, 'typeId', '');
      this.offset = cfg(config, 'offset', { x: 0, y: 0, z: 0 });
      this.chance = cfg(config, 'chance', 1);
    } else {
      this.typeId = config;
      this.offset = offset ?? { x: 0, y: 0, z: 0 };
      this.chance = chance ?? 1;
    }
  }
  tick(ctx: TickContext): NodeStatus {
    if (ctx.rng('spawn') < this.chance) apiOf(ctx).spawnEntity?.(this.typeId, this.offset, this.chance);
    return NodeStatus.Success;
  }
}

/** 经 api.breakBlock 破坏方块（需 world:write 权限）。 */
export class BreakBlock extends Node {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  constructor(config: NodeConfig | number = 0, y?: number, z?: number) {
    super();
    if (typeof config === 'object' && config !== null) {
      this.x = cfg(config, 'x', 0);
      this.y = cfg(config, 'y', 0);
      this.z = cfg(config, 'z', 0);
    } else {
      this.x = config;
      this.y = y ?? 0;
      this.z = z ?? 0;
    }
  }
  tick(ctx: TickContext): NodeStatus {
    apiOf(ctx).breakBlock?.(this.x, this.y, this.z);
    return NodeStatus.Success;
  }
}

/** 经 api.placeBlock 放置方块（需 world:write 权限）。 */
export class PlaceBlock extends Node {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly blockId: number;
  constructor(config: NodeConfig | number = 0, y?: number, z?: number, blockId?: number) {
    super();
    if (typeof config === 'object' && config !== null) {
      this.x = cfg(config, 'x', 0);
      this.y = cfg(config, 'y', 0);
      this.z = cfg(config, 'z', 0);
      this.blockId = cfg(config, 'blockId', 0);
    } else {
      this.x = config;
      this.y = y ?? 0;
      this.z = z ?? 0;
      this.blockId = blockId ?? 0;
    }
  }
  tick(ctx: TickContext): NodeStatus {
    apiOf(ctx).placeBlock?.(this.x, this.y, this.z, this.blockId);
    return NodeStatus.Success;
  }
}

/** 经 api.playSound 播放音效。 */
export class PlaySound extends Node {
  readonly sound: string;
  readonly volume: number;
  constructor(config: NodeConfig | string = '', volume?: number) {
    super();
    if (typeof config === 'object' && config !== null) {
      this.sound = cfg(config, 'sound', '');
      this.volume = cfg(config, 'volume', 1);
    } else {
      this.sound = config;
      this.volume = volume ?? 1;
    }
  }
  tick(ctx: TickContext): NodeStatus {
    apiOf(ctx).playSound?.(this.sound, this.volume);
    return NodeStatus.Success;
  }
}

/** 寻阴凉：白天敌对生物躲到头顶有遮蔽的地方（不再在阳光下追着玩家燃烧）。 */
export class SeekShade extends Node {
  readonly speed: number;
  constructor(config: NodeConfig | number = 1) {
    super();
    if (typeof config === 'object' && config !== null) this.speed = cfg(config, 'speed', 1);
    else this.speed = config;
  }
  tick(ctx: TickContext): NodeStatus {
    const { x, y, z } = ctx.entity.pos;
    if (ctx.world.isSolidAt(Math.floor(x), Math.floor(y) + 2, Math.floor(z))) {
      ctx.blackboard.set('moving', false);
      ctx.blackboard.set('moveSpeed', 0);
      ctx.blackboard.set('wantAttack', false);
      return NodeStatus.Success;
    }
    const shade = this.findShade(ctx);
    if (!shade) {
      ctx.blackboard.set('moving', false);
      ctx.blackboard.set('moveSpeed', 0);
      return NodeStatus.Failure;
    }
    ctx.blackboard.set('moving', true);
    ctx.blackboard.set('moveSpeed', this.speed);
    ctx.blackboard.set('moveYaw', Math.atan2(-(shade.x - x), -(shade.z - z)));
    return NodeStatus.Running;
  }
  /** 螺旋搜索半径内「头顶有遮蔽且脚下可站」的格子。 */
  private findShade(ctx: TickContext): { x: number; z: number } | null {
    const { x, y, z } = ctx.entity.pos;
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    for (let r = 1; r <= 6; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const nx = bx + dx;
          const nz = bz + dz;
          if (!ctx.world.isSolidAt(nx, by + 2, nz)) continue;
          if (ctx.world.isSolidAt(nx, by, nz) || ctx.world.isSolidAt(nx, by + 1, nz)) continue;
          return { x: nx + 0.5, z: nz + 0.5 };
        }
      }
    }
    return null;
  }
}

/** 寻路移动到目标点（目标 = player 或黑板键）。 */
export class MoveTo extends Node {
  readonly target: string;
  readonly blackboardKey: string;
  readonly speed: number;
  readonly arriveDist: number;
  constructor(config: NodeConfig = {}) {
    super();
    this.target = cfg(config, 'target', 'player');
    this.blackboardKey = cfg(config, 'blackboardKey', 'target');
    this.speed = cfg(config, 'speed', 1);
    this.arriveDist = cfg(config, 'arriveDist', 0.8);
  }
  tick(ctx: TickContext): NodeStatus {
    const pos =
      this.target === 'player'
        ? ctx.playerPos
        : ctx.blackboard.get<{ x: number; y: number; z: number }>(this.blackboardKey);
    if (!pos) return NodeStatus.Failure;
    const locomotion = ctx.locomotion ?? ctx.blackboard.get<Locomotion>('locomotion');
    if (!locomotion) return NodeStatus.Failure;
    const goal = { x: pos.x, y: pos.y, z: pos.z };
    const distance = Math.hypot(goal.x - ctx.entity.pos.x, goal.z - ctx.entity.pos.z);
    if (distance <= this.arriveDist) {
      locomotion.clear();
      ctx.blackboard.set('moving', false);
      ctx.blackboard.set('moveSpeed', 0);
      return NodeStatus.Success;
    }
    if (!locomotion.hasPath) locomotion.plan(ctx.world, ctx.entity.pos, goal, ctx.time ?? 0);
    const following = locomotion.follow(ctx);
    if (!following) {
      // 路径失效：重新规划一次，仍失败则放弃（交由上层退化行为接管）
      if (!locomotion.plan(ctx.world, ctx.entity.pos, goal, ctx.time ?? 0)) return NodeStatus.Failure;
      locomotion.follow(ctx);
    }
    return NodeStatus.Running;
  }
}

/** 搜索最后已知位置：玩家看不见了也去找，而不是原地失忆。 */
export class SearchLastKnown extends Node {
  readonly speed: number;
  readonly kind: 'threat' | 'interest' | 'damage';
  readonly key: string;
  constructor(config: NodeConfig = {}) {
    super();
    this.speed = cfg(config, 'speed', 1.1);
    this.kind = cfg(config, 'kind', 'threat');
    this.key = cfg(config, 'key', 'player');
  }
  tick(ctx: TickContext): NodeStatus {
    const memory = ctx.memory ?? ctx.blackboard.get<Memory>('memory');
    const entry = memory?.recall(this.kind, this.key);
    if (!entry) return NodeStatus.Failure;
    const goal = entry.pos;
    const distance = Math.hypot(goal.x - ctx.entity.pos.x, goal.z - ctx.entity.pos.z);
    if (distance <= 1.2) {
      ctx.blackboard.set('moving', false);
      ctx.blackboard.set('moveSpeed', 0);
      return NodeStatus.Success;
    }
    const locomotion = ctx.locomotion ?? ctx.blackboard.get<Locomotion>('locomotion');
    if (!locomotion) return NodeStatus.Failure;
    if (!locomotion.hasPath) locomotion.plan(ctx.world, ctx.entity.pos, goal, ctx.time ?? 0);
    if (!locomotion.follow(ctx)) locomotion.plan(ctx.world, ctx.entity.pos, goal, ctx.time ?? 0);
    return NodeStatus.Running;
  }
}

/** 低头吃草：被动生物的觅食表现（停止移动，黑板 grazing = true）。 */
export class Graze extends Node {
  readonly duration: number;
  private timer = 0;
  constructor(config: NodeConfig | number = 3) {
    super();
    if (typeof config === 'object' && config !== null) this.duration = cfg(config, 'duration', 3);
    else this.duration = config;
  }
  tick(ctx: TickContext): NodeStatus {
    if (this.timer <= 0) this.timer = this.duration;
    this.timer -= ctx.dt;
    ctx.blackboard.set('grazing', this.timer > 0);
    ctx.blackboard.set('moving', false);
    ctx.blackboard.set('moveSpeed', 0);
    if (this.timer <= 0) {
      ctx.blackboard.set('grazing', false);
      return NodeStatus.Success;
    }
    return NodeStatus.Running;
  }
  reset(): void {
    this.timer = 0;
  }
}

/** 原地待命：不动。 */
export class Idle extends Node {
  tick(ctx: TickContext): NodeStatus {
    ctx.blackboard.set('moving', false);
    ctx.blackboard.set('moveSpeed', 0);
    return NodeStatus.Success;
  }
}

/** 吃草：与 Graze 同构的别名动作（语义更直白，便于行为配置书写）。 */
export class EatGrass extends Graze {
  constructor(config: NodeConfig | number = 3) {
    super(config);
  }
}

/** 保持距离：太近后退、太远靠近、区间内站定（远程单位用）。 */
export class KeepDistance extends Node {
  readonly minDist: number;
  readonly maxDist: number;
  readonly speed: number;
  constructor(config: NodeConfig = {}) {
    super();
    this.minDist = cfg(config, 'minDist', 4);
    this.maxDist = cfg(config, 'maxDist', 12);
    this.speed = cfg(config, 'speed', 1.2);
  }
  tick(ctx: TickContext): NodeStatus {
    const dx = ctx.playerPos.x - ctx.entity.pos.x;
    const dz = ctx.playerPos.z - ctx.entity.pos.z;
    const d = Math.hypot(dx, dz);
    if (d < this.minDist) {
      // 后退：方向 = 实体 - 玩家
      ctx.blackboard.set('moving', true);
      ctx.blackboard.set('moveSpeed', this.speed);
      ctx.blackboard.set('moveYaw', Math.atan2(dx, dz));
      return NodeStatus.Running;
    }
    if (d > this.maxDist) {
      ctx.blackboard.set('moving', true);
      ctx.blackboard.set('moveSpeed', this.speed);
      ctx.blackboard.set('moveYaw', Math.atan2(-dx, -dz));
      return NodeStatus.Running;
    }
    ctx.blackboard.set('moving', false);
    ctx.blackboard.set('moveSpeed', 0);
    return NodeStatus.Success;
  }
}
