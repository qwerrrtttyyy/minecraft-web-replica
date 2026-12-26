import { AI_DIFFICULTY, type Difficulty } from './tuning';
import { clamp } from './types';

/**
 * 全局游戏设置（设置页）。
 *
 * 与存档内嵌的 `settings` 字段不同，这里是最权威的一份：
 * 独立持久化到 localStorage，跨世界 / 跨存档生效（换世界、删存档都不丢）。
 * main 启动时以本模块为准，改动即写回，并同步进世界存档的 settings 字段。
 */

/**
 * 画质档位：auto = 交给帧预算 governor 按帧耗时分档（桌面 / 移动同一套逻辑）；
 * 其余为固定渲染分辨率倍率，governor 停用。
 */
export type QualityMode = 'auto' | 'high' | 'balanced' | 'power';
/** 网格化线程：auto 按核数推断，main 走主线程同步，其余为固定 Worker 数量 */
export type MesherThreads = 'auto' | 'main' | 1 | 2 | 4;
/** 目标帧率：auto = min(设置档, 屏幕实测刷新率) */
export type FrameTarget = 'auto' | 30 | 60 | 120;
/** 地形生成线程：auto 从网格池匀出，0 = 不启用（主线程同步），其余为固定数量 */
export type GenThreads = 'auto' | 0 | 1 | 2 | 4;
/** 画面效果预设：off = 关闭（默认，完全绕过后处理）；vanilla = 原彩；vivid = 灵动视效（含电影级调色 / 体积光 / 辉光） */
export type PostFxPreset = 'off' | 'vanilla' | 'vivid';

