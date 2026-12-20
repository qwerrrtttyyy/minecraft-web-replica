/**
 * mod 分发层（P2）的 manifest 类型与**纯函数**校验。
 *
 * 设计边界：
 * - 这里只描述「数据 mod 能声明什么」，不碰注册表、不碰图集、不 import three / DOM，
 *   因此构建期脚本（`scripts/check-mods.mjs`）与运行时（`src/plugins/dataMod.ts`）
 *   可以复用同一套语义；
 * - 校验一律**一次报出全部错误**（`string[]`，空数组 = 合法），而不是遇到第一个就抛，
 *   否则 mod 作者要来回改十几轮；
 * - 权限白名单由调用方注入（`ctx.permissions`）：`core/` 不能反向 import `services/` 的
 *   运行时值，否则依赖方向就反了。
 *
 * 字段口径以**实际类型**为准（`BlockDefinition` / `Recipe` / `SmeltEntry` /
 * `FuelEntry` / `FoodValueEntry` / `FlammableEntry`），例如熔炼条目是 `{ id, output }`
 * 而不是 `{ input, output, count }`，配方产物是 `{ material, count }` 而不是 `{ name, count }`。
 */

import type { TileSpec } from '../gfx/tileSpec';
import { validateTileSpec } from '../gfx/tileSpec';
import type { Recipe } from '../player/crafting';
import type { FuelEntry, SmeltEntry } from '../player/smelting';
import type { PluginPermission } from '../services/plugins/PluginContext';
import type { BlockShape, DropSpec, SoundMaterial } from '../world/blocks';
import type { FlammableEntry, FoodValueEntry } from './tuning';

/** mod id 格式：与 `PluginService.register` 的插件 id 正则保持一致 */
export const MOD_ID_RE = /^[a-z0-9][a-z0-9._:-]{1,63}$/;

/** 合法方块形状（与 `BLOCK_SHAPES` 同源，这里显式列一份供静态校验用） */
export const MOD_BLOCK_SHAPES: readonly BlockShape[] = ['cube', 'cross', 'slab', 'candle'];

/** 依赖声明语法：`<id>` 或 `<id>@<range>`（镜像 `parseDependency` 的基本形态） */
const MOD_DEPENDENCY_RE = /^[a-z0-9][a-z0-9._:-]{1,63}(@[^\s]+)?$/;

/** capability 名（不区分大小写） */
const MOD_CAPABILITY_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/i;

/** `entry` 的单个路径段 */
const MOD_ENTRY_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

/** 合法音效材质 */
export const MOD_SOUND_MATERIALS: readonly SoundMaterial[] = [
  'stone',
  'dirt',
  'wood',
  'sand',
  'glass',
  'cloth',
  'liquid',
  'plant',
];

/**
 * `overrides` 的字段名 → 被覆盖的注册表。
 *
 * 只允许覆盖「数值 / 配方类」条目：方块与纹理不能覆盖（id 只追加、图集格位不可回收），
 * 想换外观请注册自己的方块名。
 */
export const MOD_OVERRIDE_FIELDS = ['food_value', 'flammable', 'fuel', 'smelt', 'recipe'] as const;

export type ModOverrideField = (typeof MOD_OVERRIDE_FIELDS)[number];

/** 声明式方块：缺省字段由 `compileDataMod` 按形状补默认值，mod 作者不必写全 12 个布尔量 */
export interface ModBlock {
  /** 必须带 `<modid>:` 前缀 */
  name: string;
  /** 显示名，缺省用 `name` */
  label?: string;
  /** 缺省 `cube` */
  shape?: BlockShape;
  /** 三面纹理名，`bottom` / `side` 缺省取 `top` */
  tiles: { top: string; bottom?: string; side?: string };
  /** 缺省 1（生存模式挖掘耗时 ≈ hardness × 1.1 秒） */
  hardness?: number;
  /** 缺省 `stone` */
  sound?: SoundMaterial;
  solid?: boolean;
  opaque?: boolean;
  liquid?: boolean;
  transparentPass?: boolean;
  lightEmission?: number;
  crossHeight?: number;
  tint?: boolean;
  falling?: boolean;
  cullSame?: boolean;
  waterPlant?: boolean;
  /** 缺省 `[{ name: 'self' }]` */
  drops?: DropSpec[];
}

