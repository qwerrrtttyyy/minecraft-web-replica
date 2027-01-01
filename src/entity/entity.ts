import * as THREE from 'three';
import type { AIService } from '../ai/AIService';
import type { MobVoice } from '../audio/mobVoice';
import { traderSpawnPoint, traderWindow } from '../core/trader';
import {
  AI_JUMP_VELOCITY,
  ANIMALS,
  BEES,
  BREED,
  CAVE_BAT,
  COMBAT,
  CONTINENT_MOBS,
  CRAB,
  CREEPER_FUSE,
  FISH,
  GRASSLAND,
  HOSTILE_SPAWN,
  KARST_BEETLE,
  METEOR_WISP,
  NEW_MOBS,
  PARROT,
  POPULATION,
  SCORPION,
  SNOW_LAYER,
  STAR_MOTH,
  TRADER,
  VILLAGER,
  VILLAGES,
  VULTURE,
} from '../core/tuning';
import { CHUNK_SIZE, SEA_LEVEL, WORLD_HEIGHT } from '../core/types';
import { villageHash, villagerProfession } from '../core/village';
import { moveBody, type PhysicsBody } from '../player/physics';
import type { ParticlesLike } from '../server/view/particles';
import type { EventService } from '../services/events';
import type { DropSpec } from '../world/blocks';
import { dropHash, rollDrops } from '../world/drops';
import { isFireNear } from '../world/fire';
import { FLUID_ENTITY_DRIFT_MAX, sampleEntityDrift } from '../world/fluidFlow';
import { trampleSnowAt } from '../world/snowTrample';
import { VILLAGE } from '../world/structures';
import type { World } from '../world/world';
import { airDragFactor, BALL, bounceSpin, bounceVy, magnusAcceleration, rollFriction, spinDecay } from './basketball';
import { canBreed, isBreedFood, pickMate } from './breeding';
import {
  buildAlpaca,
  buildBee,
  buildBison,
  buildCaveBat,
  buildChicken,
  buildCod,
  buildCow,
  buildCrab,
  buildCreeper,
  buildElk,
  buildFox,
  buildGoldenEagle,
  buildHorse,
  buildKarstBeetle,
  buildMeteorWisp,
  buildParrot,
  buildPig,
  buildPufferfish,
  buildRabbit,
  buildSalmon,
  buildScorpion,
  buildSeagull,
  buildSheep,
  buildSkeleton,
  buildSnowLeopard,
  buildSpider,
  buildSquid,
  buildStarMoth,
  buildTrader,
  buildTropicalFish,
  buildVillager,
  buildVulture,
  buildZombie,
  type MobModel,
} from './models';
import { POSTURE_SECONDS, PostureMachine } from './posture';

/**
 * 近战击退强度（含上限）：倍率乘基础速度后封顶。
 * 抽为模块级纯函数，便于单测与后续「击退」附魔对账。
 */
export function knockbackStrength(multiplier: number): number {
  return Math.max(0, Math.min(COMBAT.knockbackMax, COMBAT.knockbackBase * multiplier));
}

/**
 * 敌对刷新的有效光照：方块光与按昼夜缩放的天空光取大。
 * 白天露天 15（不刷）、夜里露天 0（可刷）、洞穴恒 0（昼夜都刷）、火把旁取方块光。
 * 抽为模块级纯函数，阈值统一读 HOSTILE_SPAWN.maxLight，便于单测。
 */
export function hostileSpawnLight(skyLight: number, blockLight: number, daylight: number): number {
  const day = Math.min(1, Math.max(0, daylight));
  return Math.max(blockLight, skyLight * day);
}

/** 有效光照低于阈值才允许落怪。 */
export function isDarkEnoughToSpawn(skyLight: number, blockLight: number, daylight: number): boolean {
  return hostileSpawnLight(skyLight, blockLight, daylight) < HOSTILE_SPAWN.maxLight;
}

/**
 * 实体系统（扩展点：CraftAPI.registerEntity）。
 * 内置猪、羊（随机漫步）与僵尸（夜间敌对）：重力碰撞、腿部动画、受击、掉落。
 */

export interface EntityType {
  id: string;
  label: string;
  width: number;
  height: number;
  speed: number;
  /** 模型构建；variant 供「同类型多形态」使用（村民按职业换袍色与配件），其余模型忽略 */
  build(variant?: string): MobModel;
  /** 敌对：发现玩家后追击并攻击 */
  hostile?: boolean;
  /** 生命值，默认 10 */
  health?: number;
  /** 物理分流：省略为现有漫步行为；'bounce' 为篮球弹跳体（无 AI） */
  physics?: 'bounce';
  /** 单次攻击伤害，默认 3 */
  damage?: number;
  /** 攻击判定距离，默认 1.8 */
  attackRange?: number;
  /** 白天受到灼烧伤害（僵尸） */
  burnInDay?: boolean;
  /** 死亡掉落 */
  drops?: DropSpec[];
  /** 音效音色分类（见 src/audio/mobVoice.ts）；省略则不发声 */
  voice?: MobVoice;
  /** 生成权重，默认 1 */
  weight?: number;
  /** 水中悬浮生物（鱿鱼）：入水时悬停而非上浮，且不被“水域阻挡”逻辑调头 */
  aquatic?: boolean;
  /** 飞行生物（蜜蜂）：不受重力，朝 AI 给出的目标高度趋近 */
  flying?: boolean;
  /** 只在白天活动（蜜蜂）：夜晚 / 雨天由种群维护逻辑清退 */
  dayOnly?: boolean;
  /** 只在夜晚活动（星蛾）：白天 / 雨天由种群维护逻辑清退（dayOnly 的对偶） */
  nightOnly?: boolean;
  /** 攻击时自爆（苦力怕）：数值为破坏 / 伤害半径 */
  explodeRadius?: number;
  /**
   * 村庄成员（村民 / 流浪商人）：不参与普通种群抽取与配额、受惊逃跑、可交易。
   * profession 由村庄布局派生（1.6.8-alpha.2「村民职业与工作站」），缺省 = 无职业通用村民。
   */
  village?: boolean;
  profession?: string;
}

export interface EntityContext {
  playerPos: THREE.Vector3;
  /**
   * 对玩家造成伤害，返回是否命中。
   * fromX / fromZ 为攻击者水平坐标（近战 / 箭矢 / 毒素），供玩家侧格挡判定来袭方向；
   * 省略时按「方向未知」处理（不参与正面格挡）。
   */
  hurtPlayer(amount: number, cause: string, kind?: 'attack', fromX?: number, fromZ?: number): boolean;
  /** 0~1 日照强度 */
  daylight: number;
  playerDead: boolean;
  /** 自爆生物触发的爆炸回调（由主装配注入；缺省时退化为普通近战） */
  explode?: (x: number, y: number, z: number, radius: number) => void;
  /** 远程射击回调（由主装配注入箭矢管理器；缺省时远程单位不发射） */
  shoot?: (origin: THREE.Vector3, dir: THREE.Vector3, damage: number) => void;
  /** 是否处于游玩态：默认 true；暂停 / 标题时繁殖计时不推进 */
  playing?: boolean;
}

let NEXT_ID = 1;
/** 网络句柄序号：只用于生成 netId，与本地 id / spawnSerial 互不干扰 */
let NEXT_NET_ID = 1;

/** 深邃之海：鱼类实体 id（NEW_MOBS 权重抽取与种群统计都用这张小表） */
const FISH_TYPES = ['cod', 'salmon', 'tropical_fish', 'pufferfish'] as const;
type FishType = (typeof FISH_TYPES)[number];

/** 行星拓扑的最小结构视图；world.planet 尚未接入 / 测试缺省时走经典坐标。 */
interface PlanetView {
  blockDelta?(from: number, to: number): number;
  wrapGrid?(gx: number, cell: number): number;
}

function planetOf(world: World | undefined): PlanetView | undefined {
  return (world as (World & { planet?: PlanetView }) | undefined)?.planet;
}

function blockDelta(world: World | undefined, from: number, to: number): number {
  return planetOf(world)?.blockDelta?.(from, to) ?? to - from;
}

function wrapGrid(world: World, gx: number, cell: number): number {
  return planetOf(world)?.wrapGrid?.(gx, cell) ?? gx;
}

/** 热带风光：专属生物只在热带群系刷新（biomeAt 由组装根注入 generator.columnInfo） */
const TROPIC_BIOMES: readonly string[] = ['palm_beach', 'mangrove', 'volcano'];

/** 荒芜的大陆：专属生物只在荒芜群系刷新（秃鹫 / 蝎子与热带侧同款 biomeAt 注入） */
const WASTELAND_BIOMES: readonly string[] = ['wasteland', 'dead_forest', 'salt_flat'];

/** 行星式内容更新：星蛾只在星象群系（星辉草甸 / 极光冻原）夜间刷新 */
const STAR_MOTH_BIOMES: readonly string[] = ['starlit_meadow', 'aurora_tundra'];
/** 行星式内容更新：陨星浮灵只在陨星荒原夜间刷新 */
const WISP_BIOMES: readonly string[] = ['meteor_wastes'];
/** 溶洞更新：洞穴蝙蝠与溶洞甲虫只在喀斯特群系（峰林 / 泉谷）夜间刷新 */
const KARST_BIOMES: readonly string[] = ['karst_peak', 'karst_spring'];

/** 海鸥：海岸 / 岛屿群系地面刷新（atoll 为 S2 新增群系，按契约签名引用即可） */
const SEAGULL_BIOMES: readonly string[] = ['beach', 'palm_beach', 'volcano', 'skerry', 'mangrove', 'atoll'];
/** 海鸥数值：怕玩家半径、起飞后盘旋时长与同屏上限（tuning.ts 为共享只读文件，不放这里） */
const SEAGULL = { fleeRadius: 6, flyDuration: 3.5, cap: 4 } as const;

/** 草原生态：草原动物只在大草甸 / 热带草原刷新 */
const PRAIRIE_BIOMES: readonly string[] = ['plains', 'savanna'];
const GRASSLAND_IDS: readonly string[] = ['horse', 'bison', 'alpaca', 'fox'];
/** 大陆生物生态域：刷新判定只认这三个新群系，不会跑到普通森林 / 雪坡 */
const CONTINENT_FOREST = ['continental_forest'];
const CONTINENT_PLATEAU = ['continental_plateau', 'continental_forest'];
const CONTINENT_PEAKS = ['cloud_peaks', 'continental_plateau'];

/** 球面滚动轴：模块级复用 Vector3，避免每帧分配 */
const ROLL_AXIS = new THREE.Vector3();

export class Entity implements PhysicsBody {
  readonly id = NEXT_ID++;
  /**
   * 网络稳定句柄（v1.7.1-alpha.1 PR-3）：宿主 spawn 时分配、房间内唯一。
   * 协议帧只用 netId——运行期自增的 `id` 不入网（它是本地对象主键，跨端不同步）。
   */
  readonly netId: string;
  pos = new THREE.Vector3();
  vel = new THREE.Vector3();
  width: number;
  height: number;
  onGround = false;
  yaw = Math.random() * Math.PI * 2;
  hp: number;
  readonly maxHp: number;
  /** 最近一次致命伤害是否来自玩家（供击杀经验结算；不持久化） */
  killedByPlayer = false;
  hurtCooldown = 0;
  attackCooldown = 0;
  /** 出生后秒数；成体初始化为 growTime，幼崽出生时为 0 */
  age: number = BREED.growTime;
  /** 求爱窗口剩余秒数（喂食后为 loveDuration） */
  loveTimer = 0;
  /** 繁殖冷却剩余秒数 */
  cooldown = 0;
  /** 受击姿态剩余秒数：驱动姿态机的 hurt 状态（受击表现已改为程序化后仰 / 收缩） */
  private hurtFlash = 0;
  /** 攻击姿态剩余秒数：strike / 射箭 / 冲撞时置位，只影响表现层，与攻击冷却分离 */
  private attackPoseTimer = 0;
  /** 姿态状态机：信号全部来自实体层既有计时，确定性迁移（无随机源） */
  private readonly posture = new PostureMachine();
  /** 引信剩余秒数（仅自爆生物使用）：走完即爆炸 */
  private fuseTimer = CREEPER_FUSE.seconds;
  /** 引信是否已点燃：点燃后停止移动、膨胀冒白烟 */
  private fusing = false;
  /** 白烟闪烁节流计时 */
  private fusePuff = 0;
  /** 叫声倒计时（秒）：只有声明了 voice 的生物会发声 */
  private ambientTimer = 3 + Math.random() * 7;
  /** 拾取冷却：spawn 后延迟，防「刚投出即被捡回」 */
  pickupCooldown = 0;
  /** 河豚膨胀度 0~1：玩家靠近时升高、远离回落；接触伤害只在膨胀后结算（深邃之海） */
  puff = 0;
  /** 村庄归属（仅 village 类型）：候选格 + 村内序号，报价与落点都按它确定性派生 */
  village?: { gx: number; gz: number; index: number };
  /** 职业 id（1.6.8-alpha.2）：由村内工作站按序号取模绑定，缺省 = 无职业 */
  profession?: string;
  /** 绑定的工作站列（表现层在岗判定与粒子用；世界坐标） */
  station?: { x: number; z: number };
  /** 是否在岗（距工作站 ≤ VILLAGES.workRange 且未受惊）：只影响动作与粒子 */
  working = false;
  /** 在岗判定的节流计时（每 0.4s 复核一次，避免每帧算距离） */
  private workTimer = 0;
  /** 受惊剩余秒数：村庄成员与麋鹿被攻击后背向玩家逃跑，覆盖 AI 决策 */
  fleeTimer = 0;
  /** 1.7.0 大陆：反击标记。野牛受击后进入短时愤怒，主动追击玩家。 */
  angerTimer = 0;
  /** 到访序号（仅流浪商人）：报价按它确定性派生，同一次到访内报价不变 */
  trader?: { serial: number };
  /** 篮球自旋角速度（仅 bounce 物理使用），投掷 / 拍打注入，受空气阻力与摩擦衰减 */
  spin = { x: 0, y: 0, z: 0 };
  private state: 'idle' | 'walk' = 'idle';
  private timer = 1 + Math.random() * 2;
  private phase = 0;
  /** 连续受阻计时（秒）：追击时撞墙且跳不上去的累计时长 */
  private blockedTime = 0;
  /** 侧移绕障剩余秒数：>0 时按侧向偏角移动 */
  private sidestepTimer = 0;
  /** P5-15 踩踏形变：被动生物的位移累积，达到步距才踩实一次（避免每帧写库） */
  private snowTrampleAcc = 0;
  /** 侧移方向（+1 / -1）：按实体 id 取奇偶，保持确定性 */
  private sidestepSign = 1;
  /** AI 运行时组件（行为树 + 黑板），由 AIService.attach 设置 */
  aiComponent?: import('../ai/AIComponent').AIComponent;
  /** 飞行目标高度（仅 flying 实体使用，由 AI 黑板每帧写入） */
  flyTargetY: number | null = null;
  /** 海鸥受惊起飞后的盘旋剩余秒数：>0 时临时脱离重力、展翅飞离 */
  private seagullFly = 0;
  readonly model: MobModel;