export interface Options {
  /** 音效总开关 */
  sound: boolean;
  /** 音量 0~100 */
  volume: number;
  /** 背景音乐开关（留白流 BGM） */
  music: boolean;
  /** 音乐音量 0~100 */
  musicVolume: number;
  /** 渲染距离 2~8 区块 */
  renderDistance: number;
  /** 视角灵敏度 0.4~2 */
  sensitivity: number;
  /** 视野 60~95 */
  fov: number;
  /** 反转 Y 轴（鼠标 / 触屏） */
  invertY: boolean;
  /** 画质档位（渲染分辨率倍率） */
  quality: QualityMode;
  /** 粒子效果（破坏碎屑 / 爆炸火花） */
  particles: boolean;
  /** 视角摇晃（走路摆动 + 受击 / 爆炸抖动） */
  viewBob: boolean;
  /** 自动跳跃（移动端默认开，桌面默认关） */
  autoJump: boolean;
  /** 触控视角灵敏度倍率 0.5~2（仅移动端） */
  touchSensitivity: number;
  /** 开发者：常显调试信息（等价于一直按着 F3） */
  debugOverlay: boolean;
  /** 细腻着色：逐像素太阳方向调制（向阳暖 / 背光冷），关闭则只保留烘焙光 */
  refinedShading: boolean;
  /** 开发者：开发者工具面板（F3 / 设置页打开，只读观测） */
  devTools: boolean;
  /** 开发者：Greedy 网格合并 */
  greedy: boolean;
  /** 开发者：网格化线程数 */
  mesherThreads: MesherThreads;
  /** 开发者：自动保存间隔（秒），0 = 关闭自动保存 */
  autosaveInterval: number;
  /** 实验性内容：WASM 内核 / 插件三载体（默认关闭，即时生效） */
  experimental: boolean;
  /** 实验性内容：横屏模式（锁定设备横屏并启用宽屏 HUD 布局，即时生效） */
  landscapeMode: boolean;
  /** 实验性玩法：随机刻速度档位 0~3（0=暂停生长，1=慢，2=标准，3=快） */
  randomTickSpeed: RandomTickSpeed;
  /** 实验性玩法：推进昼夜循环（关闭后时间/太阳定格） */
  doDaylightCycle: boolean;
  /** 实验性玩法：死亡保留背包（关闭后死亡清空背包，原版默认行为） */
  keepInventory: boolean;
  /** 实验性玩法：维持生物种群（关闭后不再自动刷新生物） */
  doMobSpawning: boolean;
  /** 实验性玩法：渲染体素云层（关闭后隐藏云并跳过重建，省电） */
  showClouds: boolean;
  /** 实验性玩法：方块重力（沙/砾石下落，关闭后悬空方块保持原位） */
  blockGravity: boolean;
  /** 实验性玩法：火焰蔓延（关闭后火源不再引燃，已有火焰自然燃尽） */
  fireSpread: boolean;
  /** 实验性玩法：工具采集等级门槛（并启后未达标工具挖矿耗时 ×3.3 且无掉落，默认开） */
  requireCorrectTool: boolean;
  /** 实验性玩法：天气与季节（关闭后平滑回晴，停降水/变暗/雷暴/寒冷） */
  weather: boolean;
  /** 实验性玩法：极寒寒潮（关闭后平滑回平静，停暴风雪/冻伤加剧/HUD 预警） */
  coldWave: boolean;
  /** 实验性玩法：村庄与村民（关闭后不再生成村民 / 流浪商人，交易入口失效；已生成地形不回滚） */
  villageContent: boolean;
  /** 实验性玩法：热浪（关闭后平滑回平静，停中暑加剧/HUD 预警；正午暴晒随「天气与季节」走） */
  heatWave: boolean;
  /** 实验性玩法：沙尘暴（荒芜大陆周期性灾害，关闭后平滑回平静，停干燥加剧；荒芜白日消耗随「天气与季节」走） */
  dustStorm: boolean;
  /** 实验性玩法：沙暴（沙漠与绿洲周期性灾害，镜像沙尘暴；关闭后停沙漠热加剧，随「天气与季节」走） */
  sandStorm: boolean;
  /** 实验性玩法：地质活动（地震 / 火山 / 海啸总闸；关闭后平滑回平静，已落盘地形不回滚） */
  geology: boolean;
  /** 实验性玩法：透明通道按距离排序（关闭后玻璃/水偶有叠加穿帮） */
  sortTransparent: boolean;
  /** 实验性玩法：JEI 物品管理器（J 键打开物品 / 配方 / 用途索引面板） */
  jei: boolean;
  /** 动态分辨率：auto 画质下允许 governor 按帧耗时升降渲染分辨率（桌面/移动端均可，默认开） */
  dynamicResolution: boolean;
  /** 画面效果预设（后处理链档位，默认关闭＝零额外开销） */
  postFx: PostFxPreset;
  /** 目标帧率档：决定 governor 的预算（auto = 跟随屏幕实测刷新率） */
  frameTarget: FrameTarget;
  /** 开发者：地形生成线程（Worker 只算 data；0/主线程为同步回退） */
  genThreads: GenThreads;
  /** 原版界面风格（默认开启；已持久化的老用户配置仍被尊重） */
  vanillaUI: boolean;
  /** 3D 实验：密度场地形（影响之后生成的区块） */
  densityTerrain: boolean;
  /** 难度档：影响生物感知半径 / 伤害倍率 / 敌对数量上限 / 记忆时长（即时生效） */
  difficulty: Difficulty;
}

/** 难度档的合法取值（设置页循环行与导入校验共用） */
export function isDifficulty(v: unknown): v is Difficulty {
  return DIFFICULTIES.includes(v as Difficulty);
}

/** 难度档的中文标签（设置页与提示用） */
export function difficultyLabel(d: Difficulty): string {
  return { peaceful: '和平', easy: '简单', normal: '普通', hard: '困难' }[d];
}

/** 该难度档的敌对生物数量上限 */
export function hostileCapOf(d: Difficulty): number {
  return AI_DIFFICULTY[d].hostileCap;
}

/** 随机刻速度档位：0 暂停 / 1 慢 / 2 标准 / 3 快 */
export type RandomTickSpeed = 0 | 1 | 2 | 3;

export const OPTIONS_KEY = 'minecraft-ts-options-v1';

