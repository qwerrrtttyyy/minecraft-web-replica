import { AI_DIFFICULTY, type Difficulty } from './tuning';
import { clamp } from './types';

/**
 * 全局游戏设置（设置页）。
 *
 * 与存档内嵌的 `settings` 字段不同，这里是最权威的一份：
 * 独立持久化到 localStorage，跨世界 / 跨存档生效（换世界、删存档都不丢）。
 * main 启动时以本模块为准，改动即写回，并同步进世界存档的 settings 字段。
 */

/** 网格化线程：auto 按核数推断，main 走主线程同步，其余为固定 Worker 数量 */
export type MesherThreads = 'auto' | 'main' | 1 | 2 | 4;
/** 地形生成线程：auto 从网格池匀出，0 = 不启用（主线程同步），其余为固定数量 */
export type GenThreads = 'auto' | 0 | 1 | 2 | 4;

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
  /** 开发者：开发者工具面板（F3 / 设置页打开，只读观测） */
  devTools: boolean;
  /** 开发者：Greedy 网格合并 */
  greedy: boolean;
  /** 开发者：网格化线程数 */
  mesherThreads: MesherThreads;
  /** 开发者：自动保存间隔（秒），0 = 关闭自动保存 */
  autosaveInterval: number;
  /**
   * WebGPU 灰度档位（生产化 L3 · 默认 off）。
   * 仅作为升格准备：当前 L2 未全达成，`WEBGPU_L2_COMPLETE` 闸门恒 false，
   * 任何档位都不改变 auto 恒 WebGL 的默认行为。
   */
  webgpuRollout: 'off' | 'canary' | 'full';
  /** 实验性内容：WASM 内核 / 插件三载体（默认关闭，即时生效） */
  experimental: boolean;
  /** 实验性内容：横屏模式（锁定设备横屏并启用宽屏 HUD 布局，即时生效） */
  landscapeMode: boolean;
  /** 实验性玩法：随机刻速度档位 0~3（0=暂停生长，1=慢，2=标准，3=快） */
  randomTickSpeed: RandomTickSpeed;
  /** 实验性玩法：推进昼夜循环（关闭后时间/太阳定格） */
  doDaylightCycle: boolean;
  /** 实验性玩法：死亡保留背包（默认关闭，死亡清空背包并掉落，原版默认行为） */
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
  particles: true,
  viewBob: true,
  autoJump: false,
  touchSensitivity: 1,
  debugOverlay: false,
  devTools: false,
  greedy: true,
  mesherThreads: 'auto',
  autosaveInterval: 8,
  experimental: false,
  webgpuRollout: 'off',
  landscapeMode: false,
  randomTickSpeed: 2,
  doDaylightCycle: true,
  keepInventory: false,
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
  genThreads: 'auto',
  vanillaUI: true,
  densityTerrain: false,
  difficulty: 'normal',
};

const MESHER_THREAD_OPTIONS: readonly MesherThreads[] = ['auto', 'main', 1, 2, 4];
const GEN_THREAD_OPTIONS: readonly GenThreads[] = ['auto', 0, 1, 2, 4];
const RANDOM_TICK_SPEEDS: readonly RandomTickSpeed[] = [0, 1, 2, 3];
/** 难度档位：和平 / 简单 / 普通 / 困难 */
export const DIFFICULTIES: readonly Difficulty[] = ['peaceful', 'easy', 'normal', 'hard'];

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const bool = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);
const num = (v: unknown, def: number, min: number, max: number) => (finite(v) ? clamp(v, min, max) : def);
const pick = <T>(v: unknown, allowed: readonly T[], def: T): T => (allowed.includes(v as T) ? (v as T) : def);

