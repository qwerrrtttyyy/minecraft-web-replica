/**
 * `mods/*\/mod.json` 的**静态** schema 与校验（构建期用，纯 JS，不依赖引擎）。
 *
 * 为什么要在这里重写一份 `src/core/modManifest.ts` 的校验：
 * `check:mods` 是 `npm run build` 之前的纯 Node 门禁，跑不了 TS（`tsgo` 只做类型检查，
 * Node 也不能直接 import `.ts`）。两份实现由 `test/mods.test.ts` 做等价性交叉断言
 * （同一批坏样本必须两边都报错、demo 必须两边都通过），任一侧漂移都会红。
 *
 * 常量同理：`PERMISSIONS` / `ATLAS_CAPACITY` 是镜像值，测试里与真源逐一比对。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

/** 18 项插件权限（镜像 `PLUGIN_PERMISSIONS`，由 test/mods.test.ts 校验一致） */
export const PERMISSIONS = [
  'world:write',
  'player:write',
  'save:write',
  'api:emit',
  'blocks:register',
  'botany:register',
  'recipes:register',
  'tuning:register',
  'time:write',
  'settings:write',
  'wasm:use',
  'plugins:manage',
  'events:subscribe',
  'ui:panel',
  'ui:hud',
  'loop:frame',
  'net:transport',
  'net:message',
];

/** mod id 格式（与 PluginService.register 一致） */
export const MOD_ID_RE = /^[a-z0-9][a-z0-9._:-]{1,63}$/;

/** 可覆盖字段（镜像 `MOD_OVERRIDE_FIELDS`） */
export const OVERRIDE_FIELDS = ['food_value', 'flammable', 'fuel', 'smelt', 'recipe'];

export const BLOCK_SHAPES = ['cube', 'cross', 'slab', 'candle'];
export const SOUND_MATERIALS = ['stone', 'dirt', 'wood', 'sand', 'glass', 'cloth', 'liquid', 'plant'];

/** 图集容量（镜像 `ATLAS_CAPACITY` = DEFAULT_GRID²，64×64） */
export const ATLAS_CAPACITY = 4096;
/** 图集最低剩余格数（镜像 `ATLAS_MIN_FREE_TILES`） */
export const ATLAS_MIN_FREE_TILES = 1024;
/**
 * 内置 + 内置插件已占用的图集格数基线（1.6.10-beta.2 实测：内置 502 + 插件植物 36）。
 *
 * 只能写死：真实值要实例化 `TextureAtlas`（需要 canvas），静态脚本拿不到。
 * 取**偏大**的保守口径——低估会让门禁放行超限的 mod，高估只会让门禁更严。
 * 1.6.8「铜矿工艺与青铜时代」追加 32 张纹理（18 方块 + 青铜锭 + 9 青铜装备 + 4 铜工具图标），
 * 内置从 369 涨到 401；1.6.9「农夫乐事」再追加 43 张（21 方块面 + 22 物品图标）涨到 444；
 * 原版体验还原工程追加 20 张（床 3 + 农作物 / 瓜 / 收获物 17）涨到 464；
 * 1.6.9-alpha.2「绘画台」追加 4 张（绘画台顶面 / 侧面 + 画布 + 画物品图标）涨到 468；
 * 1.6.9-alpha.3「村民职业与工作站」追加 19 张（6 工作站顶面 + 6 侧面 + 1 共用底面 + 6 职业徽标）涨到 487；
 * 动态海洋追加 12 张涨到 499；基础体验还原工程 第二轮追加 3 张（箱子顶面 / 侧面 + 钓鱼竿）涨到 502；
 * 插件植物 28 + 飘摇植物 8 按 36 全额计入（合计 538）。
 */
export const ATLAS_USED_TILES_BASELINE = 538;

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === 'string' && v.length > 0;

/** 依赖声明语法（镜像 `src/core/modManifest.ts` 与 `parseDependency`） */
const DEPENDENCY_RE = /^[a-z0-9][a-z0-9._:-]{1,63}(@[^\s]+)?$/;
/** capability 名（镜像 TS 侧） */
const CAPABILITY_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/i;
/** `entry` 的单个路径段 */
const ENTRY_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

