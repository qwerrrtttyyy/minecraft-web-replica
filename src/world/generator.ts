import { type BlockId, CHUNK_SIZE, clamp, lerp, mulberry32, SEA_LEVEL, smoothstep, WORLD_HEIGHT } from '../core/types';
import { villageHash } from '../core/village';
import { resolveGeneratorVersion } from './generatorVersion';
import { ISLAND_SPAWN_GUARD, type IslandSample, islandFieldAt } from './islandField';
import { Noise } from './noise';
import { PlanetTopology } from './planet';
import { type StructureLootKind, structureChestAnchor } from './structureLoot';
import {
  BRONZE_RUIN_PALETTE,
  buildLamp,
  buildStation,
  buildStructure,
  buildWell,
  DUNGEON_PALETTE,
  ISLAND_STRUCTURE_KINDS,
  islandStructureBaseY,
  KARST_CAVERN_PALETTE,
  LAVA_CHAMBER_PALETTE,
  LIGHTHOUSE_PALETTE,
  MINE_PALETTE,
  OCEAN_RUINS_PALETTE,
  PIER_PALETTE,
  paletteFor,
  rotateStructure,
  SHIPWRECK_PALETTE,
  STARLIGHT_RUIN_PALETTE,
  STRUCTURE_BIOMES,
  STRUCTURE_BLOCK_NAMES,
  STRUCTURE_CELL,
  STRUCTURE_CHANCE,
  STRUCTURE_DEPTH,
  STRUCTURE_KINDS,
  STRUCTURE_SALT,
  type StructureKind,
  type StructureTemplate,
  TROPIC_RUIN_PALETTE,
  VILLAGE,
  type VillageLayout,
  villageLayout,
  WASTELAND_RUIN_PALETTE,
} from './structures';
import { buildTree, type TreeSpecies } from './trees';
import { FLAT_GROUND, type TerrainMode, type WorldType } from './worldTypes';

/**
 * 生成器构造所需的「按名查 id」能力（BlockRegistry 的结构子集）。
 * Worker 内没有注册表实例，用纯数据表等价替代（见 blockIdSource）。
 */

// 声明与群系表已拆到 terrainTypes.ts；此处 re-export 保持既有 import 路径不变。
export * from './terrainTypes';

import {
  BIOME_PROFILES,
  type BiomeId,
  type BlockIdSource,
  type ColumnBase,
  type ColumnInfo,
  DEFAULT_TERRAIN,
  type IWorldGenerator,
  MARINE_BIOMES,
  type ResolvedProfile,
  SNOW_COVER_BIOMES,
  TERRAIN_STAGES,
  type TerrainOptions,
  type TerrainStage,
  type VeinSpec,
} from './terrainTypes';

/** 单个生成阶段的执行器：改写列数据，runStage 只负责按世界类型查表调度，无 per-type if。 */
export type StageRunner = (this: DefaultGenerator, ctx: GenContext, data: Uint16Array) => void;

/** 大陆板块构造场（每列缓存）：mask 为板块权重，ridge / plateau 只在核心内有效 */
interface ContinentalField {
  mask: number;
  ridge: number;
  plateau: number;
}

/** 单区块生成的共享上下文：列信息、高度网格与坐标换算只构建一次 */
interface GenContext {
  cx: number;
  cz: number;
  x0: number;
  z0: number;
  cols: ColumnInfo[];
  idx: (x: number, y: number, z: number) => number;
  at: (lx: number, lz: number) => ColumnInfo;
  groundAt: (wx: number, wz: number) => number;
  /** 结构足迹列（lz*CS+lx）：薄雪层跳过这些列，避免落在屋内 / 屋顶 */
  structureColumns: Set<number>;
}

const CACHE_LIMIT = 8192;

/**
 * 列缓存 key：把整数 (x, z) 打包成单个数值，避免每列 `` `${x},${z}` `` 的字符串分配
 * （generateChunk 每区块访问数百列，字符串分配是稳定 GC 压力源）。
 *
 * 打包范围 ±2^21（±209 万格）——远超任何玩法 / 远景 LOD 的坐标；
 * 跨距 KEY_SPAN 必须为 (2 * KEY_BIAS + 1)，使低位 (z + KEY_BIAS) 的上界 KEY_BIAS*2
 * 严格小于跨距、不会向高位进位；若取 KEY_BIAS*2 会在 z=+KEY_BIAS 边界与下一行串列。
 * 结果落在 [0, 2^42] 内，小于 Number.MAX_SAFE_INTEGER(2^53)，完全无损且无碰撞。
 * 越界坐标（理论不存在，防御性）回退字符串 key，数值与字符串永不相等，共存于同一 Map 不冲突。
 */
const KEY_BIAS = 1 << 21;
const KEY_SPAN = KEY_BIAS * 2 + 1;
export type ColumnKey = number | string;
export const columnKey = (x: number, z: number): ColumnKey => {
  if (!Number.isInteger(x) || !Number.isInteger(z) || x < -KEY_BIAS || x > KEY_BIAS || z < -KEY_BIAS || z > KEY_BIAS) {
    return `${x},${z}`;
  }
  return (x + KEY_BIAS) * KEY_SPAN + (z + KEY_BIAS);
};

/**
 * 3D 密度场形态参数（v1.6.7 优化）。集中在此便于受控实验 / 复测，
 * 只作用于 density 模式；heightfield 模式与默认体验零变化。
 */
const DENSITY = {
  /** 洞穴脊线噪声的水平 / 垂直波长（格） */
  caveScaleXZ: 19,
  caveScaleY: 11,
  /** 地表结壳厚度（格）：陆地更薄以露出洞口，海床更厚以封住空气袋 */
  crustLand: 3,
  crustOcean: 6,
  /** 洞穴挖空判定阈值：脊线场（0~1）高于此值才掏空；越大洞穴越稀疏 */
  caveThreshold: 0.2,
  /** 岩檐起坡阈值（与 slopeAt 的 0~1 一致） */
  ledgeSlope: 0.16,
  /** 浮岛出现阈值：> 此值的岛场才生成浮岛 */
  islandThreshold: 0.47,
} as const;

/**
 * 缓存超限时淘汰最旧的四分之一，而不是整表清空。
 * 整表清空会把邻区块仍会复用的高度/群系全部丢掉，制造周期性噪声重算尖峰。
 */
function evictOldest<K, V>(cache: Map<K, V>): void {
  if (cache.size < CACHE_LIMIT) return;
  let drop = cache.size >> 2;
  if (drop < 1) drop = 1;
  for (const k of cache.keys()) {
    cache.delete(k);
    if (--drop <= 0) break;
  }
}
const CS = CHUNK_SIZE;
const H = WORLD_HEIGHT;
/** 树冠半径 2，额外留 2 格扫描邻区块的树；甘蔗等岸边装饰也复用该边距 */
const PAD = 4;
const GRID = CS + PAD * 2;
const TREE_CELL = 6;
/** 花圃中心网格：6 格一个候选中心，半径 1~2 格，成片而不重叠 */
const FLOWER_CELL = 6;

/**
 * 默认地形：大陆/海洋 + 域扭曲丘陵 + 脊线山脉 + 河道 + 温度湿度群系
 * + 渐隐洞穴 + 分层矿脉 + 跨区块树木 + 按群系配置表的地表装饰。
 *
 * 设计要点：
 * - 所有特征都由世界坐标 + seed 决定，区块生成顺序不影响结果；
 * - 生成拆成 columns → ores → trees → decorate 四个显式阶段；
 * - 地表方块 / 装饰 / 浅滩黏土 / 仙人掌 / 甘蔗都来自 BIOME_PROFILES 一张表；
 * - 树木按「世界坐标候选点」扫描邻域后裁剪写入本区块，树冠可跨区块连续；
 * - 高度与群系带缓存，整区块只算一次 24×24 列信息。
 */
export class DefaultGenerator implements IWorldGenerator {
  private readonly opt: TerrainOptions;
  private readonly warpNoise: Noise;
  private readonly continent: Noise;
  private readonly hills: Noise;
  private readonly mountain: Noise;
  private readonly river: Noise;
  private readonly temperature: Noise;
  private readonly humidity: Noise;
  private readonly biomeJitter: Noise;
  private readonly cave: Noise;
  private readonly cave2: Noise;
  private readonly densityA: Noise;
  private readonly densityB: Noise;
  private readonly oceanDepth: Noise;
  private readonly floe: Noise;
  // 1.7.0 大陆：超低频板块 + 山系脊线 + 高原面。独立噪声实例保证旧噪声序列不变。
  private readonly continentalPlate: Noise;
  private readonly continentalRidge: Noise;
  private readonly continentalPlateau: Noise;
  private readonly ids: Record<string, number>;
  private readonly profiles: Record<BiomeId, ResolvedProfile>;
  /** 候选格成村判定缓存（每个候选格只做一次整村判定） */
  private readonly villageCache = new Map<ColumnKey, VillageLayout | null>();

  /** 生成阶段顺序（测试 / 调试可读） */
  readonly stageNames: readonly TerrainStage[] = TERRAIN_STAGES;
  /** 群系配置表（测试 / 调试可读；方块 id 在构造时解析） */
  readonly biomeProfiles = BIOME_PROFILES;
  /** 按世界类型声明各生成阶段的执行器；缺省阶段即跳过。runStage 仅查表调度，无 per-type if。 */
  readonly stageRunners: ReadonlyMap<TerrainStage, StageRunner>;

  /** 当前世界类型（超平坦世界会跳过矿脉 / 树木 / 结构，地表固定为草方块） */
  readonly worldType: WorldType;
  /** 当前地形生成方式（超平坦世界固定为高度场，不参与生成） */
  readonly terrainMode: TerrainMode;
  /** 岛屿生成开关：仅 classic-v3-islands 版本为 true，旧档永远走原路径（逐位哈希不变） */
  private readonly islandsEnabled: boolean;

  /** 是否超平坦世界（生成阶段与公开高度 / 群系查询共用） */
  get isFlat(): boolean {
    return this.worldType === 'flat';
  }

  /**
   * Worker 侧复刻同一份生成器所需的全部输入（种子 / 方块名→id / 地形参数）。
   * 噪声后端不影响逐位结果：WASM 内核接管前已通过 Object.is 等价自检。
   */
  get workerConfig(): { seed: number; ids: Record<string, BlockId>; options: TerrainOptions } {
    // 合并构造期解析出的「源名→id」映射：别名表（log / coal 等驼峰键）不含
    // oak_log / coal_ore 这类源名，Worker 侧复刻构造时按源名反查会全部落 0，
    // 导致 gen 池产物缺矿石 / 缺树（同 seed 逐位哈希回归 test/gen-hash-check.cjs 守护）。
    return { seed: this.seed, ids: { ...this.ids, ...this.resolvedNames }, options: this.opt };
  }

  /** 大陆板块构造场（缓存）：mask / ridge / plateau，三者只在大陆核心内有效 */
  private readonly continentalCache = new Map<ColumnKey, ContinentalField>();

  /** 构造期解析出的全部「源名→id」（含别名表未覆盖的 oak_log 等源名），供 workerConfig 往返 */
  private readonly resolvedNames: Record<string, BlockId> = {};
  private readonly heightCache = new Map<ColumnKey, number>();
  private readonly baseCache = new Map<ColumnKey, ColumnBase>();

  /** 标记本生成器可由 Worker 逐位复刻（自定义生成器无此标记，调用方须回退主线程同步生成） */
  readonly supportsWorkerGeneration = true;

  readonly planet: PlanetTopology;

