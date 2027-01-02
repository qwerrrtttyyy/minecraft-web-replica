/**
 * 静态结构模板（纯数据）：村庄小屋 / 废弃矿井 / 地牢 / 沉船 / 海底遗迹，
 * 以及村庄簇的布局与设施。
 *
 * 本模块只描述形状、方块名、配色与放置参数，不 import three / World / DOM。
 * 村庄布局的「随机性」全部来自 core/village 的确定性哈希（同一 seed 永远同一布局），
 * DefaultGenerator 在构造时把方块名解析为 id，Worker 通过 blockIdSource(config.ids)
 * 复刻同一份生成器即可逐位得到相同的结构。
 */

import { PROFESSIONS } from '../core/tuning';
import { professionDef, villageHash } from '../core/village';

/** 职业 id 列表（布局派生与模板登记共用，顺序即 PROFESSIONS 的声明顺序） */
const PROFESSION_IDS: readonly string[] = PROFESSIONS.map((p) => p.id);

export type StructureKind =
  | 'village_house'
  | 'mineshaft'
  | 'dungeon'
  | 'shipwreck'
  | 'ocean_ruins'
  | 'tropical_ruin'
  | 'wasteland_ruin'
  // v1.6.5 草原生态
  | 'haystack'
  | 'abandoned_barn'
  | 'ranch_paddock'
  // 铜矿工艺与青铜时代
  | 'bronze_ruin'
  // 1.6.12 行星式内容更新
  | 'starlight_ruin'
  // 1.6.13 溶洞更新
  | 'karst_cavern'
  // 动态海洋与更真实的岛屿（独立放置路径，不走整平地基）
  | 'lighthouse'
  | 'pier'
  // 1.6.14 岩浆湖洞与熔岩喷涌
  | 'lava_chamber';
/** 岛屿结构种类：由 S2 在 generator.ts 的独立放置路径消费 */
export const ISLAND_STRUCTURE_KINDS = ['lighthouse', 'pier'] as const;
export type IslandStructureKind = (typeof ISLAND_STRUCTURE_KINDS)[number];
/** 村庄设施部件：不走 STRUCTURE_KINDS 的网格判定，由村庄布局直接摆放 */
export type StructurePartKind = StructureKind | 'village_well' | 'village_lamp' | 'village_station';

export interface StructureBlock {
  dx: number;
  dy: number;
  dz: number;
  block: string;
}

export interface StructurePalette {
  wall: string;
  floor: string;
  roof: string;
  accent: string;
  light: string;
}

/** 结构群系白名单：未列出者保持「所有非海洋 / 海滩群系」的默认行为 */
export const STRUCTURE_BIOMES: Partial<Record<StructureKind, readonly string[]>> = {
  haystack: ['plains', 'savanna'],
  abandoned_barn: ['plains', 'savanna'],
  ranch_paddock: ['plains', 'savanna'],
  // 岛屿结构：灯塔立在岛最高点，栈桥架在海岸水面上（atoll 为 S2 新增群系）
  lighthouse: ['beach', 'palm_beach', 'volcano', 'skerry', 'mangrove', 'atoll'],
  pier: ['beach', 'palm_beach', 'skerry', 'mangrove', 'atoll', 'ocean'],
  // 星辉遗迹只在行星式的三个星象群系出现
  starlight_ruin: ['starlit_meadow', 'aurora_tundra', 'meteor_wastes'],
  // 溶洞厅只在喀斯特群系地下出现
  karst_cavern: ['karst_peak', 'karst_spring'],
  // 岩浆湖洞只在火山岛 / 荒芜大陆的地下出现
  lava_chamber: ['volcano', 'wasteland'],
};

export interface StructureTemplate {
  kind: StructurePartKind;
  width: number;
  height: number;
  depth: number;
  blocks: readonly StructureBlock[];
}

export const STRUCTURE_KINDS: readonly StructureKind[] = [
  'village_house',
  'mineshaft',
  'dungeon',
  'shipwreck',
  'ocean_ruins',
  'tropical_ruin',
  'wasteland_ruin',
  // v1.6.5 草原生态
  'haystack',
  'abandoned_barn',
  'ranch_paddock',
  // 铜矿工艺与青铜时代
  'bronze_ruin',
  // 1.6.12 行星式内容更新
  'starlight_ruin',
  // 1.6.13 溶洞更新
  'karst_cavern',
  // 动态海洋与更真实的岛屿（独立放置路径）
  'lighthouse',
  'pier',
  // 1.6.14 岩浆湖洞与熔岩喷涌
  'lava_chamber',
];

const OAK: StructurePalette = {
  wall: 'oak_planks',
  floor: 'oak_planks',
  roof: 'oak_planks',
  accent: 'glass',
  light: 'torch',
};
const BIRCH: StructurePalette = {
  wall: 'birch_planks',
  floor: 'birch_planks',
  roof: 'birch_planks',
  accent: 'glass',
  light: 'torch',
};
const SPRUCE: StructurePalette = {
  wall: 'spruce_planks',
  floor: 'spruce_planks',
  roof: 'spruce_planks',
  accent: 'glass',
  light: 'lantern',
};
const ACACIA: StructurePalette = {
  wall: 'acacia_planks',
  floor: 'acacia_planks',
  roof: 'acacia_planks',
  accent: 'glass',
  light: 'torch',
};
const CHERRY: StructurePalette = {
  wall: 'cherry_planks',
  floor: 'cherry_planks',
  roof: 'cherry_planks',
  accent: 'glass',
  light: 'lantern',
};
const SANDSTONE: StructurePalette = {
  wall: 'sandstone',
  floor: 'smooth_sandstone',
  roof: 'sandstone',
  accent: 'glass',
  light: 'lantern',
};
const GLACIER: StructurePalette = {
  wall: 'packed_ice',
  floor: 'blue_ice',
  roof: 'packed_ice',
  accent: 'ice',
  light: 'lantern',
};