/** 一个数据 mod 的完整声明（`mods/<id>/mod.json` 的结构） */
export interface ModManifest {
  /** 必填，且必须与目录名一致 */
  id: string;
  /** 展示名 */
  name: string;
  version?: string;
  description?: string;
  /** 引擎插件 API 版本范围（semver），不满足则 enable 失败 */
  apiVersion?: string;
  /** 代码入口：mod 目录内相对路径，仅支持 `.ts`（不含 `..` / `.` / 空段 / 反斜杠） */
  entry?: string;
  /** 强依赖的 mod 声明（`<id>` 或 `<id>@<range>`） */
  dependencies?: string[];
  /** 可选依赖的 mod 声明 */
  optionalDependencies?: string[];
  /** 启用顺序：降序、同优先级按 id 升序 */
  priority?: number;
  /** 代码 mod 单次 hook / setup 超时毫秒数（50~120000） */
  timeoutMs?: number;
  /** 声明的能力名 */
  capabilities?: string[];
  permissions?: PluginPermission[];
  /** `<目标名>#<字段>`，如 `minecraft:stone#food_value` */
  overrides?: string[];
  tiles?: Record<string, TileSpec>;
  blocks?: ModBlock[];
  recipes?: Recipe[];
  smelting?: SmeltEntry[];
  fuels?: FuelEntry[];
  foods?: FoodValueEntry[];
  flammables?: FlammableEntry[];
}

