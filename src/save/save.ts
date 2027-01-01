import { type GameMode, WORLD_HEIGHT } from '../core/types';
import { isKnownDish, isKnownPotMaterial } from '../player/cooking';
import { isKnownMaterial } from '../player/smelting';
import { MAX_BREATH, MAX_HEALTH, MAX_HUNGER, type Stack, type SurvivalSave } from '../player/survival';
import { isPlainRecord } from '../services/plugins/saveBag';
import { type ArmorStandsSave, isArmorStandsSave } from '../world/armorStands';
import { type BeaconsSave, isBeaconsSave, sanitizeBeaconsSave } from '../world/beacon';
import { MAX_BLOCK_ID } from '../world/blocks';
import type { PlantSaveV1, PlantSaveV2 } from '../world/botany';
import { type GeneratorVersionId, isGeneratorVersionId, resolveGeneratorVersion } from '../world/generatorVersion';
import { type ItemFramesSave, isItemFramesSave } from '../world/itemFrames';
import { isPaintingsSave, type PaintingsSave } from '../world/paintings';
import { isPlanetSize, type PlanetJourneySave, type WorldDescriptor } from '../world/planet';
import { isTerrainMode, isWorldType, type TerrainMode, type WorldType } from '../world/worldTypes';

/**
 * 存档系统（扩展点：CraftAPI.setSaveProvider 可替换为云端/IndexedDB 实现）。
 * 默认使用 localStorage，只保存世界差分、玩家与生存状态，体积极小。
 *
 * v3 起方块不再存数字 id，改为 `palette`（索引 → 方块注册名）+ `edits`（坐标 → palette 索引）：
 * 内置 id 已占满 1..200，mod 只剩 55 个槽，数字 id 无法跨存档稳定表达插件方块。
 * v3 不兼容 v1 / v2，旧档由 normalizeSave 直接判为不可用。
 */

export interface SaveData {
  version: 3;
  /** 索引 → 方块注册名（原样，如 "stone" / "my_mod:ruby_block"）；载档时可能尚未注册 */
  palette: string[];
  seed: number;
  mode: GameMode;
  /** 世界类型：默认 / 超平坦（v1.7 起；旧档缺省 default） */
  worldType?: WorldType;
  /** 地形生成方式：经典高度场 / 3D 密度场（v1.7 起；旧档缺省 heightfield） */
  terrainMode?: TerrainMode;
  /** 地形生成器版本 id（v1.6.8 起；旧档按 worldType + terrainMode 回推） */
  generatorVersion?: GeneratorVersionId;
  /** [坐标, palette 索引] */
  edits: [string, number][];
  player: { x: number; y: number; z: number; yaw: number; pitch: number; fly: boolean };
  survival: SurvivalSave;
  dayTime: number;
  hotbar: (Stack | null)[];
  slot: number;
  settings: {
    sound: boolean;
    renderDistance: number;
    sensitivity: number;
    fov: number;
    /** 设置页：音量 0~100（旧档缺省 50） */
    volume?: number;
    /** 设置页：反转 Y 轴（旧档缺省 false） */
    invertY?: boolean;
  };
  /** v1.6：累计游戏日（旧档缺省 0） */
  dayCount?: number;
  /** 累计游玩秒数（暂停 / 菜单不流失，流浪商人窗口等派生用）；旧档缺省 0 */
  playTime?: number;
  /** 世界形态：无限地形或有限行星；旧档缺省按无限世界处理 */
  world?: WorldDescriptor;
  /** 行星探索进度（星区访问与航线完成记录）；旧档缺省为空进度 */
  journey?: PlanetJourneySave;
  /** v1.6：植物能量 / 土壤养分快照（旧档缺省，植物从初始能量起步）；v2 追加品系表 */
  botany?: PlantSaveV1 | PlantSaveV2;
  /** 熔炉方块实体快照（旧档缺省即无运行中的熔炉） */
  furnaces?: {
    v: 1;
    cells: FurnaceSaveData[];
  };
  /** 汤锅方块实体快照（农夫乐事；旧档缺省即无运行中的汤锅） */
  cookingPots?: {
    v: 1;
    cells: PotSaveData[];
  };
  /** 箱子方块实体快照（基础体验还原工程 第二轮；旧档缺省即无箱子） */
  chests?: {
    v: 1;
    cells: ChestSaveData[];
  };
  /** 画仓库快照（1.6.9：像素 RLE + 可选挂墙位置；旧档缺省即无画） */
  paintings?: PaintingsSave;
  /** P6 展示框快照（摆放位置 + 框内物品键 + 旋转；旧档缺省即无框） */
  itemFrames?: ItemFramesSave;
  /** P6 盔甲架快照（摆放位置 + 朝向 + 架上物品键；旧档缺省即无架） */
  armorStands?: ArmorStandsSave;
  /** P8-B 信标选择快照（坐标 → 第一 / 第二效果；旧档缺省即按等级推导默认值） */
  beacons?: BeaconsSave;
  /** 插件数据袋：键为插件 id，内容由插件自理（旧档缺省即无插件数据） */
  plugins?: Record<string, unknown>;
  savedAt: number;
}