/** 桌面端默认值；移动端默认渲染距离 / 自动跳跃由 main 通过 fallback 覆盖 */
export const DEFAULT_OPTIONS: Options = {
  sound: true,
  volume: 50,
  music: true,
  musicVolume: 60,
  renderDistance: 5,
  sensitivity: 1,
  fov: 72,
  invertY: false,
  quality: 'auto',
  particles: true,
  viewBob: true,
  autoJump: false,
  touchSensitivity: 1,
  debugOverlay: false,
  refinedShading: true,
  devTools: false,
  greedy: true,
  mesherThreads: 'auto',
  autosaveInterval: 8,
  experimental: false,
  landscapeMode: false,
  randomTickSpeed: 2,
  doDaylightCycle: true,
  keepInventory: true,
  doMobSpawning: true,
  showClouds: true,
  blockGravity: true,
  fireSpread: true,
  requireCorrectTool: true,
  weather: true,
  coldWave: true,
  villageContent: true,
  heatWave: true,
  dustStorm: true,
  sandStorm: true,
  geology: true,
  sortTransparent: true,
  jei: false,
  dynamicResolution: true,
  frameTarget: 'auto',
  postFx: 'off',
  genThreads: 'auto',
  vanillaUI: true,
  densityTerrain: false,
  difficulty: 'normal',
};

const QUALITY_MODES: readonly QualityMode[] = ['auto', 'high', 'balanced', 'power'];
const MESHER_THREAD_OPTIONS: readonly MesherThreads[] = ['auto', 'main', 1, 2, 4];
const FRAME_TARGETS: readonly FrameTarget[] = ['auto', 30, 60, 120];
const GEN_THREAD_OPTIONS: readonly GenThreads[] = ['auto', 0, 1, 2, 4];
const RANDOM_TICK_SPEEDS: readonly RandomTickSpeed[] = [0, 1, 2, 3];
/** 画面效果预设白名单（设置页循环行 / URL ?post= 校验共用） */
export const POST_FX_PRESETS: readonly PostFxPreset[] = ['off', 'vanilla', 'vivid'];

/** 画面效果预设的合法取值判定（URL 参数 / 导入校验共用） */
export function isPostFxPreset(v: unknown): v is PostFxPreset {
  return POST_FX_PRESETS.includes(v as PostFxPreset);
}
/** 难度档位：和平 / 简单 / 普通 / 困难 */
export const DIFFICULTIES: readonly Difficulty[] = ['peaceful', 'easy', 'normal', 'hard'];

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const bool = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);
const num = (v: unknown, def: number, min: number, max: number) => (finite(v) ? clamp(v, min, max) : def);
const pick = <T>(v: unknown, allowed: readonly T[], def: T): T => (allowed.includes(v as T) ? (v as T) : def);

/** 画质档位对应的渲染分辨率倍率；auto 返回 null，由引擎按帧率自适应 */
export function qualityScale(mode: QualityMode): number | null {
  if (mode === 'high') return 1;
  if (mode === 'balanced') return 0.85;
  if (mode === 'power') return 0.7;
  return null;
}

/** 网格化线程的合法取值（设置页循环行与导入校验共用） */
export function isMesherThreads(v: unknown): v is MesherThreads {
  return MESHER_THREAD_OPTIONS.includes(v as MesherThreads);
}

/** 目标帧率的合法取值（设置页循环行与导入校验共用） */
export function isFrameTarget(v: unknown): v is FrameTarget {
  return FRAME_TARGETS.includes(v as FrameTarget);
}

/** 地形生成线程的合法取值（设置页循环行与导入校验共用） */
export function isGenThreads(v: unknown): v is GenThreads {
  return GEN_THREAD_OPTIONS.includes(v as GenThreads);
}

/**
 * 读取设置：本地无记录时用 fallback（用于区分桌面 / 移动端的默认值）。
 * 单字段损坏只丢该字段，不会整份退回默认。
 */
