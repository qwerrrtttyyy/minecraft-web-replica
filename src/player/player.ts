import * as THREE from 'three';
import { COMBAT, FEEL, RANGED, SNOW_LAYER } from '../core/tuning';
import { type BlockId, clamp, lerp, mulberry32, SEA_LEVEL, type System, WORLD_HEIGHT } from '../core/types';
import { hashText } from '../core/village';
import { BALL } from '../entity/basketball';
import { isBreedFood } from '../entity/breeding';
import type { DropManager } from '../entity/droppedItem';
import type { Entity, EntityManager } from '../entity/entity';
import { PlayerModel } from '../entity/models';
import type { SnowTracks } from '../gfx/snowTracks';
// 平台件统一走结构端口（headless 注入占位实现）；SnowTracks 为浏览器侧表现件
import type { InputLike } from '../input/input';
import type { AtlasLike } from '../server/view/atlas';
import type { ParticlesLike } from '../server/view/particles';
import type { SoundLike } from '../server/view/sound';
import type { EventService } from '../services/events';
import type { ExtensionRegistry } from '../services/plugins/extensions';
import { altitudeSprintAllowed, clampPlayerY } from '../world/altitude';
import { type ArmorStandStore, parseArmorStandItem, raycastArmorStands } from '../world/armorStands';
import { BEACON_MAX_LEVEL, type BeaconStore } from '../world/beacon';
import { AIR, type BlockDefinition, type BlockRegistry, needsSupport } from '../world/blocks';
import type { Botany } from '../world/botany';
import type { BuffId, Buffs } from '../world/buffs';
import { COMPOST_VALUES, COMPOSTER_ID, harvestOf as composterHarvest, nextId as composterNext } from '../world/compost';
import { CONDUIT_RANGE, canPlaceConduitAt } from '../world/conduit';
import { rollDrops } from '../world/drops';
import {
  canPourWaterAt,
  FLUID_CURRENT_MAX_DRIFT,
  type FluidAccess,
  resolveFluidIds,
  sampleWaterCurrent,
  scoopWaterBlock,
} from '../world/fluidFlow';
import { type FrameItem, type ItemFrameStore, parseFrameItem, raycastItemFrames } from '../world/itemFrames';
import {
  type PaintingFace,
  type PaintingStore,
  paintingIdOf,
  paintingItemName,
  raycastPaintings,
} from '../world/paintings';
import { isSnowLayerId, nextSnowLevelId, prevSnowLevelId, SNOW_LAYER_BASE_ID, snowLevelOf } from '../world/snowLayer';
import { trampleSnowAt } from '../world/snowTrample';
import type { RayHit, World } from '../world/world';
import { BED_BLOCK } from './bedRules';
import { BlockGuard } from './blockRules';
import {
  BUCKET_ITEMS,
  canMilkCow,
  convertHeldBucket,
  MILK_COOLDOWN_SECONDS,
  pourCellFromHit,
  raycastWaterSource,
} from './buckets';
import {
  attackTimeOf,
  isCritical,
  knockbackOf,
  resolveSweepLevel,
  sweepDamage,
  sweepProbesOf,
  sweepTargets,
} from './combatRules';
import { INTERACTIVE_BLOCK, PAINTING_TABLE_BLOCK } from './crafting';
import { type EnchantState, effectTierOf } from './enchanting';
import { equipmentDef } from './equipment';
import type { EquipmentState } from './equipmentState';
import { blockXp } from './experience';
import { FISHING_ROD, FISHING_XP, Fishing } from './fishing';
import { resolveJump, tickCoyote } from './jumpFeel';
import { boxIntersectsBlock, moveBody, type PhysicsBody } from './physics';
import { heldToolId, MIN_MINE_TIME, notifyUsedTool, resolveAttack, resolveMining, resolveUseItem } from './playerHooks';
import { arrowDamageAt, arrowSpeedAt, drawScale, settleBowShotDamage } from './rangedRules';
import { isAxeId, isShieldId, SHIELD_ID, settleShieldBlockDamage } from './shieldRules';
import { itemDef, MAX_HUNGER, type Stack, type SurvivalState, stackKey } from './survival';
import { isStuck, resolvePenetration, type SolidPredicate } from './unstuck';

/** 快捷栏一格：方块或物品（生存模式会带数量） */
export interface HotbarState {
  slots: (Stack | null)[];
  index: number;
}

export interface MiningState {
  progress: number;
  block: BlockDefinition;
  /** N3：由 progress 量化的 0~9 裂痕阶段，渲染层直接用它切换纹理 */
  stage: number;
  /** N3：目标方块键，换块即清旧裂纹 */
  targetKey: string;
}

const EYE = 1.62;
const SNEAK_EYE = 1.5;
const GRAVITY = 27;
const JUMP_VEL = 8.4;
const REACH = 6;
const ENTITY_REACH = 4.2;
/** 屏震：幅度上限 + 时长，连击不叠加（见 shake） */
const SHAKE_MAX = 0.24;
const SHAKE_TIME = 0.32;
/** 起跳反馈尘土 / 落地尘土的基色（纯表现，随粒子池确定性散布） */
const DUST_COLOR: [number, number, number] = [0.66, 0.58, 0.45];
/** 落地相机下沉（格）：按落地冲击缩放、上限克制；仅 viewBob 开启时生效 */
const LAND_DIP_MAX = 0.05;
const LAND_DIP_SCALE = 0.004;

/**
 * 玩家模型的结构端口：只暴露第三人称摆动真正读取的成员。
 * headless 侧注入占位实现（真实 PlayerModel 的贴图来自 canvas，Node 不可用）。
 */
export interface PlayerModelLike {
  readonly group: THREE.Group;
  update(pos: THREE.Vector3, yaw: number, walkPhase: number, moving: boolean, swing: number, pitch: number): void;
}

/**
 * 玩家控制器：物理、第一/第三人称相机、挖掘/放置/进食/攻击、手持物品动画。
 * 创造模式与生存模式的差异集中在挖掘计时、掉落入包与飞行限制。
 */
export class Player implements System, PhysicsBody {
  readonly name = 'player';
  pos = new THREE.Vector3(0, 40, 0);
  vel = new THREE.Vector3();
  width = 0.6;
  height = 1.8;
  onGround = false;
  yaw = 0;
  pitch = 0;
  fly = false;
  cameraMode = 0; // 0 第一人称 1 第三人称背面 2 第三人称正面
  sneaking = false;
  sprinting = false;
  inWater = false;
  eyeInWater = false;
  /** 深邃之海：玩家处于气泡柱内（供氧 + 上浮气流） */
  inBubbleColumn = false;
  autoJump: boolean;
  /** 设置页「视角摇晃」：走路摆动与受击 / 爆炸抖动 */
  viewBob = true;
  target: RayHit | null = null;
  entityTarget: { entity: Entity; dist: number } | null = null;
  /** 准星下的画 id（比它身后的方块更近时才有值）；画仓库由组装根注入 */
  paintingTarget: number | null = null;
  /** 上一帧准星到画的距离（与实体目标比较先后） */
  private paintingDist = 0;
  /** 准星下的展示框键（比它身后的方块更近时才有值）；展示框仓库由组装根注入 */
  itemFrameTarget: string | null = null;
  /** 上一帧准星到展示框的距离（与实体目标比较先后） */
  private itemFrameDist = 0;
  /** 画仓库（挂墙 / 取下 / 射线拾取）；未注入时与无画的世界完全一致 */
  paintings: PaintingStore | null = null;
  /** P6 展示框仓库（挂墙 / 换物 / 旋转 / 射线拾取）；未注入时行为不变 */
  itemFrames: ItemFrameStore | null = null;
  /** 准星下的盔甲架键（比它身后的方块更近时才有值）；盔甲架仓库由组装根注入 */
  armorStandTarget: string | null = null;
  /** 上一帧准星到盔甲架的距离（与实体目标比较先后） */
  private armorStandDist = 0;
  /** P6 盔甲架仓库（放置 / 换物 / 转向 / 射线拾取）；未注入时行为不变 */
  armorStands: ArmorStandStore | null = null;
  /**
   * P7-2 状态效果容器（潮涌核心等来源授予）；瞬态不入存档。
   * 时钟用 world.time（逻辑秒），暂停 / 掉帧不影响时长。
   */
  buffs: Buffs | null = null;
  /** P8-A 信标仓库（区块轮询发现 + 激活状态查询）；未注入时行为不变 */
  beacons: BeaconStore | null = null;
  /** 距上次扫描附近潮涌核心的剩余冷却（秒） */
  private conduitScanCooldown = 0;
  /** 潮涌核心冒泡粒子的累加器（秒，按帧累计真实经过时间） */
  private conduitBubbleAcc = 0;
  /** 最近一次扫描找到的潮涌核心（供扫描间隔之间持续冒气泡）；null = 附近无核心 */
  private conduitNear: { x: number; y: number; z: number } | null = null;
  /**
   * P5-13 踩踏留痕渲染层（短时贴花环形池）；未注入时跳过视觉痕迹，
   * 雪声与雪雾粒子仍照常触发。
   */
  snowTracks: SnowTracks | null = null;
  /**
   * 联机访客注入（v6）：返回准星下的**远端**目标（生物 netId + 位置）。
   * 命中时本地不做伤害结算，改为经 `onRemoteAttack` 上报宿主仲裁。
   * 未注入时行为与单机完全一致。
   */
  remoteAttackTarget?: () => { kind: 'mob' | 'player'; id: string; x: number; z: number } | null;
  /** 与 `remoteAttackTarget` 配对：把一次远端挥击交给宿主（访客侧） */
  onRemoteAttack?: (target: { kind: 'mob' | 'player'; id: string; x: number; z: number }) => void;
  readonly model: PlayerModelLike;
  readonly heldMaterial: THREE.MeshBasicMaterial;

  /** 当前挖掘进度（0~1），null 表示未在挖掘 */
  miningProgress: number | null = null;
  miningBlock: BlockDefinition | null = null;

  /** 攻击蓄力完成度（0~1），由 HUD 每帧读取画蓄力条；满值才能打出全额伤害 */
  get attackCharge(): number {
    if (this.attackCooldown <= 0) return 1;
    return Math.max(0, Math.min(1, this.attackTimer / this.attackCooldown));
  }

  /** 是否正在拉弓：HUD 据此把蓄力条切成弓进度 */
  get isDrawingBow(): boolean {
    return this.drawing;
  }

  /** 拉弦进度（0~1）；未拉弦时返回 0 */
  get bowCharge(): number {
    return this.drawing ? drawScale(this.drawTimer) : 0;
  }

  private heldGroup = new THREE.Group();
  private heldMesh: THREE.Mesh | null = null;
  private heldStackKey = '';
  private bobPhase = 0;
  private stepAcc = 0;
  private swingT = 1;
  private breakTimer = 0;
  private placeTimer = 0;
  /** 距上次攻击经过的秒数（蓄力充能）；攻击后清零并重新开始 */
  private attackTimer = 0;
  /** 当前武器的完整攻击冷却（秒）：蓄满才造成全额伤害 */
  private attackCooldown: number = COMBAT.baseAttackTime;
  /** 弓射击冷却：松开发射后的硬直，防止立刻再拉弦 */
  private bowTimer = 0;
  /** 正在拉弦（按住右键）；drawTimer 记录已拉秒数 */
  private drawing = false;
  private drawTimer = 0;
  /** 上一帧的 placing 状态，用于识别按下 / 松开边沿 */
  private prevPlacing = false;
  /** 篮球拍打节流，避免按住左键连拍到失控 */
  private patTimer = 0;
  private mineKey = '';
  private mineTime = 0.2;
  /** 本次挖掘是否掉落（player:mining 可改写，如镐等级不足） */
  private mineHarvest = true;
  private mineToolId: string | null = null;
  /** 玩家行为扩展点（player:use-item / mining / attack / used-tool）；组装根注入 */
  extensions: ExtensionRegistry | null = null;
  private lastTapBreakAt = 0;
  private mineSoundAcc = 0;
  private mineIdle = 0;
  private fallVy = 0;
  private wasGround = false;
  private shakeAmp = 0;
  private shakeT = 0;
  /** 土狼时间剩余（秒）：着地回满、离地衰减，起跳成功清零 */
  private coyote = 0;
  /** 落地相机下沉（格），viewBob 关闭时不生效 */
  private landDip = 0;
  /** 纯表现随机源（气泡柱 / 屏震）：mulberry32 固定流，不用 Math.random */
  private fxRng = mulberry32(0x5eed00d1);
  private fxRand(): number {
    return this.fxRng();
  }
  private moveEmitAcc = 0;
  private lastEmitX = 0;
  private lastEmitY = 0;
  private lastEmitZ = 0;
  private eatTimer = 0;
  /** 牛 id → 可再次挤奶的 world.time 截止值（生存模式更新：奶桶 30 秒冷却） */
  private readonly milkCooldownUntil = new Map<string, number>();
  private botany: Botany | null = null;
  /** 农夫乐事：厨房宿主（砧板 / 汤锅交互）由组装根注入；未注入时右键厨房方块走原流程 */
  kitchen: import('./cooking').KitchenHost | null = null;
  /** 当前日照强度（组装根每帧回填），供 nightOnly 掉落判定使用 */
  daylight = 1;
  /** 基础体验还原工程 第二轮：钓鱼状态机（纯逻辑见 fishing.ts） */
  readonly fishing = new Fishing();
  /** 盾牌格挡状态机（纯逻辑见 blockRules.ts）：持盾才能按住抬起，正面来袭按系数削减 */
  readonly guard = new BlockGuard();
  /** P5-5：手持耐久状态（与 core:tools / 铁砧共用同一实例），格挡消耗用；未注入时跳过扣耐久 */
  equipment: EquipmentState | null = null;
  /** 附魔状态（与附魔台 / 铁砧共用）：读「横扫之刃」/「力量」等级 */
  enchanting: EnchantState | null = null;
  private fishingSeq = 0;
  private fishingPoint: { x: number; y: number; z: number } | null = null;
  /** 掉落管理器由组装根注入；未注入时 collectDrops 不生成可见掉落物 */
  dropManager: DropManager | null = null;
  /**
   * 箭矢 / 投射物管理器由组装根注入。opts 供弓蓄力（初速）与投掷物（重力 / 击退 / 贴图）使用；
   * 未传时保持原有满蓄弓箭口径。
   */
  arrowManager: {
    shoot(
      origin: THREE.Vector3,
      dir: THREE.Vector3,
      damage?: number,
      opts?: {
        speed?: number;
        gravity?: number;
        knockback?: number;
        tile?: string;
        color?: [number, number, number];
      },
    ): void;
  } | null = null;
  /** 沙类重力系统在组装根创建后注入（失支撑沙块下落 + 上方植物连带） */
  private falling: { triggerColumn(x: number, y: number, z: number): void } | null = null;
  private tmpDir = new THREE.Vector3();
  private tmpEye = new THREE.Vector3();
  private tmpV = new THREE.Vector3();

