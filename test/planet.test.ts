import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { describe, it } from 'vitest';
import { type APIDeps, createCraftAPI } from '../src/api/CraftAPI';
import { CHUNK_SIZE, sectionKey } from '../src/core/types';
import { normalizeSave } from '../src/save/save';
import { EventService } from '../src/services/events';
import type { HUDOptions } from '../src/ui/hud';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { DefaultGenerator } from '../src/world/generator';
import { Noise } from '../src/world/noise';
import { PLANET_SIZE_PRESETS, PlanetJourney, PlanetTopology } from '../src/world/planet';
import { World } from '../src/world/world';

const makeRegistry = () => {
  const registry = new BlockRegistry();
  registerBuiltinBlocks(registry);
  return registry;
};

const makePlanetWorld = (size = 13_440) => {
  const registry = makeRegistry();
  const generator = { seed: 2026, generateChunk() {}, surfaceHeight: () => 32 };
  const world = new World(registry, generator, new EventService(), undefined, { type: 'planet', size });
  return { world, registry };
};

describe('planet topology', () => {
  it('presets are closed under every content grid and chunk size', () => {
    for (const preset of PLANET_SIZE_PRESETS) {
      assert.equal(preset.blocks % CHUNK_SIZE, 0);
      for (const cell of [6, 16, 32, 48, 64, 80, 96, 112, 128]) {
        assert.equal(preset.blocks % cell, 0);
      }
    }
    const planet = new PlanetTopology({ type: 'planet', size: 13_440 });
    assert.equal(planet.wrapBlock(-1), 13_439);
    assert.equal(planet.wrapBlock(-13_441), 13_439);
    assert.equal(planet.wrapBlock(13_440), 0);
    assert.equal(planet.wrapChunk(-1), 839);
    assert.equal(planet.wrapChunk(840), 0);
    assert.equal(planet.blockDelta(0, 13_439), -1);
    assert.equal(planet.blockDelta(13_439, 0), 1);
    assert.equal(planet.chunkDelta(0, 839), -1);
    assert.equal(planet.nearestChunkCopy(839, 0), -1);
    assert.equal(planet.nearestChunkCopy(0, 839), 840);
  });

  it('infinite topology is identity', () => {
    const infinite = new PlanetTopology({ type: 'infinite' });
    assert.equal(infinite.enabled, false);
    assert.equal(infinite.wrapBlock(-12345), -12345);
    assert.equal(infinite.wrapChunk(-77), -77);
    assert.equal(infinite.blockDelta(-100, 100), 200);
    assert.equal(infinite.latitude(-123), 0);
  });

  it('journey records sectors and each lat/lon line once', () => {
    const planet = new PlanetTopology({ type: 'planet', size: 13_440 });
    const journey = new PlanetJourney(planet);
    const sectorSize = 13_440 / 16;
    let result = journey.update(1, 1);
    assert.equal(result.entered, 0);
    assert.deepEqual(result.completed, []);
    result = journey.update(2, 2);
    assert.equal(result.entered, null);
    for (let col = 1; col < 16; col++) journey.update(col * sectorSize + 1, 1);
    assert.equal(journey.completedLines, 1);
    journey.update(1, 1);
    assert.equal(journey.completedLines, 1);
    for (let row = 1; row < 16; row++) journey.update(1, row * sectorSize + 1);
    assert.equal(journey.completedLines, 2);
    const restored = new PlanetJourney(planet, journey.serialize());
    assert.equal(restored.visitedSectors, journey.visitedSectors);
    assert.equal(restored.completedLines, journey.completedLines);
  });
});