/** 单台熔炉的存档形态：三槽 + 燃烧 / 进度秒数（进度取整到 0.01s） */
export interface FurnaceSaveData {
  pos: [number, number, number];
  input: [string, number] | null;
  fuel: [string, number] | null;
  output: [string, number] | null;
  burn: number;
  burnMax: number;
  progress: number;
}

/** 单口汤锅的存档形态：材料元组 + 产出 + 烹饪进度（进度取整到 0.01s） */
export interface PotSaveData {
  pos: [number, number, number];
  ingredients: [string, number][];
  output: [string, number] | null;
  progress: number;
}

/** 单只箱子的存档形态：27 格槽位（[材料名, 数量] 元组或 null） */
export interface ChestSaveData {
  pos: [number, number, number];
  slots: ([string, number] | null)[];
  /** P5-4：结构箱已播种初始战利品的痕迹（旧档缺省即 false）；空箱靠它防读档重刷 */
  seeded?: boolean;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const intIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
/** 有限数值 + 范围：挡住 1e308 这类能通过 finite 但会撑爆区块生成的值 */
const inRange = (v: unknown, min: number, max: number): v is number => finite(v) && v >= min && v <= max;
/** 玩家坐标允许的横向范围（远超正常探索距离，但远小于浮点极端值） */
const MAX_COORD = 1e7;
/** 纵向留一点余量，避免边界存档被误判 */
const inWorldY = (v: unknown): v is number => inRange(v, -64, WORLD_HEIGHT + 64);

/** 编辑差分 key 必须是整数坐标；值在 v3 起是 palette 索引（不再是方块 id） */
const EDIT_KEY_RE = /^-?\d+,-?\d+,-?\d+$/;
/** 背包 key：i:物品名 / b:方块 id */
const ITEM_KEY_RE = /^i:[A-Za-z0-9_.:-]+$/;
const BLOCK_KEY_RE = /^b:\d+$/;

const isVec3 = (v: unknown): boolean => {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return inRange(o.x, -MAX_COORD, MAX_COORD) && inWorldY(o.y) && inRange(o.z, -MAX_COORD, MAX_COORD);
};

const isStack = (v: unknown): boolean => {
  if (v === null) return true;
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  // 方块 stack 的 id 上限是 16 位全表（MAX_BLOCK_ID），不是 255：
  // 1.6.8-alpha.2 起新增方块 349~357，写死 255 会把合法存档判成坏档。
  if (s.kind === 'block') return intIn(s.id, 0, MAX_BLOCK_ID);
  if (s.kind === 'item') return typeof s.id === 'string' && ITEM_KEY_RE.test(`i:${s.id}`);
  return false;
};

/**
 * 生态存档校验（v1 / v2）：结构严格但字段可选，旧档缺省即跳过。
 *
 * v1 = plants + soil；v2 追加 strains（品系表）。运行时 `Botany.serializeEcology()`
 * 产出的是 v2，若这里只认 v1，整份存档会被判坏档并隔离、按新世界开局。
 * 口径与 `Botany.restoreEcology` 一致：strains 缺省视为无品系（v1 档可直接按 v2 读），
 * 存在时只校验元组结构；下标越界等语义问题由 restoreEcology 静默丢弃，
 * 不在此把整份存档判为坏档。
 */
const isBotanySave = (v: unknown): boolean => {
  if (!v || typeof v !== 'object') return false;
  const b = v as Record<string, unknown>;
  if ((b.v !== 1 && b.v !== 2) || !Array.isArray(b.plants) || !Array.isArray(b.soil)) return false;
  for (const p of b.plants) {
    if (!Array.isArray(p) || p.length !== 6) return false;
    // x / z 支持负数（世界允许负坐标），y 限定在有效高度内，id 1..MAX_BLOCK_ID（16 位）
    if (!p.slice(0, 4).every((n) => Number.isInteger(n))) return false;
    if ((p[1] as number) < 1 || (p[1] as number) >= WORLD_HEIGHT) return false;
    if ((p[3] as number) <= 0 || (p[3] as number) > MAX_BLOCK_ID) return false;
    if (!finite(p[4]) || (p[4] as number) < 0 || (p[4] as number) > 100) return false;
    if (p[5] !== 0 && p[5] !== 1) return false;
  }
  for (const s of b.soil) {
    if (!Array.isArray(s) || s.length !== 4) return false;
    if (!s.slice(0, 3).every((n) => Number.isInteger(n))) return false;
    if ((s[1] as number) < 0 || (s[1] as number) >= WORLD_HEIGHT) return false;
    if (!finite(s[3]) || (s[3] as number) < 0 || (s[3] as number) > 100) return false;
  }
  // 品系表：[锚点x, 锚点y, 锚点z, STRAIN_ORDER 下标]，坐标 / 下标必须是整数。
  // 只在 v2 校验：restoreEcology 也只在 d.v === 2 时读 strains，v1 档携带无关字段
  // 应继续向后兼容，不能让校验层比业务层更严而把旧档判坏档隔离。
  if (b.v === 2 && b.strains !== undefined) {
    if (!Array.isArray(b.strains)) return false;
    for (const e of b.strains) {
      if (!Array.isArray(e) || e.length !== 4) return false;
      if (!e.every((n) => Number.isInteger(n))) return false;
      if ((e[1] as number) < 1 || (e[1] as number) >= WORLD_HEIGHT) return false;
      if ((e[3] as number) < 0) return false;
    }
  }
  return true;
};

/**
 * 熔炉存档校验：结构严格但字段可选，旧档缺省即跳过。
 *
 * 材料名只校验形状，不校验「是否已注册」——mod 材料的注册表是运行时状态，
 * 把未注册材料判成坏档会让整份存档被隔离（含该材料的玩家直接丢档）。
 * 未注册材料由注册完成后的 Smelting.degradeUnknownSlots 降级为空槽处理
 * （导入存档路径注册表已完整，可直接用 sanitizeFurnaceSlots）。
 */
const isFurnaceSave = (v: unknown): boolean => {
  if (!v || typeof v !== 'object') return false;
  const f = v as Record<string, unknown>;
  if (f.v !== 1 || !Array.isArray(f.cells)) return false;
  const slotOk = (s: unknown): boolean => {
    if (s === null) return true;
    if (!Array.isArray(s) || s.length !== 2) return false;
    return typeof s[0] === 'string' && s[0].length > 0 && s[0].length <= 64 && intIn(s[1], 1, 999);
  };
  for (const c of f.cells) {
    if (!c || typeof c !== 'object') return false;
    const cell = c as Record<string, unknown>;
    if (!Array.isArray(cell.pos) || cell.pos.length !== 3 || !cell.pos.every((n) => Number.isInteger(n))) return false;
    const y = (cell.pos as number[])[1];
    // 合法方块 y 范围是 [0, WORLD_HEIGHT)；y === WORLD_HEIGHT 是越界格
    if (y < 0 || y >= WORLD_HEIGHT) return false;
    if (!slotOk(cell.input) || !slotOk(cell.fuel) || !slotOk(cell.output)) return false;
    const burn = cell.burn,
      burnMax = cell.burnMax,
      progress = cell.progress;
    if (!finite(burn) || (burn as number) < 0) return false;
    if (!finite(burnMax) || (burnMax as number) < 0) return false;
    if (!finite(progress) || (progress as number) < 0 || (progress as number) > 60) return false;
  }
  return true;
};

/**
 * 汤锅存档校验（农夫乐事）：结构严格但字段可选，旧档缺省即跳过。
 * 口径与熔炉一致——材料名只校验形状，不校验「是否已注册」（mod 材料由注册完成后的
 * CookingPots.degradeUnknown 降级），未注册材料不能把整份存档判成坏档。
 */
const isCookingPotSave = (v: unknown): boolean => {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  if (p.v !== 1 || !Array.isArray(p.cells)) return false;
  const slotOk = (s: unknown): boolean => {
    if (!Array.isArray(s) || s.length !== 2) return false;
    return typeof s[0] === 'string' && s[0].length > 0 && s[0].length <= 64 && intIn(s[1], 1, 999);
  };
  for (const c of p.cells) {
    if (!c || typeof c !== 'object') return false;
    const cell = c as Record<string, unknown>;
    if (!Array.isArray(cell.pos) || cell.pos.length !== 3 || !cell.pos.every((n) => Number.isInteger(n))) return false;
    const y = (cell.pos as number[])[1];
    // 合法方块 y 范围是 [0, WORLD_HEIGHT)；y === WORLD_HEIGHT 是越界格
    if (y < 0 || y >= WORLD_HEIGHT) return false;
    if (!Array.isArray(cell.ingredients) || !cell.ingredients.every(slotOk)) return false;
    if (cell.output !== null && !slotOk(cell.output)) return false;
    if (!finite(cell.progress) || (cell.progress as number) < 0 || (cell.progress as number) > 60) return false;
  }
  return true;
};

/**
 * 箱子存档校验：结构严格但字段可选，旧档缺省即跳过。
 * 口径与熔炉 / 汤锅一致——材料名只校验形状，是否已注册由注册完成后的
 * ChestStore.degradeUnknown 降级。
 */
const isChestSave = (v: unknown): boolean => {
  if (!v || typeof v !== 'object') return false;
  const j = v as Record<string, unknown>;
  if (j.v !== 1 || !Array.isArray(j.cells)) return false;
  const slotOk = (s: unknown): boolean => {
    if (s === null) return true;
    if (!Array.isArray(s) || s.length !== 2) return false;
    return typeof s[0] === 'string' && s[0].length > 0 && s[0].length <= 64 && intIn(s[1], 1, 999);
  };
  for (const c of j.cells) {
    if (!c || typeof c !== 'object') return false;
    const cell = c as Record<string, unknown>;
    if (!Array.isArray(cell.pos) || cell.pos.length !== 3 || !cell.pos.every((n) => Number.isInteger(n))) return false;
    const y = (cell.pos as number[])[1];
    if (y < 0 || y >= WORLD_HEIGHT) return false;
    if (!Array.isArray(cell.slots) || cell.slots.length > 27 || !cell.slots.every(slotOk)) return false;
    if (cell.seeded !== undefined && typeof cell.seeded !== 'boolean') return false;
  }
  return true;
};

/** 世界描述符：旧档可缺省；存在时只接受约定的 infinite / planet 两种精确形状。 */
const isWorldDescriptorSave = (v: unknown): v is WorldDescriptor => {
  if (!isPlainRecord(v)) return false;
  const keys = Object.keys(v);
  if (v.type === 'infinite') return keys.length === 1;
  if (v.type === 'planet') {
    return keys.length === 2 && typeof v.size === 'number' && isPlanetSize(v.size);
  }
  return false;
};

/** 行星旅程：v1 的星区编号为 0..255，航线 id 最长 12 个字符。 */
const isPlanetJourneySave = (v: unknown): v is PlanetJourneySave => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const j = v as Record<string, unknown>;
  if (j.v !== 1 || !Array.isArray(j.sectors) || !Array.isArray(j.lines)) return false;
  // 用 for...of 而非 every：稀疏数组的空洞在 every 中会被跳过，载入后却会读出 undefined。
  for (const sector of j.sectors) if (!intIn(sector, 0, 255)) return false;
  for (const line of j.lines) if (typeof line !== 'string' || line.length > 12) return false;
  return true;
};