export function loadOptions(fallback: Partial<Options> = {}): Options {
  const base: Options = { ...DEFAULT_OPTIONS, ...fallback };
  try {
    const raw = localStorage.getItem(OPTIONS_KEY);
    if (!raw) return base;
    const o = JSON.parse(raw) as Partial<Options>;
    if (!o || typeof o !== 'object') return base;
    return {
      sound: bool(o.sound, base.sound),
      volume: num(o.volume, base.volume, 0, 100),
      music: bool(o.music, base.music),
      musicVolume: Math.round(num(o.musicVolume, base.musicVolume, 0, 100)),
      renderDistance: Math.round(num(o.renderDistance, base.renderDistance, 2, 8)),
      sensitivity: num(o.sensitivity, base.sensitivity, 0.4, 2),
      fov: Math.round(num(o.fov, base.fov, 60, 95)),
      invertY: bool(o.invertY, base.invertY),
      quality: pick(o.quality, QUALITY_MODES, base.quality),
      particles: bool(o.particles, base.particles),
      viewBob: bool(o.viewBob, base.viewBob),
      autoJump: bool(o.autoJump, base.autoJump),
      touchSensitivity: num(o.touchSensitivity, base.touchSensitivity, 0.5, 2),
      debugOverlay: bool(o.debugOverlay, base.debugOverlay),
      refinedShading: bool(o.refinedShading, base.refinedShading),
      devTools: bool(o.devTools, base.devTools),
      greedy: bool(o.greedy, base.greedy),
      mesherThreads: pick(o.mesherThreads, MESHER_THREAD_OPTIONS, base.mesherThreads),
      autosaveInterval: Math.round(num(o.autosaveInterval, base.autosaveInterval, 0, 120)),
      experimental: bool(o.experimental, base.experimental),
      landscapeMode: bool(o.landscapeMode, base.landscapeMode),
      randomTickSpeed: pick(o.randomTickSpeed, RANDOM_TICK_SPEEDS, base.randomTickSpeed),
      doDaylightCycle: bool(o.doDaylightCycle, base.doDaylightCycle),
      keepInventory: bool(o.keepInventory, base.keepInventory),
      doMobSpawning: bool(o.doMobSpawning, base.doMobSpawning),
      showClouds: bool(o.showClouds, base.showClouds),
      blockGravity: bool(o.blockGravity, base.blockGravity),
      fireSpread: bool(o.fireSpread, base.fireSpread),
      requireCorrectTool: bool(o.requireCorrectTool, base.requireCorrectTool),
      weather: bool(o.weather, base.weather),
      coldWave: bool(o.coldWave, base.coldWave),
      villageContent: bool(o.villageContent, base.villageContent),
      heatWave: bool(o.heatWave, base.heatWave),
      dustStorm: bool(o.dustStorm, base.dustStorm),
      sandStorm: bool(o.sandStorm, base.sandStorm),
      geology: bool(o.geology, base.geology),
      sortTransparent: bool(o.sortTransparent, base.sortTransparent),
      jei: bool(o.jei, base.jei),
      dynamicResolution: bool(o.dynamicResolution, base.dynamicResolution),
      frameTarget: pick(o.frameTarget, FRAME_TARGETS, base.frameTarget),
      postFx: pick(o.postFx, POST_FX_PRESETS, base.postFx),
      genThreads: pick(o.genThreads, GEN_THREAD_OPTIONS, base.genThreads),
      vanillaUI: bool(o.vanillaUI, base.vanillaUI),
      densityTerrain: bool(o.densityTerrain, base.densityTerrain),
      difficulty: pick(o.difficulty, DIFFICULTIES, base.difficulty),
    };
  } catch {
    return base;
  }
}

/** 写回本地；存储失败（隐私模式 / 配额）静默忽略，不影响游戏 */
export function persistOptions(o: Options): void {
  try {
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(o));
  } catch {
    /* 忽略 */
  }
}

