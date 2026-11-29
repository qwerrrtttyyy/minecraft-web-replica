/**
 * 设置项持久化闭环回归（issue #59，纯逻辑，无浏览器 / 无 three）。
 *
 * 覆盖「修改设置 → 序列化 → 重新加载 → 行为按新值生效」的闭环：
 * - 真实 src/core/options.ts：经 esbuild 现场转译（bundle 相对依赖；three 仅类型引用，
 *   设为 external 不触发）；localStorage 用 Map 桩挂 globalThis。
 * - 真实 src/world/fire.ts 的 FireSystem：注入桩 world / registry / particles / events，
 *   验证 fireSpread 关闭后行为按新值生效（对应 main.ts `fire.enabled = settings.fireSpread`）。
 */
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');

let passed = 0;
const ok = (name, cond, extra = '') => {
  assert.ok(cond, `${name}${extra ? ' — ' + extra : ''}`);
  passed++;
  console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
};

/** 现场把项目 TS 源码转成 CJS 并执行，返回其 module.exports（bundle 相对依赖；three 仅类型引用，external） */
function loadTs(relPath) {
  const outfile = esbuild.buildSync({
    entryPoints: [path.join(__dirname, '..', relPath)],
    bundle: true,
    external: ['three'],
    platform: 'node',
    format: 'cjs',
    write: false,
  }).outputFiles[0].text;
  const m = new Module(relPath, null);
  m.filename = path.join(__dirname, '..', relPath);
  m.paths = Module._nodeModulePaths(path.join(__dirname, '..'));
  m._compile(outfile, m.filename);
  return m.exports;
}

// ---- localStorage 桩（Map 后备，带可注入的异常模式） ----
const store = new Map();
let storageBroken = false;
globalThis.localStorage = {
  getItem: (k) => {
    if (storageBroken) throw new Error('storage unavailable');
    return store.has(k) ? store.get(k) : null;
  },
  setItem: (k, v) => {
    if (storageBroken) throw new Error('storage unavailable');
    store.set(k, String(v));
  },
  removeItem: (k) => store.delete(k),
};

const { DEFAULT_OPTIONS, OPTIONS_KEY, loadOptions, persistOptions, normalizeOptions, qualityScale } =
  loadTs('src/core/options.ts');
const { FireSystem } = loadTs('src/world/fire.ts');
const { AIR } = loadTs('src/world/blocks.ts');

// ---- A. options 持久化闭环 ----
ok(
  'A1 无记录时返回默认值（fireSpread / fov / renderDistance）',
  (() => {
    const o = loadOptions();
    return o.fireSpread === true && o.fov === 72 && o.renderDistance === 5;
  })(),
);

ok(
  'A2 修改 → persist → 重载闭环，跨「重启」保持',
  (() => {
    persistOptions({ ...loadOptions(), fireSpread: false, fov: 95, renderDistance: 8 });
    const reloaded = loadOptions();
    return reloaded.fireSpread === false && reloaded.fov === 95 && reloaded.renderDistance === 8;
  })(),
);

ok(
  'A3 单字段损坏只丢该字段，其余保留',
  (() => {
    const raw = JSON.parse(store.get(OPTIONS_KEY));
    raw.fov = 'broken';
    store.set(OPTIONS_KEY, JSON.stringify(raw));
    const o = loadOptions();
    return o.fov === DEFAULT_OPTIONS.fov && o.fireSpread === false && o.renderDistance === 8;
  })(),
);

ok(
  'A4 越界值按钳制规则收敛',
  (() => {
    const o = normalizeOptions({ renderDistance: 99, fov: 10, volume: 999 });
    return o.renderDistance === 8 && o.fov === 60 && o.volume === 100;
  })(),
);

ok(
  'A5 localStorage 异常（隐私模式）不崩溃：persist 静默、load 回默认',
  (() => {
    storageBroken = true;
    let threw = false;
    try {
      persistOptions({ ...DEFAULT_OPTIONS });
    } catch {
      threw = true;
    }
    const o = loadOptions();
    storageBroken = false;
    return !threw && o.fov === DEFAULT_OPTIONS.fov;
  })(),
);