  constructor(
    readonly type: EntityType,
    x: number,
    y: number,
    z: number,
    private events: EventService,
    netId?: string,
    private world?: World,
    variant?: string,
    /** 模型工厂：headless 注入占位模型；缺省走真实 builder */
    private modelFactory?: (type: EntityType, variant?: string) => MobModel,
  ) {
    this.netId = netId ?? `m:${type.id}:${NEXT_NET_ID++}`;
    this.width = type.width;
    this.height = type.height;
    this.pos.set(x, y, z);
    this.maxHp = type.health ?? 10;
    this.hp = this.maxHp;
    this.model = this.modelFactory ? this.modelFactory(type, variant) : type.build(variant);
  }

  get dead() {
    return this.hp <= 0;
  }

  get hostile() {
    return !!this.type.hostile;
  }

  /** 幼崽：age 未达 growTime，不能繁殖，整体缩小显示 */
  get baby() {
    return this.age < BREED.growTime;
  }

  /** 当前体型基准：幼崽是 babyScale，成体是 1 */
  private get scaleBase() {
    return this.baby ? BREED.babyScale : 1;
  }

  /**
   * 受击：扣血 + 击退；knockback 为武器 / 附魔提供的倍率（默认 1 = 基准）。
   * byPlayer=true 表示本次伤害来自玩家（近战 / 箭矢），死亡时据此结算经验奖励。
   */
  hurt(amount: number, fromX?: number, fromZ?: number, knockback = 1, byPlayer = false) {
    if (this.dead) return;
    if (byPlayer) this.killedByPlayer = true;
    this.hp = Math.max(0, this.hp - amount);
    this.hurtCooldown = 0.35;
    this.events.emit('entity:hurt', {
      type: this.type.id,
      id: this.id,
      hp: this.hp,
      maxHp: this.maxHp,
      x: this.pos.x,
      y: this.pos.y,
      z: this.pos.z,
    });
    if (fromX !== undefined && fromZ !== undefined) {
      const dx = blockDelta(this.world, fromX, this.pos.x);
      const dz = blockDelta(this.world, fromZ, this.pos.z);
      const d = Math.hypot(dx, dz) || 1;
      const k = knockbackStrength(knockback);
      this.vel.x += (dx / d) * k;
      this.vel.z += (dz / d) * k;
      this.vel.y = Math.max(this.vel.y, 2.6);
    }
    // 受击表现改为姿态机的 hurt 状态（后仰 / 收缩），不再整体缩放：
    // 缩放是无方向的，且对鱼 / 球等无 limb 模型无法表达；姿态由模型层按需叠加。
    this.hurtFlash = this.hurtCooldown;
    // 村民 / 商人与麋鹿受击后逃跑；野牛进入短时愤怒并追踪玩家。
    if (this.type.village || this.type.id === 'elk') this.fleeTimer = VILLAGER.fleeSeconds;
    if (this.type.id === 'bison' && fromX !== undefined && fromZ !== undefined) {
      this.angerTimer = 8;
    }
  }

  /**
   * 一次近战结算（AI 行为树与硬编码追击两条路径共用）。
   * 自爆生物（苦力怕）不在这里爆炸：引爆改由引信结算（见 update 的引信分支），
   * 贴近玩家后先嘶嘶作响并膨胀，给玩家留出逃离窗口。其余生物走普通伤害 + 前扑。
   * 冷却判定收在这里，调用方只需判断「在攻击距离内」。
   */
  private strike(ctx: EntityContext, damageScale = 1, crit = false, cooldownScale = 1): void {
    if (this.attackCooldown > 0) return;
    this.attackCooldown = 1.05 * cooldownScale;
    this.attackPoseTimer = POSTURE_SECONDS.attack;
    // 自爆生物（苦力怕）不在这里结算伤害：引爆由引信分支负责
    if (this.type.explodeRadius) return;
    const damage = (this.type.damage ?? 3) * damageScale * (crit ? 1.5 : 1);
    ctx.hurtPlayer(damage, `${this.type.label}的攻击`, 'attack', this.pos.x, this.pos.z);
    // 攻击前扑
    this.vel.x += -Math.sin(this.yaw) * 2.2;
    this.vel.z += -Math.cos(this.yaw) * 2.2;
  }

  /** 引信事件：点燃瞬间与每次白烟闪烁各发一次，播放与粒子由组装根订阅 */
  private emitFuse(ignited: boolean): void {
    this.events.emit('entity:fuse', {
      type: this.type.id,
      id: this.id,
      x: this.pos.x,
      y: this.pos.y + this.height * 0.5,
      z: this.pos.z,
      ignited,
      progress: ignited ? 0 : 1 - Math.max(0, this.fuseTimer) / CREEPER_FUSE.seconds,
    });
  }

  update(dt: number, world: World, ctx?: EntityContext) {
    this.hurtCooldown = Math.max(0, this.hurtCooldown - dt);
    this.attackCooldown = Math.max(0, this.attackCooldown - dt);
    this.hurtFlash = Math.max(0, this.hurtFlash - dt);
    this.attackPoseTimer = Math.max(0, this.attackPoseTimer - dt);
    this.fleeTimer = Math.max(0, this.fleeTimer - dt);
    this.seagullFly = Math.max(0, this.seagullFly - dt);
    this.angerTimer = Math.max(0, this.angerTimer - dt);
    // 繁殖计时只在游玩态推进（标题 / 暂停时 ctx.playing === false）
    if (ctx?.playing !== false) {
      this.age += dt;
      this.loveTimer = Math.max(0, this.loveTimer - dt);
      this.cooldown = Math.max(0, this.cooldown - dt);
    }
    // 叫声：实体层只发带坐标的事件，播放与距离衰减由组装根订阅
    if (this.type.voice && !this.dead && ctx?.playing !== false) {
      this.ambientTimer -= dt;
      if (this.ambientTimer <= 0) {
        this.ambientTimer = 6 + Math.random() * 8;
        this.events.emit('entity:ambient', {
          type: this.type.id,
          id: this.id,
          x: this.pos.x,
          y: this.pos.y,
          z: this.pos.z,
        });
      }
    }
    // 河豚（深邃之海）：玩家靠近时膨胀并造成接触伤害；远离缓慢回落
    if (this.type.id === 'pufferfish' && ctx && !ctx.playerDead) {
      const pdx = blockDelta(world, this.pos.x, ctx.playerPos.x);
      const pdy = Math.abs(ctx.playerPos.y - this.pos.y);
      const pdz = blockDelta(world, this.pos.z, ctx.playerPos.z);
      const near = pdx * pdx + pdz * pdz < 2.2 * 2.2 && pdy < 1.6;
      const puffStep = Math.min(1, dt * (near ? 4 : 1.5));
      this.puff += ((near ? 1 : 0) - this.puff) * puffStep;
      if (near && this.puff > 0.5 && this.attackCooldown <= 0) {
        this.attackCooldown = 1.05;
        this.attackPoseTimer = POSTURE_SECONDS.attack;
        ctx.hurtPlayer(this.type.damage ?? 2, '河豚的毒素', 'attack', this.pos.x, this.pos.z);
      }
    }

    // 受击闪光的目标必须按体型基准缩放：写死 1 会让幼崽挨一下就变大。
    // 先推进 age 再算目标，成长跨过 growTime 的这一帧缩放就会跟上去。
    // 河豚膨胀叠加在体型上：完全膨胀时放大到 1.6 倍；苦力怕引信点燃后按进度膨胀。
    // 受击不再参与缩放（见 hurt()），scaleBase 只剩幼崽成长与上面两种膨胀来源。
    const fuseProgress = this.fusing ? 1 - Math.max(0, this.fuseTimer) / CREEPER_FUSE.seconds : 0;
    const scaleTarget = this.scaleBase * (1 + 0.6 * this.puff) * (1 + CREEPER_FUSE.swell * fuseProgress);
    const scaleNow = this.model.group.scale.x;
    if (Math.abs(scaleNow - scaleTarget) > 1e-4) {
      const diff = scaleTarget - scaleNow;
      const step = Math.sign(diff) * Math.min(Math.abs(diff), dt * 1.2);
      this.model.group.scale.setScalar(scaleNow + step);
    }

    // 篮球：绕过漫步 AI / 攻击 / 灼烧，直接走弹跳物理分支（既有 walk 实体零改动）
    if (this.type.physics === 'bounce') {
      this.updateBounce(dt, world);
      return;
    }

    // 白天灼烧（僵尸）：缓慢掉血；洞穴 / 屋檐下（头顶天空光不足）不灼烧
    if (this.type.burnInDay && ctx && ctx.daylight > 0.55) {
      const sky = world.getSkyLight(Math.floor(this.pos.x), Math.floor(this.pos.y + 1), Math.floor(this.pos.z));
      if (sky >= HOSTILE_SPAWN.burnSkyLight) this.hp = Math.max(0, this.hp - dt * 2.2);
    }

    let moving = false;
    let speed = 0;

    // 苦力怕引信：贴近玩家后嘶嘶作响、膨胀冒白烟，引信走完才爆炸；
    // 玩家退到取消距离之外或死亡时复位。点燃期间站定不追。
    if (this.type.explodeRadius && ctx) {
      const dy = Math.abs(ctx.playerPos.y - this.pos.y);
      const dist = Math.hypot(
        blockDelta(world, this.pos.x, ctx.playerPos.x),
        blockDelta(world, this.pos.z, ctx.playerPos.z),
      );
      const reachable = !ctx.playerDead && dy < CREEPER_FUSE.reachHeight;
      if (!this.fusing && reachable && dist <= CREEPER_FUSE.triggerRange) {
        this.fusing = true;
        this.fuseTimer = CREEPER_FUSE.seconds;
        this.fusePuff = 0;
        this.emitFuse(true);
      } else if (this.fusing && (!reachable || dist > CREEPER_FUSE.cancelRange)) {
        this.fusing = false;
        this.fuseTimer = CREEPER_FUSE.seconds;
      }
      if (this.fusing) {
        this.fuseTimer -= dt;
        this.fusePuff -= dt;
        if (this.fuseTimer <= 0) {
          this.fusing = false;
          ctx.explode?.(this.pos.x, this.pos.y + this.height * 0.5, this.pos.z, this.type.explodeRadius);
          this.hp = 0;
        } else if (this.fusePuff <= 0) {
          this.fusePuff = CREEPER_FUSE.puffInterval;
          this.emitFuse(false);
        }
      }
    }

    const ai = this.aiComponent;
    if (ai && ai.enabled) {
      // AI 行为树已在 AIService.update 中 tick，黑板已写入决策
      moving = ai.blackboard.get<boolean>('moving') === true;
      speed = ai.blackboard.get<number>('moveSpeed') ?? 0;
      const yaw = ai.blackboard.get<number>('moveYaw');
      if (typeof yaw === 'number') this.yaw = yaw;
      const flyY = ai.blackboard.get<number>('flyTargetY');
      if (typeof flyY === 'number') this.flyTargetY = flyY;
      // 吃草姿态：低头时站定（觅食目标的可见表现）
      if (ai.blackboard.get<boolean>('grazing') === true) {
        moving = false;
        speed = 0;
      }
      // 跳跃意图：寻路跨 1 格高差时由 AI 发起，物理仍在本层结算
      if (ai.blackboard.get<boolean>('jumpRequested') === true) {
        if (this.onGround) {
          this.vel.y = AI_JUMP_VELOCITY;
          this.onGround = false;
        }
        ai.blackboard.set('jumpRequested', false);
      }
      // 远程射击意图：AI 只写方向，箭矢由主装配注入的回调落地
      const shoot = ai.blackboard.get<{ dirX: number; dirY: number; dirZ: number; damage: number }>('shootRequest');
      if (shoot && ctx?.shoot) {
        const dir = new THREE.Vector3(shoot.dirX, shoot.dirY, shoot.dirZ);
        if (dir.lengthSq() > 1e-6) {
          dir.normalize();
          ctx.shoot(this.pos, dir, shoot.damage);
        }
        // 远程射击同样有前摇姿态（拉弓）：只影响表现，不改箭矢伤害与冷却
        this.attackPoseTimer = POSTURE_SECONDS.attack;
        ai.blackboard.set('shootRequest', undefined);
        ai.blackboard.set('wantShoot', false);
      }
      if (ai.blackboard.get<boolean>('wantAttack') === true && ctx && !ctx.playerDead) {
        const dy = Math.abs(ctx.playerPos.y - this.pos.y);
        const dist = Math.hypot(
          blockDelta(world, this.pos.x, ctx.playerPos.x),
          blockDelta(world, this.pos.z, ctx.playerPos.z),
        );
        if (dist < (this.type.attackRange ?? 1.8) && dy < 1.9) {
          // 难度倍率与暴击由 AI 层写入黑板（实体层不感知难度概念）
          this.strike(
            ctx,
            ai.blackboard.get<number>('attackDamageScale') ?? 1,
            ai.blackboard.get<boolean>('wantCrit') === true,
            ai.blackboard.get<number>('attackCooldownScale') ?? 1,
          );
          ai.blackboard.set('wantCrit', false);
        }
        ai.blackboard.set('wantAttack', false);
        ai.blackboard.set('wantCrit', false);
      }
    } else {
      if (this.hostile && ctx && !ctx.playerDead) {
        const dx = blockDelta(world, this.pos.x, ctx.playerPos.x);
        const dz = blockDelta(world, this.pos.z, ctx.playerPos.z);
        const dist = Math.hypot(dx, dz);
        if (dist < 26) {
          this.yaw = Math.atan2(-dx, -dz);
          moving = true;
          speed = this.type.speed * (dist > 2.2 ? 1.45 : 1.1);
          const dy = Math.abs(ctx.playerPos.y - this.pos.y);
          if (dist < (this.type.attackRange ?? 1.8) && dy < 1.9) this.strike(ctx);
        }
      }
    }

    // 金雕俯冲：水平接近玩家时把飞行目标压到玩家身体高度，否则只会在高空水平盘旋。
    if (this.type.id === 'golden_eagle' && ctx && !ctx.playerDead) {
      const dx = ctx.playerPos.x - this.pos.x;
      const dz = ctx.playerPos.z - this.pos.z;
      if (Math.hypot(dx, dz) < 14) this.flyTargetY = ctx.playerPos.y + 0.9;
      else if (this.flyTargetY === null) this.flyTargetY = this.pos.y;
    }

    // 受惊逃跑：覆盖 AI / 漫步决策，背向玩家加速离开。
    // 不走行为树：逃跑必须与受击同帧生效，而 AIService 是分帧预算的。
    if ((this.type.village || this.type.id === 'elk') && this.fleeTimer > 0 && ctx) {
      const dx = blockDelta(world, ctx.playerPos.x, this.pos.x);
      const dz = blockDelta(world, ctx.playerPos.z, this.pos.z);
      this.yaw = Math.atan2(-dx, -dz) + (this.id % 2 === 0 ? 0.35 : -0.35);
      moving = true;
      speed = this.type.id === 'elk' ? CONTINENT_MOBS.elk.fleeSpeed : this.type.speed * 1.7;
    }

    // 野牛反击：覆盖漫游，但不覆盖雪豹等已有行为树的主动攻击。
    if (this.type.id === 'bison' && this.angerTimer > 0 && ctx && !ctx.playerDead) {
      // 始终追踪玩家当前位置：箭矢传入的是命中点而不是射手位置，
      // 不能把它当作近战距离，否则远处射箭也会触发野牛冲撞伤害。
      const tx = ctx.playerPos.x;
      const tz = ctx.playerPos.z;
      const dx = tx - this.pos.x;
      const dz = tz - this.pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 1.6) {
        this.yaw = Math.atan2(-dx, -dz);
        moving = true;
        speed = this.type.speed * 1.35;
      }
      if (
        dist < (this.type.attackRange ?? 2.1) &&
        Math.abs(ctx.playerPos.y - this.pos.y) < 2 &&
        this.attackCooldown <= 0
      ) {
        this.attackCooldown = 1.05;
        this.attackPoseTimer = POSTURE_SECONDS.attack;
        ctx.hurtPlayer(this.type.damage ?? 4, '野牛的冲撞', 'attack', this.pos.x, this.pos.z);
        this.vel.x += -Math.sin(this.yaw) * 2.8;
        this.vel.z += -Math.cos(this.yaw) * 2.8;
      }
    }

