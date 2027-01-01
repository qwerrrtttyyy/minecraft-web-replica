/**
 * 潮涌核心（conduit）逻辑层。
 *
 * 方块本体注册在 `world/blocks.ts`（内置 id 末位追加），本文件只放与「位置 / 范围」
 * 有关的纯判定，便于单测与复用：
 * - **可放置点**：目标格是水（liquid），且其下方是实心支撑——原版核心要泡在水里，
 *   这里近似为「放进水体、坐在实心底面上」。
 * - **作用范围**：以核心为球心、半径 `CONDUIT_RANGE` 格的球体；玩家（含骑乘）在球内即受影响。
 *
 * 增益内容（haste / waterBreathing）由组装根的系统每拍扫描授予，见 bootstrap/systems.ts。
 */

import type { BlockRegistry } from './blocks';
import type { World } from './world';

/** 作用半径（格）：覆盖一个中型水下基地 */
export const CONDUIT_RANGE = 16;

export function isWaterCell(registry: BlockRegistry, blockId: number): boolean {
  return registry.get(blockId).liquid;
}

/** 该格能否放置潮涌核心：自身为水 + 正下方实心 */
export function canPlaceConduitAt(world: World, registry: BlockRegistry, x: number, y: number, z: number): boolean {
  if (!isWaterCell(registry, world.getBlock(x, y, z))) return false;
  return registry.isSolid(world.getBlock(x, y - 1, z));
}

/** 两点是否在作用球内（用平方距离，避免开方） */
export function withinConduitRange(cx: number, cy: number, cz: number, px: number, py: number, pz: number): boolean {
  const dx = px - cx;
  const dy = py - cy;
  const dz = pz - cz;
  return dx * dx + dy * dy + dz * dz <= CONDUIT_RANGE * CONDUIT_RANGE;
}