/** 16 个陆地群系的村庄配色；ocean / beach 不生成村庄 */
export const STRUCTURE_PALETTES: Readonly<Record<string, StructurePalette>> = {
  plains: OAK,
  forest: OAK,
  jungle: OAK,
  swamp: OAK,
  mushroom_grove: OAK,
  bamboo_grove: OAK,
  dark_forest: OAK,
  birch_forest: BIRCH,
  taiga: SPRUCE,
  snowy_taiga: SPRUCE,
  alpine: SPRUCE,
  snowy_tundra: SPRUCE,
  glacier: GLACIER,
  savanna: ACACIA,
  cherry: CHERRY,
  desert: SANDSTONE,
  mesa: SANDSTONE,
  // ---- 热带风光：棕榈木 + 茅草的海滩小屋 / 红树林木屋 ----
  palm_beach: {
    wall: 'palm_planks',
    floor: 'palm_planks',
    roof: 'thatch',
    accent: 'glass',
    light: 'palm_lantern',
  },
  mangrove: {
    wall: 'mangrove_log',
    floor: 'palm_planks',
    roof: 'thatch',
    accent: 'glass',
    light: 'palm_lantern',
  },
  // ---- 荒芜的大陆：枯木 + 风化砖的荒芜小屋 ----
  wasteland: {
    wall: 'dead_planks',
    floor: 'cracked_dirt',
    roof: 'dead_planks',
    accent: 'ruin_bricks',
    light: 'wisp_lantern',
  },
  dead_forest: {
    wall: 'dead_log',
    floor: 'dead_planks',
    roof: 'dead_planks',
    accent: 'glass',
    light: 'wisp_lantern',
  },
  salt_flat: {
    wall: 'ruin_bricks',
    floor: 'salt_block',
    roof: 'ruin_mossy',
    accent: 'bone_shard',
    light: 'wisp_lantern',
  },
};

export const MINE_PALETTE: StructurePalette = {
  wall: 'oak_planks',
  floor: 'cobblestone',
  roof: 'oak_planks',
  accent: 'gravel',
  light: 'glow_torch',
};
export const DUNGEON_PALETTE: StructurePalette = {
  wall: 'mossy_cobblestone',
  floor: 'stone_bricks',
  roof: 'stone_bricks',
  accent: 'bookshelf',
  light: 'lantern',
};

/** 深邃之海：沉船——浸水的杉木船壳，龙骨用橡木原木，宝物直接嵌在船舱里 */
export const SHIPWRECK_PALETTE: StructurePalette = {
  wall: 'spruce_planks',
  floor: 'spruce_planks',
  roof: 'oak_log',
  accent: 'bone_block',
  light: 'sea_lantern',
};
/** 深邃之海：海底遗迹——海晶砖系残垣，中央气泡柱直通海面供氧 */
export const OCEAN_RUINS_PALETTE: StructurePalette = {
  wall: 'prismarine_bricks',
  floor: 'dark_prismarine',
  roof: 'prismarine',
  accent: 'mossy_prismarine',
  light: 'sea_lantern',
};

/** 热带风光：火山岛遗留遗迹——火山岩残垣 + 熔岩壳发光缝 */
export const TROPIC_RUIN_PALETTE: StructurePalette = {
  wall: 'volcanic_rock',
  floor: 'black_sand',
  roof: 'volcanic_rock',
  accent: 'magma_crust',
  light: 'palm_lantern',
};

/** 荒芜的大陆：荒芜遗迹——风化砖断塔 + 苔纹点缀 + 鬼火灯笼冷光 */
export const WASTELAND_RUIN_PALETTE: StructurePalette = {
  wall: 'ruin_bricks',
  floor: 'charred_soil',
  roof: 'ruin_bricks',
  accent: 'ruin_mossy',
  light: 'wisp_lantern',
};

/** 铜矿工艺与青铜时代：青铜遗迹——古铸造场残垣，铜材与青铜块记录失落的合金工艺 */
export const BRONZE_RUIN_PALETTE: StructurePalette = {
  wall: 'stone_bricks',
  floor: 'cut_copper',
  roof: 'bronze_block',
  accent: 'oxidized_copper',
  light: 'copper_bulb',
};

/** 1.6.12 行星式内容更新：星辉遗迹——陨星砖断垣观星台，月华砖地 + 陨击玻璃嵌面 + 星灯冷光 */
export const STARLIGHT_RUIN_PALETTE: StructurePalette = {
  wall: 'meteorite_bricks',
  floor: 'moonlit_bricks',
  roof: 'meteorite_bricks',
  accent: 'crater_glass',
  light: 'star_lamp',
};

/** 1.6.13 溶洞更新：溶洞厅——石灰岩溶厅 + 暗河石地 + 钙华点缀 + 溶洞灯暖光 */
export const KARST_CAVERN_PALETTE: StructurePalette = {
  wall: 'limestone',
  floor: 'river_stone',
  roof: 'dripstone_block',
  accent: 'travertine',
  light: 'cave_lantern',
};

/** 1.6.14 岩浆湖洞：熔岩砖 / 熔岩石地 / 岩浆砖穹顶 + 岩浆块 / 晶簇装饰，中门暖光 */
export const LAVA_CHAMBER_PALETTE: StructurePalette = {
  wall: 'lava_bricks',
  floor: 'lava_stone',
  roof: 'magma_bricks',
  accent: 'magma_block',
  light: 'lava_fountain',
};

/** 灯塔：白红条纹塔身 + 海晶玻璃灯室，塔顶 lighthouse_lamp 自发光 */
export const LIGHTHOUSE_PALETTE: StructurePalette = {
  wall: 'white_wool',
  floor: 'stone_bricks',
  roof: 'stone_bricks',
  accent: 'red_wool',
  light: 'lighthouse_lamp',
};
/** 栈桥：棕榈木板桥面 + 棕榈原木桩柱，尽头挂棕榈灯 */
export const PIER_PALETTE: StructurePalette = {
  wall: 'palm_log',
  floor: 'palm_planks',
  roof: 'palm_planks',
  accent: 'palm_planks',
  light: 'palm_lantern',
};

/**
 * 岛屿结构独立放置锚点（供 S2 在 generator.ts 中调用，不套用整平地基路径）：
 * 灯塔立在岛的最高地面，栈桥架在海平面上方一格。
 */
export function islandStructureBaseY(kind: IslandStructureKind, supportY: number, seaLevel: number): number {
  return kind === 'lighthouse' ? supportY : Math.max(supportY, seaLevel) + 1;
}

