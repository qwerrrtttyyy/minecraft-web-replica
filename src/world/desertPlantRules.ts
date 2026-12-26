/**
 * 沙漠与绿洲（1.6.6）植物规则：夜开仙人掌夜间绽放 + 沙漠仙人掌丛化。
 *
 * 走 plantRules 扩展通道（内置规则全部未命中时才分派），不改变既有生态行为；
 * 纯逻辑模块，不 import three / World / TextureAtlas（硬规则：数据 / 渲染解耦）。
 * 数值取自 core/desertTuning.ts，群系域用 DESERT_BIOMES。
 */

import { DESERT_BIOMES, DESERT_HEAT } from '../core/desertTuning';
import type { PlantRule, PlantRuleContext } from './plantRules';

/** 夜开仙人掌：夜间（daylight < 0.3）且能量足时在顶格开冷光花（发光走 lightEmission） */
export const nightBloomRule: PlantRule = {
  id: 'core:desert-night-bloom',
  owner: 'core:desert-oasis',
  plants: ['night_blooming_cactus'],
  priority: 0,
  tick(ctx: PlantRuleContext): boolean {
    if (ctx.daylight >= DESERT_HEAT.nightBloomDaylight) return false;
    const above = { x: ctx.x, y: ctx.y + 1, z: ctx.z };
    if (ctx.get(above.x, above.y, above.z) !== 0) return false;
    if (!ctx.canGrow(above.x, above.y, above.z, ctx.id)) return false;
    return ctx.grow(above.x, above.y, above.z, ctx.id, 'ripen');
  },
};

/** 沙漠仙人掌：沙漠域内小概率向邻格沙面丛化，受土壤养分约束 */
export const desertCactusClumpRule: PlantRule = {
  id: 'core:desert-cactus-clump',
  owner: 'core:desert-oasis',
  plants: ['desert_cactus'],
  priority: 0,
  tick(ctx: PlantRuleContext): boolean {
    if (!DESERT_BIOMES.includes(ctx.biome(ctx.x, ctx.z))) return false;
    if (ctx.rng() > DESERT_HEAT.cactusClumpChance) return false;
    if (ctx.rng() > DESERT_HEAT.cactusClumpChance) return false;
    for (const [nx, ny, nz] of ctx.neighbors(ctx.x, ctx.y, ctx.z)) {
      if (ctx.get(nx, ny, nz) !== 0) continue;
      // 目标格必须有沙面支撑（supported 走注册表判定：沙丘沙 / 沙 / 实心基座皆可）
      if (!ctx.supported(nx, ny, nz, ctx.id)) continue;
      if (ctx.soil(nx, ny, nz) < DESERT_HEAT.cactusClumpMinSoil) continue;
      if (!ctx.canGrow(nx, ny, nz, ctx.id)) continue;
      if (ctx.grow(nx, ny, nz, ctx.id, 'spread')) return true;
    }
    return false;
  },
};

/** 组装根一次注入全部沙漠植物规则 */
export const DESERT_PLANT_RULES: readonly PlantRule[] = [nightBloomRule, desertCactusClumpRule];