export function isModPrefixed(name, modId) {
  return typeof name === 'string' && name.startsWith(`${modId}:`) && name.length > modId.length + 1;
}

export function normalizeOverrideTarget(target) {
  return target.startsWith('minecraft:') ? target.slice('minecraft:'.length) : target;
}

export function parseOverride(spec) {
  const at = spec.lastIndexOf('#');
  if (at <= 0 || at === spec.length - 1) return null;
  const target = spec.slice(0, at);
  const field = spec.slice(at + 1);
  if (!/^[A-Za-z0-9_.:-]+$/.test(target) || !/^[a-z_]+$/.test(field)) return null;
  return { target, field };
}

/** 与 `validateTileSpec` 同口径的最小校验（只覆盖 mod 静态检查关心的部分） */
function validateTileSpecLite(spec, at, errors) {
  if (!isPlainObject(spec)) {
    errors.push(`${at}: 必须是对象（{ base, noise?, patterns? }）`);
    return;
  }
  if (typeof spec.base !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(spec.base)) {
    errors.push(`${at}.base: 必须是 #rrggbb 底色`);
  }
  if (spec.noise !== undefined && !(typeof spec.noise === 'number' && spec.noise >= 0 && spec.noise <= 1)) {
    errors.push(`${at}.noise: 必须是 0~1 的数`);
  }
  if (spec.patterns !== undefined) {
    if (!Array.isArray(spec.patterns)) errors.push(`${at}.patterns: 必须是数组`);
    else {
      for (const [i, p] of spec.patterns.entries()) {
        if (!isPlainObject(p)) errors.push(`${at}.patterns[${i}]: 必须是对象`);
        else if (typeof p.type !== 'string') errors.push(`${at}.patterns[${i}].type: 缺少必填字段`);
      }
    }
  }
}

/**
 * 校验一份 manifest，返回**全部**错误（空数组 = 合法）。
 *
 * @param {unknown} input 解析后的 JSON
 * @param {{ permissions?: string[], knownNames?: Iterable<string>, expectedId?: string }} [ctx]
 */
