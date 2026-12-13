import { AI_PERCEPTION } from '../core/tuning';
import { WORLD_HEIGHT } from '../core/types';
import type { WorldView } from './Perception';

/** 路径节点（格坐标）。 */
export interface PathNode {
  x: number;
  y: number;
  z: number;
}

/** 寻路结果。 */
export interface PathResult {
  /** 路径节点（不含起点，含终点）；found 为 false 时为空 */
  nodes: PathNode[];
  found: boolean;
  /** 实际展开的节点数（用于性能守卫） */
  expanded: number;
}

/** 寻路选项。 */
export interface PathOptions {
  /** 单次展开上限，超限视为不可达 */
  maxExpansions?: number;
  /** 可跨越的高度差（格） */
  stepHeight?: number;
  /** 可承受的落差（格） */
  maxFall?: number;
}

const NEIGHBORS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

function keyOf(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

/** 八邻域距离（对角按 √2 计），用作 A* 启发值。 */
function octile(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  const dx = Math.abs(ax - bx);
  const dy = Math.abs(ay - by);
  const dz = Math.abs(az - bz);
  const lo = Math.min(dx, dz);
  const hi = Math.max(dx, dz);
  return lo * Math.SQRT2 + (hi - lo) + dy;
}

/**
 * 体素世界 A* 寻路（1.6.10-alpha.1 运动层）。
 *
 * 规则：
 * - 8 邻域；斜向不允许「切角」（两侧正交格都必须可站）
 * - 上升高度差 ≤ stepHeight（默认 1）视为可跨越，且上方有净空
 * - 下降落差 ≤ maxFall（默认 3）
 * - 目标格必须是空气
 *
 * 纯逻辑：不 import three / DOM，可在 Node 侧直接单测。
 */
export function findPath(
  world: WorldView,
  start: { x: number; y: number; z: number },
  goal: { x: number; y: number; z: number },
  options: PathOptions = {},
): PathResult {
  const maxExpansions = options.maxExpansions ?? AI_PERCEPTION.pathMaxExpansions;
  const stepHeight = options.stepHeight ?? AI_PERCEPTION.stepHeight;
  const maxFall = options.maxFall ?? AI_PERCEPTION.maxFall;
  const sx = Math.floor(start.x);
  const sy = Math.floor(start.y);
  const sz = Math.floor(start.z);
  const gx = Math.floor(goal.x);
  const gy = Math.floor(goal.y);
  const gz = Math.floor(goal.z);

  if (world.isSolidAt(gx, gy, gz)) return { nodes: [], found: false, expanded: 0 };
  if (sx === gx && sy === gy && sz === gz) return { nodes: [], found: true, expanded: 0 };

  const open: Array<{ x: number; y: number; z: number; g: number; f: number }> = [
    { x: sx, y: sy, z: sz, g: 0, f: octile(sx, sy, sz, gx, gy, gz) },
  ];
  const cameFrom = new Map<string, string>();
  const gScore = new Map<string, number>([[keyOf(sx, sy, sz), 0]]);
  const closed = new Set<string>();
  let expanded = 0;

  while (open.length > 0) {
    // 取 f 最小者（展开上限小，线性扫描足够）
    let bestIndex = 0;
    for (let i = 1; i < open.length; i++) if (open[i].f < open[bestIndex].f) bestIndex = i;
    const current = open.splice(bestIndex, 1)[0];
    const currentKey = keyOf(current.x, current.y, current.z);
    if (closed.has(currentKey)) continue;
    closed.add(currentKey);
    expanded++;
    if (expanded > maxExpansions) return { nodes: [], found: false, expanded };

    if (current.x === gx && current.y === gy && current.z === gz) {
      return { nodes: reconstruct(cameFrom, currentKey, current), found: true, expanded };
    }

    for (const [dx, dz] of NEIGHBORS) {
      for (const dy of [0, 1, -1]) {
        if (dy !== 0 && Math.abs(dx) + Math.abs(dz) !== 1) continue; // 只走直线上下移动
        const nx = current.x + dx;
        const ny = current.y + dy;
        const nz = current.z + dz;
        if (ny < 0 || ny >= WORLD_HEIGHT) continue;
        const nKey = keyOf(nx, ny, nz);
        if (closed.has(nKey)) continue;
        if (world.isSolidAt(nx, ny, nz)) continue;
        if (dy === 1) {
          // 上升一格：脚下要有台阶（目标格正下方是实体）+ 头顶有净空
          if (!world.isSolidAt(nx, ny - 1, nz)) continue;
          if (world.isSolidAt(nx, ny + 1, nz)) continue;
          if (dy > stepHeight) continue;
        }
        if (dy === -1) {
          // 下降：目标格正下方必须是实体（否则是自由落体，本寻路器不建模坠落）
          if (!world.isSolidAt(nx, ny - 1, nz)) continue;
          if (-dy > maxFall) continue;
        }
        if (dx !== 0 && dz !== 0) {
          // 斜向不允许切角
          if (world.isSolidAt(current.x + dx, current.y, current.z)) continue;
          if (world.isSolidAt(current.x, current.y, current.z + dz)) continue;
        }
        const step = dx !== 0 && dz !== 0 ? Math.SQRT2 : dy !== 0 ? 1 : 1;
        const tentative = current.g + step;
        const known = gScore.get(nKey);
        if (known !== undefined && tentative >= known) continue;
        gScore.set(nKey, tentative);
        cameFrom.set(nKey, currentKey);
        open.push({
          x: nx,
          y: ny,
          z: nz,
          g: tentative,
          f: tentative + octile(nx, ny, nz, gx, gy, gz),
        });
      }
    }
  }
  return { nodes: [], found: false, expanded };
}

function reconstruct(cameFrom: Map<string, string>, goalKey: string, goal: PathNode): PathNode[] {
  const nodes: PathNode[] = [{ x: goal.x, y: goal.y, z: goal.z }];
  let key = goalKey;
  for (let i = 0; i < 4096; i++) {
    const prev = cameFrom.get(key);
    if (!prev) break;
    const [x, y, z] = prev.split(',').map(Number);
    nodes.push({ x, y, z });
    key = prev;
  }
  nodes.reverse();
  nodes.shift(); // 去掉起点
  return nodes;
}

/**
 * 路径平滑：去掉共线中间点，减少拐点数（寻路结果不变）。
 */
export function smoothPath(nodes: PathNode[]): PathNode[] {
  if (nodes.length <= 2) return nodes.slice();
  const out: PathNode[] = [nodes[0]];
  for (let i = 1; i < nodes.length - 1; i++) {
    const prev = out[out.length - 1];
    const cur = nodes[i];
    const next = nodes[i + 1];
    const sameDirX = Math.sign(cur.x - prev.x) === Math.sign(next.x - cur.x);
    const sameDirY = Math.sign(cur.y - prev.y) === Math.sign(next.y - cur.y);
    const sameDirZ = Math.sign(cur.z - prev.z) === Math.sign(next.z - cur.z);
    const collinear = sameDirX && sameDirY && sameDirZ;
    if (!collinear) out.push(cur);
  }
  out.push(nodes[nodes.length - 1]);
  return out;
}
