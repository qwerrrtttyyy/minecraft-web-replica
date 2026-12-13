/**
 * 往际纪元（「深化往际一切」内容更新）：把世界的「过去」做成一层可发掘的地层。
 *
 * 规则只有三条，全部确定性：
 * 1. 地下按深度分成四个纪元（越深越古老），三条地层边界按列抖动，让岩层像真实地层一样起伏；
 * 2. 每个纪元有自己的化石 / 遗存方块，生成器只在对应地层里埋藏它们；
 * 3. 遗物瓮开出的遗物由「所处地层纪元」决定（掉落表的 `era` 条件）。
 *
 * 纯数据 + 纯函数，不 import three / World / DOM：主线程（掉落判定）与 Worker（区块生成）
 * 共用同一份规则，同 seed + 同坐标永远得到同一纪元。
 */

/** 纪元 id：由古到今 */
export type AntiquityEra = 'primordial' | 'forest' | 'beast' | 'settler';

/** 纪元里的一种化石 / 遗存方块（按权重抽取） */
export interface EraFossil {
  readonly name: string;
  readonly weight: number;
}

export interface EraProfile {
  readonly id: AntiquityEra;
  readonly label: string;
  /** 地层基准带（闭区间，含）；实际边界按列抖动 ±STRATA_JITTER */
  readonly minY: number;
  readonly maxY: number;
  /** 该纪元埋藏的化石 / 遗存方块 */
  readonly fossils: readonly EraFossil[];
  /** 该纪元地层里的遗物瓮开出的遗物（物品名，含 `item:` 前缀） */
  readonly relic: string;
  /** 每区块矿脉团数（受 oreRichness 缩放）与每团格数 */
  readonly veins: number;
  readonly veinSize: number;
}

/** 地层边界按列抖动的最大幅度（格） */
export const STRATA_JITTER = 4;

/** 四个纪元：数组顺序 = 由古到今（越深越古老） */
export const ANTIQUITY_ERAS: readonly EraProfile[] = [
  {
    id: 'primordial',
    label: '初生纪',
    minY: 1,
    maxY: 14,
    fossils: [
      { name: 'layered_stone', weight: 3 },
      { name: 'fossil_stone', weight: 2 },
    ],
    relic: 'item:relic_trilobite',
    veins: 5,
    veinSize: 6,
  },
  {
    id: 'forest',
    label: '林海纪',
    minY: 15,
    maxY: 30,
    fossils: [
      { name: 'petrified_log', weight: 2 },
      { name: 'amber_ore', weight: 2 },
    ],
    relic: 'item:relic_fern',
    veins: 4,
    veinSize: 5,
  },
  {
    id: 'beast',
    label: '兽鸣纪',
    minY: 31,
    maxY: 48,
    fossils: [
      { name: 'bone_bed', weight: 2 },
      { name: 'fossil_stone', weight: 2 },
    ],
    relic: 'item:relic_fang',
    veins: 4,
    veinSize: 5,
  },
  {
    id: 'settler',
    label: '遗民纪',
    minY: 49,
    maxY: 255,
    // 遗民纪不埋化石：只在高处岩层里零星埋着遗物瓮（挖到即得遗物）
    fossils: [{ name: 'relic_urn', weight: 1 }],
    relic: 'item:relic_seal',
    veins: 1,
    veinSize: 1,
  },
];

const ERA_BY_ID = new Map<AntiquityEra, EraProfile>(ANTIQUITY_ERAS.map((e) => [e.id, e]));

export function eraProfile(id: AntiquityEra): EraProfile {
  const found = ERA_BY_ID.get(id);
  if (!found) throw new Error(`未知纪元: ${id}`);
  return found;
}

/**
 * 列哈希：32 位无符号整数，同 (seed, x, z) 永远同结果。
 * 调用方负责把坐标规范化（行星世界传 wrap 后的坐标），本函数只做纯哈希。
 */
export function columnHash(seed: number, x: number, z: number): number {
  let h = (seed ^ 0x5eed1e55) | 0;
  h = Math.imul(h ^ x, 0x27d4eb2d) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) | 0;
  h = Math.imul(h ^ z, 0x165667b1) | 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) | 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * 三条地层边界（自下而上）：初生纪顶界 / 林海纪顶界 / 兽鸣纪顶界。
 * 三段抖动区间互不重叠（10~18 / 26~34 / 44~52），因此边界恒单调、纪元带恒不倒置。
 */
export function strataBoundaries(hash: number): readonly [number, number, number] {
  const span = STRATA_JITTER * 2 + 1;
  const j1 = (hash % span) - STRATA_JITTER;
  const j2 = ((hash >>> 8) % span) - STRATA_JITTER;
  const j3 = ((hash >>> 16) % span) - STRATA_JITTER;
  return [ANTIQUITY_ERAS[0].maxY + j1, ANTIQUITY_ERAS[1].maxY + j2, ANTIQUITY_ERAS[2].maxY + j3];
}

/** 深度 → 纪元：越深越古老（y 低于等于第一条边界即最古的初生纪） */
export function eraAtDepth(y: number, hash: number): AntiquityEra {
  const [b1, b2, b3] = strataBoundaries(hash);
  if (y <= b1) return 'primordial';
  if (y <= b2) return 'forest';
  if (y <= b3) return 'beast';
  return 'settler';
}

/** 按权重抽一种化石方块名（r 为 [0,1) 的确定性随机数） */
export function pickFossil(era: EraProfile, r: number): string {
  const total = era.fossils.reduce((sum, f) => sum + f.weight, 0);
  let acc = r * total;
  for (const f of era.fossils) {
    acc -= f.weight;
    if (acc < 0) return f.name;
  }
  return era.fossils[era.fossils.length - 1].name;
}