  // ---- AABB 脱困（被方块挤住时平滑推出） ----
  unstuckCount = 0;
  private stuckTarget: {
    fx: number;
    fy: number;
    fz: number;
    tx: number;
    ty: number;
    tz: number;
    t: number;
    dur: number;
    dist: number;
  } | null = null;
  private readonly solidPredicate: SolidPredicate = (x, y, z) => this.registry.isSolid(this.world.getBlock(x, y, z));

  constructor(
    private world: World,
    private camera: THREE.PerspectiveCamera,
    private input: InputLike,
    private registry: BlockRegistry,
    private atlas: AtlasLike,
    private events: EventService,
    private sound: SoundLike,
    private particles: ParticlesLike,
    private survival: SurvivalState,
    readonly hotbar: HotbarState,
    private entities: EntityManager,
    scene: THREE.Scene,
    isMobile: boolean,
    /** 玩家模型工厂：headless 注入占位模型（真实 PlayerModel 要画布纹理，Node 不可用） */
    modelFactory?: () => PlayerModelLike,
  ) {
    this.autoJump = isMobile;
    this.model = modelFactory ? modelFactory() : new PlayerModel();
    this.model.group.visible = false;
    scene.add(this.model.group);

    this.heldMaterial = new THREE.MeshBasicMaterial({ map: atlas.texture, vertexColors: true, alphaTest: 0.5 });
    camera.add(this.heldGroup);
    this.heldGroup.visible = false;
    this.heldGroup.position.set(0.44, -0.42, -0.66);
    this.heldGroup.rotation.set(0.12, -0.4, 0.06);
    this.setHeldStack(this.hotbar.slots[this.hotbar.index]);
  }

  // ---------- 快捷栏 ----------

  selectedStack(): Stack | null {
    return this.hotbar.slots[this.hotbar.index] ?? null;
  }

  selectedBlock(): BlockDefinition {
    const s = this.selectedStack();
    return s && s.kind === 'block' ? this.registry.get(s.id as BlockId) : this.registry.air;
  }

  selectedItem() {
    const s = this.selectedStack();
    return s && s.kind === 'item' ? (itemDef(s.id as string) ?? null) : null;
  }

  /** 当前手持是否为盾牌（P5-5：只有持盾才允许格挡） */
  hasHeldShield(): boolean {
    const s = this.selectedStack();
    return !!s && s.kind === 'item' && isShieldId(String(s.id));
  }

  setHeldStack(stack: Stack | null) {
    const key = stack ? `${stack.kind}:${stack.id}` : '';
    if (key === this.heldStackKey) return;
    this.heldStackKey = key;
    if (this.heldMesh) {
      this.heldGroup.remove(this.heldMesh);
      this.heldMesh.geometry.dispose();
      this.heldMesh = null;
    }
    if (!stack) return;
    if (stack.kind === 'block') {
      const def = this.registry.get(stack.id as BlockId);
      this.heldMesh = new THREE.Mesh(this.atlas.makeBlockGeometry(def), this.heldMaterial);
      // 十字面植物用 0.34；蜡烛几何本身是窄柱，0.30 偏小，用 0.42 保住手持存在感
      const heldScale = def.shape === 'cross' ? 0.34 : def.shape === 'candle' ? 0.42 : 0.3;
      this.heldMesh.scale.setScalar(heldScale);
    } else {
      const item = itemDef(stack.id as string);
      if (!item) return;
      this.heldMesh = new THREE.Mesh(this.atlas.makeItemGeometry(item.tile), this.heldMaterial);
      this.heldMesh.scale.setScalar(0.34);
      this.heldMesh.position.set(0.02, 0.06, 0);
      this.heldMesh.rotation.set(0, 0, -0.18);
    }
    this.heldGroup.add(this.heldMesh);
  }

  // ---------- 出生 / 基础 ----------

  /** 寻找一块陆地出生：优先露天，避免一睁眼就被树冠糊脸 */
  spawn() {
    const place = (x: number, h: number, z: number) => {
      this.pos.set(x + 0.5, h + 1.02, z + 0.5);
      this.vel.set(0, 0, 0);
      this.resetFallDistance();
      this.survival.spawn = { x: x + 0.5, y: h + 1.02, z: z + 0.5 };
      this.events.emit('player:spawn', { position: { x: this.pos.x, y: this.pos.y, z: this.pos.z } });
    };
    for (const preferOpenSky of [true, false]) {
      for (let r = 0; r < 40; r += 4) {
        for (let a = 0; a < 8; a++) {
          const x = Math.round(Math.cos((a * Math.PI) / 4) * r);
          const z = Math.round(Math.sin((a * Math.PI) / 4) * r);
          // 用生成器地形高度，避免把树冠/草丛误判为地面；花草非实心，可以站进去
          const h = this.world.generator.surfaceHeight(x, z);
          const top = this.world.getBlock(x, h, z);
          const above = this.world.getBlock(x, h + 1, z);
          const above2 = this.world.getBlock(x, h + 2, z);
          const clear = (id: number) => !this.registry.isSolid(id);
          // 超平坦世界的地表固定在海平面以下，不能套用“必须高于海平面”的陆地筛选
          if (this.world.generator.worldType !== 'flat' && h <= SEA_LEVEL) continue;
          if (!this.registry.isSolid(top) || !clear(above) || !clear(above2)) continue;
          // 第一轮只接受正上方能看到天空、且不是沙滩/沙漠/海洋的位置
          if (preferOpenSky) {
            if (this.world.getSkyLight(x, h + 1, z) < 15) continue;
            const biome = this.world.generator.biomeAt?.(x, z);
            if (biome === 'beach' || biome === 'desert' || biome === 'ocean') continue;
          }
          place(x, h, z);
          return;
        }
      }
    }
    place(0, this.world.generator.surfaceHeight(0, 0), 0);
  }