  constructor(
    readonly seed: number,
    ids: BlockIdSource,
    options: Partial<TerrainOptions> = {},
  ) {
    // 兼容旧调用：densityTerrain=true 等价于 terrainMode='density'；显式 terrainMode 优先。
    const legacyDensity = options.densityTerrain === true && options.terrainMode === undefined;
    this.worldType = options.worldType ?? 'default';
    this.terrainMode = legacyDensity ? 'density' : (options.terrainMode ?? 'heightfield');
    // 单一版本分流：旧档（无字段 / 旧 id）解析到旧版本，islandsEnabled=false，地形逐位不变。
    this.islandsEnabled =
      resolveGeneratorVersion(this.worldType, this.terrainMode, options.generatorVersion).id === 'classic-v3-islands';
    this.opt = {
      ...DEFAULT_TERRAIN,
      ...options,
      worldType: this.worldType,
      terrainMode: this.terrainMode,
      // 显式带上版本 id：workerConfig.options 是纯数据，Worker 侧据此复刻同一分流判定
      generatorVersion: options.generatorVersion,
      densityTerrain: this.terrainMode === 'density',
      treeDensity: { ...DEFAULT_TERRAIN.treeDensity, ...options.treeDensity },
    };
    this.planet = new PlanetTopology(this.opt.planet);
    const size = this.planet.sizeBlocks;
    const n = (salt: number) => new Noise(seed ^ salt, size, size);
    this.warpNoise = n(0x1a2b3c4d);
    this.continent = n(0x9e3779b9);
    this.hills = n(0x7f4a7c15);
    this.mountain = n(0x3c6ef372);
    this.river = n(0xd1b54a32);
    this.temperature = n(0x27d4eb2f);
    this.humidity = n(0x165667b1);
    this.biomeJitter = n(0x85ebca6b);
    this.cave = n(0xc2b2ae35);
    this.cave2 = n(0x5bf03675);
    this.densityA = n(0x4f1bbcdc);
    this.densityB = n(0xa54ff53a);
    // 深邃之海：海沟深度场与浮冰分布场
    this.oceanDepth = n(0x0cea7ea);
    this.floe = n(0x51ce5e);
    this.continentalPlate = n(0x1c0a7e);
    this.continentalRidge = n(0x5ea1c0de);
    this.continentalPlateau = n(0xc0a57e11);

    const id = (name: string): BlockId => {
      const v = ids.byNameGet(name)?.id ?? 0;
      this.resolvedNames[name] = v;
      return v;
    };
    this.ids = {
      stone: id('stone'),
      water: id('water'),
      bedrock: id('bedrock'),
      dirt: id('dirt'),
      grass: id('grass'),
      tallGrass: id('tall_grass'),
      log: id('oak_log'),
      leaves: id('oak_leaves'),
      birchLog: id('birch_log'),
      birchLeaves: id('birch_leaves'),
      spruceLog: id('spruce_log'),
      spruceLeaves: id('spruce_leaves'),
      coal: id('coal_ore'),
      iron: id('iron_ore'),
      gold: id('gold_ore'),
      diamond: id('diamond_ore'),
      glowstone: id('glowstone'),
      copper: id('copper_ore'),
      emerald: id('emerald_ore'),
      lapis: id('lapis_ore'),
      redstone: id('redstone_ore'),
      granite: id('granite'),
      // 矿产扩充：银 / 锡走常规矿脉，紫水晶用于地下晶洞
      silver: id('silver_ore'),
      tin: id('tin_ore'),
      amethyst: id('amethyst_ore'),
      // 铜矿工艺：孔雀石是铜的伴生矿，绿色条带，直接掉粗铜
      malachite: id('malachite_ore'),
      // 溶洞更新：方解石矿石（喀斯特群系限定矿脉，掉方解石碎片）
      calciteOre: id('calcite_ore'),
      clay: id('clay'),
      ice: id('ice'),
      frostIce: id('frost_ice'),
      thinIce: id('thin_ice'),
      packedIce: id('packed_ice'),
      blueIce: id('blue_ice'),
      // P4-G：薄雪层本体与需要跳过的整块雪（地表已是雪被的列不再加薄壳）
      snowLayer: id('snow_layer'),
      snowBlock: id('snow'),
      cactus: id('cactus'),
      cane: id('sugar_cane'),
      seagrass: id('seagrass'),
      kelp: id('kelp'),
      lilyPad: id('lily_pad'),
      pumpkin: id('pumpkin'),
      acaciaLog: id('acacia_log'),
      acaciaLeaves: id('acacia_leaves'),
      cherryLog: id('cherry_log'),
      cherryLeaves: id('cherry_leaves'),
      palmLog: id('palm_log'),
      palmLeaves: id('palm_leaves'),
      mangroveLog: id('mangrove_log'),
      mangroveLeaves: id('mangrove_leaves'),
      deadLog: id('dead_log'),
      deadLeaves: id('dead_leaves'),
      bloom_cluster: id('bloom_cluster'),
      // 沙漠与绿洲：绿洲棕榈（树干 / 树苗共用同一纹理名）
      oasisPalm: id('oasis_palm'),
      oasisPalmSapling: id('oasis_palm_sapling'),
      // P5-4：结构战利品箱锚点专用（不在任何结构模板里，故不进 STRUCTURE_BLOCK_NAMES）
      chest: id('chest'),
    };
    // 结构模板按方块名解析；Worker 用同一份全量 id 表复刻，缺方块时该方块静默跳过
    for (const name of STRUCTURE_BLOCK_NAMES) this.ids[name] = id(name);

    const resolved = {} as Record<BiomeId, ResolvedProfile>;
    for (const biome of Object.keys(BIOME_PROFILES) as BiomeId[]) {
      const p = BIOME_PROFILES[biome];
      const plants = p.plants.map((pl) => ({ id: id(pl.name), weight: pl.weight }));
      const waterPlants = (p.waterPlants ?? []).map((pl) => ({ id: id(pl.name), weight: pl.weight }));
      const trees = [...(p.trees ?? [])];
      const floaters = (p.floaters ?? [{ name: 'lily_pad', weight: 1 }]).map((pl) => ({
        id: id(pl.name),
        weight: pl.weight,
      }));
      const flowerBedPlants = (p.flowerBeds?.plants ?? []).map((pl) => ({ id: id(pl.name), weight: pl.weight }));
      const cavePlants = (p.cavePlants ?? []).map((pl) => ({ id: id(pl.name), weight: pl.weight }));
      const ceilingPlants = (p.ceilingPlants ?? []).map((pl) => ({ id: id(pl.name), weight: pl.weight }));
      resolved[biome] = {
        surface: id(p.surface),
        filler: id(p.filler),
        plants,
        plantTotal: plants.reduce((sum, pl) => sum + pl.weight, 0),
        clayChance: p.clayChance,
        cactusChance: p.cactusChance,
        caneChance: p.caneChance,
        trees,
        treeTotal: trees.reduce((sum, t) => sum + t.weight, 0),
        waterPlants,
        waterPlantTotal: waterPlants.reduce((sum, pl) => sum + pl.weight, 0),
        waterPlantChance: p.waterPlantChance ?? 0,
        floaters,
        floaterTotal: floaters.reduce((sum, pl) => sum + pl.weight, 0),
        lilyChance: p.lilyChance ?? 0,
        flowerBedChance: p.flowerBeds?.chance ?? 0,
        flowerBedRadius: p.flowerBeds?.radius ?? 0,
        flowerBedPlants,
        flowerBedTotal: flowerBedPlants.reduce((sum, pl) => sum + pl.weight, 0),
        cavePlants,
        cavePlantTotal: cavePlants.reduce((sum, pl) => sum + pl.weight, 0),
        ceilingPlants,
        ceilingPlantTotal: ceilingPlants.reduce((sum, pl) => sum + pl.weight, 0),
        caveChance: p.caveChance ?? 0,
        pumpkinChance: p.pumpkinChance ?? 0,
        strataIds: (p.strata ?? []).map(id),
        coralPatchChance: p.coralPatch?.chance ?? 0,
        coralPatchIds: (p.coralPatch?.blocks ?? []).map(id),
        shallowPatchChance: p.shallowPatch?.chance ?? 0,
        shallowPatchId: p.shallowPatch ? id(p.shallowPatch.name) : 0,
      };
    }
    this.profiles = resolved;
    // 声明式阶段调度表：superflat 只执行 columns/decorate，其余跳过；default 全执行。
    this.stageRunners =
      this.worldType === 'flat'
        ? new Map<TerrainStage, StageRunner>([
            ['columns', this.stageFlatColumns],
            ['decorate', this.stageFlatDecorate],
          ])
        : new Map<TerrainStage, StageRunner>([
            ['columns', this.stageColumns],
            [
              'ores',
              (ctx, data) => {
                this.stageOres(ctx, data);
                this.stageGeodes(ctx, data);
              },
            ],
            ['trees', this.stageTrees],
            ['decorate', this.stageDecorate],
            ['structures', this.stageStructures],
          ]);
  }

  // ---------- 确定性哈希 ----------

