import * as THREE from 'three';
import type { SoundEngine } from '../audio/sound';
import type { AAMode, Engine } from '../core/engine';
import type { MesherThreads, QualityMode } from '../core/options';
import type { RegisterOptions } from '../core/registry';
import { type FlammableEntry, type FoodValueEntry, flammableRegistry, foodRegistry } from '../core/tuning';
import type { GameMode } from '../core/types';
import { RELEASE, VERSION } from '../core/version';
import type { DiagnosticReport } from '../diagnostics/RuntimeDiagnostics';
import type { Entity, EntityManager, EntityType } from '../entity/entity';
import type { TextureAtlas } from '../gfx/atlas';
import type { Sky } from '../gfx/sky';
import type { TileSpec } from '../gfx/tileSpec';
import { type Recipe, recipeRegistry } from '../player/crafting';
import type { Player } from '../player/player';
import { type FuelEntry, fuelRegistry, type SmeltEntry, smeltRegistry } from '../player/smelting';
import type { SurvivalState } from '../player/survival';
import { downloadSave, type ISaveProvider, parseSaveFile, type SaveData } from '../save/save';
import type {
  AnyEventHandler,
  EventChannel,
  EventChannelOptions,
  EventService,
  EventStats,
  GameEvents,
} from '../services/events';
import type {
  ExtensionInfo,
  ExtensionRegistry,
  ExtensionStats,
  PluginDefinition,
  PluginRecord,
  PluginService,
  PluginStats,
  WorldgenColumnPayload,
} from '../services/plugins';
import type { WasmBenchmark, WasmModuleInfo, WasmRuntime, WasmStats, WasmStatus } from '../wasm/runtime';
import type { AtmosphereSnapshot } from '../world/atmosphere';
import type { BlockDefinition, BlockInput, BlockRegistry } from '../world/blocks';
import type { Botany, BotanyStats } from '../world/botany';
import type { ChunkManager } from '../world/chunkManager';
import type { BiomeId, ColumnInfo, IWorldGenerator } from '../world/generator';
import type { WorldDescriptor } from '../world/planet';
import type { PlantRule, PlantRuleInfo } from '../world/plantRules';
import type { PlantTrait } from '../world/plantTraits';
import type { RayHit, World } from '../world/world';

/**
 * 行星拓扑的门面适配面。planet 由行星世界模块挂载；这里全部按可选能力读取，
 * 以便旧版 World / 测试存根无需构造完整拓扑也能通过类型检查。
 */
interface PlanetAPI {
  readonly descriptor?: WorldDescriptor;
  readonly info?: () => WorldDescriptor;
  readonly canonical?: (x: number, z: number) => { x: number; z: number };
  readonly distance?: (x1: number, z1: number, x2: number, z2: number) => number;
  readonly latitude?: (z: number) => number;
}

function planetOf(world: World): PlanetAPI | undefined {
  return (world as World & { planet?: PlanetAPI }).planet;
}

/**
 * 摄影模式对外视图。组装根注入运行时实例，门面只做转发：
 * 时间 / 天气预览不写存档，截图只留在 lastDataUrl 里。
 */
export interface PhotoAPI {
  readonly active: boolean;
  readonly savedDayTime: number | null;
  readonly savedDayCount: number | null;
  lastDataUrl: string;
  enter(): boolean;
  exit(): void;
  update(dt: number): void;
  requestCapture(withStamp: boolean): void;
  setTimePreset(): void;
  cycleWeather(): void;
  toggleStamp(): void;
}

/**
 * 引擎的只读诊断视图（v1.6.6 治理收口）。
 *
 * 旧契约把整个 Engine 实例暴露给插件（`engine: Engine`），等于零权限即可
 * dispose() / start()、注入 onRawFrame 每帧钩子、拿 scene / renderer / camera /
 * systems、改 paused / cameraOwner。现在只保留少量只读标量，句柄与写入口一律不开放；
 * 宿主（window.CraftAPI）拿到的仍是完整实例——收窄只发生在 scopeAPI 的插件视图。
 */
export interface EngineView {
  readonly isMobile: boolean;
  readonly fps: number;
  readonly elapsed: number;
  readonly basePixelRatio: number;
  readonly aaMode: AAMode;
}

