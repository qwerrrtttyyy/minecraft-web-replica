/**
 * P5-13 薄雪多层堆叠：雪层层级的纯函数模块 + 变体注册。
 *
 * 选型依据（存储 / 形状方案）：
 * - 采用「层级编码进 block id」的变体方案，而不是 per-cell 高度状态。
 *   1) Chunk.data 是 Uint16 只存 block id，没有 per-cell meta 通道；加高度状态要扩存储、
 *      动 MeshSnapshot / Worker 带宽 / 存档格式，并需要迁移协议，改动面与风险都远超本任务。
 *   2) 仓库已有先例：堆肥桶（compost.ts，id 110~118）把等级编码进方块 id，
 *      「升级 = 换 id」，借 world.edits 免费持久化，生成与交互零额外存储成本。
 *   3) 形状沿用既有 layer（LAYER_BOUNDS 1/8 高薄壳），层高随等级线性放大到 8 层满格；
 *      mesher 已有 SLAB_BOUNDS 这类「按形状缩放边界」的先例，扩展点现成。
 *
 * id 排布（末位追加，不动任何既有 id）：
 * - 380 = snow_layer（1 层，基础形态）；
 * - 381..387 = snow_layer_2 .. snow_layer_8（等级 2..8）。
 * 变体在 bootstrap/world.ts 里由 registerSnowLayerVariants 显式注册（占 381~387；
 * mod 起点随后顺延——「灌木丛与草丛」占 473~479 后为 480，容量 65056）。
 *
 * 碰撞口径：只有满 8 层（= 整块高）参与碰撞，对齐原版雪片层；
 * 1..7 层维持非实心（沿用 P4-G 既有偏离：不抬升玩家移动）。
 */

import { SNOW_LAYER } from '../core/tuning';
import type { BlockId } from '../core/types';
import type { BlockRegistry, DropSpec } from './blocks';

/** 1 层薄雪的基础方块 id（P4-G，内置段末位） */
export const SNOW_LAYER_BASE_ID: BlockId = 380;
/** 最高层数（8 层 = 整块高） */
export const SNOW_LAYER_MAX_LEVEL = SNOW_LAYER.maxLayers;

/** 家族 id 区间 [380, 380+maxLayers-1]；越界返回 false。 */
export function isSnowLayerId(id: BlockId): boolean {
  return id >= SNOW_LAYER_BASE_ID && id < SNOW_LAYER_BASE_ID + SNOW_LAYER_MAX_LEVEL;
}

/** 读出雪层层级（1..maxLayers）；非雪层返回 0。 */
export function snowLevelOf(id: BlockId): number {
  if (!isSnowLayerId(id)) return 0;
  return id - SNOW_LAYER_BASE_ID + 1;
}

/** 层级 → id。level 钳到 [1, maxLayers]。 */
export function snowLevelId(level: number): BlockId {
  const lv = level < 1 ? 1 : level > SNOW_LAYER_MAX_LEVEL ? SNOW_LAYER_MAX_LEVEL : Math.floor(level);
  return (SNOW_LAYER_BASE_ID + lv - 1) as BlockId;
}

/** 升到下一层的 id；已满层返回 null。 */
export function nextSnowLevelId(id: BlockId): BlockId | null {
  const lv = snowLevelOf(id);
  if (lv === 0 || lv >= SNOW_LAYER_MAX_LEVEL) return null;
  return (id + 1) as BlockId;
}

/**
 * 降到上一层的 id；1 层时返回 AIR(0)。
 * 非雪层输入也返回 AIR，供「破坏顶层」逻辑直接复用。
 */
export function prevSnowLevelId(id: BlockId): BlockId {
  const lv = snowLevelOf(id);
  if (lv <= 1) return 0;
  return (id - 1) as BlockId;
}

/** 变体破坏掉落表：降层每次固定掉一个基础薄雪（与 Player.breakBlock 的削层口径一致）。 */
function dropsFor(): DropSpec[] {
  return [{ name: 'snow_layer', count: 1 }];
}

/**
 * 注册雪层层级变体（2..8 层，id 381..387）。
 *
 * 必须且只需调用一次：由 bootstrap/world.ts 在 registerBuiltinBlocks 之后调用。
 * 复用注册表里的基础定义（tiles / sound / hardness 单一真源），只覆盖层级相关字段。
 * hidden=true 让变体不进创造面板选择器（玩家拿到的始终是 snow_layer）。
 */
export function registerSnowLayerVariants(reg: BlockRegistry): void {
  const base = reg.byNameGet('snow_layer');
  if (!base) throw new Error('registerSnowLayerVariants: 缺少基础方块 snow_layer');
  // 幂等保护：重复调用直接跳过（测试里多次装配同一注册表时不抛错）。
  if (reg.byNameGet('snow_layer_2')) return;

  const max = SNOW_LAYER_MAX_LEVEL;
  for (let level = 2; level <= max; level++) {
    reg.register({
      id: snowLevelId(level),
      name: `snow_layer_${level}`,
      label: `薄雪 ×${level}`,
      shape: 'layer',
      // 只有满 8 层才参与碰撞（对齐原版：8 层雪 = 雪块）。
      solid: level >= max,
      opaque: false,
      cullSame: true,
      liquid: false,
      transparentPass: false,
      lightEmission: 0,
      hardness: 0.2,
      sound: 'cloth',
      lightPass: true,
      tiles: { top: base.tiles.top, bottom: base.tiles.bottom, side: base.tiles.side },
      drops: dropsFor(),
      /** 该变体对应的层级（渲染几何 / 工具逻辑取用） */
      layerLevel: level,
      /** 创造面板隐藏变体，玩家手持的仍是基础 snow_layer */
      hidden: true,
    });
  }
}