/**
 * 熔炉槽位降级（存档形状）：材料未注册（mod 未安装 / 已卸载 / 配方被移除）时把该槽置空，
 * 其余内容原样保留——与「缺 mod 方块降级为 air」同一原则：坏的是槽，不是整份存档。
 *
 * **不要在载档时调用**：那一刻 registry 里还没有 mod 条目，会把 mod 材料误判成未知。
 * 载档路径只做结构校验，降级推迟到插件注册之后（见 Smelting.degradeUnknownSlots）。
 * 导入存档是运行时操作、注册表已完整，可以直接用这个函数。
 *
 * 降级会往 warnings 里追加可诊断的痕迹（坐标 + 槽位 + 材料名），由调用方汇总给玩家。
 */
export function sanitizeFurnaceSlots(furnaces: { v: 1; cells: FurnaceSaveData[] }, warnings: string[] = []): number {
  let degraded = 0;
  // 存档槽是 [材料名, 数量] 元组，与运行时 { material, count } 形状不同，故不复用同一段循环
  for (const cell of furnaces.cells) {
    for (const key of ['input', 'fuel', 'output'] as const) {
      const slot = cell[key];
      if (!slot || isKnownMaterial(slot[0])) continue;
      warnings.push(`熔炉 ${cell.pos.join(',')} 的 ${key} 槽材料未注册：${slot[0]}（已降级为空槽）`);
      cell[key] = null;
      degraded++;
    }
  }
  return degraded;
}