    // 非追击状态：随机漫步（仅在无 AI 组件时使用硬编码逻辑）
    if (!this.aiComponent && !moving) {
      this.timer -= dt;
      if (this.timer <= 0) {
        if (this.state === 'idle') {
          this.state = 'walk';
          this.yaw = Math.random() * Math.PI * 2;
          this.timer = 2 + Math.random() * 4;
        } else {
          this.state = 'idle';
          this.timer = 1.5 + Math.random() * 3.5;
        }
      }
      moving = this.state === 'walk';
      speed = moving ? this.type.speed : 0;
    }

    // 海鸥：怕玩家——玩家靠近时立即背向起飞，盘旋数秒后自然落地。
    // 与村民受惊逃跑同口径放在行为树之外，保证同帧生效（行为树是分帧预算）。
    if (this.type.id === 'seagull' && ctx && !ctx.playerDead) {
      const ax = this.pos.x - ctx.playerPos.x;
      const az = this.pos.z - ctx.playerPos.z;
      if (Math.hypot(ax, az) < SEAGULL.fleeRadius) {
        if (this.seagullFly <= 0) this.flyTargetY = this.pos.y + 4;
        this.seagullFly = SEAGULL.flyDuration;
        this.yaw = Math.atan2(-ax, -az);
      }
    }
    const flyingNow = this.type.flying || (this.type.id === 'seagull' && this.seagullFly > 0);
    if (flyingNow && this.type.id === 'seagull') {
      // 盘旋：边飞边缓慢转向，计时结束后落回地面
      this.yaw += dt * 0.45;
      moving = true;
      speed = Math.max(speed, this.type.speed * 1.6);
    }

    // 引信点燃期间站定：苦力怕膨胀蓄力时不再贴脸追击（玩家有窗口后退）
    if (this.fusing) {
      moving = false;
      speed = 0;
    }

    // 绕障：被两格高的墙或封死的天花板挡住时，临时按侧向偏角移动（AI 给出的 yaw 不变）
    let moveYaw = this.yaw;
    if (this.sidestepTimer > 0) {
      this.sidestepTimer = Math.max(0, this.sidestepTimer - dt);
      moveYaw = this.yaw + this.sidestepSign * 1.1;
    }
    const fx = -Math.sin(moveYaw);
    const fz = -Math.cos(moveYaw);

    // 前方障碍 / 悬崖 / 水域检测（追击时不绕路，直接贴住；飞行生物不受地面约束）
    if (moving && !this.hostile && !this.type.aquatic && !flyingNow) {
      const ax = Math.floor(this.pos.x + fx * 0.8);
      const az = Math.floor(this.pos.z + fz * 0.8);
      const ay = Math.floor(this.pos.y);
      const headBlocked = world.isSolidAt(ax, ay, az) || world.isSolidAt(ax, ay + 1, az);
      const noGround = !world.isSolidAt(ax, ay - 1, az) && !world.isSolidAt(ax, ay - 2, az);
      const blockId = world.getBlock(ax, ay, az);
      const water = blockId !== 0 && world.registry.get(blockId).liquid;
      if ((headBlocked || noGround || water) && !(this.type.id === 'bison' && this.angerTimer > 0)) {
        this.yaw += Math.PI * (0.5 + Math.random() * 0.8);
        this.timer = Math.min(this.timer, 1.5);
        if (!this.hostile) moving = false;
      }
    }

    const inWater = world.registry.get(
      world.getBlock(Math.floor(this.pos.x), Math.floor(this.pos.y + 0.2), Math.floor(this.pos.z)),
    ).liquid;
    // 顺流推动（生存模式更新）：站在流水里的非飞行生物在 AI 目标速度上叠加上下游漂移；
    // 静水源满度差为 0 不推，实体物理只在宿主侧推进，联机权威口径与玩家推力一致
    const drift =
      inWater && !flyingNow
        ? sampleEntityDrift(
            world.registry,
            (x, y, z) => world.getBlock(x, y, z),
            Math.floor(this.pos.x),
            Math.floor(this.pos.y + 0.2),
            Math.floor(this.pos.z),
            FLUID_ENTITY_DRIFT_MAX,
          )
        : { x: 0, z: 0 };
    const k = 1 - Math.exp(-8 * dt);
    this.vel.x += (fx * speed + drift.x - this.vel.x) * k;
    this.vel.z += (fz * speed + drift.z - this.vel.z) * k;
    if (flyingNow) {
      // 飞行生物：无重力，垂直速度朝 AI 给出的目标高度做一阶趋近；
      // 没有目标高度时在当前高度悬停（蜜蜂 / 海鸥起飞盘旋都由此驱动）。
      const targetY = this.flyTargetY ?? this.pos.y;
      const dy = targetY - this.pos.y;
      const desired = Math.max(-1.6, Math.min(1.6, dy * 2.2));
      this.vel.y += (desired - this.vel.y) * (1 - Math.exp(-7 * dt));
    } else if (inWater) {
      // 水生生物悬浮在水中，而不是像误入水的陆生生物一样上浮
      this.vel.y = this.type.aquatic ? 0 : 2.2;
    } else {
      this.vel.y -= 24 * dt;
      this.vel.y = Math.max(this.vel.y, -40);
    }

    const res = moveBody(world, this, dt);
    if ((res.hitX || res.hitZ) && moving && !this.type.flying) {
      // 尝试跳上一格
      const ax = Math.floor(this.pos.x + fx * 0.7);
      const az = Math.floor(this.pos.z + fz * 0.7);
      const ay = Math.floor(this.pos.y);
      const canStepUp =
        this.onGround &&
        world.isSolidAt(ax, ay, az) &&
        !world.isSolidAt(ax, ay + 1, az) &&
        !world.isSolidAt(ax, ay + 2, az);
      if (canStepUp) {
        this.vel.y = 7.6;
        this.blockedTime = 0;
      } else if (this.hostile) {
        // 跳不上去（两格高墙 / 头顶封死）：持续受阻后侧向绕行，而不是贴墙原地踏步
        this.blockedTime += dt;
        if (this.blockedTime > 0.6 && this.sidestepTimer <= 0) {
          this.sidestepTimer = 1.2;
          this.sidestepSign = this.id % 2 === 0 ? 1 : -1;
          this.blockedTime = 0;
        }
      }
    } else if (this.blockedTime > 0) {
      this.blockedTime = Math.max(0, this.blockedTime - dt);
    }

    // 动画相位：行走 / 飞行时推进；在岗但站定（打铁 / 翻土）时也要推进，否则工作动作会冻住
    if (moving || flyingNow || this.working) this.phase += dt * (flyingNow ? 10 : 7);
    this.model.group.position.copy(this.pos);
    this.model.group.rotation.y = this.yaw + Math.PI;
    const animating = (moving && Math.abs(this.vel.x) + Math.abs(this.vel.z) > 0.2) || flyingNow;
    // 在岗判定（1.6.8-alpha.2）：节流复核与工作站的距离，只驱动动作与粒子，不改移动
    if (this.station) {
      this.workTimer -= dt;
      if (this.workTimer <= 0) {
        this.workTimer = 0.4;
        const sdx = blockDelta(world, this.pos.x, this.station.x);
        const sdz = blockDelta(world, this.pos.z, this.station.z);
        const near = this.fleeTimer <= 0 && Math.hypot(sdx, sdz) <= VILLAGES.workRange;
        if (near !== this.working) {
          this.working = near;
          this.model.setWorking?.(near);
        }
      }
    }
    // 姿态采样：优先级 受击 > 攻击 > 在岗 > 移动 > 待机；未接入姿态的模型忽略第四参
    const pose = this.posture.update(dt, {
      moving: animating,
      attack: this.attackPoseTimer,
      hurt: this.hurtFlash,
      working: this.working,
    });
    this.model.animate(this.phase, animating, undefined, pose);
    // 上下浮动必须叠加在实体位置上，不能由 animate() 直接写绝对坐标
    if (animating) {
      this.model.group.position.y += Math.abs(Math.sin(this.phase)) * (flyingNow ? 0.06 : 0.02);
    }