export const STRUCTURE_CELL: Readonly<Record<StructureKind, number>> = {
  village_house: 64,
  mineshaft: 96,
  dungeon: 80,
  shipwreck: 96,
  ocean_ruins: 112,
  tropical_ruin: 96,
  wasteland_ruin: 96,
  haystack: 64,
  abandoned_barn: 96,
  ranch_paddock: 96,
  bronze_ruin: 112,
  starlight_ruin: 112,
  karst_cavern: 112,
  lava_chamber: 112,
  // 岛屿结构：灯塔稀疏地标，栈桥稍密（小网格更易在海岸遇到）
  lighthouse: 128,
  pier: 112,
};
export const STRUCTURE_CHANCE: Readonly<Record<StructureKind, number>> = {
  // 村庄簇上线后孤屋降频：多栋成村由 VILLAGE 网格负责，孤屋只做点缀
  village_house: 0.12,
  mineshaft: 0.24,
  dungeon: 0.28,
  shipwreck: 0.3,
  ocean_ruins: 0.28,
  tropical_ruin: 0.3,
  wasteland_ruin: 0.26,
  // 干草堆小而多，畜棚 / 围栏院中等密度
  haystack: 0.16,
  abandoned_barn: 0.2,
  ranch_paddock: 0.22,
  // 青铜遗迹：稀有探索目标，112 格网格里约 18% 的格子有一座
  bronze_ruin: 0.18,
  // 星辉遗迹：同为稀有探索目标（只在星象群系出现）
  starlight_ruin: 0.18,
  // 溶洞厅：喀斯特群系地下稀有探索目标
  karst_cavern: 0.2,
  lava_chamber: 0.18,
  lighthouse: 0.12,
  pier: 0.18,
};
export const STRUCTURE_SALT: Readonly<Record<StructureKind, number>> = {
  village_house: 0x1d01,
  mineshaft: 0x1d02,
  dungeon: 0x1d03,
  shipwreck: 0x1d04,
  ocean_ruins: 0x1d05,
  tropical_ruin: 0x1d06,
  wasteland_ruin: 0x1d07,
  haystack: 0x1d08,
  abandoned_barn: 0x1d09,
  ranch_paddock: 0x1d0a,
  bronze_ruin: 0x1d0b,
  starlight_ruin: 0x1d0e,
  karst_cavern: 0x1d0f,
  lava_chamber: 0x1d10,
  lighthouse: 0x1d0c,
  pier: 0x1d0d,
};
export const STRUCTURE_DEPTH: Readonly<Record<StructureKind, number>> = {
  village_house: 0,
  mineshaft: 12,
  dungeon: 9,
  shipwreck: 0,
  ocean_ruins: 0,
  tropical_ruin: 0,
  wasteland_ruin: 0,
  haystack: 0,
  abandoned_barn: 0,
  ranch_paddock: 0,
  bronze_ruin: 0,
  starlight_ruin: 0,
  // 溶洞厅：地下 14 格处的溶洞大厅（走地下掏空路径，与矿井 / 地牢同口径）
  karst_cavern: 14,
  // 岩浆湖洞：地下 14 格处的熔岩湖洞（走地下掏空路径）
  lava_chamber: 14,
  // 岛屿结构走独立放置路径，深度字段仅用于补齐五张表（不参与整平地基）。
  // 【交接 S2】generator.ts stageStructures 需像 shipwreck/ocean_ruins 一样提前 continue 到独立放置，
  // 否则这两种 kind 会被通用路径「掏空包围盒」写进地形（见 stageStructures 的 carve 分支）。
  lighthouse: 0,
  pier: 0,
};

/** 无表群系（含插件新群系）回退橡木，不因缺色板跳过结构 */
export function paletteFor(biome: string): StructurePalette {
  return STRUCTURE_PALETTES[biome] ?? OAK;
}