// ---- B. fireSpread 行为闭环（真实 FireSystem + 桩世界） ----
const BLOCK = { air: 0, grass: 1, water: 2, oak_log: 11, coal: 23, campfire: 165, fire: 168 };
const solid = new Set([BLOCK.grass, BLOCK.oak_log, BLOCK.coal]);
/** 平面桩世界：y=10 地表 grass，可按坐标覆写 */
function makeWorld(overrides = {}) {
  const cells = new Map(Object.entries(overrides).map(([k, v]) => [k, v]));
  return {
    getBlock: (x, y, z) => cells.get(`${x},${y},${z}`) ?? (y === 9 ? BLOCK.grass : BLOCK.air),
    setBlock: (x, y, z, id) => {
      cells.set(`${x},${y},${z}`, id);
      return true;
    },
  };
}
const registry = {
  byNameGet: (name) => (name in BLOCK ? { id: BLOCK[name] } : undefined),
  get: (id) => {
    const name = Object.keys(BLOCK).find((k) => BLOCK[k] === id) ?? '';
    return { id, name, liquid: id === BLOCK.water, solid: solid.has(id) };
  },
  isSolid: (id) => solid.has(id),
};
const particles = { enabled: false, burst() {} };
const events = {
  emit() {},
  scope() {
    return { on() {}, dispose() {} };
  },
};
const noHurt = () => false;

function makeFire(options, world) {
  const fire = new FireSystem({
    world,
    registry,
    events,
    particles,
    hurtPlayer: noHurt,
    rng: () => 0,
    getEntities: () => [],
  });
  fire.enabled = options.fireSpread;
  return fire;
}

ok(
  'B1 重载的 fireSpread=false 生效：fire.enabled=false',
  (() => {
    const fire = makeFire(loadOptions(), makeWorld());
    return fire.enabled === false;
  })(),
);

ok(
  'B2 fireSpread=true 时相邻可燃方块被引燃',
  (() => {
    const world = makeWorld({ '11,10,10': BLOCK.fire, '12,10,10': BLOCK.oak_log, '11,11,10': BLOCK.air });
    const fire = makeFire({ fireSpread: true }, world);
    for (let i = 0; i < 4; i++) fire.update(0.25, { x: 11.5, y: 11, z: 10.5 });
    return world.getBlock(12, 10, 10) === BLOCK.fire || world.getBlock(11, 11, 10) === BLOCK.fire;
  })(),
);

ok(
  'B3 fireSpread=false 跑超寿命拍数：不引燃、原火自然燃尽',
  (() => {
    const world = makeWorld({ '11,10,10': BLOCK.fire, '12,10,10': BLOCK.oak_log, '11,11,10': BLOCK.air });
    const fire = makeFire({ fireSpread: false }, world);
    for (let i = 0; i < 80; i++) fire.update(0.25, { x: 11.5, y: 11, z: 10.5 });
    const ignited = world.getBlock(12, 10, 10) === BLOCK.fire || world.getBlock(11, 11, 10) === BLOCK.fire;
    const burntOut = world.getBlock(11, 10, 10) === BLOCK.air;
    return !ignited && burntOut && fire.trackedCount === 0;
  })(),
);

// ---- C. 渲染类设置闭环（对应 main.ts 的应用方式） ----
ok(
  'C 重载 fov / quality 后按新值生效（fov 直接赋值，quality 走 qualityScale）',
  (() => {
    persistOptions({ ...loadOptions(), fov: 95, quality: 'power' });
    const o = loadOptions();
    const camera = {
      fov: 72,
      updated: false,
      updateProjectionMatrix() {
        this.updated = true;
      },
    };
    camera.fov = o.fov; // main.ts: camera.fov = settings.fov
    camera.updateProjectionMatrix();
    return camera.fov === 95 && camera.updated === true && qualityScale(o.quality) === 0.7;
  })(),
);

console.log(`\noptions-persistence-check: ${passed} 项全部通过`);