/**
 * 汤锅材料 / 产出降级（存档形状）：未注册的材料移除、未注册的菜名清空产出槽，
 * 其余内容原样保留——与熔炉槽位降级同一原则：坏的是那一格，不是整份存档。
 *
 * **不要在载档时调用**（那一刻 registry 还没有 mod 条目）；导入存档可直接用。
 */
export function sanitizePotSlots(pots: { v: 1; cells: PotSaveData[] }, warnings: string[] = []): number {
  let degraded = 0;
  for (const cell of pots.cells) {
    const kept = cell.ingredients.filter(([material]) => {
      if (isKnownPotMaterial(material)) return true;
      warnings.push(`汤锅 ${cell.pos.join(',')} 的材料未注册：${material}（已降级移除）`);
      return false;
    });
    degraded += cell.ingredients.length - kept.length;
    cell.ingredients = kept;
    if (cell.output && !isKnownDish(cell.output[0])) {
      warnings.push(`汤锅 ${cell.pos.join(',')} 的产出未注册：${cell.output[0]}（已降级为空）`);
      cell.output = null;
      degraded++;
    }
    if (!kept.length && !cell.output) cell.progress = 0;
  }
  return degraded;
}

/**
 * 全量存档 schema 校验（v1.2.0）。
 *
 * v1.1.2 只检查了 edits / player.x / survival.inventory / hotbar 四个字段，
 * 其余字段一旦损坏会在 restore、settings 展开、hotbar.map 处二次抛错。
 * 这里一次校验到底，同时供 LocalStorageProvider.load 与 CraftAPI.save.import 使用。
 */
