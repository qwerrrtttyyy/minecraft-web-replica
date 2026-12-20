/**
 * 此文件由 scripts/generate-mods.mjs 生成，请勿手工编辑。
 *
 * 源：mods/<modid>/mod.json（生成顺序按 mod id 升序；运行时启用 / 方块 id 分配按 priority 降序、同优先级 id 升序）
 * 重新生成：npm run generate:mods（npm run build 前由 prebuild 自动执行）
 * 校验：npm run check:mods（生成物与源不同步即失败）
 *
 * 本文件不参与 biome 格式检查：内容是 JSON 序列化结果，格式化只会让 diff 变噪声。
 */
import type { ModManifest } from '../core/modManifest';
import type { PluginDefinition } from '../services/plugins';
import { compileDataMod } from './dataMod';
import { compileCodeMod } from './codeMod';
import modEntry0 from '../../mods/demo_code/index';

/** 构建期扫描到的 mod 声明 */
export const modManifests: ModManifest[] = [
  {
    "id": "demo",
    "name": "Demo Mod",
    "version": "1.0.0",
    "description": "P2 分发层示例 mod：一个新方块 + 参数化纹理 + 合成配方 + 熔炼 + 食物值 + 显式 override",
    "apiVersion": "^2.1.0",
    "permissions": [
      "blocks:register",
      "recipes:register",
      "tuning:register"
    ],
    "overrides": [
      "minecraft:apple#food_value"
    ],
    "tiles": {
      "demo:ruby_block": {
        "base": "#8e1b1b",
        "noise": 0.08,
        "patterns": [
          {
            "type": "speckle",
            "color": "#ff6b6b",
            "density": 0.3,
            "seed": 7
          },
          {
            "type": "border",
            "color": "#5c0f0f",
            "width": 1
          }
        ]
      }
    },
    "blocks": [
      {
        "name": "demo:ruby_block",
        "label": "红宝石块",
        "shape": "cube",
        "tiles": {
          "top": "demo:ruby_block",
          "bottom": "demo:ruby_block",
          "side": "demo:ruby_block"
        },
        "hardness": 3,
        "sound": "stone"
      }
    ],
    "recipes": [
      {
        "id": "demo:ruby_block",
        "label": "红宝石块",
        "shapeless": [
          "cobblestone",
          "cobblestone",
          "cobblestone",
          "glass"
        ],
        "result": {
          "material": "demo:ruby_block",
          "count": 1
        },
        "priority": 0
      }
    ],
    "smelting": [
      {
        "id": "demo:ruby_block",
        "output": "glass"
      }
    ],
    "foods": [
      {
        "id": "apple",
        "food": 6,
        "saturation": 3.6
      }
    ]
  },
  {
    "id": "demo_code",
    "name": "Demo Code",
    "version": "1.0.0",
    "apiVersion": "^2.1.0",
    "entry": "index.ts",
    "permissions": []
  },
];

/**
 * 供组装根注册的插件定义：代码 mod 由 compileCodeMod 合并声明数据与入口 setup，
 * 其余由 compileDataMod 按 tile → block → 配方 → 熔炼 → 燃料 → 食物 → 可燃表 的固定顺序合成。
 */
export const modPlugins: PluginDefinition[] = modManifests.map((m, index) => {
  switch (index) {
    case 1:
      return compileCodeMod(m, modEntry0);
    default:
      return compileDataMod(m);
  }
});
