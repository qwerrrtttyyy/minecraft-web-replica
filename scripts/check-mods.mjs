#!/usr/bin/env node
/**
 * mod 分发层静态校验（P2）。照 `scripts/check-ci-suites.mjs` 的写法：
 * 纯函数入口 + 自检 + 只在作为入口执行时跑 `main()`。
 *
 * 校验项（任一不满足即 exit 1）：
 *   1. `mods/<dir>/mod.json` 合法 JSON、必填字段齐全（`validateModManifest`）
 *   2. id 格式合法、与目录名一致、全局不重复
 *   3. 所有内容名带 `<modid>:` 前缀（override 目标除外）
 *   4. permissions 全部在 13 项白名单内
 *   5. blocks 引用的 tile 都在本 mod 的 tiles 里；tile 本身要过 `TileSpec` 校验
 *   6. overrides 的字段名合法、目标存在于内置 / 其它 mod 的内容名中
 *   7. `src/plugins/generated.ts` 与重新生成的结果逐字节一致（防手改生成物）
 *   8. 图集容量预检：已用 + 全部 mod tile + 最低余量 ≤ ATLAS_CAPACITY
 *
 * 自检会喂 6 组合成坏样本，确认校验逻辑本身没有静默失效。
 *
 * 运行：npm run check:mods（verify 与 CI 阶段 1 的 gate）
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENERATED_FILE, MODS_DIR, renderModsSource, scanMods } from './generate-mods.mjs';
import { ATLAS_CAPACITY, ATLAS_MIN_FREE_TILES, ATLAS_USED_TILES_BASELINE } from './mod-schema.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 校验 `modsDir` 下的全部 mod，返回错误列表（空数组 = 通过）。
 *
 * @param {string} modsDir
 * @param {{ root?: string, generatedPath?: string, usedTiles?: number }} [options]
 *   - `generatedPath` / `usedTiles` 可注入，自检用合成场景替换真实环境
 * @returns {string[]}
 */
export function validateMods(modsDir, options = {}) {
  const projectRoot = options.root ?? path.dirname(modsDir);
  const generatedPath = options.generatedPath ?? GENERATED_FILE;
  const usedTiles = options.usedTiles ?? ATLAS_USED_TILES_BASELINE;
  const errors = [];

  const { entries, errors: scanErrors } = scanMods(modsDir, { root: projectRoot });
  errors.push(...scanErrors);

  // ---- 生成物同步 ----
  const expected = renderModsSource(entries);
  let actual = null;
  try {
    actual = readFileSync(generatedPath, 'utf8');
  } catch {
    actual = null;
  }
  const rel = path.relative(projectRoot, generatedPath).split(path.sep).join('/');
  if (actual === null) errors.push(`生成物缺失：${rel}（跑 npm run generate:mods）`);
  else if (actual !== expected) {
    errors.push(`生成物与源不同步：${rel} 被手改，或新增 / 修改 mod 后没有重新生成（跑 npm run generate:mods）`);
  }

  // ---- 图集容量预检 ----
  const modTiles = entries.reduce((n, e) => n + Object.keys(e.manifest?.tiles ?? {}).length, 0);
  if (usedTiles + modTiles + ATLAS_MIN_FREE_TILES > ATLAS_CAPACITY) {
    errors.push(
      `图集容量不足：已用 ${usedTiles} + mod ${modTiles} + 最低余量 ${ATLAS_MIN_FREE_TILES} > 容量 ${ATLAS_CAPACITY}（图集是 mod 内容的真天花板）`,
    );
  }

  return errors;
}

/** 在临时目录里搭一个最小工程：mods/<dir>/mod.json + src/plugins/generated.ts */
function makeFixture(mods, generated) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-check-mods-'));
  for (const [name, manifest] of Object.entries(mods)) {
    const target = path.join(dir, 'mods', name);
    mkdirSync(target, { recursive: true });
    writeFileSync(path.join(target, 'mod.json'), JSON.stringify(manifest, null, 2), 'utf8');
  }
  if (generated !== undefined) {
    const file = path.join(dir, 'src', 'plugins', 'generated.ts');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, generated, 'utf8');
  }
  return dir;
}

