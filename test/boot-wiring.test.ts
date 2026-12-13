/**
 * 组装根接线回归（Node 侧）。
 *
 * 背景：bootstrap 拆分后留下一批「永不触发」的占位（假 CraftAPI / null JEI / 恒 OK 诊断 /
 * 空桩 HUD 回调 / 未调用的 frame.ts），Node 侧测试全绿而实际功能静默失效。本文件把
 * 「接线必须闭合」钉成三条可执行断言：
 *
 * 1. 静态门禁自检：`scripts/check-boot-stubs.mjs` 对真实源码零问题，对每类合成坏样本都能报出来；
 * 2. `buildApi` 造出的 CraftAPI 每一项都落到真实依赖（不再有 noop 假值）；
 * 3. 诊断快照收集器产出的快照能通过 `runRuntimeDiagnostics`，并能抓住注入的故障。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { scanBootStubs } from '../scripts/check-boot-stubs.mjs';
import { type APIDeps, createCraftAPI } from '../src/api/CraftAPI';
import { buildApi } from '../src/bootstrap/api';
import { collectDiagnosticSnapshot, type DiagnosticsDeps } from '../src/bootstrap/diagnostics';
import { runRuntimeDiagnostics } from '../src/diagnostics/RuntimeDiagnostics';
import { builtinPlugins } from '../src/plugins/builtin';
import { modPlugins } from '../src/plugins/generated';
import { TOKENS } from '../src/services';
import { EventService } from '../src/services/events/EventService';
import { PluginService } from '../src/services/plugins/PluginService';
import { ServiceContainer } from '../src/services/ServiceContainer';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

function realSources() {
  const bootstrap: Record<string, string> = {};
  for (const f of fs.readdirSync(path.join(root, 'src/bootstrap'))) {
    if (f.endsWith('.ts')) bootstrap[`src/bootstrap/${f}`] = read(`src/bootstrap/${f}`);
  }
  return {
    main: read('src/main.ts'),
    wire: read('src/bootstrap/wire.ts'),
    ui: read('src/bootstrap/ui.ts'),
    frame: read('src/bootstrap/frame.ts'),
    api: read('src/bootstrap/api.ts'),
    bootstrap,
  };
}

describe('boot 静态门禁', () => {
  it('真实源码零占位断链', () => {
    expect(scanBootStubs(realSources())).toEqual([]);
  });

  it('每类坏样本都能被报出来', () => {
    const base = realSources();
    const cases: { name: string; mutate: () => ReturnType<typeof realSources>; expect: RegExp }[] = [
      {
        name: '占位标记',
        mutate: () => ({ ...base, main: `${base.main}\n// 下一版补全\n` }),
        expect: /下一版/,
      },
      {
        name: '手写调度注册',
        mutate: () => ({ ...base, main: `${base.main}\nscheduler.add({ name: 'x' });\n` }),
        expect: /不得手写 scheduler\.add/,
      },
      {
        name: 'HUD 选项漏接',
        mutate: () => ({ ...base, wire: base.wire.replace('onResetOptions:', 'onResetOptionsX:') }),
        expect: /onResetOptions/,
      },
      {
        name: '帧系统缺闭包',
        mutate: () => ({ ...base, main: base.main.replace('    edges: () => processEdges(),\n', '') }),
        expect: /edges/,
      },
      {
        name: 'JEI 未实例化',
        mutate: () => {
          const ui = `${base.ui}\nconst jeiPanel2: JeiPanel | null = null;\n`;
          return { ...base, ui, bootstrap: { ...base.bootstrap, 'src/bootstrap/ui.ts': ui } };
        },
        expect: /JEI 面板未实例化/,
      },
      {
        name: '假诊断快照',
        mutate: () => ({ ...base, main: `${base.main}\nconst fake = { ok: true, checked: 0 };\n` }),
        expect: /恒 OK 的假诊断快照/,
      },
      {
        name: '门面未走 createCraftAPI',
        mutate: () => ({ ...base, api: base.api.replace('createCraftAPI(', 'createFakeAPI(') }),
        expect: /createCraftAPI/,
      },
      {
        name: '接线层自带 noop',
        mutate: () => ({ ...base, wire: `${base.wire}\nconst noop = () => {};\n` }),
        expect: /wire\.ts 不得定义占位 noop/,
      },
    ];
    for (const c of cases) {
      const problems = scanBootStubs(c.mutate());
      expect(problems.length, `${c.name} 应被报出`).toBeGreaterThan(0);
      expect(problems.join('\n'), c.name).toMatch(c.expect);
    }
  });
});

describe('CraftAPI 门面', () => {
  function build() {
    const onBlockRegistered = vi.fn();
    const rebuildContentIndex = vi.fn();
    const report = { ok: true, checked: 1, errors: 0, warnings: 0, issues: [], durationMs: 0 };
    const registry = { register: vi.fn((input: unknown) => ({ ...(input as object), id: 900 })) };
    const atlas = { hasTile: () => true, registerTile: vi.fn() };
    const world = { setBlock: vi.fn(() => true), generator: { seed: 7 } };
    const player = { teleport: vi.fn(), pos: { x: 1, y: 2, z: 3 } };
    const sky = { dayTime: 0.25, dayLength: 600, timeString: () => '06:00' };
    const botany = { registerRule: vi.fn(), registerTrait: vi.fn(), unregisterTrait: vi.fn() };
    const settingsApi = {
      renderDistance: vi.fn(),
      importOptions: vi.fn(() => 3),
      exportOptions: vi.fn(() => '{}'),
    };
    const saveData = { seed: 7 };
    const saveParts = {
      collectSave: vi.fn(() => saveData),
      applySaveData: vi.fn(async () => {}),
      getProvider: vi.fn(() => 'provider-a'),
      setProvider: vi.fn(),
    };
    const state = { respawn: vi.fn(), applyMode: vi.fn(), igniteTnt: vi.fn() };
    const api = buildApi(
      { services: { events: { on: vi.fn(), emit: vi.fn() }, plugins: {}, extensions: {} } } as never,
      {
        engine: {},
        atlas,
        sound: {},
        input: { getBinding: vi.fn(() => 'KeyW'), setBinding: vi.fn(), resetBindings: vi.fn(), gamepadConnected: true },
        wasm: { getState: () => 'disabled' },
      } as never,
      { registry, world, sky, chunks: {} } as never,
      { survival: { mode: 'survival', isSurvival: true, health: 20 } } as never,
      { entities: { registerType: vi.fn() }, player } as never,
      { botany } as never,
      {} as never,
      saveParts as never,
      {
        state,
        settingsApi,
        diagnostics: { run: () => report, last: () => report },
        photo: { active: false },
        onBlockRegistered,
        rebuildContentIndex,
        getSaveProvider: saveParts.getProvider,
        setSaveProvider: saveParts.setProvider,
      } as never,
    );
    return {
      api,
      atlas,
      world,
      player,
      botany,
      registry,
      settingsApi,
      saveParts,
      state,
      onBlockRegistered,
      rebuildContentIndex,
      report,
    };
  }

  it('world / player / tnt / botany / settings / save 全部落到真实依赖', () => {
    const t = build();
    expect(t.api.world.setBlock(1, 2, 3, 7)).toBe(true);
    expect(t.world.setBlock).toHaveBeenCalledWith(1, 2, 3, 7);
    expect(t.api.world.seed()).toBe(7);
    t.api.player.teleport(4, 5, 6);
    expect(t.player.teleport).toHaveBeenCalledWith(4, 5, 6);
    t.api.tnt.ignite(1, 1, 1);
    expect(t.state.igniteTnt).toHaveBeenCalledWith(1, 1, 1);
    t.api.botany.registerRule({ id: 'r' } as never);
    expect(t.botany.registerRule).toHaveBeenCalled();
    expect(t.api.settings.importOptions('{"fov":80}')).toBe(3);
    expect(t.settingsApi.importOptions).toHaveBeenCalledWith('{"fov":80}');
    t.api.settings.renderDistance(6);
    expect(t.settingsApi.renderDistance).toHaveBeenCalledWith(6);
    expect(t.api.save.export()).toEqual({ seed: 7 });
    expect(t.api.save.setProvider('p' as never)).toBeUndefined();
    expect(t.saveParts.setProvider).toHaveBeenCalledWith('p');
    expect(t.api.survival.setMode('creative')).toBeUndefined();
    expect(t.state.applyMode).toHaveBeenCalledWith('creative');
  });

  it('注册事务触发 Worker 配置重建与内容索引重建', () => {
    const t = build();
    t.api.registerTile('t', (() => {}) as never);
    expect(t.atlas.registerTile).toHaveBeenCalled();
    expect(t.onBlockRegistered).toHaveBeenCalledTimes(1);
    t.api.batch(() => {
      t.api.registerTile('u', (() => {}) as never);
      t.api.registerTile('v', (() => {}) as never);
      expect(t.onBlockRegistered).toHaveBeenCalledTimes(1);
    });
    expect(t.onBlockRegistered).toHaveBeenCalledTimes(2);
    t.api.registerRecipe({ id: 'r', result: { material: 'x', count: 1 }, shapeless: ['x'] } as never);
    expect(t.rebuildContentIndex).toHaveBeenCalled();
  });

  it('诊断门面返回真实报告而非恒 OK 假值', () => {
    const t = build();
    expect(t.api.diagnostics.run()).toBe(t.report);
    expect(t.api.diagnostics.last()).toBe(t.report);
  });
});

describe('内置插件在真实门面上启用', () => {
  it('全部 enabled，且纹理 / 方块 / 植物特性与规则真的进了注册表', async () => {
    // 宿主能力（BuiltinDeps / 联机 / 日志）只验证接线，不验证插件行为：一律吸收调用
    const sink: any = new Proxy(function () {} as any, {
      get: (_t, prop) => (prop === 'then' ? undefined : sink),
      apply: () => undefined,
    });
    const events = new EventService();
    const container = new ServiceContainer();
    container.provide(TOKENS.BuiltinDeps, sink);
    container.provide(TOKENS.NetRegistry, sink);
    container.provide(TOKENS.Log, sink);

    const registry = new BlockRegistry();
    registerBuiltinBlocks(registry);
    const tiles = new Set<string>();
    const plants: string[] = [];
    const rules: string[] = [];
    const api = createCraftAPI({
      events,
      plugins: {},
      registry,
      atlas: {
        hasTile: (n: string) => tiles.has(n),
        registerTile: (n: string) => {
          tiles.add(n);
        },
      },
      world: {
        generator: { seed: 7 },
        getBlock: () => 0,
        setBlock: () => true,
        setBlockGeneratedWithLight: () => true,
        surfaceHeight: () => 40,
      },
      botany: {
        registerTrait: (name: string) => {
          plants.push(name);
        },
        unregisterTrait: () => {},
        registerRule: (rule: { id: string }) => {
          rules.push(rule.id);
        },
        unregisterRules: () => 0,
        listRules: () => [],
      },
      extensions: {},
      wasm: { getState: () => 'disabled', stats: () => ({}) },
      onBlockRegistered: () => {},
      rebuildContentIndex: () => {},
    } as unknown as APIDeps);

    const plugins = new PluginService(events, container, () => api);
    for (const def of builtinPlugins) plugins.registerBuiltin(def);
    await Promise.all(builtinPlugins.map((p) => plugins.enable(p.manifest.id)));

    const states = Object.fromEntries(plugins.list().map((r) => [r.manifest.id, r.state]));
    expect(states['core:botany-expansion']).toBe('enabled');
    expect(states['core:sway-plants']).toBe('enabled');
    expect(states['core:wasm-monitor']).toBe('enabled');
    expect(states['core:logs']).toBe('enabled');
    // 任何失败都不得是权限问题（core:multiplayer 在无 DOM 的 Node 下必然失败，属环境限制）
    for (const r of plugins.list()) expect(r.error ?? '', r.manifest.id).not.toMatch(/权限/);
    // 门面接通后，插件内容注册必须真的落地（此前 ctx.api 是 noop，这些调用全部静默失效）
    expect(tiles.has('sway_reed')).toBe(true);
    expect(registry.byNameGet('sway_reed')).toBeDefined();
    expect(plants).toContain('sway_reed');
    expect(rules.length).toBeGreaterThan(0);
  });

  it('数据 mod 经公开 register（权限裁剪）启用成功，方块 / 配方落地', async () => {
    const sink: any = new Proxy(function () {} as any, {
      get: (_t, prop) => (prop === 'then' ? undefined : sink),
      apply: () => undefined,
    });
    const events = new EventService();
    const container = new ServiceContainer();
    container.provide(TOKENS.BuiltinDeps, sink);
    container.provide(TOKENS.NetRegistry, sink);
    container.provide(TOKENS.Log, sink);
    const registry = new BlockRegistry();
    registerBuiltinBlocks(registry);
    const tiles = new Set<string>();
    const api = createCraftAPI({
      events,
      plugins: {},
      registry,
      atlas: {
        hasTile: (n: string) => tiles.has(n),
        registerTile: (n: string) => {
          tiles.add(n);
        },
      },
      world: { generator: { seed: 7 }, getBlock: () => 0, surfaceHeight: () => 40 },
      extensions: {},
      wasm: { getState: () => 'disabled', stats: () => ({}) },
      onBlockRegistered: () => {},
      rebuildContentIndex: () => {},
    } as unknown as APIDeps);
    const plugins = new PluginService(events, container, () => api);
    for (const def of modPlugins) plugins.register(def);
    await Promise.all(modPlugins.map((p) => plugins.enable(p.manifest.id)));

    const states = Object.fromEntries(plugins.list().map((r) => [r.manifest.id, r.state]));
    expect(states).toEqual(Object.fromEntries(modPlugins.map((p) => [p.manifest.id, 'enabled'])));
    expect(registry.byNameGet('demo:ruby_block')).toBeDefined();
    expect(tiles.has('demo:ruby_block')).toBe(true);
  });
});

describe('诊断快照收集器', () => {
  function deps(over: Partial<DiagnosticsDeps> = {}): DiagnosticsDeps {
    return {
      mode: () => 'playing',
      gameMode: () => 'survival',
      player: { pos: { x: 0, y: 64, z: 0 }, fallDistance: 0 },
      input: { enabled: true, pressedKeys: [] },
      world: {
        chunks: { values: () => [{ cx: 0, cz: 0, generated: true, lit: true }] },
        generatedCount: 1,
        regeneratedCount: 0,
        dirty: { size: 0 },
      },
      chunks: {
        isLoading: false,
        mesherMode: 'worker',
        workerCount: 2,
        renderDistance: 4,
        meshCount: 1,
        inFlightCount: 0,
        configReady: true,
        configRevisionValue: 1,
        hasMesh: () => true,
        hasInFlight: () => false,
        residentCount: 1,
        maxResident: 64,
        meshStats: { quads: 1200, chunks: 1 },
      },
      center: () => ({ cx: 0, cz: 0 }),
      plugins: () => [{ id: 'demo', state: 'enabled' }],
      events: () => ({ subscribers: 3, channels: ['game'], emitted: { 'game:start': 2, 'block:break': 5 } }),
      survival: () => ({ health: 20, hunger: 20, breath: 15, dead: false }),
      entities: () => 2,
      save: () => ({ dirty: false, lastOkAt: 0 }),
      plant: () => ({ tracked: 0, avgEnergy: 0, invalidEnergy: 0 }),
      photo: () => ({ active: false, cameraOwner: 'player', fov: 72 }),
      weather: () => ({
        kind: 'clear',
        form: 'none',
        intensity: 0,
        darkness: 1,
        chunkDarkness: 1,
        entityDarkness: 1,
        flash: 0,
        rainLevel: 0,
      }),
      coldWave: () => ({ phase: 'calm', intensity: 0, cycle: 0 }),
      wasm: () => ({
        status: 'disabled',
        abi: 0,
        fallbackCount: 0,
        selfCheckMismatches: 0,
        backend: 'js',
        benchJsMs: 0,
        benchWasmMs: 0,
      }),
      perf: () => ({
        frames: 10,
        systems: 5,
        frameAvgMs: 16,
        frameP95Ms: 17,
        budgetMs: 8,
        schedulerFrames: 10,
        skippedBudget: 0,
        errors: 0,
      }),
      ...over,
    };
  }

  it('健康快照通过全部检查项', () => {
    const report = runRuntimeDiagnostics(collectDiagnosticSnapshot(deps()));
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('事件统计按通道数与累计发射数折算', () => {
    const snap = collectDiagnosticSnapshot(deps());
    expect(snap.events).toEqual({ subscribers: 3, channels: 1, emitted: 7 });
  });

  it('视距内缺网格 / 未初始化光照会被抓住，视距外与在途任务不算', () => {
    const missing = collectDiagnosticSnapshot(deps({ chunks: { ...deps().chunks, hasMesh: () => false } }));
    expect(missing.chunks.missingMeshes).toBe(1);
    expect(runRuntimeDiagnostics(missing).issues.map((i) => i.id)).toContain('chunks.missingMesh');

    const inFlight = collectDiagnosticSnapshot(
      deps({ chunks: { ...deps().chunks, hasMesh: () => false, hasInFlight: () => true } }),
    );
    expect(inFlight.chunks.missingMeshes).toBe(0);

    const outOfRange = collectDiagnosticSnapshot(
      deps({
        world: {
          chunks: { values: () => [{ cx: 40, cz: 40, generated: true, lit: true }] },
          generatedCount: 1,
          regeneratedCount: 0,
          dirty: { size: 0 },
        },
        chunks: { ...deps().chunks, hasMesh: () => false },
      }),
    );
    expect(outOfRange.chunks.missingMeshes).toBe(0);

    const unlit = collectDiagnosticSnapshot(
      deps({
        world: {
          chunks: { values: () => [{ cx: 0, cz: 0, generated: true, lit: false }] },
          generatedCount: 1,
          regeneratedCount: 0,
          dirty: { size: 0 },
        },
      }),
    );
    expect(unlit.chunks.unlitChunks).toBe(1);
    expect(runRuntimeDiagnostics(unlit).issues.map((i) => i.id)).toContain('chunks.unlit');
  });

  it('植物能量越界 / 两套光照通道不同源 / 调度器吞错会被抓住', () => {
    const plant = runRuntimeDiagnostics(
      collectDiagnosticSnapshot(deps({ plant: () => ({ tracked: 1, avgEnergy: 0, invalidEnergy: 2 }) })),
    );
    expect(plant.issues.map((i) => i.id)).toContain('plant.energy');

    const channels = runRuntimeDiagnostics(
      collectDiagnosticSnapshot(
        deps({
          weather: () => ({
            kind: 'rain',
            form: 'rain',
            intensity: 0.6,
            darkness: 0.72,
            chunkDarkness: 0.72,
            entityDarkness: 0.9,
            flash: 0,
            rainLevel: 0.6,
          }),
        }),
      ),
    );
    expect(channels.issues.map((i) => i.id)).toContain('weather.channels');

    const errors = runRuntimeDiagnostics(
      collectDiagnosticSnapshot(deps({ perf: () => ({ ...deps().perf(), errors: 3 }) })),
    );
    expect(errors.issues.map((i) => i.id)).toContain('perf.systemErrors');
  });
});