  private hash2i(x: number, z: number, salt: number): number {
    x = this.planet.wrapBlock(x);
    z = this.planet.wrapBlock(z);
    let h = (Math.imul(x, 374761393) + Math.imul(z, 668265263) + Math.imul(this.seed ^ salt, 144665)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  private hashInt(a: number, b: number, c: number, d: number): number {
    let h =
      (Math.imul(a, 73856093) ^
        Math.imul(b, 19349663) ^
        Math.imul(c, 83492791) ^
        Math.imul(d, 2654435761) ^
        this.seed) |
      0;
    h = Math.imul(h ^ (h >>> 15), 2246822519);
    h ^= h >>> 13;
    return h >>> 0;
  }

  // ---------- 高度场 ----------

  private warped(x: number, z: number): [number, number] {
    const a = this.opt.warp;
    return [
      x + a * this.warpNoise.planet2(x / 140 + 11, z / 140 - 7, 140),
      z + a * this.warpNoise.planet2(x / 140 - 53, z / 140 + 29, 140),
    ];
  }

  /**
   * 大陆域：超低频板块噪声决定“哪里有大陆”，脊线 / 高原噪声只在板块内部生效。
   * 空间尺度约 2,000~4,000 格；阈值较高，因此不是每个出生区旁边都有大陆。
   * 出生保底半径内强制为 0，过渡带使用 smoothstep，避免新场破坏旧种子的出生地形。
   */
  private continentalField(x: number, z: number, wx?: number, wz?: number): ContinentalField {
    const key = columnKey(x, z);
    const cached = this.continentalCache.get(key);
    if (cached) return cached;
    const strength = this.opt.continents ?? 1;
    let field: ContinentalField = { mask: 0, ridge: 0, plateau: 0 };
    if (strength > 0) {
      const distance = Math.hypot(x, z);
      const farFromSpawn = smoothstep(180, 650, distance);
      if (farFromSpawn > 0) {
        // 扭曲坐标只在大陆场真正计算（缓存未命中）时才需要
        if (wx === undefined || wz === undefined) {
          const w = this.warped(x, z);
          wx = w[0];
          wz = w[1];
        }
        // 扭曲坐标让海岸线与山系不沿噪声网格重复；第二组频率负责大陆内部的半岛 / 海湾。
        const plate = this.continentalPlate.fbm2(wx / 820 + 71, wz / 820 - 43, 4);
        const shelf = this.continentalPlate.noise2(wx / 260 - 19, wz / 260 + 31) * 0.16;
        const mask = smoothstep(0.34, 0.6, plate + shelf) * farFromSpawn * strength;
        if (mask > 0) {
          const ridgeN = this.continentalRidge.ridged2(wx / 310 - 11, wz / 310 + 27, 4);
          const range = smoothstep(0.48, 0.72, ridgeN);
          const plateauN = this.continentalPlateau.fbm2(wx / 370 + 13, wz / 370 + 61, 3);
          const plateau = smoothstep(0.12, 0.42, plateauN);
          field = { mask, ridge: range * mask, plateau: plateau * mask };
        }
      }
    }
    evictOldest(this.continentalCache);
    this.continentalCache.set(key, field);
    return field;
  }

  /**
   * 岛屿剖面（B2）：按归一化距离 r 分段建模，返回目标海床高度；r>1.6 返回 null 表示不干预。
   * 分段从外到内：礁盘（海平面下 1~3）→ 沙滩带（海平面 ~ +1）→ 丘陵 → 岛心
   * （火山锥带山顶火山口 / 环礁礁环+潟湖 / 沙洲低平）。调用点在 oceanDepth 海沟场之后，
   * 礁盘高度直接覆盖沟底，显式保证「礁盘压过海沟」的先后顺序。岸线由调用方传入的
   * warped 坐标打散，避免正圆；再叠一点低频细节噪声让剖面不呈完美同心环。
   */
  private islandSeabed(sample: IslandSample, x: number, z: number): number | null {
    const r = sample.r;
    if (r > 1.6) return null;
    let target: number;
    if (sample.kind === 'atoll') {
      if (r < 0.58)
        target = SEA_LEVEL - 2; // 潟湖浅水
      else if (r < 1.02)
        target = SEA_LEVEL + 1; // 环礁礁环（低平岛）
      else if (r < 1.1)
        target = SEA_LEVEL; // 礁冠 / 沙滩带
      else target = SEA_LEVEL - 3 + Math.round(((r - 1.1) / 0.5) * 2); // 礁盘
    } else if (r > 1.1) {
      target = SEA_LEVEL - 3 + Math.round(((r - 1.1) / 0.5) * 2);
    } else if (r > 1.0) {
      target = SEA_LEVEL + 1;
    } else if (r > 0.4) {
      target = SEA_LEVEL + 2 + Math.round(((1.0 - r) / 0.6) * 6);
    } else if (sample.kind === 'volcanic') {
      const t = r / 0.4;
      target = SEA_LEVEL + 9 + Math.round((1 - t) * 20);
      if (r < 0.1) target -= Math.round(((0.1 - r) / 0.1) * 8); // 山顶火山口
    } else {
      target = SEA_LEVEL + 2; // 沙洲：低平狭长
    }
    const detail = this.hills.planet2(x / 26 + 511, z / 26 - 293, 26) * 1.5;
    return clamp(Math.round(target + detail), 4, H - 14);
  }

  private rawHeight(x: number, z: number, wx: number, wz: number): number {
    const o = this.opt;
    const cont = this.continent.planetFbm2(wx / 220, wz / 220, 3, 2, 0.5, 220);
    const detail = this.hills.planetFbm2(wx / 52 + 37, wz / 52 - 11, 3, 2, 0.5, 52);
    const ridge = this.mountain.planetRidged2(wx / 190 - 90, wz / 190 + 40, 3, 2, 0.5, 190);
    const mountMask = smoothstep(0.4, 0.72, ridge) * smoothstep(-0.16, 0.2, cont);

    let h = o.baseHeight + cont * o.continentAmp + detail * o.hillAmp;
    h += mountMask * (o.mountainLift + ridge * o.mountainRidgeAmp);

    // 大陆不是把旧地形统一抬高：陆架、高原面与脊线山系分别建模，
    // 边缘只抬到海平面附近，形成海岸 / 丘陵，内部才出现 100+ 的高原与云峰。
    const continental = this.continentalField(x, z, wx, wz);
    const heightScale = o.continentHeight ?? 1;
    if (continental.mask > 0 && heightScale > 0) {
      const core = smoothstep(0.35, 0.9, continental.mask);
      const shelfLift = 8 + core * 18;
      const plateauLift = continental.plateau * (30 + 20 * core);
      const mountainLift = continental.ridge * (42 + 58 * core);
      h += (shelfLift + plateauLift + mountainLift) * heightScale;
    }

    // 河道：|n|≈0 的等值线形成蜿蜒低谷。
    // 按「距海平面的高度」平滑淡出，让河谷在海岸自然收口，
    // 而不是用硬阈值在海床上切出一条笔直深沟。
    const river = 1 - Math.abs(this.river.planet2(wx / 110, wz / 110, 110));
    if (river > 0.93) {
      const landFade = smoothstep(SEA_LEVEL - 1, SEA_LEVEL + 4, h);
      h -= ((river - 0.93) / 0.07) * o.riverDepth * landFade;
    }

    // 出生点保底陆地：把低洼处平滑抬到「海平面 + spawnUplift」。
    // max(0, …) 保证只抬不压、任意 seed 都落在陆地；半径用噪声扰动，岛岸不是正圆。
    const wobble = 1 + 0.35 * this.biomeJitter.planet2(x / 45 + 9, z / 45 - 4, 45);
    const radius = o.spawnRadius * wobble;
    const r2 = this.planet.enabled
      ? this.planet.spawnDistance(x, z) ** 2 / (radius * radius)
      : (x * x + z * z) / (radius * radius);
    const target = SEA_LEVEL + o.spawnUplift;
    h += Math.max(0, (target - h) * Math.exp(-1.5 * r2));

    // 旧地形在 H=80 时被截到 66；提高世界高度后必须显式保留这个上限，
    // 否则普通山脉会无故长到 200+。只有下面的大陆抬升允许突破旧边界。
    const continentalCap = 188 * (o.continentHeight ?? 1);
    const cap = 66 + smoothstep(0.05, 0.75, continental.mask) * Math.max(0, continentalCap - 66);
    return clamp(Math.floor(h), 4, Math.min(H - 14, cap));
  }

  private height(x: number, z: number): number {
    x = this.planet.wrapBlock(x);
    z = this.planet.wrapBlock(z);
    const key = columnKey(x, z);
    const cached = this.heightCache.get(key);
    if (cached !== undefined) return cached;
    const [wx, wz] = this.warped(x, z);
    const h = this.rawHeight(x, z, wx, wz);
    evictOldest(this.heightCache);
    this.heightCache.set(key, h);
    return h;
  }

  /**
   * 花丘抬升：花之森林按世界坐标确定性抬高 1..3 格，其余群系为 0。
   * 只影响地形网格与公开高度，气候（base / height / biomeAt）仍按原始高度计算。
   */
  private flowerLift(wx: number, wz: number, biome: BiomeId): number {
    if (biome !== 'flower_forest') return 0;
    wx = this.planet.wrapBlock(wx);
    wz = this.planet.wrapBlock(wz);
    const n = this.biomeJitter.planetFbm2(wx / 11 + 333, wz / 11 - 77, 2, 2, 0.5, 11);
    if (n <= 0.18) return 0;
    return Math.min(3, 1 + Math.floor((n - 0.18) * 6));
  }

  /** 公开的地形高度（供水面/出生点/实体生成使用，含花丘抬升与海洋深度场，不受树冠影响） */
  surfaceHeight(x: number, z: number): number {
    if (this.isFlat) return FLAT_GROUND;
    x = this.planet.wrapBlock(x);
    z = this.planet.wrapBlock(z);
    return Math.min(H - 2, this.base(x, z).height + this.flowerLift(x, z, this.biomeAt(x, z)));
  }

  private base(x: number, z: number): ColumnBase {
    // 超平坦世界：整张地图都是平原，地表固定在 FLAT_GROUND，不受气候 / 海洋影响。
    if (this.isFlat) {
      return { height: FLAT_GROUND, biome: 'plains', temperature: 0.5, humidity: 0.5 };
    }
    x = this.planet.wrapBlock(x);
    z = this.planet.wrapBlock(z);
    const key = columnKey(x, z);
    const cached = this.baseCache.get(key);
    if (cached) return cached;

    const height = this.height(x, z);
    // 深邃之海：海洋深度场——只作用于海平面以下的列，把海沟区海床平滑压向 y≈9。
    // biome 判定、柱状填充与公开高度读的都是这里的最终 seabed；气候场（温度 / 湿度）不受影响。
    let seabed = height;
    if (height < SEA_LEVEL) {
      const d = clamp(0.5 + this.oceanDepth.planetFbm2(x / 190 + 41, z / 190 - 63, 3, 2, 0.5, 190) * 1.2, 0, 1);
      const trench = smoothstep(0.58, 0.82, d);
      seabed = Math.max(4, Math.round(lerp(height, 9, trench)));
    }
    let temperature = clamp(0.5 + this.temperature.planetFbm2(x / 300 + 17, z / 300 - 29, 3, 2, 0.5, 300) * 1.15, 0, 1);
    temperature = this.planet.temperature(temperature, x, z);
    const humidity = clamp(0.5 + this.humidity.planetFbm2(x / 240 - 71, z / 240 + 13, 3, 2, 0.5, 240) * 1.15, 0, 1);
    // 抖动边界，避免群系分界出现笔直线
    const jitter = this.biomeJitter.planet2(x / 22, z / 22, 22) * 0.06;
    const t = clamp(temperature + jitter, 0, 1);
    const m = clamp(humidity + jitter, 0, 1);
    const alt = smoothstep(46, 60, seabed);

    // 11 → 19 群系扩展「抢占台账」：既有 11 条谓词与相对顺序一字不改，新规则只插在其间。
    // 级联穷举，新群系必然从旧群系取走格子；优先从宽泛兜底域（forest / plains）细分。
    // | 新规则          | 原本落到 | 理由                                                       |
    // | snowy_tundra    | taiga    | 寒冷干燥低地本应是苔原；taiga 保留中湿低温格                  |
    // | snowy_taiga     | taiga    | 最冷且较湿的格改为积雪针叶林；taiga 保留 0.20 ≤ t < 0.30       |
    // | jungle          | forest   | t>0.68 且 m≥0.62 是湿热阔叶林，原 forest 兜底过宽             |
    // | bamboo_grove    | forest   | cherry 湿度带以上（m>0.70）的暖区，cherry 谓词不变且优先      |
    // | mushroom_grove  | forest   | m>0.70 的温和高地；低海拔高湿仍归 swamp（ swamp 规则在前）    |
    // | dark_forest     | forest   | cherry 带之外的中温高湿林；cherry 谓词不变且优先              |
    // | birch_forest    | plains   | m∈(0.45,0.56] 的温和格从 plains 细化                           |
    // | flower_forest   | plains   | 温和中湿低地细分，旧谓词不动                                  |
    // | glacier        | 最冷域    | t<0.08 且高于海平面 +6：只从 alpine / snowy_tundra / snowy_taiga 取格 |
    //   1.6.1-alpha.1 极寒内容：条件刻意收窄，避免扰动既有群系坐标断言。
    // | wasteland    | plains   | 温带极干格（t 0.35~0.68 且 m<0.24）本应是荒原：域内只有 plains 兜底 |
    // | dead_forest  | plains   | 温带中干格（m 0.24~0.42）：插在 flower_forest 之后，重叠带 0.38~0.42 由花之森林优先 |
    // | salt_flat    | plains   | 近海平面干盆地（h∈(SEA+1, SEA+4] 且 m<0.2）：不碰 beach（h≤SEA+1）与 swamp（m>0.62） |
    //   1.6.5 荒芜的大陆：三条谓词都插在级联尾部的 plains 兜底域，既有 27 条谓词一字不改。

    let biome: BiomeId;
    // 热带风光：棕榈岛滩（抢占 beach 的暖岸格，旧 beach 谓词不动；height >= SEA_LEVEL 保证不抢浅海珊瑚礁格）
    if (height >= SEA_LEVEL && height <= SEA_LEVEL + 1 && t > 0.66) biome = 'palm_beach';
    else if (height < SEA_LEVEL) biome = 'ocean';
    else if (height <= SEA_LEVEL + 1) biome = 'beach';
    // 沼泽：高湿（m>0.62）中温（0.3~0.62）低平（海拔 +8 内）
    else if (m > 0.62 && t >= 0.3 && t <= 0.62 && height <= SEA_LEVEL + 8) biome = 'swamp';
    // 热带风光：红树林湿地（抢占 jungle 的最暖低洼格，旧 jungle 谓词不动）
    else if (t > 0.68 && m > 0.62 && height <= SEA_LEVEL + 4) biome = 'mangrove';
    // 山地之王：雪峰（抢占 alpine 的极冷山巅格；旧 alpine 谓词一字不改，新规则插在其前）
    else if (height >= 58 && t < 0.35) biome = 'snowpeak';
    // 遥远的地平线：远山脊（抢占 alpine 的极高暖脊格；旧 alpine 谓词一字不改，条件收窄保留充足 alpine）
    else if (alt > 0.74 && t >= 0.45) biome = 'distant_ridge';
    else if (alt > 0.55 || (t < 0.2 && height > 50)) biome = 'alpine';
    // 1.6.1-alpha.1 极寒：冰川（抢占最冷域，条件收窄）
    else if (t < 0.08 && height > SEA_LEVEL + 6) biome = 'glacier';
    // 新：寒冷干燥低地苔原（抢占 taiga 的干燥低温格）
    else if (t < 0.3 && m < 0.4 && height <= SEA_LEVEL + 12) biome = 'snowy_tundra';
    // 新：最冷且较湿的积雪针叶林（抢占 taiga 的最冷格）
    else if (t < 0.2 && m >= 0.4 && height <= 50) biome = 'snowy_taiga';
    else if (t < 0.3) biome = 'taiga';
    // 恶地：比沙漠更热更干
    // 热带风光：火山岛（抢占 mesa / desert 的极端热端格，旧谓词不动）
    else if (t > 0.82 && m < 0.5) biome = 'volcano';
    else if (t > 0.68 && m < 0.28) biome = 'mesa';
    else if (t > 0.68 && m < 0.45) biome = 'desert';
    // 樱花林：温和至暖 + 高湿度区，优先于高湿群系（湿度阈值靠末端增宽，稀有度归因）
    else if (m >= 0.6 && m < 0.7 && t >= 0.4 && t <= 0.68) biome = 'cherry';
    // 新：湿热阔叶林（原 forest 兜底过宽）
    else if (t > 0.68 && m >= 0.62 && m < 0.78) biome = 'jungle';
    // 新：cherry 湿度带以上的暖区竹林
    else if (t > 0.6 && t <= 0.68 && m > 0.7 && height <= SEA_LEVEL + 16) biome = 'bamboo_grove';
    // 新：m>0.70 的温和高地真菌林；低海拔高湿仍归 swamp
    else if (t >= 0.3 && t <= 0.6 && m > 0.7 && height <= SEA_LEVEL + 20) biome = 'mushroom_grove';
    // 新：cherry 带之外的中温高湿暗林
    else if (t >= 0.3 && t <= 0.55 && m > 0.56 && m <= 0.7 && height <= SEA_LEVEL + 24) biome = 'dark_forest';
    // 新：温和中湿的低地花海（从 plains 兜底域细分；m ≤ 0.45 不与 birch_forest 重叠）
    else if (t >= 0.35 && t <= 0.55 && m > 0.38 && m <= 0.45 && height <= SEA_LEVEL + 18) biome = 'flower_forest';
    // 新：m∈(0.45,0.56] 的温和格从 plains 细化
    else if (t >= 0.3 && t <= 0.55 && m > 0.45 && m <= 0.56 && height <= SEA_LEVEL + 24) biome = 'birch_forest';
    // 热带草原：暖且湿度中等（0.45~0.62）
    else if (t > 0.6 && m >= 0.45 && m < 0.62) biome = 'savanna';
    else if (m > 0.56) biome = 'forest';
    // 荒芜的大陆：三条谓词全部只从 plains 兜底域取格（域内与 forest / savanna / birch / flower 均不重叠）
    else if (height > SEA_LEVEL + 1 && height <= SEA_LEVEL + 4 && m < 0.2 && t >= 0.35) biome = 'salt_flat';
    else if (t >= 0.35 && t <= 0.68 && m < 0.24) biome = 'wasteland';
    else if (t >= 0.3 && t <= 0.55 && m > 0.24 && m <= 0.42 && height <= SEA_LEVEL + 24) biome = 'dead_forest';
    // 1.6.6 沙漠与绿洲：oasis 沙漠里的湿谷——暖且高湿（t>0.55 且 m>0.5）+ 列哈希 <0.08 的「绿洲岛」，
    // 只从 plains 兜底域取格，避免全图泛化。
    else if (t > 0.55 && m > 0.5 && this.hash2i(x, z, 0x0a51) < 0.08) biome = 'oasis';
    else biome = 'plains';

    // 深邃之海：海洋内部分层细化（1.6.2-alpha.1）。
    // 刻意不进上面的抢占级联——泛化 ocean 落格之后只改写 ocean 格，其余群系零扰动：
    // | frozen_ocean | 最冷海域（t<0.14）：海面浮冰成片、砾石海床，与冰川海岸衔接 |
    // | deep_ocean   | 深度场压出的海沟（h≤18）：黑暗深海                        |
    // | coral_reef   | 暖浅海（t>0.66 且海平面下 8 格内）                        |
    // | kelp_forest  | 温带中湿海域（m>0.62）                                   |
    if (biome === 'ocean') {
      if (t < 0.14) biome = 'frozen_ocean';
      else if (seabed <= 18) biome = 'deep_ocean';
      // 遥远的地平线：礁屿群岛——最浅（海平面下 1~2 格）的暖海独立成礁屿浅滩
      else if (SEA_LEVEL - seabed <= 2 && t > 0.55) biome = 'skerry';
      else if (t > 0.66 && SEA_LEVEL - seabed <= 8) biome = 'coral_reef';
      else if (m > 0.62) biome = 'kelp_forest';
    }

    // 沙漠与绿洲（1.6.6）：desert_dunes 极热沙海——刻意不进上面的抢占级联（与海洋分层同口径）：
    // 泛化 desert 落格之后，只把 desert 窗口里按列哈希 <0.06 抽出的干燥端改写为沙丘，
    // 其余群系零扰动。desert 仍是 94%，dunes 是 desert 的 6% 子集（旧 11 条谓词文本逐字保留）。
    if (biome === 'desert' && this.hash2i(x, z, 0x0d33) < 0.06) biome = 'desert_dunes';

    // 1.6.12 行星式内容更新：4 个星象群系——与海洋细分 / 沙丘同口径，级联后按列哈希改写，
    // 既有 39 群系谓词一字不改；hash2i 自带回绕（planet.wrapBlock），行星接缝两侧恒一致。
    // | aurora_tundra  | snowy_tundra | 高纬变体（12%）：永冻土 + 极光晶簇荧光            |
    // | starlit_meadow | plains       | 温和带荧光花海（4.5%），落格窗与 flower/birch 不重叠 |
    // | meteor_wastes  | plains       | 旱地陨击遗迹（1.2%，避开近海低地）                |
    // | star_reef      | coral_reef   | 暖浅海荧光礁（16%）                              |
    if (biome === 'snowy_tundra' && this.hash2i(x, z, 0x5f41) < 0.12) biome = 'aurora_tundra';
    else if (biome === 'plains' && t >= 0.3 && t <= 0.62 && m >= 0.35 && m <= 0.6 && this.hash2i(x, z, 0x5f42) < 0.045)
      biome = 'starlit_meadow';
    else if (biome === 'plains' && height > SEA_LEVEL + 2 && t >= 0.3 && m < 0.35 && this.hash2i(x, z, 0x5f43) < 0.012)
      biome = 'meteor_wastes';
    else if (biome === 'coral_reef' && this.hash2i(x, z, 0x5f44) < 0.16) biome = 'star_reef';

    // 1.6.13 溶洞更新：2 个喀斯特群系——与行星式 / 海洋细分同口径，级联后按列哈希改写，
    // 既有 43 群系谓词一字不改；hash2i 自带回绕（planet.wrapBlock），行星接缝两侧恒一致。
    // | karst_peak   | plains | 高地石灰岩峰丛（3.5%）：石灰岩 / 钙华层理 + 溶洞晶簇 |
    // | karst_spring | forest | 溶蚀泉谷（4%）：草地覆石灰岩层理，洞穴植物最密    |
    if (biome === 'plains' && height > SEA_LEVEL + 3 && this.hash2i(x, z, 0x6a41) < 0.035) biome = 'karst_peak';
    else if (biome === 'forest' && height > SEA_LEVEL + 1 && this.hash2i(x, z, 0x6a42) < 0.04) biome = 'karst_spring';

    // 1.7.0 大陆高地：只改写大陆核心内的陆地，海洋细化与旧 30 群系级联均保持原样。
    // 阈值同时看实际高度与构造场，避免普通孤山被误判为大陆，也避免高原被脊线噪声切碎。
    const continental = this.continentalField(x, z);
    if (continental.mask > 0.45 && seabed > SEA_LEVEL + 3) {
      if (seabed >= 112 || (continental.ridge > 0.16 && seabed > 90)) biome = 'cloud_peaks';
      else if (seabed >= 76 && (continental.plateau > 0.1 || seabed >= 96)) biome = 'continental_plateau';
      else if (seabed <= 92 && m > 0.32) biome = 'continental_forest';
    }

    // 岛屿更新（B2/B3）：仅 classic-v3-islands 版本生效，旧档在此完全跳过（逐位哈希不变）。
    // 用 warped 坐标采样岛场，岸线被域扭曲打散、避免正圆；大陆板块内不生成岛。
    // 关键顺序：此处位于 oceanDepth 海沟场之后，礁盘目标高度直接覆盖沟底海床——
    // 否则岛会浮在海沟上方或被海沟压平。群系改写与海洋细分同口径（级联结束后只改写海洋/海岸格）。
    if (this.islandsEnabled && continental.mask < 0.02) {
      // 出生点保护用未扭曲坐标复核：warped 位移最多 ±warp 格，不能把岛拽进保护圈。
      const spawnDistance = this.planet.enabled ? this.planet.spawnDistance(x, z) : Math.hypot(x, z);
      if (spawnDistance >= ISLAND_SPAWN_GUARD) {
        const [wx, wz] = this.warped(x, z);
        const island = islandFieldAt(this.seed, wx, wz, this.planet);
        if (island && island.r <= 1.6) {
          const islandBed = this.islandSeabed(island, x, z);
          if (islandBed !== null) seabed = islandBed;
          if (island.kind === 'atoll' && island.r <= 1.1) {
            const marineish =
              biome === 'ocean' ||
              biome === 'beach' ||
              biome === 'palm_beach' ||
              biome === 'skerry' ||
              MARINE_BIOMES.includes(biome);
            if (marineish) biome = 'atoll';
          }
        }
      }
    }

    const info: ColumnBase = { height: seabed, biome, temperature, humidity, continental: continental.mask };
    evictOldest(this.baseCache);
    this.baseCache.set(key, info);
    return info;
  }

  biomeAt(x: number, z: number): BiomeId {
    return this.base(x, z).biome;
  }

  private slopeAt(x: number, z: number): number {
    if (this.isFlat) return 0;
    const d = 2;
    const hx = this.height(x + d, z) - this.height(x - d, z);
    const hz = this.height(x, z + d) - this.height(x, z - d);
    return clamp(Math.hypot(hx, hz) / (2 * d * 1.4), 0, 1);
  }

  /** 供 CraftAPI / 调试使用的完整列信息（height 取抬升后的地面，其余字段来自气候 base） */
  columnInfo(x: number, z: number): ColumnInfo {
    x = this.planet.wrapBlock(x);
    z = this.planet.wrapBlock(z);
    const b = this.base(x, z);
    return { x, z, ...b, height: this.surfaceHeight(x, z), slope: this.slopeAt(x, z) };
  }

  // ---------- 区块生成 ----------

  generateChunk(cx: number, cz: number, data: Uint16Array): void {
    const ctx = this.buildContext(cx, cz);
    for (const stage of this.stageNames) this.runStage(stage, ctx, data);
    // P4-G：薄雪层在全部阶段（含结构）之后追加，只落在仍然空着的合法地表
    this.stageSnowLayer(ctx, data);
  }

  private runStage(stage: TerrainStage, ctx: GenContext, data: Uint16Array): void {
    const runner = this.stageRunners.get(stage);
    if (!runner) return; // 该世界类型跳过此阶段（如超平坦不生成矿脉 / 树木 / 结构）
    runner.call(this, ctx, data);
  }

  /** 一次算出 (16+2×PAD)² 列的地形信息；坡度由高度网格差分，避免逐列重算高度 */
  private buildContext(cx: number, cz: number): GenContext {
    cx = this.planet.wrapChunk(cx);
    cz = this.planet.wrapChunk(cz);
    const x0 = cx * CS;
    const z0 = cz * CS;
    const cols: ColumnInfo[] = new Array(GRID * GRID);
    const heights = new Int16Array(GRID * GRID);
    for (let gz = 0; gz < GRID; gz++) {
      for (let gx = 0; gx < GRID; gx++) {
        const wx = x0 + gx - PAD;
        const wz = z0 + gz - PAD;
        const b = this.base(wx, wz);
        const k = gz * GRID + gx;
        // 花丘抬升先写回 heights（供坡度差分），再写回 cols（供各生成阶段取地面）
        const lift = this.flowerLift(wx, wz, b.biome);
        heights[k] = Math.min(H - 2, b.height + lift);
        cols[k] = { x: wx, z: wz, ...b, height: heights[k], slope: 0 };
      }
    }
    for (let gz = 0; gz < GRID; gz++) {
      for (let gx = 0; gx < GRID; gx++) {
        const k = gz * GRID + gx;
        const hx = heights[gz * GRID + Math.min(GRID - 1, gx + 1)] - heights[gz * GRID + Math.max(0, gx - 1)];
        const hz = heights[Math.min(GRID - 1, gz + 1) * GRID + gx] - heights[Math.max(0, gz - 1) * GRID + gx];
        cols[k].slope = clamp(Math.hypot(hx, hz) / (2 * 1.4), 0, 1);
      }
    }
    return {
      cx,
      cz,
      x0,
      z0,
      cols,
      idx: (x: number, y: number, z: number) => (y * CS + z) * CS + x,
      at: (lx: number, lz: number) => cols[(lz + PAD) * GRID + lx + PAD],
      groundAt: (wx: number, wz: number) => {
        const gx = wx - x0 + PAD;
        const gz = wz - z0 + PAD;
        if (gx >= 0 && gx < GRID && gz >= 0 && gz < GRID) return heights[gz * GRID + gx];
        return Math.min(H - 2, this.base(wx, wz).height + this.flowerLift(wx, wz, this.biomeAt(wx, wz)));
      },
      structureColumns: new Set<number>(),
    };
  }

  // ---------- 阶段 1（超平坦）：固定地层 ----------

  /**
   * 超平坦地层：基岩 → 2 层泥土 → 草方块。
   * 不生成水、洞穴、矿脉、树木与结构；地表装饰见 stageFlatDecorate。
   */
  private stageFlatColumns(ctx: GenContext, data: Uint16Array): void {
    const I = this.ids;
    const { idx } = ctx;
    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        data[idx(lx, 0, lz)] = I.bedrock;
        for (let y = 1; y < FLAT_GROUND; y++) data[idx(lx, y, lz)] = I.dirt;
        data[idx(lx, FLAT_GROUND, lz)] = I.grass;
      }
    }
  }