export function validateSave(data: unknown): data is SaveData {
  if (!data || typeof data !== 'object') return false;
  const d = data as Partial<SaveData>;
  // v3 是唯一接受的格式：v1 / v2 存档的 edits 是数字 id，无法与 palette 混用
  if (d.version !== 3 || !finite(d.seed)) return false;
  if (d.mode !== 'survival' && d.mode !== 'creative') return false;
  // v1.7 世界创建选项为可选字段：旧档缺省按默认世界 / 高度场处理
  if (d.worldType !== undefined && !isWorldType(d.worldType)) return false;
  if (d.terrainMode !== undefined && !isTerrainMode(d.terrainMode)) return false;
  // v1.6.8 生成器版本为可选字段：非法 id 视为坏档，缺省由 worldType + terrainMode 回推
  if (d.generatorVersion !== undefined && !isGeneratorVersionId(d.generatorVersion)) return false;
  // palette：索引 → 方块名。名字必须是非空字符串（解析不到的 mod 方块也合法，
  // 由 World 的两阶段解析降级处理），索引必须在数组范围内，否则 edits 会指向 undefined。
  if (!Array.isArray(d.palette)) return false;
  for (const name of d.palette) {
    if (typeof name !== 'string' || name.length === 0) return false;
  }
  if (!Array.isArray(d.edits)) return false;
  for (const e of d.edits) {
    if (!Array.isArray(e) || e.length !== 2) return false;
    if (typeof e[0] !== 'string' || !EDIT_KEY_RE.test(e[0])) return false;
    if (!intIn(e[1], 0, d.palette.length - 1)) return false;
  }
  const p = d.player;
  if (
    !p ||
    !inRange(p.x, -MAX_COORD, MAX_COORD) ||
    !inWorldY(p.y) ||
    !inRange(p.z, -MAX_COORD, MAX_COORD) ||
    !finite(p.yaw) ||
    !finite(p.pitch) ||
    typeof p.fly !== 'boolean'
  )
    return false;
  const s = d.survival;
  if (
    !s ||
    !inRange(s.health, 0, MAX_HEALTH) ||
    !inRange(s.hunger, 0, MAX_HUNGER) ||
    !inRange(s.breath, 0, MAX_BREATH) ||
    !Array.isArray(s.inventory) ||
    !isVec3(s.spawn)
  )
    return false;
  // v1.5.3 饱和度为可选字段：旧档缺省放行，存在时必须落在 0~20
  if (s.saturation !== undefined && !inRange(s.saturation, 0, MAX_HUNGER)) return false;
  // PR5 温暖值为可选字段：旧档缺省放行，存在时必须落在 0~100
  if (s.warmth !== undefined && !inRange(s.warmth, 0, 100)) return false;
  // 经验总点数为可选字段（基础体验还原工程 第二轮）：旧档缺省按 0，存在时必须是非负整数
  if (s.xp !== undefined && !intIn(s.xp, 0, 100_000_000)) return false;
  for (const e of s.inventory) {
    if (!Array.isArray(e) || e.length !== 2 || typeof e[0] !== 'string') return false;
    if (!ITEM_KEY_RE.test(e[0]) && !BLOCK_KEY_RE.test(e[0])) return false;
    if (!intIn(e[1], 1, 999)) return false;
    if (BLOCK_KEY_RE.test(e[0]) && !intIn(Number(e[0].slice(2)), 1, MAX_BLOCK_ID)) return false;
  }
  if (
    !finite(d.dayTime) ||
    d.dayTime < 0 ||
    d.dayTime > 1 ||
    !Array.isArray(d.hotbar) ||
    d.hotbar.length !== 9 ||
    !d.hotbar.every(isStack)
  )
    return false;
  // slot 用作 hotbar.slots 的数组下标：小数会读出 undefined 并清空手持物
  if (!intIn(d.slot, 0, 8)) return false;
  const st = d.settings;
  if (!st || typeof st.sound !== 'boolean' || !finite(st.renderDistance) || !finite(st.sensitivity) || !finite(st.fov))
    return false;
  // 设置页新增字段为可选：旧档没有时按默认值处理，不影响校验通过
  if (st.volume !== undefined && !finite(st.volume)) return false;
  if (st.invertY !== undefined && typeof st.invertY !== 'boolean') return false;
  // v1.6 生态字段为可选，旧档缺省仍通过
  if (d.dayCount !== undefined && !intIn(d.dayCount, 0, Number.MAX_SAFE_INTEGER)) return false;
  if (d.playTime !== undefined && (!finite(d.playTime) || d.playTime < 0)) return false;
  if (d.world !== undefined && !isWorldDescriptorSave(d.world)) return false;
  if (d.journey !== undefined && !isPlanetJourneySave(d.journey)) return false;
  if (d.botany !== undefined && !isBotanySave(d.botany)) return false;
  // 熔炉字段为可选，旧档缺省仍通过
  if (d.furnaces !== undefined && !isFurnaceSave(d.furnaces)) return false;
  // 汤锅字段为可选（农夫乐事），旧档缺省仍通过
  if (d.cookingPots !== undefined && !isCookingPotSave(d.cookingPots)) return false;
  // 箱子字段为可选（基础体验还原工程 第二轮），旧档缺省仍通过
  if (d.chests !== undefined && !isChestSave(d.chests)) return false;
  // 画仓库字段为可选（绘画台与画，1.6.9），旧档缺省仍通过；条目非法即整份存档判坏
  if (d.paintings !== undefined && !isPaintingsSave(d.paintings)) return false;
  // 展示框字段为可选（P6），旧档缺省仍通过；条目非法即整份存档判坏
  if (d.itemFrames !== undefined && !isItemFramesSave(d.itemFrames)) return false;
  // 盔甲架字段为可选（P6），旧档缺省仍通过；条目非法即整份存档判坏
  if (d.armorStands !== undefined && !isArmorStandsSave(d.armorStands)) return false;
  // 信标选择字段为可选（P8-B），旧档缺省仍通过；条目非法即整份存档判坏
  if (d.beacons !== undefined && !isBeaconsSave(d.beacons)) return false;
  if (d.plugins !== undefined && !isPlainRecord(d.plugins)) return false;
  return finite(d.savedAt);
}

