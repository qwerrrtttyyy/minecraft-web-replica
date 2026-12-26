/**
 * 地形生成器版本注册表（v1.6.8 新增）。
 *
 * 设计目标：把「世界创建页能选的地形组合」抽象为带版本号、可枚举、可扩展的生成器身份，
 * 供 UI 展示、存档记录与诊断使用。绝大多数版本仍是**展示 / 身份层**：生成由
 * `DefaultGenerator` 依据 worldType + terrainMode 执行，避免改动逐位哈希；
 * 仅实验版本 `classic-v3-islands` 通过 `resolveGeneratorVersion` 显式开启岛屿剖面。
 *
 * 「支持各版本地形生成器」的扩展方式：在 GENERATOR_VERSIONS 追加一项，声明它对应的
 * worldType + terrainMode 与算法族。旧档没有 generatorVersion 字段时，由
 * `resolveGeneratorVersion(worldType, terrainMode)` 按组合回推，保证向后兼容。
 */
import type { TerrainMode, WorldType } from './worldTypes';

/** 生成器版本 id：稳定标识，写入存档，追加新版本时用新 id，不复用 */
export type GeneratorVersionId =
  | 'classic-v1'
  | 'density-v1'
  | 'flat-v1'
  | 'classic-v2-continents'
  | 'density-v2-caves'
  // 岛屿生成：末尾追加，旧档不会解析到该 id，地形逐位不变
  | 'classic-v3-islands';

/** 算法族：供诊断与 UI 分组，不与具体版本绑定 */
export type GeneratorFamily = 'heightfield' | 'density' | 'flat';

export interface GeneratorVersion {
  readonly id: GeneratorVersionId;
  /** 面向玩家的简短名称，如「经典高度场」 */
  readonly label: string;
  /** 版本号，如「1.0」；与项目 VERSION 解耦，只在生成器算法变更时推进 */
  readonly version: string;
  /** 算法族 */
  readonly family: GeneratorFamily;
  /** 该版本对应的世界创建选项（存档缺字段时据此回推） */
  readonly worldType: WorldType;
  readonly terrainMode: TerrainMode;
  /** 一句话说明，用于创建页卡片与关于页 */
  readonly description: string;
  /** 是否稳定版（false = 实验性） */
  readonly stable: boolean;
}

/**
 * 版本清单：顺序即 UI 展示顺序。每个 (worldType, terrainMode) 组合至多一个稳定版本；
 * 组合可挂多个版本（如 classic-v1 与 classic-v2-continents），此时以存档显式 id 为准，
 * 缺字段时取 stable 优先、再取清单靠前者。
 */
export const GENERATOR_VERSIONS: readonly GeneratorVersion[] = [
  {
    id: 'classic-v1',
    label: '经典高度场',
    version: '1.0',
    family: 'heightfield',
    worldType: 'default',
    terrainMode: 'heightfield',
    description: '逐列生成地形高度，起伏平滑，生成速度最快。',
    stable: true,
  },
  {
    id: 'density-v1',
    label: '3D 密度场',
    version: '1.0',
    family: 'density',
    worldType: 'default',
    terrainMode: 'density',
    description: '用三维密度噪声雕刻地形，出现岩檐、悬空岩块与立体洞穴。',
    stable: true,
  },
  {
    id: 'flat-v1',
    label: '超平坦',
    version: '1.0',
    family: 'flat',
    worldType: 'flat',
    terrainMode: 'heightfield',
    description: '基岩 + 2 层泥土 + 草方块的平整地皮，适合建造与红石实验。',
    stable: true,
  },
  // 预留：实验性版本，默认不在创建页主列表按稳定版排序展示；接入算法后把 stable 置 true。
  {
    id: 'classic-v2-continents',
    label: '经典高度场·大陆重构',
    version: '2.0-exp',
    family: 'heightfield',
    worldType: 'default',
    terrainMode: 'heightfield',
    description: '实验性大陆分布重调，海陆比例与山脉走向与经典版不同。',
    stable: false,
  },
  {
    id: 'density-v2-caves',
    label: '3D 密度场·洞穴扩展',
    version: '2.0-exp',
    family: 'density',
    worldType: 'default',
    terrainMode: 'density',
    description: '实验性洞穴网络扩展，洞穴连通度更高。',
    stable: false,
  },
  {
    id: 'classic-v3-islands',
    label: '经典高度场·群岛',
    version: '3.0-exp',
    family: 'heightfield',
    worldType: 'default',
    terrainMode: 'heightfield',
    description: '实验性岛屿生成：深海群岛带、火山岛 / 环礁潟湖 / 沙洲，含礁盘与浅滩剖面。',
    stable: false,
  },
];

