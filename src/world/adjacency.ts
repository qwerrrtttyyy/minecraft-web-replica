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
/** 族 1：草方块侧面 overlay（P4-F 启用）。高 4 位写 1，低 4 位仍是四边同类邻居位。 */
export const ADJ_FAMILY_GRASS_OVERLAY = 1;

/** 草侧 overlay 的固定图集 tile 名（P4-F）。shader 用 uniform 拿它的 UV，不扩顶点布局。 */
export const GRASS_OVERLAY_TILE = 'grass_side_overlay';

/**
 * 该方块是否需要邻接掩码。玻璃（族 0，去边框）与草方块（族 1，侧 overlay）各用一套。
 */
export const needsAdjacency = (def: MeshBlockDef): boolean => def.name === 'glass';

/** 草方块侧面 overlay：只有草方块的四个侧面（axis !== 1）参与，顶 / 底面不参与。 */
export const needsGrassOverlay = (def: MeshBlockDef): boolean => def.name === 'grass';

/**
 * 计算某个面四条边的同类相邻位。只查面内切向邻居（法向邻居已被面剔除处理），
 * 坐标越界时 MeshSource 返回空气，位保持 0（保守保留边框）。
 */
/** 从 corners 反推面内切向轴与方向（corners 是单位正方形，方向即 ±1）。 */
const faceAxes = (face: FaceDef): { uAxis: 0 | 1 | 2; vAxis: 0 | 1 | 2; du: number; dv: number } => {
  const c0 = face.corners[0];
  const c1 = face.corners[1];
  const c3 = face.corners[3];
  const uAxis = c1[0] !== c0[0] ? 0 : c1[1] !== c0[1] ? 1 : 2;
  const vAxis = c3[0] !== c0[0] ? 0 : c3[1] !== c0[1] ? 1 : 2;
  return { uAxis, vAxis, du: c1[uAxis] - c0[uAxis], dv: c3[vAxis] - c0[vAxis] };
};

export function computeFaceEdgeMask(
  src: MeshSource,
  bx: number,
  by: number,
  bz: number,
  def: MeshBlockDef,
  face: FaceDef,
): number {
  const { uAxis, vAxis, du, dv } = faceAxes(face);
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

/**
 * 合并矩形（Greedy）的边掩码。与 computeFaceEdgeMask 同一套位序与「同类」判据，
 * 但一条边可能跨越多个方块：只要该边外侧**存在**同类邻居就置位（any 语义），
 * 1×1 矩形时与逐面结果完全一致。
 *
 * (bx,by,bz) 是扫描起点方块（U=0,V=0）；面内第 (i,j) 格的世界坐标 =
 * 起点 + i·uVec + j·vVec，uVec / vVec 由面的切向轴与方向决定。
 */
export function computeFaceEdgeMaskRect(
  src: MeshSource,
  def: MeshBlockDef,
  face: FaceDef,
  bx: number,
  by: number,
  bz: number,
  w: number,
  h: number,
): number {
  const { uAxis, vAxis, du, dv } = faceAxes(face);
  const ux = uAxis === 0 ? du : 0,
    uy = uAxis === 1 ? du : 0,
    uz = uAxis === 2 ? du : 0;
  const vx = vAxis === 0 ? dv : 0,
    vy = vAxis === 1 ? dv : 0,
    vz = vAxis === 2 ? dv : 0;
  const same = (x: number, y: number, z: number) => src.getId(x, y, z) === def.id;
  let mask = 0;
  // U 起点边：i = -1，沿 j∈[0,h)
  for (let j = 0; j < h; j++) {
    if (same(bx - ux + vx * j, by - uy + vy * j, bz - uz + vz * j)) {
      mask |= ADJ_U0;
      break;
    }
  }
  // U 终点边：i = w，沿 j∈[0,h)
  for (let j = 0; j < h; j++) {
    if (same(bx + ux * w + vx * j, by + uy * w + vy * j, bz + uz * w + vz * j)) {
      mask |= ADJ_U1;
      break;
    }
  }
  // V 起点边：j = -1，沿 i∈[0,w)
  for (let i = 0; i < w; i++) {
    if (same(bx + ux * i - vx, by + uy * i - vy, bz + uz * i - vz)) {
      mask |= ADJ_V0;
      break;
    }
  }
  // V 终点边：j = h，沿 i∈[0,w)
  for (let i = 0; i < w; i++) {
    if (same(bx + ux * i + vx * h, by + uy * i + vy * h, bz + uz * i + vz * h)) {
      mask |= ADJ_V1;
      break;
    }
  }
  return mask;
}