/** 把设置钳制回合法区间（导入旧档 / API 传入越界值时用） */
export function normalizeOptions(o: Partial<Options>, fallback: Partial<Options> = {}): Options {
  const base: Options = { ...DEFAULT_OPTIONS, ...fallback, ...o };
  return {
    sound: bool(base.sound, DEFAULT_OPTIONS.sound),
    volume: Math.round(num(base.volume, DEFAULT_OPTIONS.volume, 0, 100)),
    music: bool(base.music, DEFAULT_OPTIONS.music),
    musicVolume: Math.round(num(base.musicVolume, DEFAULT_OPTIONS.musicVolume, 0, 100)),
    renderDistance: Math.round(num(base.renderDistance, DEFAULT_OPTIONS.renderDistance, 2, 8)),
    sensitivity: num(base.sensitivity, DEFAULT_OPTIONS.sensitivity, 0.4, 2),
    fov: Math.round(num(base.fov, DEFAULT_OPTIONS.fov, 60, 95)),
    invertY: bool(base.invertY, DEFAULT_OPTIONS.invertY),
    quality: pick(base.quality, QUALITY_MODES, DEFAULT_OPTIONS.quality),
    particles: bool(base.particles, DEFAULT_OPTIONS.particles),
    viewBob: bool(base.viewBob, DEFAULT_OPTIONS.viewBob),
    autoJump: bool(base.autoJump, DEFAULT_OPTIONS.autoJump),
    touchSensitivity: num(base.touchSensitivity, DEFAULT_OPTIONS.touchSensitivity, 0.5, 2),
    debugOverlay: bool(base.debugOverlay, DEFAULT_OPTIONS.debugOverlay),
    refinedShading: bool(base.refinedShading, DEFAULT_OPTIONS.refinedShading),
    devTools: bool(base.devTools, DEFAULT_OPTIONS.devTools),
    greedy: bool(base.greedy, DEFAULT_OPTIONS.greedy),
    mesherThreads: pick(base.mesherThreads, MESHER_THREAD_OPTIONS, DEFAULT_OPTIONS.mesherThreads),
    autosaveInterval: Math.round(num(base.autosaveInterval, DEFAULT_OPTIONS.autosaveInterval, 0, 120)),
    experimental: bool(base.experimental, DEFAULT_OPTIONS.experimental),
    landscapeMode: bool(base.landscapeMode, DEFAULT_OPTIONS.landscapeMode),
    randomTickSpeed: pick(base.randomTickSpeed, RANDOM_TICK_SPEEDS, DEFAULT_OPTIONS.randomTickSpeed),
    doDaylightCycle: bool(base.doDaylightCycle, DEFAULT_OPTIONS.doDaylightCycle),
    keepInventory: bool(base.keepInventory, DEFAULT_OPTIONS.keepInventory),
    doMobSpawning: bool(base.doMobSpawning, DEFAULT_OPTIONS.doMobSpawning),
    showClouds: bool(base.showClouds, DEFAULT_OPTIONS.showClouds),
    blockGravity: bool(base.blockGravity, DEFAULT_OPTIONS.blockGravity),
    fireSpread: bool(base.fireSpread, DEFAULT_OPTIONS.fireSpread),
    requireCorrectTool: bool(base.requireCorrectTool, DEFAULT_OPTIONS.requireCorrectTool),
    weather: bool(base.weather, DEFAULT_OPTIONS.weather),
    coldWave: bool(base.coldWave, DEFAULT_OPTIONS.coldWave),
    villageContent: bool(base.villageContent, DEFAULT_OPTIONS.villageContent),
    heatWave: bool(base.heatWave, DEFAULT_OPTIONS.heatWave),
    dustStorm: bool(base.dustStorm, DEFAULT_OPTIONS.dustStorm),
    sandStorm: bool(base.sandStorm, DEFAULT_OPTIONS.sandStorm),
    geology: bool(base.geology, DEFAULT_OPTIONS.geology),
    sortTransparent: bool(base.sortTransparent, DEFAULT_OPTIONS.sortTransparent),
    jei: bool(base.jei, DEFAULT_OPTIONS.jei),
    dynamicResolution: bool(base.dynamicResolution, DEFAULT_OPTIONS.dynamicResolution),
    frameTarget: pick(base.frameTarget, FRAME_TARGETS, DEFAULT_OPTIONS.frameTarget),
    postFx: pick(base.postFx, POST_FX_PRESETS, DEFAULT_OPTIONS.postFx),
    genThreads: pick(base.genThreads, GEN_THREAD_OPTIONS, DEFAULT_OPTIONS.genThreads),
    vanillaUI: bool(base.vanillaUI, DEFAULT_OPTIONS.vanillaUI),
    densityTerrain: bool(base.densityTerrain, DEFAULT_OPTIONS.densityTerrain),
    difficulty: pick(base.difficulty, DIFFICULTIES, DEFAULT_OPTIONS.difficulty),
  };
}
