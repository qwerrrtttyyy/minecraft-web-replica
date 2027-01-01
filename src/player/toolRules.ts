import type { SoundMaterial } from '../world/blocks';
import { type EquipMaterial, equipmentDef, type ToolKind, toolKindOf } from './equipment';

/**
 * 工具档位规则表（A2-7，纯数据层）。
 *
 * 设计口径（任务卡 A2-7）：
 *  - 工具归属按方块 sound 材质推断（石 → 镐、泥土 / 沙 → 锹、木 → 斧），
 *    少量方块按名覆写采集等级（harvestTier）；核心方块定义不加字段、方块 id 不变；
 *  - 未达标工具挖矿：耗时 ×3.3 且无掉落，受实验性开关 requireCorrectTool 控制（默认开）；
 *  - 剑按 def.attack 加伤、挖掘 / 攻击扣手持耐久，由 core:tools 插件接线（src/plugins/builtin/tools.ts）。
 */

/** 音效材质 → 对口工具类别（liquid / plant 与未知材质徒手） */
const SOUND_TOOL: Record<SoundMaterial, ToolKind | null> = {
  stone: 'pickaxe',
  glass: 'pickaxe',
  dirt: 'shovel',
  sand: 'shovel',
  wood: 'axe',
  cloth: 'axe',
  liquid: null,
  plant: null,
};

/**
 * 采集等级表：矿石与黑曜石需要达标镐才掉落。
 * 档位与工具材质对应：1 木 / 金，2 石 / 铜，3 铁，4 钻石（铜取石与铁之间）。
 */
const HARVEST_TIERS: Record<string, number> = {
  coal_ore: 1,
  copper_ore: 1,
  malachite_ore: 1,
  tin_ore: 1,
  iron_ore: 2,
  lapis_ore: 2,
  silver_ore: 2,
  gold_ore: 3,
  redstone_ore: 3,
  diamond_ore: 3,
  emerald_ore: 3,
  amethyst_ore: 3,
  obsidian: 4,
};

/** 工具材质 → 采集等级（剑 / 锄 / 非工具返回 0，不参与档位比对） */
const MATERIAL_TIERS: Record<EquipMaterial, number> = {
  wood: 1,
  gold: 1,
  stone: 2,
  copper: 2,
  iron: 3,
  // 青铜：合金档位介于铁与钻石之间，但黑曜石仍需钻石镐，故采集等级与铁同为 3
  bronze: 3,
  diamond: 4,
  // 星铁：陨星金属，当前最高档，采集等级与钻石同为 4（可采黑曜石）
  star_iron: 4,
  leather: 0,
};

export interface BlockToolRule {
  /** 对口工具类别；null 表示徒手方块（植物 / 液体等，无加速也无门槛） */
  tool: ToolKind | null;
  /** 采集等级（0 = 无门槛，任何方式都可掉落） */
  harvestTier: number;
}

/** 方块的工位规则：材质推断工具归属，按名查采集等级；未知材质归徒手 */
export function blockToolRule(name: string, sound: string): BlockToolRule {
  const tool = (SOUND_TOOL as Record<string, ToolKind | null>)[sound];
  return {
    tool: tool === undefined ? null : tool,
    harvestTier: HARVEST_TIERS[name] ?? 0,
  };
}

/** 方块是否声明了采集等级（矿石 / 黑曜石） */
export function hasHarvestTier(name: string): boolean {
  return (HARVEST_TIERS[name] ?? 0) > 0;
}

/** 手持工具的采集等级（非对口工具 / 剑 / 锄 / 徒手返回 0） */
export function toolTierOf(toolId: string | null | undefined): number {
  if (!toolId) return 0;
  const def = equipmentDef(toolId);
  if (!def || !toolKindOf(def.kind)) return 0;
  return MATERIAL_TIERS[def.material] ?? 0;
}

/** 采集等级表本身（测试与文档对账用） */
export const BLOCK_HARVEST_TIERS: Readonly<Record<string, number>> = HARVEST_TIERS;