export type SaveLoadResult =
  | { status: 'ok'; data: SaveData }
  | { status: 'no-save' }
  /** 版本过旧（v1 / v2）：格式本身可能完好，只是不再兼容——与「损坏」分开呈现 */
  | { status: 'legacy'; reason: string }
  | { status: 'corrupt'; reason: string }
  | { status: 'transient-error'; reason: string };

/** 备份后缀：旧版本档与坏档分开命名，便于玩家 / 支持人员区分 */
export type QuarantineKind = 'corrupt' | 'legacy';

export interface ISaveProvider {
  load(): Promise<SaveData | null>;
  /** 三态加载（H01）：区分「无档 / 旧版本 / 坏档 / 瞬时故障」，调用方据此决定是否允许覆盖写 */
  loadResult?(): Promise<SaveLoadResult>;
  /** 坏档 / 旧档隔离（H01）：把原始存档复制到备份 key 而非丢弃，返回是否隔离成功 */
  quarantine?(kind?: QuarantineKind): Promise<boolean>;
  /** 返回写入的字节数（可选），用于 save:done 事件 */
  save(data: SaveData): Promise<number | void>;
  clear(): Promise<void>;
}

/**
 * 版本号是否属于「旧格式」：只用于区分备份后缀与提示文案，
 * 不改变「v3 不兼容 v1 / v2」这个既定决策。
 */
export function isLegacySaveVersion(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const v = (raw as { version?: unknown }).version;
  return v === 1 || v === 2;
}

/**
 * 解析后的原始存档 → 加载结果。两个 provider 共用，避免分类口径分叉：
 * 旧版本优先判 legacy（哪怕字段也已损坏——玩家需要知道该装旧版本还是备份）。
 */
function classifySave(raw: unknown): SaveLoadResult {
  if (isLegacySaveVersion(raw)) {
    const v = (raw as { version: number }).version;
    return { status: 'legacy', reason: `存档版本过旧（v${v}）` };
  }
  const data = normalizeSave(raw);
  if (data) return { status: 'ok', data };
  return { status: 'corrupt', reason: '存档字段校验失败' };
}

/**
 * 加载结果统一入口：老式 provider（load 可能 throw）也包装成结果对象，
 * 任何加载路径都不会再出现「读不出来 → 当作无档 → 覆盖清档」的静默丢失。
 */