/**
 * 公开扩展门面（挂载到 window.CraftAPI）。
 *
 * v1.2.0 起它不再自己实现扩展机制，而只是「服务层」的薄适配：
 * 事件能力来自 EventService，插件能力来自 PluginService，业务能力来自组装根注入的依赖。
 * 旧版 22 项能力（on/off/emit/registerBlock/... /engine/blocks）签名完全保留。
 */
export interface CraftAPI {
  version: string;
  /** 正式里程碑版本（vN），与迭代版本 version 相互独立 */
  release: string;
  /**
   * 注册新方块（tiles 必须是已注册纹理名）。
   * mod 方块用命名空间名 `<modid>:<name>` 注册，**不要传 id**——注册表从 201 起
   * 按注册顺序自动分配；内置风格的裸名仍可显式传 id。
   */
  registerBlock(input: BlockInput): BlockDefinition;
  /**
   * 注册自定义 16×16 像素纹理。两种入参：
   * - 函数：逐像素 painter（内置 / 老插件用）；
   * - `TileSpec` 参数化描述（mod 数据包用）：校验不过直接抛错，且不占图集格位。
   * 名字支持命名空间（`my_mod:ruby_block`），权限沿用 `blocks:register`。
   */
  registerTile(
    name: string,
    painterOrSpec:
      | ((setPixel: (x: number, y: number, hex: number, alpha?: number) => void, rng: () => number) => void)
      | TileSpec,
  ): void;
  /** 注册新实体类型 */
  registerEntity(type: EntityType): void;
  /**
   * 注册合成配方。id 重复抛错（错误里报出冲突的两个来源）；
   * 传 `{ override: true }` 显式覆盖同 id 的内置 / 其它 mod 配方。
   * 配方的 `priority` 决定匹配顺序（大的先命中），覆盖内置时通常要一起给。
   */
  registerRecipe(recipe: Recipe, options?: RegisterOptions): Recipe;
  /** 注册熔炼配方（entry.id 为输入材料名，entry.output 为产物材料名） */
  registerSmelt(entry: SmeltEntry, options?: RegisterOptions): SmeltEntry;
  /** 注册燃料（entry.id 为燃料材料名，entry.units 为可烧炼件数） */
  registerFuel(entry: FuelEntry, options?: RegisterOptions): FuelEntry;
  /** 注册食物数值（entry.id 为物品名，不带 'item:' 前缀） */
  registerFood(entry: FoodValueEntry, options?: RegisterOptions): FoodValueEntry;
  /** 注册可燃方块（entry.id 为方块名，entry.chance 为引燃概率 0~1） */
  registerFlammable(entry: FlammableEntry, options?: RegisterOptions): FlammableEntry;
  /** 替换世界生成器（只影响未生成的区块） */
  setGenerator(gen: IWorldGenerator): void;
  /**
   * 注册事务：把一批注册调用合并成一次末尾刷新（v1.6.6）。
   *
   * 默认每次 register* 都会立即触发宿主刷新（Worker 网格配置重建 + HUD 面板 /
   * JEI 索引重建）；批量注册 mod 内容时这是「注册数 × 全量重建」。用本方法包住
   * 连续注册后，方块 / 纹理侧与数据表侧各在退出时刷新一次。
   *
   * - 注册表写入仍逐条同步生效，被延迟的只是消费方刷新，steps 内部读取注册表 /
   *   存档不受影响；
   * - 嵌套批次只在最外层结束时刷新；steps 抛错也会刷新已执行的注册（finally）；
   * - 权限逐项生效：未声明的写入口依旧抛错。插件启用路径由宿主统一套用 `batchAsync`
   *   （对异步 setup 也安全），插件自身通常无需再包一层；需要精细控制时仍可嵌套使用。
   */
  batch<T>(steps: () => T): T;
  /**
   * 异步注册事务（v1.6.6）：与 `batch` 同语义，但批次覆盖到 Promise settle。
   *
   * `batch` 的 finally 在 steps 返回 Promise 时就会执行，await 之后的注册不再被合并；
   * async setup / 异步加载 mod 内容请用本方法。resolve / reject / 同步抛错都会在
   * 退出时刷新已执行的注册。
   */
  batchAsync<T>(steps: () => Promise<T>): Promise<T>;
  /** 事件订阅，返回取消函数 */
  on<K extends keyof GameEvents>(type: K, fn: (p: GameEvents[K]) => void): () => void;
  off<K extends keyof GameEvents>(type: K, fn: (p: GameEvents[K]) => void): void;
  emit<K extends keyof GameEvents>(type: K, payload: GameEvents[K]): void;

