/**
 * 静态结构模板（纯数据）：村庄小屋 / 废弃矿井 / 地牢 / 沉船 / 海底遗迹，
 * 以及村庄簇的布局与设施。
 *
 * 本模块只描述形状、方块名、配色与放置参数，不 import three / World / DOM。
 * 村庄布局的「随机性」全部来自 core/village 的确定性哈希（同一 seed 永远同一布局），
 * DefaultGenerator 在构造时把方块名解析为 id，Worker 通过 blockIdSource(config.ids)
 * 复刻同一份生成器即可逐位得到相同的结构。
 */
import { villageHash } from '../core/village';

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
  // 深化往际一切
  | 'epoch_ruin'
  | 'burial_vault';
/** 村庄设施部件：不走 STRUCTURE_KINDS 的网格判定，由村庄布局直接摆放 */
export type StructurePartKind = StructureKind | 'village_well' | 'village_lamp';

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
  // 深化往际一切
  'epoch_ruin',
  'burial_vault',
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

/** 深化往际一切：纪元遗迹——刻纹石残垣 + 古瓦地面，遗民纪留在地表的遗存 */
export const EPOCH_RUIN_PALETTE: StructurePalette = {
  wall: 'carved_stone',
  floor: 'ancient_tiles',
  roof: 'carved_stone',
  accent: 'layered_stone',
  light: 'amber_lamp',
};

/** 深化往际一切：埋骨地宫——层理岩墓室，兽鸣纪埋在浅层地下的遗存 */
export const BURIAL_VAULT_PALETTE: StructurePalette = {
  wall: 'layered_stone',
  floor: 'ancient_tiles',
  roof: 'carved_stone',
  accent: 'bone_bed',
  light: 'amber_lamp',
};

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
  epoch_ruin: 112,
  burial_vault: 96,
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
  // 纪元遗迹：与青铜遗迹同级的稀有地表目标；埋骨地宫更小更密，埋在地下 8 格
  epoch_ruin: 0.2,
  burial_vault: 0.22,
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
  epoch_ruin: 0x1d0c,
  burial_vault: 0x1d0d,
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
  epoch_ruin: 0,
  burial_vault: 8,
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

  if (kind === 'epoch_ruin') {
    // 7×7 纪元遗迹：刻纹石残垣 + 古瓦地面，中央展台托着纪元石碑，两角各一只遗物瓮。
    // 墙体按周期缺口跳格，东南角整段坍塌，只剩两根高低残柱。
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
          put(dx, dy, dz, (dz + dy) % 5 === 0 ? palette.accent : palette.wall);
        }
      }
    }
    // 中央祭坛：遗物展台 + 纪元石碑，四周琥珀灯照明
    put(3, 1, 3, 'relic_pedestal');
    put(3, 2, 3, 'epoch_stele');
    put(1, 1, 5, 'relic_urn');
    put(5, 1, 1, 'relic_urn');
    put(1, 1, 1, palette.light);
    put(5, 1, 5, palette.light);
    // 坍塌侧的半截残柱
    put(4, 1, 6, palette.roof);
    put(4, 2, 6, palette.roof);
    put(6, 1, 6, palette.roof);
    put(6, 1, 5, palette.accent);
    return { kind, width: 7, height: 4, depth: 7, blocks };
  }

  if (kind === 'burial_vault') {
    // 7×7 埋骨地宫：层理岩墓室 + 古瓦地面（嵌骨床）+ 刻纹石顶盖，室内两具遗物瓮与一座展台。
    // 整座埋在地下（生成器先掏空包围盒再写模板），没有门洞——玩家要自己挖进去。
    for (let dz = 0; dz < 7; dz++) {
      for (let dx = 0; dx < 7; dx++) {
        const border = dx === 0 || dx === 6 || dz === 0 || dz === 6;
        put(dx, 0, dz, (dx + dz) % 4 === 0 ? palette.accent : palette.floor);
        if (border) {
          for (let dy = 1; dy <= 2; dy++) put(dx, dy, dz, palette.wall);
        }
        put(dx, 3, dz, palette.roof);
      }
    }
    put(3, 1, 3, 'relic_pedestal');
    put(3, 2, 3, 'epoch_stele');
    put(1, 1, 1, 'relic_urn');
    put(5, 1, 5, 'relic_urn');
    put(5, 1, 1, palette.light);
    put(1, 1, 5, palette.light);
    return { kind, width: 7, height: 4, depth: 7, blocks };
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
        EPOCH_RUIN_PALETTE,
        BURIAL_VAULT_PALETTE,
      ]),
    ].flatMap((palette) => buildStructure(kind, palette).blocks.map((b) => b.block)),
  ),
  // 村庄设施：井 / 路灯（配色只影响井盖）+ 村道铺装
  ...[...new Set(Object.values(STRUCTURE_PALETTES))].flatMap((palette) =>
    buildWell(palette).blocks.map((b) => b.block),
  ),
  ...buildLamp().blocks.map((b) => b.block),
  'gravel',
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
} as const;

export interface VillageHouseSlot {
  /** 旋转后模板包围盒的西北角（世界坐标） */
  x: number;
  z: number;
  /** 0~3：顺时针 90° 的倍数；0 门朝 -z，1 朝 +x，2 朝 +z，3 朝 -x */
  rot: number;
}

export interface VillageLayout {
  /** 村中心（井所在列） */
  cx: number;
  cz: number;
  houses: readonly VillageHouseSlot[];
  lamps: readonly { x: number; z: number }[];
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

  return { cx, cz, houses, lamps, radius };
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
