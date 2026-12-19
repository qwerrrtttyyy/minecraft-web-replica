/**
 * MaterialId → 显示名 / 图标 的统一解析。
 *
 * 配方与注册表的历史约定不统一：方块用裸名（`oak_planks`），物品**多数**带
 * `item:` 前缀，但熔炼 / 燃料 / 掉落表里又存在裸物品名（`beef`、`coal`）。
 * 各面板若只按「有前缀=物品，无前缀=方块」二分，裸物品名就会查不到方块而渲染
 * 空 src（浏览器显示破图）。这里集中一次收窄：方块优先，其次物品，都没有才回退原名。
 */

import type { TextureAtlas } from '../gfx/atlas';
import type { MaterialId } from '../player/crafting';
import { itemDef } from '../player/survival';
import type { BlockRegistry } from '../world/blocks';

/** 材料显示名：`item:` 前缀 / 裸物品名 / 方块名 三种写法都能给出中文标签 */
export function materialLabel(material: MaterialId, registry: BlockRegistry): string {
  if (material.startsWith('item:')) return itemDef(material.slice(5))?.label ?? material;
  return registry.byNameGet(material)?.label ?? itemDef(material)?.label ?? material;
}

/** 材料图标 DataURL：方块用等距图，物品用扁平精灵；解析失败返回空串由调用方兜底 */
export function materialIcon(material: MaterialId, atlas: TextureAtlas, registry: BlockRegistry, size = 48): string {
  if (material.startsWith('item:')) {
    const item = itemDef(material.slice(5));
    return item ? atlas.itemIcon(item.tile, size).toDataURL() : '';
  }
  const def = registry.byNameGet(material);
  if (def) return atlas.icon(def, size).toDataURL();
  // 裸物品名（熔炼产物 / 燃料 / 掉落表）
  const item = itemDef(material);
  return item ? atlas.itemIcon(item.tile, size).toDataURL() : '';
}
