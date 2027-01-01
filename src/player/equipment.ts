/**
 * 装备定义表（纯数据层，不含状态与交互）。
 *
 * 武器 / 工具 / 盔甲的数值、显示名与纹理名集中在这里，供生存状态、
 * 战斗 / 挖掘接入与 UI 共同读取。命名约定（atlas 纹理注册依赖它）：
 * - 武器 / 工具：`<前缀>_<sword|pickaxe|axe|shovel|hoe>`
 * - 盔甲：`<前缀>_<helmet|chestplate|leggings|boots>`
 * - 盾牌：`shield`（P5-5，非工具 / 非盔甲，手持使用）
 * - 弓：`bow`（P5-8，远程武器；为承载「力量」附魔而注册，不改既有条目）
 * - 前缀：wooden / stone / iron / golden / diamond / leather / copper / bronze（铜与青铜有 hoe）
 */

import { COMBAT } from '../core/tuning';

export type EquipKind =
  | 'sword'
  | 'pickaxe'
  | 'axe'
  | 'shovel'
  | 'hoe'
  | 'shield'
  | 'bow'
  | 'helmet'
  | 'chestplate'
  | 'leggings'
  | 'boots';

export type EquipSlot = 'head' | 'chest' | 'legs' | 'feet';
export type EquipMaterial =
  | 'wood'
  | 'stone'
  | 'iron'
  | 'gold'
  | 'diamond'
  | 'leather'
  | 'copper'
  | 'bronze'
  | 'star_iron';
export type ToolKind = 'pickaxe' | 'axe' | 'shovel';

export interface EquipmentDef {
  /** 稳定 id，同时是 ITEMS 的 key 与 atlas tile 名 */
  id: string;
  label: string;
  tile: string;
  kind: EquipKind;
  material: EquipMaterial;
  /** 盔甲槽位（仅盔甲） */
  slot?: EquipSlot;
  /** 武器总伤害（含徒手基础，区别于原版的「额外伤害」口径） */
  attack?: number;
  /** 工具挖掘倍率（徒手为 1） */
  miningSpeed?: number;
  /** 护甲点数（每点减伤 4%，上限 20 点） */
  armor?: number;
  /** 攻击完整冷却（秒）：蓄满才造成全额伤害；仅武器 / 工具 */
  attackTime?: number;
  /** 近战击退倍率（1 = 基准）；仅武器 / 工具 */
  knockback?: number;
  /** 横扫等级（0 = 不触发）；基础装备均为 0，由「横扫之刃」附魔提升 */
  sweepLevel?: number;
  /** 耐久上限 */
  durability: number;
}

interface Tier {
  material: EquipMaterial;
  prefix: string;
  label: string;
  attack: number;
  miningSpeed: number;
  durability: number;
}

/** 剑 / 工具的材质档位（铜为末位追加的新种类，数值取石与铁之间） */
const TOOL_TIERS: Tier[] = [
  { material: 'wood', prefix: 'wooden', label: '木', attack: 4, miningSpeed: 2, durability: 59 },
  { material: 'stone', prefix: 'stone', label: '石', attack: 5, miningSpeed: 4, durability: 131 },
  { material: 'iron', prefix: 'iron', label: '铁', attack: 6, miningSpeed: 6, durability: 250 },
  { material: 'gold', prefix: 'golden', label: '金', attack: 4, miningSpeed: 12, durability: 32 },
  { material: 'diamond', prefix: 'diamond', label: '钻石', attack: 7, miningSpeed: 8, durability: 1561 },
  // 铜：数值取石与铁之间（挖掘 4→5→6，耐久 131→190→250），既有档位一字不改
  { material: 'copper', prefix: 'copper', label: '铜', attack: 5, miningSpeed: 5, durability: 190 },
  // 青铜：铜锡合金，档位落在铁与钻石之间（挖掘 6→7→8，耐久 250→400→1561）
  { material: 'bronze', prefix: 'bronze', label: '青铜', attack: 6.5, miningSpeed: 7, durability: 400 },
  // 星铁：陨星金属，当前最高档（挖掘 6→7→8→9，耐久 250→400→1561→1750），既有档位一字不改
  { material: 'star_iron', prefix: 'star', label: '星铁', attack: 8, miningSpeed: 9, durability: 1750 },
];