  eyePosition(out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.pos.x, this.pos.y + (this.sneaking ? SNEAK_EYE : EYE), this.pos.z);
  }

  viewDirection(out: THREE.Vector3): THREE.Vector3 {
    const cp = Math.cos(this.pitch);
    return out.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
  }

  swing() {
    this.swingT = 0;
  }

  shake(amp: number) {
    if (!this.viewBob) return;
    // 幅度封顶；连击只在强于当前剩余强度时才覆盖，避免叠加到眩晕 / 粘滞
    const a = Math.min(SHAKE_MAX, amp);
    const remaining = this.shakeAmp * (this.shakeT / SHAKE_TIME);
    if (a > remaining) {
      this.shakeAmp = a;
      this.shakeT = SHAKE_TIME;
    }
  }

  toggleFly(): boolean {
    if (this.survival.isSurvival) return false;
    this.fly = !this.fly;
    if (this.fly) this.vel.y = 0;
    // 飞行状态下落的竖直速度不计入摔落伤害
    this.fallVy = 0;
    this.sound.click(this.fly ? 880 : 520);
    return true;
  }

  cycleCamera() {
    this.cameraMode = (this.cameraMode + 1) % 3;
    this.events.emit('player:camera', { mode: this.cameraMode });
  }

  teleport(x: number, y: number, z: number) {
    this.pos.set(x, y, z);
    this.vel.set(0, 0, 0);
    this.resetFallDistance();
    this.stuckTarget = null;
  }

  /** 当前 AABB 是否与真实实心方块相交（未生成区块视为空气） */
  get isStuck(): boolean {
    return isStuck(this.pos, this.width, this.height, this.solidPredicate);
  }
  /** 是否正在执行脱困缓动 */
  get isUnstucking(): boolean {
    return this.stuckTarget !== null;
  }

  /** 传送 / 入水 / 切模式后必须清零，否则旧下落速度会在下一次落地时结算伤害 */
  resetFallDistance() {
    this.fallVy = 0;
  }

  get fallDistance(): number {
    return this.fallVy;
  }

  // ---------- 主循环 ----------

  /**
   * AABB 脱困：被实体方块包围时平滑推出。moveBody 只能阻止穿入、无法把已嵌入的身体推出，
   * 这里检测到相交后用最小贯穿量搜索出最近脱离点，并以 ≤0.4s 缓动把玩家推过去，
   * 完成后清速度、置空中、计数并派发 player:unstuck。
   */
  private stepUnstuck(dt: number): boolean {
    if (this.stuckTarget) {
      const s = this.stuckTarget;
      s.t += dt;
      const k = Math.min(1, s.t / s.dur);
      const ease = k * k * (3 - 2 * k);
      this.pos.set(lerp(s.fx, s.tx, ease), lerp(s.fy, s.ty, ease), lerp(s.fz, s.tz, ease));
      if (k >= 1) {
        this.stuckTarget = null;
        this.vel.set(0, 0, 0);
        this.onGround = false;
        this.unstuckCount++;
        this.events.emit('player:unstuck', {
          position: { x: this.pos.x, y: this.pos.y, z: this.pos.z },
          distance: s.dist,
        });
      }
      return true;
    }
    if (!this.isStuck) return false;
    const r = resolvePenetration(this.pos, this.width, this.height, this.solidPredicate);
    if (!r.moved || !r.resolved) return false;
    const dist = Math.hypot(r.dx, r.dy, r.dz);
    this.stuckTarget = {
      fx: this.pos.x,
      fy: this.pos.y,
      fz: this.pos.z,
      tx: r.x,
      ty: r.y,
      tz: r.z,
      t: 0,
      dur: Math.min(0.4, 0.12 + dist * 0.02),
      dist,
    };
    this.vel.set(0, 0, 0);
    return true;
  }

  update(dt: number) {
    if (this.survival.dead) {
      this.fishing.reset();
      this.fishingPoint = null;
      this.guard.setHeld(false);
      return;
    }
    // 格挡：先同步是否持盾（未持盾一律无法举起），再同步按住状态并推进抬起计时
    // （纯逻辑在 BlockGuard，dt 积分、无随机）
    this.guard.setShieldEquipped(this.hasHeldShield());
    this.guard.setHeld(this.input.block);
    this.guard.update(dt);
    // AABB 脱困优先于常规物理：被方块挤住时先平滑推出，避免 moveBody 反复钳制卡死
    if (this.stepUnstuck(dt)) {
      // 脱困缓动期间丢弃视角增量，否则 0.4s 内累积的鼠标 / 手柄位移会在结束帧一次性生效。
      this.input.consumeLook();
      this.updateCamera(dt, 0);
      return;
    }
    const input = this.input;
    const [dx, dy] = input.consumeLook();
    const jumpBuffered = input.sampleJump();
    this.yaw -= dx * 0.0022;
    this.pitch = clamp(this.pitch - dy * 0.0022, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);

    this.sneaking = input.sneak && !this.fly;
    this.sprinting =
      input.sprint &&
      input.moveZ > 0.1 &&
      !this.sneaking &&
      (!this.survival.isSurvival || altitudeSprintAllowed(this.pos.y, this.survival.hunger, this.survival.saturation));

    const feetDef = this.registry.get(
      this.world.getBlock(Math.floor(this.pos.x), Math.floor(this.pos.y + 0.3), Math.floor(this.pos.z)),
    );
    const eyeDef = this.registry.get(
      this.world.getBlock(Math.floor(this.pos.x), Math.floor(this.pos.y + EYE), Math.floor(this.pos.z)),
    );
    // 海草 / 海带占据水格，玩家穿过时仍要按入水处理（浮力、氧气、水下雾）
    this.inWater = feetDef.liquid || feetDef.waterPlant === true;
    this.eyeInWater = eyeDef.liquid || eyeDef.waterPlant === true;
    // 深邃之海：气泡柱——供氧点，玩家在柱内被向上推
    this.inBubbleColumn = feetDef.name === 'bubble_column' || eyeDef.name === 'bubble_column';
    // 入水即视为安全落地：否则高台跳水后游上岸，旧 fallVy 会在岸边结算伤害
    if (this.inWater) this.fallVy = 0;
    // 飞行 / 水（含气泡柱、水草格）不是可站立面：清空提前跳跃缓冲，
    // 避免跨状态把入水前的按键带进上岸后的第一次起跳
    if ((this.fly || this.inWater) && jumpBuffered) input.consumeJumpBuffer();

    // 期望方向
    const s = Math.sin(this.yaw);
    const c = Math.cos(this.yaw);
    let wx = -s * input.moveZ + c * input.moveX;
    let wz = -c * input.moveZ - s * input.moveX;
    const wl = Math.hypot(wx, wz);
    if (wl > 1) {
      wx /= wl;
      wz /= wl;
    }

    let speed = this.fly ? (this.sprinting ? 22 : 11) : this.sneaking ? 1.4 : this.sprinting ? 5.8 : 4.3;
    if (this.inWater && !this.fly) speed *= 0.55;
    // P8-B 信标「迅捷 I」：全模式移动速度 +30%（飞行同样受益，与状态效果口径一致）
    if (this.buffs?.has('speed')) speed *= 1.3;
    // 举盾移动减速（wiki 盾牌口径；由 COMBAT.blockMoveScale 控制）
    if (this.guard.isActive) speed *= COMBAT.blockMoveScale;

    const accel = this.fly ? 10 : this.onGround ? 14 : 3.2;
    const k = 1 - Math.exp(-accel * dt);
    // 顺流推力（生存模式更新）：水流有满度差时给水平目标速度叠加顺流漂移，静水源差值为 0；创造飞行不受推
    let currentDriftX = 0;
    let currentDriftZ = 0;
    if (this.inWater && !this.fly) {
      const cur = sampleWaterCurrent(
        this.registry,
        (x, y, z) => this.world.getBlock(x, y, z),
        Math.floor(this.pos.x),
        Math.floor(this.pos.y + 0.2),
        Math.floor(this.pos.z),
      );
      currentDriftX = cur.x * FLUID_CURRENT_MAX_DRIFT;
      currentDriftZ = cur.z * FLUID_CURRENT_MAX_DRIFT;
    }
    this.vel.x = lerp(this.vel.x, wx * speed + currentDriftX, k);
    this.vel.z = lerp(this.vel.z, wz * speed + currentDriftZ, k);

    if (this.fly) {
      const vy = ((input.jump ? 1 : 0) - (input.sneak ? 1 : 0)) * speed * 0.75;
      this.vel.y = lerp(this.vel.y, vy, k);
    } else if (this.inWater) {
      this.vel.y -= 6 * dt;
      this.vel.y *= Math.exp(-2.2 * dt);
      if (this.inBubbleColumn) {
        // 气泡柱上升流：抵消沉降并向上推，可把玩家一路送回海面
        this.vel.y += 16 * dt;
        this.vel.y = Math.min(this.vel.y, 4.2);
        // 气泡反馈：随上升流散出细小气泡
        if (this.fxRand() < dt * 14) {
          this.particles.burst(this.pos.x, this.pos.y + 0.6, this.pos.z, [0.72, 0.87, 1], 2, 0.22, 1.2, 0.7);
        }
      }
      if (input.jump) this.vel.y = Math.min(this.vel.y + 26 * dt, 3.4);
      this.vel.y = Math.max(this.vel.y, -4);
    } else {
      this.vel.y -= GRAVITY * dt;
      this.vel.y = Math.max(this.vel.y, -46);
      // 起跳许可（P5-11）：地面或土狼窗口内、输入有效才起跳；
      // 飞行 / 水（含气泡柱、水草格）由 suspended 排除。不改变 JUMP_VEL 数值。
      const resolved = resolveJump({
        onGround: this.onGround,
        coyote: this.coyote,
        jumpSampled: jumpBuffered,
        suspended: this.fly || this.inWater,
      });
      if (resolved.jump) {
        this.vel.y = this.jumpVelocity();
        this.onGround = false;
        this.coyote = resolved.coyote;
        input.consumeJumpBuffer();
        this.survival.exhaust(0.12);
        this.jumpFeedback();
      }
    }

    this.wasGround = this.onGround;
    const res = moveBody(this.world, this, dt);
    this.coyote = tickCoyote(this.onGround, this.coyote, dt, FEEL.coyoteSeconds);
    if (this.pos.y > WORLD_HEIGHT) {
      this.pos.y = clampPlayerY(this.pos.y);
      this.vel.y = Math.min(0, this.vel.y);
      this.fallVy = 0;
    }

    // 摔落伤害与落地反馈
    const impact = this.fallVy;
    if (this.onGround && !this.wasGround) {
      // 约 3 格起算：v = sqrt(2 * 27 * 3) ≈ 12.7，避免 2 格小跳也掉血
      if (!this.inWater && impact > 12.7) {
        this.survival.damage((impact - 12) * 0.75, '摔落', true, 'fall');
      }
      // 水 / 飞行中落地无尘土与镜头缓冲（游泳上岸由水声通道负责）
      if (!this.inWater && !this.fly) this.landFeedback(impact);
      this.fallVy = 0;
    } else if (!this.onGround && this.vel.y < 0) {
      this.fallVy = Math.max(this.fallVy, -this.vel.y);
    }

    // 移动端自动跳台阶（水下不触发：否则会绕过上面的上升限速把玩家弹出水面）
    if (this.autoJump && !this.inWater && this.onGround && (res.hitX || res.hitZ) && wl > 0.1) {
      const px = Math.floor(this.pos.x + wx * 0.7);
      const pz = Math.floor(this.pos.z + wz * 0.7);
      const py = Math.floor(this.pos.y);
      if (
        this.world.isSolidAt(px, py, pz) &&
        !this.world.isSolidAt(px, py + 1, pz) &&
        !this.world.isSolidAt(px, py + 2, pz)
      ) {
        this.vel.y = this.jumpVelocity();
      }
    }

    // 脚步声与视角摆动
    const hSpeed = Math.hypot(this.vel.x, this.vel.z);
    if (this.onGround && hSpeed > 0.6 && !this.fly) {
      this.bobPhase += hSpeed * dt * 1.55;
      this.stepAcc += hSpeed * dt;
      if (this.stepAcc > 2.3) {
        this.stepAcc = 0;
        const underId = this.world.getBlock(
          Math.floor(this.pos.x),
          Math.floor(this.pos.y - 0.05),
          Math.floor(this.pos.z),
        );
        const under = this.registry.get(underId);
        this.sound.step(under.sound);
        // P5-13：踩踏雪面 —— 雪声增益 + 确定性雪雾 + 短时脚印贴花
        if (isSnowLayerId(underId)) {
          this.snowStepFeedback(underId, Math.floor(this.pos.y - 0.05));
        }
      }
    }
    // 硬着陆（速度 < -8）保留既有通道，增益随冲击增强；轻着陆只出尘土
    if (res.landed) this.sound.step('dirt', clamp(0.35 + impact * 0.03, 0.35, 0.8));

    // 准星目标
    this.eyePosition(this.tmpEye);
    this.viewDirection(this.tmpDir);
    this.target = this.world.raycast(this.tmpEye, this.tmpDir, REACH);
    // 画挂在墙前面的空气格里：与方块射线比距离，谁近谁挡在前面
    const pHit = this.paintings
      ? raycastPaintings(
          this.paintings,
          this.tmpEye.x,
          this.tmpEye.y,
          this.tmpEye.z,
          this.tmpDir.x,
          this.tmpDir.y,
          this.tmpDir.z,
          REACH,
        )
      : null;
    this.paintingDist = pHit ? pHit.dist : 0;
    // P6 展示框与画共用「墙前空气格」射线口径，谁近谁优先
    const fHit = this.itemFrames
      ? raycastItemFrames(
          this.itemFrames,
          this.tmpEye.x,
          this.tmpEye.y,
          this.tmpEye.z,
          this.tmpDir.x,
          this.tmpDir.y,
          this.tmpDir.z,
          REACH,
        )
      : null;
    this.itemFrameDist = fHit ? fHit.dist : 0;
    // P6 盔甲架站在地面，与墙饰一起参与「谁近谁优先」的比较
    const sHit = this.armorStands
      ? raycastArmorStands(
          this.armorStands,
          this.tmpEye.x,
          this.tmpEye.y,
          this.tmpEye.z,
          this.tmpDir.x,
          this.tmpDir.y,
          this.tmpDir.z,
          REACH,
        )
      : null;
    this.armorStandDist = sHit ? sHit.dist : 0;
    this.paintingTarget =
      pHit &&
      (!this.target || pHit.dist <= this.target.dist) &&
      (!fHit || pHit.dist <= fHit.dist) &&
      (!sHit || pHit.dist <= sHit.dist)
        ? pHit.id
        : null;
    this.itemFrameTarget =
      fHit &&
      (!this.target || fHit.dist <= this.target.dist) &&
      (!pHit || fHit.dist <= pHit.dist) &&
      (!sHit || fHit.dist <= sHit.dist)
        ? fHit.key
        : null;
    this.armorStandTarget =
      sHit &&
      (!this.target || sHit.dist <= this.target.dist) &&
      (!pHit || sHit.dist <= pHit.dist) &&
      (!fHit || sHit.dist <= fHit.dist)
        ? sHit.key
        : null;
    const eHit = this.entities.raycast(this.tmpEye, this.tmpDir, ENTITY_REACH);
    const blockDist = this.target ? this.target.dist : 999;
    this.entityTarget = eHit && eHit.dist < Math.min(blockDist, ENTITY_REACH) ? eHit : null;

    // 交互
    this.breakTimer -= dt;
    this.placeTimer -= dt;
    this.attackTimer += dt;
    this.bowTimer -= dt;
    this.patTimer -= dt;
    this.eatTimer -= dt;
    if (this.drawing) this.drawTimer += dt;

    // 联机访客优先：准星落在远端目标上就上报意图（本地只挥手，不结算伤害）
    const remoteTarget =
      input.breaking && this.attackTimer >= COMBAT.minInterval ? (this.remoteAttackTarget?.() ?? null) : null;
    if (remoteTarget) {
      this.swing();
      this.attackTimer = 0;
      this.onRemoteAttack?.(remoteTarget);
    } else if (
      input.breaking &&
      this.itemFrameTarget !== null &&
      (!this.entityTarget || this.itemFrameDist < this.entityTarget.dist)
    ) {
      // P6 展示框挡在墙前面：左键先取框内物 / 取空框，不走挖掘计时
      this.resetMining();
      if (this.breakTimer <= 0) {
        this.breakTimer = 0.24;
        this.hitItemFrame();
      }
    } else if (
      input.breaking &&
      this.armorStandTarget !== null &&
      (!this.entityTarget || this.armorStandDist < this.entityTarget.dist)
    ) {
      // P6 盔甲架挡在前面：左键先取架上物 / 取空架，不走挖掘计时
      this.resetMining();
      if (this.breakTimer <= 0) {
        this.breakTimer = 0.24;
        this.hitArmorStand();
      }
    } else if (
      input.breaking &&
      this.paintingTarget !== null &&
      (!this.entityTarget || this.paintingDist < this.entityTarget.dist)
    ) {
      // 画挡在墙前面：左键直接取下，不走挖掘计时，也不会误伤身后的墙
      this.resetMining();
      if (this.breakTimer <= 0) {
        this.breakTimer = 0.24;
        this.hitPainting();
      }
    } else if (this.entityTarget && input.breaking) {
      // 命中篮球优先拍打（主理人拍板）：拍球覆盖攻击，且绝不破坏准星后的方块
      if (this.entityTarget.entity.type.id === 'basketball') this.patBasketball(this.entityTarget);
      else this.attack(this.entityTarget);
    } else if (input.breaking) {
      if (this.survival.isSurvival) this.mineTick(dt);
      else if (this.breakTimer <= 0) {
        this.breakTimer = 0.24;
        this.breakBlock();
      }
    } else if (this.survival.isSurvival) {
      // 松手后短暂保留进度（移动端轻点可累积），1 秒后归零
      this.mineIdle += dt;
      if (this.mineIdle > 1) this.resetMining();
      this.breakTimer = Math.min(this.breakTimer, 0);
    } else {
      this.resetMining();
      this.breakTimer = Math.min(this.breakTimer, 0);
    }

    // 钓鱼：状态机每帧推进（咬钩 / 逃脱）；按下边沿处理抛竿与收竿
    if (this.fishing.active) {
      const held = this.selectedStack();
      if (!held || held.kind !== 'item' || held.id !== FISHING_ROD) {
        this.fishing.reset();
        this.fishingPoint = null;
      } else {
        const res = this.fishing.tick(dt);
        if (res.kind === 'bite') {
          this.sound.click(1320);
          const p = this.fishingPoint ?? { x: this.pos.x, y: this.pos.y, z: this.pos.z };
          this.events.emit('fishing:bite', { x: p.x, y: p.y, z: p.z });
        } else if (res.kind === 'escape') {
          this.finishFishing(res);
        }
      }
    }

    // 弓是「按住拉弦、松开发射」：用 placing 边沿驱动，不参与下方每 0.24s 的放置 / 使用节流
    if (input.placing && !this.prevPlacing) {
      this.beginDraw();
      this.fishingPress();
    }
    if (!input.placing && this.prevPlacing) this.releaseBow();
    this.prevPlacing = input.placing;

    if (input.placing && this.placeTimer <= 0 && !this.drawing) {
      this.placeTimer = 0.24;
      this.useSelected();
    }
    if (!input.placing) this.placeTimer = Math.min(this.placeTimer, 0);

    // 生存状态（饥饿/氧气/回血）
    this.survival.tick(dt, {
      moving: hSpeed > 0.6 || this.fly,
      sprinting: this.sprinting,
      mining: this.miningProgress !== null,
      underwater: this.eyeInWater,
      inBubbleColumn: this.inBubbleColumn,
      altitude: this.pos.y,
      hasBuff: (id: BuffId) => this.buffs?.has(id) ?? false,
    });

    // P7-2 潮涌核心：水下扫描附近核心，续期 haste / waterBreathing
    this.updateConduitBuffs(dt);
    // P8-A 信标：周期扫描区块发现信标，续期范围内增益
    this.updateBeaconBuffs(dt);

    this.updateCamera(dt, hSpeed);

    this.moveEmitAcc += dt;
    if (this.moveEmitAcc > 0.25) {
      this.moveEmitAcc = 0;
      // 只有真的移动过才通知存档，站着不动不应反复触发自动保存
      const moved =
        Math.abs(this.pos.x - this.lastEmitX) +
        Math.abs(this.pos.y - this.lastEmitY) +
        Math.abs(this.pos.z - this.lastEmitZ);
      if (moved > 0.02) {
        this.lastEmitX = this.pos.x;
        this.lastEmitY = this.pos.y;
        this.lastEmitZ = this.pos.z;
        this.events.emit('player:move', { position: { x: this.pos.x, y: this.pos.y, z: this.pos.z } });
      }
    }
    // P5-13：贴花老化（纯表现，不进存档）
    this.snowTracks?.update(dt);
  }

  // ---------- 挖掘 ----------

  private resetMining() {
    this.mineIdle = 0;
    this.mineKey = '';
    this.mineTime = 0.2;
    this.mineHarvest = true;
    this.mineToolId = null;
    this.miningProgress = null;
    this.miningBlock = null;
  }

  /** 生存模式：按住左键按硬度计时挖掘 */
  private mineTick(dt: number) {
    const hit = this.target;
    if (!hit) {
      this.resetMining();
      return;
    }
    const def = this.registry.get(hit.block);
    if (!Number.isFinite(def.hardness)) {
      this.resetMining();
      return;
    }
    const key = `${hit.x},${hit.y},${hit.z}`;
    this.mineIdle = 0;
    if (key !== this.mineKey) {
      this.mineKey = key;
      this.beginMining(def);
      this.miningProgress = 0;
      this.miningBlock = def;
      this.mineSoundAcc = 0;
      if (def.name === 'tnt') {
        this.igniteTnt(hit.x, hit.y, hit.z);
        this.resetMining();
        return;
      }
    } else if (heldToolId(this.selectedStack()) !== this.mineToolId) {
      // 挖到一半切换手持：按新工具重算耗时，已挖进度保留
      this.beginMining(def);
    }
    this.miningProgress = Math.min(1, (this.miningProgress ?? 0) + dt / this.mineTime);
    this.mineSoundAcc += dt;
    if (this.mineSoundAcc > 0.26) {
      this.mineSoundAcc = 0;
      this.sound.dig(def.sound, def.hardness);
      const color = this.atlas.avgColor(def.tiles.side);
      this.particles.burst(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5, color, 2, 0.35, 1.4);
      this.swing();
    }
    if (this.miningProgress >= 1) {
      this.breakBlock();
      notifyUsedTool(this.extensions, this.mineToolId, 'mine');
      this.resetMining();
    }
  }

  /** 开始挖一个方块：经 player:mining 结算耗时与是否掉落（无处理器时为徒手值） */
  private beginMining(def: BlockDefinition) {
    this.mineToolId = heldToolId(this.selectedStack());
    const r = resolveMining(this.extensions, def, this.mineToolId);
    // P7-2 急迫（潮涌核心）：挖掘耗时减半；下限仍由 MIN_MINE_TIME 守住
    this.mineTime = this.buffs?.has('haste') ? Math.max(MIN_MINE_TIME, r.time * 0.5) : r.time;
    this.mineHarvest = r.harvest;
  }

  /** 轻点破坏（移动端）：生存模式给一小段挖掘进度 */
  tapBreak() {
    // H12：每次轻点 ≥0.25s 冷却——连点不应比长按快约 3 倍
    const now = performance.now();
    if (now - this.lastTapBreakAt < 250) return;
    this.lastTapBreakAt = now;

    // 触屏轻点是独立边沿路径，不经过 update 的 entityTarget：这里重算准星命中，
    // 命中篮球则拍球而非破坏方块（主理人拍板：触屏拍打纳入本期）
    this.eyePosition(this.tmpEye);
    this.viewDirection(this.tmpDir);
    const eHit = this.entities.raycast(this.tmpEye, this.tmpDir, ENTITY_REACH);
    const blockHit = this.world.raycast(this.tmpEye, this.tmpDir, REACH);
    if (
      eHit &&
      eHit.entity.type.id === 'basketball' &&
      eHit.dist < Math.min(blockHit ? blockHit.dist : 999, ENTITY_REACH)
    ) {
      this.patBasketball(eHit);
      return;
    }

    // 触屏轻点：准星下的画直接取下（与左键同口径）
    if (this.paintings) {
      const pHit = raycastPaintings(
        this.paintings,
        this.tmpEye.x,
        this.tmpEye.y,
        this.tmpEye.z,
        this.tmpDir.x,
        this.tmpDir.y,
        this.tmpDir.z,
        REACH,
      );
      if (pHit && (!blockHit || pHit.dist <= blockHit.dist)) {
        this.paintingTarget = pHit.id;
        this.hitPainting();
        return;
      }
    }

    // P6 触屏轻点：准星下的展示框先取物 / 取空框（与左键同口径）
    if (this.itemFrames) {
      const fHit = raycastItemFrames(
        this.itemFrames,
        this.tmpEye.x,
        this.tmpEye.y,
        this.tmpEye.z,
        this.tmpDir.x,
        this.tmpDir.y,
        this.tmpDir.z,
        REACH,
      );
      if (fHit && (!blockHit || fHit.dist <= blockHit.dist)) {
        this.itemFrameTarget = fHit.key;
        this.hitItemFrame();
        return;
      }
    }

    // P6 触屏轻点：准星下的盔甲架先取物 / 取空架（与左键同口径）
    if (this.armorStands) {
      const sHit = raycastArmorStands(
        this.armorStands,
        this.tmpEye.x,
        this.tmpEye.y,
        this.tmpEye.z,
        this.tmpDir.x,
        this.tmpDir.y,
        this.tmpDir.z,
        REACH,
      );
      if (sHit && (!blockHit || sHit.dist <= blockHit.dist)) {
        this.armorStandTarget = sHit.key;
        this.hitArmorStand();
        return;
      }
    }

    if (!this.survival.isSurvival) {
      this.breakBlock();
      return;
    }
    const hit = this.target;
    if (!hit || !Number.isFinite(this.registry.get(hit.block).hardness)) return;
    const def = this.registry.get(hit.block);
    const key = `${hit.x},${hit.y},${hit.z}`;
    if (key !== this.mineKey) {
      this.mineKey = key;
      this.beginMining(def);
      this.miningProgress = 0;
    } else if (heldToolId(this.selectedStack()) !== this.mineToolId) {
      this.beginMining(def);
    }
    this.mineIdle = 0;
    this.miningProgress = Math.min(1, (this.miningProgress ?? 0) + 0.3 / this.mineTime);
    this.miningBlock = def;
    this.sound.dig(this.miningBlock.sound, this.miningBlock.hardness);
    this.swing();
    if (this.miningProgress >= 1) {
      this.breakBlock();
      notifyUsedTool(this.extensions, this.mineToolId, 'mine');
      this.resetMining();
    }
  }

  private igniteTnt(x: number, y: number, z: number) {
    this.world.setBlock(x, y, z, AIR);
    this.events.emit('block:ignite', { x, y, z });
    this.sound.fuse();
  }

  /** 生态能量系统在组装根创建后注入（避免 Player 反向依赖 Botany 的构造顺序） */
  setBotany(botany: Botany) {
    this.botany = botany;
  }

  /** 沙类重力系统注入（FallingSystem），替代 breakBlock 的内联植物连带检查 */
  setFalling(falling: { triggerColumn(x: number, y: number, z: number): void } | null) {
    this.falling = falling;
  }

  /** 破坏准星方块（含掉落、上方植物连带与蓄能采集结算） */
  breakBlock() {
    const hit = this.target;
    if (!hit) return;
    const def = this.registry.get(hit.block);
    if (!Number.isFinite(def.hardness)) {
      this.sound.click(180);
      return;
    }
    this.swing();
    if (def.name === 'tnt') {
      this.igniteTnt(hit.x, hit.y, hit.z);
      return;
    }
    // P5-13：雪层层级 >1 时破坏只削掉最上层，并掉 1 个基础薄雪（按层回收雪量）。
    // 1 层走下方通用破坏路径（直接清空 + 原掉落表）。
    if (isSnowLayerId(def.id) && snowLevelOf(def.id) > 1) {
      const level = snowLevelOf(def.id);
      this.swing();
      this.world.setBlock(hit.x, hit.y, hit.z, prevSnowLevelId(def.id));
      this.events.emit('block:break', { x: hit.x, y: hit.y, z: hit.z, block: def.id });
      const color = this.atlas.avgColor(def.tiles.side);
      this.particles.burst(hit.x + 0.5, hit.y + level * SNOW_LAYER.heightStep * 0.5, hit.z + 0.5, color, 12, 0.35, 2.4);
      this.sound.dig(def.sound, def.hardness);
      if (this.mineHarvest) {
        this.collectDrops({ ...def, drops: [{ name: 'snow_layer', count: 1 }] }, hit.x, hit.y, hit.z);
      }
      return;
    }
    // 破坏前结算蓄能产物（花蜜 / 额外种子 / 浆果）
    const bonus = this.botany?.harvest(hit.x, hit.y, hit.z, 'break') ?? null;
    this.world.setBlock(hit.x, hit.y, hit.z, AIR);
    this.events.emit('block:break', { x: hit.x, y: hit.y, z: hit.z, block: hit.block });
    const color = this.atlas.avgColor(def.tiles.side);
    this.particles.burst(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5, color, 22, 0.4, 3.4);
    this.sound.dig(def.sound, def.hardness);
    if (this.mineHarvest) {
      this.collectDrops(def, hit.x, hit.y, hit.z);
      // 基础体验还原：部分矿石给经验（铁 / 金 / 铜原矿按原版不给）
      const xp = blockXp(def.name);
      if (xp > 0) this.survival.addXp(xp);
    }
    if (bonus) {
      this.survival.addDrop(bonus.item, bonus.count);
      // 品系附加产出与右键采集一致：挖掘同样应获得花蜜 / 甜浆果
      if (bonus.extra) this.survival.addDrop(bonus.extra.item, bonus.extra.count);
    }
    // 上方失支撑方块随之处理：沙类转下落实体、植物连带掉落（FallingSystem）；
    // 未注入重力系统时保留旧的植物连带行为
    if (this.falling) {
      this.falling.triggerColumn(hit.x, hit.y + 1, hit.z);
      // 倒挂植物（钟乳石 / 滴藤）挂在被破坏方块的下方，也要检查失支撑
      this.falling.triggerColumn(hit.x, hit.y - 1, hit.z);
    } else {
      const aboveId = this.world.getBlock(hit.x, hit.y + 1, hit.z);
      const above = this.registry.get(aboveId);
      if (needsSupport(above.shape)) {
        this.world.setBlock(hit.x, hit.y + 1, hit.z, AIR);
        this.events.emit('block:break', { x: hit.x, y: hit.y + 1, z: hit.z, block: aboveId });
        this.collectDrops(above, hit.x, hit.y + 1, hit.z);
      }
      const belowId = this.world.getBlock(hit.x, hit.y - 1, hit.z);
      const below = this.registry.get(belowId);
      if (below.hanging && needsSupport(below.shape)) {
        this.world.setBlock(hit.x, hit.y - 1, hit.z, AIR);
        this.events.emit('block:break', { x: hit.x, y: hit.y - 1, z: hit.z, block: belowId });
        this.collectDrops(below, hit.x, hit.y - 1, hit.z);
      }
    }
  }

  /** 生存模式把掉落物生成到世界里（FallingSystem 的植物连带也复用）；创造模式忽略 */
  collectDrops(def: BlockDefinition, x = 0, y = 0, z = 0) {
    if (!this.survival.isSurvival) return;
    const source = `b:${x},${y},${z}`;
    const dropped = rollDrops(def.drops, {
      seed: this.world.generator.seed,
      source,
      daylight: this.daylight,
      biome: this.world.generator.biomeAt?.(x, z) as string | undefined,
    });
    for (const d of dropped) {
      this.dropManager?.spawn(d.name === 'self' ? def.name : d.name, d.count, x, y, z, source);
    }
  }

  // ---------- 放置 / 使用 / 进食 ----------

  /** 右键 / 放置键：手持方块则放置，种子 / 浆果则种植，空手则采集蓄能植物 */
  useSelected() {
    // P6 展示框：准星已落在框上时，右键优先换物 / 旋转（先于面板与放置）
    if (this.tryUseItemFrame()) return;
    // P6 盔甲架：准星已落在架上时，右键优先换物 / 转向（先于面板与放置）
    if (this.tryUseArmorStand()) return;
    // P7-2 潮涌核心：手持时对水格放入（替代普通放置路径，必须泡在水里）
    if (this.tryPlaceConduit()) return;
    // 堆肥桶优先：手持可堆肥物投放，或空手收取成熟肥料
    if (this.tryCompost()) return;
    // 喂食：手持繁殖食物对准可繁殖成体；喂错材料静默走原流程
    if (this.tryFeedEntity()) return;
    // 交易：对准村民 / 流浪商人右键打开交易面板（优先于放置方块，避免误放）
    if (this.tryTrade()) return;
    // 厨房：对准砧板 / 汤锅时右键一律交给宿主（优先于放置 / 进食，避免把菜放到锅里）
    if (this.tryKitchen()) return;
    // 绘画台：右键即开（不要求空手，手持画布时也能直接上台）
    if (this.tryPaintingTable()) return;
    // 箱子：右键打开储物面板（手持物品也可开，不要求空手）
    if (this.tryChest()) return;
    // P5-3：附魔台 / 铁砧（手持物品也可开，优先于放置方块）
    if (this.tryEnchantingTable()) return;
    if (this.tryAnvil()) return;
    // P8-B 信标：右键打开效果选择面板（创造 / 生存都可配置）
    if (this.tryBeacon()) return;
    // 手持画右键墙面：挂画
    if (this.tryHangPainting()) return;
    // P6 手持展示框右键竖直墙面：挂框
    if (this.tryPlaceItemFrame()) return;
    // P6 手持盔甲架右实心块顶面：落地为架
    if (this.tryPlaceArmorStand()) return;
    if (this.tryBucketUse()) return;
    const stack = this.selectedStack();
    // 钓鱼竿的抛竿 / 收竿由按下边沿驱动（见 fishingPress），这里不重复处理
    if (stack && stack.kind === 'item' && stack.id === FISHING_ROD) return;
    // 插件（如护甲右键穿戴）可声明已处理，截断默认放置 / 进食流程
    if (stack && resolveUseItem(this.extensions, stack)) return;
    if (!stack) {
      // 空手右键可交互方块（如工作台）：交给上层打开对应界面
      if (this.tryInteract()) return;
      this.harvestPlant();
      return;
    }
    if (stack.kind === 'item') {
      // 手持篮球右键 = 投掷，优先级高于默认放置 / 进食（R6）
      if (stack.id === 'basketball') {
        this.throwBasketball(stack);
        return;
      }
      // 雪球：0 伤害但强击退，生存消耗一个
      if (stack.id === 'snowball') {
        if (this.survival.isSurvival && !this.survival.consume(stack, 1)) return;
        this.eyePosition(this.tmpEye);
        this.viewDirection(this.tmpDir);
        this.arrowManager?.shoot(this.tmpEye, this.tmpDir, 0, {
          speed: RANGED.snowballSpeed,
          gravity: RANGED.snowballGravity,
          knockback: RANGED.snowballKnockback,
          tile: 'snow',
          color: [0.92, 0.95, 1],
        });
        this.swing();
        this.sound.click(960);
        this.events.emit('snowball:throw', { x: this.tmpEye.x, y: this.tmpEye.y, z: this.tmpEye.z });
        return;
      }
      const item = this.selectedItem();
      // 肥料 / 骨粉：对着目标格补充土壤养分（骨粉还额外给植物能量）
      if (stack.id === 'fertilizer' || stack.id === 'bone_meal') {
        if (this.applyFertilizer(stack.id === 'bone_meal')) this.survival.consume(stack, 1);
        return;
      }
      if (item?.plant) {
        const def = this.registry.byNameGet(item.plant);
        // 甜浆果既能种植也能进食：对准可种位置时优先种植，否则吃掉
        if (!def || !this.placeBlockDef(def, stack)) {
          if (item.food) this.eat();
        }
        return;
      }
      this.eat();
      return;
    }
    this.doPlace();
  }

  /** 右键附魔台 → 发出 enchanting:open，由组装根装配附魔界面 */
  private tryEnchantingTable(): boolean {
    const hit = this.target;
    if (!hit || !this.survival.isSurvival) return false;
    if (this.registry.get(hit.block).name !== 'enchanting_table') return false;
    this.events.emit('enchanting:open', { x: hit.x, y: hit.y, z: hit.z });
    this.swing();
    return true;
  }

  /** 右键铁砧 → 发出 anvil:open，由组装根装配修理 / 合并界面 */
  private tryAnvil(): boolean {
    const hit = this.target;
    if (!hit || !this.survival.isSurvival) return false;
    if (this.registry.get(hit.block).name !== 'anvil') return false;
    this.events.emit('anvil:open', { x: hit.x, y: hit.y, z: hit.z });
    this.swing();
    return true;
  }

  /** 右键信标 → 发出 beacon:open，由组装根装配效果选择面板（P8-B） */
  private tryBeacon(): boolean {
    const hit = this.target;
    if (!hit) return false;
    if (this.registry.get(hit.block).name !== 'beacon') return false;
    this.events.emit('beacon:open', { x: hit.x, y: hit.y, z: hit.z });
    this.swing();
    return true;
  }

  /** 右键箱子 → 发出 chest:open，由组装根装配储物面板 */
  private tryChest(): boolean {
    const hit = this.target;
    if (!hit || !this.survival.isSurvival) return false;
    if (this.registry.get(hit.block).name !== 'chest') return false;
    this.events.emit('chest:open', { x: hit.x, y: hit.y, z: hit.z });
    this.swing();
    return true;
  }

  /** 沿视线找 16 格内第一格水（被实心方块挡住则返回 null） */
  private fishingWaterPoint(): { x: number; y: number; z: number } | null {
    this.eyePosition(this.tmpEye);
    this.viewDirection(this.tmpDir);
    for (let d = 0.5; d <= 16; d += 0.25) {
      const x = Math.floor(this.tmpEye.x + this.tmpDir.x * d);
      const y = Math.floor(this.tmpEye.y + this.tmpDir.y * d);
      const z = Math.floor(this.tmpEye.z + this.tmpDir.z * d);
      const def = this.registry.get(this.world.getBlock(x, y, z));
      if (def.liquid) return { x, y, z };
      if (def.solid) return null;
    }
    return null;
  }

  /** 按下右键边沿：手持钓鱼竿时抛竿 / 收竿 */
  private fishingPress(): void {
    const stack = this.selectedStack();
    if (!stack || stack.kind !== 'item' || stack.id !== FISHING_ROD) {
      if (this.fishing.active) {
        this.fishing.reset();
        this.fishingPoint = null;
      }
      return;
    }
    if (!this.survival.isSurvival) return;
    if (!this.fishing.active) {
      const point = this.fishingWaterPoint();
      if (!point) return; // 没有对着水面：不抛竿
      this.fishingSeq = (this.fishingSeq + 1) >>> 0;
      const rng = mulberry32(hashText(`${Math.floor(this.pos.x)},${Math.floor(this.pos.z)},${this.fishingSeq}`));
      const res = this.fishing.press(rng);
      if (res.kind === 'cast') {
        this.fishingPoint = point;
        this.sound.splash();
        this.swing();
        this.events.emit('fishing:cast', { x: point.x, y: point.y, z: point.z });
      }
      return;
    }
    this.fishingSeq = (this.fishingSeq + 1) >>> 0;
    const rng = mulberry32(hashText(`reel:${Math.floor(this.pos.x)},${Math.floor(this.pos.z)},${this.fishingSeq}`));
    const res = this.fishing.press(rng);
    this.finishFishing(res);
  }

  /** 钓鱼收竿结算：提前拉回 / 咬钩窗口内成功 / 窗口过期跑掉 */
  private finishFishing(res: { kind: string; item?: string; count?: number }): void {
    const point = this.fishingPoint;
    this.fishingPoint = null;
    if (res.kind === 'reel') {
      this.sound.click(660);
      this.swing();
      return;
    }
    if (res.kind === 'caught' && res.item) {
      const count = res.count ?? 1;
      this.survival.addDrop(`item:${res.item}`, count);
      this.survival.addXp(FISHING_XP);
      if (point) this.particles.burst(point.x + 0.5, point.y + 1, point.z + 0.5, [0.7, 0.9, 1], 10, 0.3, 1.5);
      this.sound.ding();
      this.swing();
      this.events.emit('fishing:catch', { item: res.item, count });
      return;
    }
    if (res.kind === 'escape') {
      this.sound.click(440);
    }
  }

  /** 按下右键：手持弓则开始拉弦；冷却中 / 无箭 / 未注入管理器时不进入 */
  private beginDraw(): void {
    const stack = this.selectedStack();
    if (!stack || stack.kind !== 'item' || stack.id !== 'bow') return;
    if (this.bowTimer > 0 || !this.arrowManager) return;
    if (!this.survival.has({ kind: 'item', id: 'arrow' }, 1)) return;
    this.drawing = true;
    this.drawTimer = 0;
  }

  /** 松开右键：处于拉弦则按当前蓄力发射 */
  private releaseBow(): void {
    if (!this.drawing) return;
    this.drawing = false;
    this.fireBow();
  }

  /**
   * 射出一支箭（内容更新：弓箭；PR-2 起伤害 / 初速随拉弦时长缩放）。
   * 生存模式必须有箭并消耗一支；创造模式由 consume 恒 true 天然无限取用。
   * 未注入 ArrowManager 时静默失败，不凭空消耗箭。
   */
  private fireBow(): void {
    if (this.bowTimer > 0 || !this.arrowManager) return;
    if (!this.survival.has({ kind: 'item', id: 'arrow' }, 1)) return;
    if (!this.survival.consume({ kind: 'item', id: 'arrow' }, 1)) return;
    const scale = drawScale(this.drawTimer);
    this.bowTimer = RANGED.bowCooldown;
    this.eyePosition(this.tmpEye);
    this.viewDirection(this.tmpDir);
    // P5-8：「力量」按弓的附魔等级乘算（effectTierOf 统一口径；未注入附魔状态 = 无附魔）
    const power = this.enchanting ? effectTierOf(this.enchanting, 'i:bow', 'power') : 0;
    this.arrowManager.shoot(this.tmpEye, this.tmpDir, arrowDamageAt(scale, power), { speed: arrowSpeedAt(scale) });
    // P5-12a：发射一箭扣 1 点弓耐久（wiki 口径）；耗尽复用 equipment:broken 破损路径。
    // 耐久在松开扳机时结算，与「力量」命中解耦（伤害随箭矢落地才结算）。
    if (this.equipment && settleBowShotDamage(this.equipment, this.enchanting, this.world.generator.seed)) {
      // 与自然损坏同路径：生存移除快捷栏同 id 栈；创造 consume 恒 true 不删物（无限弓）
      this.survival.consume({ kind: 'item', id: 'bow' }, 1);
    }
    this.swing();
    this.sound.click(880);
    this.survival.exhaust(RANGED.bowExhaust);
    this.events.emit('bow:shoot', { x: this.tmpEye.x, y: this.tmpEye.y, z: this.tmpEye.z });
  }

  /** 手持可堆肥物投放 / 空手从成熟桶取肥；返回是否处理了这次右键 */
  private tryCompost(): boolean {
    const hit = this.target;
    if (!hit || !this.survival.isSurvival) return false;
    const id = this.world.getBlock(hit.x, hit.y, hit.z);
    const name = this.registry.get(id).name;
    if (!name.startsWith('composter')) return false;
    const stack = this.selectedStack();
    if (!stack) {
      const harvest = composterHarvest(id);
      if (!harvest) return false;
      if (!this.world.setBlock(hit.x, hit.y, hit.z, COMPOSTER_ID)) return false;
      this.survival.addDrop(harvest, 1);
      this.events.emit('compost:change', { x: hit.x, y: hit.y, z: hit.z });
      this.sound.click(1150);
      this.swing();
      return true;
    }
    const key =
      stack.kind === 'item'
        ? `item:${stack.id}`
        : (() => {
            const def = this.registry.get(stack.id as BlockId);
            return def.name;
          })();
    if (!COMPOST_VALUES[key]) return false;
    const next = composterNext(id, key);
    if (next === null) return false;
    // 先确认写入成功再扣物品，避免 setBlock 失败时白吃掉材料
    if (!this.world.setBlock(hit.x, hit.y, hit.z, next)) return false;
    if (!this.survival.consume(stack, 1)) {
      this.world.setBlock(hit.x, hit.y, hit.z, id); // 回滚等级
      return false;
    }
    this.events.emit('compost:change', { x: hit.x, y: hit.y, z: hit.z });
    this.sound.place('wood');
    this.swing();
    return true;
  }

  /**
   * 右键喂食：手持材料命中 BREED_FOODS[typeId] 且目标是可繁殖成体时，
   * 消耗 1 个并进入求爱窗口；喂错 / 幼崽 / 冷却中静默返回 false，走原放置 / 进食流程。
   */
  private tryFeedEntity(): boolean {
    if (!this.entityTarget || !this.survival.isSurvival) return false;
    const target = this.entityTarget.entity;
    if (target.baby || target.hostile) return false;
    const stack = this.selectedStack();
    if (!stack) return false;
    const material = stack.kind === 'item' ? `item:${stack.id}` : this.registry.get(stack.id as BlockId).name;
    if (!isBreedFood(target.type.id, material)) return false;
    if (!this.entities.feed(target, material)) return false;
    this.survival.consume(stack, 1);
    this.swing();
    return true;
  }

  /**
   * 右键村民 / 流浪商人 → 发出 trade:open，由组装根装配面板。
   * 只有生存模式可交易（创造模式没有背包）；村庄内容开关关闭时也不响应。
   * 与喂食不冲突：村民不在 BREED_FOODS 里，喂食判定先失败。
   */
  private tryTrade(): boolean {
    if (!this.entityTarget || !this.survival.isSurvival) return false;
    if (!this.entities.villageEnabled) return false;
    const target = this.entityTarget.entity;
    if (!target.type.village || target.dead) return false;
    const kind = target.type.id === 'trader' ? 'trader' : 'villager';
    this.events.emit('trade:open', { entityId: target.id, kind });
    this.swing();
    return true;
  }

  /**
   * 右键砧板 / 汤锅：把整次交互交给厨房宿主。
   * 手持材料也走这里——否则玩家会把食材当方块放到案板上。
   */
  private tryKitchen(): boolean {
    const hit = this.target;
    if (!hit || !this.kitchen || !this.survival.isSurvival) return false;
    const name = this.registry.get(hit.block).name;
    const kind = name === 'cutting_board' ? 'board' : name === 'cooking_pot' ? 'pot' : null;
    if (!kind) return false;
    const handled = this.kitchen.use(kind, hit.x, hit.y, hit.z, this.selectedStack());
    if (handled) this.swing();
    return handled;
  }

  /**
   * 空手右键可交互方块 → 发出交互事件。
   * 只有 survival 模式可交互：创造模式没有背包，合成界面无意义。
   */
  private tryInteract(): boolean {
    const hit = this.target;
    if (!hit || !this.survival.isSurvival) return false;
    const def = this.registry.get(hit.block);
    if (def.name === INTERACTIVE_BLOCK) {
      this.events.emit('crafting:open', { x: hit.x, y: hit.y, z: hit.z });
      return true;
    }
    // 熔炉：右键打开烧炼界面
    if (def.name === 'furnace') {
      this.events.emit('furnace:open', { x: hit.x, y: hit.y, z: hit.z });
      return true;
    }
    // 营火：右键打开「直接烤」面板
    if (def.name === 'campfire') {
      this.events.emit('campfire:open', { x: hit.x, y: hit.y, z: hit.z });
      return true;
    }
    // 床：右键设置重生点，夜晚就寝跳到日出（规则见 bedRules.ts）
    if (def.name === BED_BLOCK) {
      this.events.emit('bed:use', { x: hit.x, y: hit.y, z: hit.z });
      return true;
    }
    return false;
  }

  /**
   * 右键绘画台 → 发出 painting:open，由组装根装配画板。
   * 与工作台 / 熔炉不同，这里**不要求空手**：手持画布时也能直接上台。
   */
  private tryPaintingTable(): boolean {
    const hit = this.target;
    if (!hit || !this.survival.isSurvival) return false;
    if (this.registry.get(hit.block).name !== PAINTING_TABLE_BLOCK) return false;
    this.events.emit('painting:open', { x: hit.x, y: hit.y, z: hit.z });
    this.swing();
    return true;
  }

  /**
   * 手持画右键竖直墙面 → 把画挂到墙前的空气格。
   * 校验：画存在且未挂出、命中面是侧面、支撑方块实心、目标格不是实心且该朝向没有别的画。
   */
  private tryHangPainting(): boolean {
    const stack = this.selectedStack();
    if (!stack || stack.kind !== 'item' || !this.paintings) return false;
    const id = paintingIdOf(stack.id as string);
    if (id === null || !this.paintings.has(id) || this.paintings.get(id)!.place) return false;
    const hit = this.target;
    if (!hit || hit.ny !== 0 || !this.registry.isSolid(hit.block)) return false;
    const x = hit.x + hit.nx;
    const y = hit.y + hit.ny;
    const z = hit.z + hit.nz;
    if (y < 1 || y >= WORLD_HEIGHT) return false;
    if (this.registry.get(this.world.getBlock(x, y, z)).solid) return false;
    const face: PaintingFace | null =
      hit.nx === 1 ? 0 : hit.nx === -1 ? 1 : hit.nz === 1 ? 2 : hit.nz === -1 ? 3 : null;
    if (face === null || this.paintings.at(x, y, z, face)) return false;
    if (this.survival.isSurvival && !this.survival.has(stack, 1)) return false;
    if (!this.paintings.place(id, x, y, z, face)) return false;
    if (!this.survival.consume(stack, 1)) {
      this.paintings.unplace(id); // 扣物品失败必须回滚，不能白挂
      return false;
    }
    this.sound.place('wood');
    this.swing();
    this.events.emit('painting:place', { id, x, y, z, face });
    return true;
  }

  /** 取下准星下的画：生存模式掉出画本身，创造模式直接移除 */
  private hitPainting(): void {
    const id = this.paintingTarget;
    if (id === null || !this.paintings) return;
    const painting = this.paintings.get(id);
    if (!painting?.place) return;
    const { x, y, z } = painting.place;
    if (!this.paintings.unplace(id)) return;
    this.paintingTarget = null;
    this.swing();
    this.sound.dig('wood', 0.8);
    this.particles.burst(x + 0.5, y + 0.5, z + 0.5, [0.55, 0.38, 0.2], 8, 0.3, 1.2);
    if (this.survival.isSurvival) {
      this.dropManager?.spawn(`item:${paintingItemName(id)}`, 1, x + 0.5, y + 0.2, z + 0.5, `painting:${id}`);
    }
    this.events.emit('painting:remove', { id, x, y, z });
  }

  // ---------- P6 展示框 ----------

  /** 框内物品键 → 掉落物名（方块走注册名，物品走 `item:` 前缀，与箱子 / 熔炉同口径） */
  private frameDropName(item: FrameItem): string {
    return item.kind === 'block' ? this.registry.get(item.id as number).name : `item:${item.id}`;
  }

  private spawnFrameItem(item: FrameItem, x: number, y: number, z: number): void {
    if (!this.survival.isSurvival) return;
    this.dropManager?.spawn(this.frameDropName(item), 1, x + 0.5, y + 0.2, z + 0.5, 'item_frame');
  }

  /**
   * 手持展示框右键竖直墙面 → 在墙前空气格挂出空框。
   * 校验：命中面是侧面、支撑方块实心、目标格非实心、该格无画（同格会与画框 z-fighting）、
   * 该朝向没有别的框。与挂画同口径：扣物品失败必须回滚。
   */
  private tryPlaceItemFrame(): boolean {
    const stack = this.selectedStack();
    if (!stack || stack.kind !== 'item' || stack.id !== 'item_frame' || !this.itemFrames) return false;
    const hit = this.target;
    if (!hit || hit.ny !== 0 || !this.registry.isSolid(hit.block)) return false;
    const x = hit.x + hit.nx;
    const y = hit.y + hit.ny;
    const z = hit.z + hit.nz;
    if (y < 1 || y >= WORLD_HEIGHT) return false;
    if (this.registry.get(this.world.getBlock(x, y, z)).solid) return false;
    const face: PaintingFace | null =
      hit.nx === 1 ? 0 : hit.nx === -1 ? 1 : hit.nz === 1 ? 2 : hit.nz === -1 ? 3 : null;
    if (face === null) return false;
    if (this.itemFrames.at(x, y, z, face)) return false;
    if (this.paintings?.at(x, y, z, face)) return false;
    if (this.survival.isSurvival && !this.survival.has(stack, 1)) return false;
    const frame = this.itemFrames.place(x, y, z, face);
    if (!frame) return false;
    if (!this.survival.consume(stack, 1)) {
      this.itemFrames.remove(frame.key); // 扣物品失败必须回滚，不能白挂
      return false;
    }
    this.sound.place('wood');
    this.swing();
    this.events.emit('itemFrame:place', { x, y, z, face });
    return true;
  }

  /**
   * 右键准星下的展示框：
   * - 手持其他物品 → 放入 / 替换（生存消耗 1，旧物掉出）；
   * - 空手或手持展示框 → 旋转一级（45°，0..7 循环）。
   */
  private tryUseItemFrame(): boolean {
    if (!this.itemFrames || this.itemFrameTarget === null) return false;
    const key = this.itemFrameTarget;
    const frame = this.itemFrames.get(key);
    if (!frame) return false;
    const stack = this.selectedStack();
    if (stack && !(stack.kind === 'item' && stack.id === 'item_frame')) {
      const nextKey = stackKey(stack);
      if (frame.item === nextKey) return false;
      if (this.survival.isSurvival && !this.survival.has(stack, 1)) return false;
      const prev = this.itemFrames.setItem(key, nextKey);
      if (this.survival.isSurvival && !this.survival.consume(stack, 1)) {
        // 理论上 has 已拦住，双保险：扣失败则回滚换物
        this.itemFrames.setItem(key, prev);
        return false;
      }
      if (prev !== null) {
        const oldItem = parseFrameItem(prev);
        if (oldItem) this.spawnFrameItem(oldItem, frame.at.x, frame.at.y, frame.at.z);
      }
      this.sound.click(880);
      this.swing();
      this.events.emit('itemFrame:item', { x: frame.at.x, y: frame.at.y, z: frame.at.z });
      return true;
    }
    if (!this.itemFrames.rotate(key)) return false;
    this.sound.click(760);
    this.swing();
    this.events.emit('itemFrame:rotate', { x: frame.at.x, y: frame.at.y, z: frame.at.z });
    return true;
  }

  /**
   * 左键准星下的展示框：有物先取物（框保留），空框直接取下。
   * 生存模式掉出对应物品，创造模式直接移除（与画同口径）。
   */
  private hitItemFrame(): void {
    const key = this.itemFrameTarget;
    if (key === null || !this.itemFrames) return;
    const frame = this.itemFrames.get(key);
    if (!frame) return;
    const { x, y, z } = frame.at;
    this.itemFrameTarget = null;
    this.swing();
    if (frame.item !== null) {
      const item = parseFrameItem(frame.item);
      this.itemFrames.setItem(key, null);
      if (item) this.spawnFrameItem(item, x, y, z);
      this.sound.dig('wood', 0.6);
      return;
    }
    if (!this.itemFrames.remove(key)) return;
    this.sound.dig('wood', 0.8);
    this.particles.burst(x + 0.5, y + 0.5, z + 0.5, [0.55, 0.38, 0.2], 8, 0.3, 1.2);
    if (this.survival.isSurvival) {
      this.dropManager?.spawn('item_frame', 1, x + 0.5, y + 0.2, z + 0.5, 'item_frame');
    }
    this.events.emit('itemFrame:remove', { x, y, z });
  }

  // ---------- P6 盔甲架 ----------

  /** 架上物品键 → 掉落物名（方块走注册名，物品走 `item:` 前缀，与展示框 / 箱子同口径） */
  private standDropName(item: { kind: 'block' | 'item'; id: BlockId | string }): string {
    return item.kind === 'block' ? this.registry.get(item.id as number).name : `item:${item.id}`;
  }

  private spawnStandItem(
    item: { kind: 'block' | 'item'; id: BlockId | string },
    x: number,
    y: number,
    z: number,
  ): void {
    if (!this.survival.isSurvival) return;
    this.dropManager?.spawn(this.standDropName(item), 1, x + 0.5, y + 0.9, z + 0.5, 'armor_stand');
  }

  /**
   * 铁桶三件套右键交互（生存模式更新 v1.6.12），接在方块面板 / 床 / 展示框 / 盔甲架等交互之后。
   * - 铁桶：优先对瞄准的成年活牛挤奶（30 秒冷却，冷却中拦截本次点击）；否则对水源取水
   *   （走 scoopWaterBlock：无限水源保留原地水源，普通水源置空气并由 blockChangedHook 唤醒流水）。
   * - 水桶：对实心命中面外侧空格倒水（canPourWaterAt 校验），写入水源方块；创造模式保留水桶。
   * - 奶桶：满饥饿也可饮用（回血 MILK_HEAL、暖身有上限），喝后铁桶回到原快捷栏槽位。
   * 返回 true 表示本次右键已被桶消费。
   */
  private tryBucketUse(): boolean {
    const stack = this.selectedStack();
    if (!stack || stack.kind !== 'item') return false;
    const id = stack.id;
    if (id !== BUCKET_ITEMS.empty && id !== BUCKET_ITEMS.water && id !== BUCKET_ITEMS.milk) return false;

    if (id === BUCKET_ITEMS.milk) {
      if (!this.survival.drinkMilk()) return true;
      convertHeldBucket(this.survival, this.hotbar, this.events, BUCKET_ITEMS.milk, BUCKET_ITEMS.empty);
      this.eatTimer = 0.7;
      this.swing();
      this.sound.eat();
      this.particles.burst(this.pos.x, this.pos.y + 1.2, this.pos.z, [0.98, 0.97, 0.92], 8, 1.6, 0.6);
      return true;
    }

    this.eyePosition(this.tmpEye);
    this.viewDirection(this.tmpDir);

    if (id === BUCKET_ITEMS.empty) {
      const ent = this.entityTarget?.entity ?? null;
      if (ent && ent.type.id === 'cow' && !ent.baby && !ent.dead) {
        const now = this.world.time;
        if (!canMilkCow(this.milkCooldownUntil.get(String(ent.id)), now)) {
          // 冷却中吞掉这次右键：避免拿桶点牛无事发生却去放方块 / 误触其他交互
          this.sound.click(240);
          return true;
        }
        if (!convertHeldBucket(this.survival, this.hotbar, this.events, BUCKET_ITEMS.empty, BUCKET_ITEMS.milk))
          return true;
        this.milkCooldownUntil.set(String(ent.id), now + MILK_COOLDOWN_SECONDS);
        this.swing();
        this.sound.click(520);
        return true;
      }

      const src = raycastWaterSource(
        (x, y, z) => this.world.getBlock(x, y, z),
        this.registry,
        this.tmpEye.x,
        this.tmpEye.y,
        this.tmpEye.z,
        this.tmpDir.x,
        this.tmpDir.y,
        this.tmpDir.z,
        REACH,
      );
      if (!src) return false;
      const ids = resolveFluidIds(this.registry);
      const access: FluidAccess = {
        getBlock: (x, y, z) => this.world.getBlock(x, y, z),
        setBlock: (x, y, z, b) => this.world.setBlock(x, y, z, b),
        isChunkLoaded: (x, z) => this.world.isChunkLoadedAt(x, z),
      };
      const res = scoopWaterBlock(this.registry, access, ids, src.x, src.y, src.z);
      if (!res.ok) return false;
      convertHeldBucket(this.survival, this.hotbar, this.events, BUCKET_ITEMS.empty, BUCKET_ITEMS.water);
      this.swing();
      this.sound.dig('liquid', 1);
      return true;
    }

    // water_bucket：world.raycast 本身跳过液体，命中实心面后向法线外侧落水源
    const hit = this.world.raycast(this.tmpEye, this.tmpDir, REACH);
    const cell = pourCellFromHit(hit);
    if (!cell) return false;
    const ids = resolveFluidIds(this.registry);
    const access: FluidAccess = {
      getBlock: (x, y, z) => this.world.getBlock(x, y, z),
      setBlock: (x, y, z, b) => this.world.setBlock(x, y, z, b),
      isChunkLoaded: (x, z) => this.world.isChunkLoadedAt(x, z),
    };
    if (!canPourWaterAt(this.registry, access, ids, cell.x, cell.y, cell.z)) return false;
    this.world.setBlock(cell.x, cell.y, cell.z, ids.waterId);
    convertHeldBucket(this.survival, this.hotbar, this.events, BUCKET_ITEMS.water, BUCKET_ITEMS.empty);
    this.swing();
    this.sound.dig('liquid', 1);
    return true;
  }

  /**
   * 手持盔甲架右键实心块顶面 → 在顶面上方两格空气处落架。
   * 校验：命中面是顶面、支撑实心、基座格与其头顶格均为空气、无其他盔甲架占用。
   * 与挂画 / 挂框同口径：扣物品失败必须回滚。
   */
  private tryPlaceArmorStand(): boolean {
    const stack = this.selectedStack();
    if (!stack || stack.kind !== 'item' || stack.id !== 'armor_stand' || !this.armorStands) return false;
    const hit = this.target;
    if (!hit || hit.ny !== 1 || !this.registry.isSolid(hit.block)) return false;
    const x = hit.x;
    const y = hit.y + 1;
    const z = hit.z;
    if (y < 1 || y + 1 >= WORLD_HEIGHT) return false;
    if (this.registry.get(this.world.getBlock(x, y, z)).solid) return false;
    if (this.registry.get(this.world.getBlock(x, y + 1, z)).solid) return false;
    if (this.armorStands.occupies(x, y, z) || this.armorStands.occupies(x, y + 1, z)) return false;
    if (this.survival.isSurvival && !this.survival.has(stack, 1)) return false;
    const stand = this.armorStands.place(x, y, z);
    if (!stand) return false;
    if (!this.survival.consume(stack, 1)) {
      this.armorStands.remove(stand.key); // 扣物品失败必须回滚，不能白放
      return false;
    }
    this.sound.place('wood');
    this.swing();
    this.events.emit('armorStand:place', { x, y, z });
    return true;
  }

  /**
   * 右键准星下的盔甲架：
   * - 手持其他物品 → 放入 / 替换到右手（生存消耗 1，旧物掉出）；
   * - 空手或手持盔甲架 → 转向一级（45°，0..7 循环）。
   */
  private tryUseArmorStand(): boolean {
    if (!this.armorStands || this.armorStandTarget === null) return false;
    const key = this.armorStandTarget;
    const stand = this.armorStands.get(key);
    if (!stand) return false;
    const stack = this.selectedStack();
    if (stack && !(stack.kind === 'item' && stack.id === 'armor_stand')) {
      const nextKey = stackKey(stack);
      if (stand.item === nextKey) return false;
      if (this.survival.isSurvival && !this.survival.has(stack, 1)) return false;
      const prev = this.armorStands.setItem(key, nextKey);
      if (this.survival.isSurvival && !this.survival.consume(stack, 1)) {
        // 理论上 has 已拦住，双保险：扣失败则回滚换物
        this.armorStands.setItem(key, prev);
        return false;
      }
      if (prev !== null) {
        const oldItem = parseArmorStandItem(prev);
        if (oldItem) this.spawnStandItem(oldItem, stand.at.x, stand.at.y, stand.at.z);
      }
      this.sound.click(880);
      this.swing();
      this.events.emit('armorStand:item', { x: stand.at.x, y: stand.at.y, z: stand.at.z });
      return true;
    }
    if (!this.armorStands.rotate(key)) return false;
    this.sound.click(760);
    this.swing();
    this.events.emit('armorStand:rotate', { x: stand.at.x, y: stand.at.y, z: stand.at.z });
    return true;
  }

  /**
   * 左键准星下的盔甲架：有物先取物（架保留），空架直接取下。
   * 生存模式掉出对应物品 / 架本身，创造模式直接移除（与画 / 展示框同口径）。
   */
  private hitArmorStand(): void {
    const key = this.armorStandTarget;
    if (key === null || !this.armorStands) return;
    const stand = this.armorStands.get(key);
    if (!stand) return;
    const { x, y, z } = stand.at;
    this.armorStandTarget = null;
    this.swing();
    if (stand.item !== null) {
      const item = parseArmorStandItem(stand.item);
      this.armorStands.setItem(key, null);
      if (item) this.spawnStandItem(item, x, y, z);
      this.sound.dig('wood', 0.6);
      return;
    }
    if (!this.armorStands.remove(key)) return;
    this.sound.dig('wood', 0.8);
    this.particles.burst(x + 0.5, y + 0.9, z + 0.5, [0.72, 0.55, 0.3], 8, 0.3, 1.2);
    if (this.survival.isSurvival) {
      this.dropManager?.spawn('armor_stand', 1, x + 0.5, y + 0.4, z + 0.5, 'armor_stand');
    }
    this.events.emit('armorStand:remove', { x, y, z });
  }

  // ---------- P7-2 潮涌核心 ----------

  /**
   * 沿视线找 REACH 内第一格水（被实心方块挡住则返回 null）。
   * 与钓鱼选点同构，但半径用近战交互距离。
   */
  private conduitWaterCell(): { x: number; y: number; z: number } | null {
    this.eyePosition(this.tmpEye);
    this.viewDirection(this.tmpDir);
    for (let d = 0.5; d <= REACH; d += 0.25) {
      const x = Math.floor(this.tmpEye.x + this.tmpDir.x * d);
      const y = Math.floor(this.tmpEye.y + this.tmpDir.y * d);
      const z = Math.floor(this.tmpEye.z + this.tmpDir.z * d);
      const def = this.registry.get(this.world.getBlock(x, y, z));
      if (def.liquid) return { x, y, z };
      if (def.solid) return null;
    }
    return null;
  }

  /** 手持潮涌核心右键：把核心放进视线内的水体（需正下方实心）。必须泡在水里，不能当普通方块放。 */
  private tryPlaceConduit(): boolean {
    const stack = this.selectedStack();
    if (!stack || stack.kind !== 'item' || stack.id !== 'conduit') return false;
    const cell = this.conduitWaterCell();
    if (!cell) return false;
    if (!canPlaceConduitAt(this.world, this.registry, cell.x, cell.y, cell.z)) return false;
    // 与通用放置路径同口径：不能把实心核心塞进玩家自身占据的水格（避免自嵌后靠脱困挤出）
    if (boxIntersectsBlock(this.pos, this.width, this.height, cell.x, cell.y, cell.z)) return false;
    const def = this.registry.byNameGet('conduit');
    if (!def) return false;
    if (this.survival.isSurvival && !this.survival.has(stack, 1)) return false;
    if (this.survival.isSurvival && !this.survival.consume(stack, 1)) return false;
    this.world.setBlock(cell.x, cell.y, cell.z, def.id);
    this.events.emit('block:place', { x: cell.x, y: cell.y, z: cell.z, block: def.id });
    this.sound.place(def.sound);
    this.swing();
    return true;
  }

  /**
   * 潮涌核心增益与表现：
   * - 气泡粒子按帧累计真实时间（每 0.4s 一簇），目标来自最近一次 0.5s 节流扫描；
   * - 扫描在玩家周围 CONDUIT_RANGE 球内找最近核心，找到则续期 haste / waterBreathing。
   * 仅在水下扫描 / 冒泡（增益服务水下活动）。
   */
  private updateConduitBuffs(dt: number): void {
    if (!this.buffs) return;

    // 气泡计时必须每帧推进：旧实现把累加放在 0.5s 扫描分支里且只加一帧 dt，
    // 导致要十几秒才凑够 0.4s（表现为几乎不冒泡）。
    if (this.conduitNear && (this.inWater || this.eyeInWater)) {
      this.conduitBubbleAcc += dt;
      if (this.conduitBubbleAcc >= 0.4) {
        this.conduitBubbleAcc = 0;
        const c = this.conduitNear;
        this.particles.burst(c.x + 0.5, c.y + 0.9, c.z + 0.5, [0.62, 0.9, 0.86], 3, 0.18, 0.7);
      }
    } else {
      this.conduitBubbleAcc = 0;
    }

    this.conduitScanCooldown -= dt;
    if (this.conduitScanCooldown > 0) return;
    this.conduitScanCooldown = 0.5;
    if (!this.inWater && !this.eyeInWater) {
      this.conduitNear = null;
      return;
    }

    const px = Math.floor(this.pos.x);
    const py = Math.floor(this.pos.y);
    const pz = Math.floor(this.pos.z);
    let best: { x: number; y: number; z: number } | null = null;
    let bestD = CONDUIT_RANGE * CONDUIT_RANGE;
    const R = CONDUIT_RANGE;
    for (let dx = -R; dx <= R; dx++) {
      for (let dy = -R; dy <= R; dy++) {
        for (let dz = -R; dz <= R; dz++) {
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > bestD) continue;
          const x = px + dx;
          const y = py + dy;
          const z = pz + dz;
          if (this.registry.get(this.world.getBlock(x, y, z)).name !== 'conduit') continue;
          best = { x, y, z };
          bestD = d2;
        }
      }
    }
    this.conduitNear = best;
    if (!best) return;
    this.buffs.grant('haste', 2);
    this.buffs.grant('waterBreathing', 2);
  }

  /** 起跳初速：P8-B 信标「跳跃提升 I」+25%（普通起跳与自动上台阶共用同一口径） */
  private jumpVelocity(): number {
    return this.buffs?.has('jumpBoost') ? JUMP_VEL * 1.25 : JUMP_VEL;
  }

  /**
   * P8-A 信标增益：仓库内部节流轮询已加载区块发现信标；玩家位于某枚激活信标的
   * 作用球内时按面板选择续期效果（默认急迫，四级追加生命恢复）。
   * 与潮涌核心同口径：只续期不持久化，离开范围即自然过期。
   */
  private updateBeaconBuffs(dt: number): void {
    if (!this.beacons) return;
    this.beacons.update(dt);
    if (!this.buffs) return;
    const near = this.beacons.nearest(this.pos.x, this.pos.y + 1, this.pos.z);
    if (!near) return;
    const sel = this.beacons.selectionAt(near.x, near.y, near.z);
    this.buffs.grant(sel.primary, 2);
    // 第二效果仅在四级金字塔可选（未满级时 setSelection 已收敛为 null）
    if (near.level >= BEACON_MAX_LEVEL && sel.secondary) this.buffs.grant(sel.secondary, 2);
  }

  /** 空手右键蓄能植物：采集花蜜 / 额外作物，植物保留并消耗能量 */
  private harvestPlant(): boolean {
    const hit = this.target;
    if (!hit || !this.botany) return false;
    const bonus = this.botany.harvest(hit.x, hit.y, hit.z, 'use');
    if (!bonus) return false;
    this.survival.addDrop(bonus.item, bonus.count);
    // 品系附加产出（莓穗的甜浆果 / 金穗小麦的花蜜）
    if (bonus.extra) this.survival.addDrop(bonus.extra.item, bonus.extra.count);
    const def = this.registry.get(hit.block);
    const color = this.atlas.avgColor(def.tiles.side);
    this.particles.burst(hit.x + 0.5, hit.y + 0.7, hit.z + 0.5, color, 12, 0.28, 1.6);
    this.sound.click(1080);
    this.swing();
    return true;
  }

  doPlace() {
    const stack = this.selectedStack();
    if (!stack || stack.kind !== 'block') return;
    this.placeBlockDef(this.registry.get(stack.id as BlockId), stack);
  }

  /** 放置 / 种植共用路径；返回是否真的落下方块 */
  private placeBlockDef(def: BlockDefinition, stack: Stack): boolean {
    const hit = this.target;
    if (!hit) return false;
    // P5-13：手持基础薄雪、准星命中已有雪层 → 同格升层（不额外占用上方一格）。
    // 已满 8 层时不拦截：回退通用路径，把新的一层放到整块上方（仍消耗物品）。
    if (def.id === SNOW_LAYER_BASE_ID && isSnowLayerId(hit.block) && nextSnowLevelId(hit.block) !== null) {
      return this.stackSnowLayer(hit.x, hit.y, hit.z, hit.block, stack);
    }
    const x = hit.x + hit.nx;
    const y = hit.y + hit.ny;
    const z = hit.z + hit.nz;
    // 先校验放置边界，避免 setBlock 返回 false 时背包已经被扣掉
    if (y < 1 || y >= WORLD_HEIGHT) return false;
    const existing = this.registry.get(this.world.getBlock(x, y, z));
    if (existing.solid) return false;
    // 画占着的空气格不能塞方块（画是独立渲染实体，塞进去会被方块挡住）
    if (this.paintings && this.paintings.inCell(x, y, z).length > 0) return false;
    // P6 展示框同理（框与背板占着这格，塞进实心方块会直接吞掉框的几何）
    if (this.itemFrames && this.itemFrames.inCell(x, y, z).length > 0) return false;
    // P6 盔甲架占着基座格或其头顶格（塞进实心方块会把架子埋掉）
    if (this.armorStands && this.armorStands.occupies(x, y, z)) return false;
    if (boxIntersectsBlock(this.pos, this.width, this.height, x, y, z)) return false;
    if (def.id === AIR) return false;
    if (needsSupport(def.shape) && !this.world.isSolidAt(x, def.hanging ? y + 1 : y - 1, z)) return false;
    // 目标格已是同一方块时 setBlock 会返回 false：先拦住，否则扣了背包却没放下方块。
    // 火把 / 草丛这类非实心方块不会被上面的 existing.solid 挡住，所以这条必须存在。
    if (existing.id === def.id) return false;
    if (this.survival.isSurvival && !this.survival.consume(stack, 1)) return false;
    this.world.setBlock(x, y, z, def.id);
    this.events.emit('block:place', { x, y, z, block: def.id });
    // 沙类失去支撑立即下落（受更新下落：放置也算一次方块更新）
    this.falling?.triggerColumn(x, y, z);
    this.sound.place(def.sound);
    this.swing();
    return true;
  }

  /**
   * P5-13 雪层升级：把当前格升到下一层 id（借 world.edits 自动持久化）。
   * 满层返回 false；7→8 时若玩家 AABB 与新实心几何相交则拒绝（防自嵌）。
   */
  private stackSnowLayer(x: number, y: number, z: number, currentId: BlockId, stack: Stack): boolean {
    const nextId = nextSnowLevelId(currentId);
    if (nextId === null) return false;
    const nextDef = this.registry.get(nextId);
    if (nextDef.solid && boxIntersectsBlock(this.pos, this.width, this.height, x, y, z)) return false;
    if (this.survival.isSurvival && !this.survival.consume(stack, 1)) return false;
    this.world.setBlock(x, y, z, nextId);
    this.events.emit('block:place', { x, y, z, block: nextId });
    this.falling?.triggerColumn(x, y, z);
    this.sound.place('cloth');
    this.swing();
    // 升层反馈：少量确定性雪雾（粒子数随层级略增），无贴花
    const lv = snowLevelOf(nextId);
    this.particles.burst(
      x + 0.5,
      y + lv * SNOW_LAYER.heightStep + 0.06,
      z + 0.5,
      [0.92, 0.95, 1],
      Math.max(2, Math.round(SNOW_LAYER.mistCount / 2)),
      SNOW_LAYER.mistSpread,
      SNOW_LAYER.mistSpeed,
      SNOW_LAYER.mistLife,
    );
    return true;
  }

  /**
   * 手持肥料右键：给准星所指格补养分。
   * 骨粉额外给该格植物 +15 能量（可直接推过开花阈值）。
   * 返回是否生效（未对准目标 / 非生存模式时不消耗物品）。
   */
  private applyFertilizer(boneMeal: boolean): boolean {
    const hit = this.target;
    if (!hit || !this.survival.isSurvival || !this.botany) return false;
    this.botany.enrichSoil(hit.x, hit.y - 1, hit.z, boneMeal ? 55 : 35);
    if (boneMeal) {
      const id = this.world.getBlock(hit.x, hit.y, hit.z);
      if (id !== AIR && this.world.registry.get(id).shape === 'cross') {
        // setEnergy 只对已跟踪植物生效；未跟踪植物按起始 32 能量计，+15 后起步
        this.botany.setEnergy(hit.x, hit.y, hit.z, Math.max(32, this.botany.energyAt(hit.x, hit.y, hit.z)) + 15);
      }
    }
    const color = this.atlas.avgColor(boneMeal ? 'bone_meal' : 'fertilizer');
    this.particles.burst(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5, color, 8, 0.25, 1.2);
    this.sound.click(boneMeal ? 1180 : 980);
    this.swing();
    return true;
  }

  eat() {
    if (this.eatTimer > 0) return;
    const item = this.selectedItem();
    if (!item?.food) return;
    const stack = this.selectedStack()!;
    if (this.survival.hunger >= MAX_HUNGER) {
      this.sound.click(240);
      return;
    }
    // 先扣物品再生效：consume 失败时不能白吃一份回血/饥饿
    if (!this.survival.consume(stack, 1)) return;
    this.survival.eat(item.name);
    this.eatTimer = 0.7;
    this.swing();
    this.sound.eat();
  }

  // ---------- 攻击 / 篮球互动 ----------

  /** 手持篮球右键：沿视线投出可弹跳的篮球（创造无限 / 生存消耗） */
  private throwBasketball(stack: Stack): void {
    if (this.survival.isSurvival && !this.survival.has(stack, 1)) return;
    this.eyePosition(this.tmpEye);
    this.viewDirection(this.tmpDir);
    // 生成点略前移，避免出生瞬间嵌进玩家自己或身后的墙
    const x = this.tmpEye.x + this.tmpDir.x * 0.7;
    const y = this.tmpEye.y + this.tmpDir.y * 0.7 - 0.35;
    const z = this.tmpEye.z + this.tmpDir.z * 0.7;
    const ball = this.entities.spawn('basketball', x, y, z);
    if (!ball) return;
    ball.vel.set(
      this.tmpDir.x * BALL.THROW_SPEED,
      this.tmpDir.y * BALL.THROW_SPEED + BALL.THROW_LIFT,
      this.tmpDir.z * BALL.THROW_SPEED,
    );
    // 投掷附带侧旋：马格努斯效应让高速投篮走出可观测弧线
    ball.spin.x = this.tmpDir.z * BALL.MAX_SPIN * 0.2;
    ball.spin.z = -this.tmpDir.x * BALL.MAX_SPIN * 0.2;
    ball.pickupCooldown = BALL.PICKUP_COOLDOWN;
    this.survival.consume(stack, 1); // 创造恒 true 不扣，生存扣 1
    this.sound.throwBall();
    this.swing();
    this.events.emit('basketball:throw', { id: ball.id, x, y, z });
  }

  /** 左键 / 触屏轻点命中篮球：拍球取代攻击，给一个朝视线 + 向上的冲量 */
  private patBasketball(target: { entity: Entity; dist: number }): void {
    if (this.patTimer > 0) return;
    this.patTimer = BALL.PAT_COOLDOWN;
    const ball = target.entity;
    this.viewDirection(this.tmpDir);
    // 保留少量原水平速度叠加拍打冲量，运动中的球也能顺势拍走
    ball.vel.x = ball.vel.x * 0.3 + this.tmpDir.x * BALL.PAT_SPEED;
    ball.vel.z = ball.vel.z * 0.3 + this.tmpDir.z * BALL.PAT_SPEED;
    ball.vel.y = Math.max(ball.vel.y, 0) + BALL.PAT_LIFT;
    // 拍打同样注入侧旋，连拍能累积出弧线
    ball.spin.x += this.tmpDir.z * BALL.MAX_SPIN * 0.15;
    ball.spin.z -= this.tmpDir.x * BALL.MAX_SPIN * 0.15;
    // 拍完短暂延长冷却，避免球刚停稳就被玩家自己捡回
    ball.pickupCooldown = Math.max(ball.pickupCooldown, BALL.PICKUP_COOLDOWN * 0.35);
    this.swing();
    this.sound.hit();
    this.particles.burst(ball.pos.x, ball.pos.y + 0.35, ball.pos.z, [0.92, 0.45, 0.12], 10, 0.18, 2.4);
    this.shake(0.05);
    this.events.emit('basketball:slap', {
      id: ball.id,
      x: ball.pos.x,
      y: ball.pos.y,
      z: ball.pos.z,
    });
  }

  /**
   * 生物 / 箭矢对玩家的攻击统一入口（组装根注入 EntityContext.hurtPlayer 与箭矢命中）。
   * 先过格挡：持盾、正面且抬起完成时按 COMBAT.blockReduction 削减并给反馈；
   * 每次成功格挡固定扣 COMBAT.blockCost 点盾牌耐久（wiki 口径 1 点），耗尽即破损。
   * `sourceToolId` 供联机斧类攻击判定破防（近战 PvP 传入；实体 / 箭矢没有工具信息时不触发）。
   */
  receiveAttack(
    amount: number,
    cause: string,
    kind: 'attack' | undefined,
    fromX?: number,
    fromZ?: number,
    sourceToolId?: string | null,
  ): boolean {
    const res = this.guard.resolve(amount, this.pos.x, this.pos.z, this.yaw, fromX, fromZ);
    if (res.blocked) {
      this.damageShieldOnBlock();
      // wiki：斧（含下界合金斧）命中举盾者使盾牌失效 5 秒；本次伤害仍按格挡结算
      if (sourceToolId && isAxeId(sourceToolId)) {
        this.guard.disable(COMBAT.blockDisableTime);
      }
      // 格挡反馈：受击音换成清脆 ding，粒子拦在玩家正前方；小幅屏震提示被击中但不抢操作
      this.sound.ding();
      this.particles.burst(
        this.pos.x - Math.sin(this.yaw) * 0.8,
        this.pos.y + 1.1,
        this.pos.z - Math.cos(this.yaw) * 0.8,
        [0.85, 0.87, 0.95],
        8,
        0.14,
        2.0,
      );
      this.shake(0.06);
      return false;
    }
    return this.survival.damage(res.amount, cause, true, kind);
  }

  /**
   * 一次成功格挡扣 1 点耐久；耗尽时破损并从背包移除一个（HUD 经 inventory:change 清格）。
   * P5-12a：本次扣除先走统一「耐久」豁免入口，与工具 / 护甲同口径、rolls 连续；
   * 无附魔时不消耗计数也不改变原有扣除序列。
   */
  private damageShieldOnBlock(): void {
    const eq = this.equipment;
    if (!eq) return;
    if (!settleShieldBlockDamage(eq, this.enchanting, this.world.generator.seed)) return;
    // 创造模式 consume 恒 true 不删物，下次格挡重新初始化耐久（无限盾）；生存模式移除 1 面
    this.survival.consume({ kind: 'item', id: SHIELD_ID }, 1);
  }

  /**
   * 横扫结算（P5-2）：主目标周围、玩家前半球内的其他实体受到主伤害 × sweepMultiplier 的伤害。
   * 仅剑类且 sweepLevel>0（基础剑为 0，由附魔解锁）；冷却复用本次攻击的 attackTimer 重置。
   */
  private applySweep(main: Entity, mainDamage: number, toolId: string | null): void {
    const def = toolId ? equipmentDef(toolId) : undefined;
    // P5-5：基础横扫等级与「横扫之刃」取较大值；读取走 P5-6 统一口径 effectTierOf
    const enchantLevel = toolId && this.enchanting ? effectTierOf(this.enchanting, `i:${toolId}`, 'sweeping_edge') : 0;
    const level = def?.kind === 'sword' ? resolveSweepLevel(def.sweepLevel ?? 0, enchantLevel) : 0;
    const amount = sweepDamage(mainDamage, level);
    if (amount <= 0) return;
    const others = this.entities.entities.filter((e) => !e.dead && e !== main);
    const { probes, byId } = sweepProbesOf(others);
    const victims = sweepTargets({ id: main.id, x: main.pos.x, y: main.pos.y, z: main.pos.z }, probes, {
      radius: COMBAT.sweepRadius,
      vertical: COMBAT.sweepVertical,
      originX: this.pos.x,
      originZ: this.pos.z,
      facingX: -Math.sin(this.yaw),
      facingZ: -Math.cos(this.yaw),
      arcCos: COMBAT.sweepArcCos,
    });
    for (const v of victims) {
      const e = byId.get(v.id);
      // 候选是 update 前快照，这里再挡一次死亡状态（例如同帧被主目标机制击杀）
      if (!e || e.dead) continue;
      e.hurt(amount, this.pos.x, this.pos.z, knockbackOf(toolId), true);
      this.particles.burst(e.pos.x, e.pos.y + e.height * 0.65, e.pos.z, [0.95, 0.72, 0.3], 6, 0.12, 1.8);
    }
  }

  attack(target: { entity: Entity; dist: number }) {
    // 允许提前出手，但保留最小间隔防连点刷帧；伤害按蓄力完成度缩放
    if (this.attackTimer < COMBAT.minInterval) return;
    // 举盾与出手互斥：先收盾再攻击，避免无代价的边打边挡
    if (this.guard.isHeld) this.guard.setHeld(false);
    this.swing();
    const toolId = this.survival.isSurvival ? heldToolId(this.selectedStack()) : null;
    const charge = this.attackCharge;
    let dmg = this.survival.isSurvival ? resolveAttack(this.extensions, toolId, target.entity.type.id, charge) : 999;
    // 暴击（会心一击）：仅生存模式参与蓄力 / 暴击；创造保持秒杀口径
    const crit =
      this.survival.isSurvival &&
      isCritical({
        onGround: this.onGround,
        velY: this.vel.y,
        inWater: this.inWater,
        sneaking: this.sneaking,
        flying: this.fly,
      });
    if (crit) dmg *= COMBAT.critMultiplier;
    // P8-B 信标「力量 I」：近战伤害 +30%（创造保持秒杀口径）
    if (this.survival.isSurvival && this.buffs?.has('strength')) dmg *= 1.3;
    this.attackCooldown = this.survival.isSurvival ? attackTimeOf(toolId) : COMBAT.baseAttackTime;
    this.attackTimer = 0;
    target.entity.hurt(
      dmg,
      this.pos.x,
      this.pos.z,
      this.survival.isSurvival ? knockbackOf(toolId) : 1,
      this.survival.isSurvival,
    );
    // 横扫在生存模式随本次攻击触发；创造保持原秒杀口径
    if (this.survival.isSurvival) this.applySweep(target.entity, dmg, toolId);
    notifyUsedTool(this.extensions, toolId, 'attack');
    this.survival.exhaust(0.1);
    this.sound.hit();
    // 命中确认：碎屑贴在被击者身上（世界空间生成），小幅度屏震不抢操作；
    // 暴击用亮色 + 更大范围区分
    const e = target.entity;
    this.particles.burst(
      e.pos.x,
      e.pos.y + e.height * 0.65,
      e.pos.z,
      crit ? [1, 0.85, 0.25] : [0.92, 0.18, 0.16],
      crit ? 14 : 9,
      0.16,
      crit ? 2.8 : 2.2,
    );
    this.shake(crit ? 0.1 : 0.07);
  }

  pickBlock() {
    if (!this.target) return;
    const id = this.target.block;
    if (this.survival.isSurvival && this.survival.countKey(`b:${id}`) <= 0) return;
    const idx = this.hotbar.slots.findIndex((s) => s && s.kind === 'block' && s.id === id);
    if (idx >= 0) this.hotbar.index = idx;
    else {
      // 覆盖当前格前先把原有物品挪到空格，避免背包里留下取不回来的"孤儿"
      const i = this.hotbar.index;
      const old = this.hotbar.slots[i];
      if (old) {
        const empty = this.hotbar.slots.indexOf(null);
        // 快捷栏已满时宁可不替换，也不能静默丢弃原持有物
        if (empty < 0) return;
        this.hotbar.slots[empty] = old;
      }
      this.hotbar.slots[i] = { kind: 'block', id };
    }
    this.setHeldStack(this.hotbar.slots[this.hotbar.index]);
    this.events.emit('hotbar:select', { index: this.hotbar.index, block: id });
  }

  // ---------- 起跳 / 落地反馈（P5-11，纯表现不改数值） ----------

  /**
   * 蹬地反馈：脚下尘土 + 与地面材质一致的既有短促音效 + 一记很轻的屏震。
   * 分别受「粒子效果 / 音效总开关 / 视角摇晃」既有设置约束；移动端同一路径。
   */
  private jumpFeedback(): void {
    const under = this.registry.get(
      this.world.getBlock(Math.floor(this.pos.x), Math.floor(this.pos.y - 0.05), Math.floor(this.pos.z)),
    );
    this.sound.step(under.sound, 0.2);
    this.particles.burst(this.pos.x, this.pos.y + 0.08, this.pos.z, DUST_COLOR, 4, 0.3, 1.4, 0.25);
    if (this.viewBob) this.shake(0.025);
  }

  /**
   * 落地反馈：确定性尘土（粒子数随落点冲击缩放，无随机源）+ 克制相机下沉。
   * 硬着陆另有增强后的既有落地音（见下方 res.landed）；水中 / 飞行排除。
   */
  private landFeedback(impact: number): void {
    const n = Math.min(10, 3 + Math.floor(Math.max(0, impact)));
    this.particles.burst(this.pos.x, this.pos.y + 0.05, this.pos.z, DUST_COLOR, n, 0.4, 1.6, 0.3);
    this.landDip = Math.min(LAND_DIP_MAX, Math.max(0, impact) * LAND_DIP_SCALE);
    if (this.viewBob) this.shake(Math.min(0.1, Math.max(0.03, impact * 0.006)));
    // P5-13：落在雪面上追加雪声 / 雪雾 / 贴花（尘土仍保留，落地手感不变）
    const underId = this.world.getBlock(Math.floor(this.pos.x), Math.floor(this.pos.y - 0.05), Math.floor(this.pos.z));
    if (isSnowLayerId(underId)) this.snowStepFeedback(underId, Math.floor(this.pos.y - 0.05));
  }

  /**
   * P5-13 踩踏雪面反馈：雪声增益 + 确定性雪雾（mulberry32 固定流散布）+ 短时脚印贴花。
   * 全部数值集中在 SNOW_LAYER（stepGain / mist* / track*）。
   */
  private snowStepFeedback(underId: BlockId, surfaceCellY: number): void {
    const s = SNOW_LAYER;
    const level = snowLevelOf(underId);
    const topY = surfaceCellY + level * s.heightStep;
    // P5-15 踩踏形变：脚下雪层层级 -1（几何凹陷），与贴花 / 雪雾同时发生；环境口径不入库
    trampleSnowAt(this.world, Math.floor(this.pos.x), surfaceCellY, Math.floor(this.pos.z));
    this.sound.step('cloth', s.stepGain);
    this.particles.burst(
      this.pos.x,
      topY + 0.06,
      this.pos.z,
      [0.9, 0.94, 1],
      s.mistCount,
      s.mistSpread,
      s.mistSpeed,
      s.mistLife,
    );
    this.snowTracks?.add(this.pos.x, topY, this.pos.z, this.yaw);
  }

  // ---------- 相机 ----------

  private updateCamera(dt: number, hSpeed: number) {
    this.swingT = Math.min(1, this.swingT + dt / 0.26);
    // 落地下沉：指数衰减（约 0.3s 内收尾）；视角摇晃关闭时不生效
    if (!this.viewBob) this.landDip = 0;
    this.landDip *= Math.exp(-9 * dt);
    if (this.landDip < 0.001) this.landDip = 0;
    // 视角摇晃关闭期间清掉残留震动，避免重新开启时突然抖一下
    if (!this.viewBob && this.shakeT > 0) {
      this.shakeT = 0;
      this.shakeAmp = 0;
    }
    if (this.shakeT > 0) {
      this.shakeT -= dt;
      if (this.shakeT <= 0) this.shakeAmp = 0;
    }
    // 快速收尾包络（outCubic）：起手干脆、衰减平滑，静止时幅度严格归零
    const env = this.shakeT > 0 ? (this.shakeT / SHAKE_TIME) ** 1.4 : 0;
    const shakeX = this.viewBob ? this.shakeAmp * (this.fxRand() * 2 - 1) * env : 0;
    const shakeY = this.viewBob ? this.shakeAmp * (this.fxRand() * 2 - 1) * env : 0;

    this.eyePosition(this.tmpEye);
    this.viewDirection(this.tmpDir);

    const moving = this.viewBob && this.onGround && hSpeed > 0.6 && !this.fly;
    const bobY = moving ? Math.sin(this.bobPhase * 2) * 0.045 : 0;
    const bobX = moving ? Math.cos(this.bobPhase) * 0.03 : 0;

    if (this.cameraMode === 0) {
      this.camera.position.set(
        this.tmpEye.x + Math.cos(this.yaw) * bobX + shakeX,
        this.tmpEye.y + bobY + shakeY - this.landDip,
        this.tmpEye.z - Math.sin(this.yaw) * bobX,
      );
      this.camera.rotation.order = 'YXZ';
      this.camera.rotation.set(this.pitch, this.yaw, 0);
    } else {
      const sign = this.cameraMode === 1 ? -1 : 1;
      let dist = 4.6;
      this.tmpV.copy(this.tmpDir).multiplyScalar(sign);
      const hit = this.world.raycast(this.tmpEye, this.tmpV, dist);
      if (hit) dist = Math.max(0.8, hit.dist - 0.25);
      this.camera.position.copy(this.tmpEye).addScaledVector(this.tmpV, dist);
      this.camera.position.x += shakeX;
      this.camera.position.y += shakeY - this.landDip;
      if (this.cameraMode === 1) {
        this.camera.lookAt(
          this.tmpEye.x + this.tmpDir.x * 6,
          this.tmpEye.y + this.tmpDir.y * 6,
          this.tmpEye.z + this.tmpDir.z * 6,
        );
      } else {
        this.camera.lookAt(this.tmpEye);
      }
    }

    // 角色模型
    this.model.group.visible = this.cameraMode !== 0;
    if (this.cameraMode !== 0) {
      const swing = this.swingT < 1 ? this.swingT : 0;
      this.model.update(this.pos, this.yaw + Math.PI, this.bobPhase, moving, swing, this.pitch);
    }

    // 手持物品
    this.heldGroup.visible = this.cameraMode === 0;
    const sp = this.swingT < 1 ? Math.sin(this.swingT * Math.PI) : 0;
    const aspect = this.camera.aspect || 1.6;
    const halfW = Math.tan((this.camera.fov * Math.PI) / 360) * aspect;
    // 竖屏时明显缩小手持物，避免遮住跳跃/放置按钮；桌面也略收一点
    const handScale = Math.min(0.72, Math.max(0.3, aspect / 2.15));
    this.heldGroup.scale.setScalar(handScale);
    const handX = Math.min(0.44, halfW * 0.42);
    // 举盾姿态：手持物抬向画面中央，表示当前处于格挡（纯表现层，不参与判定）
    const blockLift = this.guard.isActive ? 1 : 0;
    this.heldGroup.position.set(
      handX + bobX * 0.6 - blockLift * 0.14,
      -0.4 + bobY * 0.6 - sp * 0.22 + blockLift * 0.16,
      -0.72 - sp * 0.12 - blockLift * 0.18,
    );
    this.heldGroup.rotation.set(0.12 - sp * 0.95 + blockLift * 0.72, -0.4 - sp * 0.2 + blockLift * 0.3, 0.06);
  }
}