/** 按种类与配色产出完整模板；同一输入总是同一输出 */
export function buildStructure(kind: StructureKind, palette: StructurePalette): StructureTemplate {
  const blocks: StructureBlock[] = [];
  const put = (dx: number, dy: number, dz: number, block: string) => {
    blocks.push({ dx, dy, dz, block });
  };

  if (kind === 'village_house') {
    for (let dz = 0; dz < 6; dz++) {
      for (let dx = 0; dx < 9; dx++) put(dx, 0, dz, palette.floor);
    }
    for (let dy = 1; dy <= 4; dy++) {
      for (let dx = 0; dx < 9; dx++) {
        for (const dz of [0, 5]) {
          // 正门中间两列留空；窗户用玻璃
          if (dz === 0 && dx === 4 && dy <= 2) continue;
          const window = dy === 2 && (dx === 2 || dx === 6);
          put(dx, dy, dz, window ? palette.accent : palette.wall);
        }
      }
      for (let dz = 1; dz < 5; dz++) {
        for (const dx of [0, 8]) put(dx, dy, dz, palette.wall);
      }
    }
    for (let dz = 0; dz < 6; dz++) {
      for (let dx = 0; dx < 9; dx++) put(dx, 5, dz, palette.roof);
    }
    for (let dx = 2; dx <= 6; dx++) put(dx, 6, 2, palette.roof);
    put(4, 3, 3, palette.light);
    put(7, 1, 3, 'furnace');
    put(1, 1, 3, 'crafting_table');
    put(6, 1, 4, 'bookshelf');
    return { kind, width: 9, height: 7, depth: 6, blocks };
  }

  if (kind === 'mineshaft') {
    for (let dz = 0; dz < 13; dz++) {
      for (let dx = 0; dx < 11; dx++) {
        put(dx, 0, dz, dx === 5 ? palette.accent : palette.floor);
      }
    }
    for (let dy = 1; dy <= 3; dy++) {
      for (let dz = 0; dz < 13; dz++) {
        put(0, dy, dz, palette.wall);
        put(10, dy, dz, palette.wall);
      }
      for (const dx of [2, 5, 8]) {
        put(dx, dy, 0, palette.wall);
        put(dx, dy, 12, palette.wall);
        put(dx, dy, 6, palette.wall);
      }
    }
    for (const dx of [2, 5, 8]) {
      for (let dz = 0; dz < 13; dz++) put(dx, 4, dz, palette.roof);
    }
    put(5, 3, 3, palette.light);
    put(5, 3, 9, palette.light);
    put(3, 1, 10, 'gravel');
    return { kind, width: 11, height: 5, depth: 13, blocks };
  }

  if (kind === 'shipwreck') {
    // 7×14 浸水沉船：龙骨 + 破洞船壳 + 断桅；宝物（海绵 / 珊瑚 / 海带块）嵌在舱内。
    // 形状刻意不对称：船艉（z 大端）保存较完整，船艏（z 小端）破损更重。
    const hull = palette.wall;
    for (let dz = 0; dz < 14; dz++) {
      // 龙骨：中轴整条橡木
      put(3, 0, dz, palette.roof);
      // 船底板：破洞按 (dz+dx) 周期跳格，船艏更烂
      for (let dx = 0; dx < 7; dx++) {
        if (dx === 3) continue;
        const broken = (dx + dz) % (dz < 5 ? 3 : 4) === 0;
        if (!broken) put(dx, 0, dz, hull);
      }
      // 船壳侧板：两层高，周期缺口；船艉段加内衬
      for (let dy = 1; dy <= 2; dy++) {
        for (const dx of [0, 6]) {
          if ((dx + dz + dy) % 3 === 0) continue;
          put(dx, dy, dz, hull);
        }
        if (dz >= 8) {
          for (let dx = 1; dx < 6; dx++) {
            if ((dx + dz) % 4 === 0) continue;
            put(dx, dy, dz, hull);
          }
        }
      }
    }
    // 船艉封板（z=13）与艉楼
    for (let dy = 1; dy <= 2; dy++) {
      for (let dx = 1; dx < 6; dx++) {
        if ((dx + dy) % 3 === 0) continue;
        put(dx, dy, 13, hull);
      }
    }
    put(3, 3, 13, hull);
    // 船艏收尖（z=0）：只剩两列
    put(2, 1, 0, hull);
    put(4, 1, 0, hull);
    // 断桅：两截原木
    put(3, 1, 6, palette.roof);
    put(3, 2, 7, palette.roof);
    // 舱内宝物与光源
    put(1, 1, 4, 'sponge');
    put(5, 1, 4, 'wet_sponge');
    put(2, 1, 8, 'kelp_block');
    put(4, 1, 9, 'tube_coral');
    put(5, 1, 10, 'bone_block');
    put(3, 1, 11, palette.light);
    return { kind, width: 7, height: 5, depth: 14, blocks };
  }

  if (kind === 'ocean_ruins') {
    // 9×9 海底遗迹：海晶砖残垣 + 骨块断柱 + 中央气泡柱（供氧通道起点，
    // 生成器会把柱体向上延伸到海面）。
    for (let dz = 0; dz < 9; dz++) {
      for (let dx = 0; dx < 9; dx++) {
        const border = dx === 0 || dx === 8 || dz === 0 || dz === 8;
        put(dx, 0, dz, border ? palette.roof : palette.floor);
      }
    }
    // 残垣：两层高，城垛式缺口感 + 苔变
    for (let dy = 1; dy <= 2; dy++) {
      for (let dx = 0; dx < 9; dx++) {
        for (const dz of [0, 8]) {
          if ((dx + dy * 2) % 4 === 0) continue;
          put(dx, dy, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.wall);
        }
      }
      for (let dz = 1; dz < 8; dz++) {
        for (const dx of [0, 8]) {
          if ((dz + dy * 2) % 4 === 0) continue;
          put(dx, dy, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.wall);
        }
      }
    }
    // 四角骨块断柱：高低错落
    put(0, 1, 0, 'bone_block');
    put(0, 2, 0, 'bone_block');
    put(8, 1, 0, 'bone_block');
    put(0, 1, 8, 'bone_block');
    put(8, 1, 8, 'bone_block');
    put(8, 2, 8, 'bone_block');
    // 海晶柱门柱（北侧入口）
    put(3, 1, 0, 'prismarine_pillar');
    put(5, 1, 0, 'prismarine_pillar');
    // 中央供氧柱起点（生成器向上延伸到海面）
    put(4, 1, 4, 'bubble_column');
    put(4, 2, 4, 'bubble_column');
    // 嵌入地面的海晶灯照明 + 宝物
    put(4, 0, 2, palette.light);
    put(4, 0, 6, palette.light);
    put(2, 1, 2, 'sponge');
    put(6, 1, 6, 'wet_sponge');
    put(6, 1, 2, 'brain_coral');
    put(2, 1, 6, 'fire_coral');
    put(6, 1, 4, 'kelp_block');
    return { kind, width: 9, height: 4, depth: 9, blocks };
  }

  if (kind === 'tropical_ruin') {
    // 7×7 火山岛遗留遗迹：火山岩残垣 + 熔岩壳发光缝 + 黑沙台面。
    // 形状刻意残破：墙体按周期缺口跳格，东南角整段坍塌。
    for (let dz = 0; dz < 7; dz++) {
      for (let dx = 0; dx < 7; dx++) {
        put(dx, 0, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.floor);
      }
    }
    for (let dy = 1; dy <= 2; dy++) {
      for (let dx = 0; dx < 7; dx++) {
        for (const dz of [0, 6]) {
          if (dx >= 4 && dz === 6) continue; // 东南角坍塌
          if ((dx + dy * 2) % 4 === 0) continue;
          put(dx, dy, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.wall);
        }
      }
      for (let dz = 1; dz < 7; dz++) {
        for (const dx of [0, 6]) {
          if ((dz + dy * 2) % 4 === 0) continue;
          put(dx, dy, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.wall);
        }
      }
    }
    // 断柱与祭坛：两根火山岩残柱 + 嵌入台面的照明
    put(1, 1, 1, palette.wall);
    put(1, 2, 1, palette.wall);
    put(5, 1, 5, palette.wall);
    put(3, 1, 3, 'conch');
    put(2, 1, 4, 'star_sand');
    put(4, 1, 2, 'driftwood');
    put(1, 1, 5, palette.light);
    put(5, 1, 1, palette.light);
    return { kind, width: 7, height: 3, depth: 7, blocks };
  }

  if (kind === 'wasteland_ruin') {
    // 7×7 荒芜遗迹：风化砖断塔基座 + 中央远古石碑 + 骸骨散落。
    // 形状刻意残破：墙体按周期缺口跳格，东北角整段坍塌，只剩半截残柱。
    for (let dz = 0; dz < 7; dz++) {
      for (let dx = 0; dx < 7; dx++) {
        put(dx, 0, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.floor);
      }
    }
    for (let dy = 1; dy <= 2; dy++) {
      for (let dx = 0; dx < 7; dx++) {
        for (const dz of [0, 6]) {
          if (dx >= 4 && dz === 0) continue; // 东北角坍塌
          if ((dx + dy * 2) % 4 === 0) continue;
          put(dx, dy, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.wall);
        }
      }
      for (let dz = 1; dz < 7; dz++) {
        for (const dx of [0, 6]) {
          if ((dz + dy * 2) % 4 === 0) continue;
          put(dx, dy, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.wall);
        }
      }
    }
    // 中央祭坛：远古石碑立在基座上，四周鬼火灯笼冷光照明
    put(3, 1, 3, 'ruin_bricks');
    put(3, 2, 3, 'ancient_idol');
    put(3, 3, 3, 'ancient_idol');
    put(2, 1, 2, 'bone_shard');
    put(5, 1, 5, 'bone_shard');
    put(5, 1, 2, 'ember_rock');
    put(2, 1, 5, 'ash_layer');
    put(4, 1, 4, 'charred_soil');
    put(1, 1, 1, palette.light);
    put(5, 1, 6, palette.light);
    // 坍塌侧的半截残柱：东北角只剩两根高低柱
    put(4, 1, 0, palette.wall);
    put(4, 2, 0, palette.wall);
    put(6, 1, 0, palette.wall);
    put(6, 1, 1, 'ruin_mossy');
    return { kind, width: 7, height: 4, depth: 7, blocks };
  }

  if (kind === 'bronze_ruin') {
    // 7×7 青铜遗迹：古铸造场残垣——石砖墙、铜材地面、中央青铜祭坛与孔雀石矿。
    // 墙体按周期缺口跳格，西北角整段坍塌，保留两根半截铜柱。
    for (let dz = 0; dz < 7; dz++) {
      for (let dx = 0; dx < 7; dx++) {
        const pattern = (dx + dz) % 5 === 0;
        put(dx, 0, dz, pattern ? palette.accent : palette.floor);
      }
    }
    for (let dy = 1; dy <= 2; dy++) {
      for (let dx = 0; dx < 7; dx++) {
        for (const dz of [0, 6]) {
          if (dx >= 4 && dz === 6) continue; // 西北角坍塌
          if ((dx + dy * 2) % 4 === 0) continue;
          put(dx, dy, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.wall);
        }
      }
      for (let dz = 1; dz < 7; dz++) {
        for (const dx of [0, 6]) {
          if ((dz + dy * 2) % 4 === 0) continue;
          put(dx, dy, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.wall);
        }
      }
    }
    // 中央青铜祭坛：青铜块基座 + 孔雀石矿石，四周铜灯照明
    put(3, 1, 3, 'bronze_block');
    put(3, 2, 3, 'malachite_ore');
    put(2, 1, 2, 'furnace');
    put(4, 1, 4, 'crafting_table');
    put(2, 1, 4, 'cut_copper');
    put(4, 1, 2, 'waxed_copper_block');
    put(1, 1, 1, palette.light);
    put(5, 1, 5, palette.light);
    // 坍塌侧的半截铜柱：西北角只剩两根高低柱
    put(4, 1, 6, palette.roof);
    put(4, 2, 6, palette.roof);
    put(6, 1, 6, palette.roof);
    put(6, 1, 5, 'exposed_copper');
    return { kind, width: 7, height: 4, depth: 7, blocks };
  }

  if (kind === 'starlight_ruin') {
    // 7×7 星辉遗迹：陨星砖断垣观星台——中央观星台 + 陨星柱残段 + 星灯冷光 + 陨击玻璃嵌面。
    // 墙体按周期缺口跳格，东南角整段坍塌，只剩高低两根陨星柱。
    for (let dz = 0; dz < 7; dz++) {
      for (let dx = 0; dx < 7; dx++) {
        put(dx, 0, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.floor);
      }
    }
    for (let dy = 1; dy <= 2; dy++) {
      for (let dx = 0; dx < 7; dx++) {
        for (const dz of [0, 6]) {
          if (dx <= 2 && dz === 6) continue; // 东南角坍塌
          if ((dx + dy * 2) % 4 === 0) continue;
          put(dx, dy, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.wall);
        }
      }
      for (let dz = 1; dz < 7; dz++) {
        for (const dx of [0, 6]) {
          if ((dz + dy * 2) % 4 === 0) continue;
          put(dx, dy, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.wall);
        }
      }
    }
    // 中央观星台：星铁基座 + 观星台本体，对角陨星柱残段，星灯冷光
    put(3, 1, 3, 'star_iron_block');
    put(3, 2, 3, 'astronomy_table');
    put(2, 1, 2, 'meteorite_pillar');
    put(4, 1, 4, 'meteorite_pillar');
    put(1, 1, 5, 'meteorite_bricks');
    put(5, 1, 1, 'chiseled_meteorite');
    put(1, 1, 1, palette.light);
    put(5, 1, 5, palette.light);
    // 坍塌侧的残柱与熔渣：东南角只剩高低两根陨星柱
    put(0, 1, 6, 'meteorite_pillar');
    put(0, 2, 6, 'meteorite_pillar');
    put(3, 1, 6, 'slag_pile');
    put(5, 1, 6, 'slag_pile');
    return { kind, width: 7, height: 3, depth: 7, blocks };
  }

  if (kind === 'karst_cavern') {
    // 9×5×9 溶洞厅：暗河石地面 + 石灰岩残壁 + 滴石岩穹顶 + 溶洞灯暖光
    // 中央石笋柱 / 溶洞晶簇 / 洞穴苔与蕨，东侧空地留箱位（锚点 5,1,3）
    for (let dz = 0; dz < 9; dz++) {
      for (let dx = 0; dx < 9; dx++) {
        put(dx, 0, dz, (dx + dz) % 4 === 0 ? palette.accent : palette.floor);
        put(dx, 4, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.roof);
      }
    }
    for (let dy = 1; dy <= 3; dy++) {
      for (let dx = 0; dx < 9; dx++) {
        for (const dz of [0, 8]) {
          if ((dx + dy * 2) % 4 === 0) continue;
          put(dx, dy, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.wall);
        }
      }
      for (let dz = 1; dz < 9; dz++) {
        for (const dx of [0, 8]) {
          if ((dz + dy * 2) % 4 === 0) continue;
          put(dx, dy, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.wall);
        }
      }
    }
    // 中央滴石石柱：滴石岩基座 + 石笋，两侧溶洞晶簇
    put(4, 1, 4, 'dripstone_block');
    put(4, 2, 4, 'stalagmite');
    put(2, 1, 2, 'karst_crystal');
    put(6, 1, 6, 'karst_crystal');
    put(2, 1, 6, 'cave_moss');
    put(6, 1, 2, 'cave_fern');
    put(3, 1, 6, 'stalagmite');
    put(6, 1, 4, 'stalactite');
    put(2, 1, 3, 'cave_crystal_block');
    put(3, 1, 2, 'cave_moss_block');
    put(5, 1, 7, 'mushroom_cap_block');
    // 溶洞灯：西北与东南残垣上的暖光
    put(1, 1, 1, palette.light);
    put(7, 1, 7, palette.light);
    return { kind, width: 9, height: 5, depth: 9, blocks };
  }

  if (kind === 'lava_chamber') {
    // 7×5×7 岩浆湖洞：熔岩石地 + 熔岩砖残壁 + 岩浆砖穹顶，中央 3×3 熔岩池（中球为喷涌口）
    for (let dz = 0; dz < 7; dz++) {
      for (let dx = 0; dx < 7; dx++) {
        put(dx, 0, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.floor);
      }
    }
    for (let dy = 1; dy <= 3; dy++) {
      for (let dx = 0; dx < 7; dx++) {
        for (let dz = 0; dz < 7; dz++) {
          const edge = dx === 0 || dx === 6 || dz === 0 || dz === 6;
          if (edge) {
            if ((dx * 3 + dz * dy) % 7 === 0) put(dx, dy, dz, palette.accent);
            else put(dx, dy, dz, palette.wall);
            continue;
          }
          if (dy <= 2 && dx >= 2 && dx <= 4 && dz >= 2 && dz <= 4) {
            // 中央 3×3 熔岩池：中柱为熔岩喷涌口，周围为岩浆
            if (dx === 3 && dz === 3) put(dx, dy, dz, 'lava_fountain');
            else put(dx, dy, dz, 'lava');
          }
        }
      }
    }
    for (let dz = 0; dz < 7; dz++) {
      for (let dx = 0; dx < 7; dx++) {
        put(dx, 4, dz, (dx + dz) % 5 === 0 ? palette.accent : palette.roof);
      }
    }
    // 晶簇 / 岩浆块装饰：四角与东侧，留西侧空地（箱锚点 5,1,3）
    put(1, 1, 1, 'magma_crystal');
    put(5, 1, 1, 'magma_crystal');
    put(1, 1, 5, 'magma_crystal');
    put(5, 1, 5, 'magma_crystal');
    put(1, 2, 1, palette.accent);
    put(5, 2, 5, palette.accent);
    put(2, 1, 6, 'magma_block');
    put(4, 1, 6, 'magma_block');
    return { kind, width: 7, height: 5, depth: 7, blocks };
  }

  if (kind === 'haystack') {
    // 圆锥形干草堆：3×3 底 + 2×2 中层 + 单顶，全部用干草捆
    for (let dz = 0; dz < 3; dz++) {
      for (let dx = 0; dx < 3; dx++) put(dx, 0, dz, 'hay_bale');
    }
    for (const [dx, dz] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ] as const) {
      put(dx, 1, dz, 'hay_bale');
    }
    put(0, 2, 0, 'hay_bale');
    return { kind, width: 3, height: 3, depth: 3, blocks };
  }

  if (kind === 'abandoned_barn') {
    // 废弃畜棚：木地板 + 木板墙，墙面刻意缺几块透光；屋顶两层斜坡
    for (let dz = 0; dz < 9; dz++) {
      for (let dx = 0; dx < 7; dx++) put(dx, 0, dz, palette.floor);
    }
    for (let dy = 1; dy <= 3; dy++) {
      for (let dz = 0; dz < 9; dz++) {
        if (!(dy === 1 && dz === 4)) put(0, dy, dz, palette.wall);
        if (!(dy === 2 && dz === 2)) put(6, dy, dz, palette.wall);
      }
      for (let dx = 1; dx < 6; dx++) {
        if (!(dy === 1 && dx === 3)) put(dx, dy, 0, palette.wall);
        put(dx, dy, 8, palette.wall);
      }
    }
    for (let dz = 0; dz < 9; dz++) {
      for (let dx = 0; dx < 7; dx++) put(dx, 4, dz, palette.roof);
    }
    for (let dz = 2; dz < 7; dz++) {
      for (let dx = 2; dx < 5; dx++) put(dx, 5, dz, palette.roof);
    }
    // 舱内散落的干草与一束透光的破口
    put(2, 1, 2, 'hay_bale');
    put(3, 1, 2, 'hay_bale');
    put(2, 2, 2, 'hay_bale');
    put(4, 1, 6, 'hay_bale');
    put(3, 3, 0, palette.accent);
    return { kind, width: 7, height: 6, depth: 9, blocks };
  }

  if (kind === 'ranch_paddock') {
    // 牧场围栏院：一圈木柱横杆，南侧留门洞；院内水槽与一捆干草
    for (let i = 0; i < 9; i++) {
      for (const [dx, dz] of [
        [i, 0],
        [i, 8],
        [0, i],
        [8, i],
      ] as const) {
        if (dz === 0 && dx >= 3 && dx <= 5) continue;
        put(dx, 1, dz, palette.wall);
        put(dx, 2, dz, palette.floor);
      }
    }
    for (const [dx, dz] of [
      [0, 0],
      [8, 0],
      [0, 8],
      [8, 8],
    ] as const) {
      put(dx, 3, dz, palette.wall);
    }
    put(4, 1, 4, 'stone');
    put(4, 1, 5, 'stone');
    put(4, 2, 4, 'water');
    put(4, 2, 5, 'water');
    put(2, 1, 2, 'hay_bale');
    return { kind, width: 9, height: 4, depth: 9, blocks };
  }

  if (kind === 'lighthouse') {
    // 7×16 灯塔：石砖基座 + 白红条纹塔身 + 玻璃灯室，塔顶 lighthouse_lamp 自发光
    for (let dz = 0; dz < 7; dz++) {
      for (let dx = 0; dx < 7; dx++) put(dx, 0, dz, 'stone_bricks');
    }
    for (let dy = 1; dy <= 12; dy++) {
      const shell = dy % 4 < 2 ? 'white_wool' : 'red_wool';
      for (let dx = 1; dx <= 5; dx++) {
        for (const dz of [1, 5]) put(dx, dy, dz, dy === 7 && dx === 3 ? 'sand_glass' : shell);
      }
      for (let dz = 2; dz <= 4; dz++) {
        for (const dx of [1, 5]) put(dx, dy, dz, dy === 7 && dz === 3 ? 'sand_glass' : shell);
      }
    }
    // 灯室：一圈玻璃 + 中央光源，顶层石砖檐帽
    for (let dz = 1; dz <= 5; dz++) {
      for (let dx = 1; dx <= 5; dx++) {
        if (dx === 1 || dx === 5 || dz === 1 || dz === 5) put(dx, 13, dz, 'sand_glass');
      }
    }
    for (let dz = 2; dz <= 4; dz++) {
      for (let dx = 2; dx <= 4; dx++) put(dx, 13, dz, 'stone_bricks');
    }
    put(3, 13, 3, 'lighthouse_lamp');
    put(3, 14, 3, 'lighthouse_lamp');
    for (let dz = 1; dz <= 5; dz++) {
      for (let dx = 1; dx <= 5; dx++) put(dx, 15, dz, 'stone_bricks');
    }
    return { kind, width: 7, height: 16, depth: 7, blocks };
  }

  if (kind === 'pier') {
    // 3×12 栈桥：桥面架在水面上方，棕榈原木桩柱入水，尽头一盏棕榈灯
    for (const dz of [0, 3, 6, 9, 11]) {
      put(0, 0, dz, 'palm_log');
      put(2, 0, dz, 'palm_log');
    }
    for (let dz = 0; dz < 12; dz++) {
      for (let dx = 0; dx < 3; dx++) put(dx, 1, dz, 'palm_planks');
    }
    for (let dz = 0; dz < 12; dz += 2) {
      put(0, 2, dz, 'palm_planks');
      put(2, 2, dz, 'palm_planks');
    }
    put(1, 2, 11, 'palm_lantern');
    return { kind, width: 3, height: 3, depth: 12, blocks };
  }

  for (let dz = 0; dz < 9; dz++) {
    for (let dx = 0; dx < 9; dx++) put(dx, 0, dz, palette.floor);
  }
  for (let dy = 1; dy <= 3; dy++) {
    for (let dx = 0; dx < 9; dx++) {
      put(dx, dy, 0, palette.wall);
      put(dx, dy, 8, palette.wall);
    }
    for (let dz = 1; dz < 8; dz++) {
      put(0, dy, dz, palette.wall);
      put(8, dy, dz, palette.wall);
    }
  }
  for (let dz = 0; dz < 9; dz++) {
    for (let dx = 0; dx < 9; dx++) put(dx, 4, dz, palette.roof);
  }
  put(4, 3, 4, palette.light);
  put(1, 1, 1, palette.accent);
  put(7, 1, 7, palette.accent);
  put(7, 1, 1, 'furnace');
  put(1, 1, 7, 'crafting_table');
  return { kind, width: 9, height: 5, depth: 9, blocks };
}