  /** v1.2.0：事件服务视图（作用域订阅、异步等待、派发统计、全局观测） */
  events: {
    /** options.canEmit 用于创建受权限约束的插件通道（默认放行） */
    scope(ns: string, options?: EventChannelOptions): EventChannel;
    stats(): EventStats;
    onAny(fn: AnyEventHandler): () => void;
    waitFor<K extends keyof GameEvents>(type: K, timeoutMs?: number): Promise<GameEvents[K]>;
  };

  /** v1.2.0：插件服务（注册 / 启用 / 停用 / 卸载 / 列表） */
  plugins: {
    register(def: PluginDefinition): PluginRecord;
    enable(id: string): Promise<void>;
    disable(id: string): void;
    unload(id: string): void;
    list(): PluginRecord[];
    get(id: string): PluginRecord | undefined;
    reload(id: string): Promise<void>;
    enableAll(): Promise<void>;
    stats(): PluginStats;
    install(source: string): PluginRecord;
    findByCapability(capability: string): string[];
  };

  /** 实验性功能：WebAssembly 运行时视图（开关由设置页「实验性内容」控制） */
  wasm: {
    status(): WasmStatus;
    stats(): WasmStats;
    benchmark(iterations?: number): WasmBenchmark | null;
    setEnabled(v: boolean): WasmStatus;
    listModules(): WasmModuleInfo[];
    call(name: string, ...args: number[]): number;
    callModule(id: string, fn: string, ...args: number[]): number;
    registerModule(id: string, data: Uint8Array | ArrayBuffer | string): WasmModuleInfo;
    unregisterModule(id: string): boolean;
  };

  /** 实验性功能：扩展点注册表视图（只读查询，注册请通过 ctx.extensions） */
  extensions: {
    points(): ExtensionInfo[];
    stats(): ExtensionStats;
    has(point: string): boolean;
    list(point?: string): ExtensionInfo[];
  };

  /** v1.4.3：生态扩展点。插件注册植物特性与生态规则（需 botany:register 权限） */
  botany: {
    registerPlant(name: string, trait: PlantTrait): void;
    unregisterPlant(name: string): void;
    registerRule(rule: PlantRule): void;
    unregisterRules(owner: string): number;
    listRules(): PlantRuleInfo[];
    stats(): BotanyStats;
    /** 愿春风永续：附近最近的一朵花（只读，供蜜蜂 AI / 插件寻花） */
    nearestFlower(
      x: number,
      y: number,
      z: number,
      radius?: number,
    ): { x: number; y: number; z: number; block: number } | null;
    /** 愿春风永续：给花授粉（写能量，不写方块；需 botany:register 权限） */
    pollinate(x: number, y: number, z: number, amount?: number): boolean;
    /** 坐标处是否是花卉（只读） */
    isFlower(x: number, y: number, z: number): boolean;
  };

  /** v1.3.2：运行时诊断组（Worker 配置 / 区块收敛 / 输入 / 插件 / 存档） */
  diagnostics: {
    run(): DiagnosticReport;
    last(): DiagnosticReport | null;
  };

  /**
   * 摄影模式：相机 / 覆盖层 / 同帧截图（运行时视图，不写存档）。
   *
   * 治理口径：**不对插件开放**——不在 `scopeAPI` 的 API_TOP_LEVEL 与各命名空间
   * 白名单内，插件侧副本拿不到本视图；仅供宿主与调试视图（F3 / 设置页）使用。
   */
  photo: PhotoAPI;

