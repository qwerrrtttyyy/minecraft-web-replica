# 原版体验还原工程 · 策划案（2026-12-12）

> 状态：**方向已拍板（用户 2026-12-12），范围 = A 生存节律 + C 农业与食物**；本文件为策划定稿，
> PR 内部细节在实施时补齐。引用一律写符号名，不写行号；动手前先 fetch 复核基线。

## 1. 目标与非目标

### 目标

把项目从「内容维度扩张」（群系 / 方块 / 生物越堆越多）拉回**原版核心生存循环的补齐**：
让「白天劳作 → 傍晚生火做饭 → 夜里守火防怪 → 睡觉跳到清晨 → 死亡掉东西」这条循环真正成立，
而不是只有数值壳子。

本轮覆盖两个支柱：

- **A 生存节律**：床 / 重生点、昼夜与刷怪的亮度门槛、死亡掉落口径。
- **C 农业与食物**：胡萝卜 / 土豆 / 甜菜 / 西瓜·甜瓜，堆肥深化与烹饪闭环。

### 非目标（本轮不做）

- 下界 / 末地维度、红石与活塞机关、附魔台与酿造——体量各自独立，另开版本。
- 床的 16 色染色与「两格长床 + 朝向」原版几何：本轮做**单格无方向床**（明确记为简化还原）。
- 联机就寝同步（访客端跳夜）：跟随 `feat/multiplayer-v3` 的生存同步，不在本轮重复实现。
- 完整体温 / 冻伤、饥饿口渴等额外生存轴。

## 2. 基线事实（已核实）

| 项            | 值                                                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `origin/main` | `f0d997f`（技术整肃并入 main，2026-12-12）                                                                                         |
| 版本          | `VERSION = '1.6.7-alpha.1'`，`RELEASE = 'v1'`；`package.json` / `README` 三处一致                                                  |
| 内置方块      | 总数 278、最大 id 306（`skerry_coral`）；插件植物 307~314；mod 起点 315（容量 65221）                                              |
| 生存状态机    | `src/player/survival.ts`：生命 / 饥饿 / 饱和度 / 氧气 / 温暖、伤害无敌帧、死亡与重生、`keepInventory`（默认 true）                 |
| 重生点        | `SurvivalState.spawn`，世界出生点初始化，**无床**，重生固定读它                                                                    |
| 死亡          | `die()` 在 `!keepInventory` 时清空背包（事件 `survival:death` 带 `itemsLost`）；UI 文案区分两种规则                                |
| 交互入口      | `Player.tryInteract()` 按方块名发 `crafting:open` / `furnace:open` / `campfire:open`，由组装根装配                                 |
| 时间          | `Sky.dayTime`（0=午夜 0.25=日出 0.5=正午 0.75=日落）、`daylight`、`advanceTime`（`doDaylightCycle`）、`setTime(dayTime, dayCount)` |
| 光照          | `World.getSkyLight(x,y,z)` / `getBlockLight(x,y,z)`，0~15                                                                          |
| 刷怪          | `EntityService.trySpawnNear()` / `allowSpawn`（`doMobSpawning`），无亮度门槛                                                       |
| 合成          | `CRAFTING_RECIPES` + `#planks` / `#log` 两个材料组；匹配严格（多放材料不匹配）                                                     |
| 熔炉 / 营火   | `SMELT_RECIPES`、`FurnacePanel` / campfire「直接烤」面板                                                                           |
| 农业          | `Botany` 物种特性表 + 小麦三阶段（`wheat_seedling` → `wheat_growing` → `wheat`）、南瓜藤、堆肥桶 8 级 + 成熟态                     |
| 存档          | `src/save/save.ts`，`validateSave` 字段白名单；`SurvivalSave` 含 `spawn`                                                           |

## 3. 版本与 id 段

- 版本：`1.6.7-alpha.1` → **`1.6.7-alpha.2`**（三处 + CHANGELOG 新章节；`RELEASE` 不动）。
- id 只追加：本轮从 **315** 起占用，`MOD_BLOCK_ID_START` 相应顺延，账本（`test/block-id-budget.test.ts`）同步。

| id   | 方块                                               | 归属 |
| ---- | -------------------------------------------------- | ---- |
| 315  | `bed` 床                                           | PR-1 |
| 316~ | 作物段（胡萝卜 / 土豆 / 甜菜 / 西瓜·甜瓜藤与果实） | PR-4 |

> PR-2 / PR-3 / PR-5 计划**零新增方块 id**。若实施中需要新方块，先改本表与账本再动手。

## 4. 分期 PR（一次只合一个，合并前 rebase main）

### PR-1｜床与重生点

- 新方块 `bed`（315）：`shape: 'slab'`（半高、需支撑）、`solid: false`、`sound: 'cloth'`、掉落自身；
  图集补 `bed_top` / `bed_bottom` / `bed_side` 三个 painter。