/** 所有模板实际会发出的方块名，由模板推导，避免第二份手写清单漂移 */
export const STRUCTURE_BLOCK_NAMES: ReadonlySet<string> = new Set([
  ...STRUCTURE_KINDS.flatMap((kind) =>
    [
      ...new Set([
        ...Object.values(STRUCTURE_PALETTES),
        MINE_PALETTE,
        DUNGEON_PALETTE,
        SHIPWRECK_PALETTE,
        OCEAN_RUINS_PALETTE,
        TROPIC_RUIN_PALETTE,
        WASTELAND_RUIN_PALETTE,
        BRONZE_RUIN_PALETTE,
        STARLIGHT_RUIN_PALETTE,
        KARST_CAVERN_PALETTE,
        LAVA_CHAMBER_PALETTE,
      ]),
    ].flatMap((palette) => buildStructure(kind, palette).blocks.map((b) => b.block)),
  ),
  // 村庄设施：井 / 路灯（配色只影响井盖）+ 村道铺装 + 工作站
  ...[...new Set(Object.values(STRUCTURE_PALETTES))].flatMap((palette) =>
    buildWell(palette).blocks.map((b) => b.block),
  ),
  ...buildLamp().blocks.map((b) => b.block),
  ...PROFESSION_IDS.flatMap((id) => buildStation(id)?.blocks.map((b) => b.block) ?? []),
  'gravel',
  'magma_crystal',
]);