export async function loadSaveResult(provider: ISaveProvider): Promise<SaveLoadResult> {
  try {
    if (provider.loadResult) return await provider.loadResult();
    const data = await provider.load();
    return data ? { status: 'ok', data } : { status: 'no-save' };
  } catch (e) {
    return { status: 'transient-error', reason: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 旧档判定 + 全量 schema 校验（LocalStorageProvider / IndexedDBProvider / 文件导入共用）。
 * v3 不兼容 v1 / v2：旧档一律返回 null（当作无存档），由调用方按新世界开局。
 */
export function normalizeSave(raw: unknown): SaveData | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = raw as Partial<SaveData>;
  if (typeof parsed.seed !== 'number') return null;
  if (parsed.version !== 3) return null;
  // 信标选择是可选的增量字段：混入坏 cell 时按条目丢弃并保留整份存档，
  // 而不是让一个坏坐标 / 坏效果把整档拖成 corrupt（与 BeaconStore.restore 同口径）。
  if (parsed.beacons !== undefined) {
    const cleaned = sanitizeBeaconsSave(parsed.beacons);
    if (cleaned) parsed.beacons = cleaned;
    else delete parsed.beacons;
  }
  // 全量 schema 校验：坏档一律当作无存档，避免启动中途抛错卡死。
  // 这里只校验结构，不校验「材料是否已注册」——载档时 mod 还没注册，
  // 材料合法性由组装根在注册完成后调用 Smelting.degradeUnknownSlots 处理。
  if (!validateSave(parsed)) return null;
  // v1.6：旧档缺生态字段时补默认值，不影响既有存档
  if (parsed.dayCount === undefined) parsed.dayCount = 0;
  if (parsed.playTime === undefined) parsed.playTime = 0;
  // v1.7：旧档没有世界创建选项，按默认世界 / 经典高度场补齐；
  // terrainMode 保留存档值（undefined 时由生成器默认 heightfield），避免把
  // 已载入存档的显式设置（如 density）静默覆盖回 heightfield。
  if (parsed.worldType === undefined) parsed.worldType = 'default';
  // v1.6.8：旧档无生成器版本字段时，按世界类型 + 地形方式回推稳定版本，供 F3 / 关于页显示
  if (parsed.generatorVersion === undefined) {
    parsed.generatorVersion = resolveGeneratorVersion(parsed.worldType, parsed.terrainMode ?? 'heightfield').id;
  }
  return parsed;
}

export class LocalStorageProvider implements ISaveProvider {
  constructor(private key = 'minecraft-ts-save-v1') {}

  async load(): Promise<SaveData | null> {
    const res = await this.loadResult();
    return res.status === 'ok' ? res.data : null;
  }

  async loadResult(): Promise<SaveLoadResult> {
    let raw: string | null;
    try {
      raw = localStorage.getItem(this.key);
    } catch {
      return { status: 'transient-error', reason: 'localStorage 不可用' };
    }
    if (!raw) return { status: 'no-save' };
    try {
      return classifySave(JSON.parse(raw));
    } catch {
      return { status: 'corrupt', reason: '存档不是有效的 JSON' };
    }
  }

  async quarantine(kind: QuarantineKind = 'corrupt'): Promise<boolean> {
    try {
      const raw = localStorage.getItem(this.key);
      if (!raw) return false;
      localStorage.setItem(`${this.key}-${kind}-${Date.now()}`, raw);
      return true;
    } catch {
      return false;
    }
  }

  async save(data: SaveData): Promise<number> {
    const json = JSON.stringify(data);
    localStorage.setItem(this.key, json);
    return json.length;
  }

  async clear(): Promise<void> {
    localStorage.removeItem(this.key);
  }
}

const IDB_NAME = 'minecraft-ts';
const IDB_STORE = 'saves';

/**
 * IndexedDB 存档后端（CraftAPI.setSaveProvider 可替换，默认首选）。
 *
 * localStorage 5MB 上限是「存档丢失」类差评的隐患：世界差分随游玩增长，
 * 超限后 setItem 抛 QuotaExceededError 只能丢档。IndexedDB 配额大一个数量级、
 * 异步读写不阻塞主线程，是浏览器端存档的正确默认；localStorage 降级兜底。
 */
export class IndexedDBProvider implements ISaveProvider {
  constructor(private key = 'minecraft-ts-save-v1') {}

  /** 浏览器不支持 / 隐私模式禁用时返回 null，调用方降级 localStorage */
  static isSupported(): boolean {
    try {
      return typeof indexedDB !== 'undefined' && indexedDB !== null;
    } catch {
      return false;
    }
  }

  private open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      if (!IndexedDBProvider.isSupported()) {
        reject(new Error('IndexedDB 不可用'));
        return;
      }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB 打开失败'));
      req.onblocked = () => reject(new Error('IndexedDB 被其他标签页占用'));
    });
  }

  private async tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const t = db.transaction(IDB_STORE, mode);
        let result: T;
        const req = fn(t.objectStore(IDB_STORE));
        // H02：等 transaction.oncomplete（事务真正持久化）而不是 req.onsuccess，
        // 否则页面卸载阶段发起的写入可能未提交就被浏览器丢弃
        req.onsuccess = () => {
          result = req.result;
        };
        req.onerror = () => reject(req.error ?? new Error('IndexedDB 事务失败'));
        t.oncomplete = () => resolve(result);
        t.onabort = () => reject(t.error ?? new Error('IndexedDB 事务中止'));
      });
    } finally {
      db.close();
    }
  }

  async load(): Promise<SaveData | null> {
    const res = await this.loadResult();
    return res.status === 'ok' ? res.data : null;
  }

  async loadResult(): Promise<SaveLoadResult> {
    let raw: unknown;
    try {
      raw = await this.tx<unknown>('readonly', (s) => s.get(this.key) as IDBRequest<unknown>);
    } catch (e) {
      return { status: 'transient-error', reason: e instanceof Error ? e.message : 'IndexedDB 读取失败' };
    }
    if (raw === null || raw === undefined) return { status: 'no-save' };
    return classifySave(raw);
  }

  async quarantine(kind: QuarantineKind = 'corrupt'): Promise<boolean> {
    try {
      const raw = await this.tx<unknown>('readonly', (s) => s.get(this.key) as IDBRequest<unknown>);
      if (raw === null || raw === undefined) return false;
      await this.tx('readwrite', (s) => s.put(raw, `${this.key}-${kind}-${Date.now()}`) as IDBRequest<IDBValidKey>);
      return true;
    } catch {
      return false;
    }
  }

  async save(data: SaveData): Promise<number> {
    // H04：直接结构化克隆写入——JSON.stringify/parse 往返纯属多余，
    // 且与 edits 数量成正比、全跑在主线程（每 8 秒一次 autosave）。
    // 度量口径：edits 条数 + palette 条数（v3 起 palette 也随档增长，不能只数 edits）
    await this.tx('readwrite', (s) => s.put(data, this.key) as IDBRequest<IDBValidKey>);
    return data.edits.length + data.palette.length;
  }

  async clear(): Promise<void> {
    try {
      await this.tx('readwrite', (s) => s.delete(this.key) as unknown as IDBRequest<undefined>);
    } catch {
      /* 无档可清 */
    }
  }
}

