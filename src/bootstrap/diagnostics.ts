/**
 * 运行时诊断快照收集（组装根 → RuntimeDiagnostics）。
 *
 * 只依赖结构化入参（不 import three / DOM / 业务模块），因此 Node 侧可以直接用假依赖
 * 回归「快照 → 检查项」这条链（test/boot-wiring.test.ts），保证检查项不会静默失效。
 *
 * 口径约定：
 * - `missingMeshes` 只统计**视距内**已生成却既无网格也无在途任务的区块（驻留余量里
 *   按设计不网格化的区块不算），否则静止状态下会恒为非 0；
 * - 光照通道的天气因子一律「由实际写入值反推」：方块光读 `lightUniform` 与昼夜基准的比值，
 *   实体光读天空实际消费的 `weatherFactor`，两者不一致即说明两套通道不同源。
 */

import type { GameMode } from '../core/types';
import { VERSION } from '../core/version';
import type { DiagnosticMode, DiagnosticSnapshot } from '../diagnostics/RuntimeDiagnostics';

export interface DiagnosticsDeps {
  mode: () => DiagnosticMode;
  gameMode: () => GameMode;
  player: { pos: { x: number; y: number; z: number }; fallDistance: number };
  input: { enabled: boolean; pressedKeys: string[] };
  world: {
    chunks: { values(): Iterable<{ cx: number; cz: number; generated: boolean; lit: boolean }> };
    generatedCount: number;
    regeneratedCount: number;
    dirty: { size: number };
  };
  chunks: {
    isLoading: boolean;
    mesherMode: 'worker' | 'main';
    workerCount: number;
    renderDistance: number;
    meshCount: number;
    inFlightCount: number;
    configReady: boolean;
    configRevisionValue: number;
    hasMesh(cx: number, cz: number): boolean;
    hasInFlight(cx: number, cz: number): boolean;
    residentCount: number;
    maxResident: number;
    meshStats: { quads: number; chunks: number };
  };
  /** 视距中心（区块坐标） */
  center: () => { cx: number; cz: number };
  plugins: () => { id: string; state: string; dependencies?: string[] }[];
  events: () => { subscribers: number; channels: string[]; emitted: Record<string, number> };
  survival: () => { health: number; hunger: number; breath: number; dead: boolean };
  entities: () => number;
  save: () => { dirty: boolean; lastOkAt: number };
  plant: () => { tracked: number; avgEnergy: number; invalidEnergy: number };
  photo: () => { active: boolean; cameraOwner: string | null; fov: number };
  weather: () => {
    kind: string;
    form: string;
    intensity: number;
    darkness: number;
    chunkDarkness: number;
    entityDarkness: number;
    flash: number;
    rainLevel: number;
  };
  coldWave: () => { phase: string; intensity: number; cycle: number };
  wasm: () => {
    status: string;
    abi: number;
    fallbackCount: number;
    selfCheckMismatches: number;
    backend?: 'js' | 'wasm' | 'pending';
    benchJsMs?: number;
    benchWasmMs?: number;
  };
  perf: () => {
    frames: number;
    systems: number;
    frameAvgMs: number;
    frameP95Ms: number;
    budgetMs: number;
    schedulerFrames: number;
    skippedBudget: number;
    errors: number;
  };
}

export function collectDiagnosticSnapshot(d: DiagnosticsDeps): DiagnosticSnapshot {
  const center = d.center();
  const radius = d.chunks.renderDistance;
  let missingMeshes = 0;
  let unlitChunks = 0;
  for (const chunk of d.world.chunks.values()) {
    if (!chunk.generated) continue;
    if (!chunk.lit) unlitChunks++;
    if (Math.abs(chunk.cx - center.cx) > radius || Math.abs(chunk.cz - center.cz) > radius) continue;
    if (!d.chunks.hasMesh(chunk.cx, chunk.cz) && !d.chunks.hasInFlight(chunk.cx, chunk.cz)) missingMeshes++;
  }

  const eventStats = d.events();
  const mesh = d.chunks.meshStats;

  return {
    version: VERSION,
    mode: d.mode(),
    gameMode: d.gameMode(),
    player: {
      x: d.player.pos.x,
      y: d.player.pos.y,
      z: d.player.pos.z,
      fallDistance: d.player.fallDistance,
    },
    input: { enabled: d.input.enabled, pressedKeys: [...d.input.pressedKeys] },
    chunks: {
      loading: d.chunks.isLoading,
      mesherMode: d.chunks.mesherMode,
      workerCount: d.chunks.workerCount,
      renderDistance: radius,
      generated: d.world.generatedCount,
      meshed: d.chunks.meshCount,
      dirty: d.world.dirty.size,
      inFlight: d.chunks.inFlightCount,
      configReady: d.chunks.configReady,
      configRevision: d.chunks.configRevisionValue,
      missingMeshes,
      unlitChunks,
      meshQuads: mesh.quads,
      meshChunks: mesh.chunks,
      resident: d.chunks.residentCount,
      maxResident: d.chunks.maxResident,
      regenerations: d.world.regeneratedCount,
    },
    plugins: d.plugins(),
    events: {
      subscribers: eventStats.subscribers,
      channels: eventStats.channels.length,
      emitted: Object.values(eventStats.emitted).reduce((sum, n) => sum + n, 0),
    },
    survival: d.survival(),
    entities: d.entities(),
    save: d.save(),
    plant: d.plant(),
    photo: d.photo(),
    weather: d.weather(),
    coldWave: d.coldWave(),
    wasm: d.wasm(),
    perf: d.perf(),
  };
}