// ---------- 村庄簇（布局 + 设施） ----------

/**
 * 村庄簇参数。与 STRUCTURE_* 表平行：村庄不是单一模板，而是「候选格 → 布局 →
 * 多栋房屋 + 中心设施」，所以单独成表。
 */
export const VILLAGE = {
  /** 候选格边长（格） */
  cell: 128,
  /**
   * 每格生成概率。实测（seed 2026 / 777 / 42，81 格）拒绝主因是海面 / 低地与本概率：
   * 0.55 时平均约 3 村 / 81 格（约 44 万格² 一村），提到 0.85 后约 5 村 / 81 格。
   */
  chance: 0.85,
  /** 判定 / 派生用的 salt（与 village_house 的 0x1d01 区分） */
  salt: 0x1d10,
  minHouses: 3,
  maxHouses: 6,
  /**
   * 房屋中心到村中心的环半径（格）与抖动。
   * 取值由「相邻栋不重叠」反推：房屋对角 ≈ 10.8，6 栋时最小角差 60°-0.2rad，
   * 环半径下限 15 → 最小栋距 2*15*sin(27.15°) ≈ 13.7，扣除取整误差仍 > 10.8。
   */
  ring: 17,
  ringJitter: 2,
  /** 村界半径：整村判定与村民徘徊范围 */
  radius: 26,
  /** 距出生点的最小距离 */
  spawnClear: 48,
  /** 村中心坡度上限 */
  maxSlope: 0.35,
  /**
   * 工作站（1.6.8-alpha.2）：数量区间与摆放环半径。
   * 环半径 10 落在路灯环（6）与房屋环（15~19）之间，既不压井 / 路灯也不撞房屋；
   * 数量上限 4 时最小角差 ≈ 90°-0.3rad，弦长 ≈ 11.9 格，远大于单格工作站。
   */
  stationsMin: 3,
  stationsMax: 4,
  stationRing: 10,
} as const;

