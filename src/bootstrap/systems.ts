/**
 * 运行系统层（浏览器装配路径）：在核心环境系统之上接表现件——花粉 / 落叶粒子、
 * 画 / 展示框 / 盔甲架渲染器。
 *
 * 纯逻辑部分已抽到 `bootstrap/coreSystems.ts`（headless 服务端共用），本模块只负责
 * 「场景相关的组装」：跨系统延迟求值闭包与核心层完全一致，表现件按设置初始化，
 * 运行期由 bootstrap/frame.ts 的表现钩子 / 调度注册驱动。
 */

import { ArmorStandRenderer } from '../gfx/armorStandRenderer';
import { BeaconBeamRenderer } from '../gfx/beaconBeam';
import { FlowerParticles } from '../gfx/flowerParticles';
import { ItemFrameRenderer } from '../gfx/itemFrameRenderer';
import { LeafParticles } from '../gfx/leafParticles';
import { PaintingIcons } from '../gfx/paintingIcons';
import { PaintingRenderer } from '../gfx/paintingRenderer';
import { FluidFlowSystem } from '../world/fluidFlow';
import type { BaseParts } from './base';
import { buildCoreSystems, type CoreSystemParts } from './coreSystems';
import type { BootstrapCtx } from './ctx';
import type { EntityParts } from './entities';
import type { LaunchState } from './launch';
import type { SurvivalParts } from './survival';
import type { WorldParts } from './world';

/** 荒芜的大陆：干燥应激群系表（保留再导出，兼容既有引用） */
export { resetGeoTransient, WASTELAND_ARID_BIOMES } from './coreSystems';

export interface SystemParts extends CoreSystemParts {
  /** 分级水流模拟（生存模式更新 v1.6.14）：队列/预算有界，仅单人或主机权威推进 */
  fluids: FluidFlowSystem;
  flowerParticles: FlowerParticles;
  /** 秋风落叶粒子（只在秋相权重 > 0.05 时活跃） */
  leafParticles: LeafParticles;
  paintingRenderer: PaintingRenderer;
  paintingIcons: PaintingIcons;
  /** P6 展示框渲染器（单 draw call，与画同构） */
  itemFrameRenderer: ItemFrameRenderer;
  /** P6 盔甲架渲染器（每架一 Group，revision 驱动重建） */
  armorStandRenderer: ArmorStandRenderer;
  /** P8-A 信标光束渲染器（激活信标的竖直光柱） */
  beaconBeamRenderer: BeaconBeamRenderer;
}

export interface SystemHooks {
  /** 玩家是否被不可移动的面板占用（营火「直接烤」）：占用时豁免火焰灼伤 */
  isPlayerBusy: () => boolean;
}

export function buildSystems(
  ctx: BootstrapCtx,
  base: BaseParts,
  worldParts: WorldParts,
  survivalParts: SurvivalParts,
  entityParts: EntityParts,
  launch: LaunchState,
  hooks: SystemHooks,
): SystemParts {
  const { services, settings } = ctx;
  const { world, registry, generator, sky } = worldParts;
  const { survival, smelting } = survivalParts;
  const { player, entities } = entityParts;
  const { seed, saved } = launch;

  // 核心环境系统（与 headless 服务端同一份实现，保证两条路径模拟一致）
  const core = buildCoreSystems({
    events: services.events,
    settings,
    seed,
    world,
    registry,
    generator,
    survival,
    player,
    getEntities: () => entities.entities,
    clock: sky,
    particles: base.particles,
    isMobile: base.isMobile,
    restoreFromSave: saved !== null,
    isFurnaceHeatAt: (x, y, z) => smelting.hasBurning && smelting.heatAt(x, y, z),
    isPlayerBusy: hooks.isPlayerBusy,
  });

  // 花粉 / 花瓣粒子：只读 Botany 的花卉标记 + 图集平均色，不参与生态逻辑
  const flowerParticles = new FlowerParticles({
    scene: base.engine.scene,
    capacity: base.isMobile ? 120 : 260,
    isMobile: base.isMobile,
    probe: (x, z) => {
      const h = world.surfaceHeight(x, z);
      for (let dy = 0; dy <= 2; dy++) {
        const y = h + dy;
        const id = world.getBlock(x, y, z);
        if (!core.botany.isFlowerBlock(id)) continue;
        return { y, color: base.atlas.avgColor(registry.get(id).tiles.side) };
      }
      return null;
    },
  });

  // 秋风落叶粒子：探针只找季相阔叶树（oak_leaves / birch_leaves），不依赖生态逻辑
  const seasonalLeafIds = new Set<number>();
  for (const name of ['oak_leaves', 'birch_leaves']) {
    const def = registry.byNameGet(name);
    if (def) seasonalLeafIds.add(def.id);
  }
  const leafParticles = new LeafParticles({
    scene: base.engine.scene,
    capacity: base.isMobile ? 60 : 140,
    isMobile: base.isMobile,
    probe: (x, z) => {
      const floorY = world.surfaceHeight(x, z);
      let canopyY = -1;
      for (let dy = 1; dy <= 14; dy++) {
        const y = floorY + dy;
        if (y >= 255) break;
        if (seasonalLeafIds.has(world.getBlock(x, y, z))) canopyY = y;
      }
      if (canopyY < 0) return null;
      return { y: canopyY, floorY };
    },
  });

  // ---- 画（1.6.10）：单 draw call 渲染器 + 物品图标缓存（仅浏览器路径） ----
  const paintingRenderer = new PaintingRenderer({
    scene: ctx.engine.scene,
    store: entityParts.paintings,
    world,
    daylight: () => sky.daylight,
  });
  const paintingIcons = new PaintingIcons(entityParts.paintings);

  // ---- P6 展示框 / 盔甲架：事件驱动的实体表现渲染器 ----
  const itemFrameRenderer = new ItemFrameRenderer({
    scene: ctx.engine.scene,
    store: entityParts.itemFrames,
    world,
    registry,
    atlas: base.atlas,
    daylight: () => sky.daylight,
  });
  const armorStandRenderer = new ArmorStandRenderer({
    scene: ctx.engine.scene,
    store: entityParts.armorStands,
    registry,
    atlas: base.atlas,
  });

  // ---- P8-A 信标：激活信标的光柱（revision 驱动重建，未激活不绘制） ----
  const beaconBeamRenderer = new BeaconBeamRenderer({
    scene: ctx.engine.scene,
    store: entityParts.beacons,
  });

  return {
    ...core,
    fluids,
    flowerParticles,
    leafParticles,
    paintingRenderer,
    paintingIcons,
    itemFrameRenderer,
    armorStandRenderer,
    beaconBeamRenderer,
  };
}
