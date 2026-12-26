/**
 * 数据 mod 编译器：把一份 `ModManifest` 编译成 `PluginDefinition`。
 *
 * 为什么不是让生成器逐行吐 `ctx.api.registerXxx(...)`：
 * - 注册顺序（tile → block → recipe → smelt → fuel → food → flammable）是硬约束
 *   （`registerBlock` 会校验纹理已注册），把它写在一个地方才能被单测锁住；
 * - 生成物只需要 diff 数据，代码路径只有一份，审查面更小。
 *
 * 生成的 setup **不**校验 `overrides` 目标是否存在——那是构建期 `check:mods` 的活；
 * 运行时只做结构校验，失败即抛，由 `PluginService` 把该 mod 标记为 failed（失败隔离）。
 */

import {
  type ModBlock,
  type ModManifest,
  type ModOverrideField,
  normalizeOverrideTarget,
  parseOverride,
  validateModManifest,
} from '../core/modManifest';
import type { RegisterOptions } from '../core/registry';
import type { PluginContext, PluginDefinition } from '../services/plugins';
import { PLUGIN_PERMISSIONS } from '../services/plugins/PluginContext';
import type { BlockInput } from '../world/blocks';

/** 声明式方块 → 注册入参：把可选字段补成 `BlockDefinition` 要求的完整形状 */
export function toBlockInput(block: ModBlock): BlockInput {
  const shape = block.shape ?? 'cube';
  const top = block.tiles.top;
  return {
    name: block.name,
    label: block.label ?? block.name,
    shape,
    solid: block.solid ?? (shape === 'cube' || shape === 'slab'),
    opaque: block.opaque ?? shape === 'cube',
    liquid: block.liquid ?? false,
    transparentPass: block.transparentPass ?? false,
    lightEmission: block.lightEmission ?? 0,
    hardness: block.hardness ?? 1,
    sound: block.sound ?? 'stone',
    tiles: { top, bottom: block.tiles.bottom ?? top, side: block.tiles.side ?? top },
    ...(block.crossHeight === undefined ? {} : { crossHeight: block.crossHeight }),
    ...(block.tint === undefined ? {} : { tint: block.tint }),
    ...(block.falling === undefined ? {} : { falling: block.falling }),
    ...(block.cullSame === undefined ? {} : { cullSame: block.cullSame }),
    ...(block.waterPlant === undefined ? {} : { waterPlant: block.waterPlant }),
    ...(block.drops === undefined ? {} : { drops: block.drops }),
  };
}

/**
 * 把 manifest 编译成插件定义。
 *
 * `manifest` 原样保留在闭包里，`setup` 里再校验一次——生成物被手改时
 * 错误会以「该 mod 启用失败」的形式暴露，而不是让整局游戏崩在 import 期。
 */
export function compileDataMod(manifest: ModManifest): PluginDefinition {
  const modId = manifest.id;
  // 覆盖声明统一归一成 `<目标名>#<字段>`（`minecraft:apple` → `apple`），
  // 否则内置条目永远匹配不上 override 键，注册会直接抛「id 重复」。
  const overrides = new Set(
    (manifest.overrides ?? []).map((spec) => {
      const parsed = parseOverride(spec);
      return parsed ? `${normalizeOverrideTarget(parsed.target)}#${parsed.field}` : spec;
    }),
  );
  /** 覆盖声明 → 注册选项；没声明 override 的条目撞键会正常抛错 */
  const optionsFor = (field: ModOverrideField, id: string): RegisterOptions =>
    overrides.has(`${normalizeOverrideTarget(id)}#${field}`) ? { override: true, source: modId } : { source: modId };

  return {
    manifest: {
      id: modId,
      version: manifest.version,
      description: manifest.description ?? manifest.name,
      permissions: manifest.permissions ?? [],
      apiVersion: manifest.apiVersion,
    },
    setup(ctx: PluginContext) {
      const errors = validateModManifest(manifest, { permissions: PLUGIN_PERMISSIONS });
      if (errors.length > 0) {
        throw new Error(`[mod:${modId}] manifest 校验失败：${errors.join('；')}`);
      }
      // 顺序是硬约束：tile 必须先于 block（CraftAPI.registerBlock 校验纹理已注册），
      // 其余表互不依赖，按声明顺序注册只为让日志 / 覆盖行为可预测。
      for (const [name, spec] of Object.entries(manifest.tiles ?? {})) ctx.api.registerTile(name, spec);
      for (const block of manifest.blocks ?? []) ctx.api.registerBlock(toBlockInput(block));
      for (const recipe of manifest.recipes ?? []) ctx.api.registerRecipe(recipe, optionsFor('recipe', recipe.id));
      for (const entry of manifest.smelting ?? []) ctx.api.registerSmelt(entry, optionsFor('smelt', entry.id));
      for (const entry of manifest.fuels ?? []) ctx.api.registerFuel(entry, optionsFor('fuel', entry.id));
      for (const entry of manifest.foods ?? []) ctx.api.registerFood(entry, optionsFor('food_value', entry.id));
      for (const entry of manifest.flammables ?? []) {
        ctx.api.registerFlammable(entry, optionsFor('flammable', entry.id));
      }
    },
  };
}