const TOOL_KINDS: { kind: ToolKind; label: string }[] = [
  { kind: 'pickaxe', label: '镐' },
  { kind: 'axe', label: '斧' },
  { kind: 'shovel', label: '锹' },
];

/**
 * 攻击完整冷却（秒）按工具类别：材质不参与（对齐 Java 版 attackSpeed 口径）。
 * 剑最快、斧最慢但击退更重；数值为「蓄满蓄力条」所需时间。
 */
const ATTACK_TIME_BY_KIND: Record<string, number> = {
  sword: 0.63,
  axe: 1.0,
  pickaxe: 0.83,
  shovel: 0.83,
  hoe: 0.9,
};

/** 近战击退倍率：斧最重、剑居中、其余偏轻 */
const KNOCKBACK_BY_KIND: Record<string, number> = {
  sword: 1.0,
  axe: 1.2,
  pickaxe: 0.8,
  shovel: 0.8,
  hoe: 0.9,
};

interface ArmorMaterial {
  material: EquipMaterial;
  prefix: string;
  label: string;
  armor: Record<EquipSlot, number>;
  durability: Record<EquipSlot, number>;
}

const ARMOR_MATERIALS: ArmorMaterial[] = [
  {
    material: 'leather',
    prefix: 'leather',
    label: '皮',
    armor: { head: 1, chest: 3, legs: 2, feet: 1 },
    durability: { head: 55, chest: 80, legs: 75, feet: 65 },
  },
  {
    material: 'iron',
    prefix: 'iron',
    label: '铁',
    armor: { head: 2, chest: 6, legs: 5, feet: 2 },
    durability: { head: 165, chest: 240, legs: 225, feet: 195 },
  },
  {
    material: 'gold',
    prefix: 'golden',
    label: '金',
    armor: { head: 2, chest: 5, legs: 3, feet: 1 },
    durability: { head: 110, chest: 165, legs: 150, feet: 130 },
  },
  {
    material: 'diamond',
    prefix: 'diamond',
    label: '钻石',
    armor: { head: 3, chest: 8, legs: 6, feet: 3 },
    durability: { head: 396, chest: 592, legs: 528, feet: 429 },
  },
  // 青铜甲：护甲点 17（铁 15、钻石 20 之间），耐久取铁与钻石中间档
  {
    material: 'bronze',
    prefix: 'bronze',
    label: '青铜',
    armor: { head: 2, chest: 7, legs: 6, feet: 2 },
    durability: { head: 220, chest: 320, legs: 300, feet: 240 },
  },
];

const ARMOR_KINDS: { kind: EquipKind; slot: EquipSlot; label: string }[] = [
  { kind: 'helmet', slot: 'head', label: '头盔' },
  { kind: 'chestplate', slot: 'chest', label: '胸甲' },
  { kind: 'leggings', slot: 'legs', label: '护腿' },
  { kind: 'boots', slot: 'feet', label: '靴子' },
];