    // P5-15 踩踏形变：被动陆生生物走过雪面留下真实凹陷（玩家同口径，见 player.snowStepFeedback）
    this.trampleSnow(dt, animating, world);
  }

  /**
   * P5-15：被动生物的踩踏形变。着地且真的在移动时按位移累积，每 SNOW_LAYER.mobTrampleStep
   * 米踩实脚下一格雪（层级 -1）。敌对 / 水生 / 飞行单位不参与（对齐「被动生物」范围）。
   */
  private trampleSnow(dt: number, active: boolean, world: World): void {
    if (!active || !this.onGround || this.hostile || this.type.aquatic || this.type.flying) {
      return;
    }
    this.snowTrampleAcc += Math.hypot(this.vel.x, this.vel.z) * dt;
    if (this.snowTrampleAcc < SNOW_LAYER.mobTrampleStep) return;
    this.snowTrampleAcc = 0;
    trampleSnowAt(world, Math.floor(this.pos.x), Math.floor(this.pos.y - 0.05), Math.floor(this.pos.z));
  }

  /**
   * 篮球专用物理分支：无漫步 AI，只有重力 / 弹跳 / 滚动 / 冷却。
   * 核心时序：反弹必须用 moveBody 之前的入射速度（moveBody 会把撞地轴 vel.y 归零）。
   */
  private updateBounce(dt: number, world: World): void {
    const prevX = this.pos.x;
    const prevZ = this.pos.z;
    this.pickupCooldown = Math.max(0, this.pickupCooldown - dt);

    // (1) 记录撞地前入射竖直速度 —— 全方法最关键的一行
    const impactVy = this.vel.y;
    const wasGround = this.onGround;

    // (2) 重力 / 水中阻尼上浮 + 水平滚动摩擦（均在 moveBody 之前）
    const inWater = world.registry.get(
      world.getBlock(Math.floor(this.pos.x), Math.floor(this.pos.y + 0.2), Math.floor(this.pos.z)),
    ).liquid;
    if (inWater) {
      this.vel.y = Math.min(this.vel.y + 8 * dt, 2.2);
      this.vel.x *= 0.6;
      this.vel.z *= 0.6;
    } else {
      this.vel.y = Math.max(this.vel.y - BALL.GRAVITY * dt, -BALL.TERMINAL);
    }
    // 飞行段：二次空气阻力 + 马格努斯效应（自旋产生可观测弧线）。
    // 阻力只作用在速度上，不改 rollFriction 本体（保住帧率无关断言）。
    // onGround 此时还是上一帧状态（moveBody 之前），刚起跳会 Skip 一帧，无感。
    // 水中已有独立阻尼（每帧 ×0.6 + 上浮速度钳制 2.2），不叠加空气阻力。
    if (!this.onGround && !inWater) {
      const speed = Math.hypot(this.vel.x, this.vel.y, this.vel.z);
      const drag = airDragFactor(speed, dt);
      this.vel.x *= drag;
      this.vel.y *= drag;
      this.vel.z *= drag;
      if (this.spin.x || this.spin.y || this.spin.z) {
        const a = magnusAcceleration(this.spin, this.vel);
        this.vel.x += a.x * dt;
        this.vel.y += a.y * dt;
        this.vel.z += a.z * dt;
      }
    }
    this.vel.x = rollFriction(this.vel.x, dt);
    this.vel.z = rollFriction(this.vel.z, dt);

    // (3) moveBody 逐轴碰撞：会把撞地 / 撞墙 / 撞头轴的 vel 归零
    const hitXIn = this.vel.x;
    const hitZIn = this.vel.z;
    const res = moveBody(world, this, dt);

    // (4) 反弹：用 (1) 的 impactVy，不能用已被归零的 this.vel.y。
    // landed 仅在 vel.y < -8 时置位，衰减后的小弹跳靠 (!wasGround && onGround) 兜底。
    const justLanded = (!wasGround && this.onGround) || res.landed;
    if (justLanded && impactVy < 0) {
      const vy = bounceVy(impactVy);
      this.vel.y = vy; // 0 = 静止；>0 = 弹起
      this.vel.x *= 0.92;
      this.vel.z *= 0.92;
      // 落地切向速度转为自旋：球会因拍打 / 侧旋走出弧线
      this.spin = bounceSpin(this.spin, this.vel.x, this.vel.z);
      if (vy > 0) {
        this.events.emit('basketball:bounce', {
          id: this.id,
          x: this.pos.x,
          y: this.pos.y,
          z: this.pos.z,
          strength: Math.abs(impactVy),
        });
      }
    } else if (this.onGround) {
      // 地面滚动持续注入自旋（比例更高），让停球前的末段轨迹也有弧线
      this.spin = bounceSpin(this.spin, this.vel.x, this.vel.z, BALL.GROUND_SPIN_TRANSFER);
    }
    // 撞墙轻微反弹：moveBody 已归零该轴，这里用入射值补回一点
    if (res.hitX) this.vel.x = -hitXIn * BALL.WALL_RESTITUTION;
    if (res.hitZ) this.vel.z = -hitZIn * BALL.WALL_RESTITUTION;

    // (5) 球面按本帧实际位移滚动：轴 (dz,0,-dx) 保证向前滚而非反向滑
    const dx = this.pos.x - prevX;
    const dz = this.pos.z - prevZ;
    const dist = Math.hypot(dx, dz);
    if (dist > 1e-5) {
      ROLL_AXIS.set(dz, 0, -dx).normalize();
      this.model.group.rotateOnWorldAxis(ROLL_AXIS, dist / BALL.RADIUS);
    }
    // 自旋的额外视觉：绕自旋轴轻微旋转，让马格努斯弧线"看得见"
    const spinMag = Math.hypot(this.spin.x, this.spin.y, this.spin.z);
    if (spinMag > 1e-4) {
      ROLL_AXIS.set(this.spin.x, this.spin.y, this.spin.z).normalize();
      this.model.group.rotateOnWorldAxis(ROLL_AXIS, spinMag * dt * 0.12);
    }
    // 自旋指数衰减（帧率无关）
    this.spin.x = spinDecay(this.spin.x, dt);
    this.spin.y = spinDecay(this.spin.y, dt);
    this.spin.z = spinDecay(this.spin.z, dt);

    // (6) 同步模型：pos 是脚底，球心需上移一个半径
    this.model.group.position.copy(this.pos);
    this.model.group.position.y += BALL.RADIUS;
  }
}

export class EntityManager {
  readonly entities: Entity[] = [];
  private types = new Map<string, EntityType>();
  private popTimer = 0;
  targetPopulation = 7;
  /** 实验性玩法「生物生成」：false 时不再自动补刷生物（已存在的按距离/日照自然清退） */
  allowSpawn = true;
  /** 实验性玩法「村庄与村民」：false 时不再生成村民 / 流浪商人，交易入口失效（已生成地形不回滚） */
  villageEnabled = true;
  /** 敌对生物数量上限：随难度档缩放（normal 档 = 旧基线 hostileCap） */
  hostileCap: number = POPULATION.hostileCap;
  /** 掉落回调，由主装配接到可见掉落物管理器（带死亡坐标与来源串） */
  onDrop: ((name: string, count: number, x: number, y: number, z: number, source: string) => void) | null = null;
  /**
   * 生成 / 移除广播钩子（v1.7.1-alpha.1 PR-3）：宿主侧联机同步器订阅，
   * 访客侧镜像池不订阅（镜像的生命周期来自网络帧）。
   */
  onEntitySpawned: ((e: Entity) => void) | null = null;
  onEntityDespawned: ((e: Entity) => void) | null = null;
  /** 世界种子：掉落判定必须可复现 */
  private readonly seed: number;
  /** 最近一次 update / maintainPopulation 的日照，供 nightOnly 掉落使用 */
  private daylight = 1;
  /** 死亡序号：同一实体多次触发也能得到不同来源标识 */
  private killSerial = 0;
  /** 自然生成序号：加权类型抽取的确定性来源标识（typeId 覆盖时不递增） */
  private spawnSerial = 0;
  /** 求爱心形粒子的节流计时，避免每帧刷屏 */
  private heartTimer = 0;
  /** AI 服务：spawn/attach，despawn/detach */
  private aiService: AIService | null = null;

