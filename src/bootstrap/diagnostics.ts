/**
 * 运行时诊断：只读快照（CraftAPI / F3 共用）与 F3 文本渲染。
 *
 * 全量扫描（遍历区块、序列化生态、远景 LOD 采样）很贵，因此这里对诊断结果、
 * 植物统计、远景轮廓分别做 1s 缓存——F3 每 0.2s 刷一次也不会把主线程压满。
 */

import type { Engine } from '../core/engine';
import type { Options } from '../core/options';
import type { GameMode } from '../core/types';
import { RELEASE, VERSION } from '../core/version';
import { type DiagnosticReport, type DiagnosticSnapshot, DiagnosticsRunner } from '../diagnostics/RuntimeDiagnostics';
import type { EntityManager } from '../entity/entity';
import type { QualityGovernor } from '../gfx/qualityGovernor';
import type { Sky } from '../gfx/sky';
import type { Input } from '../input/input';
import type { PhotoMode } from '../photo/PhotoMode';
import type { Player } from '../player/player';
import type { SurvivalState } from '../player/survival';
import { MAX_HEALTH, MAX_HUNGER } from '../player/survival';
import type { LogStats } from '../services/logging/LogService';
import type { WasmRuntime } from '../wasm/runtime';
import type { BlockRegistry } from '../world/blocks';
import type { Botany } from '../world/botany';
import type { ChunkManager } from '../world/chunkManager';
import type { ColdWaveSystem } from '../world/coldWave';
import { DISTANT_LOD_PRESETS, sampleDistantProfile } from '../world/distantLod';
import { seasonAt } from '../world/ecology';
import type { FireSystem } from '../world/fire';
import { tsunamiProgressFor, volcanoPhaseFor } from '../world/geoHazards';
import type { GeologySystem } from '../world/geology';
import type { WeatherSystem } from '../world/weatherSystem';
import type { WindSystem } from '../world/wind';
import type { World } from '../world/world';
import type { SystemParts } from './systems';

export interface DiagnosticsDeps {
  engine: Engine;
  input: Input;
  settings: Options;
  registry: BlockRegistry;
  world: World;
  chunks: ChunkManager;
  sky: Sky;
  player: Player;
  survival: SurvivalState;
  entities: EntityManager;
  fire: FireSystem;
  weather: WeatherSystem;
  coldWave: ColdWaveSystem;
  geology: GeologySystem;
  wind: WindSystem;
  botany: Botany;
  wasm: WasmRuntime;
  qualityGovernor: QualityGovernor;
  systems: SystemParts;
  services: {
    events: { stats: () => { subscribers: number; channels: unknown[]; emitted: Record<string, number> } };
    plugins: { list: () => { manifest: { id: string; dependencies?: string[] }; state: string }[] };
    perf: {
      stats: () => { frames: number; systems: number; frameAvg: number; frameP95: number };
      format: (n: number) => string;
    };
    scheduler: {
      stats: () => { slots: { errors: number }[]; budgetMs: number; frame: number; skippedBudget: number };
      budget: number;
    };
    /** 观测层错误库（可选，旧装配不传时跳过快照中的错误字段） */
    errors?: {
      summary: () => { unique: number; total: number; lastMessage?: string };
    };
    /** 统一日志服务（可选，旧装配不传时跳过 F3 日志统计行） */
    log?: {
      stats: () => LogStats;
      minLevel?: () => string;
    };
  };
  seed: number;
  generatorVersionText: string;
  generatorVersionId: string;
  generatorVersionStable: boolean;
  generatorVersionFamily: string;
  worldType: string;
  terrainMode: string;
  texturePackName: () => string;
  getMode: () => string;
  isMobile: boolean;
  getGameMode: () => GameMode;
  photo: () => PhotoMode | null;
  saveState: () => { dirty: boolean; lastOkAt: number };
}

export interface DiagnosticsBundle {
  runner: DiagnosticsRunner;
  api: { run: () => DiagnosticReport; last: () => DiagnosticReport | null };
  debugText: () => string;
  snapshot: () => DiagnosticSnapshot | null;
}

