/**
 * 代码 mod 唯一公开 API 入口：入口文件只能 `import type` 本模块（静态边界由
 * `check:mods` 校验），不得引用其它 `src/` 内部模块。
 */

import type { PluginContext } from '../services/plugins';

export type { PluginContext, PluginDefinition, PluginManifest, PluginPermission } from '../services/plugins';

/** 代码 mod 入口默认导出的契约：只有 setup，不声明 manifest / 权限 */
export interface ModCode {
  setup(ctx: PluginContext): void | (() => void) | Promise<void | (() => void)>;
}