  world: {
    seed(): number;
    /** 当前世界形态；未挂载行星拓扑的旧世界按 infinite 返回 */
    info(): WorldDescriptor;
    /** 把世界坐标规范化到当前行星的连续表面；无限世界原样返回 */
    canonical(x: number, z: number): { x: number; z: number };
    /** 两点沿行星表面的最短距离；无限世界为欧氏距离 */
    distance(x1: number, z1: number, x2: number, z2: number): number;
    /** z 对应的纬度（弧度或拓扑约定值，由 PlanetTopology 定义） */
    latitude(z: number): number;
    getBlock(x: number, y: number, z: number): number;
    setBlock(x: number, y: number, z: number, id: number): boolean;
    /** 生成期装饰写入：不记录存档差分、不标脏（需 world:write 权限） */
    decorate(x: number, y: number, z: number, id: number): boolean;
    /** 当前正在 emit worldgen:column 时的活跃列载荷；生成期写入应走此处，不记存档差分。 */
    getGenPayload(): WorldgenColumnPayload | null;
    surfaceHeight(x: number, z: number): number;
    /** 该坐标的群系；自定义生成器未实现时返回 'unknown' */
    biomeAt(x: number, z: number): BiomeId | 'unknown';
    /** 完整列信息（高度/群系/温湿度/坡度）；自定义生成器未实现时返回 null */
    terrain(x: number, z: number): ColumnInfo | null;
    raycast(
      origin: { x: number; y: number; z: number },
      dir: { x: number; y: number; z: number },
      maxDist: number,
    ): RayHit | null;
  };
  player: {
    position(): { x: number; y: number; z: number };
    teleport(x: number, y: number, z: number): void;
    setFly(v: boolean): void;
    setCamera(mode: 0 | 1 | 2): void;
    break(): void;
    place(): void;
    selectedBlock(): BlockDefinition;
  };
  time: {
    get(): number;
    set(v: number): void;
    setDayLength(seconds: number): void;
    text(): string;
  };
  entities: {
    spawn(type: string, x: number, y: number, z: number): Entity | null;
    list(): { id: number; type: string; x: number; y: number; z: number }[];
  };
  tnt: { ignite(x: number, y: number, z: number): void };
  save: {
    export(): SaveData;
    import(data: SaveData): Promise<void>;
    setProvider(p: ISaveProvider): void;
    /** v1.5.0：导出为 .json 文件下载（备份 / 跨浏览器迁移） */
    exportFile(): void;
    /** v1.5.0：从 .json 文件导入（校验失败抛错），成功后重载世界 */
    importFile(file: File): Promise<void>;
  };
  settings: {
    renderDistance(v: number): void;
    sensitivity(v: number): void;
    fov(v: number): void;
    sound(v: boolean): void;
    /** 音量 0~100 */
    volume(v: number): void;
    /** 背景音乐开关（留白流 BGM） */
    music(v: boolean): void;
    /** 音乐音量 0~100 */
    musicVolume(v: number): void;
    /** 反转 Y 轴 */
    invertY(v: boolean): void;
    /** 画质档位（自动 / 高 / 均衡 / 省电） */
    quality(v: QualityMode): void;
    particles(v: boolean): void;
    viewBob(v: boolean): void;
    autoJump(v: boolean): void;
    /** 触控灵敏度 0.5~2（仅移动端生效） */
    touchSensitivity(v: number): void;
    /** 开发者：常显调试信息 */
    debugOverlay(v: boolean): void;
    greedy(v: boolean): void;
    mesherThreads(v: MesherThreads): void;
    /** 自动保存间隔（秒），0 = 关闭 */
    autosaveInterval(v: number): void;
    /** 导出当前设置为 JSON 文本 */
    exportOptions(): string;
    /** 导入设置 JSON（未知键忽略、越界值钳制），返回生效字段数 */
    importOptions(json: string): number;
  };
  /** 只读氛围快照（感官沉浸层）：季相 / 湿气 / 雾 / 彩虹 / 声景感受，供插件做只读查询 */
  getAtmosphere(): AtmosphereSnapshot | null;
  /** 输入：可重绑定按键 + 手柄状态（v1.5.0） */
  input: {
    getBinding(action: string): string;
    setBinding(action: string, code: string): void;
    resetBindings(): void;
    gamepadConnected: boolean;
  };
  /** 生存模式：生命 / 饥饿 / 背包（创造模式下多数接口为 no-op） */
  survival: {
    mode(): GameMode;
    setMode(m: GameMode): void;
    health(): number;
    hunger(): number;
    /** 饱和度（0~20），进食缓冲，先于 hunger 被消耗 */
    saturation(): number;
    /** 温暖值（0~100），由 WarmthSystem 驱动 */
    warmth(): number;
    breath(): number;
    damage(amount: number, cause?: string): boolean;
    heal(amount: number): void;
    /** name 支持方块名（'stone'）或物品名（'item:apple'） */
    give(name: string, count?: number): void;
    count(name: string): number;
    inventory(): { key: string; count: number }[];
    respawn(): void;
  };
  /** 引擎诊断视图：只读标量（活值转发）；引擎句柄不对插件开放（见 EngineView） */
  engine: EngineView;
  blocks: BlockRegistry;
}