describe('planet world storage', () => {
  it('maps both sides of the seam to the same block and edit', () => {
    const { world, registry } = makePlanetWorld();
    const stone = registry.byNameGet('stone').id;
    world.setBlock(-1, 20, -1, stone);
    assert.equal(world.getBlock(13_439, 20, 13_439), stone);
    assert.equal(world.edits.get('13439,20,13439'), stone);
    assert.equal(world.edits.size, 1);
    assert.equal(world.getChunk(-1, -1), world.getChunk(839, 839));
    assert.equal(world.chunkCoords(-1, -1).lx, 15);
    world.ensureChunk(839, 0);
    world.dirty.clear();
    world.ensureChunk(0, 0);
    assert.ok([...world.dirty].some((key) => key.startsWith('839,')));
  });

  it('loads wrapped edit coordinates into the same cell', () => {
    const { world, registry } = makePlanetWorld();
    const stone = registry.byNameGet('stone').id;
    world.loadEdits([
      ['-1,12,-1', stone],
      ['13439,12,13439', stone],
    ]);
    assert.equal(world.ensureChunk(839, 839).getBlockId(15, 12, 15), stone);
    assert.equal(world.edits.size, 1);
  });

  it('normalizes neighbor section keys at the seam', () => {
    const { world } = makePlanetWorld();
    world.dirty.clear();
    world.markDirtyAt(-1, 0, 20);
    world.markDirtyColumn(-1, -1);
    assert.ok(world.dirty.has(sectionKey(839, 1, 0)));
    for (let sy = 0; sy < 5; sy++) assert.ok(world.dirty.has(sectionKey(839, sy, 839)));
    assert.equal(
      [...world.dirty].some((key) => key.startsWith('-1,')),
      false,
    );
  });

  it('lights across the seam', () => {
    const { world, registry } = makePlanetWorld();
    for (const cx of [0, 839]) for (const cz of [0, 839]) world.ensureChunk(cx, cz);
    assert.equal(world.getSkyLight(-1, 40, 0), 15);
    const torch = registry.byNameGet('torch')?.id;
    if (torch) {
      world.setBlock(-1, 40, 0, torch);
      assert.ok(world.getBlockLight(13_438, 40, 0) > 0);
    }
  });
});

describe('planet generation', () => {
  it('produces identical columns and chunks at equivalent seam coordinates', () => {
    const registry = makeRegistry();
    const generator = new DefaultGenerator(20261206, registry, {
      planet: { type: 'planet', size: 13_440 },
    });
    for (const z of [0, 17, 100, 6720, 13_439]) {
      const a = generator.columnInfo(-1, z);
      const b = generator.columnInfo(13_439, z);
      assert.equal(a.height, b.height);
      assert.equal(a.biome, b.biome);
      assert.equal(a.temperature, b.temperature);
      assert.equal(generator.columnInfo(0, z).height, generator.columnInfo(13_440, z).height);
    }
    const a = new Uint16Array(16 * 16 * 80);
    const b = new Uint16Array(a.length);
    generator.generateChunk(0, 0, a);
    generator.generateChunk(840, 840, b);
    assert.deepEqual(b, a);
    const west = new Uint16Array(a.length);
    const east = new Uint16Array(a.length);
    generator.generateChunk(839, 0, west);
    generator.generateChunk(-1, 0, east);
    assert.deepEqual(west, east);
  });

  it('latitude climate is periodic and colder near the poles', () => {
    const planet = new PlanetTopology({ type: 'planet', size: 13_440 });
    assert.equal(planet.latitude(0), 1);
    assert.equal(planet.latitude(13_440), 1);
    assert.equal(planet.latitude(13_440 / 2), 0);
    const polar = planet.temperature(0.7, 10, 0);
    const equator = planet.temperature(0.7, 10, 13_440 / 2);
    assert.ok(polar < equator);
  });

  it('periodic fBm closes exactly on the planet grid', () => {
    const size = 13_440;
    const noise = new Noise(20261206, size, size);
    for (const z of [-31, 0, 17, 101]) {
      const a = noise.planetFbm2(0, z / 11 + 333, 2, 2, 0.5, 11);
      const b = noise.planetFbm2(size / 11, z / 11 + 333, 2, 2, 0.5, 11);
      assert.equal(a, b);
    }
  });
});