function buildEquipment(): Record<string, EquipmentDef> {
  const out: Record<string, EquipmentDef> = {};
  for (const tier of TOOL_TIERS) {
    const sword = `${tier.prefix}_sword`;
    out[sword] = {
      id: sword,
      label: `${tier.label}剑`,
      tile: sword,
      kind: 'sword',
      material: tier.material,
      attack: tier.attack,
      attackTime: ATTACK_TIME_BY_KIND.sword,
      knockback: KNOCKBACK_BY_KIND.sword,
      sweepLevel: 0,
      durability: tier.durability,
    };
    for (const tool of TOOL_KINDS) {
      const id = `${tier.prefix}_${tool.kind}`;
      out[id] = {
        id,
        label: `${tier.label}${tool.label}`,
        tile: id,
        kind: tool.kind,
        material: tier.material,
        miningSpeed: tier.miningSpeed,
        attackTime: ATTACK_TIME_BY_KIND[tool.kind],
        knockback: KNOCKBACK_BY_KIND[tool.kind],
        durability: tier.durability,
      };
    }
  }
  // 铜锄 / 青铜锄：现有档位没有锄，只为铜与青铜单独补一件，其他材质结构保持不变
  out.copper_hoe = {
    id: 'copper_hoe',
    label: '铜锄',
    tile: 'copper_hoe',
    kind: 'hoe',
    material: 'copper',
    attackTime: ATTACK_TIME_BY_KIND.hoe,
    knockback: KNOCKBACK_BY_KIND.hoe,
    durability: 190,
  };
  out.bronze_hoe = {
    id: 'bronze_hoe',
    label: '青铜锄',
    tile: 'bronze_hoe',
    kind: 'hoe',
    material: 'bronze',
    attackTime: ATTACK_TIME_BY_KIND.hoe,
    knockback: KNOCKBACK_BY_KIND.hoe,
    durability: 400,
  };
  for (const mat of ARMOR_MATERIALS) {
    for (const kind of ARMOR_KINDS) {
      const id = `${mat.prefix}_${kind.kind}`;
      out[id] = {
        id,
        label: `${mat.label}${kind.label}`,
        tile: id,
        kind: kind.kind,
        material: mat.material,
        slot: kind.slot,
        armor: mat.armor[kind.slot],
        durability: mat.durability[kind.slot],
      };
    }
  }
  // 盾牌（P5-5）：无槽位、非工具；耐久 336 取自 wiki 口径（COMBAT.blockDurability），
  // material 记为铁只为复用铁砧修理材料表（铁→铁锭），不代表材质档位。
  out.shield = {
    id: 'shield',
    label: '盾牌',
    tile: 'shield',
    kind: 'shield',
    material: 'iron',
    durability: COMBAT.blockDurability,
  };
  // 弓（P5-8）：远程武器，为「力量」附魔提供承载实体（原先只是普通物品）。
  // 耐久 384 取自 wiki「Bow」；material 记为木只为复用铁砧修理材料表（木→木棍），
  // 不代表材质档位。P5-12a 起发射一箭扣 1 点耐久（见 rangedRules.settleBowShotDamage）。
  out.bow = {
    id: 'bow',
    label: '弓',
    tile: 'bow',
    kind: 'bow',
    material: 'wood',
    durability: 384,
  };
  return out;
}

export const EQUIPMENT: Record<string, EquipmentDef> = buildEquipment();

export const EQUIPMENT_IDS = Object.keys(EQUIPMENT);

export function equipmentDef(id: string): EquipmentDef | undefined {
  return EQUIPMENT[id];
}

export function isEquipmentId(id: string): boolean {
  return equipmentDef(id) !== undefined;
}

/** 盔甲种类 → 槽位 */
export function slotOfKind(kind: EquipKind): EquipSlot | null {
  return kind === 'helmet' || kind === 'chestplate' || kind === 'leggings' || kind === 'boots'
    ? kind === 'helmet'
      ? 'head'
      : kind === 'chestplate'
        ? 'chest'
        : kind === 'leggings'
          ? 'legs'
          : 'feet'
    : null;
}

/** 工具种类（剑返回 null） */
export function toolKindOf(kind: EquipKind): ToolKind | null {
  return kind === 'pickaxe' || kind === 'axe' || kind === 'shovel' ? kind : null;
}

/** 护甲减伤比例：每点 4%，上限 80% */
export function armorReduction(armor: number): number {
  return Math.min(0.8, Math.max(0, armor) * 0.04);
}

/**
 * 手持工具对某类方块的挖掘倍率。
 * 工具类别与方块类别不匹配、或手持非工具时返回 1（徒手速度）。
 */
export function miningSpeedFor(toolId: string | null | undefined, blockTool: string | undefined): number {
  if (!toolId || !blockTool) return 1;
  const def = equipmentDef(toolId);
  if (!def) return 1;
  return toolKindOf(def.kind) === blockTool ? (def.miningSpeed ?? 1) : 1;
}