export interface VillageHouseSlot {
  /** 旋转后模板包围盒的西北角（世界坐标） */
  x: number;
  z: number;
  /** 0~3：顺时针 90° 的倍数；0 门朝 -z，1 朝 +x，2 朝 +z，3 朝 -x */
  rot: number;
}

export interface VillageStationSlot {
  /** 工作站所在列（世界坐标） */
  x: number;
  z: number;
  /** 该工作站绑定的职业 id（PROFESSIONS 之一） */
  profession: string;
}

export interface VillageLayout {
  /** 村中心（井所在列） */
  cx: number;
  cz: number;
  houses: readonly VillageHouseSlot[];
  lamps: readonly { x: number; z: number }[];
  /** 工作站（1.6.8-alpha.2）：村内序号的村民按顺序取模绑定职业 */
  stations: readonly VillageStationSlot[];
  radius: number;
}

/**
 * 候选格 (gx,gz) 的村庄布局。纯函数：全部参数取自 villageHash(seed, gx, gz, salt+k)，
 * 主线程（实体侧）与 Worker（区块生成）调用得到完全相同的布局。
 * 群系 / 坡度 / 出生点判定不在这里（依赖生成器），由 DefaultGenerator.villageAt 负责。
 */
export function villageLayout(gx: number, gz: number, seed: number): VillageLayout {
  const { cell, salt, minHouses, maxHouses, ring, ringJitter, radius } = VILLAGE;
  // 村庄整体不越出候选格，避免相邻候选格的村庄互相重叠
  const margin = radius + 6;
  const span = cell - margin * 2;
  const cx = gx * cell + margin + Math.floor(villageHash(seed, gx, gz, salt + 1) * span);
  const cz = gz * cell + margin + Math.floor(villageHash(seed, gx, gz, salt + 2) * span);
  const count = minHouses + Math.floor(villageHash(seed, gx, gz, salt + 3) * (maxHouses - minHouses + 1));
  const baseAngle = villageHash(seed, gx, gz, salt + 4) * Math.PI * 2;

  const houses: VillageHouseSlot[] = [];
  for (let i = 0; i < count; i++) {
    // 角度均分 + 小幅抖动（±0.1rad）：抖动再大就会让相邻栋中心距低于房屋对角
    const angle = baseAngle + (i / count) * Math.PI * 2 + (villageHash(seed, gx, gz, salt + 10 + i) - 0.5) * 0.2;
    const dist = ring + (villageHash(seed, gx, gz, salt + 20 + i) - 0.5) * 2 * ringJitter;
    const px = Math.round(cx + Math.cos(angle) * dist);
    const pz = Math.round(cz + Math.sin(angle) * dist);
    // 正门面向村中心：比较房屋中心到村中心的方位
    const dx = cx - px;
    const dz = cz - pz;
    let rot: number;
    if (Math.abs(dz) >= Math.abs(dx)) rot = dz < 0 ? 0 : 2;
    else rot = dx > 0 ? 1 : 3;
    // 旋转后的包围盒中心：0/2 为 (4,3)，1/3 为 (3,4)
    const halfW = rot % 2 === 0 ? 4 : 3;
    const halfD = rot % 2 === 0 ? 3 : 4;
    houses.push({ x: px - halfW, z: pz - halfD, rot });
  }

  // 路灯：中心四周半径 6 的四个方向取前 2~4 盏（远离房屋环，不会与房屋重叠）
  const lampCount = 2 + Math.floor(villageHash(seed, gx, gz, salt + 5) * 3);
  const lampOffsets = [
    [6, 0],
    [0, 6],
    [-6, 0],
    [0, -6],
  ];
  const lamps = lampOffsets.slice(0, lampCount).map(([ox, oz]) => ({ x: cx + ox, z: cz + oz }));

  // 工作站（1.6.8-alpha.2）：环半径 stationRing，角度均分 + 抖动；职业从 PROFESSIONS 连续取段，
  // 保证同村工作站职业互不相同，且全部参数来自 villageHash（确定性，跨 Worker 一致）。
  const { stationsMin, stationsMax, stationRing } = VILLAGE;
  const stationCount = stationsMin + Math.floor(villageHash(seed, gx, gz, salt + 6) * (stationsMax - stationsMin + 1));
  const stationBase = villageHash(seed, gx, gz, salt + 7) * Math.PI * 2;
  const professionStart = Math.floor(villageHash(seed, gx, gz, salt + 8) * PROFESSION_IDS.length);
  const stations: VillageStationSlot[] = [];
  for (let i = 0; i < stationCount; i++) {
    const angle =
      stationBase + (i / stationCount) * Math.PI * 2 + (villageHash(seed, gx, gz, salt + 40 + i) - 0.5) * 0.3;
    stations.push({
      x: Math.round(cx + Math.cos(angle) * stationRing),
      z: Math.round(cz + Math.sin(angle) * stationRing),
      profession: PROFESSION_IDS[(professionStart + i) % PROFESSION_IDS.length],
    });
  }

  return { cx, cz, houses, lamps, stations, radius };
}

