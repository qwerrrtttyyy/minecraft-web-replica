import type { BlockId } from '../core/types';

/** 方块音效材质（扩展点：新方块可声明自己的音效类别） */
export type SoundMaterial = 'stone' | 'dirt' | 'wood' | 'sand' | 'glass' | 'cloth' | 'liquid' | 'plant';
export type BlockShape = 'cube' | 'cross' | 'slab' | 'candle' | 'layer';

/** 合法形状集合：register 校验用 */
const BLOCK_SHAPES: ReadonlySet<BlockShape> = new Set(['cube', 'cross', 'slab', 'candle', 'layer']);

/** 需要下方实心支撑的形状：失支撑时随之清除 / 掉落（与放置校验同口径） */
export function needsSupport(shape: BlockShape): boolean {
  return shape === 'cross' || shape === 'slab' || shape === 'candle' || shape === 'layer';
}

/**
 * 掉落规则：name 可以是方块名、物品名（'item:apple'），'self' 表示掉落自身。
 * 生存模式破坏方块时按顺序判定概率，可掉落多项。
 */
export interface DropSpec {
  name: string;
  /** 0~1，默认 1 */
  chance?: number;
  /** 数量，默认 1 */
  count?: number;
  /** 最小数量（与 max 搭配时覆盖 count，闭区间） */
  min?: number;
  /** 最大数量（与 min 搭配时覆盖 count，闭区间） */
  max?: number;
  /** 只在夜晚（daylight < 0.3）掉落 */
  nightOnly?: boolean;
  /** 只在指定群系掉落 */
  biome?: string;
}

export interface BlockDefinition {
  id: BlockId;
  /** 程序名（API 注册用，唯一） */
  name: string;
  /** 显示名（HUD） */
  label: string;
  shape: BlockShape;
  /**
   * 十字面植物的可视高度（0~1，默认 1）。
   * 只影响渲染几何：矮花草不再顶满整格，花海层次更自然。
   */
  crossHeight?: number;
  /** 倒挂十字面植物（钟乳石 / 滴藤）：几何从格顶向下悬垂，支撑要求来自上方 */
  hanging?: boolean;
  /** 是否参与碰撞 */
  solid: boolean;
  /** 是否完全遮光（用于面剔除与环境光遮蔽） */
  opaque: boolean;
  /** 非遮光方块是否剔除与自身同材质的相邻面（树叶等，减少内部面） */
  cullSame?: boolean;
  /** 液体：可游泳穿过，不可被准星选中 */
  liquid: boolean;
  /** 水生植物：占据水格，玩家在其中仍视为入水（海草 / 海带） */
  waterPlant?: boolean;
  /** 是否走透明渲染通道（水、玻璃） */
  transparentPass: boolean;
  /** 自发光强度 0~15（走独立高亮通道，夜晚不暗） */
  lightEmission: number;
  /** 硬度：生存模式挖掘耗时 ≈ hardness * 1.1 秒（徒手），Infinity 不可破坏 */
  hardness: number;
  sound: SoundMaterial;
  /** 三个面使用的纹理名（atlas 中注册） */
  tiles: { top: string; bottom: string; side: string };
  /** 生存模式掉落表，缺省掉落自身 */
  drops: DropSpec[];
  /**
   * 群系染色（草 / 叶 / 藤蔓）：图集纹理画成灰度，
   * 区块 shader 按世界坐标噪声乘群系色（chunkManager.injectLight）。
   */
  tint?: boolean;
  /**
   * 季相落叶树（橡树 / 白桦等温带阔叶）：需同时 tint=true。
   * 区块 shader 按季相权重对其树冠上色（春嫩绿 / 秋橙金 / 冬灰白挂雪），
   * 云杉 / 棕榈 / 樱花 / 枯叶不标此标志，保持常青或本色。
   */
  seasonal?: boolean;
  /** 受重力下落（沙子 / 沙砾）：失去支撑时转为下落实体（FallingSystem） */
  falling?: boolean;
  /**
   * 光照直通（等同空气：不遮挡也不衰减天空光 / 方块光）。
   * 用于薄雪层这类「非实心覆盖物」——原版雪片层不降低光照；
   * 缺省 false（透明但会衰减 1 级，如树叶 / 玻璃）。
   */
  lightPass?: boolean;
  /**
   * 雪层层级（1..8，仅 snow_layer 家族，P5-13）。缺省 = 1 层。
   * 渲染几何高度 = layerLevel * SNOW_LAYER.heightStep；8 层 = 整块高，碰撞按实心。
   */
  layerLevel?: number;
  /** 内部变体：从创造面板 / 选择器隐藏（层级变体不直接发给玩家） */
  hidden?: boolean;
  /**
   * 流水等级（1..7，仅 water_flow_1..7 家族；「生存模式更新」v1.6.14）。
   * 缺省 / 0 表示水源（name = water）或非流水方块：水源顶面下沉恒为 0.12，
   * 流水液面随等级递减（等级越小液面越高，水平流幅上限 7 格）。
   */
  fluidLevel?: number;
}

/**
 * 注册入参。两种路径按 `name` 是否含 `:` 分流：
 * - 内置方块（裸名 `stone`）：可显式传 `id`，不传则用注册表自增位；
 * - mod 方块（`<modid>:<name>`）：**禁止传 `id`**，由注册表从 MOD_BLOCK_ID_START 起按调用顺序分配。
 *
 * P4-G「薄雪层」在内置段末位追加 snow_layer（id 380），mod 起点随之顺延到 381。
 */
export type BlockInput = Omit<BlockDefinition, 'id' | 'drops'> & {
  id?: BlockId;
  drops?: DropSpec[];
};

export const AIR: BlockId = 0;

/**
 * mod 方块自动分配的起始 id。
 * 230~255 已被「热带风光」内置方块占满，256~280 为「荒芜的大陆」，
 * 281~290 为「沙漠与绿洲」，291~294 为「草原生态」，295~306 为「山地之王 + 遥远的地平线」
 * （`gneiss` 295 … `skerry_coral` 306），307~314 留给内置插件 `core:sway-plants`
 * （风苇 307 … 风郁金香 314），315~332 为「铜矿工艺与青铜时代」
 * （`exposed_copper` 315 … `malachite_ore` 332），333~348 为「农夫乐事」
 * （`rich_soil` 333 … `cutting_board` 348），349~357 为「原版体验还原工程」
 * （床 349、胡萝卜 / 土豆 / 甜菜两阶段 350~355、西瓜藤与西瓜 356~357），
 * 358 为「绘画台与画」的 `painting_table`，359~364 为「村民职业与工作站」
 * （`farmer_station` 359 … `cartographer_station` 364），365~376 为「动态海洋与更真实的岛屿」
 * （`wet_sand` 365 … `seashell` 376；原清单 `driftwood` 已在热带风光段注册，跳过，由 `seashell` 补齐），
 * 377 为「基础体验还原工程」的箱子 `chest`，378~379 为「附魔台与铁砧」的
 * `enchanting_table` / `anvil` ——「id 只追加」是硬规则，内置段不能后移，
 * 因此 mod 起点顺延到 380（容量 65156）；P4-G 薄雪层占 380、P5-13 雪层家族变体占
 * 381~387（层级编码进 id，见 src/world/snowLayer.ts），顺延到 388（容量 65148）；
 * P7-2 潮涌核心占 388（内置末位追加），P8-A 信标占 389（内置末位追加），mod 起点顺延到 390（容量 65146）；
 * 1.6.12「行星式内容更新」占 390~425（36 块），mod 起点顺延到 426（容量 65110）；
 * 1.6.13「溶洞更新」占 426~457（32 块）；
 * 1.6.14「岩浆湖洞与熔岩喷涌」占 458~465（8 块）；
 * 「生存模式更新」（v1.6.14）流水家族 `water_flow_1..7` 末位追加占 466~472；
 * 「灌木丛与草丛」（v1.6.14）占 473~479（3 灌木 + 4 草丛），
 * mod 起点顺延到 480（容量 65056）。
 */
export const MOD_BLOCK_ID_START = 480;

/** 流水最大水平扩散等级（1..7；水源 fluidLevel=0 保持原 water id） */
export const FLOW_MAX_LEVEL = 7;
/** 流水等级 1 的显式方块 id（L 对应 id = FLOW_WATER_BASE_ID + L - 1 = 466..472） */
export const FLOW_WATER_BASE_ID = 466;

/** 流水等级 L（1..7）的程序名 */
export function flowWaterName(level: number): string {
  return `water_flow_${level}`;
}

/** 流水等级 L（1..7）的方块 id */
export function flowWaterId(level: number): BlockId {
  return (FLOW_WATER_BASE_ID + level - 1) as BlockId;
}
/**
 * 方块 id 上限：区块数据用 `Uint16Array` 存储，全表 0..65535。
 * 真正的扩容天花板是图集（64×64 = 4096 tile，按每方块 3 面算约 1365 种方块），
 * 不是 id 空间。
 */
export const MAX_BLOCK_ID = 65535;

/**
 * mod 方块槽位总数（480~65535，共 65056 个）
 */
export const MOD_BLOCK_ID_CAPACITY = MAX_BLOCK_ID - MOD_BLOCK_ID_START + 1;

/** `<modid>:<name>` 单段字符白名单：小写字母 / 数字 / `_` `.` `-` */
const MOD_SEGMENT_RE = /^[a-z0-9_.-]+$/i;

/**
 * 校验 mod 方块名 `<modid>:<name>`：冒号必须恰好一个，两段都非空且不含非法字符。
 * 名字本身就是唯一键（`byNameGet` 精确匹配），不做前缀补全。
 */
function assertModBlockName(name: string): void {
  const parts = name.split(':');
  if (parts.length !== 2) {
    throw new Error(`非法的 mod 方块名: ${name}（格式 <modid>:<name>，冒号只能出现一次）`);
  }
  const [modId, local] = parts;
  if (!modId) throw new Error(`非法的 mod 方块名: ${name}（modid 段不能为空）`);
  if (!local) throw new Error(`非法的 mod 方块名: ${name}（name 段不能为空）`);
  if (!MOD_SEGMENT_RE.test(modId)) throw new Error(`非法的 mod 方块名: ${name}（modid 段含非法字符）`);
  if (!MOD_SEGMENT_RE.test(local)) throw new Error(`非法的 mod 方块名: ${name}（name 段含非法字符）`);
}

/** 数组快通道的最大 id；更大的自定义 id 回退到 Map，避免稀疏大数组 */
const FAST_ID_LIMIT = 65536;

/**
 * 方块注册表（扩展点：CraftAPI.registerBlock）。
 * 所有 gameplay 与渲染都通过注册表查询方块属性，不硬编码 id。
 */
export class BlockRegistry {
  private byId = new Map<BlockId, BlockDefinition>();
  private byName = new Map<string, BlockDefinition>();
  private nextId = 1;
  /** mod 分配游标（单调递增，见 allocateModId）：id 只增不减，无需每次从 256 重扫 */
  private nextModId = MOD_BLOCK_ID_START;
  /** 稠密 id → 定义：热路径（物理 / 射线 / 网格配置）避免 Map 查找 */
  private byIdArr: (BlockDefinition | undefined)[] = [];
  /** 预计算标志位，isOpaque/isSolid 只读一个字节 */
  private opaqueFlags = new Uint8Array(64);
  private solidFlags = new Uint8Array(64);

  readonly air: BlockDefinition = {
    id: AIR,
    name: 'air',
    label: '空气',
    shape: 'cube',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 0,
    hardness: 0,
    sound: 'dirt',
    tiles: { top: '', bottom: '', side: '' },
    drops: [],
  };

  constructor() {
    this.byId.set(AIR, this.air);
    this.byName.set('air', this.air);
    this.byIdArr[AIR] = this.air;
  }

  private ensureFlagCapacity(id: number) {
    if (id < this.opaqueFlags.length) return;
    let n = this.opaqueFlags.length;
    while (n <= id) n <<= 1;
    const opaque = new Uint8Array(n);
    opaque.set(this.opaqueFlags);
    this.opaqueFlags = opaque;
    const solid = new Uint8Array(n);
    solid.set(this.solidFlags);
    this.solidFlags = solid;
  }

