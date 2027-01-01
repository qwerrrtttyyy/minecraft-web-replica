/**
 * P5-15 雪层踩踏形变：踩过的雪层层级 -1，几何真实凹陷。
 *
 * 原版口径：实体走过雪面会把它踩实——层级逐步降低（8→7→…→1→消失），留下脚印状的凹痕，
 * 直到雪被重新生成或融化前都不会恢复。本项目的雪层层级编码在方块 id 上（380=1 层…387=8 层，
 * 见 snowLayer.ts），因此形变就是「换 id」，不需要 per-cell 高度状态，也不动 Chunk 主存储
 * 与网格带宽——降级复用现成的 {@link prevSnowLevelId}。
 *
 * 持久化：写库走 setBlock(..., record=false)，与融化（P5-12b）同口径——环境变化不进玩家编辑
 * 差分、不入存档。这是明确的取舍：存档只存玩家编辑，雪面由生成器按群系复原，因此重载后
 * 踩踏痕迹回到初始覆雪状态（原版会在存档里保留，本分支不引入环境状态表）。
 *
 * 表现层配合：玩家踏步 / 落地已有 8s 淡出的脚印贴花（gfx/snowTracks.ts），形变与贴花同时发生，
 * 贴花消失后凹痕仍留在世界上。
 */

import type { BlockId } from '../core/types';
import { isSnowLayerId, prevSnowLevelId } from './snowLayer';
import type { World } from './world';

/**
 * 踩实一格雪：层级 -1（1 层直接变空气）。
 * @returns 变形后的方块 id；脚下不是雪（或写库失败）返回 null。
 */
export function trampleSnowAt(world: World, x: number, y: number, z: number): BlockId | null {
  const id = world.getBlock(x, y, z);
  if (!isSnowLayerId(id)) return null;
  const next = prevSnowLevelId(id);
  return world.setBlock(x, y, z, next, false) ? next : null;
}