export function createDiagnostics(deps: DiagnosticsDeps): DiagnosticsBundle {
  const {
    engine,
    input,
    settings,
    registry,
    world,
    chunks,
    sky,
    player,
    survival,
    entities,
    fire,
    weather,
    coldWave,
    geology,
    wind,
    botany,
    wasm,
    qualityGovernor,
    systems,
    services,
    seed,
  } = deps;
  const { events, plugins, perf, scheduler, errors, log } = services;

  const collect = (): DiagnosticSnapshot => {
    const mode = deps.getMode();
    const pcx = Math.floor(player.pos.x / 16);
    const pcz = Math.floor(player.pos.z / 16);
    const margin = chunks.renderDistance + 1;
    let generated = 0;
    let unlitChunks = 0;
    let missingMeshes = 0;
    for (const chunk of world.chunks.values()) {
      if (!chunk.generated) continue;
      generated++;
      if (!chunk.lit) unlitChunks++;
      if (
        Math.abs(world.planet.chunkDelta(pcx, chunk.cx)) > margin ||
        Math.abs(world.planet.chunkDelta(pcz, chunk.cz)) > margin
      )
        continue;
      if (!chunks.hasMesh(chunk.cx, chunk.cz) && !chunks.hasInFlight(chunk.cx, chunk.cz)) {
        missingMeshes++;
      }
    }
    const ev = events.stats();
    const saveState = deps.saveState();
    return {
      version: VERSION,
      mode: mode as DiagnosticSnapshot['mode'],
      gameMode: survival.mode,
      player: {
        x: player.pos.x,
        y: player.pos.y,
        z: player.pos.z,
        fallDistance: player.fallDistance,
      },
      input: { enabled: input.enabled, pressedKeys: input.pressedKeys },
      chunks: {
        loading: chunks.isLoading,
        mesherMode: chunks.mesherMode,
        workerCount: chunks.workerCount,
        renderDistance: chunks.renderDistance,
        generated,
        meshed: chunks.meshCount,
        dirty: world.dirty.size,
        inFlight: chunks.inFlightCount,
        configReady: chunks.configReady,
        configRevision: chunks.configRevisionValue,
        missingMeshes,
        unlitChunks,
        meshQuads: chunks.meshStats.quads,
        meshChunks: chunks.meshStats.chunks,
        resident: chunks.residentCount,
        maxResident: chunks.maxResident,
        regenerations: world.regeneratedCount,
      },
      plugins: plugins.list().map((p) => ({
        id: p.manifest.id,
        state: p.state,
        dependencies: p.manifest.dependencies ?? [],
      })),
      wasm: (() => {
        const ws = wasm.stats();
        return {
          status: ws.status,
          abi: ws.abi,
          fallbackCount: ws.fallbacks,
          selfCheckMismatches: ws.selfCheckMismatches,
          backend: ws.backend,
          benchJsMs: ws.benchJsMs,
          benchWasmMs: ws.benchWasmMs,
        };
      })(),
      events: {
        subscribers: ev.subscribers,
        channels: ev.channels.length,
        emitted: Object.values(ev.emitted).reduce((a, b) => a + b, 0),
      },
      survival: {
        health: survival.health,
        hunger: survival.hunger,
        breath: survival.breath,
        dead: survival.dead,
      },
      entities: entities.entities.length,
      weather: {
        kind: weather.current.kind,
        form: weather.current.form,
        intensity: weather.current.intensity,
        darkness: weather.current.darkness,
        // 从实际写入值反推因子，真正验证两处都没有漏乘天气
        chunkDarkness: chunks.lightUniform.value / Math.max(1e-6, sky.lightBase),
        entityDarkness: sky.sunLight.intensity / Math.max(1e-6, sky.sunIntensityBase),
        flash: weather.current.flash,
        rainLevel: weather.current.form === 'rain' ? weather.current.intensity : 0,
      },
      coldWave: {
        phase: coldWave.current.phase,
        intensity: systems.coldWaveIntensity(),
        cycle: coldWave.current.cycle,
      },
      plant: (() => {
        const stats = botany.stats(player.pos.x, player.pos.z);
        let invalidEnergy = 0;
        for (const entry of botany.serializeEcology().plants) {
          if (!Number.isFinite(entry[4]) || entry[4] < 0 || entry[4] > 100) invalidEnergy++;
        }
        return { tracked: stats.tracked, avgEnergy: stats.avgEnergy, invalidEnergy };
      })(),
      photo: {
        active: deps.photo()?.active ?? false,
        cameraOwner: engine.cameraOwner,
        fov: engine.camera.fov,
      },
      save: { dirty: saveState.dirty, lastOkAt: saveState.lastOkAt },
      ...(errors
        ? (() => {
            const sum = errors.summary();
            return {
              errors: {
                unique: sum.unique,
                total: sum.total,
                ...(sum.lastMessage !== undefined ? { lastMessage: sum.lastMessage } : {}),
              },
            };
          })()
        : {}),
      perf: (() => {
        const stats = perf.stats();
        const sched = scheduler.stats();
        let errors = 0;
        for (const slot of sched.slots) errors += slot.errors;
        return {
          frames: stats.frames,
          systems: stats.systems,
          frameAvgMs: stats.frameAvg,
          frameP95Ms: stats.frameP95,
          budgetMs: sched.budgetMs,
          schedulerFrames: sched.frame,
          skippedBudget: sched.skippedBudget,
          errors,
        };
      })(),
    };
  };

  const runner = new DiagnosticsRunner(collect);

  // F3 每 0.2s 刷新一次，但诊断要遍历全部区块、植物统计要序列化生态；
  // 两者按 1s 缓存，面板显示滞后最多 1s，换掉每秒 5 次全量扫描。
  let diagCacheAt = -1e9;
  let diagCache: DiagnosticReport | null = null;
  const cachedDiagnostics = (): DiagnosticReport => {
    const now = performance.now();
    if (!diagCache || now - diagCacheAt > 1000) {
      diagCache = runner.run();
      diagCacheAt = now;
    }
    return diagCache;
  };

  let plantStatsCache: ReturnType<Botany['stats']> | null = null;
  let plantStatsAt = -1e9;
  let distantCache: ReturnType<typeof sampleDistantProfile> | null = null;
  let distantAt = -1e9;

  const debugText = (): string => {
    const p = player.pos;
    const info = engine.renderer.info.render;
    const yawDeg = ((((player.yaw * 180) / Math.PI) % 360) + 360) % 360;
    const facing = ['北 (-Z)', '西 (-X)', '南 (+Z)', '东 (+X)'][Math.round(yawDeg / 90) % 4];
    const t = player.target;
    const targetStr = t ? `${registry.get(t.block).label} (${t.x}, ${t.y}, ${t.z})` : '无';
    const diag = cachedDiagnostics();
    const diagStr = diag.ok
      ? `正常（${diag.checked} 项）`
      : `${diag.errors} error / ${diag.warnings} warn${diag.issues[0] ? ` · ${diag.issues[0].id}` : ''}`;
    // 植物统计同理：1s 缓存，避免 F3 打开时每帧序列化全部植物
    let plants = plantStatsCache;
    if (!plants || performance.now() - plantStatsAt > 1000) {
      plants = botany.stats(p.x, p.z);
      plantStatsCache = plants;
      plantStatsAt = performance.now();
    }
    // 超视距远景 LOD 采样：1s 缓存，F3 打开时显示「遥远的地平线」轮廓统计
    let distant = distantCache;
    if (!distant || performance.now() - distantAt > 1000) {
      distant = sampleDistantProfile(world.generator, p.x, p.z, DISTANT_LOD_PRESETS.medium);
      distantCache = distant;
      distantAt = performance.now();
    }
    const qstats = qualityGovernor.stats();
    const errStats = errors?.summary();
    const logStats = log?.stats();
    return [
      `Minecraft TS ${RELEASE} (${VERSION}) · three.js r170`,
      `FPS: ${engine.fps}  DrawCalls: ${info.calls}  三角形: ${(info.triangles / 1000).toFixed(1)}k  分辨率: ${Math.round(engine.qualityScale * 100)}%` +
        (settings.quality === 'auto'
          ? `  动态: ${Math.round(qstats.scale * 100)}%/${qstats.effectiveTargetFps}fps 目标 (p75 ${qstats.p75.toFixed(1)}ms, 屏幕${qstats.displayHz || '?'}Hz)`
          : ''),
      `XYZ: ${p.x.toFixed(2)} / ${p.y.toFixed(2)} / ${p.z.toFixed(2)}` +
        (world.planet.enabled ? `  规范: ${world.planet.wrapBlock(p.x)}, ${world.planet.wrapBlock(p.z)}` : ''),
      `区块: ${world.planet.wrapChunk(Math.floor(p.x / 16))}, ${world.planet.wrapChunk(Math.floor(p.z / 16))}  朝向: ${facing}` +
        (world.planet.enabled ? `  纬度: ${(world.planet.latitude(p.z) * 90).toFixed(0)}°` : ''),
      `准星: ${targetStr}`,
      `已网格化区块: ${chunks.meshCount}  实体: ${entities.entities.length}  火焰: ${fire.trackedCount}`,
      `植物能量: ${plants.tracked} 株 / 开花 ${plants.charged} / 均值 ${plants.avgEnergy} / 土壤 ${plants.soilAvg}`,
      `季节: ${seasonAt(sky.dayCount)} / 天气: ${weather.current.kind} / 形态: ${weather.current.form} / 亮度: ${weather.current.darkness.toFixed(2)} / 第 ${sky.dayCount} 天`,
      `极寒: ${coldWave.current.phase} / 强度 ${Math.round(systems.coldWaveIntensity() * 100)}% / 第 ${coldWave.current.cycle + 1} 轮`,
      `地质: ${geology.current.phase} / ${geology.current.kind} / 应力 ${Math.round(geology.current.stress * 100)}% / 火山 ${volcanoPhaseFor(geology.current)} / 波前 ${Math.round(tsunamiProgressFor(geology.current) * 100)}% / 队列 ${systems.geoQueue.length} / 第 ${geology.current.cycle + 1} 轮`,
      `风: ${wind.current.dz === 1 ? '南' : wind.current.dz === -1 ? '北' : wind.current.dx === 1 ? '东' : '西'}  强度 ${wind.current.strength.toFixed(2)}  阵风 ${wind.current.gust.toFixed(2)}  蜜蜂 ${entities.entities.filter((e) => e.type.id === 'bee').length}`,
      `运行时诊断: ${diagStr}`,
      ...(errStats
        ? [
            `错误记录: ${errStats.unique} 条唯一 / 共 ${errStats.total} 次${errStats.lastMessage ? ` · ${errStats.lastMessage}` : ''}`,
          ]
        : []),
      ...(logStats
        ? [
            `日志: 缓冲 ${logStats.total} 条（累计写入 ${logStats.written}，淘汰 ${logStats.dropped}） · error ${logStats.byLevel.error} / warn ${logStats.byLevel.warn}${log?.minLevel ? ` · 阈值 ${log.minLevel()}` : ''}`,
          ]
        : []),
      `性能: ${perf.format(3)}${scheduler.budget > 0 ? ` · 软预算 ${scheduler.budget}ms` : ' · 软预算关'}`,
      `时间: ${sky.timeString()}  种子: ${seed}`,
      survival.isSurvival
        ? `模式: 生存  生命 ${Math.ceil(survival.health)}/${MAX_HEALTH}  饥饿 ${Math.ceil(survival.hunger)}/${MAX_HUNGER}  饱和度 ${Math.ceil(survival.saturation)}/${MAX_HUNGER}  温暖 ${Math.round(survival.warmth)}/100  背包 ${survival.inventory.size} 种`
        : `模式: 创造${player.fly ? '（飞行）' : ''}`,
      `渲染距离: ${chunks.renderDistance}${deps.isMobile ? '（移动端）' : ''}`,
      `远景: 最高脊 ${distant.maxRidge} 格 · 群系 ${distant.biomes.length} 种 · LOD ${distant.segments}×${distant.rings}`,
      `脱困次数: ${player.unstuckCount}  透明排序条目: ${chunks.transparentOrderCount}`,
      `地形生成器: ${deps.generatorVersionText} [${deps.generatorVersionId}] ${deps.generatorVersionStable ? '' : '(实验)'} · 族 ${deps.generatorVersionFamily}`,
      `实验: 地形 ${deps.worldType === 'flat' ? 'flat' : deps.terrainMode === 'density' ? 'density' : 'classic'} · 光照 ${chunks.lightingMode} (${chunks.vertexLightBytes} B/顶点) · 材质 ${deps.texturePackName()}`,
    ].join('\n');
  };

  return {
    runner,
    api: { run: () => runner.run(), last: () => runner.last },
    debugText,
    snapshot: () => runner.lastSnapshot,
  };
}