  constructor(
    private world: World,
    private scene: THREE.Scene,
    private events: EventService,
    seed = 0,
    private particles?: ParticlesLike,
    /** 模型工厂：headless 注入占位模型（无贴图 / 无几何）；浏览器缺省走真实 builder */
    private modelFactory?: (type: EntityType, variant?: string) => MobModel,
  ) {
    this.seed = seed;
    this.registerType({
      id: 'pig',
      label: '猪',
      width: 0.9,
      height: 0.95,
      speed: 1.15,
      build: buildPig,
      health: 8,
      drops: [
        { name: 'item:porkchop' },
        { name: 'item:fertilizer', chance: 0.12 },
        { name: 'item:leather', chance: 0.5 },
      ],
    });
    this.registerType({
      id: 'sheep',
      label: '羊',
      width: 0.9,
      height: 1.15,
      speed: 1.0,
      build: buildSheep,
      health: 8,
      drops: [{ name: 'white_wool' }, { name: 'item:fertilizer', chance: 0.12 }, { name: 'item:leather', chance: 0.3 }],
    });
    // 三种新被动动物：数值与掉落取自 tuning.ts 的 ANIMALS，掉落名一律 item: 前缀
    const cow = ANIMALS.cow;
    this.registerType({
      id: 'cow',
      label: '牛',
      width: cow.width,
      height: cow.height,
      speed: cow.speed,
      build: buildCow,
      health: cow.health,
      weight: cow.weight,
      drops: cow.drops,
    });
    const chicken = ANIMALS.chicken;
    this.registerType({
      id: 'chicken',
      label: '鸡',
      width: chicken.width,
      height: chicken.height,
      speed: chicken.speed,
      build: buildChicken,
      health: chicken.health,
      weight: chicken.weight,
      drops: chicken.drops,
    });
    const rabbit = ANIMALS.rabbit;
    this.registerType({
      id: 'rabbit',
      label: '兔',
      width: rabbit.width,
      height: rabbit.height,
      speed: rabbit.speed,
      build: buildRabbit,
      health: rabbit.health,
      weight: rabbit.weight,
      drops: rabbit.drops,
    });
    this.registerType({
      id: 'zombie',
      label: '僵尸',
      width: 0.6,
      height: 1.9,
      speed: 1.05,
      build: buildZombie,
      hostile: true,
      voice: 'zombie',
      health: 14,
      damage: 3,
      attackRange: 1.7,
      burnInDay: true,
      drops: [
        { name: 'item:apple', chance: 0.35 },
        { name: 'item:iron_ingot', chance: 0.15 },
        { name: 'item:iron_sword', chance: 0.04 },
      ],
    });
    this.registerType({
      id: 'skeleton',
      label: '骷髅',
      width: 0.6,
      height: 1.9,
      speed: 1.0,
      build: buildSkeleton,
      hostile: true,
      voice: 'skeleton',
      health: 12,
      damage: 2,
      attackRange: 1.7,
      burnInDay: true,
      drops: [{ name: 'item:bone_meal', chance: 0.75 }],
    });
    // ---- 内容更新：三种新生物（数值来自 tuning.ts 的 NEW_MOBS） ----
    const creeper = NEW_MOBS.creeper;
    this.registerType({
      id: 'creeper',
      label: '苦力怕',
      width: creeper.width,
      height: creeper.height,
      speed: creeper.speed,
      build: buildCreeper,
      hostile: true,
      voice: 'creeper',
      health: creeper.health,
      damage: creeper.damage,
      attackRange: creeper.attackRange,
      burnInDay: creeper.burnInDay,
      explodeRadius: creeper.explodeRadius,
      drops: creeper.drops.map((d) => ({ ...d })),
    });
    const spider = NEW_MOBS.spider;
    this.registerType({
      id: 'spider',
      label: '蜘蛛',
      width: spider.width,
      height: spider.height,
      speed: spider.speed,
      build: buildSpider,
      hostile: true,
      voice: 'spider',
      health: spider.health,
      damage: spider.damage,
      attackRange: spider.attackRange,
      burnInDay: spider.burnInDay,
      drops: spider.drops.map((d) => ({ ...d })),
    });
    const squid = NEW_MOBS.squid;
    this.registerType({
      id: 'squid',
      label: '鱿鱼',
      width: squid.width,
      height: squid.height,
      speed: squid.speed,
      build: buildSquid,
      health: squid.health,
      aquatic: squid.aquatic,
      drops: squid.drops.map((d) => ({ ...d })),
    });
    // 愿春风永续：蜜蜂——飞行、白天活动、访花授粉，掉落蜂巢
    this.registerType({
      id: 'bee',
      label: '蜜蜂',
      width: BEES.width,
      height: BEES.height,
      speed: BEES.speed,
      build: buildBee,
      health: BEES.health,
      flying: true,
      dayOnly: true,
      drops: [{ name: 'item:honeycomb', min: 1, max: 2 }],
    });
    // ---- 深邃之海：4 种水生鱼（数值来自 tuning.ts 的 NEW_MOBS / FISH）----
    const cod = NEW_MOBS.cod;
    this.registerType({
      id: 'cod',
      label: '鳕鱼',
      width: cod.width,
      height: cod.height,
      speed: cod.speed,
      build: buildCod,
      health: cod.health,
      aquatic: cod.aquatic,
      weight: cod.weight,
      drops: cod.drops.map((d) => ({ ...d })),
    });
    const salmon = NEW_MOBS.salmon;
    this.registerType({
      id: 'salmon',
      label: '鲑鱼',
      width: salmon.width,
      height: salmon.height,
      speed: salmon.speed,
      build: buildSalmon,
      health: salmon.health,
      aquatic: salmon.aquatic,
      weight: salmon.weight,
      drops: salmon.drops.map((d) => ({ ...d })),
    });
    const tropical = NEW_MOBS.tropical_fish;
    this.registerType({
      id: 'tropical_fish',
      label: '热带鱼',
      width: tropical.width,
      height: tropical.height,
      speed: tropical.speed,
      build: buildTropicalFish,
      health: tropical.health,
      aquatic: tropical.aquatic,
      weight: tropical.weight,
      drops: tropical.drops.map((d) => ({ ...d })),
    });
    const puffer = NEW_MOBS.pufferfish;
    this.registerType({
      id: 'pufferfish',
      label: '河豚',
      width: puffer.width,
      height: puffer.height,
      speed: puffer.speed,
      build: buildPufferfish,
      health: puffer.health,
      aquatic: puffer.aquatic,
      weight: puffer.weight,
      damage: puffer.damage,
      drops: puffer.drops.map((d) => ({ ...d })),
    });
    // ---- 热带风光：沙滩蟹（地面漫步）与棕榈林鹦鹉（飞行日行） ----
    this.registerType({
      id: 'crab',
      label: '沙滩蟹',
      width: CRAB.width,
      height: CRAB.height,
      speed: CRAB.speed,
      build: buildCrab,
      health: CRAB.health,
      drops: [{ name: 'item:crab_leg', min: 1, max: 1 }],
    });
    this.registerType({
      id: 'parrot',
      label: '鹦鹉',
      width: PARROT.width,
      height: PARROT.height,
      speed: PARROT.speed,
      build: buildParrot,
      health: PARROT.health,
      flying: true,
      dayOnly: true,
      drops: [{ name: 'item:feather', min: 1, max: 2 }],
    });
    // ---- 动态海洋与更真实的岛屿：海鸥（海岸 / 岛屿白天地面刷新，怕玩家飞离） ----
    // 掉落复用已有物品：羽毛与鸡蛋（鸡蛋已在 FOOD_VALUES 中，无需改共享的 tuning.ts）
    this.registerType({
      id: 'seagull',
      label: '海鸥',
      width: 0.55,
      height: 0.7,
      speed: 1.2,
      build: buildSeagull,
      health: 6,
      dayOnly: true,
      drops: [
        { name: 'item:feather', min: 1, max: 2 },
        { name: 'item:egg', chance: 0.5 },
      ],
    });
    // ---- 荒芜的大陆：秃鹫（荒芜上空盘旋的食腐者）与蝎子（夜行敌对） ----
    this.registerType({
      id: 'vulture',
      label: '秃鹫',
      width: VULTURE.width,
      height: VULTURE.height,
      speed: VULTURE.speed,
      build: buildVulture,
      health: VULTURE.health,
      flying: true,
      dayOnly: true,
      drops: [
        { name: 'item:feather', min: 1, max: 2 },
        { name: 'item:bone_meal', chance: 0.5 },
      ],
    });
    this.registerType({
      id: 'scorpion',
      label: '蝎子',
      width: SCORPION.width,
      height: SCORPION.height,
      speed: SCORPION.speed,
      build: buildScorpion,
      health: SCORPION.health,
      hostile: true,
      voice: 'scorpion',
      damage: SCORPION.damage,
      attackRange: SCORPION.attackRange,
      drops: [{ name: 'item:bone_meal', min: 1, max: 2 }],
    });

    // ---- 行星式内容更新（1.6.12）：星蛾（夜行飞行，星象群系）与陨星浮灵（敌对，陨星荒原）----
    this.registerType({
      id: 'star_moth',
      label: '星蛾',
      width: STAR_MOTH.width,
      height: STAR_MOTH.height,
      speed: STAR_MOTH.speed,
      build: buildStarMoth,
      health: STAR_MOTH.health,
      flying: true,
      nightOnly: true,
      weight: 1,
      drops: [{ name: 'item:star_dust', min: 1, max: 1 }],
    });
    this.registerType({
      id: 'meteor_wisp',
      label: '陨星浮灵',
      width: METEOR_WISP.width,
      height: METEOR_WISP.height,
      speed: METEOR_WISP.speed,
      build: buildMeteorWisp,
      health: METEOR_WISP.health,
      hostile: true,
      damage: METEOR_WISP.damage,
      attackRange: METEOR_WISP.attackRange,
      weight: 1,
      drops: [{ name: 'item:raw_star_iron', min: 1, max: 1 }],
    });

    // ---- 溶洞更新（1.6.13）：洞穴蝙蝠（夜行飞行）与溶洞甲虫（敌对，喀斯特群系）----
    this.registerType({
      id: 'cave_bat',
      label: '洞穴蝙蝠',
      width: CAVE_BAT.width,
      height: CAVE_BAT.height,
      speed: CAVE_BAT.speed,
      build: buildCaveBat,
      health: CAVE_BAT.health,
      flying: true,
      nightOnly: true,
      weight: 1,
      drops: [{ name: 'item:bat_wing', min: 1, max: 1 }],
    });
    this.registerType({
      id: 'karst_beetle',
      label: '溶洞甲虫',
      width: KARST_BEETLE.width,
      height: KARST_BEETLE.height,
      speed: KARST_BEETLE.speed,
      build: buildKarstBeetle,
      health: KARST_BEETLE.health,
      hostile: true,
      damage: KARST_BEETLE.damage,
      attackRange: KARST_BEETLE.attackRange,
      weight: 1,
      drops: [{ name: 'item:beetle_shell', min: 1, max: 1 }],
    });

    // ---- 草原生态：大草甸 / 热带草原专属动物（按群系刷新，不占全局配额） ----
    // 本批统一在白天刷新；狐狸的夜行性与畜牧玩法（骑乘 / 剪毛等）留下一批。
    this.registerType({
      id: 'horse',
      label: '马',
      width: GRASSLAND.horse.width,
      height: GRASSLAND.horse.height,
      speed: GRASSLAND.horse.speed,
      build: buildHorse,
      health: GRASSLAND.horse.health,
      weight: GRASSLAND.horse.weight,
      drops: GRASSLAND.horse.drops.map((d) => ({ ...d })),
    });
    this.registerType({
      id: 'alpaca',
      label: '羊蓦',
      width: GRASSLAND.alpaca.width,
      height: GRASSLAND.alpaca.height,
      speed: GRASSLAND.alpaca.speed,
      build: buildAlpaca,
      health: GRASSLAND.alpaca.health,
      weight: GRASSLAND.alpaca.weight,
      drops: GRASSLAND.alpaca.drops.map((d) => ({ ...d })),
    });
    this.registerType({
      id: 'fox',
      label: '狐狸',
      width: GRASSLAND.fox.width,
      height: GRASSLAND.fox.height,
      speed: GRASSLAND.fox.speed,
      build: buildFox,
      health: GRASSLAND.fox.health,
      weight: GRASSLAND.fox.weight,
      drops: GRASSLAND.fox.drops.map((d) => ({ ...d })),
    });

    // ---- 1.7.0 大陆：麋鹿 / 野牛 / 雪豹 / 金雕（独立生态域与上限） ----
    // 野牛同时属于草原与大陆：体型 / 权重 / 牛肉掉落取 GRASSLAND 口径，
    // 生命 / 敌对参数取 CONTINENT_MOBS 口径，两个生态的断言都不能退化。
    this.registerType({
      id: 'elk',
      label: '麋鹿',
      width: CONTINENT_MOBS.elk.width,
      height: CONTINENT_MOBS.elk.height,
      speed: CONTINENT_MOBS.elk.speed,
      build: buildElk,
      health: CONTINENT_MOBS.elk.health,
      drops: [
        { name: 'item:venison', min: 1, max: 3 },
        { name: 'item:leather', min: 1, max: 2 },
        { name: 'item:horn', chance: 0.65 },
      ],
    });
    this.registerType({
      id: 'bison',
      label: '野牛',
      width: GRASSLAND.bison.width,
      height: GRASSLAND.bison.height,
      speed: GRASSLAND.bison.speed,
      build: buildBison,
      health: GRASSLAND.bison.health,
      weight: GRASSLAND.bison.weight,
      damage: CONTINENT_MOBS.bison.damage,
      attackRange: CONTINENT_MOBS.bison.attackRange,
      drops: GRASSLAND.bison.drops.map((d) => ({ ...d })),
    });
    this.registerType({
      id: 'snow_leopard',
      label: '雪豹',
      width: CONTINENT_MOBS.snow_leopard.width,
      height: CONTINENT_MOBS.snow_leopard.height,
      speed: CONTINENT_MOBS.snow_leopard.speed,
      build: buildSnowLeopard,
      hostile: true,
      voice: 'beast',
      health: CONTINENT_MOBS.snow_leopard.health,
      damage: CONTINENT_MOBS.snow_leopard.damage,
      attackRange: CONTINENT_MOBS.snow_leopard.attackRange,
      drops: [{ name: 'item:fur', min: 1, max: 2 }],
    });
    this.registerType({
      id: 'golden_eagle',
      label: '金雕',
      width: CONTINENT_MOBS.golden_eagle.width,
      height: CONTINENT_MOBS.golden_eagle.height,
      speed: CONTINENT_MOBS.golden_eagle.speed,
      build: buildGoldenEagle,
      flying: true,
      dayOnly: true,
      hostile: true,
      voice: 'bird',
      health: CONTINENT_MOBS.golden_eagle.health,
      damage: CONTINENT_MOBS.golden_eagle.damage,
      attackRange: CONTINENT_MOBS.golden_eagle.attackRange,
      drops: [
        { name: 'item:feather', min: 2, max: 4 },
        { name: 'item:eagle_talon', min: 1, max: 2 },
      ],
    });
    // 1.6.3 村民与村庄：绑村生成（不走玩家附近随机刷）、不占普通种群配额、
    // 受惊逃跑、可交易。职业字段本批不启用，仅在 EntityType 上预留。
    this.registerType({
      id: 'villager',
      label: '村民',
      width: VILLAGER.width,
      height: VILLAGER.height,
      speed: VILLAGER.speed,
      build: buildVillager,
      health: VILLAGER.health,
      village: true,
    });
    // 1.6.3 流浪商人：限时到访的游商。同为 village 成员（不占普通种群配额、
    // 受惊逃跑、可交易），但由 maintainTraders 按游戏内时钟刷新与清退
    this.registerType({
      id: 'trader',
      label: '流浪商人',
      width: TRADER.width,
      height: TRADER.height,
      speed: TRADER.speed,
      build: buildTrader,
      health: TRADER.health,
      village: true,
    });
  }

  /** 普通生物配额是否已满（村庄成员不占配额，避免村民挤掉猪羊） */
  private atCap(): boolean {
    let n = 0;
    for (const e of this.entities) if (!e.type.village) n++;
    return n >= POPULATION.cap;
  }

  registerType(type: EntityType) {
    this.types.set(type.id, type);
  }

  getType(id: string) {
    return this.types.get(id);
  }

  setAIService(ai: AIService | null): void {
    this.aiService = ai;
  }

  spawn(typeId: string, x: number, y: number, z: number, netId?: string, variant?: string): Entity | null {
    const type = this.types.get(typeId);
    if (!type) return null;
    const e = new Entity(type, x, y, z, this.events, netId, this.world, variant, this.modelFactory);
    this.entities.push(e);
    this.scene.add(e.model.group);
    this.aiService?.attach(e, typeId);
    this.events.emit('entity:spawn', { type: typeId, id: e.id });
    this.onEntitySpawned?.(e);
    return e;
  }

  despawn(e: Entity) {
    const i = this.entities.indexOf(e);
    if (i >= 0) this.entities.splice(i, 1);
    this.aiService?.detach?.(e);
    this.scene.remove(e.model.group);
    // 模型几何 / 材质 / 纹理由 modelResources 进程级共享，单个实例离场不得释放；
    // 页面卸载时由 clearModelResourceCache() 统一释放。
    disposeModel(e.model.group);
    this.events.emit('entity:despawn', { type: e.type.id, id: e.id });
    this.onEntityDespawned?.(e);
  }

  /** 死亡：发事件 + 掉落 */
  private kill(e: Entity) {
    // 同一个来源串同时驱动掉落判定与散开，保证同种子同序列可复现
    const source = `e:${e.id}:${this.killSerial++}`;
    const dropped = rollDrops(e.type.drops ?? [], {
      seed: this.seed,
      source,
      daylight: this.daylight,
    });
    for (const d of dropped) {
      this.onDrop?.(d.name, d.count, e.pos.x, e.pos.y, e.pos.z, source);
    }
    // 死亡表现：白烟消散（粒子）+ 带坐标的死亡事件（音效由组装根按距离订阅）
    this.particles?.burst(e.pos.x, e.pos.y + e.height * 0.5, e.pos.z, [0.86, 0.86, 0.86], 12, 0.3, 1.4, 0.7);
    this.events.emit('entity:dead', {
      type: e.type.id,
      id: e.id,
      x: e.pos.x,
      y: e.pos.y,
      z: e.pos.z,
      byPlayer: e.killedByPlayer,
    });
    this.despawn(e);
  }

  /**
   * 被动动物加权抽取：来源标识来自 spawnSerial，与坐标 / 游荡的 Math.random() 解耦，
   * 同 seed + 同调用序列必然抽到同一类型。typeId 覆盖时本方法不会被调用，序号也不递增。
   */
  private pickPassiveType(): string {
    const table = Object.entries(ANIMALS) as [string, { weight?: number }][];
    const total = table.reduce((sum, [, a]) => sum + (a.weight ?? 1), 0);
    let r = (dropHash(this.seed, 'spawn:' + this.spawnSerial++, 0) / 4294967296) * total;
    for (const [id, a] of table) {
      r -= a.weight ?? 1;
      if (r < 0) return id;
    }
    return table[table.length - 1][0];
  }