/** 顺时针旋转模板 rot 个 90°；blocks 坐标与包围盒尺寸同步变换 */
export function rotateStructure(t: StructureTemplate, rot: number): StructureTemplate {
  const r = ((rot % 4) + 4) % 4;
  if (r === 0) return t;
  const { width, depth } = t;
  const blocks = t.blocks.map((b) => {
    if (r === 1) return { ...b, dx: depth - 1 - b.dz, dz: b.dx };
    if (r === 2) return { ...b, dx: width - 1 - b.dx, dz: depth - 1 - b.dz };
    return { ...b, dx: b.dz, dz: width - 1 - b.dx };
  });
  return r === 2 ? { ...t, blocks } : { ...t, width: depth, depth: width, blocks };
}

/** 村中心水井：3×3 圆石井壁 + 中心水 + 配色顶盖 */
export function buildWell(palette: StructurePalette): StructureTemplate {
  const blocks: StructureBlock[] = [];
  const put = (dx: number, dy: number, dz: number, block: string) => blocks.push({ dx, dy, dz, block });
  for (let dz = 0; dz < 3; dz++) {
    for (let dx = 0; dx < 3; dx++) {
      const rim = dx !== 1 || dz !== 1;
      put(dx, 0, dz, rim ? 'cobblestone' : 'water');
      put(dx, 1, dz, rim ? 'cobblestone' : 'water');
      // 四角立柱托住顶盖
      if (dx !== 1 && dz !== 1) put(dx, 2, dz, 'cobblestone');
      put(dx, 3, dz, palette.floor);
    }
  }
  return { kind: 'village_well', width: 3, height: 4, depth: 3, blocks };
}

/** 路灯：圆石柱 + 灯笼（灯笼是 slab 形状，需要下方实心支撑） */
export function buildLamp(): StructureTemplate {
  return {
    kind: 'village_lamp',
    width: 1,
    height: 3,
    depth: 1,
    blocks: [
      { dx: 0, dy: 0, dz: 0, block: 'cobblestone' },
      { dx: 0, dy: 1, dz: 0, block: 'cobblestone' },
      { dx: 0, dy: 2, dz: 0, block: 'lantern' },
    ],
  };
}

/**
 * 工作站（1.6.8-alpha.2 村民职业与工作站）：圆石基座 + 职业工作站方块。
 * 未知职业（PROFESSIONS 查不到）返回 null，调用方跳过该工作站。
 */
export function buildStation(profession: string): StructureTemplate | null {
  const def = professionDef(profession);
  if (!def) return null;
  return {
    kind: 'village_station',
    width: 1,
    height: 2,
    depth: 1,
    blocks: [
      { dx: 0, dy: 0, dz: 0, block: 'cobblestone' },
      { dx: 0, dy: 1, dz: 0, block: def.station },
    ],
  };
}