  /** 超平坦地表装饰：只铺草 / 花 / 偶发南瓜，不触发任何水生或洞穴分支。 */
  private stageFlatDecorate(ctx: GenContext, data: Uint16Array): void {
    const I = this.ids;
    const { x0, z0, idx } = ctx;
    const profile = this.profiles.plains;
    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        if (data[idx(lx, FLAT_GROUND, lz)] !== profile.surface) continue;
        if (data[idx(lx, FLAT_GROUND + 1, lz)] !== 0) continue;
        const wx = x0 + lx;
        const wz = z0 + lz;
        const r = this.hash2i(wx, wz, 0x51ed);
        // 超平坦以草丛为主、极少量野花 / 南瓜：默认 0.3% 的列有装饰。
        // 直接复用 plains 的花卉权重会铺成花海，不像“平整地皮”。
        if (r < 0.003 && profile.plantTotal > 0) {
          const pick = this.hash2i(wx, wz, 0x51ee);
          if (pick < 0.8 && I.tallGrass) {
            data[idx(lx, FLAT_GROUND + 1, lz)] = I.tallGrass;
          } else {
            let acc = 0;
            const flowerPick = this.hash2i(wx, wz, 0x51ef) * profile.plantTotal;
            for (const pl of profile.plants) {
              acc += pl.weight;
              if (flowerPick >= acc) continue;
              data[idx(lx, FLAT_GROUND + 1, lz)] = pl.id;
              break;
            }
          }
        }
      }
    }
  }
  // ---------- 阶段 1：地形柱 + 水 + 洞穴 ----------

  private stageColumns(ctx: GenContext, data: Uint16Array): void {
    const I = this.ids;
    const { x0, z0, at } = ctx;
    const layer = CS * CS;
    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        const c = at(lx, lz);
        const h = c.height;
        const wx = x0 + lx;
        const wz = z0 + lz;
        // 洞穴噪声的 XZ 域坐标只依赖列：提到 y 循环外，避免逐格重复除法
        const caveX = wx / 26;
        const caveZ = wz / 26;
        const cave2X = wx / 16 + 50;
        const cave2Z = wz / 16 - 30;
        const profile = this.profiles[c.biome];
        // sandy：沙质海床 / 沙漠地表，陡坡不露石头。deep_ocean 计入，
        // 让海沟沟壁保持海沟石 / 深海泥材质而不是普通石头。
        const sandy =
          c.biome === 'ocean' ||
          c.biome === 'beach' ||
          c.biome === 'desert' ||
          c.biome === 'deep_ocean' ||
          c.biome === 'skerry';
        const snowy = c.biome === 'alpine' || c.biome === 'snowpeak' || c.biome === 'cloud_peaks';
        const steep = c.slope > 0.58;

        // 陡坡露石只作用于非沙质 / 非雪线群系（与旧行为一致）
        let filler = profile.filler;
        let top = profile.surface;
        if (steep && !sandy && !snowy) {
          filler = I.stone;
          top = I.stone;
        }
        // 浅水海床铺黏土：只在海平面下 3 格内的浅滩，深水保持各自海床材质。
        // 深邃之海起海洋群系共享这条浅滩规则（clayChance 由各群系配置表给值）。
        const marine = c.biome === 'ocean' || MARINE_BIOMES.includes(c.biome) || c.biome === 'atoll';
        if (
          marine &&
          profile.clayChance > 0 &&
          SEA_LEVEL - h <= 3 &&
          this.hash2i(wx, wz, 0x0c1a) < profile.clayChance
        ) {
          top = I.clay;
        }
        // 珊瑚礁浅滩贝砂贴面：与浅滩黏土同路径，走配置表
        if (
          marine &&
          profile.shallowPatchChance > 0 &&
          SEA_LEVEL - h <= 3 &&
          this.hash2i(wx, wz, 0x5be1) < profile.shallowPatchChance
        ) {
          top = profile.shallowPatchId;
        }
        // 荒芜的大陆：内陆风蚀地表贴面（荒原的灰沙斑块）。同一条 shallowPatch 配置，
        // 非海洋群系只在海平面以上的列生效，避免抢浅滩路径的语义
        if (
          !marine &&
          profile.shallowPatchChance > 0 &&
          h > SEA_LEVEL &&
          this.hash2i(wx, wz, 0x5be1) < profile.shallowPatchChance
        ) {
          top = profile.shallowPatchId;
        }

        const strata = profile.strataIds;
        // wobble 只依赖列坐标，是列常量：提到 y 循环外，避免每格重复做整数哈希
        const strataWobble = strata.length > 0 ? this.hash2i(wx, wz, 0x7c19) * 1.5 : 0;
        const colBase = lz * CS + lx;
        for (let y = 0, di = colBase; y <= h; y++, di += layer) {
          let id: number;
          if (y === 0) {
            id = I.bedrock;
          } else if (y < h) {
            // 层状地貌（恶地）：按深度循环彩色陶瓦；其余群系保持「石头 + 3 层 filler」
            if (strata.length > 0) {
              id = strata[Math.floor((h - y) / 1.6 + strataWobble) % strata.length];
            } else {
              id = y < h - 3 ? I.stone : filler;
            }
            const cover = h - y;
            const minCover = 5;
            // 洞穴随「距地表深度」渐隐；水下地层完全不挖，
            // 否则会形成被海水压住的空气袋（玩家游过突然能呼吸、渲染出现水下空洞）
            const fade = h >= SEA_LEVEL ? smoothstep(minCover, minCover + 5, cover) : 0;
            if (fade > 0 && y > 3 && cover > 3) {
              // 两个判据的阈值都 ≤ 1.1：噪声输出 ∈ [-1,1]，阈值 ≥ 1 时该判据必不成立，
              // 直接跳过对应噪声求值（结果与原「先算两个再比较」逐位一致）。
              const tunnelLimit = lerp(1.1, 0.905, fade);
              const caveLimit = lerp(1.1, 0.6, fade);
              let carved = false;
              if (tunnelLimit < 1) {
                const n1 = this.cave.planet3(caveX, y / 11, caveZ, 26);
                if (1 - Math.abs(n1) > tunnelLimit) carved = true;
              }
              if (!carved && caveLimit < 1) {
                const n2 = this.cave2.planet3(cave2X, y / 13, cave2Z, 16);
                if (n2 > caveLimit) carved = true;
              }
              if (carved) id = 0;
            }
          } else {
            id = top;
          }
          data[di] = id;
        }

        if (this.terrainMode === 'density' && h >= SEA_LEVEL) {
          this.applyDensityTerrain(ctx, data, lx, lz, c, wx, wz, top);
        }

        if (h < SEA_LEVEL) {
          for (let y = h + 1, di = (h + 1) * layer + colBase; y <= SEA_LEVEL; y++, di += layer) {
            data[di] = I.water;
          }
        }
      }
    }
  }

  /**
   * 3D 密度场地形（v1.7 引入，v1.6.7「焕然一新」优化形态与洞穴连通性）。
   *
   * 设计约束（与 test/3d-experiments 的既有契约一致，改动不得破坏）：
   * - 保留 h 顶面作为树木 / 花草的稳定落脚点，h+1 / h+2 必须留空；
   * - 只在地表结壳以下挖三维洞穴，避免把地表挖成悬空薄片；
   * - 陡坡在 h+3 以上堆岩檐 / 岩桥，平地偶发浮空岩块，轮廓不再受高度场限制。
   *
   * v1.6.7 优化要点：
   * - 洞穴由「阈值透镜空腔」改为「脊线场（1-|fbm|）连通隧道」，加厚结壳，
   *   地下空腔连成可穿行的网络而非孤立气泡；
   * - 岩檐厚度取整由 floor 改 round，顶面随坡高连续起伏，去掉半格突变；
   * - 浮岛厚度与岛心强度正相关（岛心厚、岛缘薄），形成纺锤 / 倒锥轮廓，
   *   而非等宽方柱。
   */
  private applyDensityTerrain(
    ctx: GenContext,
    data: Uint16Array,
    lx: number,
    lz: number,
    c: ColumnInfo,
    wx: number,
    wz: number,
    top: number,
  ): void {
    const I = this.ids;
    const h = c.height;
    const idx = ctx.idx;

    // 1) 三维洞穴：脊线场（1-|fbm|）在噪声过零处形成连续管状隧道，
    //    替代旧的离散透镜空腔；用第二组噪声做扰动，管壁起伏而不再笔直。
    //    加厚地表结壳（陆地 DENSITY.crustLand / 海床 crustOcean），
    //    避免把地表挖成悬空薄片或被海水压出空气袋。
    const crust = h < SEA_LEVEL ? DENSITY.crustOcean : DENSITY.crustLand;
    const caveBottom = h - crust;
    for (let y = Math.max(4, h - 20); y < caveBottom; y++) {
      // ridge 在 fbm 过零处接近 1，天然连成管状网络；warp 打破规则性
      const ridge =
        1 - Math.abs(this.densityA.fbm3(wx / DENSITY.caveScaleXZ, y / DENSITY.caveScaleY, wz / DENSITY.caveScaleXZ, 2));
      const warp = this.densityB.noise3(wx / 7.5 + y * 0.07, y / 5, wz / 7.5 - y * 0.05);
      if (ridge + warp * 0.16 > 1 - DENSITY.caveThreshold) data[idx(lx, y, lz)] = 0;
    }

    // 2) 陡坡岩檐：坡度越大，向上方堆出的岩体越厚；顶面铺草，形成可站立的岩台。
    //    round 替代 floor，让厚度随坡度 / 噪声连续起伏，去掉半格突变台阶。
    if (c.slope > DENSITY.ledgeSlope && h < H - 18) {
      const hill = smoothstep(DENSITY.ledgeSlope, 0.58, c.slope);
      const broad = this.densityA.fbm3(wx / 15 + 70, (h + 5) / 11, wz / 15 - 30, 2);
      const detail = this.densityB.noise3(wx / 9, (h + 3) / 7, wz / 9);
      const extra = Math.max(0, Math.round((broad * 0.6 + detail * 0.4 + 0.24) * 7 * hill));
      const topY = Math.min(H - 2, h + extra);
      for (let y = h + 3; y <= topY; y++) {
        data[idx(lx, y, lz)] = y === topY ? top : I.stone;
      }
    }

    // 3) 浮空岩块：平地上方偶发的小岛，顶面铺草；概率低，避免遮天蔽日。
    //    v1.6.7：厚度与岛心强度（island 超出阈值的幅度）正相关——岛心厚、
    //    岛缘薄，整体呈纺锤 / 倒锥轮廓，而非等宽方柱。
    if (h > SEA_LEVEL + 5) {
      const island = this.densityA.fbm3(wx / 27 + 140, (h + 16) / 19, wz / 27 - 90, 3);
      if (island > DENSITY.islandThreshold) {
        const core = island - DENSITY.islandThreshold; // 0~ 越大越靠近岛心
        const lift = 5 + Math.floor(core * 18);
        const detail = this.densityB.noise3(wx / 8, (h + lift) / 6, wz / 8);
        const thick = 1 + Math.round(core * 6 + detail * 1.2 + 0.5);
        const baseY = Math.min(H - 4, h + lift);
        const topY = Math.min(H - 2, baseY + Math.max(1, thick));
        for (let y = baseY; y <= topY; y++) {
          data[idx(lx, y, lz)] = y === topY ? top : I.stone;
        }
      }
    }
  }

  // ---------- 阶段 2：矿脉 ----------

  private stageOres(ctx: GenContext, data: Uint16Array): void {
    const I = this.ids;
    const veins: VeinSpec[] = [
      { id: I.coal, min: 6, max: 52, count: 16, size: 7, salt: 0x11a },
      { id: I.iron, min: 6, max: 40, count: 10, size: 6, salt: 0x22b },
      { id: I.gold, min: 5, max: 26, count: 5, size: 5, salt: 0x33c },
      { id: I.diamond, min: 4, max: 16, count: 2, size: 4, salt: 0x44d },
      // 深层偶发萤石晶洞，给地下一点自发光
      { id: I.glowstone, min: 8, max: 24, count: 2, size: 3, salt: 0x55e },
      // v1.4.0：铜 / 红石 / 青金石 / 花岗岩随深度分布，绿宝石只在高山
      { id: I.copper, min: 8, max: 50, count: 10, size: 7, salt: 0x66f },
      { id: I.redstone, min: 5, max: 22, count: 6, size: 5, salt: 0x77a },
      { id: I.lapis, min: 6, max: 32, count: 4, size: 5, salt: 0x88b },
      { id: I.emerald, min: 8, max: 42, count: 6, size: 4, salt: 0x99c, biome: 'alpine' },
      // 大陆云峰也产绿宝石；独立矿脉序列，不改旧高山矿脉的随机数。
      { id: I.emerald, min: 8, max: 42, count: 4, size: 4, salt: 0x1a7c, biome: 'cloud_peaks' },
      { id: I.granite, min: 5, max: 44, count: 8, size: 8, salt: 0xaad },
      // 矿产扩充：银偏中深层、锡偏浅中层，均受 oreRichness 统一控制
      { id: I.silver, min: 6, max: 30, count: 6, size: 5, salt: 0xbbe },
      { id: I.tin, min: 10, max: 46, count: 9, size: 7, salt: 0xccd },
      // 铜矿工艺：孔雀石偏中浅层、与铜脉同层伴生，直接掉粗铜
      { id: I.malachite, min: 8, max: 44, count: 7, size: 6, salt: 0xdde },
      // 溶洞更新：方解石矿脉只在喀斯特群系，独立序列不改旧矿脉随机数
      { id: I.calciteOre, min: 8, max: 42, count: 9, size: 6, salt: 0xee1, biome: 'karst_peak' },
      { id: I.calciteOre, min: 8, max: 42, count: 9, size: 6, salt: 0xee2, biome: 'karst_spring' },
    ];
    for (const v of veins) {
      if (v.id === 0) continue; // 自定义注册表缺少该方块时静默跳过
      const count = Math.round(v.count * this.opt.oreRichness);
      for (let i = 0; i < count; i++) {
        const rng = mulberry32(this.hashInt(ctx.cx, ctx.cz, v.salt, i));
        const lx = 1 + ((rng() * (CS - 2)) | 0);
        const lz = 1 + ((rng() * (CS - 2)) | 0);
        const wx = ctx.x0 + lx;
        const wz = ctx.z0 + lz;
        if (v.biome && this.biomeAt(wx, wz) !== v.biome) continue;
        // 用本区块中心的地形高度限制矿脉深度，避免穿出海床
        const h = this.height(wx, wz);
        const maxY = Math.min(v.max, h - 5);
        if (maxY < v.min) continue;
        let px = lx;
        let py = v.min + ((rng() * (maxY - v.min + 1)) | 0);
        let pz = lz;
        for (let k = 0; k < v.size; k++) {
          if (px < 0 || px >= CS || pz < 0 || pz >= CS || py < 1 || py >= H) break;
          // 限定群系的矿脉逐格校验，避免矿脉跨过群系边界（绿宝石不跑到山脚）
          if (!v.biome || this.biomeAt(ctx.x0 + px, ctx.z0 + pz) === v.biome) {
            const j = ctx.idx(px, py, pz);
            // 恶地用彩色陶瓦代替石头，允许煤 / 铁等替换底部的陶瓦层（废弃矿井效果）；
            // 喀斯特群系地下被石灰岩 / 钙华 / 滴石 / 暗河石层理占满，同样允许矿脉替换岩层
            const top = data[j];
            const colBiome = ctx.at(px, pz).biome;
            const karst = colBiome === 'karst_peak' || colBiome === 'karst_spring';
            const writable =
              top === I.stone ||
              (colBiome === 'mesa' && top !== 0 && top !== I.bedrock) ||
              (karst && top !== 0 && top !== I.bedrock && top !== I.water);
            if (writable) data[j] = v.id;
          }
          px += ((rng() * 3) | 0) - 1;
          py += ((rng() * 3) | 0) - 1;
          pz += ((rng() * 3) | 0) - 1;
        }
      }
    }
  }

  /**
   * 地下晶洞（矿产扩充）：球形空腔 + 内壁镶嵌紫水晶 + 中心萤石照明。
   * 作为矿脉阶段的附属结构，不新增 TERRAIN_STAGES 阶段、不动静态结构三件套契约。
   * 完全区块局部：中心限制在本区块内，半径不超过 3，跨区块边界不参与，
   * 因而无需邻块扫描且天然满足「生成顺序无关」。只替换石头，不碰地表 / 水 / 基岩。
   */
  private stageGeodes(ctx: GenContext, data: Uint16Array): void {
    const I = this.ids;
    if (!I.amethyst || !I.glowstone || this.opt.oreRichness <= 0) return;
    // 逐区块判定：约 12% 的区块藏一座晶洞，保持地下探索的稀有感
    if (this.hash2i(ctx.cx, ctx.cz, 0xd3e) >= 0.12) return;
    const rng = mulberry32(this.hashInt(ctx.cx, ctx.cz, 0xd4f, 0));
    // 球心固定在区块中部（≥4、≤11），半径 3，保证整个球在 [1,14] 内不跨界
    const cxl = 4 + ((rng() * 8) | 0);
    const czl = 4 + ((rng() * 8) | 0);
    const cy = 10 + ((rng() * 17) | 0); // 10~26 的地下深度
    const R = 3;
    const minY = Math.max(4, cy - R);
    const maxY = Math.min(H - 2, cy + R);
    // 第一遍：统计可替换石头数；不足则整座跳过，避免晶洞落在洞穴里只剩零星几格
    let stoneCount = 0;
    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let dz = -R; dz <= R; dz++) {
        for (let dx = -R; dx <= R; dx++) {
          if (dx * dx + dy * dy + dz * dz > R * R) continue;
          const lx = cxl + dx,
            lz = czl + dz;
          if (lx < 1 || lx >= CS - 1 || lz < 1 || lz >= CS - 1) continue;
          if (data[ctx.idx(lx, y, lz)] === I.stone) stoneCount++;
        }
      }
    }
    // 中心必须是实心石头，否则第二遍的萤石光源会被跳过，违背「中心照明」契约
    if (stoneCount < 24 || data[ctx.idx(cxl, cy, czl)] !== I.stone) return;
    // 第二遍：外壳一圈紫水晶，内部掏空成晶洞；中心放萤石提供光源
    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let dz = -R; dz <= R; dz++) {
        for (let dx = -R; dx <= R; dx++) {
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > R * R) continue;
          const lx = cxl + dx;
          const lz = czl + dz;
          if (lx < 1 || lx >= CS - 1 || lz < 1 || lz >= CS - 1) continue;
          const j = ctx.idx(lx, y, lz);
          if (data[j] !== I.stone) continue; // 只吃石头，保留洞穴 / 水 / 其他矿脉
          if (d2 >= (R - 1) * (R - 1)) data[j] = I.amethyst;
          else if (d2 === 0) data[j] = I.glowstone;
          else data[j] = 0;
        }
      }
    }
  }

  // ---------- 阶段 3：跨区块树木 ----------

  private stageTrees(ctx: GenContext, data: Uint16Array): void {
    const I = this.ids;
    const { x0, z0, idx, groundAt } = ctx;
    // 多扫一个格子：邻区块中心的树冠可能伸进本区块
    const gx0 = Math.floor((x0 - PAD - TREE_CELL) / TREE_CELL);
    const gx1 = Math.floor((x0 + CS + PAD) / TREE_CELL);
    const gz0 = Math.floor((z0 - PAD - TREE_CELL) / TREE_CELL);
    const gz1 = Math.floor((z0 + CS + PAD) / TREE_CELL);
    const logOf = (s: TreeSpecies) =>
      s === 'birch'
        ? I.birchLog
        : s === 'spruce'
          ? I.spruceLog
          : s === 'acacia'
            ? I.acaciaLog
            : s === 'cherry'
              ? I.cherryLog
              : s === 'palm'
                ? I.palmLog
                : s === 'mangrove'
                  ? I.mangroveLog
                  : s === 'dead'
                    ? I.deadLog
                    : s === 'oasis_palm'
                      ? I.oasisPalm
                      : I.log;
    const leafOf = (s: TreeSpecies) =>
      s === 'birch'
        ? I.birchLeaves
        : s === 'spruce'
          ? I.spruceLeaves
          : s === 'acacia'
            ? I.acaciaLeaves
            : s === 'cherry'
              ? I.cherryLeaves
              : s === 'palm'
                ? I.palmLeaves
                : s === 'mangrove'
                  ? I.mangroveLeaves
                  : s === 'dead'
                    ? I.deadLeaves
                    : s === 'oasis_palm'
                      ? I.oasisPalm
                      : I.leaves;

    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const hgx = this.planet.wrapGrid(gx, TREE_CELL);
        const hgz = this.planet.wrapGrid(gz, TREE_CELL);
        const rDen = this.hash2i(hgx, hgz, 0x7a1c);
        const rJx = this.hash2i(hgx, hgz, 0x1b33);
        const rJz = this.hash2i(hgx, hgz, 0x2c47);
        const wx = gx * TREE_CELL + 1 + ((rJx * (TREE_CELL - 2)) | 0);
        const wz = gz * TREE_CELL + 1 + ((rJz * (TREE_CELL - 2)) | 0);
        const cwx = this.planet.wrapBlock(wx);
        const cwz = this.planet.wrapBlock(wz);
        const b = this.base(cwx, cwz);
        const density = this.opt.treeDensity[b.biome] ?? 0;
        if (density <= 0 || rDen > density) continue;
        if (b.height <= SEA_LEVEL || b.height + 14 >= H) continue;
        if (this.slopeAt(cwx, cwz) > 0.45) continue;

        const species = this.pickTreeSpecies(b.biome, this.hash2i(hgx, hgz, 0x2f61));
        if (!species) continue;

        // 同一棵树在任何区块里都用同一随机序列，保证跨区块裁剪结果一致
        const rng = mulberry32((Math.imul(cwx, 73856093) ^ Math.imul(cwz, 19349663) ^ this.seed) | 0);
        const shape = buildTree(species, rng);
        const baseY = groundAt(wx, wz) + 1;
        let maxDy = 0;
        for (const blk of shape) if (blk.dy > maxDy) maxDy = blk.dy;
        if (baseY + maxDy >= H) continue;

        for (const blk of shape) {
          const bx = wx + blk.dx;
          const bz = wz + blk.dz;
          const lx = bx - x0;
          const lz = bz - z0;
          const yy = baseY + blk.dy;
          if (lx < 0 || lx >= CS || lz < 0 || lz >= CS || yy < 1 || yy >= H) continue;
          if (blk.kind === 'log') {
            data[idx(lx, yy, lz)] = logOf(species);
            continue;
          }
          // 树冠不覆盖地形、不覆盖其他树干；只写入空气
          if (yy <= groundAt(bx, bz)) continue;
          const j = idx(lx, yy, lz);
          if (data[j] === 0) data[j] = leafOf(species);
        }
      }
    }
  }

  /** 按群系权重选择树种；该群系没有配置树种时返回 null */
  private pickTreeSpecies(biome: BiomeId, r: number): TreeSpecies | null {
    const p = this.profiles[biome];
    if (p.treeTotal <= 0 || p.trees.length === 0) return null;
    let acc = 0;
    for (const t of p.trees) {
      acc += t.weight;
      if (r < acc) return t.species;
    }
    return p.trees[p.trees.length - 1].species;
  }

  // ---------- 阶段 4：地表装饰（按群系配置表） ----------

  private stageDecorate(ctx: GenContext, data: Uint16Array): void {
    const I = this.ids;
    const { x0, z0, at, idx, groundAt } = ctx;
    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        const c = at(lx, lz);
        const h = c.height;
        if (h + 1 >= H) continue;
        const profile = this.profiles[c.biome];
        const wx = x0 + lx;
        const wz = z0 + lz;

        // 地下弱光植物：深处空气洞穴里成片生长，给地下一点生气（不占用地表装饰）
        if (profile.caveChance > 0 && h > SEA_LEVEL + 6 && this.hash2i(wx, wz, 0xcafe) < profile.caveChance) {
          const span = h - 8;
          if (span > 1) {
            // 一列最多试 4 个深度，命中洞穴空洞就停；避免依赖单个采样点而几乎不生成
            for (let attempt = 0; attempt < 4; attempt++) {
              const y = 4 + ((this.hash2i(wx, wz, 0xcb01 + attempt) * span) | 0);
              if (y < 2 || y >= h - 3) continue;
              const j = idx(lx, y, lz);
              if (data[j] !== 0 || data[idx(lx, y - 1, lz)] === 0) continue;
              let acc = 0;
              const rc = this.hash2i(wx, wz, 0xcb00);
              for (const pl of profile.cavePlants) {
                acc += pl.weight;
                if (rc >= acc) continue;
                data[j] = pl.id;
                break;
              }
              break;
            }
          }
        }

        // 洞顶悬挂植物（钟乳石 / 滴藤）：空气格上方有实心支撑才落格，独立于地面洞穴植物
        if (profile.ceilingPlantTotal > 0 && h > SEA_LEVEL + 6 && this.hash2i(wx, wz, 0xce11) < profile.caveChance) {
          const span = h - 8;
          if (span > 1) {
            for (let attempt = 0; attempt < 4; attempt++) {
              const y = 5 + ((this.hash2i(wx, wz, 0xce21 + attempt) * span) | 0);
              if (y < 3 || y >= h - 3) continue;
              const j = idx(lx, y, lz);
              const above = idx(lx, y + 1, lz);
              if (data[j] !== 0 || data[above] === 0 || data[above] === I.water) continue;
              let acc = 0;
              const rc = this.hash2i(wx, wz, 0xce10);
              for (const pl of profile.ceilingPlants) {
                acc += pl.weight;
                if (rc >= acc) continue;
                data[j] = pl.id;
                break;
              }
              break;
            }
          }
        }

        // 水下装饰：海草 / 海带长在海床上，浅水水面铺睡莲
        if (h < SEA_LEVEL) {
          // 珊瑚礁：海底撒珊瑚块小簇（1~2 层，颜色由列哈希挑）；先于水生植物落格
          if (
            profile.coralPatchChance > 0 &&
            this.hash2i(wx, wz, 0xc04a) < profile.coralPatchChance &&
            data[idx(lx, h + 1, lz)] === I.water
          ) {
            const cid = profile.coralPatchIds[(this.hash2i(wx, wz, 0xc04b) * profile.coralPatchIds.length) | 0];
            if (cid) {
              data[idx(lx, h + 1, lz)] = cid;
              if (this.hash2i(wx, wz, 0xc04c) < 0.4 && h + 2 < SEA_LEVEL && data[idx(lx, h + 2, lz)] === I.water) {
                data[idx(lx, h + 2, lz)] = cid;
              }
            }
          }
          // 冰冻海洋：海面浮冰——低频噪声铺成片，内部混霜冰、边缘退化成薄冰，冰下保持水体
          if (c.biome === 'frozen_ocean' && I.ice) {
            const floeN = this.floe.planetFbm2(wx / 64 + 11, wz / 64 - 7, 2, 2, 0.5, 64);
            const surf = idx(lx, SEA_LEVEL, lz);
            if (floeN > 0.12 && data[surf] === I.water) {
              if (floeN > 0.2) {
                const frost = I.frostIce || I.ice;
                data[surf] = this.hash2i(wx, wz, 0x0f10) < 0.35 ? frost : I.ice;
              } else if (I.thinIce) {
                data[surf] = I.thinIce;
              }
            }
          }
          if (
            profile.waterPlantTotal > 0 &&
            profile.waterPlantChance > 0 &&
            data[idx(lx, h + 1, lz)] === I.water &&
            this.hash2i(wx, wz, 0x0cea) < profile.waterPlantChance
          ) {
            let acc = 0;
            const r = this.hash2i(wx, wz, 0x0ceb);
            for (const pl of profile.waterPlants) {
              acc += pl.weight;
              if (r >= acc) continue;
              if (pl.id === I.kelp) {
                // 海带成列向上生长，最多长到水面
                const n = 2 + ((this.hash2i(wx, wz, 0x0cec) * 4) | 0);
                for (let k = 0; k < n; k++) {
                  const y = h + 1 + k;
                  if (y > SEA_LEVEL) break;
                  const j = idx(lx, y, lz);
                  if (data[j] !== I.water) break;
                  data[j] = pl.id;
                }
              } else {
                data[idx(lx, h + 1, lz)] = pl.id;
              }
              break;
            }
          }
          if (
            profile.lilyChance > 0 &&
            SEA_LEVEL - h <= 3 &&
            profile.floaterTotal > 0 &&
            this.hash2i(wx, wz, 0x1a7e) < profile.lilyChance &&
            SEA_LEVEL + 1 < H &&
            data[idx(lx, SEA_LEVEL + 1, lz)] === 0
          ) {
            let acc = 0;
            const rf = this.hash2i(wx, wz, 0x1a7f);
            for (const fl of profile.floaters) {
              acc += fl.weight;
              if (rf >= acc) continue;
              if (fl.id) data[idx(lx, SEA_LEVEL + 1, lz)] = fl.id;
              break;
            }
          }
          continue;
        }

        // 顶面必须是本群系配置的地表方块：陡坡露石 / 雪线不会被花草覆盖
        if (data[idx(lx, h, lz)] !== profile.surface) continue;
        if (data[idx(lx, h + 1, lz)] !== 0) continue;

        // 花之森林签名花：花丘顶部显式种下簇花，抬升 3 必种、抬升 2 按哈希概率种。
        // 同一花丘至少一朵；上述空气检查保证不会覆盖树干或树叶。
        if (c.biome === 'flower_forest') {
          const lift = this.flowerLift(wx, wz, c.biome);
          if (lift >= 2 && h + 1 < H && (lift >= 3 || this.hash2i(wx, wz, 0xb100) < 0.6)) {
            data[idx(lx, h + 1, lz)] = I.bloom_cluster;
            continue;
          }
        }

        // 甘蔗：紧邻水面的浅岸（含与水面同高的沙滩），1~2 格高
        if (
          profile.caneChance > 0 &&
          h >= SEA_LEVEL &&
          h <= SEA_LEVEL + 3 &&
          this.hash2i(wx, wz, 0x6a1e) < profile.caneChance &&
          this.nearWater(wx, wz, h, groundAt)
        ) {
          const n = this.hash2i(wx, wz, 0x6a1f) < 0.5 ? 2 : 1;
          for (let k = 0; k < n && h + 1 + k < H; k++) {
            const j = idx(lx, h + 1 + k, lz);
            if (data[j] !== 0) break;
            data[j] = I.cane;
          }
          continue;
        }

        if (h <= SEA_LEVEL) continue;

        // 沙漠仙人掌：成列 1~3 格
        if (profile.cactusChance > 0 && c.slope <= 0.35 && this.hash2i(wx, wz, 0xcac7) < profile.cactusChance) {
          const n = 1 + ((this.hash2i(wx, wz, 0xcac8) * 3) | 0);
          for (let k = 0; k < n && h + 1 + k < H; k++) {
            const j = idx(lx, h + 1 + k, lz);
            if (data[j] !== 0) break;
            data[j] = I.cactus;
          }
          continue;
        }

        // 南瓜：草甸 / 森林地表的稀有野生成丛，也是南瓜藤生长机制的种子来源
        if (profile.pumpkinChance > 0 && c.slope <= 0.4 && this.hash2i(wx, wz, 0x9c3d) < profile.pumpkinChance) {
          data[idx(lx, h + 1, lz)] = I.pumpkin;
          continue;
        }

        // 花圃：以网格点为圆心成片生成花卉，同片以同一花色为主，观感更像花海
        if (profile.flowerBedTotal > 0 && c.slope <= 0.5) {
          const bed = this.bedPlantAt(wx, wz, profile);
          if (bed) {
            data[idx(lx, h + 1, lz)] = bed;
            continue;
          }
        }

        if (c.slope > 0.5) continue;
        if (profile.plantTotal <= 0) continue;
        const r = this.hash2i(wx, wz, 0x51ed);
        let acc = 0;
        for (const pl of profile.plants) {
          acc += pl.weight;
          if (r < acc) {
            data[idx(lx, h + 1, lz)] = pl.id;
            break;
          }
        }
      }
    }
  }

  /**
   * P4-G 薄雪层：在全部生成阶段之后追加一层 1/8 高的 snow_layer。
   *
   * 判定（全部为确定性输入，不使用任何随机数）：
   * - 群系属于 SNOW_COVER_BIOMES（寒冷气候）；
   * - 列在海平面以上、且上方两格之一未被占用（h+1 为空）；
   * - 地表不是冰雪家族 / 水（已有整块雪被的列不再加薄壳，既有雪原表现不变）；
   * - 不在结构足迹内（避免屋内地板 / 屋顶被盖薄雪，也避免结构削高后留悬空层）。
   *
   * 放在阶段末尾而非装饰里，是为了让结构整平 / 清除后的最终地表决定薄雪落点。
   */
  private stageSnowLayer(ctx: GenContext, data: Uint16Array): void {
    const I = this.ids;
    const layerId = I.snowLayer;
    if (!layerId) return;
    const { at, idx } = ctx;
    const frozenTop = new Set<number>([I.water, I.snowBlock, I.ice, I.frostIce, I.thinIce, I.packedIce, I.blueIce]);
    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        if (ctx.structureColumns.has(lz * CS + lx)) continue;
        const c = at(lx, lz);
        if (!SNOW_COVER_BIOMES.includes(c.biome)) continue;
        const h = c.height;
        if (h < SEA_LEVEL || h + 1 >= H) continue;
        const top = data[idx(lx, h, lz)];
        if (top === 0 || frozenTop.has(top)) continue;
        if (data[idx(lx, h + 1, lz)] !== 0) continue;
        data[idx(lx, h + 1, lz)] = layerId;
      }
    }
  }

  /** 标记结构足迹列（只标记落在本区块的部分），供薄雪层跳过 */
  private markFootprint(ctx: GenContext, wx: number, wz: number, width: number, depth: number): void {
    const { x0, z0 } = ctx;
    for (let dz = 0; dz < depth; dz++) {
      for (let dx = 0; dx < width; dx++) {
        const lx = wx + dx - x0;
        const lz = wz + dz - z0;
        if (lx >= 0 && lx < CS && lz >= 0 && lz < CS) ctx.structureColumns.add(lz * CS + lx);
      }
    }
  }

  /**
   * 花圃取样：检查本列附近的候选花圃中心，返回命中的花卉 id（0 表示不在花圃内）。
   * 中心与花色全部由世界坐标哈希决定，区块生成顺序不影响结果。
   */
  private bedPlantAt(wx: number, wz: number, profile: ResolvedProfile): number {
    const r = profile.flowerBedRadius;
    if (r <= 0) return 0;
    const gx0 = Math.floor((wx - r) / FLOWER_CELL);
    const gx1 = Math.floor((wx + r) / FLOWER_CELL);
    const gz0 = Math.floor((wz - r) / FLOWER_CELL);
    const gz1 = Math.floor((wz + r) / FLOWER_CELL);
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const hgx = this.planet.wrapGrid(gx, FLOWER_CELL);
        const hgz = this.planet.wrapGrid(gz, FLOWER_CELL);
        if (this.hash2i(hgx, hgz, 0x7b0c) >= profile.flowerBedChance) continue;
        const cx = hgx * FLOWER_CELL + 1 + ((this.hash2i(hgx, hgz, 0x7b0d) * (FLOWER_CELL - 2)) | 0);
        const cz = hgz * FLOWER_CELL + 1 + ((this.hash2i(hgx, hgz, 0x7b0e) * (FLOWER_CELL - 2)) | 0);
        const dx = this.planet.blockDelta(wx, cx);
        const dz = this.planet.blockDelta(wz, cz);
        const d = Math.max(Math.abs(dx), Math.abs(dz));
        if (d > r) continue;
        // 边缘稀疏：花圃轮廓不是方块，边缘按概率留白
        if (d === r && this.hash2i(wx, wz, 0x7b0f) < 0.45) continue;
        // 18% 的植株换成另一花色，避免整片颜色过于机械
        const mixed = this.hash2i(wx, wz, 0x7b10) < 0.18;
        const pick = (mixed ? this.hash2i(wx, wz, 0x7b11) : this.hash2i(hgx, hgz, 0x7b12)) * profile.flowerBedTotal;
        let acc = 0;
        for (const pl of profile.flowerBedPlants) {
          acc += pl.weight;
          if (pick >= acc) continue;
          if (pl.id) return pl.id;
          return 0;
        }
        return profile.flowerBedPlants[profile.flowerBedPlants.length - 1].id;
      }
    }
    return 0;
  }

  /** 四邻中是否有比自己更低的水面（甘蔗只长在临水浅岸） */
  private nearWater(wx: number, wz: number, height: number, groundAt: (wx: number, wz: number) => number): boolean {
    return (
      groundAt(wx + 1, wz) < height ||
      groundAt(wx - 1, wz) < height ||
      groundAt(wx, wz + 1) < height ||
      groundAt(wx, wz - 1) < height
    );
  }

  // ---------- 阶段 5：静态结构（世界网格哈希 + 跨区块裁剪） ----------

  private stageStructures(ctx: GenContext, data: Uint16Array): void {
    const { x0, z0, idx } = ctx;
    for (let ki = 0; ki < STRUCTURE_KINDS.length; ki++) {
      const kind = STRUCTURE_KINDS[ki];
      const cell = STRUCTURE_CELL[kind];
      const salt = STRUCTURE_SALT[kind];
      const depth = STRUCTURE_DEPTH[kind];
      // 多扫相邻的候选格：原点在邻格的结构也可能伸进本区块
      const gx0 = Math.floor((x0 - cell) / cell);
      const gx1 = Math.floor((x0 + CS + cell) / cell);
      const gz0 = Math.floor((z0 - cell) / cell);
      const gz1 = Math.floor((z0 + CS + cell) / cell);
      for (let gz = gz0; gz <= gz1; gz++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const hgx = this.planet.wrapGrid(gx, cell);
          const hgz = this.planet.wrapGrid(gz, cell);
          if (this.hash2i(hgx, hgz, salt) >= STRUCTURE_CHANCE[kind]) continue;
          const wx = gx * cell + 1 + ((this.hash2i(hgx, hgz, salt + 1) * (cell - 2)) | 0);
          const wz = gz * cell + 1 + ((this.hash2i(hgx, hgz, salt + 2) * (cell - 2)) | 0);
          // 深邃之海：沉船 / 海底遗迹走独立的水下放置路径（不掏空、不整平、覆盖水体）
          if (kind === 'shipwreck' || kind === 'ocean_ruins') {
            this.placeUnderwaterStructure(kind, wx, wz, ctx, data);
            continue;
          }
          // 动态海洋：灯塔 / 栈桥走独立岛屿放置路径（灯塔立岛心高地、栈桥架海面上，
          // 不套用整平地基路径）；仅在 v3 群岛版本启用，旧档不会生成。
          if (ISLAND_STRUCTURE_KINDS.includes(kind as (typeof ISLAND_STRUCTURE_KINDS)[number])) {
            if (this.islandsEnabled) {
              this.placeIslandStructure(kind as (typeof ISLAND_STRUCTURE_KINDS)[number], wx, wz, ctx, data);
            }
            continue;
          }
          const originBiome = this.biomeAt(wx, wz);
          if (originBiome === 'ocean' || originBiome === 'beach') continue;
          // v1.6.5 草原生态：列于 STRUCTURE_BIOMES 的结构只在指定群系出现
          const allowedBiomes = STRUCTURE_BIOMES[kind];
          if (allowedBiomes && !allowedBiomes.includes(originBiome)) continue;
          const originHeight = this.height(wx, wz);
          if (
            kind === 'village_house' ||
            kind === 'tropical_ruin' ||
            kind === 'wasteland_ruin' ||
            kind === 'bronze_ruin' ||
            kind === 'starlight_ruin'
          ) {
            if (originHeight <= SEA_LEVEL || this.slopeAt(wx, wz) > 0.35) continue;
          } else if (originHeight - depth < 5) {
            continue;
          }
          const palette =
            kind === 'village_house' || kind === 'haystack' || kind === 'abandoned_barn' || kind === 'ranch_paddock'
              ? paletteFor(originBiome)
              : kind === 'tropical_ruin'
                ? TROPIC_RUIN_PALETTE
                : kind === 'wasteland_ruin'
                  ? WASTELAND_RUIN_PALETTE
                  : kind === 'bronze_ruin'
                    ? BRONZE_RUIN_PALETTE
                    : kind === 'starlight_ruin'
                      ? STARLIGHT_RUIN_PALETTE
                      : kind === 'karst_cavern'
                        ? KARST_CAVERN_PALETTE
                        : kind === 'lava_chamber'
                          ? LAVA_CHAMBER_PALETTE
                          : kind === 'mineshaft'
                            ? MINE_PALETTE
                            : DUNGEON_PALETTE;
          const shape = buildStructure(kind, palette);
          const baseY = originHeight - depth;
          // 群系 / 出生点按整座结构判定一次：逐格跳过会让跨区块结构在群系边界
          // 上只写半座，接缝两侧同一座结构不一致。
          let unsuitable = false;
          for (let dz = 0; dz < shape.depth && !unsuitable; dz++) {
            for (let dx = 0; dx < shape.width; dx++) {
              const bx = wx + dx;
              const bz = wz + dz;
              const b = this.biomeAt(bx, bz);
              if (
                b === 'ocean' ||
                b === 'beach' ||
                (kind === 'village_house' && this.planet.spawnDistance(bx, bz) <= 16)
              ) {
                unsuitable = true;
                break;
              }
            }
          }
          if (unsuitable) continue;
          this.markFootprint(ctx, wx, wz, shape.width, shape.depth);

          if (
            kind === 'village_house' ||
            kind === 'tropical_ruin' ||
            kind === 'wasteland_ruin' ||
            kind === 'bronze_ruin' ||
            kind === 'starlight_ruin'
          ) {
            // 按原点高度整平地基：低处补地板下的实心，高处削到基面 -1
            this.flattenFootprint(ctx, data, shape, wx, wz, baseY, this.ids[palette.floor]);
          } else {
            // 地下结构先掏空包围盒（基岩 y=0 不动），否则墙会被地形吞掉
            for (let dz = 0; dz < shape.depth; dz++) {
              for (let dx = 0; dx < shape.width; dx++) {
                const lx = wx + dx - x0;
                const lz = wz + dz - z0;
                if (lx < 0 || lx >= CS || lz < 0 || lz >= CS) continue;
                for (let y = Math.max(1, baseY); y < Math.min(H, baseY + shape.height); y++) {
                  data[idx(lx, y, lz)] = 0;
                }
              }
            }
          }

          // 模板形状固定：所有区块对同一 (gx,gz) 写同一份方块，跨区块接缝自然一致
          this.writeTemplate(ctx, data, shape, wx, wz, baseY);
          // P5-4：结构箱锚点在既有放置流程末端写入（不改布局、跨区块裁剪与模板同款）
          this.placeStructureChest(kind, wx, wz, baseY, ctx, data);
        }
      }
    }

    // 村庄簇：独立网格（VILLAGE.cell），候选格内的整村布局由 villageLayout 派生
    {
      const cell = VILLAGE.cell;
      const gx0 = Math.floor((x0 - cell) / cell);
      const gx1 = Math.floor((x0 + CS + cell) / cell);
      const gz0 = Math.floor((z0 - cell) / cell);
      const gz1 = Math.floor((z0 + CS + cell) / cell);
      for (let gz = gz0; gz <= gz1; gz++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const layout = this.villageAt(gx, gz);
          if (layout) this.placeVillage(layout, ctx, data);
        }
      }
    }
  }

  /** 按 baseY 整平模板占地：低处补地板下的实心，高处削到基面以下（跨区块裁剪） */
  private flattenFootprint(
    ctx: GenContext,
    data: Uint16Array,
    shape: StructureTemplate,
    wx: number,
    wz: number,
    baseY: number,
    floor: number,
  ): void {
    const { x0, z0, idx, groundAt } = ctx;
    for (let dz = 0; dz < shape.depth; dz++) {
      for (let dx = 0; dx < shape.width; dx++) {
        const bx = wx + dx;
        const bz = wz + dz;
        const lx = bx - x0;
        const lz = bz - z0;
        if (lx < 0 || lx >= CS || lz < 0 || lz >= CS) continue;
        const ground = groundAt(bx, bz);
        if (ground < baseY) {
          for (let y = ground + 1; y <= baseY; y++) data[idx(lx, y, lz)] = floor;
        } else {
          for (let y = baseY + 1; y <= ground; y++) data[idx(lx, y, lz)] = 0;
        }
      }
    }
  }

  /** 把模板方块写入区块（跨区块裁剪；同一 (wx,wz,baseY) 永远写同一份方块） */
  private writeTemplate(
    ctx: GenContext,
    data: Uint16Array,
    shape: StructureTemplate,
    wx: number,
    wz: number,
    baseY: number,
  ): void {
    const { x0, z0, idx } = ctx;
    for (const blk of shape.blocks) {
      const lx = wx + blk.dx - x0;
      const lz = wz + blk.dz - z0;
      const y = baseY + blk.dy;
      if (lx < 0 || lx >= CS || lz < 0 || lz >= CS || y < 1 || y >= H) continue;
      const blockId = this.ids[blk.block];
      if (!blockId) continue;
      data[idx(lx, y, lz)] = blockId;
    }
  }

  /**
   * P5-4：把结构箱锚点写成箱子方块（无锚点的种类直接跳过）。
   * 只加一格、不动模板布局；裁剪规则与 writeTemplate 一致，保证跨区块接缝相同。
   */
  private placeStructureChest(
    kind: StructureKind,
    wx: number,
    wz: number,
    baseY: number,
    ctx: GenContext,
    data: Uint16Array,
  ): void {
    const anchor = structureChestAnchor(kind);
    if (!anchor) return;
    const chestId = this.ids.chest;
    if (!chestId) return;
    const lx = wx + anchor.dx - ctx.x0;
    const lz = wz + anchor.dz - ctx.z0;
    const y = baseY + anchor.dy;
    if (lx < 0 || lx >= CS || lz < 0 || lz >= CS || y < 1 || y >= H) return;
    data[ctx.idx(lx, y, lz)] = chestId;
  }

  /**
   * P5-4：查询世界坐标是否为本生成器放置的结构箱锚点（供初始战利品池路由）。
   *
   * 调用方以「该格确实是箱子且没有玩家编辑」为前提——那个前提已经蕴含结构确实落地，
   * 因此这里不重复做群系 / 坡度 / 海床等放置合法性判定，只做几何匹配，避免第二份判定漂移。
   * 遍历顺序与 STRUCTURE_KINDS 一致：不同结构的锚点重叠时，后生成的种类覆盖先者，
   * 与 stageStructures 的写入顺序保持一致。
   */
  structureChestKindAt(x: number, y: number, z: number): StructureLootKind | null {
    let found: StructureLootKind | null = null;
    for (const kind of STRUCTURE_KINDS) {
      const anchor = structureChestAnchor(kind);
      if (!anchor) continue;
      if (this.structureAnchorMatches(kind, anchor, x, y, z)) found = kind as StructureLootKind;
    }
    return found;
  }

  /** 锚点匹配：候选格反推 + 原点哈希复算 + baseY 复算 */
  private structureAnchorMatches(
    kind: StructureKind,
    anchor: { dx: number; dy: number; dz: number },
    x: number,
    y: number,
    z: number,
  ): boolean {
    const cell = STRUCTURE_CELL[kind];
    const salt = STRUCTURE_SALT[kind];
    // wx ∈ [gx*cell+1, gx*cell+cell-2]，锚点世界坐标再 +dx，反解候选格区间
    const gx0 = Math.floor((x - anchor.dx - (cell - 2)) / cell);
    const gx1 = Math.floor((x - anchor.dx - 1) / cell);
    const gz0 = Math.floor((z - anchor.dz - (cell - 2)) / cell);
    const gz1 = Math.floor((z - anchor.dz - 1) / cell);
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const hgx = this.planet.wrapGrid(gx, cell);
        const hgz = this.planet.wrapGrid(gz, cell);
        if (this.hash2i(hgx, hgz, salt) >= STRUCTURE_CHANCE[kind]) continue;
        const wx = gx * cell + 1 + ((this.hash2i(hgx, hgz, salt + 1) * (cell - 2)) | 0);
        const wz = gz * cell + 1 + ((this.hash2i(hgx, hgz, salt + 2) * (cell - 2)) | 0);
        if (wx + anchor.dx !== x || wz + anchor.dz !== z) continue;
        if (this.structureChestBaseY(kind, wx, wz) + anchor.dy !== y) continue;
        return true;
      }
    }
    return false;
  }

  /** 与放置路径同口径的基面高度：水下看海床，其余看地表减深度 */
  private structureChestBaseY(kind: StructureKind, wx: number, wz: number): number {
    if (kind === 'shipwreck' || kind === 'ocean_ruins') {
      const seabed = this.base(wx, wz).height;
      return Math.max(2, kind === 'shipwreck' ? seabed - 1 : seabed);
    }
    return this.height(wx, wz) - STRUCTURE_DEPTH[kind];
  }

  /**
   * 候选格 (gx,gz) 是否成村；成村则返回布局（结果带缓存）。
   * 整村一次性判定：群系 / 坡度 / 出生点任一不满足则整村不生成，避免跨区块只写半村。
   * 实体侧（村民生成）与 Worker 区块生成都走这里，保证两边看到同一批村庄。
   */
  villageAt(gx: number, gz: number): VillageLayout | null {
    if (this.isFlat) return null;
    // 行星世界把结构网格坐标归一化到规范格，接缝两侧共用同一份村庄布局；
    // 经典世界 wrapGrid 是恒等映射，行为与主线一致。
    const canonicalGx = this.planet.wrapGrid(gx, VILLAGE.cell);
    const canonicalGz = this.planet.wrapGrid(gz, VILLAGE.cell);
    const key = columnKey(canonicalGx, canonicalGz);
    let layout: VillageLayout | null | undefined = this.villageCache.get(key);
    if (layout === undefined) {
      layout = this.resolveVillage(canonicalGx, canonicalGz);
      evictOldest(this.villageCache);
      this.villageCache.set(key, layout);
    }
    if (!layout) return null;
    const dx = (gx - canonicalGx) * VILLAGE.cell;
    const dz = (gz - canonicalGz) * VILLAGE.cell;
    if (dx === 0 && dz === 0) return layout;
    return {
      ...layout,
      radius: layout.radius ?? 0,
      cx: layout.cx + dx,
      cz: layout.cz + dz,
      houses: layout.houses.map((house) => ({ ...house, x: house.x + dx, z: house.z + dz })),
      lamps: layout.lamps.map((lamp) => ({ x: lamp.x + dx, z: lamp.z + dz })),
      stations: layout.stations.map((station) => ({ ...station, x: station.x + dx, z: station.z + dz })),
    };
  }

  private resolveVillage(gx: number, gz: number): VillageLayout | null {
    gx = this.planet.wrapGrid(gx, VILLAGE.cell);
    gz = this.planet.wrapGrid(gz, VILLAGE.cell);
    if (villageHash(this.seed, gx, gz, VILLAGE.salt) >= VILLAGE.chance) return null;
    const layout = villageLayout(gx, gz, this.seed);
    if (this.planet.spawnDistance(layout.cx, layout.cz) <= VILLAGE.spawnClear) return null;
    const centerBiome = this.biomeAt(layout.cx, layout.cz);
    if (centerBiome === 'ocean' || centerBiome === 'beach') return null;
    if (this.surfaceHeight(layout.cx, layout.cz) <= SEA_LEVEL) return null;
    if (this.slopeAt(layout.cx, layout.cz) > VILLAGE.maxSlope) return null;
    // 房屋占地逐列判定（与 house 结构同口径：整座不跨 ocean / beach）
    for (const slot of layout.houses) {
      const w = slot.rot % 2 === 0 ? 9 : 6;
      const d = slot.rot % 2 === 0 ? 6 : 9;
      for (let dz = 0; dz < d; dz++) {
        for (let dx = 0; dx < w; dx++) {
          const b = this.biomeAt(slot.x + dx, slot.z + dz);
          if (b === 'ocean' || b === 'beach') return null;
        }
      }
    }
    // 村界圆内抽样（步长 2）：村道 / 村民活动范围不落水
    for (let dz = -layout.radius; dz <= layout.radius; dz += 2) {
      for (let dx = -layout.radius; dx <= layout.radius; dx += 2) {
        if (dx * dx + dz * dz > layout.radius * layout.radius) continue;
        const b = this.biomeAt(layout.cx + dx, layout.cz + dz);
        if (b === 'ocean' || b === 'beach') return null;
      }
    }
    // 工作站逐列判定：抽样步长 2 可能漏掉单列水塘，工作站不能落在水里
    for (const station of layout.stations) {
      const b = this.biomeAt(station.x, station.z);
      if (b === 'ocean' || b === 'beach') return null;
    }
    return layout;
  }

  /** 落一座村：广场与小径铺砾石，水井 / 路灯 / 房屋各自整平后写模板 */
  private placeVillage(layout: VillageLayout, ctx: GenContext, data: Uint16Array): void {
    const palette = paletteFor(this.biomeAt(layout.cx, layout.cz));
    const gravel = this.ids.gravel;
    const cobble = this.ids.cobblestone;
    const { x0, z0, idx, groundAt } = ctx;

    // 村道只替换地表方块，不改高度
    const paint = (wx: number, wz: number) => {
      const lx = wx - x0;
      const lz = wz - z0;
      if (lx < 0 || lx >= CS || lz < 0 || lz >= CS) return;
      const g = groundAt(wx, wz);
      if (g < 1 || g >= H || !gravel) return;
      data[idx(lx, g, lz)] = gravel;
    };
    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++) paint(layout.cx + dx, layout.cz + dz);
    }

    const centerOf = (slot: { x: number; z: number; rot: number }) => ({
      x: slot.x + (slot.rot % 2 === 0 ? 4 : 3),
      z: slot.z + (slot.rot % 2 === 0 ? 3 : 4),
    });

    for (const slot of layout.houses) {
      const c = centerOf(slot);
      const steps = Math.max(Math.abs(c.x - layout.cx), Math.abs(c.z - layout.cz));
      for (let i = 0; i <= steps; i++) {
        const t = steps === 0 ? 0 : i / steps;
        paint(Math.round(layout.cx + (c.x - layout.cx) * t), Math.round(layout.cz + (c.z - layout.cz) * t));
      }
    }

    const well = buildWell(palette);
    const wellY = this.surfaceHeight(layout.cx, layout.cz);
    this.markFootprint(ctx, layout.cx - 1, layout.cz - 1, well.width, well.depth);
    this.flattenFootprint(ctx, data, well, layout.cx - 1, layout.cz - 1, wellY, cobble);
    this.writeTemplate(ctx, data, well, layout.cx - 1, layout.cz - 1, wellY);

    const lamp = buildLamp();
    for (const l of layout.lamps) {
      const y = this.surfaceHeight(l.x, l.z);
      this.markFootprint(ctx, l.x, l.z, lamp.width, lamp.depth);
      this.flattenFootprint(ctx, data, lamp, l.x, l.z, y, cobble);
      this.writeTemplate(ctx, data, lamp, l.x, l.z, y);
    }

    // 工作站（1.6.8-alpha.2）：圆石基座 + 职业工作站方块；未知职业跳过（模板为 null）
    for (const station of layout.stations) {
      const shape = buildStation(station.profession);
      if (!shape) continue;
      const y = this.surfaceHeight(station.x, station.z);
      this.markFootprint(ctx, station.x, station.z, shape.width, shape.depth);
      this.flattenFootprint(ctx, data, shape, station.x, station.z, y, cobble);
      this.writeTemplate(ctx, data, shape, station.x, station.z, y);
    }

    for (const slot of layout.houses) {
      const shape = rotateStructure(buildStructure('village_house', palette), slot.rot);
      const c = centerOf(slot);
      const baseY = this.surfaceHeight(c.x, c.z);
      this.markFootprint(ctx, slot.x, slot.z, shape.width, shape.depth);
      this.flattenFootprint(ctx, data, shape, slot.x, slot.z, baseY, this.ids[palette.floor]);
      this.writeTemplate(ctx, data, shape, slot.x, slot.z, baseY);
    }
  }

  /**
   * 水下结构（深邃之海）：沉船 / 海底遗迹。
   * 与陆地结构三件套完全不同的放置语义：
   * - 原点海床必须淹没足够深（SEA_LEVEL - h ≥ 6）且坡度平缓；
   * - 整座脚印逐格校验「仍在水下且是海洋群系」，两侧区块对同一座结构结论一致；
   * - 不掏空包围盒：内部保持水体，模板方块直接覆盖水体落格（浸水遗迹质感）；
   * - 海底遗迹的中央气泡柱从模板顶延伸到海面，只写水格（不顶碎地形与浮冰）。
   */
  private placeUnderwaterStructure(
    kind: 'shipwreck' | 'ocean_ruins',
    wx: number,
    wz: number,
    ctx: GenContext,
    data: Uint16Array,
  ): void {
    const { x0, z0, idx } = ctx;
    const seabed = this.base(wx, wz).height;
    if (seabed < 4 || SEA_LEVEL - seabed < 6) return;
    if (this.slopeAt(wx, wz) > 0.3) return;
    const palette = kind === 'shipwreck' ? SHIPWRECK_PALETTE : OCEAN_RUINS_PALETTE;
    const shape = buildStructure(kind, palette);
    // 沉船半埋：基面下沉一格，龙骨埋进海床；遗迹平铺在海床上
    const baseY = Math.max(2, kind === 'shipwreck' ? seabed - 1 : seabed);
    for (let dz = 0; dz < shape.depth; dz++) {
      for (let dx = 0; dx < shape.width; dx++) {
        const b = this.base(wx + dx, wz + dz);
        const marine = b.biome === 'ocean' || MARINE_BIOMES.includes(b.biome);
        if (!marine || b.height >= SEA_LEVEL - 3) return;
      }
    }
    for (const blk of shape.blocks) {
      const lx = wx + blk.dx - x0;
      const lz = wz + blk.dz - z0;
      const y = baseY + blk.dy;
      if (lx < 0 || lx >= CS || lz < 0 || lz >= CS || y < 1 || y >= H) continue;
      const blockId = this.ids[blk.block];
      if (!blockId) continue;
      data[idx(lx, y, lz)] = blockId;
    }
    // P5-4：水下结构同样在模板写完后挂箱（锚点为舱内空气格，不干扰水体）
    this.placeStructureChest(kind, wx, wz, baseY, ctx, data);
    if (kind === 'ocean_ruins') {
      // 中央供氧柱：模板里已有 baseY+1/+2 两格，这里接到海面下沿
      const colId = this.ids.bubble_column;
      const clx = wx + 4 - x0;
      const clz = wz + 4 - z0;
      if (!colId || clx < 0 || clx >= CS || clz < 0 || clz >= CS) return;
      for (let y = baseY + 3; y < SEA_LEVEL; y++) {
        if (data[idx(clx, y, clz)] === this.ids.water) data[idx(clx, y, clz)] = colId;
      }
    }
  }

  /**
   * 动态海洋：灯塔 / 栈桥的独立放置路径。
   * 灯塔立在岛的最高地面（supportY = 该列地面高度），栈桥架在海平面上方一格且必须临海；
   * 两者都不整平地基——模板形状固定、跨区块对同一 (gx,gz) 写同一份方块，接缝自然一致。
   * 只在 v3 群岛版本（islandsEnabled）经 stageStructures 调到，旧档零影响。
   */
  private placeIslandStructure(
    kind: (typeof ISLAND_STRUCTURE_KINDS)[number],
    wx: number,
    wz: number,
    ctx: GenContext,
    data: Uint16Array,
  ): void {
    const { x0, z0, idx } = ctx;
    const palette = kind === 'lighthouse' ? LIGHTHOUSE_PALETTE : PIER_PALETTE;
    const shape = buildStructure(kind, palette);
    const supportY = this.height(wx, wz);
    // 灯塔要立于露出水面的岛地；栈桥要临海（至少一侧是海平面附近的水）。
    if (kind === 'lighthouse') {
      if (supportY <= SEA_LEVEL || this.slopeAt(wx, wz) > 0.5) return;
      const biome = this.biomeAt(wx, wz);
      const allowed = STRUCTURE_BIOMES.lighthouse;
      if (allowed && !allowed.includes(biome)) return;
    } else {
      const biome = this.biomeAt(wx, wz);
      const allowed = STRUCTURE_BIOMES.pier;
      if (allowed && !allowed.includes(biome)) return;
      // 栈桥原点四周需有水体，避免架在内陆
      let hasWater = false;
      for (const [ox, oz] of [
        [3, 3],
        [3, -3],
        [-3, 3],
        [-3, -3],
      ] as const) {
        if (this.base(wx + ox, wz + oz).height < SEA_LEVEL) {
          hasWater = true;
          break;
        }
      }
      if (!hasWater) return;
    }
    const baseY = islandStructureBaseY(kind, supportY, SEA_LEVEL);
    for (const blk of shape.blocks) {
      const lx = wx + blk.dx - x0;
      const lz = wz + blk.dz - z0;
      const y = baseY + blk.dy;
      if (lx < 0 || lx >= CS || lz < 0 || lz >= CS || y < 1 || y >= H) continue;
      const blockId = this.ids[blk.block];
      if (!blockId) continue;
      data[idx(lx, y, lz)] = blockId;
    }
  }
}