/** 一份最小的合法 mod（自检的基准样本） */
function validMod(overrides = {}) {
  return {
    id: 'probe',
    name: 'Probe',
    version: '1.0.0',
    permissions: ['blocks:register'],
    tiles: { 'probe:block': { base: '#808080' } },
    blocks: [{ name: 'probe:block', tiles: { top: 'probe:block' } }],
    ...overrides,
  };
}

/**
 * 自检：守卫本身不能静默失效。
 * 每组样本都在临时目录里真实落盘，跑的是与 `main()` 完全相同的 `validateMods`。
 */
export function selfTest() {
  /** 合成样本：只给 manifest，生成物由 renderModsSource 直接渲染（与 scanMods 的产出一致） */
  const sample = (manifest, extra = {}) => ({
    mods: { probe: manifest },
    generated: renderModsSource([{ manifest }]),
    ...extra,
  });
  const cases = [
    {
      label: '合法 mod 不误报',
      build: () => sample(validMod()),
      expect: (errors) => errors.length === 0,
    },
    {
      label: '缺 id 能报出',
      build: () => sample(validMod({ id: undefined })),
      expect: (errors) => errors.some((e) => e.includes('id:')),
    },
    {
      label: '未知权限能报出',
      build: () => sample(validMod({ permissions: ['blocks:register', 'world:destroy'] })),
      expect: (errors) => errors.some((e) => e.includes('未知权限')),
    },
    {
      label: '引用未定义 tile 能报出',
      build: () => sample(validMod({ blocks: [{ name: 'probe:block', tiles: { top: 'probe:ghost' } }] })),
      expect: (errors) => errors.some((e) => e.includes('未定义的 tile')),
    },
    {
      label: 'override 目标不存在能报出',
      build: () => sample(validMod({ overrides: ['minecraft:definitely_not_a_block#food_value'] })),
      expect: (errors) => errors.some((e) => e.includes('目标不存在')),
    },
    {
      label: '生成物不同步能报出',
      build: () => ({ ...sample(validMod()), generated: '// 手改过的生成物\n' }),
      expect: (errors) => errors.some((e) => e.includes('不同步')),
    },
    {
      label: '图集超限能报出',
      build: () => sample(validMod(), { usedTiles: ATLAS_CAPACITY }),
      expect: (errors) => errors.some((e) => e.includes('图集容量不足')),
    },
  ];

  const failed = [];
  for (const c of cases) {
    const fixture = c.build();
    const dir = makeFixture(fixture.mods, fixture.generated);
    let errors;
    try {
      errors = validateMods(path.join(dir, 'mods'), {
        root: dir,
        generatedPath: path.join(dir, 'src', 'plugins', 'generated.ts'),
        usedTiles: fixture.usedTiles,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    if (!c.expect(errors)) failed.push(c.label);
  }
  return failed;
}

function main() {
  console.log('mod 分发层静态校验');
  const selfFailed = selfTest();
  for (const label of selfFailed) console.error(`  ✗ 自检未通过：${label}`);
  if (selfFailed.length > 0) {
    console.error(`FAIL 守卫自检失败（${selfFailed.length} 项）：检查逻辑已失效，先修 scripts/check-mods.mjs`);
    process.exit(1);
  }
  console.log(
    '  ✓ 自检通过（7 项：合法样本 / 缺 id / 未知权限 / 未定义 tile / override 目标 / 生成物同步 / 图集超限）',
  );

  const { entries } = scanMods(MODS_DIR, { root });
  const errors = validateMods(MODS_DIR, { root });
  const modTiles = entries.reduce((n, e) => n + Object.keys(e.manifest?.tiles ?? {}).length, 0);
  console.log(
    `  ${entries.length} 个 mod · ${modTiles} tile · 图集余量 ${ATLAS_CAPACITY - ATLAS_USED_TILES_BASELINE - modTiles}/${ATLAS_CAPACITY}`,
  );
  if (errors.length > 0) {
    console.error(`FAIL mod 静态校验未通过（${errors.length} 项）：`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log('PASS mod 声明合法、生成物与源同步、图集容量充足');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