- 配方：`pattern ['WWW','PPP']`，`W = '#wool'`（新增羊毛材料组），`P = '#planks'`；需要 3×3 工作台。
- 交互：`tryInteract()` 增加 `bed` 分支发 `bed:use`；组装根监听后
  ① 写 `survival.spawn`（床格中心，`x+0.5 / y / z+0.5`），② 夜晚则跳到下一个日出，③ toast 反馈。
- 夜晚判定与跳夜收敛到纯函数模块（便于单测）：以 `Sky.dayTime` 与 `daylight` 为准。
- 存档：复用既有 `SurvivalSave.spawn`，**不新增字段**。
- 验收：创造模式可放置；生存模式右键设重生点并提示；夜晚就寝跳到清晨且天气转为晴朗口径不变；
  死亡后回到床边；`check:version` / `test:ids` / `test:terrain-system` / `test:crafting` / `typecheck` 全绿。

### PR-2｜刷怪亮度门槛与出生点安全区

- `trySpawnNear` 增加亮度判据：敌意生物要求生成格及其头部格的光照低于阈值（天空光按 `daylight` 折算 + 方块光），
  点亮区域不刷怪；被动生物沿用原有草地方块判据。
- 出生点周边小范围安全区（可选开关，默认开）：避免「出生即被围」。
- 阈值与判定写成纯函数 + 单测，配置进 `core/tuning.ts`。
- 验收：`test:ai` / 新增刷怪门槛用例；性能 strict 口径不劣化（刷怪判定只读光照，O(1)）。

### PR-3｜死亡掉落实体化

- `!keepInventory` 时把背包内容转成 `DroppedItem` 实体落在死亡点（复用 `drops.spawn`），而非直接清空；
  重生时不再无条件 `drops.clear()`，改为清理由掉落物自己的生命周期负责。
- 与联机的 `DAMAGE` / 死亡广播口径对齐（宿主结算，远端镜像不本地掉落）。
- 验收：死亡掉落到可拾取；`keepInventory` 开启时行为不变；`test:logic` / 新增掉落用例全绿。

### PR-4｜农作物扩展（胡萝卜 / 土豆 / 甜菜 / 西瓜·甜瓜）

- 新作物走 `Botany` 物种体系：阶段方块 + 特性条目（`metabolism: 'solar'`、`growthCost`、`harvest`）。
- 食物与数值进 `core/tuning.ts` 的 `FOOD_VALUES`（`foodValueOf` 单一来源），ITEMS 表补条目。
- 种植：`ITEMS.<种子>.plant` 指向苗期方块，与小麦同路径。
- 西瓜 / 甜瓜：藤 + 果实两段，果实破坏掉果肉Item。
- 验收：固定种子下生长确定；`test:botany` / `test:crafting` / `test:terrain-system` 账本更新；
  图鉴 JEI 自动收录（注册表驱动）。

### PR-5｜堆肥深化与烹饪闭环

- 堆肥桶：补纤维类作物（胡萝卜皮 / 甜菜根等）进入堆肥的产出表，成熟堆肥产化肥路径保持。
- 烹饪：新食物的熟/生配对进 `SMELT_RECIPES` 与营火直接烤列表。
- 验收：`test:smelting` / `test:cooking` 全绿。

## 5. 验证口径

每个 PR 合并前必须本地全绿：

```
npm ci --include=dev        # 依赖口径
npm run typecheck           # tsgo --noEmit，0 error
npm run check:version       # 三处版本一致
npm run test:ids            # id 账本
npm run test:terrain-system # 方块 / 群系计数
npm run test:vitest         # 逻辑全量
node scripts/run-verify.mjs --check
```

全量 `npm run verify`（含浏览器组）由用户执行；本机无 GPU 时以 Node 侧 + CI 为准。

## 6. 风险与取舍

1. **床几何简化**：单格无方向床与原版两格床观感不同，但引擎无 per-cell 元数据（方块仅存 id），
   强上方向态会动存档与网格契约，收益不抵风险。先落地玩法闭环，几何留待后续评估。
2. **跳夜的联机语义**：宿主跳夜会改变两端时间轴，必须等 v3 生存同步定稿后再接，本轮只做单机。
3. **id / 账本漂移**：任何新增 id 必须先改 §3 表与 `test/block-id-budget.test.ts`，否则账本守卫红。
4. **确定性红线**：新增随机一律走既有哈希 / `mulberry32`，禁 `Math.random`；掉落数量用闭区间确定性表。
5. **性能**：刷怪亮度判定每 tick 仅少量采样，不得引入每帧全表扫描。

## 7. 执行记录（运行时填写，不提交）

- PR-1 分支 / HEAD：`______`
- PR-1 本地门禁结果：`______`