  /**
   * 草原动物加权抽取：与 pickPassiveType 同口径——来源标识取自 spawnSerial，
   * 与坐标 / 游荡的 Math.random() 解耦，同 seed + 同调用序列必然抽到同一类型。
   */
  private pickGrasslandType(): string {
    const ordered = ['horse', 'bison', 'alpaca', 'fox'] as const;
    let total = 0;
    for (const id of ordered) total += GRASSLAND[id].weight;
    let r = (dropHash(this.seed, 'spawn:' + this.spawnSerial++, 0) / 4294967296) * total;
    for (const id of ordered) {
      r -= GRASSLAND[id].weight;
      if (r < 0) return id;
    }
    return ordered[ordered.length - 1];
  }

  /** 在玩家附近的草方块上生成生物 */
  trySpawnNear(playerPos: THREE.Vector3, typeId?: string) {
    if (!this.allowSpawn) return false;
    if (this.atCap()) return false;
    for (let attempt = 0; attempt < 12; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 16 + Math.random() * 22;
      const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
      const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
      const h = this.world.surfaceHeight(x, z);
      const top = this.world.getBlock(x, h, z);
      const above = this.world.getBlock(x, h + 1, z);
      if (this.world.registry.get(top).name === 'grass' && above === 0 && h > 31) {
        // 火焰蔓延（PR3）：落点附近 3 格内有火 / 营火则本次尝试失败，避免刷怪送死
        if (isFireNear(this.world, x, h + 1, z, 3)) continue;
        const type = typeId ?? this.pickPassiveType();
        this.spawn(type, x + 0.5, h + 1.05, z + 0.5);
        return true;
      }
    }
    return false;
  }

  /** 右键喂食：命中繁殖食物、成体且冷却结束时进入求爱窗口；其余情况静默失败 */
  feed(e: Entity, material: string): boolean {
    if (e.hostile || e.baby || e.cooldown > 0 || !isBreedFood(e.type.id, material)) return false;
    e.loveTimer = BREED.loveDuration;
    return true;
  }

  /** 幼崽落点：优先双亲中点，非法则退回父方附近一格（复用 trySpawnNear 的草地判定） */
  private spawnBaby(a: Entity, b: Entity): boolean {
    const spots: [number, number][] = [
      [Math.floor((a.pos.x + b.pos.x) / 2), Math.floor((a.pos.z + b.pos.z) / 2)],
      [Math.floor(a.pos.x) + 1, Math.floor(a.pos.z)],
      [Math.floor(a.pos.x) - 1, Math.floor(a.pos.z)],
      [Math.floor(a.pos.x), Math.floor(a.pos.z) + 1],
      [Math.floor(a.pos.x), Math.floor(a.pos.z) - 1],
    ];
    for (const [x, z] of spots) {
      const h = this.world.surfaceHeight(x, z);
      const top = this.world.getBlock(x, h, z);
      const above = this.world.getBlock(x, h + 1, z);
      if (this.world.registry.get(top).name !== 'grass' || above !== 0 || h <= 31) continue;
      const baby = this.spawn(a.type.id, x + 0.5, h + 1.05, z + 0.5);
      if (!baby) return false;
      baby.age = 0;
      baby.model.group.scale.setScalar(BREED.babyScale);
      return true;
    }
    return false;
  }

  /** 繁殖 tick：求爱双方靠近即生成幼崽并进入冷却；满员与非法落点静默跳过 */
  private updateBreeding(dt: number, playing: boolean) {
    if (!playing) return;
    this.heartTimer -= dt;
    const courting = this.entities.filter((e) => e.loveTimer > 0 && !e.baby && !e.hostile);
    if (courting.length && this.heartTimer <= 0) {
      this.heartTimer = 0.9;
      for (const e of courting) {
        this.particles?.burst(e.pos.x, e.pos.y + e.height + 0.45, e.pos.z, [1, 0.45, 0.72], 3, 0.22, 0.9);
      }
    }
    for (const a of courting) {
      if (a.loveTimer <= 0 || a.cooldown > 0) continue;
      const mate = pickMate(a, this.entities, BREED.mateRadius);
      if (!mate || !canBreed(a, mate)) continue;
      if (this.atCap()) return; // 全局上限：静默拒绝
      if (!this.spawnBaby(a, mate)) continue;
      a.cooldown = mate.cooldown = BREED.cooldown;
      a.loveTimer = mate.loveTimer = 0;
    }
  }

  update(dt: number, ctx: EntityContext) {
    this.daylight = ctx.daylight;
    for (const e of [...this.entities]) {
      e.update(dt, this.world, ctx);
      if (e.dead) this.kill(e);
    }
    this.updateBreeding(dt, ctx.playing !== false);
  }

  /**
   * 在近岸水体生成鱿鱼（内容更新）。脚底落在水面下的水格中，
   * 数量上限 2，避免把水生生物刷满整片海。
   */
  private trySpawnSquid(playerPos: THREE.Vector3): boolean {
    if (!this.allowSpawn || this.atCap()) return false;
    if (this.entities.filter((e) => e.type.id === 'squid').length >= 2) return false;
    for (let attempt = 0; attempt < 12; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 10 + Math.random() * 18;
      const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
      const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
      const h = this.world.surfaceHeight(x, z);
      const isWater = (id: number) => id !== 0 && this.world.registry.get(id).liquid;
      if (isWater(this.world.getBlock(x, h + 1, z)) && isWater(this.world.getBlock(x, h + 2, z))) {
        this.spawn('squid', x + 0.5, h + 1.5, z + 0.5);
        return true;
      }
    }
    return false;
  }

  /**
   * 在近岸水域按同种小群生成鱼（深邃之海）。
   * 落点要求海平面下至少 3 格连续水体，避免把鱼刷进浮冰 / 浅滩；
   * 一群 FISH.schoolMin~schoolMax 只，全部鱼类共享 FISH.cap 上限。
   */
  private trySpawnFish(playerPos: THREE.Vector3): boolean {
    if (!this.allowSpawn || this.entities.length >= POPULATION.cap) return false;
    const fishCount = this.entities.filter((e) => FISH_TYPES.includes(e.type.id as FishType)).length;
    if (fishCount >= FISH.cap) return false;
    const table = FISH_TYPES.map((id) => ({
      id,
      weight: (NEW_MOBS as Record<string, { weight?: number }>)[id].weight ?? 1,
    }));
    const total = table.reduce((s, t) => s + t.weight, 0);
    const isWater = (id: number) => id !== 0 && this.world.registry.get(id).liquid;
    for (let attempt = 0; attempt < 10; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = FISH.distMin + Math.random() * (FISH.distMax - FISH.distMin);
      const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
      const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
      const h = this.world.surfaceHeight(x, z);
      if (!isWater(this.world.getBlock(x, h + 1, z)) || !isWater(this.world.getBlock(x, h + 3, z))) continue;
      // 按权重抽一种鱼
      let r = Math.random() * total;
      let typeId: FishType = FISH_TYPES[0];
      for (const t of table) {
        r -= t.weight;
        if (r < 0) {
          typeId = t.id;
          break;
        }
      }
      const school = FISH.schoolMin + ((Math.random() * (FISH.schoolMax - FISH.schoolMin + 1)) | 0);
      const n = Math.min(school, FISH.cap - fishCount);
      let spawned = 0;
      for (let k = 0; k < n; k++) {
        // 同群个体在落点附近小半径内各自找水格，形成松散鱼群
        const fx = x + ((Math.random() * 5) | 0) - 2;
        const fz = z + ((Math.random() * 5) | 0) - 2;
        const fh = this.world.surfaceHeight(fx, fz);
        if (!isWater(this.world.getBlock(fx, fh + 1, fz))) continue;
        this.spawn(typeId, fx + 0.5, fh + 1.2 + Math.random() * 1.6, fz + 0.5);
        spawned++;
      }
      if (spawned > 0) return true;
    }
    return false;
  }

  /**
   * 在玩家附近的花朵旁刷新蜜蜂（愿春风永续）。
   * 只在白天 / 非雨天调用；同屏上限 BEES.cap，落点必须是花且下方有支撑。
   */
  trySpawnBee(playerPos: THREE.Vector3, flowerAt: (x: number, y: number, z: number) => boolean): boolean {
    if (!this.allowSpawn) return false;
    if (this.atCap()) return false;
    if (this.entities.filter((e) => e.type.id === 'bee').length >= BEES.cap) return false;
    for (let attempt = 0; attempt < 14; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 8 + Math.random() * 18;
      const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
      const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
      const h = this.world.surfaceHeight(x, z);
      if (h <= 1) continue;
      for (let dy = 0; dy <= 2; dy++) {
        if (!flowerAt(x, h + dy, z)) continue;
        if (!this.world.isSolidAt(x, h - 1, z)) continue;
        this.spawn('bee', x + 0.5, h + dy + 0.9, z + 0.5);
        return true;
      }
    }
    return false;
  }

