/**
 * 内容注册表（mod 系统的数据表注册口）。
 *
 * 配方 / 熔炼 / 燃料 / 食物 / 可燃表共用同一套形状，第三方 mod 经
 * CraftAPI 追加条目时行为一致：
 *
 * - `register(entry)`：键重复直接抛错，并在错误里报出冲突的两个来源；
 * - `register(entry, { override: true })`：显式覆盖内置条目；
 * - `all() / get(id) / has(id)`：只读查询。
 *
 * 覆盖默认报错而不是静默替换——mod 之间撞键时，静默覆盖会变成「谁后加载谁说了算」
 * 的隐式规则，出问题无从排查。manifest 驱动的 override 声明是后续的事，
 * 这一层只提供能力。
 *
 * 纯数据模块：不依赖 three / DOM，可编译进快照测试。
 */

/** 注册表条目：必须有稳定键（配方 id、材料名等） */
export interface RegistryEntry {
  id: string;
}

export interface RegisterOptions {
  /** 显式覆盖同键条目；不传则重复注册抛错 */
  override?: boolean;
  /** 注册来源（插件 id / 'builtin'），只用于冲突报错文案 */
  source?: string;
}

export interface ContentRegistry<T extends RegistryEntry> {
  register(entry: T, options?: RegisterOptions): T;
  /** 已注册条目：按优先级降序（同优先级按注册顺序），无优先级时即注册顺序 */
  all(): readonly T[];
  get(id: string): T | undefined;
  has(id: string): boolean;
  readonly size: number;
}

export interface RegistryOptions<T extends RegistryEntry> {
  /** 错误文案里的表名，如「配方」「熔炼配方」 */
  kind: string;
  /** 初始条目（内置表），来源记为 seedSource */
  seed?: readonly T[];
  /** seed 的来源标注，默认 'builtin' */
  seedSource?: string;
  /** 排序优先级：数值大的排在前面，匹配时先命中（默认全部为 0） */
  priorityOf?: (entry: T) => number;
}

interface EntryRecord<T> {
  value: T;
  /** 插入序号：覆盖时保留原序号，保证排序确定性 */
  seq: number;
  source: string;
}

/**
 * 建一个注册表。
 *
 * 排序视图在写入时重建（注册是低频操作），匹配热路径只顺序遍历，
 * 不允许在每次匹配时排序。
 */
export function createRegistry<T extends RegistryEntry>(options: RegistryOptions<T>): ContentRegistry<T> {
  const kind = options.kind;
  const priorityOf = options.priorityOf;
  const records = new Map<string, EntryRecord<T>>();
  let view: readonly T[] = [];
  let nextSeq = 0;

  const rebuild = () => {
    const list = [...records.values()];
    if (priorityOf) {
      // 同优先级按插入顺序（seq 升序），结果与 Map 迭代顺序无关
      list.sort((a, b) => priorityOf(b.value) - priorityOf(a.value) || a.seq - b.seq);
    } else {
      list.sort((a, b) => a.seq - b.seq);
    }
    view = list.map((r) => r.value);
  };

  const registry: ContentRegistry<T> = {
    register(entry, opts) {
      const id = entry?.id;
      if (typeof id !== 'string' || id.length === 0) throw new Error(`${kind}条目缺少 id`);
      const source = opts?.source ?? 'unknown';
      const existing = records.get(id);
      if (existing && !opts?.override) {
        throw new Error(
          `${kind} id 重复: ${id}（已由 ${existing.source} 注册，本次来自 ${source}；如需覆盖请传 { override: true }）`,
        );
      }
      records.set(id, { value: entry, seq: existing ? existing.seq : nextSeq++, source });
      rebuild();
      return entry;
    },
    all: () => view,
    get: (id) => records.get(id)?.value,
    has: (id) => records.has(id),
    get size() {
      return records.size;
    },
  };

  for (const entry of options.seed ?? []) registry.register(entry, { source: options.seedSource ?? 'builtin' });
  return registry;
}