export function validateModManifest(input, ctx = {}) {
  const permissions = ctx.permissions ?? PERMISSIONS;
  const knownNames = ctx.knownNames ? new Set(ctx.knownNames) : null;
  const errors = [];
  if (!isPlainObject(input)) return ['manifest: 必须是 JSON 对象'];

  const modId = input.id;
  if (!isNonEmptyString(modId)) errors.push('id: 缺少必填字段');
  else {
    if (!MOD_ID_RE.test(modId)) errors.push(`id: 格式非法 "${modId}"`);
    if (ctx.expectedId !== undefined && modId !== ctx.expectedId) {
      errors.push(`id: 与目录名不一致（目录 ${ctx.expectedId}，manifest ${modId}）`);
    }
  }
  const id = isNonEmptyString(modId) ? modId : '';

  if (!isNonEmptyString(input.name)) errors.push('name: 缺少必填字段（展示名）');

  // ---- entry ----
  if (input.entry !== undefined) {
    const entry = input.entry;
    if (!isNonEmptyString(entry)) {
      errors.push('entry: 必须是非空字符串');
    } else if (entry.startsWith('/') || entry.startsWith('\\') || entry.includes('\\')) {
      errors.push(`entry: 必须是 mod 目录内的相对路径（不能绝对路径或含反斜杠），收到 "${entry}"`);
    } else {
      const segments = entry.split('/');
      let pathOk = true;
      for (const seg of segments) {
        if (seg === '' || seg === '.' || seg === '..' || !ENTRY_SEGMENT_RE.test(seg)) {
          errors.push(`entry: 路径段非法 "${seg}"（不允许 .. / . / 空段 / 空白或非法字符）`);
          pathOk = false;
          break;
        }
      }
      if (pathOk) {
        const fileName = segments[segments.length - 1];
        const stem = fileName.endsWith('.ts') ? fileName.slice(0, -'.ts'.length) : '';
        if (!fileName.endsWith('.ts') || stem === '' || stem === '.' || stem === '..') {
          errors.push(`entry: 必须是以 .ts 结尾的文件名（去掉 .ts 后不能是空 / . / ..），收到 "${entry}"`);
        }
      }
    }
  }

  // ---- dependencies / optionalDependencies ----
  for (const field of ['dependencies', 'optionalDependencies']) {
    const list = input[field];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      errors.push(`${field}: 必须是数组`);
      continue;
    }
    for (const [i, dep] of list.entries()) {
      if (typeof dep !== 'string') {
        errors.push(`${field}[${i}]: 必须是字符串`);
        continue;
      }
      if (!DEPENDENCY_RE.test(dep)) {
        errors.push(`${field}[${i}]: 依赖声明格式非法 "${dep}"（应为 <id> 或 <id>@<range>）`);
      }
    }
  }

  // ---- priority / timeoutMs ----
  if (input.priority !== undefined && !(typeof input.priority === 'number' && Number.isFinite(input.priority))) {
    errors.push('priority: 必须是有限数字');
  }
  if (
    input.timeoutMs !== undefined &&
    !(
      typeof input.timeoutMs === 'number' &&
      Number.isInteger(input.timeoutMs) &&
      input.timeoutMs >= 50 &&
      input.timeoutMs <= 120000
    )
  ) {
    errors.push('timeoutMs: 必须是 50~120000 的整数');
  }

  // ---- capabilities ----
  if (input.capabilities !== undefined) {
    if (!Array.isArray(input.capabilities)) errors.push('capabilities: 必须是数组');
    else {
      for (const [i, cap] of input.capabilities.entries()) {
        if (typeof cap !== 'string') errors.push(`capabilities[${i}]: 必须是字符串`);
        else if (!CAPABILITY_RE.test(cap)) errors.push(`capabilities[${i}]: 能力名格式非法 "${cap}"`);
      }
    }
  }

  // ---- permissions ----
  if (input.permissions !== undefined) {
    if (!Array.isArray(input.permissions)) errors.push('permissions: 必须是数组');
    else {
      const seen = new Set();
      for (const [i, p] of input.permissions.entries()) {
        if (typeof p !== 'string') errors.push(`permissions[${i}]: 必须是字符串`);
        else if (!permissions.includes(p)) errors.push(`permissions[${i}]: 未知权限 "${p}"`);
        else if (seen.has(p)) errors.push(`permissions[${i}]: 重复声明 "${p}"`);
        else seen.add(p);
      }
    }
  }

  // ---- overrides ----
  const overrideSet = new Set();
  if (input.overrides !== undefined) {
    if (!Array.isArray(input.overrides)) errors.push('overrides: 必须是数组');
    else {
      for (const [i, spec] of input.overrides.entries()) {
        if (typeof spec !== 'string') {
          errors.push(`overrides[${i}]: 必须是字符串`);
          continue;
        }
        const parsed = parseOverride(spec);
        if (!parsed) {
          errors.push(`overrides[${i}]: 格式应为 <目标名>#<字段>，收到 "${spec}"`);
          continue;
        }
        if (!OVERRIDE_FIELDS.includes(parsed.field)) {
          errors.push(`overrides[${i}]: 未知字段 "${parsed.field}"`);
          continue;
        }
        const target = normalizeOverrideTarget(parsed.target);
        const key = `${target}#${parsed.field}`;
        if (overrideSet.has(key)) errors.push(`overrides[${i}]: 重复声明 "${spec}"`);
        overrideSet.add(key);
        if (knownNames && !knownNames.has(target)) {
          errors.push(`overrides[${i}]: 目标不存在 "${parsed.target}"`);
        }
      }
    }
  }
  const isOverriding = (name, field) => overrideSet.has(`${normalizeOverrideTarget(name)}#${field}`);

  // ---- tiles ----
  const tileNames = new Set();
  if (input.tiles !== undefined) {
    if (!isPlainObject(input.tiles)) errors.push('tiles: 必须是对象');
    else {
      for (const [name, spec] of Object.entries(input.tiles)) {
        const at = `tiles["${name}"]`;
        if (!isModPrefixed(name, id)) errors.push(`${at}: tile 名必须带 "<modid>:" 前缀`);
        validateTileSpecLite(spec, at, errors);
        tileNames.add(name);
      }
    }
  }

  // ---- blocks ----
  const blockNames = new Set();
  if (input.blocks !== undefined) {
    if (!Array.isArray(input.blocks)) errors.push('blocks: 必须是数组');
    else {
      for (const [i, b] of input.blocks.entries()) {
        const at = `blocks[${i}]`;
        if (!isPlainObject(b)) {
          errors.push(`${at}: 必须是对象`);
          continue;
        }
        if (!isNonEmptyString(b.name)) errors.push(`${at}.name: 缺少必填字段`);
        else {
          if (!isModPrefixed(b.name, id)) errors.push(`${at}.name: 方块名必须带 "<modid>:" 前缀`);
          if (blockNames.has(b.name)) errors.push(`${at}.name: 方块名重复 "${b.name}"`);
          blockNames.add(b.name);
        }
        if (b.shape !== undefined && !BLOCK_SHAPES.includes(b.shape)) {
          errors.push(`${at}.shape: 未知形状 "${b.shape}"`);
        }
        if (b.sound !== undefined && !SOUND_MATERIALS.includes(b.sound)) {
          errors.push(`${at}.sound: 未知音效材质 "${b.sound}"`);
        }
        if (b.hardness !== undefined && !(typeof b.hardness === 'number' && b.hardness >= 0)) {
          errors.push(`${at}.hardness: 必须是非负数`);
        }
        if (!isPlainObject(b.tiles)) {
          errors.push(`${at}.tiles: 缺少必填字段（{ top, bottom?, side? }）`);
          continue;
        }
        if (!isNonEmptyString(b.tiles.top)) errors.push(`${at}.tiles.top: 缺少必填字段`);
        for (const face of ['top', 'bottom', 'side']) {
          const tile = b.tiles[face];
          if (tile === undefined) continue;
          if (typeof tile !== 'string') errors.push(`${at}.tiles.${face}: 必须是字符串`);
          else if (!tileNames.has(tile)) errors.push(`${at}.tiles.${face}: 引用了未定义的 tile "${tile}"`);
        }
      }
    }
  }

  // ---- recipes ----
  if (input.recipes !== undefined) {
    if (!Array.isArray(input.recipes)) errors.push('recipes: 必须是数组');
    else {
      const seen = new Set();
      for (const [i, r] of input.recipes.entries()) {
        const at = `recipes[${i}]`;
        if (!isPlainObject(r)) {
          errors.push(`${at}: 必须是对象`);
          continue;
        }
        if (!isNonEmptyString(r.id)) errors.push(`${at}.id: 缺少必填字段`);
        else {
          if (!isOverriding(r.id, 'recipe') && !isModPrefixed(r.id, id)) {
            errors.push(`${at}.id: 配方 id 必须带 "<modid>:" 前缀`);
          }
          if (seen.has(r.id)) errors.push(`${at}.id: 配方 id 重复 "${r.id}"`);
          seen.add(r.id);
        }
        const hasPattern = Array.isArray(r.pattern);
        const hasShapeless = Array.isArray(r.shapeless);
        if (hasPattern === hasShapeless) errors.push(`${at}: pattern 与 shapeless 必须二选一`);
        if (hasPattern) {
          const widths = new Set(r.pattern.map((row) => (typeof row === 'string' ? row.length : -1)));
          if (widths.size !== 1 || widths.has(-1)) errors.push(`${at}.pattern: 每行必须是等长字符串`);
        }
        if (!isPlainObject(r.result)) errors.push(`${at}.result: 缺少必填字段（{ material, count }）`);
        else {
          if (!isNonEmptyString(r.result.material)) errors.push(`${at}.result.material: 缺少必填字段`);
          if (!(typeof r.result.count === 'number' && r.result.count > 0)) {
            errors.push(`${at}.result.count: 必须是正数`);
          }
        }
      }
    }
  }

  // ---- 数值表 ----
  const tableChecks = [
    {
      key: 'smelting',
      label: '{ id, output }',
      field: 'smelt',
      check: (e, at) => {
        if (!isNonEmptyString(e.output)) errors.push(`${at}.output: 缺少必填字段（产物材料名）`);
      },
    },
    {
      key: 'fuels',
      label: '{ id, units }',
      field: 'fuel',
      check: (e, at) => {
        if (!(typeof e.units === 'number' && Number.isFinite(e.units) && e.units > 0)) {
          errors.push(`${at}.units: 必须是正数`);
        }
      },
    },
    {
      key: 'foods',
      label: '{ id, food, saturation }',
      field: 'food_value',
      check: (e, at) => {
        if (!(typeof e.food === 'number' && e.food >= 0)) errors.push(`${at}.food: 必须是非负数`);
        if (!(typeof e.saturation === 'number' && e.saturation >= 0)) errors.push(`${at}.saturation: 必须是非负数`);
      },
    },
    {
      key: 'flammables',
      label: '{ id, chance }',
      field: 'flammable',
      check: (e, at) => {
        if (!(typeof e.chance === 'number' && e.chance >= 0 && e.chance <= 1)) {
          errors.push(`${at}.chance: 必须是 0~1 的数`);
        }
      },
    },
  ];
  for (const table of tableChecks) {
    const list = input[table.key];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      errors.push(`${table.key}: 必须是数组`);
      continue;
    }
    const seen = new Set();
    for (const [i, e] of list.entries()) {
      const at = `${table.key}[${i}]`;
      if (!isPlainObject(e)) {
        errors.push(`${at}: 必须是对象（${table.label}）`);
        continue;
      }
      if (!isNonEmptyString(e.id)) errors.push(`${at}.id: 缺少必填字段`);
      else {
        if (!isOverriding(e.id, table.field) && !isModPrefixed(e.id, id)) {
          errors.push(`${at}.id: 名字必须带 "<modid>:" 前缀`);
        }
        if (seen.has(e.id)) errors.push(`${at}.id: 重复 "${e.id}"`);
        seen.add(e.id);
      }
      table.check(e, at);
    }
  }

  return errors;
}