/** 网格化线程的合法取值（设置页循环行与导入校验共用） */
export function isMesherThreads(v: unknown): v is MesherThreads {
  return MESHER_THREAD_OPTIONS.includes(v as MesherThreads);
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
      particles: bool(o.particles, base.particles),
      viewBob: bool(o.viewBob, base.viewBob),
      autoJump: bool(o.autoJump, base.autoJump),
      touchSensitivity: num(o.touchSensitivity, base.touchSensitivity, 0.5, 2),
      debugOverlay: bool(o.debugOverlay, base.debugOverlay),
      devTools: bool(o.devTools, base.devTools),
      greedy: bool(o.greedy, base.greedy),
      mesherThreads: pick(o.mesherThreads, MESHER_THREAD_OPTIONS, base.mesherThreads),
      autosaveInterval: Math.round(num(o.autosaveInterval, base.autosaveInterval, 0, 120)),
      experimental: bool(o.experimental, base.experimental),
      webgpuRollout: pick(o.webgpuRollout, ['off', 'canary', 'full'] as const, base.webgpuRollout),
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
  const merged: Options = { ...DEFAULT_OPTIONS, ...fallback };
  const base: Options = { ...merged, ...o };
  return {
    sound: bool(base.sound, merged.sound),
    volume: Math.round(num(base.volume, merged.volume, 0, 100)),
    music: bool(base.music, merged.music),
    musicVolume: Math.round(num(base.musicVolume, merged.musicVolume, 0, 100)),
    renderDistance: Math.round(num(base.renderDistance, merged.renderDistance, 2, 8)),
    sensitivity: num(base.sensitivity, merged.sensitivity, 0.4, 2),
    fov: Math.round(num(base.fov, merged.fov, 60, 95)),
    invertY: bool(base.invertY, merged.invertY),
    particles: bool(base.particles, merged.particles),
    viewBob: bool(base.viewBob, merged.viewBob),
    autoJump: bool(base.autoJump, merged.autoJump),
    touchSensitivity: num(base.touchSensitivity, merged.touchSensitivity, 0.5, 2),
    debugOverlay: bool(base.debugOverlay, merged.debugOverlay),
    devTools: bool(base.devTools, merged.devTools),
    greedy: bool(base.greedy, merged.greedy),
    mesherThreads: pick(base.mesherThreads, MESHER_THREAD_OPTIONS, merged.mesherThreads),
    autosaveInterval: Math.round(num(base.autosaveInterval, merged.autosaveInterval, 0, 120)),
    experimental: bool(base.experimental, merged.experimental),
    webgpuRollout: pick(base.webgpuRollout, ['off', 'canary', 'full'] as const, merged.webgpuRollout),
    landscapeMode: bool(base.landscapeMode, merged.landscapeMode),
    randomTickSpeed: pick(base.randomTickSpeed, RANDOM_TICK_SPEEDS, merged.randomTickSpeed),
    doDaylightCycle: bool(base.doDaylightCycle, merged.doDaylightCycle),
    keepInventory: bool(base.keepInventory, merged.keepInventory),
    doMobSpawning: bool(base.doMobSpawning, merged.doMobSpawning),
    showClouds: bool(base.showClouds, merged.showClouds),
    blockGravity: bool(base.blockGravity, merged.blockGravity),
    fireSpread: bool(base.fireSpread, merged.fireSpread),
    requireCorrectTool: bool(base.requireCorrectTool, merged.requireCorrectTool),
    weather: bool(base.weather, merged.weather),
    coldWave: bool(base.coldWave, merged.coldWave),
    villageContent: bool(base.villageContent, merged.villageContent),
    heatWave: bool(base.heatWave, merged.heatWave),
    dustStorm: bool(base.dustStorm, merged.dustStorm),
    sandStorm: bool(base.sandStorm, merged.sandStorm),
    geology: bool(base.geology, merged.geology),
    sortTransparent: bool(base.sortTransparent, merged.sortTransparent),
    jei: bool(base.jei, merged.jei),
    genThreads: pick(base.genThreads, GEN_THREAD_OPTIONS, merged.genThreads),
    vanillaUI: bool(base.vanillaUI, merged.vanillaUI),
    densityTerrain: bool(base.densityTerrain, merged.densityTerrain),
    difficulty: pick(base.difficulty, DIFFICULTIES, merged.difficulty),
  };
}
