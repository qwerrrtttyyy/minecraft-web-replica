import type { PluginDefinition } from '../../services/plugins';
import { armorPlugin } from './armor';
import { autosavePlugin } from './autosave';
import { botanyExpansionPlugin } from './botanyExpansion';
import { swayPlantsPlugin } from './botanySway';
import { enchantingPlugin } from './enchanting';
import { hudFeedbackPlugin } from './hudFeedback';
import { logsPlugin } from './logs';
import { multiplayerPlugin } from './multiplayer';
import { toolsPlugin } from './tools';
import { wasmMonitorPlugin } from './wasmMonitor';

/** 组装根默认启用的一等公民插件；实际启用顺序由 manifest.priority 决定 */
export const builtinPlugins: PluginDefinition[] = [
  autosavePlugin,
  hudFeedbackPlugin,
  armorPlugin,
  toolsPlugin,
  enchantingPlugin,
  botanyExpansionPlugin,
  swayPlantsPlugin,
  wasmMonitorPlugin,
  multiplayerPlugin,
  logsPlugin,
];

/**
 * 构建期合入的数据 mod（`mods/<id>/mod.json` → `src/plugins/generated.ts`）。
 *
 * 与 `builtinPlugins` **必须分开注册**：内置插件走 `registerBuiltin`（可信，可拿
 * BuiltinDeps），mod 走公开的 `register`（不打 trusted、权限按 manifest 裁剪）。
 * 两者的启用时机相同——都在组装根 `commitStagedEdits` 之前。
 */
export { modPlugins } from '../generated';
