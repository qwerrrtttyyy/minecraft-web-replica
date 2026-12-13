/**
 * 世界层：方块注册表、图表（复用 base.atlas）、生成器、世界、区块管理器、天空。
 */

import { BlockRegistry, registerBuiltinBlocks } from '../world/blocks';
import { DefaultGenerator } from '../world/generator';
import { World } from '../world/world';
import { PlanetJourney } from '../world/planet';
import { ChunkManager, type ChunkManagerOptions } from '../world/chunkManager';
import { Sky } from '../gfx/sky';
import type { WorldType, TerrainMode } from '../world/worldTypes';
import type { WorldDescriptor } from '../world/planet';
import type { SaveData } from '../save/save';
import { TOKENS } from '../services';
import type { BootstrapCtx } from './ctx';
import type { BaseParts } from './base';

export interface WorldParts {
  registry: BlockRegistry;
  generator: DefaultGenerator;
  world: World;
  journey: PlanetJourney;
  chunks: ChunkManager;
  sky: Sky;
  /** 按方块名解析 id（创造栏初始化等） */
  idOf: (n: string) => number;
}

export interface WorldBuildInput {
  seed: number;
  worldType: WorldType;
  terrainMode: TerrainMode;
  worldDescriptor: WorldDescriptor;
  saved: SaveData | null;
  renderDistance: number;
  /** URL 参数派生的 ChunkManager 选项，由组装根构造 */
  chunkOpts: ChunkManagerOptions;
}

export function buildWorld(
  ctx: BootstrapCtx,
  base: BaseParts,
  input: WorldBuildInput,
): WorldParts {
  const { engine, services } = ctx;
  const { atlas, isMobile } = base;
  const { seed, worldType, terrainMode, worldDescriptor, saved, renderDistance, chunkOpts } = input;

  const registry = new BlockRegistry();
  registerBuiltinBlocks(registry);

  const generator = new DefaultGenerator(seed, registry, {
    worldType,
    terrainMode,
    densityTerrain: terrainMode === 'density',
    planet: worldDescriptor,
  });

  const world = new World(registry, generator, services.events, services.extensions, worldDescriptor);
  services.container.provide(TOKENS.World, world);

  const journey = new PlanetJourney(world.planet, saved?.journey);

  // 存档 v3 两阶段解析 · 阶段一：暂存 palette + 索引，不解析方块名。
  // 插件方块要到 plugins.enable 之后才进 registry，现在解析必然全落空，会被 commitStagedEdits 稍后补齐。
  if (saved) {
    world.stageEdits(saved.palette, saved.edits);
  }

  const chunks = new ChunkManager(
    world,
    engine.scene,
    atlas,
    services.events,
    renderDistance,
    {
      ...chunkOpts,
      mobile: chunkOpts.mobile ?? isMobile,
      camera: chunkOpts.camera ?? engine.camera,
      packedLighting: chunkOpts.packedLighting ?? true,
    },
  );

  const sky = new Sky(engine.scene, engine.camera, () => chunks.renderDistance, services.events, isMobile);
  if (saved) {
    sky.dayTime = saved.dayTime ?? 0.32;
  }

  const idOf = (n: string) => registry.byNameGet(n)!.id;

  return { registry, generator, world, journey, chunks, sky, idOf };
}
