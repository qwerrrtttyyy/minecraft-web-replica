import type { FaceDef } from './faces';
import type { MeshBlockDef, MeshSource } from './meshTypes';

/**
 * 面内邻接位掩码（每顶点 1 字节，低 4 位当前有效）。
 *
 * 位序与 tile 的局部 UV 对齐：U 是 corners[*][3]、V 是 corners[*][4]。
 * bit0 = U 起点边（uv.u ≈ 0）、bit1 = U 终点边、bit2 = V 起点边、bit3 = V 终点边。
 * mesher 只对「需要它的面」写入非零值；shader 侧据此在片元里隐藏边框像素。
 */
export const ADJ_U0 = 1 << 0;
export const ADJ_U1 = 1 << 1;
export const ADJ_V0 = 1 << 2;
export const ADJ_V1 = 1 << 3;
/** 低 4 位：四边邻接位 */
export const ADJ_EDGE_MASK = ADJ_U0 | ADJ_U1 | ADJ_V0 | ADJ_V1;

/**
 * 高 4 位族选择子：同一字节里区分不同邻接语义，避免玻璃与后续草侧 overlay 争用同一位。
 * 0 = 通用「同类边邻接」（阶段一玻璃边框条）；1..15 预留给后续族（草侧 overlay 必须 ≥1）。
 */
export const ADJ_FAMILY_SHIFT = 4;
export const ADJ_FAMILY_NONE = 0;

/**
 * 该方块是否需要邻接掩码。阶段一仅玻璃：其纹理四周有 1px 边框，
 * 相连时边框要消失；草侧 overlay 接入后在此登记第二个族。
 */
export const needsAdjacency = (def: MeshBlockDef): boolean => def.name === 'glass';

/**
 * 计算某个面四条边的同类相邻位。只查面内切向邻居（法向邻居已被面剔除处理），
 * 坐标越界时 MeshSource 返回空气，位保持 0（保守保留边框）。
 */
export function computeFaceEdgeMask(
  src: MeshSource,
  bx: number,
  by: number,
  bz: number,
  def: MeshBlockDef,
  face: FaceDef,
): number {
  const c0 = face.corners[0];
  const c1 = face.corners[1];
  const c3 = face.corners[3];
  const uAxis = c1[0] !== c0[0] ? 0 : c1[1] !== c0[1] ? 1 : 2;
  const vAxis = c3[0] !== c0[0] ? 0 : c3[1] !== c0[1] ? 1 : 2;
  // corners 是单位正方形，uDir / vDir 即 ±1 的切向单位向量
  const du = c1[uAxis] - c0[uAxis];
  const dv = c3[vAxis] - c0[vAxis];
  let mask = 0;
  const same = (x: number, y: number, z: number) => src.getId(x, y, z) === def.id;
  // U 起点边在 -uDir 侧，终点边在 +uDir 侧
  if (same(bx + (uAxis === 0 ? -du : 0), by + (uAxis === 1 ? -du : 0), bz + (uAxis === 2 ? -du : 0))) {
    mask |= ADJ_U0;
  }
  if (same(bx + (uAxis === 0 ? du : 0), by + (uAxis === 1 ? du : 0), bz + (uAxis === 2 ? du : 0))) {
    mask |= ADJ_U1;
  }
  // V 起点边在 -vDir 侧，终点边在 +vDir 侧
  if (same(bx + (vAxis === 0 ? -dv : 0), by + (vAxis === 1 ? -dv : 0), bz + (vAxis === 2 ? -dv : 0))) {
    mask |= ADJ_V0;
  }
  if (same(bx + (vAxis === 0 ? dv : 0), by + (vAxis === 1 ? dv : 0), bz + (vAxis === 2 ? dv : 0))) {
    mask |= ADJ_V1;
  }
  return mask;
}
