/**
 * 代码 mod 编译器：把 `ModManifest` 与静态打包的 `ModCode` 合成同一个 `PluginDefinition`。
 *
 * - `mod.json` 是 manifest 唯一来源：只透传插件字段，不把 `entry` / `name` /
 *   `overrides` / 数据表等 mod-only 字段带进 `PluginManifest`；
 * - setup 先执行声明式数据注册，再执行代码入口的 `setup`；任一步抛错都向上传播，
 *   由 `PluginService` 把整个 mod 标为 failed（失败隔离）；
 * - 两者返回的 teardown 合并后逆序执行，单个失败被捕获并记录，不阻断其余清理。
 */

import type { ModManifest } from '../core/modManifest';
import type { PluginDefinition, PluginManifest, PluginService } from '../services/plugins';
import { compileDataMod } from './dataMod';
import type { ModCode } from './modApi';

/** 把声明数据与代码入口编译成一个插件定义（仍走公开 PluginService.register） */
export function compileCodeMod(manifest: ModManifest, code: ModCode): PluginDefinition {
  const pluginManifest: PluginManifest = {
    id: manifest.id,
    version: manifest.version,
    description: manifest.description ?? manifest.name,
    permissions: manifest.permissions ? [...manifest.permissions] : [],
    dependencies: manifest.dependencies ? [...manifest.dependencies] : undefined,
    optionalDependencies: manifest.optionalDependencies ? [...manifest.optionalDependencies] : undefined,
    apiVersion: manifest.apiVersion,
    priority: manifest.priority,
    timeoutMs: manifest.timeoutMs,
    capabilities: manifest.capabilities ? [...manifest.capabilities] : undefined,
  };

  return {
    manifest: pluginManifest,
    async setup(ctx) {
      const dataResult = await compileDataMod(manifest).setup?.(ctx);
      const dataTeardowns = typeof dataResult === 'function' ? [dataResult] : [];
      const codeResult = await code.setup(ctx);
      const teardowns = [...dataTeardowns, ...(typeof codeResult === 'function' ? [codeResult] : [])];
      return composeTeardowns(teardowns);
    },
  };
}

/** 收集多个 teardown 并逆序执行；单个抛错只记录，不阻断其余清理 */
export function composeTeardowns(fns: readonly (() => void)[]): () => void {
  return () => {
    for (const fn of [...fns].reverse()) {
      try {
        fn();
      } catch (e) {
        console.error('[code-mod] teardown 失败', e);
      }
    }
  };
}

/** mod 启用顺序：priority 降序、同优先级 id 升序；返回新数组，不修改入参 */
export function orderMods(defs: readonly PluginDefinition[]): PluginDefinition[] {
  return [...defs].sort(
    (a, b) =>
      (b.manifest.priority ?? 0) - (a.manifest.priority ?? 0) || a.manifest.id.localeCompare(b.manifest.id, 'en'),
  );
}

/** 先全部注册（让依赖记录可见，避免 '依赖未注册'），再按 `orderMods` 顺序逐个启用。
 *
 * 方块 id 分配顺序 = 实际启用顺序（priority 降序、同优先级 id 升序）；依赖由
 * `PluginService.enable` 内部递归先启用，不改变现有依赖语义。必须在
 * `world.commitStagedEdits()` 之前完成，否则插件方块未注册时暂存差分无法解析。
 * 绝不走 `registerBuiltin()`：权限仍按 manifest 裁剪。
 */
export async function enableMods(
  plugins: Pick<PluginService, 'register' | 'enable'>,
  defs: readonly PluginDefinition[],
): Promise<void> {
  for (const def of defs) plugins.register(def);
  for (const def of orderMods(defs)) await plugins.enable(def.manifest.id);
}