  /**
   * 注册方块。按名字分流：
   * - 含 `:` → mod 方块，id 由 `allocateModId` 从 MOD_BLOCK_ID_START 起按注册顺序分配（传 id 直接抛错）；
   * - 不含 `:` → 内置方块，沿用显式 id / `nextId` 自增的旧语义。
   */
  register(input: BlockInput): BlockDefinition {
    if (!BLOCK_SHAPES.has(input.shape)) throw new Error(`非法的方块形状: ${input.shape}`);
    if (this.byName.has(input.name)) throw new Error(`方块名重复: ${input.name}`);
    const isModBlock = input.name.includes(':');
    if (isModBlock) {
      assertModBlockName(input.name);
      if (input.id !== undefined) {
        throw new Error(`mod 方块由注册表分配 id，不要在 manifest 里硬编码: ${input.name}（收到 id=${input.id}）`);
      }
    }
    const id = isModBlock ? this.allocateModId(input.name) : (input.id ?? this.nextId);
    // 区块数据用 Uint16Array 存储，id 超过 65535 会被静默截断成别的方块
    if (id < 1 || id > MAX_BLOCK_ID) throw new Error(`方块 id 超出 1~${MAX_BLOCK_ID}: ${id}`);
    if (this.byId.has(id)) throw new Error(`方块 id 重复: ${id}`);
    const def: BlockDefinition = { ...input, id, drops: input.drops ?? [{ name: 'self' }] };
    this.byId.set(id, def);
    this.byName.set(def.name, def);
    if (id >= 0 && id < FAST_ID_LIMIT) {
      this.ensureFlagCapacity(id);
      this.byIdArr[id] = def;
      this.opaqueFlags[id] = def.opaque ? 1 : 0;
      this.solidFlags[id] = def.solid ? 1 : 0;
    }
    if (id >= this.nextId) this.nextId = id + 1;
    return def;
  }

  /**
   * mod 方块 id 分配器：从 MOD_BLOCK_ID_START（当前 465）起按注册顺序分配。
   * 确定性由「按注册调用顺序线性扫描」保证——多人联机的 edit log 用 `id|0x10000`
   * 位打包（id 占低 16 位，system 标志在 bit16），两端分配结果必须一致。
   *
   * 16 位 id 把槽位扩到 65158 个（378~65535）；若每次都从 mod 起点重扫就是 O(n²)（批量注册
   * 上万方块会卡住）。注册表没有反注册，id 只增不减，因此用游标记住扫描位置即可，
   * 结果与「每次从 mod 起点重扫第一个空位」完全一致。
   */
  private allocateModId(name: string): BlockId {
    for (let id = this.nextModId; id <= MAX_BLOCK_ID; id++) {
      if (!this.byId.has(id)) {
        this.nextModId = id + 1;
        return id;
      }
    }
    throw new Error(
      `mod 方块 id 已用尽: ${name} 无法分配（${MOD_BLOCK_ID_START}~${MAX_BLOCK_ID} 共 ${MOD_BLOCK_ID_CAPACITY} 个槽位，mod 方块总数上限 ${MOD_BLOCK_ID_CAPACITY}）`,
    );
  }

  get(id: BlockId): BlockDefinition {
    if (id >= 0 && id < FAST_ID_LIMIT) {
      const fast = this.byIdArr[id];
      if (fast) return fast;
    }
    return this.byId.get(id) ?? this.air;
  }

  byNameGet(name: string): BlockDefinition | undefined {
    return this.byName.get(name);
  }

  all(): BlockDefinition[] {
    return [...this.byId.values()].filter((b) => b.id !== AIR);
  }

  isOpaque(id: BlockId): boolean {
    if (id >= 0 && id < this.opaqueFlags.length) return this.opaqueFlags[id] === 1;
    return this.get(id).opaque;
  }

  isSolid(id: BlockId): boolean {
    if (id >= 0 && id < this.solidFlags.length) return this.solidFlags[id] === 1;
    return this.get(id).solid;
  }
}