const BY_ID = new Map<GeneratorVersionId, GeneratorVersion>(GENERATOR_VERSIONS.map((v) => [v.id, v]));

/** 组合 key 的唯一拼接入口，注册表索引与存档回推共用，避免规则漂移 */
const comboKey = (worldType: WorldType, terrainMode: TerrainMode): string => `${worldType}|${terrainMode}`;
const DEFAULT_COMBO = comboKey('default', 'heightfield');
const FLAT_COMBO = comboKey('flat', 'heightfield');

/** 默认展示版本（stable 优先、清单靠前者） */
const DEFAULT_BY_COMBO = new Map<string, GeneratorVersion>();
for (const v of GENERATOR_VERSIONS) {
  const key = comboKey(v.worldType, v.terrainMode);
  const prev = DEFAULT_BY_COMBO.get(key);
  if (!prev || (!prev.stable && v.stable)) DEFAULT_BY_COMBO.set(key, v);
}

/** 取组合的默认稳定版；缺失说明注册表不完整，显式抛错而非静默回退掩盖不变量 */
function defaultVersion(combo: string): GeneratorVersion {
  const found = DEFAULT_BY_COMBO.get(combo);
  if (!found) throw new Error(`生成器版本注册表缺少默认组合: ${combo}`);
  return found;
}

export function isGeneratorVersionId(v: unknown): v is GeneratorVersionId {
  return typeof v === 'string' && BY_ID.has(v as GeneratorVersionId);
}

export function generatorVersionById(id: GeneratorVersionId): GeneratorVersion {
  const found = BY_ID.get(id);
  if (!found) throw new Error(`未知生成器版本: ${id}`);
  return found;
}

/** 按存档显式 id 取版本；id 非法 / 缺失时按组合回推（旧档兼容） */
export function resolveGeneratorVersion(
  worldType: WorldType,
  terrainMode: TerrainMode,
  id?: GeneratorVersionId,
): GeneratorVersion {
  // 一次查表覆盖合法与非法 id：非法 id 得到 undefined，与 isGeneratorVersionId 判定等价
  const explicit = id !== undefined ? BY_ID.get(id) : undefined;
  // 超平坦世界固定使用 flat 版本（地形方式不参与），即使传入了非法组合也回推到 flat
  if (worldType === 'flat') {
    if (explicit?.family === 'flat') return explicit;
    return defaultVersion(FLAT_COMBO);
  }
  // 显式 id 的组合必须与世界选项一致，否则视为坏 id，回推
  if (explicit && explicit.worldType === worldType && explicit.terrainMode === terrainMode) return explicit;
  return DEFAULT_BY_COMBO.get(comboKey(worldType, terrainMode)) ?? defaultVersion(DEFAULT_COMBO);
}

/** 创建页可展示的稳定版本（实验性版本由设置页单独提供，不混入主列表） */
export function stableGeneratorVersions(): readonly GeneratorVersion[] {
  return GENERATOR_VERSIONS.filter((v) => v.stable);
}

/**
 * 按 (worldType, terrainMode) 组合取所有注册版本（稳定 + 实验）。
 * 创建页选择时按当前组合过滤，保证用户只能看到与当前世界类型 / 地形方式兼容的版本。
 */
export function versionsForCombo(worldType: WorldType, terrainMode: TerrainMode): readonly GeneratorVersion[] {
  return GENERATOR_VERSIONS.filter((v) => v.worldType === worldType && v.terrainMode === terrainMode);
}

/** 带版本号的完整名称，如「经典高度场 1.0」 */
export function generatorVersionLabel(v: GeneratorVersion): string {
  return `${v.label} ${v.version}`;
}
