/**
 * 世界创建选项（v1.7 地形生成更新）。
 *
 * 与 `TerrainOptions` 的关系：这里只放「玩家在世界创建页能选的离散值」及其展示文案，
 * 生成器只消费 `WorldType` / `TerrainMode` 两个联合类型；具体振幅、密度阈值等
 * 连续参数仍在 `generator.ts` 的 `TerrainOptions` / `DEFAULT_TERRAIN` 里。
 *
 * 这份文件是 UI、存档、生成器三方的唯一取值来源，避免字符串字面量散落。
 */

/**
 * 世界类型：
 * - `default`：默认世界（大陆 / 海洋 / 群系 / 洞穴 / 结构）；
 * - `flat`：超平坦世界（基岩 + 2 层泥土 + 草方块，无洞穴 / 矿脉 / 树木 / 结构）。
 */
export type WorldType = 'default' | 'flat';

/**
 * 地形生成方式（仅默认世界生效）：
 * - `heightfield`：经典高度场，逐列生成高度，起伏平滑、性能稳定；
 * - `density`：3D 密度场，在高度场之上叠加三维密度噪声，生成岩檐 / 悬空岩块 / 三维洞穴。
 */
export type TerrainMode = 'heightfield' | 'density';

export interface WorldTypeOption {
  value: WorldType;
  label: string;
  description: string;
}

export interface TerrainModeOption {
  value: TerrainMode;
  label: string;
  description: string;
}

export const WORLD_TYPE_OPTIONS: readonly WorldTypeOption[] = [
  {
    value: 'default',
    label: '默认',
    description: '大陆、海洋、群系、洞穴与结构，完整的地形体验。',
  },
  {
    value: 'flat',
    label: '超平坦',
    description: '平坦的草原世界，适合建造、红石实验与快速开工。',
  },
];

export const TERRAIN_MODE_OPTIONS: readonly TerrainModeOption[] = [
  {
    value: 'heightfield',
    label: '经典高度场',
    description: '逐列生成地形高度，起伏平滑，生成速度最快。',
  },
  {
    value: 'density',
    label: '3D 密度场',
    description: '用三维密度噪声雕刻地形，出现岩檐、悬空岩块与立体洞穴。',
  },
];

/** 超平坦世界的草方块地表高度（基岩 y=0，泥土 y=1~2，草方块 y=3） */
export const FLAT_GROUND = 3;

export function isWorldType(v: unknown): v is WorldType {
  return v === 'default' || v === 'flat';
}

export function isTerrainMode(v: unknown): v is TerrainMode {
  return v === 'heightfield' || v === 'density';
}

export function worldTypeLabel(v: WorldType): string {
  return WORLD_TYPE_OPTIONS.find((o) => o.value === v)?.label ?? '默认';
}

export function terrainModeLabel(v: TerrainMode): string {
  return TERRAIN_MODE_OPTIONS.find((o) => o.value === v)?.label ?? '经典高度场';
}