/** 注册内置基础方块 */
export function registerBuiltinBlocks(reg: BlockRegistry) {
  const cube = (
    name: string,
    label: string,
    tiles: Partial<BlockDefinition['tiles']>,
    extra: Partial<BlockInput> = {},
  ) => {
    const t = { top: name, bottom: name, side: name, ...tiles };
    reg.register({
      name,
      label,
      shape: 'cube',
      solid: true,
      opaque: true,
      liquid: false,
      transparentPass: false,
      lightEmission: 0,
      hardness: 1,
      sound: 'stone',
      tiles: t,
      ...extra,
    });
  };

  cube(
    'grass',
    '草方块',
    { top: 'grass_top', bottom: 'dirt', side: 'grass_side' },
    { sound: 'dirt', hardness: 0.6, drops: [{ name: 'dirt' }], tint: true },
  );
  cube('dirt', '泥土', {}, { sound: 'dirt', hardness: 0.5 });
  cube('stone', '石头', {}, { hardness: 1.5, drops: [{ name: 'cobblestone' }] });
  cube('cobblestone', '圆石', {}, { hardness: 2 });
  cube('sand', '沙子', {}, { sound: 'sand', hardness: 0.5, falling: true });
  cube('oak_log', '橡木原木', { top: 'log_top', bottom: 'log_top', side: 'log_side' }, { sound: 'wood', hardness: 2 });
  cube('oak_planks', '橡木木板', {}, { sound: 'wood', hardness: 2 });
  cube(
    'oak_leaves',
    '橡树树叶',
    {},
    {
      opaque: false,
      cullSame: true,
      sound: 'plant',
      hardness: 0.2,
      tint: true,
      seasonal: true,
      drops: [
        { name: 'oak_sapling', chance: 0.08 },
        { name: 'oak_leaves', chance: 0.5 },
        { name: 'item:apple', chance: 0.2 },
      ],
    },
  );
  cube('glass', '玻璃', {}, { opaque: false, transparentPass: true, sound: 'glass', hardness: 0.3, drops: [] });
  cube('bricks', '红砖块', {}, { hardness: 2 });
  cube(
    'water',
    '水',
    {},
    {
      solid: false,
      opaque: false,
      liquid: true,
      transparentPass: true,
      sound: 'liquid',
      hardness: 100,
      drops: [],
    },
  );
  cube('bedrock', '基岩', {}, { hardness: Infinity, drops: [] });
  cube('glowstone', '萤石', {}, { lightEmission: 15, sound: 'glass', hardness: 0.3 });
  cube('snow', '雪块', {}, { sound: 'cloth', hardness: 0.2 });
  cube(
    'tnt',
    'TNT',
    { top: 'tnt_top', bottom: 'tnt_bottom', side: 'tnt_side' },
    { sound: 'cloth', hardness: 0, drops: [] },
  );
  cube('white_wool', '白色羊毛', {}, { sound: 'cloth', hardness: 0.8 });
  cube('red_wool', '红色羊毛', {}, { sound: 'cloth', hardness: 0.8 });
  cube('blue_wool', '蓝色羊毛', {}, { sound: 'cloth', hardness: 0.8 });
  cube('yellow_wool', '黄色羊毛', {}, { sound: 'cloth', hardness: 0.8 });

  /**
   * 植物可视高度表：十字面贴图本身画满 16px，按方块渲染时缩放高度。
   * 矮花 / 地被 / 苔藓贴近地面，穗状花与作物长满整格，观感层次更接近真实草甸。
   */
  const PLANT_HEIGHTS: Readonly<Record<string, number>> = {
    tall_grass: 0.9,
    poppy: 0.72,
    dandelion: 0.68,
    red_mushroom: 0.55,
    brown_mushroom: 0.6,
    dead_bush: 0.72,
    sugar_cane: 1,
    fern: 0.58,
    bamboo: 1,
    bluebell: 0.62,
    allium: 0.72,
    azure_bluet: 0.46,
    oxeye_daisy: 0.66,
    cornflower: 0.7,
    lily_of_the_valley: 0.68,
    tulip_red: 0.6,
    tulip_orange: 0.6,
    tulip_white: 0.6,
    tulip_pink: 0.6,
    sunflower: 1,
    lilac: 0.92,
    rose_bush: 0.86,
    peony: 0.9,
    tall_fern: 0.95,
    vine: 1,
    lily_pad: 0.32,
    glow_lichen: 0.55,
    moss_carpet: 0.3,
    wheat_seedling: 0.3,
    wheat_growing: 0.55,
    wheat: 0.9,
    sweet_berry_bush: 0.7,
    sweet_berry_bush_ripe: 0.7,
    pumpkin_stem: 0.82,
    oak_sapling: 0.7,
    birch_sapling: 0.7,
    spruce_sapling: 0.72,
    acacia_sapling: 0.7,
    cherry_sapling: 0.72,
    // v1.6.0 花海扩充
    lavender: 0.9,
    buttercup: 0.5,
    forget_me_not: 0.44,
    marigold: 0.58,
    foxglove: 1,
    hollyhock: 1,
    violet: 0.4,
    wood_anemone: 0.46,
    wild_garlic: 0.52,
    hyacinth: 0.68,
    ivy: 1,
    glow_moss: 0.34,
    lingonberry_bush: 0.58,
    snowdrop: 0.5,
    edelweiss: 0.42,
    snow_lily: 0.58,
    crocus: 0.38,
    gentian: 0.5,
    yucca: 0.92,
    desert_marigold: 0.5,
    ghost_flower: 0.66,
    beach_grass: 0.84,
    sea_thrift: 0.42,
    duckweed: 0.16,
    sea_anemone: 0.5,
    red_algae: 0.62,
    moonflower: 0.6,
    glow_fern: 0.78,
    // v1.7.0 内容植物扩充
    cotton_bush: 0.72,
    rice_plant: 0.86,
    grape_vine: 0.95,
    chili_bush: 0.68,
    orchid: 0.7,
    sage: 0.62,
    pitcher_plant: 0.78,
    // v1.6.4 热带风光
    palm_sapling: 0.72,
    mangrove_sapling: 0.72,
    tropical_grass: 0.88,
    tiki_torch: 1,
    // v1.6.5 荒芜的大陆
    dead_branch: 0.5,
    dead_sapling: 0.66,
    dead_grass: 0.8,
    dry_shrub: 0.62,
    wither_rose: 0.55,
    pale_lily: 0.6,
    wisp_torch: 1,
    // v1.6.7 草原生态（重编号到 291~294，避让沙漠与绿洲 281~290）
    silvergrass: 0.86,
    meadow_thistle: 0.7,
    goldenrod: 0.8,
    // 1.6.5 山地之王·雪峰植物
    snowpeak_flower: 0.55,
    frost_grass: 0.82,
    // 1.6.6 遥远的地平线·远山脊石南
    ridge_heather: 0.6,
  };

  const plant = (name: string, label: string, drops?: DropSpec[], extra: Partial<BlockInput> = {}) =>
    reg.register({
      name,
      label,
      shape: 'cross',
      solid: false,
      opaque: false,
      liquid: false,
      transparentPass: false,
      lightEmission: 0,
      hardness: 0,
      sound: 'plant',
      tiles: { top: name, bottom: name, side: name },
      drops,
      crossHeight: PLANT_HEIGHTS[name] ?? 0.8,
      ...extra,
    });
  // 草丛是生存模式最早的小麦种子来源（对应原版打草掉种子）；
  // 农夫乐事起再追加四种蔬菜种子（低概率，保证新玩家也能凑齐第一块菜地）
  plant(
    'tall_grass',
    '草丛',
    [
      { name: 'self' },
      { name: 'item:wheat_seeds', chance: 0.25 },
      { name: 'item:tomato_seeds', chance: 0.06 },
      { name: 'item:cabbage_seeds', chance: 0.06 },
      { name: 'item:onion_seeds', chance: 0.06 },
      { name: 'item:corn_seeds', chance: 0.06 },
    ],
    { tint: true },
  );
  plant('poppy', '虞美人');
  plant('dandelion', '蒲公英');

  // 矿石追加在末尾：不改动已有方块 id，保证旧存档 edits 差分仍指向同一方块
  // 掉落为原版模式：煤 / 钻石 / 绿宝石 / 青金石 / 红石直接掉物品，铁 / 金 / 铜掉原矿（需熔炼成锭）
  cube('coal_ore', '煤矿石', {}, { hardness: 2.5, drops: [{ name: 'item:coal', min: 1, max: 2 }] });
  cube('iron_ore', '铁矿石', {}, { hardness: 3, drops: [{ name: 'item:raw_iron' }] });
  cube('gold_ore', '金矿石', {}, { hardness: 3, drops: [{ name: 'item:raw_gold' }] });
  cube('diamond_ore', '钻石矿石', {}, { hardness: 4, drops: [{ name: 'item:diamond' }] });

  // ---- 追加方块（id 27 起，末位追加，旧存档差分保持有效） ----
  // 光源方块：火把（地面十字面）与南瓜灯（完整方块）
  reg.register({
    name: 'torch',
    label: '火把',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 14,
    hardness: 0.1,
    sound: 'wood',
    tiles: { top: 'torch', bottom: 'torch', side: 'torch' },
  });
  cube(
    'jack_o_lantern',
    '南瓜灯',
    { top: 'pumpkin_top', bottom: 'pumpkin_bottom', side: 'pumpkin_face' },
    { lightEmission: 15, sound: 'wood', hardness: 1 },
  );

  // 建材
  cube('stone_bricks', '石砖', {}, { hardness: 2 });
  cube('mossy_cobblestone', '苔石圆石', {}, { hardness: 2 });
  cube('obsidian', '黑曜石', {}, { hardness: 12 });
  cube(
    'gravel',
    '沙砾',
    {},
    {
      sound: 'sand',
      hardness: 0.6,
      falling: true,
      drops: [{ name: 'self' }, { name: 'item:flint', chance: 0.3 }],
    },
  );
  cube('sandstone', '砂岩', {}, { sound: 'sand', hardness: 1.2 });
  cube(
    'ice',
    '冰',
    {},
    {
      // cullSame：相邻冰方块之间的内部面与玻璃一样剔除，避免透明通道多出无用面片。
      opaque: false,
      cullSame: true,
      transparentPass: true,
      sound: 'glass',
      hardness: 0.5,
      drops: [],
    },
  );
  cube('spruce_planks', '云杉木板', {}, { sound: 'wood', hardness: 2 });
  cube('birch_planks', '白桦木板', {}, { sound: 'wood', hardness: 2 });
  cube(
    'crafting_table',
    '工作台',
    { top: 'crafting_top', bottom: 'oak_planks', side: 'crafting_side' },
    { sound: 'wood', hardness: 3.5 },
  );
  // 植物（十字面，需放在实心方块上）
  plant('red_mushroom', '红蘑菇');
  plant('brown_mushroom', '棕蘑菇');
  plant('dead_bush', '枯灌木');
  // 羊毛补充色
  cube('orange_wool', '橙色羊毛', {}, { sound: 'cloth', hardness: 0.8 });
  cube('green_wool', '绿色羊毛', {}, { sound: 'cloth', hardness: 0.8 });
  cube('purple_wool', '紫色羊毛', {}, { sound: 'cloth', hardness: 0.8 });
  cube('black_wool', '黑色羊毛', {}, { sound: 'cloth', hardness: 0.8 });

  // ---- v1.4.0 方块扩充（id 45 起，仍为末位追加，旧存档差分保持有效） ----
  // 矿石：与既有矿脉一起由地形阶段配置生成（绿宝石仅高山）
  cube('copper_ore', '铜矿石', {}, { hardness: 2.5, drops: [{ name: 'item:raw_copper' }] });
  cube('emerald_ore', '绿宝石矿石', {}, { hardness: 3, drops: [{ name: 'item:emerald' }] });
  cube('lapis_ore', '青金石矿石', {}, { hardness: 2.6, drops: [{ name: 'item:lapis', min: 4, max: 9 }] });
  cube('redstone_ore', '红石矿石', {}, { hardness: 2.4, drops: [{ name: 'item:redstone', min: 4, max: 5 }] });
  // 地表 / 建材
  cube('clay', '黏土', {}, { sound: 'dirt', hardness: 0.6 });
  cube(
    'podzol',
    '灰化土',
    { top: 'podzol_top', bottom: 'dirt', side: 'podzol_side' },
    { sound: 'dirt', hardness: 0.5, drops: [{ name: 'dirt' }] },
  );
  cube('cactus', '仙人掌', {}, { sound: 'plant', hardness: 0.4 });
  // 植物（十字面，地形装饰生成）
  plant('sugar_cane', '甘蔗');
  plant('fern', '蕨', undefined, { tint: true });
  cube('granite', '花岗岩', {}, { hardness: 1.5 });

  // ---- 新增方块（id 55、56，末位追加，旧存档 edits 差分保持有效） ----
  cube(
    'pumpkin',
    '南瓜',
    { top: 'pumpkin_top', bottom: 'pumpkin_bottom', side: 'pumpkin_side' },
    { sound: 'wood', hardness: 1 },
  );
  cube(
    'bookshelf',
    '书架',
    { top: 'oak_planks', bottom: 'oak_planks', side: 'bookshelf_side' },
    // 「生存模式更新」（v1.6.14）纸书闭环：破坏书架掉 3 本书（原版口径，燃料表保持 1.5）
    { sound: 'wood', hardness: 1.5, drops: [{ name: 'item:book', count: 3 }] },
  );

  // ---- v1.4.1 植物大扩充（id 57 起，仍为末位追加，旧存档差分保持有效） ----
  // 花卉：全部走群系配置表自然生成，也会由邻近同类随机蔓延
  plant('bluebell', '蓝铃花');
  plant('allium', '绒球葱');
  plant('azure_bluet', '蓝花美耳草');
  plant('oxeye_daisy', '滨菊');
  plant('cornflower', '矢车菊');
  plant('lily_of_the_valley', '铃兰');
  plant('tulip_red', '红色郁金香');
  plant('tulip_orange', '橙色郁金香');
  plant('tulip_white', '白色郁金香');
  plant('tulip_pink', '粉色郁金香');
  plant('sunflower', '向日葵');
  plant('lilac', '丁香');
  plant('rose_bush', '玫瑰丛');
  plant('peony', '牡丹');
  plant('tall_fern', '高蕨', undefined, { tint: true });

  // 攀爬 / 水生 / 洞穴植物：藤蔓向下蔓延、睡莲在水面铺开、海草与海带成片生长
  plant('vine', '藤蔓', undefined, { tint: true });
  plant('lily_pad', '睡莲');
  reg.register({
    name: 'seagrass',
    label: '海草',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 0,
    hardness: 0,
    sound: 'plant',
    waterPlant: true,
    tiles: { top: 'seagrass', bottom: 'seagrass', side: 'seagrass' },
    crossHeight: 1,
  });
  reg.register({
    name: 'kelp',
    label: '海带',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 0,
    hardness: 0,
    sound: 'plant',
    waterPlant: true,
    tiles: { top: 'kelp', bottom: 'kelp', side: 'kelp' },
    crossHeight: 1,
  });
  plant('bamboo', '竹子');
  reg.register({
    name: 'glow_lichen',
    label: '发光地衣',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 7,
    hardness: 0,
    sound: 'plant',
    tiles: { top: 'glow_lichen', bottom: 'glow_lichen', side: 'glow_lichen' },
    crossHeight: 0.55,
  });
  plant('moss_carpet', '苔藓地毯');

  // 生长阶段：小麦（麦苗 → 抽穗 → 成熟）与甜浆果丛（青果 → 成熟）
  const growthPlant = (name: string, label: string, drops: DropSpec[]) =>
    reg.register({
      name,
      label,
      shape: 'cross',
      solid: false,
      opaque: false,
      liquid: false,
      transparentPass: false,
      lightEmission: 0,
      hardness: 0,
      sound: 'plant',
      tiles: { top: name, bottom: name, side: name },
      drops,
      crossHeight: PLANT_HEIGHTS[name] ?? 0.8,
    });
  growthPlant('wheat_seedling', '麦苗', [{ name: 'item:wheat_seeds', chance: 0.6 }]);
  growthPlant('wheat_growing', '小麦（抽穗）', [{ name: 'item:wheat_seeds', chance: 0.9 }]);
  growthPlant('wheat', '小麦（成熟）', [{ name: 'self' }, { name: 'item:wheat_seeds', count: 2 }]);
  growthPlant('sweet_berry_bush', '甜浆果丛', [{ name: 'self' }]);
  growthPlant('sweet_berry_bush_ripe', '成熟甜浆果丛', [{ name: 'self' }, { name: 'item:sweet_berries', count: 2 }]);
  growthPlant('pumpkin_stem', '南瓜藤', [{ name: 'self' }]);

  // 树苗：随机刻后长成对应树种（橡树 / 白桦 / 云杉）
  plant('oak_sapling', '橡树树苗');
  plant('birch_sapling', '白桦树苗');
  plant('spruce_sapling', '云杉树苗');

  // 树种方块：由森林 / 针叶林生成阶段按权重种植，也可由树苗长成
  cube(
    'birch_log',
    '白桦原木',
    { top: 'birch_log_top', bottom: 'birch_log_top', side: 'birch_log_side' },
    { sound: 'wood', hardness: 2 },
  );
  cube(
    'birch_leaves',
    '白桦树叶',
    {},
    {
      opaque: false,
      cullSame: true,
      sound: 'plant',
      hardness: 0.2,
      tint: true,
      seasonal: true,
      drops: [
        { name: 'birch_sapling', chance: 0.08 },
        { name: 'birch_leaves', chance: 0.5 },
      ],
    },
  );
  cube(
    'spruce_log',
    '云杉原木',
    { top: 'spruce_log_top', bottom: 'spruce_log_top', side: 'spruce_log_side' },
    { sound: 'wood', hardness: 2 },
  );
  cube(
    'spruce_leaves',
    '云杉树叶',
    {},
    {
      opaque: false,
      cullSame: true,
      sound: 'plant',
      hardness: 0.2,
      tint: true,
      drops: [
        { name: 'spruce_sapling', chance: 0.08 },
        { name: 'spruce_leaves', chance: 0.5 },
      ],
    },
  );

  // ---- 群系扩充（id 98~110，末位追加） ----
  // 恶地彩色陶瓦：按深度分层，构成彩色丘陵地貌
  cube('terracotta_red', '红色陶瓦', {}, { id: 98, sound: 'stone', hardness: 1.5 });
  cube('terracotta_orange', '橙色陶瓦', {}, { id: 99, sound: 'stone', hardness: 1.5 });
  cube('terracotta_yellow', '黄色陶瓦', {}, { id: 100, sound: 'stone', hardness: 1.5 });
  cube('terracotta_white', '白色陶瓦', {}, { id: 101, sound: 'stone', hardness: 1.5 });
  cube('terracotta_blue', '蓝色陶瓦', {}, { id: 102, sound: 'stone', hardness: 1.5 });
  cube('red_sand', '红沙', {}, { id: 103, sound: 'sand', hardness: 0.5, falling: true });
  // 沼泽泥：沼泽群系的地表 / 填充
  cube('mud', '泥', {}, { id: 104, sound: 'dirt', hardness: 0.6 });
  // 干草原草皮：暖黄草色由 shader 的群系色调制
  cube(
    'dry_grass',
    '干草方块',
    { top: 'dry_grass_top', bottom: 'dirt', side: 'dry_grass_side' },
    { id: 105, sound: 'dirt', hardness: 0.6, drops: [{ name: 'dirt' }], tint: true },
  );
  // 金合欢：热带草原的伞形乔木
  cube(
    'acacia_log',
    '金合欢原木',
    { top: 'acacia_log_top', bottom: 'acacia_log_top', side: 'acacia_log_side' },
    { id: 106, sound: 'wood', hardness: 2 },
  );
  cube(
    'acacia_leaves',
    '金合欢树叶',
    {},
    {
      id: 107,
      opaque: false,
      cullSame: true,
      sound: 'plant',
      hardness: 0.2,
      tint: true,
      drops: [{ name: 'acacia_sapling', chance: 0.08 }, { name: 'self' }],
    },
  );
  // 樱花：樱花林的粉冠乔木
  cube(
    'cherry_log',
    '樱花原木',
    { top: 'cherry_log_top', bottom: 'cherry_log_top', side: 'cherry_log_side' },
    { id: 108, sound: 'wood', hardness: 2 },
  );
  cube(
    'cherry_leaves',
    '樱花树叶',
    {},
    {
      id: 109,
      opaque: false,
      cullSame: true,
      sound: 'plant',
      hardness: 0.2,
      drops: [{ name: 'cherry_sapling', chance: 0.08 }, { name: 'self' }],
    },
  );

  // ---- 堆肥桶（id 110~118，末位追加；等级编码进 block id，借 world.edits 免费持久化） ----
  for (let i = 0; i <= 7; i++) {
    cube(
      i === 0 ? 'composter' : `composter_${i}`,
      i === 0 ? '堆肥桶' : `堆肥桶 ${i}/7`,
      { top: 'composter_top', bottom: 'composter_bottom', side: 'composter_side' },
      { id: 110 + i, sound: 'wood', hardness: 1.2, drops: [{ name: 'self' }] },
    );
  }
  cube(
    'composter_ready',
    '堆肥桶（成熟）',
    { top: 'composter_ready_top', bottom: 'composter_bottom', side: 'composter_side' },
    { id: 118, sound: 'wood', hardness: 1.2, drops: [{ name: 'self' }] },
  );
  // ---- 熔炉（E03，堆肥桶之后末位追加；右键打开烧炼界面） ----
  cube(
    'furnace',
    '熔炉',
    { top: 'furnace_top', bottom: 'furnace_top', side: 'furnace_side' },
    { id: 119, hardness: 2 },
  );
  // ---- v1.6.0 花海扩充（熔炉之后自动顺延 120~147，仍为末位追加，旧存档差分保持有效） ----
  // 移植自 AtomGit v1.6.0（原 id 92~119，顺延至 120~147）
  // 温带花甸：从矮丛到高穗，和既有花卉一起组成成片花圃
  plant('lavender', '薰衣草');
  plant('buttercup', '金凤花');
  plant('forget_me_not', '勿忘我');
  plant('marigold', '万寿菊');
  plant('foxglove', '毛地黄');
  plant('hollyhock', '蜀葵');
  plant('violet', '紫罗兰');
  // 林下阴湿：耐荫花草与垂挂藤本
  plant('wood_anemone', '林地银莲花');
  plant('wild_garlic', '野蒜');
  plant('hyacinth', '风信子');
  plant('ivy', '常春藤', undefined, { tint: true });
  reg.register({
    name: 'glow_moss',
    label: '荧光苔',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 4,
    hardness: 0,
    sound: 'plant',
    tiles: { top: 'glow_moss', bottom: 'glow_moss', side: 'glow_moss' },
    crossHeight: 0.34,
  });
  // 针叶林 / 高山：低矮灌木与雪线花卉
  plant('lingonberry_bush', '越橘丛', [{ name: 'self' }, { name: 'item:sweet_berries', chance: 0.35 }]);
  plant('snowdrop', '雪滴花');
  plant('edelweiss', '雪绒花');
  plant('snow_lily', '雪莲');
  plant('crocus', '番红花');
  plant('gentian', '高山龙胆');
  // 沙漠 / 海岸：旱生与盐生植物
  plant('yucca', '丝兰');
  plant('desert_marigold', '沙漠金盏');
  reg.register({
    name: 'ghost_flower',
    label: '幽灵花',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 6,
    hardness: 0,
    sound: 'plant',
    tiles: { top: 'ghost_flower', bottom: 'ghost_flower', side: 'ghost_flower' },
    crossHeight: 0.66,
  });
  plant('beach_grass', '海滩草', undefined, { tint: true });
  plant('sea_thrift', '海石竹');
  // 水下 / 水面：浮萍铺水面，海葵与红藻成片生长
  plant('duckweed', '浮萍');
  reg.register({
    name: 'sea_anemone',
    label: '海葵',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 0,
    hardness: 0,
    sound: 'plant',
    waterPlant: true,
    tiles: { top: 'sea_anemone', bottom: 'sea_anemone', side: 'sea_anemone' },
    crossHeight: 0.5,
  });
  reg.register({
    name: 'red_algae',
    label: '红藻',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 0,
    hardness: 0,
    sound: 'plant',
    waterPlant: true,
    tiles: { top: 'red_algae', bottom: 'red_algae', side: 'red_algae' },
    crossHeight: 0.62,
  });
  // 洞穴弱光植物：自发光，给地下一点生气
  reg.register({
    name: 'moonflower',
    label: '月光花',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 7,
    hardness: 0,
    sound: 'plant',
    tiles: { top: 'moonflower', bottom: 'moonflower', side: 'moonflower' },
    crossHeight: 0.6,
  });
  reg.register({
    name: 'glow_fern',
    label: '荧光蕨',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 5,
    hardness: 0,
    sound: 'plant',
    tiles: { top: 'glow_fern', bottom: 'glow_fern', side: 'glow_fern' },
    crossHeight: 0.78,
  });
  // ---- v1.7.0 内容植物扩充：作物 / 花卉 / 真菌与合成闭环（id 末位追加） ----
  // 作物：蓄能后采收，产出可进入合成闭环的新物品
  plant('cotton_bush', '棉花丛', [{ name: 'self' }, { name: 'item:cotton', chance: 0.85 }]);
  plant('rice_plant', '稻', [{ name: 'self' }, { name: 'item:rice', chance: 0.8 }]);
  plant('grape_vine', '葡萄藤', [{ name: 'self' }, { name: 'item:grapes', chance: 0.75 }]);
  plant('chili_bush', '辣椒丛', [{ name: 'self' }, { name: 'item:chili', chance: 0.8 }]);
  // 水生花卉：莲花漂在浅水水面（与睡莲同款漂浮方块，不加 waterPlant 入水标志）
  reg.register({
    name: 'lotus',
    label: '莲花',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 0,
    hardness: 0,
    sound: 'plant',
    tiles: { top: 'lotus', bottom: 'lotus', side: 'lotus' },
    crossHeight: 0.42,
  });
  // 群系花卉：与既有花卉同走花蜜循环
  plant('orchid', '兰花');
  plant('sage', '山鼠尾草');
  plant('pitcher_plant', '猪笼草');
  // 洞穴真菌：采收荧光孢子，是荧光火把的原料
  reg.register({
    name: 'glow_cordyceps',
    label: '发光虫菌',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 6,
    hardness: 0,
    sound: 'plant',
    tiles: { top: 'glow_cordyceps', bottom: 'glow_cordyceps', side: 'glow_cordyceps' },
    crossHeight: 0.62,
    drops: [{ name: 'self' }, { name: 'item:glow_spore', chance: 0.9 }],
  });
  // 合成产物：棉花块（建材）与荧光火把（比火把略暗、耐看的照明）
  cube('cotton_block', '棉花块', {}, { sound: 'cloth', hardness: 0.4 });
  reg.register({
    name: 'glow_torch',
    label: '荧光火把',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 12,
    hardness: 0.1,
    sound: 'wood',
    tiles: { top: 'glow_torch', bottom: 'glow_torch', side: 'glow_torch' },
    crossHeight: 0.85,
  });

  // ---- 铜与宝石工艺扩展（id 165~169，末位追加，旧存档 edits 差分保持有效） ----
  // 159~164 已由内置插件植物显式固定占用，新方块只能从 165 起追加，避免撞车与旧档错位
  // 铜锭→铜块的建材产物；硬度取石（1.5）与铁之间，舒缓的开采节奏
  cube('copper_block', '铜块', {}, { id: 165, hardness: 3, sound: 'stone' });
  // 金合欢 / 樱花：原木→木板、树叶→树苗，补齐树种从采集到种植的闭环
  cube('acacia_planks', '金合欢木板', {}, { id: 166, sound: 'wood', hardness: 2 });
  cube('cherry_planks', '樱花木板', {}, { id: 167, sound: 'wood', hardness: 2 });
  plant('acacia_sapling', '金合欢树苗', undefined, { id: 168 });
  plant('cherry_sapling', '樱花树苗', undefined, { id: 169 });
  // ---- 砂岩家族扩充（内容更新：沙石，末位追加 id 170~173）----
  // 沙漠地层由 BIOME_PROFILES.desert.strata 自然生成；红沙岩由 mesa 表层附近的红沙合成。
  cube('smooth_sandstone', '平滑砂岩', {}, { id: 170, sound: 'sand', hardness: 1.2 });
  cube('chiseled_sandstone', '錾制砂岩', {}, { id: 171, sound: 'sand', hardness: 1.2 });
  cube('cut_sandstone', '切制砂岩', {}, { id: 172, sound: 'sand', hardness: 1.2 });
  cube('red_sandstone', '红砂岩', {}, { id: 173, sound: 'sand', hardness: 1.2 });
  // ---- 火光地基（PR1，id 174~177 末位追加；旧存档差分保持有效） ----
  // 营火 / 灯笼：半高板（slab），自发光；蜡烛：细柱（candle）；火焰：十字面（cross）。
  // 本 PR 只落地渲染地基，不含火焰蔓延与熔炉交互。
  reg.register({
    id: 174,
    name: 'campfire',
    label: '营火',
    shape: 'slab',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 15,
    hardness: 0.5,
    sound: 'wood',
    tiles: { top: 'campfire_top', bottom: 'campfire_bottom', side: 'campfire_side' },
    drops: [{ name: 'self' }],
  });
  reg.register({
    id: 175,
    name: 'lantern',
    label: '灯笼',
    shape: 'slab',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 15,
    hardness: 0.5,
    sound: 'wood',
    tiles: { top: 'lantern_top', bottom: 'lantern_bottom', side: 'lantern_side' },
    drops: [{ name: 'self' }],
  });
  reg.register({
    id: 176,
    name: 'candle',
    label: '蜡烛',
    shape: 'candle',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 9,
    hardness: 0.1,
    sound: 'wood',
    tiles: { top: 'candle', bottom: 'candle', side: 'candle' },
    drops: [{ name: 'self' }],
  });
  reg.register({
    id: 177,
    name: 'fire',
    label: '火焰',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 15,
    hardness: Infinity,
    sound: 'dirt',
    tiles: { top: 'fire', bottom: 'fire', side: 'fire' },
    drops: [],
  });
  // ---- 矿产扩充（id 178~180 末位追加，旧存档 edits 差分保持有效） ----
  // 银 / 锡 / 紫水晶：粗矿走熔炼闭环，紫水晶直接掉宝石；深度与群系分布由 stageOres 配置表控制。
  cube('silver_ore', '银矿石', {}, { hardness: 3, drops: [{ name: 'item:raw_silver' }] });
  cube('tin_ore', '锡矿石', {}, { hardness: 2.2, drops: [{ name: 'item:raw_tin' }] });
  cube('amethyst_ore', '紫水晶矿石', {}, { hardness: 3.2, drops: [{ name: 'item:amethyst', min: 1, max: 2 }] });
  // 花之森林（id 189 末位追加）：181~188 已被插件植物占用，簇花顺延到 189
  plant('bloom_cluster', '簇花', undefined, { id: 189 });
  // ---- 极寒寒潮（id 198~200 末位追加，旧存档 edits 差分保持有效） ----
  // 既有 `ice` 已在 416 行注册；181~188 为插件植物、189 为簇花、190~197 为春风插件花卉，
  // 这里显式占用 198~200，避免自动分配落到插件花卉已占用的 190~197。
  cube(
    'frost_ice',
    '霜冰',
    {},
    { id: 198, opaque: false, cullSame: true, transparentPass: true, sound: 'glass', hardness: 0.7, drops: [] },
  );
  cube('packed_ice', '压实冰', {}, { id: 199, sound: 'glass', hardness: 0.8 });
  cube('blue_ice', '蓝冰', {}, { id: 200, sound: 'glass', hardness: 1.2 });
  // ---- 深邃之海（id 201~202 末位追加，旧存档 edits 差分保持有效） ----
  // 海沟石 / 深海泥：深海海床材质；201~229 为「深邃之海」预留段，珊瑚 / 海晶系顺延追加
  cube('trench_stone', '海沟石', {}, { id: 201, sound: 'stone', hardness: 1.8 });
  cube('deep_mud', '深海泥', {}, { id: 202, sound: 'dirt', hardness: 0.6 });
  // ---- 深邃之海主体（id 203~229 末位追加，旧存档 edits 差分保持有效） ----
  // 珊瑚块：暖海珊瑚礁的主体色块，水陆皆可放置
  cube('tube_coral', '管珊瑚块', {}, { id: 203, sound: 'stone', hardness: 1.5 });
  cube('brain_coral', '脑珊瑚块', {}, { id: 204, sound: 'stone', hardness: 1.5 });
  cube('bubble_coral', '泡珊瑚块', {}, { id: 205, sound: 'stone', hardness: 1.5 });
  cube('fire_coral', '火珊瑚块', {}, { id: 206, sound: 'stone', hardness: 1.5 });
  cube('horn_coral', '角珊瑚块', {}, { id: 207, sound: 'stone', hardness: 1.5 });
  // 珊瑚扇：海底十字装饰，占据水格（waterPlant）
  const coralFanBlock = (name: string, label: string, _id: number) =>
    reg.register({
      name,
      label,
      shape: 'cross',
      solid: false,
      opaque: false,
      liquid: false,
      transparentPass: false,
      lightEmission: 0,
      hardness: 0,
      sound: 'plant',
      waterPlant: true,
      tiles: { top: name, bottom: name, side: name },
      crossHeight: 0.7,
      drops: [{ name }],
    });
  coralFanBlock('tube_coral_fan', '管珊瑚扇', 208);
  coralFanBlock('brain_coral_fan', '脑珊瑚扇', 209);
  coralFanBlock('bubble_coral_fan', '泡珊瑚扇', 210);
  coralFanBlock('fire_coral_fan', '火珊瑚扇', 211);
  coralFanBlock('horn_coral_fan', '角珊瑚扇', 212);
  // 海晶系：海底遗迹建材，海晶灯是深海主光源
  cube('prismarine', '海晶石', {}, { id: 213, sound: 'stone', hardness: 1.5 });
  cube('prismarine_bricks', '海晶砖', {}, { id: 214, sound: 'stone', hardness: 2 });
  cube('dark_prismarine', '暗海晶', {}, { id: 215, sound: 'stone', hardness: 2 });
  cube('prismarine_pillar', '海晶柱', {}, { id: 216, sound: 'stone', hardness: 1.8 });
  cube('mossy_prismarine', '苔海晶', {}, { id: 217, sound: 'stone', hardness: 1.5 });
  cube('sea_lantern', '海晶灯', {}, { id: 218, lightEmission: 15, sound: 'glass', hardness: 0.4 });
  // 功能与深海装饰
  cube('sponge', '海绵', {}, { id: 219, sound: 'cloth', hardness: 0.6 });
  cube('wet_sponge', '湿海绵', {}, { id: 220, sound: 'cloth', hardness: 0.6 });
  cube('bone_block', '骨块', {}, { id: 221, sound: 'stone', hardness: 2 });
  cube('kelp_block', '海带块', {}, { id: 222, sound: 'plant', hardness: 0.5 });
  reg.register({
    name: 'bubble_column',
    label: '气泡柱',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 0,
    hardness: 0.3,
    sound: 'liquid',
    waterPlant: true,
    tiles: { top: 'bubble_column', bottom: 'bubble_column', side: 'bubble_column' },
    crossHeight: 1,
    drops: [],
  });
  reg.register({
    name: 'glow_algae',
    label: '发光藻',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 7,
    hardness: 0,
    sound: 'plant',
    waterPlant: true,
    tiles: { top: 'glow_algae', bottom: 'glow_algae', side: 'glow_algae' },
    crossHeight: 0.6,
    drops: [{ name: 'self' }],
  });
  reg.register({
    name: 'tall_seagrass',
    label: '高海草',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 0,
    hardness: 0,
    sound: 'plant',
    waterPlant: true,
    tiles: { top: 'tall_seagrass', bottom: 'tall_seagrass', side: 'tall_seagrass' },
    crossHeight: 1,
    drops: [{ name: 'seagrass' }],
  });
  cube(
    'thin_ice',
    '薄冰',
    {},
    { id: 226, opaque: false, cullSame: true, transparentPass: true, sound: 'glass', hardness: 0.2, drops: [] },
  );
  cube('shell_sand', '贝砂', {}, { id: 227, sound: 'sand', hardness: 0.5 });
  const seaDeco = (name: string, label: string, _id: number) =>
    reg.register({
      name,
      label,
      shape: 'cross',
      solid: false,
      opaque: false,
      liquid: false,
      transparentPass: false,
      lightEmission: 0,
      hardness: 0,
      sound: 'plant',
      waterPlant: true,
      tiles: { top: name, bottom: name, side: name },
      crossHeight: 0.5,
      drops: [{ name }],
    });
  seaDeco('starfish', '海星', 228);
  seaDeco('sea_urchin', '海胆', 229);
  // ---- 热带风光（id 230~255 末位追加，旧存档 edits 差分保持有效） ----
  // 230~255 共 26 个内置 id 被本次更新用满；之后新增内置仍末位追加
  // （沙漠与绿洲 281~290、草原生态 291~294、山地之王 / 遥远的地平线 295~306、
  //   内置插件「飘摇的植物」307~314），mod 分配器起点顺延到 315。
  // 棕榈木套件：棕榈树的树干 / 板材 / 叶冠 / 树苗 / 全皮原木，茅草块是海滩小屋顶材
  cube(
    'palm_log',
    '棕榈原木',
    { top: 'palm_log_top', bottom: 'palm_log_top', side: 'palm_log_side' },
    { sound: 'wood', hardness: 2 },
  );
  cube('palm_planks', '棕榈木板', {}, { sound: 'wood', hardness: 2 });
  cube(
    'palm_leaves',
    '棕榈叶',
    {},
    {
      opaque: false,
      cullSame: true,
      sound: 'plant',
      hardness: 0.2,
      tint: true,
      drops: [
        { name: 'coconut', chance: 0.15 },
        { name: 'palm_sapling', chance: 0.08 },
        { name: 'palm_leaves', chance: 0.5 },
      ],
    },
  );
  plant('palm_sapling', '棕榈树苗');
  cube(
    'palm_wood',
    '棕榈木',
    { top: 'palm_log_side', bottom: 'palm_log_side', side: 'palm_log_side' },
    { sound: 'wood', hardness: 2 },
  );
  cube('thatch', '茅草块', {}, { sound: 'cloth', hardness: 0.5 });
  // 椰子系：椰子可采食链，椰碗 / 椰棕纤维是下游材料
  cube('coconut', '椰子', {}, { sound: 'wood', hardness: 0.8 });
  cube('split_coconut', '椰碗', {}, { sound: 'wood', hardness: 0.6 });
  cube('coconut_fiber', '椰棕纤维', {}, { sound: 'cloth', hardness: 0.4 });
  // 红树林系：湿地树木与泥地
  cube(
    'mangrove_log',
    '红树原木',
    { top: 'mangrove_log_top', bottom: 'mangrove_log_top', side: 'mangrove_log_side' },
    { sound: 'wood', hardness: 2 },
  );
  cube(
    'mangrove_leaves',
    '红树树叶',
    {},
    {
      opaque: false,
      cullSame: true,
      sound: 'plant',
      hardness: 0.2,
      tint: true,
      drops: [
        { name: 'mangrove_sapling', chance: 0.1 },
        { name: 'mangrove_leaves', chance: 0.5 },
      ],
    },
  );
  cube('mangrove_roots', '红树根', {}, { sound: 'wood', hardness: 1.5 });
  cube('mangrove_mud', '红树泥', {}, { sound: 'dirt', hardness: 0.5 });
  // 火山系：黑沙滩面 / 火山岩主体 / 浮石 / 硫磺 / 发光熔岩壳
  cube('black_sand', '黑沙', {}, { sound: 'sand', hardness: 0.5, falling: true });
  cube('volcanic_rock', '火山岩', {}, { sound: 'stone', hardness: 2 });
  cube('volcanic_scoria', '火山浮石', {}, { sound: 'stone', hardness: 0.8 });
  cube('sulfur_block', '硫磺块', {}, { sound: 'stone', hardness: 1.2 });
  cube('magma_crust', '熔岩壳', {}, { sound: 'stone', hardness: 1, lightEmission: 3 });
  // 沙滩装饰与照明：海螺 / 星砂 / 浮木 / 热带草丛 / 棕榈灯 / 喷气口 / 提基火把 / 红树树苗
  cube('conch', '海螺', {}, { sound: 'stone', hardness: 0.8 });
  cube('star_sand', '星砂', {}, { sound: 'sand', hardness: 0.5, falling: true });
  cube('driftwood', '浮木', {}, { sound: 'wood', hardness: 1.6 });
  plant('tropical_grass', '热带草丛', [{ name: 'self' }], { tint: true });
  cube('palm_lantern', '棕榈灯', {}, { sound: 'wood', hardness: 0.5, lightEmission: 14 });
  cube(
    'volcano_vent',
    '火山喷气口',
    {},
    { sound: 'stone', hardness: 1.5, lightEmission: 6, drops: [{ name: 'volcanic_rock' }] },
  );
  plant('tiki_torch', '提基火把', undefined, { lightEmission: 14, hardness: 0.1 });
  plant('mangrove_sapling', '红树树苗');
  // ---- 荒芜的大陆（1.6.5，id 256~280 末位追加，旧存档 edits 差分保持有效） ----
  // 25 个内置 id 首次进入 16 位区段：256 之前已被热带风光用满，本段从 256 起、
  // 余烬岩收尾于 280；mod 分配器起点随之后移到 281（容量 65255）。
  // 荒芜土 8：干裂土 / 枯败土 / 荒黏土 / 粗岩 / 灰沙（下落）/ 灰烬层 / 焦土 / 盐壳
  cube('cracked_dirt', '干裂土', {}, { sound: 'dirt', hardness: 0.55, drops: [{ name: 'barren_clay' }] });
  cube('withered_soil', '枯败土', {}, { sound: 'dirt', hardness: 0.5, drops: [{ name: 'dirt' }] });
  cube('barren_clay', '荒黏土', {}, { sound: 'dirt', hardness: 0.6 });
  cube('coarse_stone', '粗岩', {}, { sound: 'stone', hardness: 2.2, drops: [{ name: 'cobblestone' }] });
  cube('dust_sand', '灰沙', {}, { sound: 'sand', hardness: 0.4, falling: true });
  cube('ash_layer', '灰烬层', {}, { sound: 'sand', hardness: 0.3 });
  cube('charred_soil', '焦土', {}, { sound: 'dirt', hardness: 0.5, drops: [{ name: 'barren_clay' }] });
  cube('salt_crust', '盐壳', {}, { sound: 'glass', hardness: 0.4, drops: [{ name: 'item:salt' }] });
  // 盐与骨 2：盐块（压缩建材）/ 骨片（地表骸骨散落）
  cube('salt_block', '盐块', {}, { sound: 'glass', hardness: 0.8 });
  cube(
    'bone_shard',
    '骨片',
    {},
    { sound: 'stone', hardness: 0.9, drops: [{ name: 'item:bone_meal', min: 1, max: 2 }] },
  );
  // 枯木 5：原木 / 木板 / 枯叶 / 枯枝 / 树苗（枯木林主体，鬼火火把的材料来源）
  cube(
    'dead_log',
    '枯木',
    { top: 'dead_log_top', bottom: 'dead_log_top', side: 'dead_log_side' },
    { sound: 'wood', hardness: 1.6 },
  );
  cube('dead_planks', '枯木板', {}, { sound: 'wood', hardness: 1.4 });
  cube(
    'dead_leaves',
    '枯叶',
    {},
    {
      opaque: false,
      cullSame: true,
      sound: 'plant',
      hardness: 0.15,
      drops: [
        { name: 'dead_branch', chance: 0.12 },
        { name: 'dead_sapling', chance: 0.05 },
        { name: 'dead_leaves', chance: 0.3 },
      ],
    },
  );
  plant('dead_branch', '枯枝', [{ name: 'dead_branch' }, { name: 'item:stick', chance: 0.3 }]);
  plant('dead_sapling', '枯木苗');
  // 遗迹 3：风化砖 / 苔纹风化砖 / 远古石碑（荒芜遗迹与荒芜村庄配色）
  cube('ruin_bricks', '风化砖', {}, { sound: 'stone', hardness: 1.8 });
  cube('ruin_mossy', '苔纹风化砖', {}, { sound: 'stone', hardness: 1.8 });
  cube(
    'ancient_idol',
    '远古石碑',
    { top: 'ancient_idol_top', bottom: 'ruin_bricks', side: 'ancient_idol_side' },
    { sound: 'stone', hardness: 2.5, drops: [{ name: 'ruin_bricks', min: 1, max: 2 }] },
  );
  // 荒芜植物 4：枯草（染色）/ 旱丛 / 凋零玫瑰（签名黑花）/ 苍白百合
  plant('dead_grass', '枯草', [{ name: 'item:wheat_seeds', chance: 0.08 }], { tint: true });
  plant('dry_shrub', '旱丛', [{ name: 'item:stick', chance: 0.4 }]);
  plant('wither_rose', '凋零玫瑰');
  plant('pale_lily', '苍白百合');
  // 照明与发光 3：鬼火火把（十字面）/ 鬼火灯笼 / 余烬岩（荒芜大陆的冷色光）
  plant('wisp_torch', '鬼火火把', undefined, { lightEmission: 12, hardness: 0.1 });
  cube('wisp_lantern', '鬼火灯笼', {}, { sound: 'glass', hardness: 0.5, lightEmission: 14 });
  cube('ember_rock', '余烬岩', {}, { sound: 'stone', hardness: 1.6, lightEmission: 5 });
  // ---- 沙漠与绿洲（1.6.6，id 281~290 末位追加，旧存档 edits 差分保持有效） ----
  // 荒芜的大陆用满 256~280，本段从 281 起、夜开仙人掌收尾于 290；
  // mod 分配器起点随之后移到 291（容量 65245）。
  // 沙丘 3：沙丘沙（下落）/ 风蚀岩（砂岩风蚀纹理）/ 沙玻璃（半透明透光建材）
  cube('dune_sand', '沙丘沙', {}, { sound: 'sand', hardness: 0.35, falling: true });
  cube('wind_carved_rock', '风蚀岩', {}, { sound: 'stone', hardness: 1.8, drops: [{ name: 'sand' }] });
  cube(
    'sand_glass',
    '沙玻璃',
    {},
    {
      opaque: false,
      transparentPass: true,
      cullSame: true,
      sound: 'glass',
      hardness: 0.4,
      drops: [{ name: 'item:glass', chance: 0.15 }],
    },
  );
  // 绿洲 5：绿洲棕榈（树）/ 棕榈苗 / 芦苇（十字面，蔓延主体）/ 椰枣丛 / 绿洲花（染色）
  cube(
    'oasis_palm',
    '绿洲棕榈',
    { top: 'oasis_palm_top', bottom: 'oasis_palm_top', side: 'oasis_palm_side' },
    { sound: 'wood', hardness: 1.4 },
  );
  plant('oasis_palm_sapling', '棕榈苗');
  plant(
    'oasis_reed',
    '芦苇',
    [
      { name: 'item:wheat_seeds', chance: 0.1 },
      { name: 'item:stick', chance: 0.2 },
    ],
    { crossHeight: 0.95 },
  );
  cube(
    'date_palm',
    '椰枣丛',
    { top: 'date_palm_top', bottom: 'date_palm_top', side: 'date_palm_side' },
    {
      opaque: false,
      cullSame: true,
      sound: 'plant',
      hardness: 0.4,
      drops: [{ name: 'item:date_palm', min: 1, max: 3 }],
    },
  );
  plant('oasis_flower', '绿洲花', undefined, { tint: true, crossHeight: 0.6 });
  // 沙漠植物 2：沙漠仙人掌（高株）/ 夜开仙人掌（夜间发光花，签名块）
  plant(
    'desert_cactus',
    '沙漠仙人掌',
    [
      { name: 'desert_cactus', chance: 0.3 },
      { name: 'item:cactus_spine', chance: 0.2 },
    ],
    { crossHeight: 1, hardness: 0.4 },
  );
  plant('night_blooming_cactus', '夜开仙人掌', [{ name: 'item:moonlight_flower', chance: 0.5 }], {
    lightEmission: 9,
    crossHeight: 0.8,
    hardness: 0.2,
  });
  // ---- 草原生态（1.6.7，id 291~294 末位追加，避让沙漠与绿洲 281~290）----
  // 银草 / 草甸蓟 / 金菊：纯装饰花被，自然生成由 BIOME_PROFILES 驱动（本批不接随机刻）
  // （蓟与插件植物 `thistle` 同名会撞注册，故内置侧加 meadow_ 前缀区分）
  plant('silvergrass', '银草');
  plant('meadow_thistle', '草甸蓟');
  plant('goldenrod', '金菊');
  // 干草捆：牧草打成的方块，硬度和音色取植物类，供后续批次接入燃料 / 饲料闭环
  cube('hay_bale', '干草捆', {}, { sound: 'plant', hardness: 0.5, drops: [{ name: 'self' }] });
  // ---- 山地之王 / 遥远的地平线（1.6.7 集成，id 295~306 末位追加） ----
  // 山岩建材：片麻岩 / 片岩 / 霜岩 / 霜岩砖
  cube('gneiss', '片麻岩', {}, { id: 295, sound: 'stone', hardness: 1.8 });
  cube('schist', '片岩', {}, { id: 296, sound: 'stone', hardness: 1.6 });
  cube('frost_stone', '霜岩', {}, { id: 297, sound: 'stone', hardness: 1.8 });
  cube('frost_bricks', '霜岩砖', {}, { id: 298, sound: 'stone', hardness: 2 });
  cube(
    'ice_crystal_block',
    '冰晶块',
    {},
    { id: 299, opaque: false, cullSame: true, transparentPass: true, sound: 'glass', hardness: 0.6 },
  );
  cube('ice_crystal_lamp', '冰晶灯', {}, { id: 300, lightEmission: 15, sound: 'glass', hardness: 0.5 });
  plant('snowpeak_flower', '雪峰花', undefined, { id: 301 });
  plant('frost_grass', '霜茅', [{ name: 'self' }], { id: 302, tint: true });
  // 远山脊露岩建材 / 石南 / 礁屿浅滩砂与珊瑚
  cube('ridge_stone', '脊岩', {}, { id: 303, sound: 'stone', hardness: 1.9 });
  plant('ridge_heather', '脊石南', undefined, { id: 304 });
  cube('skerry_sand', '礁砂', {}, { id: 305, sound: 'sand', hardness: 0.5, falling: true });
  cube('skerry_coral', '礁珊瑚', {}, { id: 306, sound: 'stone', hardness: 1.2 });
  // ---- 铜矿工艺与青铜时代（1.6.8，id 315~332 末位追加，旧存档 edits 差分保持有效） ----
  // 飘摇的植物插件段 307~314 之后，本段从 315 起、孔雀石矿石收尾于 332；
  // mod 分配器起点当时后移到 333，「农夫乐事」占用 333~348 后顺延到 358（容量 65178）。
  // 铜的氧化：铜块 → 斑驳 → 锈蚀 → 氧化，随机刻推进；涂蜡后不再氧化（配方见 crafting.ts）
  cube('exposed_copper', '斑驳铜块', {}, { id: 315, hardness: 3, sound: 'stone' });
  cube('weathered_copper', '锈蚀铜块', {}, { id: 316, hardness: 3, sound: 'stone' });
  cube('oxidized_copper', '氧化铜块', {}, { id: 317, hardness: 3, sound: 'stone' });
  cube('waxed_copper_block', '涂蜡铜块', {}, { id: 318, hardness: 3, sound: 'stone' });
  cube('waxed_exposed_copper', '涂蜡斑驳铜块', {}, { id: 319, hardness: 3, sound: 'stone' });
  cube('waxed_weathered_copper', '涂蜡锈蚀铜块', {}, { id: 320, hardness: 3, sound: 'stone' });
  cube('waxed_oxidized_copper', '涂蜡氧化铜块', {}, { id: 321, hardness: 3, sound: 'stone' });
  // 切制铜：比整块铜更精细的板材，同样会沿四个氧化阶段推进
  cube('cut_copper', '切制铜块', {}, { id: 322, hardness: 3, sound: 'stone' });
  cube('exposed_cut_copper', '斑驳切制铜块', {}, { id: 323, hardness: 3, sound: 'stone' });
  cube('weathered_cut_copper', '锈蚀切制铜块', {}, { id: 324, hardness: 3, sound: 'stone' });
  cube('oxidized_cut_copper', '氧化切制铜块', {}, { id: 325, hardness: 3, sound: 'stone' });
  // 铜格栅：带孔洞的半透明建材（孔洞由纹理 alpha 实现，不遮挡视线）
  cube(
    'copper_grate',
    '铜格栅',
    {},
    {
      id: 326,
      opaque: false,
      transparentPass: true,
      cullSame: true,
      sound: 'stone',
      hardness: 3,
      drops: [{ name: 'self' }],
    },
  );
  // 铜灯：铜壳包裹的萤石芯，铜工艺的照明成品
  cube('copper_bulb', '铜灯', {}, { id: 327, lightEmission: 15, sound: 'glass', hardness: 3 });
  cube('chiseled_copper', '錾制铜块', {}, { id: 328, hardness: 3, sound: 'stone' });
  // 青铜建材：铜锡合金的成品，硬度高于铜、低于铁
  cube('bronze_block', '青铜块', {}, { id: 329, hardness: 4, sound: 'stone' });
  cube('cut_bronze', '切制青铜块', {}, { id: 330, hardness: 4, sound: 'stone' });
  cube('chiseled_bronze', '錾制青铜块', {}, { id: 331, hardness: 4, sound: 'stone' });
  // 孔雀石：铜的伴生矿，绿色条带状，破坏后直接掉粗铜（比铜矿石更慷慨）
  cube(
    'malachite_ore',
    '孔雀石矿石',
    {},
    { id: 332, hardness: 2.5, drops: [{ name: 'item:raw_copper', min: 2, max: 3 }] },
  );
  // ---- 农夫乐事（1.6.9，id 333~348 末位追加，旧存档 edits 差分保持有效） ----
  // 铜矿工艺与青铜时代收尾于 332，农夫乐事占用 333~348，原版体验还原工程占用 349~357；
  // mod 分配器起点随之后移到 358（容量 65178）。
  // 沃土：泥土 + 肥料的产物，作物在上面生长概率翻倍（见 botany.tickCrop）
  cube(
    'rich_soil',
    '沃土',
    { top: 'rich_soil_top', bottom: 'dirt', side: 'rich_soil_side' },
    { id: 333, sound: 'dirt', hardness: 0.6 },
  );
  // 四种蔬菜作物：三个生长阶段的十字面方块（方块名带 _stageN 后缀，避免与同名食材物品撞名）
  const crop = (name: string, label: string, id: number, crossHeight: number, harvest: string, ripe: boolean) =>
    reg.register({
      id,
      name,
      label,
      shape: 'cross',
      solid: false,
      opaque: false,
      liquid: false,
      transparentPass: false,
      lightEmission: 0,
      hardness: 0,
      sound: 'plant',
      tiles: { top: name, bottom: name, side: name },
      crossHeight,
      // 未成熟只掉种子（可重新种下）；成熟掉食材 + 2 份种子
      drops: ripe
        ? [{ name: `item:${harvest}` }, { name: `item:${harvest}_seeds`, count: 2 }]
        : [{ name: `item:${harvest}_seeds` }],
    });
  crop('tomato_stage0', '番茄苗', 334, 0.3, 'tomato', false);
  crop('tomato_stage1', '番茄株', 335, 0.6, 'tomato', false);
  crop('tomato_stage2', '成熟番茄', 336, 0.9, 'tomato', true);
  crop('cabbage_stage0', '卷心菜苗', 337, 0.25, 'cabbage', false);
  crop('cabbage_stage1', '卷心菜', 338, 0.5, 'cabbage', false);
  crop('cabbage_stage2', '成熟卷心菜', 339, 0.75, 'cabbage', true);
  crop('onion_stage0', '洋葱苗', 340, 0.25, 'onion', false);
  crop('onion_stage1', '洋葱', 341, 0.5, 'onion', false);
  crop('onion_stage2', '成熟洋葱', 342, 0.7, 'onion', true);
  crop('corn_stage0', '玉米苗', 343, 0.4, 'corn', false);
  crop('corn_stage1', '玉米秆', 344, 0.75, 'corn', false);
  crop('corn_stage2', '成熟玉米', 345, 1, 'corn', true);
  // 厨房三件套：灶台（热源）/ 汤锅（烹饪容器）/ 砧板（切配台）
  cube('stove', '灶台', { top: 'stove_top', bottom: 'stove_side', side: 'stove_side' }, { id: 346, hardness: 2.5 });
  cube(
    'cooking_pot',
    '汤锅',
    { top: 'cooking_pot_top', bottom: 'cooking_pot_bottom', side: 'cooking_pot_side' },
    { id: 347, hardness: 2 },
  );
  cube(
    'cutting_board',
    '砧板',
    { top: 'cutting_board_top', bottom: 'cutting_board_side', side: 'cutting_board_side' },
    { id: 348, sound: 'wood', hardness: 1.5 },
  );
  // ---- 原版体验还原工程（1.6.8-alpha.2，id 349~357 末位追加，顺延自农夫乐事 333~348）----
  // ---- 原版体验还原工程（1.6.8-alpha.2，id 349~357 末位追加）----
  // 床：半高板状（slab），需下方支撑；生存模式右键设重生点，夜晚就寝跳到日出。
  // 明确简化：单格无方向——引擎按方块 id 存格、无 per-cell 元数据，不做两格床与朝向。
  reg.register({
    id: 349,
    name: 'bed',
    label: '床',
    shape: 'slab',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 0,
    hardness: 0.5,
    sound: 'cloth',
    tiles: { top: 'bed_top', bottom: 'bed_bottom', side: 'bed_side' },
    drops: [{ name: 'self' }],
  });
  // ---- 原版体验还原工程 PR-4：农作物（id 350~357 末位追加）----
  // 两阶段作物（苗 → 成熟），生长规则见 world/crops.ts + Botany.tickCrop；
  // 瓜类为「藤 + 果」，与南瓜同构但独立 id，避免共用南瓜藤。
  plant('carrot_seedling', '胡萝卜苗', [], { id: 350, crossHeight: 0.45 });
  plant('carrot', '胡萝卜（成熟）', [{ name: 'item:carrot', min: 1, max: 2 }], { id: 351, crossHeight: 0.85 });
  plant('potato_seedling', '土豆苗', [], { id: 352, crossHeight: 0.45 });
  plant('potato', '土豆（成熟）', [{ name: 'item:potato', min: 1, max: 2 }], { id: 353, crossHeight: 0.85 });
  plant('beetroot_seedling', '甜菜苗', [], { id: 354, crossHeight: 0.45 });
  plant(
    'beetroot',
    '甜菜根（成熟）',
    [
      { name: 'item:beetroot', count: 1 },
      { name: 'item:beetroot_seeds', min: 1, max: 2 },
    ],
    { id: 355, crossHeight: 0.8 },
  );
  plant('melon_stem', '西瓜藤', [{ name: 'self' }], { id: 356, crossHeight: 0.7 });
  cube(
    'melon',
    '西瓜',
    { top: 'melon_top', bottom: 'melon_bottom', side: 'melon_side' },
    {
      id: 357,
      sound: 'plant',
      hardness: 0.6,
      drops: [
        { name: 'item:melon_slice', min: 3, max: 7 },
        { name: 'item:melon_seeds', min: 1, max: 2 },
      ],
    },
  );
  // 绘画台：右键打开 16×16 像素画板（画本身是独立渲染实体，不占方块 id / 朝向元数据）
  cube(
    'painting_table',
    '绘画台',
    { top: 'painting_table_top', bottom: 'painting_table_side', side: 'painting_table_side' },
    { id: 358, hardness: 2, sound: 'wood' },
  );
  // ---- 村民职业与工作站（1.6.9-alpha.3，id 359~364 末位追加，旧存档 edits 差分保持有效） ----
  // 绘画台收尾于 358，本段从 359 起；mod 分配器起点随之后移到 365（容量 65171）。
  // 工作站由村庄布局摆放（world/structures.ts 的 villageLayout），也可合成；
  // 铁砧 / 熏肉炉带炉火余温的自发光，夜里村庄多一层暖光。
  cube(
    'farmer_station',
    '农具台',
    { top: 'farmer_station_top', bottom: 'station_base', side: 'farmer_station_side' },
    { id: 359, hardness: 2.5, sound: 'wood' },
  );
  // 村民站的「铁砧」实为原版口径的锻造台（smithing table），改名避免与 P5-3 的真铁砧撞名；
  // id 360 不变，只改显示名。真铁砧见本文件末尾 id 379。
  cube(
    'smith_station',
    '锻造台',
    { top: 'smith_station_top', bottom: 'station_base', side: 'smith_station_side' },
    { id: 360, hardness: 3.5, sound: 'stone', lightEmission: 13 },
  );
  cube(
    'fisher_station',
    '晒鱼架',
    { top: 'fisher_station_top', bottom: 'station_base', side: 'fisher_station_side' },
    { id: 361, hardness: 2, sound: 'wood' },
  );
  cube(
    'butcher_station',
    '熏肉炉',
    { top: 'butcher_station_top', bottom: 'station_base', side: 'butcher_station_side' },
    { id: 362, hardness: 3, sound: 'stone', lightEmission: 12 },
  );
  cube(
    'librarian_station',
    '讲台',
    { top: 'librarian_station_top', bottom: 'station_base', side: 'librarian_station_side' },
    { id: 363, hardness: 2.5, sound: 'wood' },
  );
  cube(
    'cartographer_station',
    '制图台',
    { top: 'cartographer_station_top', bottom: 'station_base', side: 'cartographer_station_side' },
    { id: 364, hardness: 2.5, sound: 'wood' },
  );

  // ---- 动态海洋与更真实的岛屿（id 365~376，末位追加；原清单 driftwood 已在热带风光段注册，跳过，改由 seashell 补齐第 12 个） ----
  // 潮间带：退潮后露出的湿沙、潮池与附礁生物床
  cube('wet_sand', '湿沙', {}, { id: 365, sound: 'sand', hardness: 0.6 });
  cube(
    'tide_pool',
    '潮池',
    {},
    {
      id: 366,
      solid: false,
      opaque: false,
      transparentPass: true,
      sound: 'liquid',
      hardness: 0.5,
      drops: [],
    },
  );
  cube('barnacle_rock', '藤壶岩', {}, { id: 367, sound: 'stone', hardness: 1.6 });
  cube('mussel_bed', '贻贝床', {}, { id: 368, sound: 'stone', hardness: 0.8 });
  // 火山岛与礁盘：玄武岩 / 浮石 / 鸟粪岩 / 珊瑚碎屑
  cube('basalt', '玄武岩', {}, { id: 369, sound: 'stone', hardness: 2.2 });
  cube('pumice', '浮石', {}, { id: 370, sound: 'stone', hardness: 0.6 });
  cube(
    'guano_rock',
    '鸟粪岩',
    {},
    { id: 371, sound: 'dirt', hardness: 0.9, drops: [{ name: 'self' }, { name: 'item:fertilizer', chance: 0.4 }] },
  );
  cube('coral_rubble', '珊瑚碎屑', {}, { id: 372, sound: 'stone', hardness: 1 });
  // 结构用：灯塔灯（自发光），塔顶照明
  cube('lighthouse_lamp', '灯塔灯', {}, { id: 373, lightEmission: 15, sound: 'glass', hardness: 0.5 });
  // 棕榈叶（十字面装饰）与海玻璃
  reg.register({
    id: 374,
    name: 'palm_frond',
    label: '棕榈叶',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 0,
    hardness: 0,
    sound: 'plant',
    tiles: { top: 'palm_frond', bottom: 'palm_frond', side: 'palm_frond' },
    crossHeight: 0.9,
  });
  cube(
    'sea_glass',
    '海玻璃',
    {},
    {
      id: 375,
      opaque: false,
      transparentPass: true,
      cullSame: true,
      sound: 'glass',
      hardness: 0.4,
      drops: [{ name: 'self' }],
    },
  );
  // 贝壳堆：退潮后的潮间带可采集，呼应"退潮捡贝"
  cube('seashell', '贝壳堆', {}, { id: 376, sound: 'sand', hardness: 0.4, drops: [{ name: 'self' }] });

  // ---- 基础体验还原工程 第二轮（1.6.10-alpha.2，id 377 末位追加）----
  // 箱子：27 格储物方块实体（状态见 player/chest.ts，经存档 `chests` 字段持久化），
  // 右键打开储物面板；不参与朝向元数据，四面共用侧面纹理。
  cube(
    'chest',
    '箱子',
    { top: 'chest_top', bottom: 'chest_top', side: 'chest_side' },
    { id: 377, hardness: 2, sound: 'wood' },
  );

  // ---- 附魔台与铁砧（1.6.11-alpha.1 P5-3，id 378~379 末位追加；mod 起点随后顺延到 380）----
  // 附魔台：右键打开三选一附魔面板（青金石 + 经验等级消耗）；结果确定
  // （world seed + 台坐标 + 累计操作序号，哈希抽取，无 Math.random）。
  cube(
    'enchanting_table',
    '附魔台',
    { top: 'enchanting_table_top', bottom: 'enchanting_table_side', side: 'enchanting_table_side' },
    { id: 378, hardness: 5, sound: 'stone', drops: [{ name: 'self' }] },
  );
  // 铁砧：素材合并修理 + 附魔转移；经验成本含「重复使用惩罚」（每次操作累乘递增，封顶）。
  cube(
    'anvil',
    '铁砧',
    { top: 'anvil_top', bottom: 'anvil_base', side: 'anvil_side' },
    {
      id: 379,
      hardness: 5,
      sound: 'stone',
      drops: [{ name: 'self' }],
    },
  );

  // ---- 薄雪层（P4-G，id 380 末位追加；P5-13 变体占 381..387，mod 起点顺延到 388）----
  // 原版雪片层的地表薄覆盖：几何是贴在地表上的 1/8 高开口薄壳（LAYER_BOUNDS），
  // 非实心、不参与碰撞（避免整格抬升玩家），不遮光；失支撑随 FallingSystem 连带掉落。
  // P5-13 多层堆叠：2..8 层的变体由 src/world/snowLayer.ts 的 registerSnowLayerVariants
  // 在启动时末位追加（显式 id 381..387，层级编码进 id），随后 mod 起点顺延到 388。
  reg.register({
    id: 380,
    name: 'snow_layer',
    label: '薄雪',
    shape: 'layer',
    solid: false,
    opaque: false,
    cullSame: true,
    liquid: false,
    transparentPass: false,
    lightEmission: 0,
    hardness: 0.2,
    sound: 'cloth',
    lightPass: true,
    layerLevel: 1,
    tiles: { top: 'snow_layer', bottom: 'snow_layer', side: 'snow_layer' },
    drops: [{ name: 'self' }],
  });

  // ---- 潮涌核心（P7-2，id 388 末位追加）----
  // 水下方块：放进水体且正下方实心即「激活」，半径 CONDUIT_RANGE 格内玩家获得
  // haste（挖掘加速）与 waterBreathing（延缓溺水）；自发光（lightEmission 15）。
  // 交互与增益逻辑见 src/world/conduit.ts 与 player/player.ts。
  cube(
    'conduit',
    '潮涌核心',
    {},
    { id: 388, lightEmission: 15, sound: 'stone', hardness: 1.5, drops: [{ name: 'self' }] },
  );

  // ---- 信标（P8-A，id 389 末位追加）----
  // 放在矿物块金字塔顶端且头顶无实体遮挡即「激活」：作用半径内玩家获得 haste，
  // 四级金字塔额外授予 regeneration；扫描 / 增益 / 光束见 src/world/beacon.ts 与 gfx/beaconBeam.ts。
  cube('beacon', '信标', {}, { id: 389, lightEmission: 15, sound: 'stone', hardness: 3, drops: [{ name: 'self' }] });

  // ---- 行星式内容更新（1.6.12，id 390~425 末位追加；mod 起点随后顺延到 426）----
  // 主题：庆祝行星世界本身——陨星材料链、星辉生态、极光冻原与观星天象。
  // 陨星链（8）：陨渣地表、陨星岩 / 陨铁矿（掉落粗星铁）、陨星砖、錾制、星铁块、陨击玻璃、陨星柱
  cube('meteor_slag', '陨渣块', {}, { id: 390, hardness: 1.8 });
  cube('meteorite_rock', '陨星岩', {}, { id: 391, hardness: 2.2 });
  cube('meteorite_iron_ore', '陨铁矿石', {}, { id: 392, hardness: 3, drops: [{ name: 'item:raw_star_iron' }] });
  cube('meteorite_bricks', '陨星砖', {}, { id: 393, hardness: 2.4 });
  cube('chiseled_meteorite', '錾制陨星岩', {}, { id: 394, hardness: 2.4 });
  cube('star_iron_block', '星铁块', {}, { id: 395, hardness: 4, sound: 'stone' });
  cube(
    'crater_glass',
    '陨击玻璃',
    {},
    {
      id: 396,
      opaque: false,
      transparentPass: true,
      lightEmission: 3,
      sound: 'glass',
      hardness: 0.4,
    },
  );
  cube('meteorite_pillar', '陨星柱', {}, { id: 397, hardness: 2.6 });
  // 天象工艺（5）：星砂（熔成星璃）、星璃、星灯、极光灯、观星台（星辉遗迹的中央台座）
  cube('starry_sand', '星砂', {}, { id: 398, sound: 'sand', hardness: 0.5, falling: true });
  cube(
    'star_glass',
    '星璃',
    {},
    { id: 399, opaque: false, transparentPass: true, lightEmission: 4, sound: 'glass', hardness: 0.35, drops: [] },
  );
  cube('star_lamp', '星灯', {}, { id: 400, lightEmission: 15, sound: 'glass', hardness: 0.4 });
  cube('aurora_lantern', '极光灯', {}, { id: 401, lightEmission: 14, sound: 'glass', hardness: 0.4 });
  cube(
    'astronomy_table',
    '观星台',
    { top: 'astronomy_table_top', bottom: 'astronomy_table_side', side: 'astronomy_table_side' },
    { id: 402, hardness: 5 },
  );
  // 极光冻原（7）：永冻土、极光冰、极光苔、霜地衣、极光晶簇（掉极光碎片）、极地蕨、冰晶丛
  cube('permafrost', '永冻土', {}, { id: 403, sound: 'dirt', hardness: 0.7 });
  cube('aurora_ice', '极光冰', {}, { id: 404, lightEmission: 6, sound: 'glass', hardness: 0.6 });
  plant('aurora_moss', '极光苔', undefined, { id: 405, lightEmission: 4, crossHeight: 0.34 });
  plant('frost_lichen', '霜地衣', undefined, { id: 406, crossHeight: 0.5 });
  plant('aurora_crystal', '极光晶簇', [{ name: 'item:aurora_shard', min: 1, max: 2 }], {
    id: 407,
    lightEmission: 11,
    crossHeight: 0.7,
  });
  plant('polar_fern', '极地蕨', undefined, { id: 408, crossHeight: 0.7 });
  plant('ice_shards', '冰晶丛', undefined, { id: 409, lightEmission: 7, crossHeight: 0.6 });
  // 星辉草甸（8）：荧光草、星辰花、月见菊、星莓丛（掉星莓）、星辉晶簇（掉星尘）、月华石三件
  plant('glow_grass', '荧光草', undefined, { id: 410, lightEmission: 2 });
  plant('starwort', '星辰花', undefined, { id: 411 });
  plant('moon_daisy', '月见菊', undefined, { id: 412 });
  plant('starberry_bush', '星莓丛', [{ name: 'self' }, { name: 'item:starberry', count: 2 }], {
    id: 413,
    crossHeight: 0.7,
  });
  plant('star_crystal', '星辉晶簇', [{ name: 'item:star_dust', min: 1, max: 2 }], {
    id: 414,
    lightEmission: 10,
    crossHeight: 0.7,
  });
  cube('moonlit_stone', '月华石', {}, { id: 415, hardness: 1.8 });
  cube('polished_moonlit', '磨制月华石', {}, { id: 416, hardness: 2 });
  cube('moonlit_bricks', '月华砖', {}, { id: 417, hardness: 2 });
  // 星辉礁（4）：星辉珊瑚、珊瑚扇（水生）、荧光海葵（概率掉星珠）、星珠块
  cube('star_coral', '星辉珊瑚', {}, { id: 418, hardness: 1.5 });
  reg.register({
    id: 419,
    name: 'star_coral_fan',
    label: '星辉珊瑚扇',
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 0,
    hardness: 0,
    sound: 'plant',
    waterPlant: true,
    tiles: { top: 'star_coral_fan', bottom: 'star_coral_fan', side: 'star_coral_fan' },
    crossHeight: 0.7,
    drops: [{ name: 'star_coral_fan' }],
  });
  plant('glow_anemone', '荧光海葵', [{ name: 'item:star_pearl', chance: 0.35 }], {
    id: 420,
    waterPlant: true,
    crossHeight: 1,
    lightEmission: 6,
  });
  cube('star_pearl_block', '星珠块', {}, { id: 421, hardness: 1.2, sound: 'stone' });
  // 通用星辉建材（4）：极光晶砖、星辉石砖、錾制星辉石、熔渣堆
  cube('aurora_tile', '极光晶砖', {}, { id: 422, hardness: 1.8 });
  cube('starstone_bricks', '星辉石砖', {}, { id: 423, hardness: 2 });
  cube('chiseled_starstone', '錾制星辉石', {}, { id: 424, hardness: 2 });
  cube('slag_pile', '熔渣堆', {}, { id: 425, hardness: 1.4 });

  // ---- 溶洞更新（1.6.13，id 426~457 末位追加；mod 起点随后顺延到 458）----
  // 主题：喀斯特溶洞——石灰岩 / 钙华 / 滴石建材，溶洞晶簇与荧光生态，地下暗河与溶洞厅。
  // 溶洞石材（12）：石灰岩五件套 + 钙华三件套 + 滴石岩 + 方解石 + 方解石砖 + 暗河石
  cube('limestone', '石灰岩', {}, { id: 426, hardness: 1.5 });
  cube('polished_limestone', '磨制石灰岩', {}, { id: 427, hardness: 1.8 });
  cube('limestone_bricks', '石灰岩砖', {}, { id: 428, hardness: 1.8 });
  cube('chiseled_limestone', '錾制石灰岩', {}, { id: 429, hardness: 1.8 });
  cube('limestone_pillar', '石灰岩柱', {}, { id: 430, hardness: 1.8 });
  cube('travertine', '钙华', {}, { id: 431, hardness: 1.6 });
  cube('polished_travertine', '磨制钙华', {}, { id: 432, hardness: 1.8 });
  cube('travertine_bricks', '钙华砖', {}, { id: 433, hardness: 1.8 });
  cube('dripstone_block', '滴石岩', {}, { id: 434, hardness: 1.4 });
  cube('calcite', '方解石', {}, { id: 435, hardness: 1.8 });
  cube('calcite_bricks', '方解石砖', {}, { id: 436, hardness: 1.8 });
  cube('river_stone', '暗河石', {}, { id: 437, hardness: 1.6 });
  // 溶洞矿脉与晶簇（4）：方解石矿石掉方解石碎片；溶洞晶块 / 晶簇自发光
  cube(
    'calcite_ore',
    '方解石矿石',
    {},
    { id: 438, hardness: 3, drops: [{ name: 'item:calcite_shard', min: 1, max: 2 }] },
  );
  cube(
    'cave_crystal_block',
    '溶洞晶块',
    {},
    {
      id: 439,
      lightEmission: 7,
      sound: 'glass',
      hardness: 1.5,
      drops: [{ name: 'item:calcite_shard', min: 1, max: 2 }],
    },
  );
  plant(
    'karst_crystal',
    '溶洞晶簇',
    [
      { name: 'item:calcite_shard', min: 1, max: 2 },
      { name: 'item:cave_pearl', chance: 0.2 },
    ],
    { id: 440, lightEmission: 12, crossHeight: 0.7 },
  );
  cube('cave_moss_block', '溶洞苔块', {}, { id: 441, lightEmission: 9, sound: 'plant', hardness: 0.5 });
  // 溶洞生态（8）：溶洞苔 / 洞穴蕨 / 洞穴菇 / 菇盖块 / 钟乳石 / 石笋 / 滴藤 / 盲苇
  plant('cave_moss', '溶洞苔', undefined, { id: 442, lightEmission: 5, crossHeight: 0.34 });
  plant('cave_fern', '洞穴蕨', undefined, { id: 443, crossHeight: 0.7 });
  plant('cave_mushroom', '洞穴菇', [{ name: 'self' }, { name: 'item:glowcap', count: 1 }], {
    id: 444,
    lightEmission: 6,
    crossHeight: 0.6,
  });
  cube('mushroom_cap_block', '菇盖块', {}, { id: 445, lightEmission: 4, sound: 'plant', hardness: 0.4 });
  plant('stalactite', '钟乳石', undefined, {
    id: 446,
    crossHeight: 0.9,
    hanging: true,
    sound: 'stone',
    hardness: 0.5,
  });
  plant('stalagmite', '石笋', undefined, { id: 447, crossHeight: 0.85, sound: 'stone', hardness: 0.5 });
  plant('drip_vine', '滴藤', undefined, { id: 448, crossHeight: 0.9, hanging: true });
  plant('blind_reed', '盲苇', undefined, { id: 449, crossHeight: 1 });
  // 溶洞建材与光源（8）：溶洞灯 / 荧光灯 / 滴石砖三件 / 磨制暗河石 / 暗河石砖 / 溶洞珍珠块
  cube('cave_lantern', '溶洞灯', {}, { id: 450, lightEmission: 14, sound: 'glass', hardness: 0.4 });
  cube('glow_lamp', '荧光灯', {}, { id: 451, lightEmission: 15, sound: 'glass', hardness: 0.4 });
  cube('dripstone_bricks', '滴石砖', {}, { id: 452, hardness: 1.8 });
  cube('chiseled_dripstone', '錾制滴石', {}, { id: 453, hardness: 1.8 });
  cube('dripstone_pillar', '滴石柱', {}, { id: 454, hardness: 1.8 });
  cube('polished_river_stone', '磨制暗河石', {}, { id: 455, hardness: 1.8 });
  cube('river_stone_bricks', '暗河石砖', {}, { id: 456, hardness: 1.8 });
  cube('cave_pearl_block', '溶洞珍珠块', {}, { id: 457, hardness: 1.2, sound: 'stone' });
  // ---- 岩浆湖洞与熔岩喷涌（1.6.14，id 458~465 末位追加）----
  // 主题：岩浆湖 / 岩浆洞建材与晶簇、岩浆块与喷涌口、黑石。lava 是新增的岩浆液体，
  // 复用既有 liquid / transparentPass / 光照管线渲染与游泳，危害与引燃走 LavaSystem。
  cube(
    'lava',
    '岩浆',
    { top: 'lava_top', bottom: 'lava_bottom', side: 'lava_side' },
    {
      id: 458,
      solid: false,
      opaque: false,
      liquid: true,
      transparentPass: true,
      lightEmission: 15,
      hardness: 100,
      drops: [],
    },
  );
  cube(
    'magma_block',
    '岩浆块',
    {},
    {
      id: 459,
      hardness: 0.5,
      lightEmission: 4,
      drops: [{ name: 'item:magma_clump' }],
    },
  );
  cube('lava_stone', '熔岩石', {}, { id: 460, hardness: 2, lightEmission: 1 });
  cube('lava_bricks', '熔岩砖', {}, { id: 461, hardness: 2 });
  cube('magma_bricks', '岩浆砖', {}, { id: 462, hardness: 2, lightEmission: 2 });
  cube('lava_fountain', '熔岩喷涌口', {}, { id: 463, hardness: 3, lightEmission: 12 });
  plant('magma_crystal', '岩浆晶簇', [{ name: 'item:lava_shard', min: 1, max: 2 }], {
    id: 464,
    lightEmission: 12,
    crossHeight: 0.7,
  });
  cube('blackstone', '黑石', {}, { id: 465, hardness: 1.5 });

  // ---- 流水家族（「生存模式更新」v1.6.14，id 466~472 末位追加）----
  // 381~387 由 registerSnowLayerVariants 在启动时装填雪层变体，此处显式跳过该段。
  // 全部 liquid=true、复用水源 water 贴图（不新增水体 tile、不改水体 shader 通道）：
  // 因此游泳 / 缺氧 / AI 避水 / 火焰遇水熄灭等所有按 def.liquid 判定的系统天然覆盖流水。
  // 编码进独立方块 id 而非旁路状态表：直接借既有 world.edits 差分（v3 palette 存方块名）
  // 持久化，并经 editHook 自动同步联机访客（不升 PROTOCOL_VERSION）。
  for (let level = 1; level <= FLOW_MAX_LEVEL; level++) {
    reg.register({
      id: FLOW_WATER_BASE_ID + (level - 1),
      name: flowWaterName(level),
      label: `流水 ${level}`,
      shape: 'cube',
      solid: false,
      opaque: false,
      liquid: true,
      transparentPass: true,
      lightEmission: 0,
      hardness: 100,
      sound: 'liquid',
      tiles: { top: 'water', bottom: 'water', side: 'water' },
      drops: [],
      fluidLevel: level,
      hidden: true,
    });
  }

  // ---- 内容更新「灌木丛与草丛」（id 473~479 末位追加，旧存档 edits 差分保持有效）----
  // 灌木丛：可采集坚果 / 浆果的灌木植物，生长于草地与林地，群系自然生成。
  // 与 rose_bush / sweet_berry_bush 同口径：果实有自己的颜色，不参与群系染色。
  plant('hazel_bush', '榛子灌木', [{ name: 'self' }, { name: 'item:hazelnut', chance: 0.5 }], { id: 473 });
  plant('currant_bush', '红醋栗灌木', [{ name: 'self' }, { name: 'item:currant', chance: 0.5 }], { id: 474 });
  plant('gooseberry_bush', '醋栗灌木', [{ name: 'self' }, { name: 'item:gooseberry', chance: 0.5 }], { id: 475 });
  // 草丛：低矮丛生观赏草，装饰草地与草甸，可由草方块蔓延生长。
  plant('blue_fescue', '蓝羊茅', undefined, { id: 476, tint: true });
  plant('tufted_hairgrass', '丛生发草', undefined, { id: 477, tint: true });
  plant('fountain_grass', '狼尾草', undefined, { id: 478, tint: true, crossHeight: 0.9 });
  plant('clumping_grass', '丛生草', undefined, { id: 479, tint: true });
}