describe('planet creation wiring', () => {
  it('HUD creates the selected planet descriptor through real DOM clicks', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="ui"></div></body></html>', {
      url: 'http://localhost/',
    });
    const keys = [
      'window',
      'document',
      'navigator',
      'HTMLElement',
      'HTMLButtonElement',
      'HTMLInputElement',
      'matchMedia',
    ] as const;
    const previous = Object.fromEntries(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const define = (key: string, value: unknown) =>
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    define('window', dom.window);
    define('document', dom.window.document);
    define('navigator', dom.window.navigator);
    define('HTMLElement', dom.window.HTMLElement);
    define('HTMLButtonElement', dom.window.HTMLButtonElement);
    define('HTMLInputElement', dom.window.HTMLInputElement);
    define('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    try {
      const { HUD } = await import('../src/ui/hud');
      const { DEFAULT_OPTIONS } = await import('../src/core/options');
      const noop = () => {};
      const atlas = {
        dataURL: () => 'data:image/png;base64,',
        icon: () => ({ toDataURL: () => '' }),
        itemIcon: () => ({ toDataURL: () => '' }),
      };
      let created: { world?: unknown } | null = null;
      const hud = new HUD({
        uiRoot: dom.window.document.getElementById('ui')!,
        atlas,
        registry: { get: () => ({}), all: () => [] },
        hotbar: { slots: Array(9).fill(null), index: 0 },
        isMobile: false,
        onStart: noop,
        onNewWorld: (_seed, _mode, world) => {
          created = { world };
        },
        onResume: noop,
        onQuitToTitle: noop,
        onSlot: noop,
        onAssign: noop,
        onSoundToggle: noop,
        onCamera: noop,
        onFly: noop,
        onMenu: noop,
        onRenderDistance: noop,
        onSensitivity: noop,
        onFov: noop,
        onVolume: noop,
        onInvertY: noop,
        onResetOptions: noop,
        onOptionsOpen: noop,
        onOptionsClose: noop,
        getOptions: () => ({ ...DEFAULT_OPTIONS }),
        onQuality: noop,
        onPostFx: noop,
        onDynamicResolution: noop,
        onFrameTarget: noop,
        onGenThreads: noop,
        onParticles: noop,
        onViewBob: noop,
        onAutoJump: noop,
        onTouchSensitivity: noop,
        onDebugOverlay: noop,
        onGreedy: noop,
        onMesherThreads: noop,
        onAutosaveInterval: noop,
        onExperimental: noop,
        onLandscapeMode: noop,
        onRandomTickSpeed: noop,
        onDaylightCycle: noop,
        onKeepInventory: noop,
        onMobSpawning: noop,
        onShowClouds: noop,
        onBlockGravity: noop,
        onFireSpread: noop,
        onWeather: noop,
        onColdWave: noop,
        onVillageContent: noop,
        onHeatWave: noop,
        onDustStorm: noop,
        onSortTransparent: noop,
        onJei: noop,
        onVanillaUI: noop,
        onDensityTerrain: noop,
        onTexturePackImport: noop,
        onExportOptions: () => '{}',
        onCopyOptions: noop,
        onImportOptions: noop,
        onPaletteOpen: noop,
        onPaletteClose: noop,
        craftingHost: {
          size: 3,
          grid: Array(9).fill(null),
          result: null,
          inventory: [],
          craft: noop,
          close: noop,
          onCellClick: noop,
        },
        onCraftOpen: noop,
        onCampfireClose: noop,
        onRespawn: noop,
        onModeToggle: noop,
        onExportSave: noop,
        onImportSave: noop,
        getBindings: () => [],
        onRebind: noop,
        onResetBindings: noop,
        isSurvival: () => true,
        getCount: () => 0,
      } as unknown as HUDOptions);
      // 冒烟用例按 .mode-btn 计数断言「生存 / 创造两个按钮」，世界类型不能复用该类
      assert.equal(dom.window.document.querySelectorAll('.mode-btn').length, 2);
      assert.equal(dom.window.document.querySelectorAll('.world-btn').length, 2);
      (dom.window.document.querySelector('[data-world="planet"]') as HTMLButtonElement).click();
      (dom.window.document.querySelector('[data-size="53760"]') as HTMLButtonElement).click();
      const generate = [...dom.window.document.querySelectorAll('.seed-row button')].find((button) =>
        button.textContent?.includes('生成新世界'),
      ) as HTMLButtonElement;
      generate.click();
      assert.deepEqual(created?.world, { type: 'planet', size: 53_760 });
      let started: { world?: unknown } | null = null;
      (hud as unknown as { opts: { onStart: (cont: boolean, mode: string, world: unknown) => void } }).opts.onStart = (
        _c,
        _m,
        world,
      ) => {
        started = { world };
      };
      hud.refreshTitleButtons(false);
      (dom.window.document.querySelector('.title-buttons .mc-btn-big') as HTMLButtonElement).click();
      assert.deepEqual(started?.world, { type: 'planet', size: 53_760 });
      hud.setPlanetInfo({ x: 1, z: 2, latitude: '温带', sectors: 1, lines: 0, size: 53_760 });
      assert.match(dom.window.document.querySelector('.planet-journey')?.textContent ?? '', /53,760/);
      hud.setPlanetInfo(null);
      assert.equal((dom.window.document.querySelector('.planet-journey') as HTMLElement).style.display, 'none');
    } finally {
      for (const key of keys) {
        const descriptor = previous[key];
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
      }
      await dom.window.close();
    }
    // jsdom 在文件顶层静态导入：慢盘容器里它的首次模块加载可达数十秒甚至上百秒
    // （I/O 拥塞时），放在用例内会让任何时限都变成抛硬币。collect 阶段不计入用例超时，
    // 用例本身只剩 JSDOM 构造（~70ms）与 HUD 构造 / 断言；保留宽限只防低配环境抖动，
    // 不掩盖断言失败。
  }, 120_000);

  it('wires sessionStorage and save metadata', () => {
    const hud = readFileSync(new URL('../src/ui/hud.ts', import.meta.url), 'utf8');
    // 重构后：启动决策在 launch.ts，存档字段在 session.ts
    const launchMod = readFileSync(new URL('../src/bootstrap/launch.ts', import.meta.url), 'utf8');
    const sessionMod = readFileSync(new URL('../src/bootstrap/session.ts', import.meta.url), 'utf8');
    const worldMod = readFileSync(new URL('../src/bootstrap/world.ts', import.meta.url), 'utf8');
    assert.ok(hud.includes('planet-size-row'));
    assert.ok(launchMod.includes('mc-ts-new-world'), 'launch missing mc-ts-new-world');
    assert.ok(launchMod.includes('normalizeWorldDescriptor'), 'launch missing normalizeWorldDescriptor');
    assert.ok(worldMod.includes('new PlanetJourney'), 'bootstrap/world.ts missing new PlanetJourney');
    assert.ok(sessionMod.includes('world: world.planet.descriptor'), 'session missing world descriptor in save');
  });
});