/**
 * 默认存档后端：优先 IndexedDB，不可用时降级 localStorage。
 * localStorage 里的历史存档会一次性迁移到 IndexedDB（原 key 保留作手工兜底）。
 */
export async function createDefaultSaveProvider(): Promise<ISaveProvider> {
  const legacy = new LocalStorageProvider();
  if (!IndexedDBProvider.isSupported()) return legacy;
  const idb = new IndexedDBProvider();
  try {
    // 旧版本档也算「有档」：交给主流程按 legacy 备份并提示，不能当无档静默开新世界
    if ((await idb.loadResult()).status !== 'no-save') return idb;
    const old = await legacy.loadResult();
    if (old.status === 'ok') {
      await idb.save(old.data);
      console.info('[save] 已把 localStorage 存档迁移到 IndexedDB');
      return idb;
    }
    // 只有 localStorage 里留着旧版本档：用 localStorage 后端报告 legacy 并备份。
    // 新世界首次保存会覆盖同一个 key（旧内容已在 -legacy-<ts> 留底），下次启动即正常迁移。
    if (old.status === 'legacy') return legacy;
    return idb;
  } catch {
    return legacy;
  }
}

// ---- 存档文件导出 / 导入（.json）----

/** 导出为 .json 文件下载（备份 / 跨浏览器迁移） */
export function downloadSave(data: SaveData): void {
  const stamp = new Date(data.savedAt || Date.now());
  const pad = (n: number) => String(n).padStart(2, '0');
  const name = `minecraft-ts-save-${data.seed}-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}.json`;
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** 解析导入的存档文本；格式非法或 schema 校验失败返回 null */
export function parseSaveFile(text: string): SaveData | null {
  try {
    return normalizeSave(JSON.parse(text));
  } catch {
    return null;
  }
}

/** 弹出文件选择器导入存档；用户取消返回 null，内容非法抛错（调用方提示） */
export function pickSaveFile(): Promise<SaveData | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.style.display = 'none';
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      input.remove();
      fn();
    };
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) {
        settle(() => resolve(null));
        return;
      }
      void file.text().then(
        (text) => {
          const data = parseSaveFile(text);
          if (!data) {
            settle(() => reject(new Error('存档文件格式校验失败')));
            return;
          }
          settle(() => resolve(data));
        },
        (e) => settle(() => reject(e)),
      );
    });
    // 部分浏览器取消选择不触发 change：窗口重新获得焦点时按取消处理
    const onFocus = () => {
      window.setTimeout(() => {
        if (!input.files?.length) settle(() => resolve(null));
        window.removeEventListener('focus', onFocus);
      }, 500);
    };
    window.addEventListener('focus', onFocus);
    document.body.appendChild(input);
    input.click();
  });
}
