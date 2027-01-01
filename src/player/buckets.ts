import type { BlockId } from '../core/types';
import type { EventService } from '../services/events';
import type { BlockDefinition, BlockRegistry } from '../world/blocks';
import { isSourceWater } from '../world/fluidFlow';
import { itemKey, type Stack, type SurvivalState } from './survival';

/** 铁桶三件套物品名（ITEMS 键，手持 Stack.id 不带 item: 前缀） */
export const BUCKET_ITEMS = {
  empty: 'bucket',
  water: 'water_bucket',
  milk: 'milk_bucket',
} as const;

/** 单头牛两次挤奶之间的冷却秒数（游戏时间 world.time，确定性） */
export const MILK_COOLDOWN_SECONDS = 30;

/**
 * 铁桶专用 DDA 射线（world.raycast 跳过液体，取水必须能直接瞄准水源）：
 * - 遇到实心方块（solid=true）阻挡即停止返回 null（不穿墙取水）；
 * - 跳过空气、花草等非实心方块与流动水（fluidLevel>0），返回首个命中的水源格坐标。
 */
export function raycastWaterSource(
  getBlock: (x: number, y: number, z: number) => BlockId,
  registry: Pick<BlockRegistry, 'get'>,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
): { x: number; y: number; z: number; dist: number } | null {
  let x = Math.floor(ox);
  let y = Math.floor(oy);
  let z = Math.floor(oz);
  const stepX = dx >= 0 ? 1 : -1;
  const stepY = dy >= 0 ? 1 : -1;
  const stepZ = dz >= 0 ? 1 : -1;
  const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
  const tDeltaY = dy !== 0 ? Math.abs(1 / dy) : Infinity;
  const tDeltaZ = dz !== 0 ? Math.abs(1 / dz) : Infinity;
  let tMaxX = dx !== 0 ? (stepX > 0 ? x + 1 - ox : ox - x) * tDeltaX : Infinity;
  let tMaxY = dy !== 0 ? (stepY > 0 ? y + 1 - oy : oy - y) * tDeltaY : Infinity;
  let tMaxZ = dz !== 0 ? (stepZ > 0 ? z + 1 - oz : oz - z) * tDeltaZ : Infinity;
  let t = 0;

  for (let i = 0; i < 128 && t <= maxDist; i++) {
    const def: BlockDefinition = registry.get(getBlock(x, y, z));
    if (t > 0) {
      if (def.liquid && isSourceWater(def)) return { x, y, z, dist: t };
      if (def.solid) return null;
    }
    if (tMaxX < tMaxY && tMaxX < tMaxZ) {
      x += stepX;
      t = tMaxX;
      tMaxX += tDeltaX;
    } else if (tMaxY < tMaxZ) {
      y += stepY;
      t = tMaxY;
      tMaxY += tDeltaY;
    } else {
      z += stepZ;
      t = tMaxZ;
      tMaxZ += tDeltaZ;
    }
  }
  return null;
}

/** 水桶倒水目标格：实心命中面的外侧相邻格（hit 法线为 0 时无效，防止异常落点 (0,0,0) 偏移）。 */
export function pourCellFromHit(
  hit: { x: number; y: number; z: number; nx: number; ny: number; nz: number } | null,
): { x: number; y: number; z: number } | null {
  if (!hit || hit.nx + hit.ny + hit.nz === 0) return null;
  return { x: hit.x + hit.nx, y: hit.y + hit.ny, z: hit.z + hit.nz };
}

/** 单头牛当前是否可挤奶（lastUntil 来自 Map<牛 id, 冷却结束 world.time>） */
export function canMilkCow(cooldownUntil: number | undefined, now: number): boolean {
  return cooldownUntil === undefined || cooldownUntil <= now;
}

/**
 * 生存模式下把当前选中的 fromId 桶物品转换 1 个为 toId，并保持落在原快捷栏槽位（不产生重复标记）。
 * 创造模式不改动背包返回 true（无限取用、保留原桶）；消耗失败返回 false 且不发货。
 */
export function convertHeldBucket(
  survival: SurvivalState,
  hotbar: { slots: (Stack | null)[]; index: number },
  events: Pick<EventService, 'emit'>,
  fromId: string,
  toId: string,
): boolean {
  if (!survival.isSurvival) return true;
  const fromStack: Stack = { kind: 'item', id: fromId };
  if (!survival.consume(fromStack, 1)) return false;
  if (!survival.addItem(toId, 1)) return false;

  const idx = hotbar.index;
  const toStack: Stack = { kind: 'item', id: toId };
  // 手持的这一只桶原地变为结果桶；遵循 hudFeedback「同一物品 id 在快捷栏至多一个标记槽」约束去重。
  // 若原桶在背包里还有叠放剩余，在空闲槽补回唯一一个原桶标记，避免吞掉背包里已有物品的快捷栏入口。
  for (let i = 0; i < hotbar.slots.length; i++) {
    const s = hotbar.slots[i];
    if (i === idx || (s && s.kind === 'item' && s.id === toId)) hotbar.slots[i] = null;
  }
  hotbar.slots[idx] = toStack;

  const remainFrom = survival.countKey(itemKey(fromId));
  const fromSlots: number[] = [];
  for (let i = 0; i < hotbar.slots.length; i++) {
    const s = hotbar.slots[i];
    if (s && s.kind === 'item' && s.id === fromId) fromSlots.push(i);
  }
  if (remainFrom <= 0) {
    for (const i of fromSlots) hotbar.slots[i] = null;
  } else {
    for (let k = 1; k < fromSlots.length; k++) hotbar.slots[fromSlots[k]] = null;
    if (fromSlots.length === 0) {
      const empty = hotbar.slots.indexOf(null);
      if (empty >= 0) hotbar.slots[empty] = { kind: 'item', id: fromId };
    }
  }
  events.emit('hotbar:select', { index: idx, block: 0 as BlockId });
  return true;
}