describe('planet plugin API', () => {
  it('forwards canonical coordinates, shortest distance and latitude', () => {
    const size = 13_440;
    const planet = new PlanetTopology({ type: 'planet', size });
    const world = { generator: { seed: 2026 }, planet };
    const api = createCraftAPI({ world } as unknown as APIDeps);
    assert.deepEqual(api.world.info(), { type: 'planet', size });
    assert.deepEqual(api.world.canonical(-1.25, size + 2.5), { x: size - 1.25, z: 2.5 });
    assert.equal(api.world.distance(0, 0, size - 1, 0), 1);
    assert.equal(api.world.distance(0, 0, 0, size / 2), size / 2);
    assert.equal(api.world.latitude(0), 1);
  });

  it('keeps classic world API identity fallbacks', () => {
    const world = { generator: { seed: 2026 } };
    const api = createCraftAPI({ world } as unknown as APIDeps);
    assert.deepEqual(api.world.info(), { type: 'infinite' });
    assert.deepEqual(api.world.canonical(-10, 20), { x: -10, z: 20 });
    assert.equal(api.world.distance(0, 0, 3, 4), 5);
    assert.equal(api.world.latitude(123), 0);
  });
});

describe('planet saves', () => {
  it('defaults old saves to infinite and preserves valid planet metadata', () => {
    const base = {
      version: 3 as const,
      palette: ['stone'],
      seed: 1,
      mode: 'survival' as const,
      edits: [],
      player: { x: 0, y: 40, z: 0, yaw: 0, pitch: 0, fly: false },
      survival: {
        health: 20,
        hunger: 20,
        saturation: 20,
        warmth: 0,
        breath: 15,
        inventory: [],
        spawn: { x: 0, y: 40, z: 0 },
      },
      dayTime: 0.3,
      hotbar: Array(9).fill(null),
      slot: 0,
      settings: { sound: true, renderDistance: 5, sensitivity: 1, fov: 72 },
      savedAt: 1,
    };
    assert.ok(normalizeSave(base));
    const planet = normalizeSave({
      ...base,
      world: { type: 'planet', size: 26_880 },
      journey: { v: 1, sectors: [0], lines: ['lat:0'] },
    });
    assert.deepEqual(planet?.world, { type: 'planet', size: 26_880 });
    assert.equal(normalizeSave({ ...base, world: { type: 'planet', size: 123 } }), null);
  });
});