export interface APIDeps {
  engine: Engine;
  events: EventService;
  plugins: PluginService;
  registry: BlockRegistry;
  atlas: TextureAtlas;
  world: World;
  player: Player;
  entities: EntityManager;
  sky: Sky;
  chunks: ChunkManager;
  sound: SoundEngine;
  survival: SurvivalState;
  respawn(): void;
  setMode(m: GameMode): void;
  parseStack(key: string): { kind: 'block' | 'item'; id: number | string };
  getSaveProvider(): ISaveProvider;
  setSaveProvider(p: ISaveProvider): void;
  collectSave(): SaveData;
  applySave(data: SaveData): Promise<void>;
  igniteTnt(x: number, y: number, z: number): void;
  onBlockRegistered(): void;
  /** 内容注册表变更后重建消费方索引（JEI 倒排表等） */
  rebuildContentIndex(): void;
  setRenderDistance(v: number): void;
  input: {
    getBinding(action: string): string;
    setBinding(action: string, code: string): void;
    resetBindings(): void;
    gamepadConnected: boolean;
  };
  setSensitivity(v: number): void;
  setFov(v: number): void;
  setSound(v: boolean): void;
  setVolume(v: number): void;
  setMusic?: (v: boolean) => void;
  setMusicVolume?: (v: number) => void;
  getAtmosphere?: () => AtmosphereSnapshot | null;
  setInvertY(v: boolean): void;
  setQuality(v: QualityMode): void;
  setParticles(v: boolean): void;
  setViewBob(v: boolean): void;
  setAutoJump(v: boolean): void;
  setTouchSensitivity(v: number): void;
  setDebugOverlay(v: boolean): void;
  setGreedy(v: boolean): void;
  setMesherThreads(v: MesherThreads): void;
  setAutosaveInterval(v: number): void;
  exportOptions(): string;
  importOptions(json: string): number;
  botany: Botany;
  wasm: WasmRuntime;
  extensions: ExtensionRegistry;
  diagnostics: {
    run(): DiagnosticReport;
    last(): DiagnosticReport | null;
  };
  photo: PhotoAPI;
}