/**
 * 从源码里收集「内置内容名」，供 `overrides` 目标存在性校验用。
 *
 * 口径是**宽松**的：把内置表源码里所有像标识符的字符串字面量都收进来
 * （方块名、物品名、配方 id、tile 名…）。这样：
 * - 新增内置内容不需要同步维护任何清单（不会误报）；
 * - 明显的拼写错误（`stnoe`）仍然会被拦住。
 * 它防的是手滑，不是恶意——恶意 mod 本来就与引擎同权限运行。
 */
export function collectBuiltinNames(root) {
  const files = ['src/world/blocks.ts', 'src/core/tuning.ts', 'src/player/smelting.ts', 'src/player/crafting.ts'];
  const names = new Set();
  for (const file of files) {
    let text;
    try {
      text = readFileSync(path.join(root, file), 'utf8');
    } catch {
      continue;
    }
    // 去掉行注释，避免注释里的示例名混进来（不影响宽松口径，只是少些噪声）
    const stripped = text.replace(/\/\/[^\n]*/g, '');
    // 引号字面量（方块名 / 配方 id / tile 名）
    for (const m of stripped.matchAll(/'([a-z0-9_]+(?::[a-z0-9_.-]+)?)'/g)) names.add(m[1]);
    // 表里的裸键（`FOOD_VALUES` / `FLAMMABLE` / `SMELT_RECIPES` 这类 `apple: { ... }`）
    for (const m of stripped.matchAll(/^\s{2}([a-z0-9_]+):/gm)) names.add(m[1]);
  }
  return names;
}
