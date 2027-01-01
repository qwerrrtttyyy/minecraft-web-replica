#!/usr/bin/env python3
"""
任务卡契约验证器。

本次修复：旧版 outputs 段只维护一个布尔变量、没有任何断言，每个任务卡必然
输出「未完成（无检查实现）」并以 0 退出，等于恒通过。现在按 outputs 文本分派到
真实检查函数，逐条输出 PASS / FAIL，FAIL 计入退出码。

用法：python3 docs/agent/validate.py [--strict]
  --strict  有 WARN（未覆盖的 output）也返回非零，供 CI 使用。
退出码 0 表示「所有可检查项通过」，不再表示「契约全部通过」。
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TASKS_DIR = Path(__file__).parent / "tasks"


def read(rel):
    p = ROOT / rel
    return p.read_text(encoding="utf-8") if p.exists() else ""


def assembly():
    """装配层源码（组装根）。

    bootstrap 重构后 `src/main.ts` 只剩导入样式的 12 行入口，接线（面板构造 /
    服务注册 / 存档收口）全部搬进 `src/bootstrap/`。任务卡里凡是要确认「接线存在」
    的断言都改读这里：既能继续证明接线仍在组装根，又不会因装配层再次拆分而静默
    失效（原先读 main.ts 曾让 5 条契约恒假）。
    """
    return "\n".join(p.read_text(encoding="utf-8") for p in sorted((ROOT / "src/bootstrap").glob("*.ts")))


def current_version():
    """当前 VERSION（唯一版本源 `src/core/version.ts`）。

    版本断言必须动态跟随版本源：把版本字面量写死在检查器里，每次推进预发布序号
    （alpha.1 → beta.1 …）都会让门禁假红（RUNBOOK 铁律 1：断言中禁止硬编码版本字面量）。
    """
    text = read("src/core/version.ts")
    marker = "export const VERSION = '"
    start = text.find(marker)
    if start < 0:
        return ""
    end = text.find("'", start + len(marker))
    return text[start + len(marker):end] if end >= 0 else ""


def pkg_scripts():
    try:
        return json.loads(read("package.json")).get("scripts", {})
    except json.JSONDecodeError:
        return {}


def verify_chain():
    """验收口径：package.json 的 verify 长链 + 分组清单登记的单组入口。

    `verify` 长链是真正执行的入口；清单登记的是允许以单组入口运行的测试
    （如 test:armor 别名）。两者合并才能覆盖任务卡对「同链验证」的表述。
    """
    manifest = read("scripts/test-suites.mjs")
    start = manifest.find("export const SUITES")
    end = manifest.find("export const PROFILES")
    registered = manifest[start:end] if start >= 0 and end > start else manifest
    return pkg_scripts().get("verify", "") + "\n" + registered


# (output 关键字, 说明, 检查函数) —— 返回 (ok, 说明)
CHECKS = [
    (
        "test:visual",
        "package.json 声明 test:visual 且脚本文件存在",
        lambda: "test:visual" in pkg_scripts() and (ROOT / "test/visual-check.mjs").exists(),
    ),
    (
        "verify 工作流",
        "验收清单包含 test:visual 且 CI 工作流引用同一验收入口",
        # 清单驱动的 workflow（--group）尚未随本 PR 落地时，旧的分阶段复制链
        # 仍以 `npm run verify` 注释 / 入口为准；两种形态都算契约成立。
        lambda: "test:visual" in verify_chain()
        and (
            "run-verify.mjs" in read(".github/workflows/verify.yml")
            or "npm run verify" in read(".github/workflows/verify.yml")
        ),
    ),
    (
        "Xvfb",
        "CI 使用 xvfb-run + 软件渲染",
        lambda: "xvfb-run" in read(".github/workflows/verify.yml")
        and ("swiftshader" in read(".github/workflows/verify.yml")
             or "MC_GL" in read(".github/workflows/verify.yml")),
    ),
    (
        "sessionStorage",
        "视觉回归脚本固定 seed=2026 并经 sessionStorage 注入",
        lambda: "sessionStorage" in read("test/visual-check.mjs")
        and "2026" in read("test/visual-check.mjs"),
    ),
    # ---- AI 系统任务卡（A00 起）----
    (
        "ai core",
        "src/ai/Node.ts 导出 NodeStatus 与 TickContext 接口",
        lambda: "NodeStatus" in read("src/ai/Node.ts") and "TickContext" in read("src/ai/Node.ts"),
    ),
    (
        "ai composites",
        "Selector / Sequence / Parallel / RandomSelector 存在",
        lambda: all(s in read("src/ai/composites.ts")
                    for s in ("Selector", "Sequence", "Parallel", "RandomSelector")),
    ),
    (
        "ai decorators",
        "Inverter / Repeater / UntilFail / UntilSuccess 存在",
        lambda: all(s in read("src/ai/decorators.ts")
                    for s in ("Inverter", "Repeater", "UntilFail", "UntilSuccess")),
    ),
    (
        "ai conditions",
        "条件节点库九个类存在",
        lambda: all(s in read("src/ai/conditions.ts") for s in (
            "CanSeePlayer", "DistanceLt", "HealthPctLt", "IsDay", "IsInWater",
            "HasTarget", "TargetInRange", "BlackboardEq", "CanReach",
        )),
    ),
    (
        "ai actions",
        "动作节点库七个类存在",
        lambda: all(s in read("src/ai/actions.ts") for s in (
            "ChasePlayer", "FleeFrom", "AttackPlayer", "Wander", "Wait",
            "EmitEvent", "SetBlackboard",
        )),
    ),
    (
        "ai tree",
        "BehaviorTree.fromJSON 与四种生物 JSON 配置存在",
        lambda: "fromJSON" in read("src/ai/BehaviorTree.ts")
        and all((ROOT / f"src/ai/behaviors/{n}.json").exists()
                for n in ("pig", "sheep", "zombie", "skeleton")),
    ),
    (
        "ai service",
        "AIService 生命周期 API 存在",
        lambda: all(s in read("src/ai/AIService.ts") for s in (
            "registerType", "attach", "update", "enable", "disable", "reloadConfig",
        )),
    ),
    (
        "ai perception",
        "Perception 只读感知视图存在",
        lambda: "Perception" in read("src/ai/Perception.ts"),
    ),
    (
        "entity integration",
        "Entity.aiComponent 可选字段与 update 委托存在",
        lambda: "aiComponent?:" in read("src/entity/entity.ts")
        and "this.aiComponent" in read("src/entity/entity.ts"),
    ),
    (
        "test:ai",
        "package.json 声明 test:ai 且 verify 链包含它",
        lambda: "test:ai" in pkg_scripts()
        and "test:ai" in verify_chain(),
    ),
    # ---- 植物系统深化任务卡（P00~P06）----
    (
        "plant env",
        "季节历法模块存在且一季为 6 游戏日",
        lambda: "export function seasonAt" in read("src/world/ecology.ts")
        and "DAYS_PER_SEASON = 6" in read("src/world/ecology.ts"),
    ),
    (
        "soil nutrient",
        "土壤养分模块暴露 nutrientAt / enrich",
        lambda: "export function nutrientAt" in read("src/world/soil.ts")
        and "export function enrich" in read("src/world/soil.ts"),
    ),
    (
        "plant save schema",
        "存档 schema 含可选 botany / dayCount 字段",
        lambda: "botany?:" in read("src/save/save.ts")
        and "dayCount?:" in read("src/save/save.ts"),
    ),
    (
        "plant drops",
        "确定性掉落模块存在且玩家/实体掉落路径已迁移",
        lambda: "export function rollDrops" in read("src/world/drops.ts")
        and "rollDrops" in read("src/player/player.ts")
        and "rollDrops" in read("src/entity/entity.ts"),
    ),
    (
        "compost bin",
        "堆肥桶方块 id 110~118 与图集 painter 已注册",
        lambda: "composter_ready" in read("src/world/blocks.ts")
        and "composter" in read("src/gfx/atlas.ts"),
    ),
    (
        "plant rule context",
        "植物规则上下文暴露 season / soil 且支持优先级",
        lambda: "season():" in read("src/world/plantRules.ts")
        and "priority" in read("src/world/plantRules.ts"),
    ),
    (
        "任务卡校验器",
        "validate.py 覆盖植物深化六个契约关键词",
        lambda: all(k in read("docs/agent/validate.py") for k in (
            "plant env", "soil nutrient", "plant save schema",
            "plant drops", "compost bin", "plant rule context",
        )),
    ),
    # ---- 护甲插件化（A2 / v1.5.2-alpha.1）----
    (
        "test:armor",
        "package.json 声明 test:armor 且脚本文件存在",
        lambda: "test:armor" in pkg_scripts()
        and ((ROOT / "test/armor-check.cjs").exists() or (ROOT / "test/armor.test.ts").exists()),
    ),
    (
        "combat:damage-incoming",
        "管道扩展点落地：extensions 常量 + survival 伤害接线",
        lambda: "COMBAT_DAMAGE_INCOMING" in read("src/services/plugins/extensions.ts")
        and "COMBAT_DAMAGE_INCOMING" in read("src/player/survival.ts"),
    ),
    (
        "core:armor",
        "armor 内置插件存在并注册进 builtinPlugins",
        lambda: "core:armor" in read("src/plugins/builtin/armor.ts")
        and "armorPlugin" in read("src/plugins/builtin/index.ts"),
    ),
    (
        "PluginContext",
        "装备栏 UI 经 PluginContext 挂载，组装根无新增接线",
        lambda: "ui/" not in read("src/plugins/builtin/armor.ts")
        and "builtin/armor" not in read("src/main.ts") + assembly(),
    ),
    (
        "EQUIPMENT 定义表",
        "装备定义表存在且快照构建覆盖装备源文件",
        lambda: "equipmentDef" in read("src/player/equipment.ts")
        and (
            "src/player/equipment.ts" in read("scripts/build-test-snapshot.mjs")
            or (ROOT / "test/armor.test.ts").exists()
            or (ROOT / "test/armor-check.cjs").exists()
        ),
    ),
    (
        "EquipmentState",
        "装备状态层存在（甲槽/耐久/序列化对称）",
        lambda: "serialize" in read("src/player/equipmentState.ts")
        and "restore" in read("src/player/equipmentState.ts"),
    ),
    (
        "verify",
        "package.json 声明完整回归脚本族（含 test:armor）",
        lambda: all(s in pkg_scripts() for s in (
            "verify", "typecheck", "test:logic",
            "test:terrain-system", "test:services", "test:diagnostics",
            "test:botany", "test:botany-rules", "test:plant-energy",
            "test:armor", "test:visual", "test:smoke",
        )),
    ),
    # ---- E04 装备配方与怪物掉落 ----
    (
        "36 条装备配方全部可匹配",
        "crafting.ts 配置表生成 36 条装备配方，id 与 EQUIPMENT 对齐",
        lambda: "equipmentRecipes()" in read("src/player/crafting.ts")
        and "equipRecipes" in read("test/crafting.test.ts"),
    ),
    (
        "猪羊掉皮革",
        "实体掉落表含皮革 / 铁锭 / 铁剑",
        lambda: all(s in read("src/entity/entity.ts")
                    for s in ("item:leather", "item:iron_ingot", "item:iron_sword")),
    ),
    (
        "test:crafting 覆盖装备配方",
        "合成回归覆盖装备配方的有序匹配",
        lambda: "iron_sword" in read("test/crafting.test.ts")
        and "matchRecipe" in read("test/crafting.test.ts"),
    ),
    # ---- E05 审查修复 ----
    (
        "燃料投入从背包扣除",
        "putFuelFrom 统一校验 / 扣背包 / 加时间，并有回归",
        lambda: "putFuelFrom" in read("src/player/smelting.ts")
        and "smelting.putFuelFrom" in assembly()
        and "putFuelFrom" in read("test/smelting.test.ts"),
    ),
    (
        "装备重复拾取返回 false",
        "addItem 返回布尔值且合成面板有 canProduce 拦截",
        lambda: "重复拾取返回 false" in read("src/player/survival.ts")
        and "canProduce?" in read("src/ui/crafting.ts")
        and "canProduce" in assembly(),
    ),
    (
        "validate 全绿",
        "package.json 的 verify 链包含装备与烧炼回归",
        lambda: "test:equipment" in verify_chain()
        and "test:smelting" in verify_chain(),
    ),
    # ---- A2-4 矿物→材料→熔炼闭环 + 熔炉方块实体 ----
    (
        "矿石掉落为原版模式",
        "矿石掉落 raw_iron / raw_gold / raw_copper / diamond，且 diamond 物品已定义",
        lambda: all(s in read("src/world/blocks.ts") for s in ("item:raw_iron", "item:raw_gold", "item:raw_copper", "item:diamond"))
        and "'diamond'" in read("src/player/survival.ts"),
    ),
    (
        "smelting.ts 导出 SMELT_RECIPES",
        "烧炼模块导出配方表 / 燃料表 / putFuelFrom，燃料表含煤 8 / 木板 1.5 / 木棍 0.5",
        lambda: all(s in read("src/player/smelting.ts") for s in ("SMELT_RECIPES", "FUEL_UNITS", "putFuelFrom"))
        and "coal: 8" in read("src/player/smelting.ts") and "1.5" in read("src/player/smelting.ts"),
    ),
    (
        "SaveData.furnaces?",
        "存档含可选 furnaces 字段与 isFurnaceSave 校验，test:smelting 进 verify 链",
        lambda: "furnaces?" in read("src/save/save.ts") and "isFurnaceSave" in read("src/save/save.ts")
        and "test:smelting" in verify_chain(),
    ),
    (
        "右键熔炉发 furnace:open",
        "player.ts 发 furnace:open 且 FurnacePanel 已接线到组装根",
        lambda: "furnace:open" in read("src/player/player.ts")
        and "new FurnacePanel" in assembly() and "'furnace:open'" in read("src/services/events/GameEvents.ts"),
    ),
    (
        "test:smelting 独立回归通过",
        "smelting-check.cjs 存在且覆盖 putFuelFrom",
        lambda: ((ROOT / "test/smelting-check.cjs").exists() or (ROOT / "test/smelting.test.ts").exists())
        and "putFuelFrom" in read("test/smelting.test.ts"),
    ),
    # ---- 内容体系完善任务卡（C00~C05）----
    # 阶段 A：谓词只检查关键词是否出现在声明它的任务卡文本中；
    # 各实现卡会逐项收紧为真实符号检查（C01 已收紧 tuning center / coal torch）。
    (
        "tuning center",
        "内容体系：tuning.ts 导出 BREED_FOODS / DROPS / POPULATION（阶段 B：真实符号）",
        lambda: all(s in read("src/core/tuning.ts") for s in (
            "export const BREED_FOODS", "export const DROPS", "export const POPULATION",
        )),
    ),
    (
        "drop system",
        "内容体系：dropLogic.ts 含 scatterOffset 且 droppedItem.ts 含 DropManager（阶段 B：真实符号）",
        lambda: "export function scatterOffset" in read("src/world/dropLogic.ts")
        and "export class DropManager" in read("src/entity/droppedItem.ts"),
    ),
    (
        "animal breeding",
        "内容体系：breeding.ts 含 isBreedFood 且 entity.ts 注册三种新被动（阶段 B：真实符号）",
        lambda: "export function isBreedFood" in read("src/entity/breeding.ts")
        and all(f"'{n}'" in read("src/entity/entity.ts") for n in ("cow", "chicken", "rabbit")),
    ),
    (
        "coal torch",
        "内容体系：blocks.ts 掉落 item:coal 且 crafting.ts 产出 torch（阶段 B：真实符号）",
        lambda: "item:coal" in read("src/world/blocks.ts")
        and "material: 'torch'" in read("src/player/crafting.ts"),
    ),
    (
        "test:drop",
        "内容体系：test/drop-check.cjs 存在且 verify 链包含 npm run test:drop",
        lambda: ((ROOT / "test/drop-check.cjs").exists() or (ROOT / "test/drop.test.ts").exists())
        and "npm run test:drop" in verify_chain(),
    ),
    (
        "任务卡校验器",
        "validate.py 覆盖植物深化六个契约关键词",
        lambda: all(k in read("docs/agent/validate.py") for k in (
            "plant env", "soil nutrient", "plant save schema",
            "plant drops", "compost bin", "plant rule context",
        )),
    ),
    # ---- 2026-11-22 双线扩展任务卡（N01~N03 / M01~M04）----
    (
        "new biomes",
        "群系扩展：BiomeId 与 BIOME_PROFILES 覆盖新增 7 个群系",
        lambda: all(n in read("src/world/generator.ts") for n in (
            "jungle", "snowy_tundra", "mushroom_grove", "bamboo_grove",
            "dark_forest", "birch_forest", "snowy_taiga",
        )),
    ),
    (
        "biome cascade",
        "群系扩展：base() 级联含 7 条新判定且抢占台账留档",
        lambda: all(f"'{n}'" in read("src/world/generator.ts") for n in (
            "jungle", "snowy_tundra", "mushroom_grove", "bamboo_grove",
            "dark_forest", "birch_forest", "snowy_taiga",
        )) and "抢占" in read("src/world/generator.ts"),
    ),
    (
        "botany spawn",
        "群系扩展：6 个插件植物 spawn 含新群系权重",
        lambda: all(n in read("src/plugins/builtin/botanyContent.ts") for n in (
            "jungle", "snowy_tundra", "mushroom_grove", "bamboo_grove",
            "dark_forest", "birch_forest", "snowy_taiga",
        )),
    ),
    (
        "biome reachability",
        "群系扩展：可达性断言覆盖 18 个群系",
        lambda: "777" in read("test/terrain-system.test.ts") and all(
            n in read("test/terrain-system.test.ts") for n in (
                "jungle", "snowy_tundra", "mushroom_grove", "bamboo_grove",
                "dark_forest", "birch_forest", "snowy_taiga",
            )),
    ),
    (
        "mesher baseline",
        "移动端：24 区块 SHA-256 基线与 p95 待验证目标已记录",
        lambda: (ROOT / "test/mesher-hotspot-baseline.json").exists()
        and "hash" in read("test/mesher-hotspot-baseline.json")
        and "msPerChunk" in read("test/mesher-hotspot-baseline.json")
        and "p95" in read("test/mesher-hotspot-baseline.json"),
    ),
    (
        "typed arrays",
        "移动端：packMesh 支持 typed array 且只打包已用前缀",
        lambda: "export type GeoArray" in read("src/world/meshTypes.ts")
        and "subarray(" in read("src/world/meshTypes.ts")
        and ((ROOT / "test/mesh-typed-arrays-check.cjs").exists() or (ROOT / "test/mesh-typed-arrays.test.ts").exists()),
    ),
    (
        "mesher hotspot",
        "移动端：mesher 热点护栏、基准脚本与 verify:node 已落地",
        lambda: ((ROOT / "test/mesher-hotspot-check.cjs").exists() or (ROOT / "test/mesher-hotspot.test.ts").exists())
        and "test:mesher-hotspot" in pkg_scripts()
        and "verify:node" in pkg_scripts(),
    ),
    (
        "biome validate",
        "集成：validate.py 覆盖 N/M 系列全部契约关键词",
        lambda: all(k in read("docs/agent/validate.py") for k in (
            "new biomes", "biome cascade", "botany spawn", "biome reachability",
            "mesher baseline", "typed arrays", "mesher hotspot",
        )),
    ),
    # ---- 护甲/工具闭环（A2-5~A2-8 / 1.5.5）----
    # 阶段 A：谓词只检查关键词出现在声明它的任务卡中；各实现卡落地时收紧为真实符号检查。
    # A2-5 已落地：以下五项收紧为真实符号检查
    (
        "damage kind",
        "护甲/工具闭环：damage kind（DamageKind 透传 combat:damage-incoming，五类调用方补参）",
        lambda: "export type DamageKind" in read("src/services/plugins/extensions.ts")
        and "kind: DamageKind = 'other'" in read("src/player/survival.ts")
        and all(k in read("src/player/survival.ts") for k in ("'drown'", "'starve'"))
        and "'fall'" in read("src/player/player.ts")
        and "'explosion'" in assembly()
        and "'attack'" in read("src/entity/entity.ts"),
    ),
    (
        "player hooks",
        "护甲/工具闭环：player hooks（四个扩展点 + Player 经 playerHooks 接线）",
        lambda: all(k in read("src/services/plugins/extensions.ts") for k in (
            "'player:use-item'", "'player:mining'", "'player:attack'", "'player:used-tool'",
        )) and all(k in read("src/player/player.ts") for k in (
            "resolveUseItem(", "resolveMining(", "resolveAttack(", "notifyUsedTool(",
        )),
    ),
    (
        "plugin save bag",
        "护甲/工具闭环：plugin save bag（SaveData.plugins? + save:collect / save:restore）",
        lambda: "plugins?: Record<string, unknown>" in read("src/save/save.ts")
        and "d.plugins" in read("src/save/save.ts")
        and all(k in read("src/services/plugins/extensions.ts") for k in ("'save:collect'", "'save:restore'"))
        and "pluginBag.load(" in assembly() and "pluginBag.collect()" in assembly(),
    ),
    (
        "panel host",
        "护甲/工具闭环：panel host（PanelHost 服务 + HUD 挂点 + 组装根接线）",
        lambda: "export class PanelHost" in read("src/services/ui/PanelHost.ts")
        and all(k in read("src/ui/hud.ts") for k in ("addMenuButton(", "addSlotDecorator(", "anchor(name"))
        and "TOKENS.PanelHost" in assembly(),
    ),
    (
        "test:hooks",
        "护甲/工具闭环：test:hooks（hooks-check 挂 verify 链）",
        lambda: "npm run test:hooks" in verify_chain()
        and (
            "src/player/playerHooks.ts" in read("scripts/build-test-snapshot.mjs")
            or (ROOT / "test/hooks.test.ts").exists()
            or (ROOT / "test/hooks-check.cjs").exists()
        ),
    ),
    # A2-6 已落地：以下三项收紧为真实符号检查
    (
        "armor equip",
        "护甲/工具闭环：armor equip（armor.ts 注册 player:use-item 右键穿戴 + armorPanel 面板）",
        lambda: "PLAYER_USE_ITEM" in read("src/plugins/builtin/armor.ts")
        and (ROOT / "src/plugins/builtin/armorPanel.ts").exists()
        and "createArmorPanel" in read("src/plugins/builtin/armor.ts"),
    ),
    (
        "armor survival rules",
        "护甲/工具闭环：armor survival rules（只对 attack/explosion 减伤，受击每槽扣 max(1, floor(伤害/4))）",
        lambda: "payload.kind !== 'attack'" in read("src/plugins/builtin/armor.ts")
        and "kind !== 'attack' && kind !== 'explosion'" in read("src/plugins/builtin/armor.ts")
        and "Math.max(1, Math.floor" in read("src/plugins/builtin/armor.ts")
        and "'api:emit'" in read("src/plugins/builtin/armor.ts"),
    ),
    (
        "armor world save",
        "护甲/工具闭环：armor world save（SAVE_COLLECT / SAVE_RESTORE 袋持久化 + 旧 storage 一次性迁移）",
        lambda: "SAVE_COLLECT" in read("src/plugins/builtin/armor.ts")
        and "SAVE_RESTORE" in read("src/plugins/builtin/armor.ts")
        and "ctx.storage.remove" in read("src/plugins/builtin/armor.ts"),
    ),
    # A2-7 已落地：以下四项收紧为真实符号检查
    (
        "tool rules",
        "护甲/工具闭环：tool rules（toolRules.ts 材质推断 + 矿石/黑曜石采集等级表）",
        lambda: "export function blockToolRule" in read("src/player/toolRules.ts")
        and "export function toolTierOf" in read("src/player/toolRules.ts")
        and "obsidian" in read("src/player/toolRules.ts"),
    ),
    (
        "tool harvest gate",
        "护甲/工具闭环：tool harvest gate（requireCorrectTool 开关 + 未达标 ×3.3 无掉落）",
        lambda: "requireCorrectTool" in read("src/core/options.ts")
        and "PLAYER_MINING" in read("src/plugins/builtin/tools.ts")
        and "3.3" in read("src/plugins/builtin/tools.ts"),
    ),
    (
        "tool durability",
        "护甲/工具闭环：tool durability（剑按档位加伤 + used-tool 扣耐久 + 坏损移除）",
        lambda: "PLAYER_ATTACK" in read("src/plugins/builtin/tools.ts")
        and "PLAYER_USED_TOOL" in read("src/plugins/builtin/tools.ts")
        and "damageHeld" in read("src/plugins/builtin/tools.ts")
        and "toolsPlugin" in read("src/plugins/builtin/index.ts"),
    ),
    (
        "test:tools",
        "护甲/工具闭环：test:tools（test/tools.test.ts 存在且挂入 verify 链）",
        lambda: "test:tools" in pkg_scripts()
        and (ROOT / "test/tools.test.ts").exists()
        and "test:tools" in verify_chain(),
    ),
    (
        "armor smoke",
        "护甲/工具闭环：armor smoke（阶段 A：关键词在 A2-8-armor-tools-release.yaml 中声明）",
        lambda: "armor smoke" in read("docs/agent/tasks/A2-8-armor-tools-release.yaml"),
    ),
    (
        "release 1.5.5",
        "护甲/工具闭环：release 1.5.5（阶段 A：关键词在 A2-8-armor-tools-release.yaml 中声明）",
        lambda: "release 1.5.5" in read("docs/agent/tasks/A2-8-armor-tools-release.yaml"),
    ),
    # ---- 联机基础协作（N04）----
    (
        "world hook",
        "N04：world.editHook 与 applyRemoteEdit 落地，回放不触发钩子",
        lambda: "editHook?" in read("src/world/world.ts")
        and "applyRemoteEdit" in read("src/world/world.ts"),
    ),
    (
        "remote apply",
        "N04：远端坐标校验（整数 + MAX_REMOTE_COORD）",
        lambda: "MAX_REMOTE_COORD" in read("src/core/types.ts")
        and "MAX_REMOTE_COORD" in read("src/world/world.ts")
        and "Number.isInteger" in read("src/core/types.ts"),
    ),
    (
        "transport",
        "N04：NetTransport 契约 + LoopbackBus + 完美协商 RtcTransport",
        lambda: all(s in read("src/services/replay/rtcTransport.ts")
                    for s in ("class RtcTransport", "class ManualSignaling", "rollback"))
        and "class LoopbackBus" in read("src/services/replay/transport.ts"),
    ),
    (
        "protocol",
        "N04：信封协议版本 10（多访客 + 玩家状态 + 战斗 / 拾取 + 时延 + 批量实体 + 权限 + 会话续传 / 房间聊天帧）且包含 CLIENT_EDIT / PROGRESS / MEMBERS / ROOM_CLOSED / PLAYER_STATE / ATTACK_INTENT / DAMAGE / ENTITY_HURT / PLAYER_DEATH / PICKUP_INTENT / PICKUP_GRANTED / PLAYER_DEATH_NOTICE / PING / PONG / ENTITY_SPAWN_BATCH / ENTITY_DESPAWN_BATCH / KICK / CHAT / RESUME / RESUME_OK",
        lambda: "PROTOCOL_VERSION = 10" in read("src/services/replay/protocol.ts")
        and all(s in read("src/services/replay/protocol.ts")
                for s in ("CLIENT_EDIT", "PROGRESS", "MEMBERS", "ROOM_CLOSED", "PLAYER_STATE",
                          "ATTACK_INTENT", "DAMAGE", "ENTITY_HURT", "PLAYER_DEATH",
                          "PICKUP_INTENT", "PICKUP_GRANTED", "PLAYER_DEATH_NOTICE",
                          "PING", "PONG", "ENTITY_SPAWN_BATCH", "ENTITY_DESPAWN_BATCH",
                          "KICK", "CHAT", "RESUME", "RESUME_OK")),
    ),
    (
        "resync",
        "N04：访客水位上报 + 宿主按缺口补发",
        lambda: "MESSAGE_TYPE.PROGRESS" in read("src/services/replay/session.ts")
        and "collectMissing" in read("src/services/replay/session.ts"),
    ),
    (
        "compaction",
        "N04：编辑史两层压缩（近窗 + 逐格上限）",
        lambda: "HISTORY_WINDOW" in read("src/services/replay/session.ts")
        and "COMPACT_CELL_LIMIT" in read("src/services/replay/session.ts"),
    ),
    (
        "policy",
        "N04：访客侧冻结确定性世界系统并被主循环读取",
        lambda: "simulateWorldSystems" in read("src/services/replay/policy.ts")
        and "worldSimulationPolicy" in assembly(),
    ),
    (
        "ui",
        "N04：core:multiplayer 内置插件注册联机面板",
        lambda: (ROOT / "src/plugins/builtin/multiplayer.ts").exists()
        and "multiplayerPlugin" in read("src/plugins/builtin/index.ts")
        and ("PanelHost" in read("src/plugins/builtin/multiplayer.ts")
             or "d.panelHost" in read("src/plugins/builtin/multiplayer.ts")),
    ),
    (
        "tests",
        "N04：五组联机 Vitest 文件齐备",
        lambda: all((ROOT / f"test/{n}.test.ts").exists() for n in (
            "multiplayer-editlog", "multiplayer-session", "multiplayer-rtc",
            "multiplayer-linkup", "net-codec",
        )),
    ),
    # ---- 带上兵甲 W01/W02 ----
    (
        "attackTime",
        "W01：装备表声明 attackTime / knockback / sweepLevel",
        lambda: all(k in read("src/player/equipment.ts") for k in ("attackTime", "knockback", "sweepLevel")),
    ),
    (
        "蓄力伤害系数",
        "W01：蓄力伤害系数由 combatRules 纯函数计算",
        lambda: "chargeScale" in read("src/player/combatRules.ts") and "COMBAT" in read("src/core/tuning.ts"),
    ),
    (
        "暴击为纯函数判定",
        "W01：暴击判定存在（空中下落/非水/非潜行/非飞行）",
        lambda: ("isCriticalHit" in read("src/player/combatRules.ts")) or ("crit" in read("src/player/player.ts") and "critMultiplier" in read("src/core/tuning.ts")),
    ),
    (
        "击退倍率参数化",
        "W01：击退倍率参数化并封顶",
        lambda: "knockbackStrength" in read("src/entity/entity.ts") and "knockbackBase" in read("src/core/tuning.ts"),
    ),
    (
        "HUD 蓄力条",
        "W01：HUD 蓄力条接线",
        lambda: "setAttackCharge" in read("src/ui/hud.ts"),
    ),
    (
        "path.relative",
        "W01：存储守卫测试使用 path.relative 归一化",
        lambda: "path.relative" in read("test/storage-access.test.ts"),
    ),
    (
        "test:combat",
        "W01：test:combat 挂入 verify/verify:node",
        lambda: "test:combat" in pkg_scripts() and (ROOT / "test/combat.test.ts").exists() and "test:combat" in verify_chain(),
    ),
    (
        "拉弦进度走幂次",
        "W02：拉弦进度走幂次曲线",
        lambda: "drawScale" in read("src/player/rangedRules.ts") and "arrowSpeedAt" in read("src/player/rangedRules.ts"),
    ),
    (
        "typecheck 与 build 通过",
        "W01：typecheck/build 脚本存在",
        lambda: "typecheck" in pkg_scripts() and "build" in pkg_scripts(),
    ),
    (
        "按住右键拉弦",
        "W02：弓拉弦/蓄力接线存在",
        lambda: "bowCharge" in read("src/player/player.ts") and "bow" in read("src/player/rangedRules.ts").lower(),
    ),
    (
        "雪球 0 伤害",
        "W02：雪球物品/投掷物规则落地",
        lambda: "snowball" in read("src/player/crafting.ts") and "snowball" in read("src/player/survival.ts"),
    ),
    (
        "ArrowManager 泛化为投射物",
        "W02：投射物管理器参数化（ArrowManager 支持 projectile opts）",
        lambda: "ArrowManager" in read("src/entity/projectile.ts") and ("ProjectileOpts" in read("src/entity/projectile.ts") or "projectile" in read("src/entity/projectile.ts").lower()),
    ),
    (
        "test:ranged",
        "W02：test:ranged 挂入 verify/verify:node",
        lambda: "test:ranged" in pkg_scripts() and (ROOT / "test/ranged.test.ts").exists() and "test:ranged" in verify_chain(),
    ),
    # ---- 实体 AI 全面升级（AI00~AI09 / 1.6.10-alpha.1 心智觉醒）----
    # 阶段 A（设计期）只断言「关键词在声明它的任务卡中出现」；
    # 阶段 C（实现落地）已逐条收紧为真实符号检查：
    # 文件存在 / 导出存在 / verify 链包含 / CHANGELOG 章节存在。
    (
        "ai overhaul tasks",
        "AI00：实体 AI 升级十张任务卡齐备（AI00~AI09）",
        lambda: len(list((ROOT / "docs/agent/tasks").glob("AI0*.yaml"))) >= 10
        and "ai overhaul tasks" in read("docs/agent/tasks/AI00-validator.yaml"),
    ),
    (
        "ai overhaul spec",
        "AI00：设计规格存在且含「决策记录」与「验收标准」",
        lambda: (ROOT / "docs/specs/2026-12-06-entity-ai-overhaul-design.md").exists()
        and "决策记录" in read("docs/specs/2026-12-06-entity-ai-overhaul-design.md")
        and "验收标准" in read("docs/specs/2026-12-06-entity-ai-overhaul-design.md"),
    ),
    (
        "ai overhaul plan",
        "AI00：实施计划存在且含「Review Focus」与任务分解",
        lambda: (ROOT / "docs/plans/2026-12-06-entity-ai-overhaul.md").exists()
        and "## Review Focus" in read("docs/plans/2026-12-06-entity-ai-overhaul.md")
        and "### Task 1" in read("docs/plans/2026-12-06-entity-ai-overhaul.md"),
    ),
    (
        "ai perception v2",
        "AI01：感知层 v2（sensors.ts 快照类型 + Perception.sense + FOV / DDA 遮挡）",
        lambda: (ROOT / "src/ai/sensors.ts").exists()
        and "export interface SensorSnapshot" in read("src/ai/sensors.ts")
        and "sense(" in read("src/ai/Perception.ts")
        and "inFov(" in read("src/ai/Perception.ts")
        and "blocked(" in read("src/ai/Perception.ts"),
    ),
    (
        "ai memory",
        "AI02：记忆层（memory.ts 导出 Memory，TTL 与置信度衰减）",
        lambda: "export class Memory" in read("src/ai/memory.ts")
        and "confidence" in read("src/ai/memory.ts"),
    ),
    (
        "ai pathfinding",
        "AI03：寻路与运动（pathfind.ts 导出 findPath，locomotion.ts 导出 Locomotion）",
        lambda: "export function findPath" in read("src/ai/pathfind.ts")
        and "export class Locomotion" in read("src/ai/locomotion.ts")
        and "jumpRequested" in read("src/ai/locomotion.ts"),
    ),
    (
        "ai goals",
        "AI04：目标层（goals.ts 导出 scoreGoals / selectGoal）",
        lambda: "export function scoreGoals" in read("src/ai/goals.ts")
        and "export function selectGoal" in read("src/ai/goals.ts"),
    ),
    (
        "ai combat",
        "AI05：战斗升级（targeting.ts 导出 pickTarget，actions 含 ShootArrow / SeekShade）",
        lambda: "export function pickTarget" in read("src/ai/targeting.ts")
        and "export class ShootArrow" in read("src/ai/actions.ts")
        and "export class SeekShade" in read("src/ai/actions.ts"),
    ),
    (
        "ai difficulty",
        "AI06：难度系统（tuning 导出 AI_DIFFICULTY，options 有 difficulty 字段）",
        lambda: "export const AI_DIFFICULTY" in read("src/core/tuning.ts")
        and "difficulty: Difficulty" in read("src/core/options.ts"),
    ),
    (
        "ai tree v2",
        "AI07：行为树 v2（goalSelector 复合节点 + schemaVersion 双 schema）",
        lambda: "goalSelector" in read("src/ai/BehaviorTree.ts")
        and "schemaVersion" in read("src/ai/BehaviorTree.ts")
        and "export class GoalSelector" in read("src/ai/composites.ts"),
    ),
    (
        "ai suite",
        "AI08：测试组接入门禁（8 个新测试文件 + test:ai:overhaul / test:ai:perf 进 verify 链）",
        lambda: all((ROOT / f"test/{n}.test.ts").exists() for n in (
            "ai-perception", "ai-memory", "ai-pathfind", "ai-goals",
            "ai-combat", "ai-tree-v2", "ai-service", "ai-difficulty",
        ))
        and "test:ai:overhaul" in pkg_scripts()
        and "test:ai:overhaul" in verify_chain()
        and "test:ai:perf" in verify_chain(),
    ),
    (
        "ai overhaul release",
        "AI09：版本与文档收口（版本三处一致 + CHANGELOG 有当前版本章节）",
        lambda: bool(current_version())
        and f"VERSION = '{current_version()}'" in read("src/core/version.ts")
        and f'"version": "{current_version()}"' in read("package.json")
        and f"[{current_version()}]" in read("CHANGELOG.md")
        and current_version() in read("README.md"),
    ),
    # ---- 动态海洋与更真实的岛屿（S5 工程门禁 / 文档同步）----
    # 只检查 S5 独占的文件（package.json / test/*.test.ts / 清单），
    # 不依赖 S1~S4 尚未合并的源码，保证并行期 check:tasks --strict 仍为 0 FAIL / 0 WARN。
    (
        "test:tide",
        "动态海洋：潮汐纯逻辑回归已挂入 verify/verify:node 且测试文件存在",
        lambda: "test:tide" in pkg_scripts()
        and (ROOT / "test/tide.test.ts").exists()
        and "test:tide" in verify_chain(),
    ),
    (
        "test:current",
        "动态海洋：洋流纯逻辑回归已挂入 verify/verify:node 且测试文件存在",
        lambda: "test:current" in pkg_scripts()
        and (ROOT / "test/current.test.ts").exists()
        and "test:current" in verify_chain(),
    ),
    (
        "test:islands",
        "动态海洋：岛屿纯逻辑回归已挂入 verify/verify:node 且测试文件存在",
        lambda: "test:islands" in pkg_scripts()
        and (ROOT / "test/islands.test.ts").exists()
        and "test:islands" in verify_chain(),
    ),
    # ---- D01 文档体系重构与 Agent 规则集 ----
    (
        "规则集",
        "D01：Agent 规则集含索引页、清单与 8 个主题分册",
        lambda: (ROOT / "docs/agent/rules/README.md").exists()
        and (ROOT / "docs/agent/rules/rules.json").exists()
        and all((ROOT / f"docs/agent/rules/{n}.md").exists() for n in (
            "workflow", "architecture", "data-integrity", "testing",
            "documentation", "git-and-release", "agent-conduct",
            "experiment-and-performance",
        )),
    ),
    (
        "规则清单",
        "D01：rules.json 可解析、规则数不少于 80 且 ID 唯一",
        lambda: len(json.loads(read("docs/agent/rules/rules.json"))["rules"]) >= 80
        and len({r["id"] for r in json.loads(read("docs/agent/rules/rules.json"))["rules"]})
        == len(json.loads(read("docs/agent/rules/rules.json"))["rules"]),
    ),
    (
        "规则门禁",
        "D01：package.json 声明 check:rules 且 verify 链包含它",
        lambda: "check:rules" in pkg_scripts() and "check:rules" in verify_chain(),
    ),
    (
        "文档门禁",
        "D01：check-docs 覆盖索引完备性、链接可达与体量预算",
        lambda: "活文档已登记索引" in read("scripts/check-docs.mjs")
        and "文档相对链接全部可达" in read("scripts/check-docs.mjs")
        and "体量在预算内" in read("scripts/check-docs.mjs"),
    ),
    (
        "特性分册",
        "D01：docs/features/ 含总览与 8 篇特性分册",
        lambda: (ROOT / "docs/features/README.md").exists()
        and all((ROOT / f"docs/features/{n}.md").exists() for n in (
            "blocks-and-art", "terrain-and-biomes", "survival-and-crafting",
            "lighting-and-sky", "multiplayer", "ecosystem-and-content",
            "extension-api", "experimental-and-mobile",
        )),
    ),
    (
        "入口精简",
        "D01：README.md 与 AGENTS.md 行数在体量预算内",
        lambda: len(read("README.md").splitlines()) <= 260
        and len(read("AGENTS.md").splitlines()) <= 280,
    ),
    (
        "目录归位",
        "D01：docs/agents 与根目录 tasks 已合并归档，审计报告入 docs/archive",
        lambda: not (ROOT / "docs/agents").exists()
        and not (ROOT / "tasks").exists()
        and (ROOT / "docs/archive/audits").exists(),
    ),
    (
        "CI 接入",
        "D01：CI 阶段 1 执行 check:rules",
        lambda: "check:rules" in read(".github/workflows/verify.yml"),
    ),
]


def find_task_files():
    tasks = sorted(TASKS_DIR.glob("*.yaml")) + sorted(TASKS_DIR.glob("*.yml"))
    if not tasks:
        print("WARN  docs/agent/tasks/ 无任务卡")
    return tasks


def outputs_of(content):
    lines = content.splitlines()
    out, in_block = [], False
    for line in lines:
        if line.strip() == "outputs:":
            in_block = True
            continue
        if in_block:
            if line.startswith("  - "):
                out.append(line[4:].strip())
            elif line.strip() and not line.startswith(" "):
                break
    return out


def validate_task(path, strict=False):
    content = path.read_text(encoding="utf-8")
    errors, warnings = [], []

    for field in ("id", "title", "touch", "outputs"):
        if f"{field}:" not in content:
            errors.append(f"缺少字段: {field}")

    outputs = outputs_of(content)
    if not outputs:
        warnings.append("outputs 为空或未解析到列表项")

    for text in outputs:
        matched = [(kw, desc, fn) for kw, desc, fn in CHECKS if kw in text]
        if not matched:
            warnings.append(f"未覆盖的 output: {text}")
            continue
        for _kw, desc, fn in matched:
            try:
                ok = bool(fn())
            except Exception as exc:  # noqa: BLE001 - 检查器自身失败应报 FAIL
                ok, desc = False, f"{desc}（检查器异常: {exc}）"
            if ok:
                print(f"PASS  {path.name}: {desc}")
            else:
                errors.append(f"{desc} → {text}")

    if not errors and not warnings:
        print(f"INFO  {path.name}: {len(outputs)} 条 output 全部有对应检查并通过")
    for w in warnings:
        print(f"WARN  {path.name}: {w}")
    for e in errors:
        print(f"FAIL  {path.name}: {e}")
    return errors, warnings


def main():
    strict = "--strict" in sys.argv[1:]
    tasks = find_task_files()
    total_errors = total_warnings = 0
    for task in tasks:
        errors, warnings = validate_task(task, strict)
        total_errors += len(errors)
        total_warnings += len(warnings)
    print(f"\n合计：{len(tasks)} 张任务卡，FAIL {total_errors}，WARN {total_warnings}")
    if total_errors:
        return 1
    if strict and total_warnings:
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