  /**
   * 绑村补员（1.6.3）：玩家靠近某村（村界 + VILLAGES.spawnRange）时按 capPerVillage 补足，
   * 全局上限 capTotal。落点由 villageHash(seed, gx, gz, salt + 100 + i) 派生，
   * 同一世界永远同一批站位；只在该列区块已生成时落实体，避免实体悬空。
   * 关闭「村庄与村民」开关时清退全部村庄成员（地形不回滚）。
   */
  private maintainVillagers(playerPos: THREE.Vector3): void {
    const members = this.entities.filter((e) => e.type.village);
    if (!this.villageEnabled) {
      for (const e of members) this.despawn(e);
      return;
    }
    const gen = this.world.generator;
    if (!gen.villageAt) return;
    if (members.length >= VILLAGES.capTotal) return;
    const cell = VILLAGE.cell;
    const pgx = Math.floor(playerPos.x / cell);
    const pgz = Math.floor(playerPos.z / cell);
    for (let gz = pgz - 1; gz <= pgz + 1; gz++) {
      for (let gx = pgx - 1; gx <= pgx + 1; gx++) {
        const villageGx = wrapGrid(this.world, gx, cell);
        const villageGz = wrapGrid(this.world, gz, cell);
        const layout = gen.villageAt(gx, gz);
        if (!layout) continue;
        if (
          Math.hypot(blockDelta(this.world, playerPos.x, layout.cx), blockDelta(this.world, playerPos.z, layout.cz)) >
          layout.radius + VILLAGES.spawnRange
        )
          continue;
        // 序号取首个空位：村民被击杀 / 清退后新成员不复用旧序号，
        // 否则同村会出现同报价 key、同落点的“双胞胎”
        const used = new Set<number>();
        for (const e of this.entities) {
          if (
            e.type.id === 'villager' &&
            e.village &&
            wrapGrid(this.world, e.village.gx, cell) === villageGx &&
            wrapGrid(this.world, e.village.gz, cell) === villageGz
          ) {
            used.add(e.village.index);
          }
        }
        for (let i = 0; i < VILLAGES.capPerVillage; i++) {
          if (used.has(i)) continue;
          if (this.entities.filter((e) => e.type.village).length >= VILLAGES.capTotal) return;
          // 职业按村内序号取模绑定工作站（1.6.8-alpha.2）：布局是确定性派生，实体侧与 Worker 结论一致
          const stations = layout.stations ?? [];
          const profession = villagerProfession(stations, i);
          const station = stations.find((s) => s.profession === profession);
          // 同一 index 最多试 4 个确定性落点（全部无效则本轮跳过，下轮重试）
          for (let attempt = 0; attempt < 4; attempt++) {
            const k = i + attempt * 31;
            const ang = villageHash(this.seed, gx, gz, VILLAGE.salt + 100 + k) * Math.PI * 2;
            const r = 3 + villageHash(this.seed, gx, gz, VILLAGE.salt + 120 + k) * (layout.radius - 6);
            const x = Math.floor(layout.cx + Math.cos(ang) * r);
            const z = Math.floor(layout.cz + Math.sin(ang) * r);
            if (!this.world.getChunk(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE))?.generated) continue;
            const h = this.world.surfaceHeight(x, z);
            if (h <= 1 || h >= 250) continue;
            const top = this.world.getBlock(x, h, z);
            if (this.world.getBlock(x, h + 1, z) !== 0 || this.world.registry.get(top).liquid) continue;
            const e = this.spawn('villager', x + 0.5, h + 1.05, z + 0.5, undefined, profession);
            if (!e) continue;
            e.village = { gx: villageGx, gz: villageGz, index: i };
            e.profession = profession;
            e.station = station ? { x: station.x, z: station.z } : undefined;
            // AI 需要村中心与村界：写进黑板，VillageWander / GoHome 据此约束
            e.aiComponent?.blackboard.set('home', { x: layout.cx, z: layout.cz, radius: layout.radius });
            break;
          }
        }
      }
    }
  }

  /**
   * 流浪商人的限时到访（1.6.3-alpha.1）。
   *
   * 窗口由 (seed, slot) 决定，slot = floor(world.playTime / cooldown)；同一窗口内
   * 「是否出现」与「落点」恒定，到 lifetime 结束自行离开。因此重进世界 / 联机
   * 两端看到的是同一位商人，报价 key（traderOfferKey(seed, serial)）也不漂移。
   */
  private traderCheckAt = 0;

  private maintainTraders(playerPos: THREE.Vector3): void {
    // 限时刷新按「游玩时间」计：暂停（面板 / 菜单）与 loading 不流失
    const now = this.world.playTime;
    // 到期离开：以到访窗口时刻为准，不因玩家离开而续命
    for (const e of [...this.entities]) {
      if (e.type.id !== 'trader' || !e.trader) continue;
      if (now >= e.trader.serial * TRADER.cooldown + TRADER.lifetime) this.despawn(e);
    }
    if (!this.villageEnabled) return;
    if (now < this.traderCheckAt + TRADER.checkInterval) return;
    this.traderCheckAt = now;
    const current = this.entities.filter((e) => e.type.id === 'trader').length;
    if (current >= TRADER.max) return;
    const win = traderWindow(this.seed, now);
    if (!win.appears || now >= win.end) return;
    const p = traderSpawnPoint(this.seed, win.slot, playerPos.x, playerPos.z);
    const x = Math.floor(p.x);
    const z = Math.floor(p.z);
    if (!this.world.getChunk(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE))?.generated) return;
    const h = this.world.surfaceHeight(x, z);
    if (h <= 1 || h >= 250) return;
    const top = this.world.getBlock(x, h, z);
    if (this.world.getBlock(x, h + 1, z) !== 0 || this.world.registry.get(top).liquid) return;
    const e = this.spawn('trader', x + 0.5, h + 1.05, z + 0.5);
    if (!e) return;
    e.trader = { serial: win.slot };
    // 只在落点附近徘徊（半径取 TRADER.radius），不追人、不夜归
    e.aiComponent?.blackboard.set('home', { x: x + 0.5, z: z + 0.5, radius: TRADER.radius });
  }

  /**

   * 热带风光：在热带群系（palm_beach / mangrove / volcano）的地表刷新沙滩蟹。
   * 只在白天调用；同屏上限 CRAB.cap，落点必须是非水体地面。
   */
  private trySpawnCrab(playerPos: THREE.Vector3, biomeAt: (x: number, z: number) => string): boolean {
    if (!this.allowSpawn) return false;
    if (this.entities.length >= POPULATION.cap) return false;
    if (this.entities.filter((e) => e.type.id === 'crab').length >= CRAB.cap) return false;
    for (let attempt = 0; attempt < 10; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 10 + Math.random() * 18;
      const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
      const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
      if (!TROPIC_BIOMES.includes(biomeAt(x, z))) continue;
      const h = this.world.surfaceHeight(x, z);
      if (h <= 1) continue;
      if (!this.world.isSolidAt(x, h, z)) continue;
      if (this.world.registry.get(this.world.getBlock(x, h + 1, z)).liquid) continue;
      this.spawn('crab', x + 0.5, h + 1, z + 0.5);
      return true;
    }
    return false;
  }

  /**
   * 热带风光：在热带群系的上空刷新鹦鹉（飞行，镜像蜜蜂的白天刷新框架）。
   * 落点取地表上方 2~5 格的空气位，避免贴地卡进树冠。
   */
  private trySpawnParrot(playerPos: THREE.Vector3, biomeAt: (x: number, z: number) => string): boolean {
    if (!this.allowSpawn) return false;
    if (this.entities.length >= POPULATION.cap) return false;
    if (this.entities.filter((e) => e.type.id === 'parrot').length >= PARROT.cap) return false;
    for (let attempt = 0; attempt < 10; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 8 + Math.random() * 16;
      const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
      const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
      if (!TROPIC_BIOMES.includes(biomeAt(x, z))) continue;
      const h = this.world.surfaceHeight(x, z);
      if (h <= 1) continue;
      this.spawn('parrot', x + 0.5, h + 2 + Math.random() * 3, z + 0.5);
      return true;
    }
    return false;
  }

  /**
   * 动态海洋与更真实的岛屿：白天在海岸 / 岛屿群系地面刷新海鸥。
   * 镜像沙滩蟹的落点判定，额外要求海平面以上的非水体地面与两格净空；
   * 同屏上限 SEAGULL.cap，不挤占猪羊的被动配额。
   */
  private trySpawnSeagull(playerPos: THREE.Vector3, biomeAt: (x: number, z: number) => string): boolean {
    if (!this.allowSpawn || this.entities.length >= POPULATION.cap) return false;
    if (this.entities.filter((e) => e.type.id === 'seagull').length >= SEAGULL.cap) return false;
    for (let attempt = 0; attempt < 10; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 10 + Math.random() * 18;
      const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
      const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
      if (!SEAGULL_BIOMES.includes(biomeAt(x, z))) continue;
      const h = this.world.surfaceHeight(x, z);
      if (h <= SEA_LEVEL || h >= WORLD_HEIGHT - 4) continue;
      if (!this.world.isSolidAt(x, h, z)) continue;
      if (this.world.registry.get(this.world.getBlock(x, h + 1, z)).liquid) continue;
      if (this.world.isSolidAt(x, h + 1, z) || this.world.isSolidAt(x, h + 2, z)) continue;
      this.spawn('seagull', x + 0.5, h + 1.05, z + 0.5);
      return true;
    }
    return false;
  }

  /**
   * 荒芜的大陆：在荒芜群系（wasteland / dead_forest / salt_flat）上空刷新秃鹫。
   * 镜像鹦鹉的白天飞行刷新框架，落点取地表上方 3~7 格（秃鹫盘旋高度更高）。
   */
  private trySpawnVulture(playerPos: THREE.Vector3, biomeAt: (x: number, z: number) => string): boolean {
    if (!this.allowSpawn) return false;
    if (this.entities.length >= POPULATION.cap) return false;
    if (this.entities.filter((e) => e.type.id === 'vulture').length >= VULTURE.cap) return false;
    for (let attempt = 0; attempt < 10; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 10 + Math.random() * 20;
      const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
      const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
      if (!WASTELAND_BIOMES.includes(biomeAt(x, z))) continue;
      const h = this.world.surfaceHeight(x, z);
      if (h <= 1) continue;
      this.spawn('vulture', x + 0.5, h + 3 + Math.random() * 4, z + 0.5);
      return true;
    }
    return false;
  }

  /**
   * 荒芜的大陆：夜间在荒芜群系地表刷新蝎子（敌对，不进全局敌对池）。
   * 敌对总量仍受「同屏敌对 < 4」约束，白天由 maintainPopulation 的日照清退自然消失。
   */
  private trySpawnScorpion(playerPos: THREE.Vector3, biomeAt: (x: number, z: number) => string): boolean {
    if (!this.allowSpawn) return false;
    if (this.entities.length >= POPULATION.cap) return false;
    if (this.entities.filter((e) => e.type.hostile).length >= 4) return false;
    if (this.entities.filter((e) => e.type.id === 'scorpion').length >= SCORPION.cap) return false;
    for (let attempt = 0; attempt < 10; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 10 + Math.random() * 14;
      const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
      const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
      if (!WASTELAND_BIOMES.includes(biomeAt(x, z))) continue;
      const h = this.world.surfaceHeight(x, z);
      if (h <= 1) continue;
      if (!this.world.isSolidAt(x, h, z)) continue;
      if (this.world.registry.get(this.world.getBlock(x, h + 1, z)).liquid) continue;
      this.spawn('scorpion', x + 0.5, h + 1, z + 0.5);
      return true;
    }
    return false;
  }

  /**
   * 夜里在星象群系（starlit_meadow / aurora_tundra）上空刷新星蛾（1.6.12 行星式内容更新）。
   * 镜像秃鹫的飞行刷新框架，落点取地表上方 1~3 格；白天 / 雨天由 nightOnly 清退。
   */
  private trySpawnStarMoth(playerPos: THREE.Vector3, biomeAt: (x: number, z: number) => string): boolean {
    if (!this.allowSpawn) return false;
    if (this.entities.filter((e) => e.type.id === 'star_moth').length >= STAR_MOTH.cap) return false;
    for (let attempt = 0; attempt < 10; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 8 + Math.random() * 16;
      const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
      const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
      if (!STAR_MOTH_BIOMES.includes(biomeAt(x, z))) continue;
      const h = this.world.surfaceHeight(x, z);
      if (h <= 1) continue;
      this.spawn('star_moth', x + 0.5, h + 1.2 + Math.random() * 1.8, z + 0.5);
      return true;
    }
    return false;
  }

  /**
   * 夜里在陨星荒原地表刷新陨星浮灵（1.6.12 行星式内容更新）。
   * 镜像蝎子的敌对刷新框架（敌对配额 / 地表支撑 / 非液体落点），仅生存模式调用。
   */
  private trySpawnMeteorWisp(playerPos: THREE.Vector3, biomeAt: (x: number, z: number) => string): boolean {
    if (!this.allowSpawn) return false;
    if (this.entities.length >= POPULATION.cap) return false;
    if (this.entities.filter((e) => e.type.hostile).length >= 4) return false;
    if (this.entities.filter((e) => e.type.id === 'meteor_wisp').length >= METEOR_WISP.cap) return false;
    for (let attempt = 0; attempt < 10; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 10 + Math.random() * 14;
      const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
      const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
      if (!WISP_BIOMES.includes(biomeAt(x, z))) continue;
      const h = this.world.surfaceHeight(x, z);
      if (h <= 1) continue;
      if (!this.world.isSolidAt(x, h, z)) continue;
      if (this.world.registry.get(this.world.getBlock(x, h + 1, z)).liquid) continue;
      this.spawn('meteor_wisp', x + 0.5, h + 1, z + 0.5);
      return true;
    }
    return false;
  }

  /**
   * 夜里在喀斯特群系上空刷新洞穴蝙蝠（1.6.13 溶洞更新）。
   * 镜像星蛾的飞行刷新框架，落点取地表上方 1~3 格；白天 / 雨天由 nightOnly 清退。
   */
  private trySpawnCaveBat(playerPos: THREE.Vector3, biomeAt: (x: number, z: number) => string): boolean {
    if (!this.allowSpawn) return false;
    if (this.entities.filter((e) => e.type.id === 'cave_bat').length >= CAVE_BAT.cap) return false;
    for (let attempt = 0; attempt < 10; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 8 + Math.random() * 16;
      const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
      const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
      if (!KARST_BIOMES.includes(biomeAt(x, z))) continue;
      const h = this.world.surfaceHeight(x, z);
      if (h <= 1) continue;
      this.spawn('cave_bat', x + 0.5, h + 1.2 + Math.random() * 1.8, z + 0.5);
      return true;
    }
    return false;
  }

  /**
   * 夜里在喀斯特群系地表刷新溶洞甲虫（1.6.13 溶洞更新）。
   * 镜像陨星浮灵的敌对刷新框架（敌对配额 / 地表支撑 / 非液体落点），仅生存模式调用。
   */
  private trySpawnKarstBeetle(playerPos: THREE.Vector3, biomeAt: (x: number, z: number) => string): boolean {
    if (!this.allowSpawn) return false;
    if (this.entities.length >= POPULATION.cap) return false;
    if (this.entities.filter((e) => e.type.hostile).length >= 4) return false;
    if (this.entities.filter((e) => e.type.id === 'karst_beetle').length >= KARST_BEETLE.cap) return false;
    for (let attempt = 0; attempt < 10; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 10 + Math.random() * 14;
      const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
      const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
      if (!KARST_BIOMES.includes(biomeAt(x, z))) continue;
      const h = this.world.surfaceHeight(x, z);
      if (h <= 1) continue;
      if (!this.world.isSolidAt(x, h, z)) continue;
      if (this.world.registry.get(this.world.getBlock(x, h + 1, z)).liquid) continue;
      this.spawn('karst_beetle', x + 0.5, h + 1, z + 0.5);
      return true;
    }
    return false;
  }

  /**
   * 草原生态：在大草甸 / 热带草原地表刷新草原动物（马 / 野牛 / 羊蓦 / 狐狸）。
   * 只在白天调用；四种共享 GRASSLAND.cap 上限。落点接受草方块与干草方块两种地表。
   */
  private trySpawnPrairie(playerPos: THREE.Vector3, biomeAt: (x: number, z: number) => string): boolean {
    if (!this.allowSpawn) return false;
    if (this.entities.length >= POPULATION.cap) return false;
    const grasslandCount = this.entities.filter((e) => GRASSLAND_IDS.includes(e.type.id)).length;
    if (grasslandCount >= GRASSLAND.cap) return false;
    for (let attempt = 0; attempt < 10; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 10 + Math.random() * 18;
      const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
      const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
      if (!PRAIRIE_BIOMES.includes(biomeAt(x, z))) continue;
      const h = this.world.surfaceHeight(x, z);
      if (h <= 31) continue;
      const topName = this.world.registry.get(this.world.getBlock(x, h, z)).name;
      if (topName !== 'grass' && topName !== 'dry_grass') continue;
      if (this.world.isSolidAt(x, h + 1, z)) continue;
      this.spawn(this.pickGrasslandType(), x + 0.5, h + 1.05, z + 0.5);
      return true;
    }
    return false;
  }

  /**
   * 大陆专属刷新：每 3 秒最多补一种，数量按类型独立封顶。
   * 群系由 generator.columnInfo 注入；地面落点要求实体上方两格为空气，
   * 避免把 2.3 格高的麋鹿刷进树叶或岩壁。
   */
  private trySpawnContinentMobs(
    playerPos: THREE.Vector3,
    biomeAt: (x: number, z: number) => string,
    daylight: number,
    wet: boolean,
  ): boolean {
    if (!this.allowSpawn || this.entities.length >= POPULATION.cap) return false;
    const has = (id: string) => this.entities.reduce((n, e) => n + (e.type.id === id ? 1 : 0), 0);
    const candidates: {
      id: 'elk' | 'bison' | 'snow_leopard' | 'golden_eagle';
      biomes: readonly string[];
      cap: number;
      hostile?: boolean;
    }[] = [
      { id: 'elk', biomes: CONTINENT_FOREST, cap: CONTINENT_MOBS.elk.cap },
      { id: 'bison', biomes: CONTINENT_PLATEAU, cap: CONTINENT_MOBS.bison.cap },
      { id: 'snow_leopard', biomes: CONTINENT_PEAKS, cap: CONTINENT_MOBS.snow_leopard.cap, hostile: true },
      { id: 'golden_eagle', biomes: CONTINENT_PEAKS, cap: CONTINENT_MOBS.golden_eagle.cap, hostile: true },
    ];
    for (const candidate of candidates) {
      if (candidate.id === 'golden_eagle' && !(daylight > 0.6 && !wet)) continue;
      if (has(candidate.id) >= candidate.cap) continue;
      if (candidate.hostile && this.entities.filter((e) => e.type.hostile).length >= 4) continue;
      for (let attempt = 0; attempt < 8; attempt++) {
        const ang = Math.random() * Math.PI * 2;
        const dist = CONTINENT_MOBS.distMin + Math.random() * (CONTINENT_MOBS.distMax - CONTINENT_MOBS.distMin);
        const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
        const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
        if (!candidate.biomes.includes(biomeAt(x, z))) continue;
        // isSolidAt 对未生成区块返回 true（物理防掉出世界），不能用来验证刷怪地面；
        // getBlock 在那里又恒为 AIR，会让净空检查假通过。只在已落地的真实地形上刷新。
        const chunk = this.world.getChunk(x >> 4, z >> 4);
        if (!chunk?.generated) continue;
        const h = this.world.surfaceHeight(x, z);
        if (h <= SEA_LEVEL + 1 || h >= WORLD_HEIGHT - 8) continue;
        if (candidate.id === 'golden_eagle') {
          this.spawn(candidate.id, x + 0.5, h + 5 + Math.random() * 4, z + 0.5);
          return true;
        }
        if (!this.world.isSolidAt(x, h, z)) continue;
        const type = this.getType(candidate.id);
        const clearance = type && type.height > 1.9 ? 3 : 2;
        let clear = true;
        for (let dy = 1; dy <= clearance; dy++) {
          const id = this.world.getBlock(x, h + dy, z);
          if (id !== 0 && this.world.registry.get(id).solid) {
            clear = false;
            break;
          }
        }
        if (!clear) continue;
        this.spawn(candidate.id, x + 0.5, h + 1.02, z + 0.5);
        return true;
      }
    }
    return false;
  }

  /** 按 EntityType.weight 从全局敌对池加权抽一个类型（权重全 0 时退回池首） */
  private pickHostileType(): string {
    const pool = HOSTILE_SPAWN.pool;
    const weightOf = (id: string) => this.getType(id)?.weight ?? 1;
    let total = 0;
    for (const id of pool) total += weightOf(id);
    let r = Math.random() * total;
    for (const id of pool) {
      r -= weightOf(id);
      if (r < 0) return id;
    }
    return pool[0];
  }

  /**
   * 敌对刷新落点判定：脚下是实心非液体方块、头顶两格净空、有效光照够暗。
   * 未生成的区块一律拒绝（那里读到的方块恒为空气、光照恒为 0，会假通过）。
   */
  private hostileSpotOk(x: number, y: number, z: number, daylight: number): boolean {
    if (y < 2 || y > WORLD_HEIGHT - 3) return false;
    if (!this.world.getChunk(x >> 4, z >> 4)?.generated) return false;
    const below = this.world.registry.get(this.world.getBlock(x, y - 1, z));
    if (!below.solid || below.liquid) return false;
    for (let dy = 0; dy <= 1; dy++) {
      const id = this.world.getBlock(x, y + dy, z);
      if (id === 0) continue;
      const def = this.world.registry.get(id);
      if (def.solid || def.liquid) return false;
    }
    return isDarkEnoughToSpawn(this.world.getSkyLight(x, y, z), this.world.getBlockLight(x, y, z), daylight);
  }

  /**
   * 敌对刷新（暗处才刷怪）：在玩家周围的距离环内随机取列，按 caveChance 决定落地下还是地表。
   * 与被动动物配额解耦：只看敌对上限与光照，洞穴全天可刷、露天只在夜里刷。
   */
  private trySpawnHostile(playerPos: THREE.Vector3, daylight: number): boolean {
    if (!this.allowSpawn) return false;
    if (this.entities.length >= POPULATION.cap) return false;
    if (this.entities.filter((e) => e.type.hostile).length >= POPULATION.hostileCap) return false;
    if (Math.random() > HOSTILE_SPAWN.chance) return false;
    for (let attempt = 0; attempt < HOSTILE_SPAWN.attempts; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = HOSTILE_SPAWN.distMin + Math.random() * (HOSTILE_SPAWN.distMax - HOSTILE_SPAWN.distMin);
      const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
      const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
      const surface = this.world.surfaceHeight(x, z);
      let y: number;
      if (Math.random() < HOSTILE_SPAWN.caveChance) {
        const lo = Math.max(2, Math.floor(playerPos.y) - HOSTILE_SPAWN.depthBelow);
        const hi = Math.min(surface - 1, Math.floor(playerPos.y) + HOSTILE_SPAWN.heightAbove);
        if (hi < lo) continue;
        y = lo + Math.floor(Math.random() * (hi - lo + 1));
      } else {
        y = surface + 1;
      }
      if (!this.hostileSpotOk(x, y, z, daylight)) continue;
      // 火焰蔓延（PR3）：落点附近 3 格内有火 / 营火则本次尝试失败，避免刷怪送死
      if (isFireNear(this.world, x, y, z, 3)) continue;
      this.spawn(this.pickHostileType(), x + 0.5, y + 0.02, z + 0.5);
      return true;
    }
    return false;
  }

  /** 维持种群：按光照在暗处补敌对生物，被动动物按昼夜配额补齐，白天清退 */
  maintainPopulation(
    dt: number,
    playerPos: THREE.Vector3,
    opts: {
      survival: boolean;
      daylight: number;
      flowerAt?: (x: number, y: number, z: number) => boolean;
      wet?: boolean;
      /** 热带风光：按列查群系（palm_beach / mangrove / volcano 的专属生物刷新用） */
      biomeAt?: (x: number, z: number) => string;
    },
  ) {
    this.daylight = opts.daylight;
    this.popTimer -= dt;
    if (this.popTimer > 0) return;
    this.popTimer = 2.5;

    const night = opts.daylight < 0.35;
    for (const e of [...this.entities]) {
      const d = Math.hypot(
        blockDelta(this.world, e.pos.x, playerPos.x),
        e.pos.y - playerPos.y,
        blockDelta(this.world, e.pos.z, playerPos.z),
      );
      if (d > HOSTILE_SPAWN.hardDespawnDist) this.despawn(e);
      else if (e.type.hostile && opts.daylight > 0.7 && d > HOSTILE_SPAWN.dayDespawnDist) this.despawn(e);
      // 日行性飞行生物：夜晚 / 雨天回巢（直接清退，下次白天再刷新）
      else if (e.type.dayOnly && (opts.daylight < 0.45 || opts.wet === true)) this.despawn(e);
      // 夜行性生物（星蛾）：白天 / 雨天消散（直接清退，下次夜晚再刷新）
      else if (e.type.nightOnly && (opts.daylight > 0.55 || opts.wet === true)) this.despawn(e);
    }

    // 白天在花朵附近补蜜蜂；蜜蜂不计入被动动物目标数，避免挤占猪羊配额
    if (opts.daylight > 0.6 && !opts.wet && opts.flowerAt) {
      this.trySpawnBee(playerPos, opts.flowerAt);
    }
    // 热带风光：白天在热带群系补蟹（地面）与鹦鹉（飞行），鹦鹉夜晚由 dayOnly 清退
    // 动态海洋与更真实的岛屿：白天在海岸 / 岛屿群系地面补海鸥，夜晚由 dayOnly 清退
    if (opts.daylight > 0.6 && !opts.wet && opts.biomeAt) {
      this.trySpawnCrab(playerPos, opts.biomeAt);
      this.trySpawnParrot(playerPos, opts.biomeAt);
      this.trySpawnPrairie(playerPos, opts.biomeAt);
      this.trySpawnSeagull(playerPos, opts.biomeAt);
    }
    // 荒芜的大陆：白天在荒芜群系上空补秃鹫；夜间在荒芜群系地表补蝎子（敌对）
    if (opts.biomeAt) {
      if (opts.daylight > 0.6 && !opts.wet) this.trySpawnVulture(playerPos, opts.biomeAt);
      else if (opts.daylight < 0.35 && opts.survival) this.trySpawnScorpion(playerPos, opts.biomeAt);
      // 行星式内容更新：夜里在星象群系补星蛾（被动飞行）与陨星浮灵（敌对，仅生存）
      if (opts.daylight < 0.45 && !opts.wet) {
        this.trySpawnStarMoth(playerPos, opts.biomeAt);
        if (opts.survival) this.trySpawnMeteorWisp(playerPos, opts.biomeAt);
      }
      // 溶洞更新：夜里在喀斯特群系补洞穴蝙蝠（被动飞行）与溶洞甲虫（敌对，仅生存）
      if (opts.daylight < 0.45 && !opts.wet) {
        this.trySpawnCaveBat(playerPos, opts.biomeAt);
        if (opts.survival) this.trySpawnKarstBeetle(playerPos, opts.biomeAt);
      }
      // 大陆生物与昼夜无关的地面种群；金雕只在晴日白天出现，夜晚由 dayOnly 清退。
      this.trySpawnContinentMobs(playerPos, opts.biomeAt, opts.daylight, opts.wet === true);
    }

    // 村民绑村补员（与玩家附近随机刷无关，不占上方配额）
    this.maintainVillagers(playerPos);
    // 流浪商人限时到访：按游戏内时钟开关窗口，不占普通种群配额
    this.maintainTraders(playerPos);

    const ground = this.entities.filter((e) => !e.type.flying && !e.type.village).length;
    const target = opts.survival && night ? POPULATION.targetNight : POPULATION.targetDay;
    if (ground < target) {
      this.trySpawnNear(playerPos);
      if (Math.random() < 0.3) this.trySpawnSquid(playerPos);

      // 深邃之海：水域鱼群，独立于地面被动动物配额（鱼类共享 FISH.cap）
      if (Math.random() < 0.45) this.trySpawnFish(playerPos);
    }
    // 敌对刷新与被动配额解耦：只看敌对上限与光照（洞穴全天可刷，露天只在夜里刷）
    if (opts.survival) this.trySpawnHostile(playerPos, opts.daylight);
  }

  /** 视线内最近的生物（玩家攻击判定）；ignoreId 用于跳过射手自身（怪物箭矢） */
  raycast(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
    ignoreId?: number,
  ): { entity: Entity; dist: number } | null {
    let best: { entity: Entity; dist: number } | null = null;
    for (const e of this.entities) {
      if (e.id === ignoreId) continue;
      const t = rayBox(origin, dir, e.pos, e.width / 2, e.height, maxDist);
      if (t !== null && (!best || t < best.dist)) best = { entity: e, dist: t };
    }
    return best;
  }
}

