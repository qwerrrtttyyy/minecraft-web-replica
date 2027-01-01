import { type BlockId, WORLD_HEIGHT } from '../core/types';
import type { BlockDefinition, BlockRegistry } from './blocks';

/**
 * 海绵吸水（「生存模式更新」v1.6.14）：干海绵被放置时吸收周围水体，吸到水就转为湿海绵。
 *
 * 口径：
 * - 扫描范围是以海绵为中心的边长 `2 * SPONGE_ABSORB_RADIUS + 1` 立方体（半径 5，与原版量级一致），
 *   只处理水平区块已加载的格子，顺序固定（y → z → x 升序），结果与调用时序无关；
 * - 只要是液体（水源 / 流水 / 未来的其他液体）一律替换为空气，单次最多清 `SPONGE_ABSORB_BUDGET` 格，
 *   预算按固定扫描序耗尽即止，确定性可复现；
 * - 纯逻辑：不生成掉落物、不推进实体，由调用方决定湿海绵转换与邻域重算。
 */

/** 吸水半径（格）：以海绵为中心的立方体半径 */
export const SPONGE_ABSORB_RADIUS = 5;
/** 单次吸水最多清理的格子数（防止超大水体一次抽干，保持有界） */
export const SPONGE_ABSORB_BUDGET = 256;

export interface SpongeAccess {
  getBlock(x: number, y: number, z: number): BlockId;
  setBlock(x: number, y: number, z: number, id: BlockId): boolean;
  isChunkLoaded(x: number, z: number): boolean;
}

export interface SpongeAbsorbResult {
  /** 实际清掉的液体格数 */
  cleared: number;
  /** 被清格的坐标（固定扫描序），供调用方唤醒邻域 / 特效 */
  cells: ReadonlyArray<readonly [number, number, number]>;
}

/** 该方块当前是否为可被海绵吸收的液体 */
export function isAbsorbableLiquid(def: Pick<BlockDefinition, 'liquid'>): boolean {
  return def.liquid;
}

/**
 * 干海绵吸水：把以 (x,y,z) 为中心、半径 `SPONGE_ABSORB_RADIUS` 内的液体格写成空气。
 * 返回清理数量与坐标列表；没有水时返回 cleared=0（调用方据此决定是否转湿）。
 */
export function absorbWaterAround(
  registry: BlockRegistry,
  access: SpongeAccess,
  x: number,
  y: number,
  z: number,
): SpongeAbsorbResult {
  const r = SPONGE_ABSORB_RADIUS;
  const cells: Array<readonly [number, number, number]> = [];
  let cleared = 0;
  for (let dy = -r; dy <= r && cleared < SPONGE_ABSORB_BUDGET; dy++) {
    const yy = y + dy;
    if (yy < 1 || yy >= WORLD_HEIGHT) continue;
    for (let dz = -r; dz <= r && cleared < SPONGE_ABSORB_BUDGET; dz++) {
      const zz = z + dz;
      for (let dx = -r; dx <= r && cleared < SPONGE_ABSORB_BUDGET; dx++) {
        const xx = x + dx;
        if (!access.isChunkLoaded(xx, zz)) continue;
        const id = access.getBlock(xx, yy, zz);
        if (!isAbsorbableLiquid(registry.get(id))) continue;
        if (!access.setBlock(xx, yy, zz, registry.air.id)) continue;
        cleared++;
        cells.push([xx, yy, zz]);
      }
    }
  }
  return { cleared, cells };
}