/** 校验上下文：白名单与已知名字都由调用方注入（纯函数，不做 IO） */
export interface ModValidateContext {
  /** 合法权限名（运行时传 `PLUGIN_PERMISSIONS`，构建期脚本传自己的镜像表） */
  permissions: readonly string[];
  /** 已知内容名（内置 + 其它 mod）：`overrides` 的目标必须在这里 */
  knownNames?: readonly string[];
  /** 期望的 mod id（目录名）；不传则跳过一致性检查 */
  expectedId?: string;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** 名字是否带 `<modId>:` 前缀（前缀后面必须有内容） */
export function isModPrefixed(name: string, modId: string): boolean {
  return name.startsWith(`${modId}:`) && name.length > modId.length + 1;
}

/** 把 `minecraft:stone` 归一成内置裸名 `stone`（内置方块名不带命名空间） */
export function normalizeOverrideTarget(target: string): string {
  return target.startsWith('minecraft:') ? target.slice('minecraft:'.length) : target;
}

/** 拆 `<目标名>#<字段>`；格式非法返回 null */
export function parseOverride(spec: string): { target: string; field: string } | null {
  const at = spec.lastIndexOf('#');
  if (at <= 0 || at === spec.length - 1) return null;
  const target = spec.slice(0, at);
  const field = spec.slice(at + 1);
  if (!/^[A-Za-z0-9_.:-]+$/.test(target) || !/^[a-z_]+$/.test(field)) return null;
  return { target, field };
}

/**
 * 校验 manifest，返回**全部**错误。
 *
 * 错误串统一 `<路径>: <原因>`，路径用 `blocks[0].tiles.top` 这种点号索引，
 * 方便 mod 作者按路径定位（与 `validateTileSpec` 的约定一致）。
 */
export function validateModManifest(input: unknown, ctx: ModValidateContext): string[] {
  const errors: string[] = [];
  if (!isPlainObject(input)) return ['manifest: 必须是 JSON 对象'];

  const modId = input.id;
  if (!isNonEmptyString(modId)) {
    errors.push('id: 缺少必填字段');
  } else {
    if (!MOD_ID_RE.test(modId)) errors.push(`id: 格式非法 "${modId}"（${MOD_ID_RE}）`);
    if (ctx.expectedId !== undefined && modId !== ctx.expectedId) {
      errors.push(`id: 与目录名不一致（目录 ${ctx.expectedId}，manifest ${modId}）`);
    }
  }
  const id = isNonEmptyString(modId) ? modId : '';

  if (!isNonEmptyString(input.name)) errors.push('name: 缺少必填字段（展示名）');
  if (input.version !== undefined && !isNonEmptyString(input.version)) errors.push('version: 必须是非空字符串');
  if (input.apiVersion !== undefined && !isNonEmptyString(input.apiVersion)) {
    errors.push('apiVersion: 必须是非空字符串');
  }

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
        if (seg === '' || seg === '.' || seg === '..' || !MOD_ENTRY_SEGMENT_RE.test(seg)) {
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
  for (const field of ['dependencies', 'optionalDependencies'] as const) {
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
      if (!MOD_DEPENDENCY_RE.test(dep)) {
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
        else if (!MOD_CAPABILITY_RE.test(cap)) errors.push(`capabilities[${i}]: 能力名格式非法 "${cap}"`);
      }
    }
  }

  // ---- 权限 ----
  const perms = input.permissions;
  const permSet = new Set<string>();
  if (perms !== undefined) {
    if (!Array.isArray(perms)) errors.push('permissions: 必须是数组');
    else {
      for (const [i, p] of perms.entries()) {
        if (typeof p !== 'string') {
          errors.push(`permissions[${i}]: 必须是字符串`);
          continue;
        }
        if (!ctx.permissions.includes(p)) {
          errors.push(`permissions[${i}]: 未知权限 "${p}"（合法值：${ctx.permissions.join(' / ')}）`);
          continue;
        }
        if (permSet.has(p)) errors.push(`permissions[${i}]: 重复声明 "${p}"`);
        permSet.add(p);
      }
    }
  }

  // ---- overrides ----
  const overrideSet = new Set<string>();
  const overrides = input.overrides;
  if (overrides !== undefined) {
    if (!Array.isArray(overrides)) errors.push('overrides: 必须是数组');
    else {
      for (const [i, spec] of overrides.entries()) {
        if (typeof spec !== 'string') {
          errors.push(`overrides[${i}]: 必须是字符串`);
          continue;
        }
        const parsed = parseOverride(spec);
        if (!parsed) {
          errors.push(`overrides[${i}]: 格式应为 <目标名>#<字段>，收到 "${spec}"`);
          continue;
        }
        if (!(MOD_OVERRIDE_FIELDS as readonly string[]).includes(parsed.field)) {
          errors.push(`overrides[${i}]: 未知字段 "${parsed.field}"（合法值：${MOD_OVERRIDE_FIELDS.join(' / ')}）`);
          continue;
        }
        const target = normalizeOverrideTarget(parsed.target);
        const key = `${target}#${parsed.field}`;
        if (overrideSet.has(key)) errors.push(`overrides[${i}]: 重复声明 "${spec}"`);
        overrideSet.add(key);
        if (ctx.knownNames && !ctx.knownNames.includes(target)) {
          errors.push(`overrides[${i}]: 目标不存在 "${parsed.target}"（既不是内置条目，也不是任何 mod 声明的内容）`);
        }
      }
    }
  }
  /** 该条目是否声明了覆盖（覆盖目标豁免 `<modid>:` 前缀要求） */
  const isOverriding = (name: string, field: ModOverrideField): boolean =>
    overrideSet.has(`${normalizeOverrideTarget(name)}#${field}`);

  // ---- tiles ----
  const tiles = input.tiles;
  const tileNames = new Set<string>();
  if (tiles !== undefined) {
    if (!isPlainObject(tiles)) errors.push('tiles: 必须是对象（tile 名 → TileSpec）');
    else {
      for (const [name, spec] of Object.entries(tiles)) {
        const at = `tiles["${name}"]`;
        if (!isModPrefixed(name, id)) errors.push(`${at}: tile 名必须带 "<modid>:" 前缀（${id}:xxx）`);
        for (const e of validateTileSpec(spec)) errors.push(`${at}.${e}`);
        tileNames.add(name);
      }
    }
  }

  // ---- blocks ----
  const blocks = input.blocks;
  const blockNames = new Set<string>();
  if (blocks !== undefined) {
    if (!Array.isArray(blocks)) errors.push('blocks: 必须是数组');
    else {
      for (const [i, b] of blocks.entries()) {
        const at = `blocks[${i}]`;
        if (!isPlainObject(b)) {
          errors.push(`${at}: 必须是对象`);
          continue;
        }
        const name = b.name;
        if (!isNonEmptyString(name)) {
          errors.push(`${at}.name: 缺少必填字段`);
        } else {
          if (!isModPrefixed(name, id)) errors.push(`${at}.name: 方块名必须带 "<modid>:" 前缀（${id}:xxx）`);
          if (blockNames.has(name)) errors.push(`${at}.name: 方块名重复 "${name}"`);
          blockNames.add(name);
        }
        if (b.shape !== undefined && !(MOD_BLOCK_SHAPES as readonly string[]).includes(String(b.shape))) {
          errors.push(`${at}.shape: 未知形状 "${String(b.shape)}"（合法值：${MOD_BLOCK_SHAPES.join(' / ')}）`);
        }
        if (b.sound !== undefined && !(MOD_SOUND_MATERIALS as readonly string[]).includes(String(b.sound))) {
          errors.push(`${at}.sound: 未知音效材质 "${String(b.sound)}"（合法值：${MOD_SOUND_MATERIALS.join(' / ')}）`);
        }
        if (b.hardness !== undefined && !(typeof b.hardness === 'number' && b.hardness >= 0)) {
          errors.push(`${at}.hardness: 必须是非负数`);
        }
        const t = b.tiles;
        if (!isPlainObject(t)) {
          errors.push(`${at}.tiles: 缺少必填字段（{ top, bottom?, side? }）`);
        } else {
          if (!isNonEmptyString(t.top)) errors.push(`${at}.tiles.top: 缺少必填字段`);
          for (const face of ['top', 'bottom', 'side'] as const) {
            const tile = t[face];
            if (tile === undefined) continue;
            if (typeof tile !== 'string') {
              errors.push(`${at}.tiles.${face}: 必须是字符串`);
              continue;
            }
            // 只允许引用本 mod 自己声明的 tile：引用内置纹理会让「mod 删了纹理还在」变成隐式契约
            if (!tileNames.has(tile)) {
              errors.push(`${at}.tiles.${face}: 引用了未定义的 tile "${tile}"（先在 tiles 里声明）`);
            }
          }
        }
      }
    }
  }

  // ---- recipes ----
  const recipes = input.recipes;
  const recipeIds = new Set<string>();
  if (recipes !== undefined) {
    if (!Array.isArray(recipes)) errors.push('recipes: 必须是数组');
    else {
      for (const [i, r] of recipes.entries()) {
        const at = `recipes[${i}]`;
        if (!isPlainObject(r)) {
          errors.push(`${at}: 必须是对象`);
          continue;
        }
        if (!isNonEmptyString(r.id)) {
          errors.push(`${at}.id: 缺少必填字段`);
        } else {
          if (!isOverriding(r.id, 'recipe') && !isModPrefixed(r.id, id)) {
            errors.push(`${at}.id: 配方 id 必须带 "<modid>:" 前缀（${id}:xxx）`);
          }
          if (recipeIds.has(r.id)) errors.push(`${at}.id: 配方 id 重复 "${r.id}"`);
          recipeIds.add(r.id);
        }
        const hasPattern = Array.isArray(r.pattern);
        const hasShapeless = Array.isArray(r.shapeless);
        if (hasPattern === hasShapeless) {
          errors.push(`${at}: pattern（有序）与 shapeless（无序）必须二选一`);
        }
        if (hasPattern) {
          const rows = r.pattern as unknown[];
          const widths = new Set(rows.map((row) => (typeof row === 'string' ? row.length : -1)));
          if (widths.size !== 1 || widths.has(-1)) errors.push(`${at}.pattern: 每行必须是等长字符串`);
        }
        const result = r.result;
        if (!isPlainObject(result)) errors.push(`${at}.result: 缺少必填字段（{ material, count }）`);
        else {
          if (!isNonEmptyString(result.material)) errors.push(`${at}.result.material: 缺少必填字段`);
          if (!(typeof result.count === 'number' && result.count > 0)) errors.push(`${at}.result.count: 必须是正数`);
        }
      }
    }
  }

  // ---- smelting / fuels / foods / flammables ----
  const smelting = input.smelting;
  if (smelting !== undefined) {
    if (!Array.isArray(smelting)) errors.push('smelting: 必须是数组');
    else {
      const seen = new Set<string>();
      for (const [i, e] of smelting.entries()) {
        const at = `smelting[${i}]`;
        if (!isPlainObject(e)) {
          errors.push(`${at}: 必须是对象（{ id, output }）`);
          continue;
        }
        if (!isNonEmptyString(e.id)) errors.push(`${at}.id: 缺少必填字段（输入材料名）`);
        else {
          if (!isOverriding(e.id, 'smelt') && !isModPrefixed(e.id, id)) {
            errors.push(`${at}.id: 材料名必须带 "<modid>:" 前缀（${id}:xxx）`);
          }
          if (seen.has(e.id)) errors.push(`${at}.id: 熔炼输入重复 "${e.id}"`);
          seen.add(e.id);
        }
        if (!isNonEmptyString(e.output)) errors.push(`${at}.output: 缺少必填字段（产物材料名）`);
      }
    }
  }

  const fuels = input.fuels;
  if (fuels !== undefined) {
    if (!Array.isArray(fuels)) errors.push('fuels: 必须是数组');
    else {
      const seen = new Set<string>();
      for (const [i, e] of fuels.entries()) {
        const at = `fuels[${i}]`;
        if (!isPlainObject(e)) {
          errors.push(`${at}: 必须是对象（{ id, units }）`);
          continue;
        }
        if (!isNonEmptyString(e.id)) errors.push(`${at}.id: 缺少必填字段（燃料材料名）`);
        else {
          if (!isOverriding(e.id, 'fuel') && !isModPrefixed(e.id, id)) {
            errors.push(`${at}.id: 材料名必须带 "<modid>:" 前缀（${id}:xxx）`);
          }
          if (seen.has(e.id)) errors.push(`${at}.id: 燃料重复 "${e.id}"`);
          seen.add(e.id);
        }
        if (!(typeof e.units === 'number' && Number.isFinite(e.units) && e.units > 0)) {
          errors.push(`${at}.units: 必须是正数（可烧炼件数）`);
        }
      }
    }
  }

  const foods = input.foods;
  if (foods !== undefined) {
    if (!Array.isArray(foods)) errors.push('foods: 必须是数组');
    else {
      const seen = new Set<string>();
      for (const [i, e] of foods.entries()) {
        const at = `foods[${i}]`;
        if (!isPlainObject(e)) {
          errors.push(`${at}: 必须是对象（{ id, food, saturation }）`);
          continue;
        }
        if (!isNonEmptyString(e.id)) errors.push(`${at}.id: 缺少必填字段（物品名）`);
        else {
          if (!isOverriding(e.id, 'food_value') && !isModPrefixed(e.id, id)) {
            errors.push(`${at}.id: 物品名必须带 "<modid>:" 前缀（${id}:xxx）`);
          }
          if (seen.has(e.id)) errors.push(`${at}.id: 食物值重复 "${e.id}"`);
          seen.add(e.id);
        }
        if (!(typeof e.food === 'number' && e.food >= 0)) errors.push(`${at}.food: 必须是非负数`);
        if (!(typeof e.saturation === 'number' && e.saturation >= 0)) errors.push(`${at}.saturation: 必须是非负数`);
      }
    }
  }

  const flammables = input.flammables;
  if (flammables !== undefined) {
    if (!Array.isArray(flammables)) errors.push('flammables: 必须是数组');
    else {
      const seen = new Set<string>();
      for (const [i, e] of flammables.entries()) {
        const at = `flammables[${i}]`;
        if (!isPlainObject(e)) {
          errors.push(`${at}: 必须是对象（{ id, chance }）`);
          continue;
        }
        if (!isNonEmptyString(e.id)) errors.push(`${at}.id: 缺少必填字段（方块名）`);
        else {
          if (!isOverriding(e.id, 'flammable') && !isModPrefixed(e.id, id)) {
            errors.push(`${at}.id: 方块名必须带 "<modid>:" 前缀（${id}:xxx）`);
          }
          if (seen.has(e.id)) errors.push(`${at}.id: 可燃表重复 "${e.id}"`);
          seen.add(e.id);
        }
        if (!(typeof e.chance === 'number' && e.chance >= 0 && e.chance <= 1)) {
          errors.push(`${at}.chance: 必须是 0~1 的数`);
        }
      }
    }
  }

  return errors;
}