/** 射线与竖直 AABB 求交（脚底为原点），返回进入距离 */
function rayBox(
  origin: THREE.Vector3,
  dir: THREE.Vector3,
  feet: THREE.Vector3,
  half: number,
  height: number,
  maxDist: number,
): number | null {
  const minX = feet.x - half,
    maxX = feet.x + half;
  const minY = feet.y,
    maxY = feet.y + height;
  const minZ = feet.z - half,
    maxZ = feet.z + half;
  let tmin = 0;
  let tmax = maxDist;
  const axes: [number, number, number, number][] = [
    [origin.x, dir.x, minX, maxX],
    [origin.y, dir.y, minY, maxY],
    [origin.z, dir.z, minZ, maxZ],
  ];
  for (const [o, d, lo, hi] of axes) {
    if (Math.abs(d) < 1e-8) {
      if (o < lo || o > hi) return null;
      continue;
    }
    let t1 = (lo - o) / d;
    let t2 = (hi - o) / d;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  return tmin;
}

/**
 * 释放一个实体模型的 GPU 资源。
 *
 * E1：实体模型资源（geometry / material / texture）由 modelResources 进程级共享，
 * 单个实例离场不得 dispose，否则会破坏同类型的其他实例。Group / Mesh 本身由
 * EntityManager 从场景移除，共享资源在页面卸载时由 clearModelResourceCache()
 * 统一释放。
 *
 * 此函数保留仅为了调用站点兼容（含联机远端镜像离场），实现为空。
 */
export function disposeModel(_root: THREE.Object3D): void {
  // intentionally empty: shared resources are not per-instance disposed
}
