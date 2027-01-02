/**
 * 世界层：方块注册表、生成器、世界、区块管理器、天空、行星旅程。
 *
 * 构造顺序敏感：WASM 自检必须在 DefaultGenerator 之前完成（见 base.buildWasm），
 * 而区块 manager 的 URL 覆盖参数（?mesher / ?greedy / ?workers / ?genWorkers / ?maxChunks）
 * 只在构造期生效，因此全部收在本模块内解析，不再散落到装配根。
 */

import { Sky } from '../gfx/sky';
import { TOKENS } from '../services';
import { BlockRegistry, registerBuiltinBlocks } from '../world/blocks';
import { ChunkManager } from '../world/chunkManager';
import { DefaultGenerator } from '../world/generator';
import { PlanetJourney } from '../world/planet';
import { registerSnowLayerVariants } from '../world/snowLayer';
import { World } from '../world/world';
import type { BaseParts } from './base';
import type { BootstrapCtx } from './ctx';
import type { LaunchState } from './launch';

/**
 * 是否跑在软件光栅器上（SwiftShader / llvmpipe / softpipe）。
 *
 * 高度场光线追踪阴影是每像素 6 次纹理取样的填充率型效果：真实 GPU 可以忽略不计，
 * 但软件光栅器在 1280×760 上会被拖慢到影响帧预算。auto 档据此自动关闭，
 * `?rt=on` 仍可强制开启（对照 / 截图）。
 */
function isSoftwareRenderer(renderer: unknown): boolean {
  try {
    // WebGPU 实验轨道没有 WebGL 上下文：按「未知 / 软件」保守处理，太阳阴影默认关闭
    const gl = (renderer as { getContext?: () => WebGLRenderingContext | WebGL2RenderingContext }).getContext?.();
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
  } catch {
    return false;
  }
}

export interface WorldParts {
  registry: BlockRegistry;
  generator: DefaultGenerator;
  world: World;
  journey: PlanetJourney;
  chunks: ChunkManager;
  sky: Sky;
  /** 按方块名解析 id（创造栏初始化等） */
  idOf: (n: string) => number;
  /** 首屏预载圈数：移动端 2 圈、桌面 3 圈 */
  startupRadius: number;
}

export function buildWorld(ctx: BootstrapCtx, base: BaseParts, launch: LaunchState): WorldParts {
  const { engine, services, settings } = ctx;
  const { atlas, isMobile, perfProfile } = base;
  const { seed, worldType, terrainMode, worldDescriptor, saved, packedLighting, generatorVersion } = launch;
  const qs = new URLSearchParams(location.search);

  const registry = new BlockRegistry();
  registerBuiltinBlocks(registry);
  // P5-13：内置段之后末位追加雪层层级变体（id 381..387），不改动内置账本与 mod 起点。
  registerSnowLayerVariants(registry);

  // 必须把 launch 解析出的生成器版本传给地形层：HUD 显示版本号只是展示层，
  // 真正决定旧档新区块走哪套算法的是 DefaultGenerator 的 generatorVersion 选项。
  // 漏传会让 classic-v3-islands 旧档读档后退回稳定版本，新区块不再用岛屿剖面。
  const generator = new DefaultGenerator(seed, registry, {
    worldType,
    terrainMode,
    densityTerrain: terrainMode === 'density',
    planet: worldDescriptor,
    generatorVersion: generatorVersion.id,
  });
  const world = new World(registry, generator, services.events, services.extensions, worldDescriptor);
  const journey = new PlanetJourney(world.planet, saved?.journey);
  // 联机（v1.6.0-beta.3）经 TOKENS.World 取用世界实例：宿主侧挂 editHook 广播本机编辑，
  // 访客侧用 applyRemoteEdit 回放。核心本身不感知联机是否存在。
  services.container.provide(TOKENS.World, world);
  // 存档 v3 两阶段解析 · 阶段一：这里只暂存 palette + 索引，不解析方块名——
  // 插件方块要等 plugins.enable 之后才进 registry，现在解析必然全落空。
  if (saved) world.stageEdits(saved.palette, saved.edits);

  // 调试/基准开关：?mesher=main 强制同步路径，?greedy=0 关闭合并，?workers=N 覆盖 Worker 池大小
  const workersParam = qs.get('workers');
  const genWorkersParam = qs.get('genWorkers');
  const maxChunksParam = qs.get('maxChunks');
  const chunks = new ChunkManager(world, engine.scene, atlas, services.events, settings.renderDistance, {
    forceMainThread: qs.get('mesher') === 'main',
    greedy: qs.get('greedy') !== '0',
    // 实验对照：?emerge=0 保留 v1.5.1 的独立 emissive 通道（默认并入不透明通道）
    mergeEmissive: qs.get('emerge') !== '0',
    packedLighting,
    mobile: isMobile,
    workers: workersParam != null ? Number(workersParam) : undefined,
    // 地形生成池：URL ?genWorkers=N 优先，其次看设置页 genThreads（0 = 不启用，主线程同步）
    genWorkers:
      genWorkersParam != null
        ? Number(genWorkersParam)
        : settings.genThreads === 'auto'
          ? undefined
          : settings.genThreads,
    maxChunks: maxChunksParam != null ? Number(maxChunksParam) : perfProfile === 'off' ? 512 : undefined,
    retentionMargin: perfProfile === 'off' ? 8 : undefined,
    minResidencySec: perfProfile === 'off' ? 10 : undefined,
    applyBudgetMs: perfProfile === 'off' ? 0 : undefined,
    transparentSortIntervalSec: perfProfile === 'off' ? 0.1 : undefined,
    // 高度场光线追踪太阳阴影：auto 时桌面开、移动端与软件光栅器关，?rt=on|off 强制覆盖
    sunShadows:
      launch.sunShadows === 'off'
        ? false
        : launch.sunShadows === 'on'
          ? true
          : !isMobile && !isSoftwareRenderer(engine.renderer),
    camera: engine.camera,
  });
  // 开发者设置：网格化线程（URL 调试参数优先，其次才看设置页）
  if (workersParam == null && qs.get('mesher') !== 'main') {
    if (settings.mesherThreads === 'main') chunks.setWorkerPoolSize(0);
    else if (settings.mesherThreads !== 'auto') chunks.setWorkerPoolSize(settings.mesherThreads);
  }
  if (!qs.has('greedy')) chunks.greedy = settings.greedy;
  chunks.setGenThreads(settings.genThreads);

  const sky = new Sky(engine.scene, engine.camera, () => chunks.renderDistance, services.events, isMobile);
  // 实验对照：?atmos=legacy 回到改造前的天穹 / 光照曲线（默认走关键帧大气模型）
  sky.refined = qs.get('atmos') !== 'legacy';
  if (saved) sky.dayTime = saved.dayTime ?? 0.32;

  const idOf = (n: string) => registry.byNameGet(n)!.id;

  return {
    registry,
    generator,
    world,
    journey,
    chunks,
    sky,
    idOf,
    startupRadius: isMobile ? 2 : 3,
  };
}
