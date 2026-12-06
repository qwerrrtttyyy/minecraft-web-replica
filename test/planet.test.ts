import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'vitest';
import { CHUNK_SIZE } from '../src/core/types';
import { normalizeSave } from '../src/save/save';
import { EventService } from '../src/services/events';
import { AIR, BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { DefaultGenerator } from '../src/world/generator';
import { PLANET_SIZE_PRESETS, PlanetJourney, PlanetTopology } from '../src/world/planet';
import { World } from '../src/world/world';

const makeRegistry = () => {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return reg;
};

const makePlanetWorld = (size = 13_440) => {
  const reg = makeRegistry();
  const generator = {
    seed: 2026,
    generateChunk() {},
    surfaceHeight: () => 32,
  };
  const world = new World(reg, generator, new EventService(), undefined, { type: 'planet', size });
  return { world, reg };
};

describe('planet topology', () => {
  it('presets are closed under every content grid and chunk size', () => {
    for (const p of PLANET_SIZE_PRESETS) {
      assert.equal(p.blocks % CHUNK_SIZE, 0);
      for (const cell of [6, 16, 32, 48, 64, 80, 96, 112, 128]) {
        assert.equal(p.blocks % cell, 0, `${p.blocks} must be divisible by ${cell}`);
      }
    }
    const earth = new PlanetTopology({ type: 'planet', size: 13_440 });
    assert.equal(earth.wrapBlock(-1), 13_439);
    assert.equal(earth.wrapBlock(-13_441), 13_439);
    assert.equal(earth.wrapBlock(13_440), 0);
    assert.equal(earth.wrapChunk(-1), 839);
    assert.equal(earth.wrapChunk(840), 0);
    assert.equal(earth.blockDelta(0, 13_439), -1);
    assert.equal(earth.blockDelta(13_439, 0), 1);
    assert.equal(earth.chunkDelta(0, 839), -1);
    assert.equal(earth.nearestChunkCopy(839, 0), -1);
    assert.equal(earth.nearestChunkCopy(0, 839), 840);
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
    const sector = 13_440 / 16;
    let first = journey.update(1, 1);
    assert.equal(first.entered, 0);
    assert.deepEqual(first.completed, []);
    first = journey.update(2, 2);
    assert.equal(first.entered, null);
    assert.deepEqual(first.completed, []);
    for (let col = 1; col < 16; col++) journey.update(col * sector + 1, 1);
    assert.equal(journey.completedLines, 1, 'lat:0 completes after all columns');
    journey.update(1, 1);
    assert.equal(journey.completedLines, 1, 'lat:0 must not fire twice');
    for (let row = 1; row < 16; row++) journey.update(1, row * sector + 1);
    assert.equal(journey.completedLines, 2, 'lon:0 completes after all rows');
    const saved = journey.serialize()!;
    const restored = new PlanetJourney(planet, saved);
    assert.equal(restored.visitedSectors, journey.visitedSectors);
    assert.equal(restored.completedLines, journey.completedLines);
  });
});

describe('planet world storage', () => {
  it('maps both sides of the seam to the same block and edit', () => {
    const { world, reg } = makePlanetWorld();
    const stone = reg.byNameGet('stone').id;
    world.setBlock(-1, 20, -1, stone);
    assert.equal(world.getBlock(13_439, 20, 13_439), stone);
    assert.equal(world.getBlock(-1, 20, 13_439), stone);
    assert.equal(world.edits.get('13439,20,13439'), stone);
    assert.equal(world.edits.size, 1);
    assert.equal(world.getChunk(-1, -1), world.getChunk(839, 839));
    assert.equal(world.chunkCoords(-1, -1).lx, 15);
    // 先生成最后一列，再生成 0 列：0 列出现后必须回脏接缝另一侧的网格。
    world.ensureChunk(839, 0);
    world.dirty.clear();
    world.ensureChunk(0, 0);
    assert.ok(
      [...world.dirty].some((key) => key.startsWith('839,')),
      'seam neighbor must be marked dirty',
    );
    assert.equal(world.chunkCoords(13_440, 13_440).cx, 0);
  });

  it('loads edits stored at canonical and wrapped coordinates into the same cell', () => {
    const { world, reg } = makePlanetWorld();
    const stone = reg.byNameGet('stone').id;
    world.loadEdits([
      ['-1,12,-1', stone],
      ['13439,12,13439', stone],
    ]);
    const chunk = world.ensureChunk(839, 839);
    assert.equal(chunk.getBlockId(15, 12, 15), stone);
    assert.equal(world.edits.size, 1);
    assert.equal(world.edits.has('13439,12,13439'), true);
  });

  it('lights across the seam without a dark vertical boundary', () => {
    const { world, reg } = makePlanetWorld();
    // 先放一条完整基岩高度的“墙”，再让两侧露天光初始化。
    for (const cx of [0, 839]) {
      for (const cz of [0, 839]) world.ensureChunk(cx, cz);
    }
    for (let x = 0; x < 16; x++) {
      for (let z = 0; z < 16; z++) {
        world.setBlock(x, 30, z, AIR);
        world.setBlock(13_424 + x, 30, 13_424 + z, AIR);
      }
    }
    assert.equal(world.getSkyLight(-1, 40, 0), 15);
    assert.equal(world.getSkyLight(13_439, 40, 0), 15);
    const torch = reg.byNameGet('torch')?.id;
    if (torch) {
      world.setBlock(-1, 40, 0, torch);
      assert.ok(world.getBlockLight(13_438, 40, 0) > 0, 'torch should cross the -X seam');
    }
  });
});

describe('planet generation', () => {
  it('produces identical columns at equivalent seam coordinates', () => {
    const reg = makeRegistry();
    const generator = new DefaultGenerator(20261206, reg, {
      planet: { type: 'planet', size: 13_440 },
    });
    for (const z of [0, 17, 100, 6720, 13_439]) {
      const a = generator.columnInfo(-1, z);
      const b = generator.columnInfo(13_439, z);
      assert.equal(a.height, b.height);
      assert.equal(a.biome, b.biome);
      assert.equal(a.temperature, b.temperature);
      const c = generator.columnInfo(0, z);
      const d = generator.columnInfo(13_440, z);
      assert.equal(c.height, d.height);
      assert.equal(c.biome, d.biome);
    }
    // 生成边界两侧的区块并逐列比较，确保矿石 / 装饰 / 结构没有坐标漂移。
    const dataA = new Uint16Array(16 * 16 * 80);
    const dataB = new Uint16Array(16 * 16 * 80);
    generator.generateChunk(0, 0, dataA);
    generator.generateChunk(840, 840, dataB); // wrapGrid 后等同于 (0,0)
    assert.deepEqual(dataB, dataA);
    const west = new Uint16Array(dataA.length);
    const east = new Uint16Array(dataA.length);
    generator.generateChunk(839, 0, west);
    generator.generateChunk(-1, 0, east);
    assert.deepEqual(west, east);
    assert.notDeepEqual(dataA, west, 'sanity: different chunks should differ');
  });

  it('latitude climate is periodic and colder near the poles', () => {
    const planet = new PlanetTopology({ type: 'planet', size: 13_440 });
    assert.equal(planet.latitude(0), 1);
    assert.equal(planet.latitude(13_440), 1);
    assert.equal(planet.latitude(13_440 / 2), 0);
    assert.ok(Math.abs(planet.latitude(13_440 / 4) - 0.5) < 1e-9);
    const polar = planet.temperature(0.7, 10, 0);
    const equator = planet.temperature(0.7, 10, 13_440 / 2);
    assert.ok(polar < equator);
  });
});

describe('planet creation wiring', () => {
  it('HUD creates the selected planet descriptor through real DOM clicks', async () => {
    const { JSDOM } = await import('jsdom');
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
    const define = (key: string, value: unknown) => {
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    };
    define('window', dom.window);
    define('document', dom.window.document);
    define('navigator', dom.window.navigator);
    define('HTMLElement', dom.window.HTMLElement);
    define('HTMLButtonElement', dom.window.HTMLButtonElement);
    define('HTMLInputElement', dom.window.HTMLInputElement);
    define('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    try {
      const { HUD } = await import('../src/ui/hud');
      const options = {
        ...(await import('../src/core/options')).DEFAULT_OPTIONS,
      };
      let created: { seed?: number; mode?: string; world?: unknown } | null = null;
      const noop = () => {};
      const atlas = {
        dataURL: () => 'data:image/png;base64,',
        icon: () => ({ toDataURL: () => '' }),
        itemIcon: () => ({ toDataURL: () => '' }),
      };
      const hud = new HUD({
        uiRoot: dom.window.document.getElementById('ui')!,
        atlas,
        registry: { get: () => ({}), all: () => [] },
        hotbar: { slots: Array(9).fill(null), index: 0 },
        isMobile: false,
        onStart: noop,
        onNewWorld: (seed, mode, world) => {
          created = { seed, mode, world };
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
        getOptions: () => options,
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
      } as any);
      const planetButton = dom.window.document.querySelector('[data-world="planet"]') as HTMLButtonElement;
      assert.ok(planetButton, 'planet type button exists');
      planetButton.click();
      const large = dom.window.document.querySelector('[data-size="53760"]') as HTMLButtonElement;
      assert.ok(large, 'large size button exists');
      large.click();
      const generate = [...dom.window.document.querySelectorAll('.seed-row button')].find((b) =>
        b.textContent?.includes('生成新世界'),
      ) as HTMLButtonElement;
      generate.click();
      assert.deepEqual(created?.world, { type: 'planet', size: 53_760 });
      assert.equal(created?.mode, 'survival');
      // 无存档标题的主按钮也必须携带同一世界描述符。
      let started: { world?: unknown } | null = null;
      (hud as unknown as { opts: { onStart: (cont: boolean, mode: string, world: unknown) => void } }).opts.onStart = (
        _cont,
        _mode,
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
  });

  it('passes the selected descriptor through sessionStorage and save metadata', () => {
    const hud = readFileSync(new URL('../src/ui/hud.ts', import.meta.url), 'utf8');
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    for (const needle of [
      'dataset.world = kind',
      'planet-size-row',
      'onNewWorld(seed, this.selectedMode, this.worldDescriptor())',
      'setPlanetInfo',
    ]) {
      assert.ok(hud.includes(needle), `HUD missing ${needle}`);
    }
    for (const needle of [
      'mc-ts-new-world',
      'normalizeWorldDescriptor',
      'new PlanetJourney',
      'world: world.planet.descriptor',
    ]) {
      assert.ok(main.includes(needle), `main missing ${needle}`);
    }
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
    const old = normalizeSave(base);
    assert.ok(old);
    assert.equal(old.world, undefined);
    const planet = normalizeSave({
      ...base,
      world: { type: 'planet', size: 26_880 },
      journey: { v: 1, sectors: [0, 1], lines: ['lat:0'] },
    });
    assert.ok(planet);
    assert.deepEqual(planet.world, { type: 'planet', size: 26_880 });
    assert.equal(normalizeSave({ ...base, world: { type: 'planet', size: 123 } }), null);
  });
});