export function createCraftAPI(d: APIDeps): CraftAPI {
  // 注册事务状态：批次内只置脏标记，最外层结束时统一刷新（见 CraftAPI.batch）。
  // 状态放在闭包里而不是 API 对象上，插件白名单复制（copyObject）不会看到它。
  let batchDepth = 0;
  let blocksDirty = false;
  let contentDirty = false;
  const markBlocksDirty = (): void => {
    if (batchDepth > 0) {
      blocksDirty = true;
      return;
    }
    d.onBlockRegistered();
  };
  const markContentDirty = (): void => {
    if (batchDepth > 0) {
      contentDirty = true;
      return;
    }
    d.rebuildContentIndex();
  };
  const flushRegistration = (): void => {
    // 先清标记再刷新：回调若触发新的注册，会按非批处理路径立即生效
    if (blocksDirty) {
      blocksDirty = false;
      d.onBlockRegistered();
    }
    if (contentDirty) {
      contentDirty = false;
      d.rebuildContentIndex();
    }
  };

  return {
    version: VERSION,
    release: RELEASE,
    batch<T>(steps: () => T): T {
      batchDepth++;
      try {
        return steps();
      } finally {
        batchDepth--;
        if (batchDepth === 0) flushRegistration();
      }
    },
    async batchAsync<T>(steps: () => Promise<T>): Promise<T> {
      // 用 async/await 而非 then/finally：steps 同步抛错也要走完减深度 + 刷新
      batchDepth++;
      try {
        return await steps();
      } finally {
        batchDepth--;
        if (batchDepth === 0) flushRegistration();
      }
    },
    registerBlock(input) {
      for (const t of [input.tiles.top, input.tiles.bottom, input.tiles.side]) {
        if (!d.atlas.hasTile(t)) throw new Error(`纹理未注册: ${t}（先用 registerTile 注册）`);
      }
      const def = d.registry.register(input);
      markBlocksDirty();
      return def;
    },
    registerTile(name, painterOrSpec) {
      d.atlas.registerTile(name, painterOrSpec);
      markBlocksDirty();
    },
    registerEntity(type) {
      d.entities.registerType(type);
    },
    registerRecipe(recipe, options) {
      const out = recipeRegistry.register(recipe, options);
      markContentDirty();
      return out;
    },
    registerSmelt(entry, options) {
      const out = smeltRegistry.register(entry, options);
      markContentDirty();
      return out;
    },
    registerFuel(entry, options) {
      const out = fuelRegistry.register(entry, options);
      markContentDirty();
      return out;
    },
    registerFood(entry, options) {
      const out = foodRegistry.register(entry, options);
      markContentDirty();
      return out;
    },
    registerFlammable(entry, options) {
      const out = flammableRegistry.register(entry, options);
      markContentDirty();
      return out;
    },
    setGenerator(gen) {
      d.world.generator = gen;
    },
    on: (t, fn) => d.events.on(t, fn),
    off: (t, fn) => d.events.off(t, fn),
    emit: (t, p) => d.events.emit(t, p),
    events: {
      scope: (ns, options) => d.events.scope(ns, options),
      stats: () => d.events.stats(),
      onAny: (fn) => d.events.onAny(fn),
      waitFor: (t, ms) => d.events.waitFor(t, ms),
    },
    plugins: {
      register: (def) => d.plugins.register(def),
      enable: (id) => d.plugins.enable(id),
      disable: (id) => d.plugins.disable(id),
      unload: (id) => d.plugins.unload(id),
      list: () => d.plugins.list(),
      get: (id) => d.plugins.get(id),
      reload: (id) => d.plugins.reload(id),
      enableAll: () => d.plugins.enableAll(),
      stats: () => d.plugins.stats(),
      install: (source) => d.plugins.install(source),
      findByCapability: (c) => d.plugins.findByCapability(c),
    },
    wasm: {
      status: () => d.wasm.getState(),
      stats: () => d.wasm.stats(),
      benchmark: (n) => d.wasm.benchmark(n),
      setEnabled: (v) => d.wasm.setEnabled(v),
      listModules: () => d.wasm.listModules(),
      call: (name, ...args) => d.wasm.callKernel(name, args),
      callModule: (id, fn, ...args) => d.wasm.callModule(id, fn, args),
      registerModule: (id, data) => d.wasm.registerModule(id, data),
      unregisterModule: (id) => d.wasm.unregisterModule(id),
    },
    extensions: {
      points: () => d.extensions.list(),
      stats: () => d.extensions.stats(),
      has: (point) => d.extensions.has(point),
      list: (point) => d.extensions.list(point),
    },
    botany: {
      registerPlant: (name, trait) => d.botany.registerTrait(name, trait),
      unregisterPlant: (name) => d.botany.unregisterTrait(name),
      registerRule: (rule) => d.botany.registerRule(rule),
      unregisterRules: (owner) => d.botany.unregisterRules(owner),
      listRules: () => d.botany.listRules(),
      stats: () => d.botany.stats(),
      nearestFlower: (x, y, z, radius) => d.botany.nearestFlower(x, y, z, radius),
      pollinate: (x, y, z, amount) => d.botany.pollinate(x, y, z, amount),
      isFlower: (x, y, z) => d.botany.isFlowerAt(x, y, z),
    },
    diagnostics: {
      run: () => d.diagnostics.run(),
      last: () => d.diagnostics.last(),
    },
    photo: d.photo,
    world: {
      seed: () => d.world.generator.seed,
      info: () => planetOf(d.world)?.info?.() ?? planetOf(d.world)?.descriptor ?? { type: 'infinite' as const },
      canonical: (x, z) => planetOf(d.world)?.canonical?.(x, z) ?? { x, z },
      distance: (x1, z1, x2, z2) => planetOf(d.world)?.distance?.(x1, z1, x2, z2) ?? Math.hypot(x2 - x1, z2 - z1),
      latitude: (z) => planetOf(d.world)?.latitude?.(z) ?? 0,
      getBlock: (x, y, z) => d.world.getBlock(x, y, z),
      setBlock: (x, y, z, id) => d.world.setBlock(x, y, z, id),
      decorate: (x, y, z, id) => d.world.setBlockGeneratedWithLight(x, y, z, id),
      getGenPayload: () => d.world.getGenPayload(),
      surfaceHeight: (x, z) => d.world.surfaceHeight(x, z),
      biomeAt: (x, z) => d.world.generator.biomeAt?.(x, z) ?? 'unknown',
      terrain: (x, z) => d.world.generator.columnInfo?.(x, z) ?? null,
      raycast: (o, dir, max) =>
        d.world.raycast(new THREE.Vector3(o.x, o.y, o.z), new THREE.Vector3(dir.x, dir.y, dir.z), max),
    },
    player: {
      position: () => ({ x: d.player.pos.x, y: d.player.pos.y, z: d.player.pos.z }),
      teleport: (x, y, z) => d.player.teleport(x, y, z),
      setFly: (v) => {
        if (v && d.survival.isSurvival) return;
        d.player.fly = v;
      },
      setCamera: (m) => {
        d.player.cameraMode = m;
      },
      break: () => d.player.breakBlock(),
      place: () => d.player.doPlace(),
      selectedBlock: () => d.player.selectedBlock(),
    },
    time: {
      get: () => d.sky.dayTime,
      set: (v) => {
        d.sky.dayTime = ((v % 1) + 1) % 1;
      },
      setDayLength: (s) => {
        d.sky.dayLength = Math.max(10, s);
      },
      text: () => d.sky.timeString(),
    },
    entities: {
      spawn: (type, x, y, z) => d.entities.spawn(type, x, y, z),
      list: () => d.entities.entities.map((e) => ({ id: e.id, type: e.type.id, x: e.pos.x, y: e.pos.y, z: e.pos.z })),
    },
    tnt: { ignite: (x, y, z) => d.igniteTnt(x, y, z) },
    save: {
      export: () => d.collectSave(),
      import: (data) => d.applySave(data),
      setProvider: (p) => d.setSaveProvider(p),
      exportFile: () => downloadSave(d.collectSave()),
      importFile: async (file) => {
        const data = parseSaveFile(await file.text());
        if (!data) throw new Error('存档文件格式校验失败');
        await d.applySave(data);
      },
    },
    getAtmosphere: () => (d.getAtmosphere ? d.getAtmosphere() : null),
    settings: {
      renderDistance: (v) => d.setRenderDistance(v),
      sensitivity: (v) => d.setSensitivity(v),
      fov: (v) => d.setFov(v),
      sound: (v) => d.setSound(v),
      volume: (v) => d.setVolume(v),
      music: (v) => d.setMusic?.(v),
      musicVolume: (v) => d.setMusicVolume?.(v),
      invertY: (v) => d.setInvertY(v),
      quality: (v) => d.setQuality(v),
      particles: (v) => d.setParticles(v),
      viewBob: (v) => d.setViewBob(v),
      autoJump: (v) => d.setAutoJump(v),
      touchSensitivity: (v) => d.setTouchSensitivity(v),
      debugOverlay: (v) => d.setDebugOverlay(v),
      greedy: (v) => d.setGreedy(v),
      mesherThreads: (v) => d.setMesherThreads(v),
      autosaveInterval: (v) => d.setAutosaveInterval(v),
      exportOptions: () => d.exportOptions(),
      importOptions: (json) => d.importOptions(json),
    },
    input: {
      getBinding: (a) => d.input.getBinding(a),
      setBinding: (a, code) => d.input.setBinding(a, code),
      resetBindings: () => d.input.resetBindings(),
      get gamepadConnected() {
        return d.input.gamepadConnected;
      },
    },
    survival: {
      mode: () => d.survival.mode,
      setMode: (m) => d.setMode(m),
      health: () => d.survival.health,
      hunger: () => d.survival.hunger,
      saturation: () => d.survival.saturation,
      warmth: () => d.survival.warmth,
      breath: () => d.survival.breath,
      damage: (n, cause) => d.survival.damage(n, cause ?? 'API'),
      heal: (n) => d.survival.heal(n),
      give: (name, count = 1) => d.survival.addDrop(name, count),
      count: (name) => {
        const itemName = name.startsWith('item:') ? name.slice(5) : name;
        const byItem = d.survival.countKey(`i:${itemName}`);
        if (byItem > 0) return byItem;
        const def = d.registry.byNameGet(itemName);
        return def ? d.survival.countKey(`b:${def.id}`) : 0;
      },
      inventory: () => [...d.survival.inventory.entries()].map(([key, count]) => ({ key, count })),
      respawn: () => d.respawn(),
    },
    engine: d.engine,
    blocks: d.registry,
  };
}
