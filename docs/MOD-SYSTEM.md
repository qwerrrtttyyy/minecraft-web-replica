# mod 系统设计（持续更新）

> 目标：让第三方在**不修改引擎代码**的前提下给游戏加内容，同时保住「单文件 `dist/index.html` 可直接
> `file://` 打开」这个产品卖点。
>
> 本文只记**决策、理由与代价**，不复述实现。引用一律写**符号名**（函数 / 常量 / 文件），
> 不写行号 —— 行号随 rebase 与重构必然失效，符号名才是稳定锚点。
> 当前阶段进度见 §5，天花板与已知缺口见 §6。

---

## 1. 定位与范围

一句话：**mod = 声明式数据包，不是可执行扩展**。当前只做数据包型 mod（纯声明，无代码），
代码 mod 是后续阶段（P3）。

| 现在能做                                  | 现在不能做                      |
| ----------------------------------------- | ------------------------------- |
| 注册方块（命名空间名 + 参数化纹理）       | 注入任意 JS / 改引擎内部状态    |
| 注册配方 / 熔炼 / 燃料 / 食物 / 可燃表    | 新增物品（没有 `registerItem`） |
| 覆盖既有条目的数值（显式 `override`）     | 新增群系、新增地形生成阶段      |
| 存档里保存 / 恢复自己的方块（v3 palette） | 运行期装卸 mod（构建期扫描）    |

「数据包型」是刻意的收敛：数据能静态校验、能进 CI、能脱离运行时环境（`file://`、无 Worker）工作；
代码 mod 一旦允许，信任模型、沙箱、API 稳定性三件事必须同时解决，不能顺手做。

---

## 2. 七项已定决策

| 决策         | 内容                                                                                                                                                     | 理由                                                                                                                                                           | 代价                                                                                                                                                                                               |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **信任模型** | 对外开放第三方 + 构建期合入 = **审核制**。mod 与引擎同 bundle、同线程、全权执行；信任来自 CI + review，**不是运行时沙箱**。                              | 现有 CraftAPI 几乎全是同步调用（`world.setBlock` 之类就地生效），Worker 化等于把整个 API 重做成异步消息；单文件 `file://` 可开又是卖点，不能为了沙箱牺牲它。   | `scopeAPI`（`src/services/plugins/PluginService.ts`）只是**能力裁剪**：它拦「没申请权限却调用写接口」，防手滑不防恶意。恶意 mod 能读 DOM、发网络请求、改全局。文档必须明说，不能让人误以为有沙箱。 |
| **分发形态** | `mods/<modid>/` 源码目录，构建期扫描生成静态 import 数组。不做运行时 zip 加载。                                                                          | 静态 import 才能 tree-shaking、才能让产物保持单文件；运行时加载需要 eval / Blob URL，直接与 `file://` 和 CSP 冲突。                                            | 没有「下载个 zip 就能装 mod」的体验；装 mod 必须重新构建。玩家侧只能拿到已经合入的版本。                                                                                                           |
| **ID 体系**  | **内存数字 id / 存档命名空间**两套分离。存档自带 `palette: string[]`，`edits` 存 palette 索引，不存数字 id。                                             | 数字 id 一旦进存档，mod 之间、跨存档必然冲突；palette 让「同一个方块在不同存档里 id 不同」成为正常状态，也让缺 mod 的存档能降级而不是报废。                    | 存档多一份 palette；载档必须两阶段解析（§3）；`edits` 的语义从「方块 id」变成「palette 下标」，v1/v2 存档无法直接读。                                                                              |
| **MVP 边界** | 数据包型内容 mod：方块 + 纹理 + 配方 + 熔炼 + 数值，全部声明式。                                                                                         | 这五样覆盖「加一种新材料 / 新工具 / 新食物」的绝大多数需求，且都不需要执行代码；先把注册口和存档做对，比先做代码执行更划算。                                   | 加不了新行为（新机器逻辑、新实体 AI）。想让 mod 加「会动的方块」必须等 P3。                                                                                                                        |
| **纹理来源** | **参数化描述**：`TileSpec` + 引擎内置 painter 解释（`src/gfx/tileSpec.ts`），不是 painter 函数、不是 PNG。                                               | 数据 mod 必须能**静态校验**：`validateTileSpec` 一次报出全部错误，CI 里就能拦；PNG 要处理 `file://` 下的加载、异步时序、尺寸归一化，还得为它开一条二进制通路。 | mod 纹理必然比内置手绘朴素：只有 7 种 pattern 可组合，画不出渐变噪点那类细节。函数式 painter 仍可用，但那是内置与代码 mod 的特权。                                                                 |
| **冲突策略** | **默认报错 + 显式 override**：registry 层 `register(entry, { override: true })`；manifest 声明覆盖是 P2。`priority` 只影响加载顺序，**不产生覆盖语义**。 | 静默覆盖是 mod 生态最经典的事故源：两个 mod 都改同一配方，谁赢取决于加载顺序，玩家查不出来。显式声明让冲突在注册时炸掉，而不是在运行时表现成「数值不对」。     | 两个 mod 想改同一条目时必须有一个声明 override，否则加载失败；P2 之前没有 manifest 层，只能靠代码里传 `override`。                                                                                 |
| **存档迁移** | **直接升 v3，不兼容 v2**。v2 及更早判为 `legacy`（不是 `corrupt`），备份后新建世界。                                                                     | v2 的 `edits` 存的是数字 id，与 palette 索引无法混用；写一个 v2→v3 转换器要猜「当时的 id 现在叫什么」，而方块表已经改过多次，猜错比不转更糟。                  | 老存档不能续玩。所以 `legacy` 必须与 `corrupt` 分开处理：备份原档 + 明确告知，不能当损坏静默丢掉。                                                                                                 |

**插件可见面（v1.6.6 治理收口）**：`scopeAPI` 给每个插件一份按权限裁剪的 API 副本，除
命名空间白名单外还有两条硬性收窄：

- **顶层方法必须显式分类**：要么挂进 `WRITE_CAPABILITIES`，要么列入 `SAFE_TOP_LEVEL`
  （`version` / `release` / `batch` / `batchAsync`——纯读或无副作用机制）。新增顶层方法
  不落任何一类会被 `test/permission-table-check.cjs` 直接拦下；该脚本现覆盖**全部 16 个
  命名空间**的方法级双向分类（写集合必须入表、只读集合不得入表、未分类即失败）。
- **`api.engine` 只保留只读诊断视图**（`isMobile / fps / elapsed / basePixelRatio /
  aaMode`，活值转发）：引擎句柄（`scene` / `renderer` / `camera` / `systems`）与写入口
  （`dispose` / `start` / `resize` / `onRawFrame` / `paused` / `cameraOwner`…）
  一律不可见。旧实现把整个 Engine 实例整段复制给插件，零权限即可销毁引擎、注入每帧钩子
  或篡改渲染状态。字段清单（`ENGINE_VIEW_KEYS`）与 `CraftAPI.EngineView` 由机械校验双向锁定。

---

## 3. 关键时序（最容易出错的地方）

组装根的启动顺序是**契约**，改之前先读这一段：

```
loadSaveResult(provider)          // 读档：只拿到 palette 名字，还没有方块注册表
  └─ world.stageEdits(palette, edits)   // 阶段一：暂存原名，不解析
plugins.registerBuiltin + enable  // 内置插件（可信，可拿 BuiltinDeps）
plugins.register + enable         // 数据 mod（公开 register，不打 trusted，同一位置）
  └─ world.commitStagedEdits()    // 阶段二：注册完成后把原名解析成数字 id
      └─ smelting.restore(...)    // 熔炉实例恢复（判据读 world.edits）
          └─ smelting.degradeUnknownSlots(...)  // 材料校验：必须在注册之后
```

1. **载档早于注册**。`loadSaveResult`（组装根 `src/main.ts`）跑的时候 registry 里只有 air，
   任何「边读边解析」的做法都会把 mod 方块判成未知。
2. **palette 必须两阶段解析**。阶段一 `stageEdits`（`src/world/world.ts`）只把名字记下来；
   阶段二 `commitStagedEdits`（`src/world/world.ts`）才查表，调用点在组装根的启动序列里。
   解析不到的条目进 `unresolved`，**该格保持 air 但不丢名字**。
3. **熔炉材料校验同理**。`degradeUnknownSlots`（`src/main.ts` 启动序列末尾）必须晚于所有内容注册；
   早一步就会把 mod 材料判成未知、清空槽位，再被自动保存固化 —— 这是丢档，不是显示错误。
4. **推论（最重要的一条）**：构建期 mod 必须在**与内置插件相同的启动位置**注册并启用
   （组装根里 `plugins.register(def)` + `enable(id)`，位置在 `commitStagedEdits` 之前），
   不能依赖运行期 `CraftAPI.plugins.enable`——后者必然晚于 `degradeUnknownSlots`。
   注意 mod **不走** `registerBuiltin`：那条路径会给 id 打 trusted 标记、让插件拿到
   `BuiltinDeps`（HUD / World / saveNow 等宿主能力），数据 mod 不该有这种能力。
   将来真要支持运行期加载，正解是把降级**整体后移**到「所有 mod 注册完成」之后，
   而不是给降级加白名单。
   内置插件（trusted）可经 `BuiltinDeps.enchanting` 读取附魔状态；P5-6 起统一走
   `effectLevel(map, id)` / `effectTierOf(source, itemKey, id)`，字段名即附魔 id、键为
   `i:<itemId>`。数据 mod 不打 trusted、拿不到 `BuiltinDeps`，只能通过公开扩展点参与结算。

**违反时序会表现成什么**（这些症状几乎都不指向真正的原因）：

| 把顺序改成                 | 玩家看到的现象                                 | 实际原因                                       |
| -------------------------- | ---------------------------------------------- | ---------------------------------------------- |
| 载档时直接解析 palette     | 世界回来时 mod 方块全变 air，重装 mod 也不恢复 | 名字在解析那一刻被丢掉，`unresolved` 是空的    |
| 熔炉校验提到注册之前       | 熔炉空着，材料凭空消失，且再也找不回           | 判未知 → 清槽 → 自动保存把清空固化             |
| mod 走运行期 `enable`      | 首次载档正常，第二次进游戏熔炉空了             | 首次是降级前注册、二次是降级后才注册，时序不同 |
| 注册晚于首个 `initialLoad` | 方块在存档里存在，但区块里画不出来             | 差分只在区块生成时落到 `chunk.data`            |

**注册刷新的合并（v1.6.6）**：每次 `registerBlock` / `registerTile` 都会立即触发一次宿主刷新
（HUD 面板重建 + `ChunkManager.invalidateConfig` —— 全部网格重排 + 配置下发 Worker），
每个数据表注册（配方 / 熔炼 / 燃料 / 食物 / 可燃）触发 `rebuildContentIndex`
（JEI 倒排表 + 合成面板全量重建）。批量注册 mod 内容时，默认成本是「注册数 × 全量重建」。
`CraftAPI.batch` / `batchAsync` 把一批注册合并成末尾一次刷新：

- 注册表写入仍**逐条同步生效**，被延迟的只是消费方刷新，批次内读取注册表 / 存档不受影响；
- **嵌套批次**只在最外层结束时刷新；`steps` 抛错也会刷新已执行的注册；权限逐项生效；
- 插件启用路径由宿主统一套用 `batchAsync`（对异步 setup 同样安全）；mod 自身做连续注册时，
  同步批量包 `batch`、含 `await` 的包 `batchAsync` 即可，通常无需自己处理刷新时机。

---

## 4. 失败模式统一原则

**一律降级，不整档拒绝。** 缺一个 mod 不该让玩家的世界打不开。

| 缺失内容     | 行为                                                          | 可恢复                             |
| ------------ | ------------------------------------------------------------- | ---------------------------------- |
| 方块         | 该格变 air，原名保留在 `unresolved`，保存时按原名回写 palette | 是：重新装回 mod，下次载档自动恢复 |
| 熔炉槽位材料 | 该槽降级为空槽，其余槽与存档完好，warning 到玩家              | 部分：材料已丢，需重新获取         |
| 配方 / 数值  | 该条目不存在，其它内容不受影响                                | 是：装回 mod 即恢复                |
| 整个存档版本 | v1/v2 判 `legacy`：备份原档 + 提示，新建世界                  | 否（但原档留底）                   |

判据分层：`corrupt`（真损坏，无法信任内容）与 `legacy`（版本过旧，内容可信但格式不兼容）
必须分开，前者才允许丢弃。

---

## 5. 已落地的阶段与 commit

| 阶段 | commit    | 解决的核心问题                                                                             | 关键文件                                                                      |
| ---- | --------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| P0-a | `e5e7ac8` | 存档 v3：palette 命名空间 + 两阶段解析 + 缺 mod 降级                                       | `src/save/save.ts`、`src/world/world.ts`、`src/main.ts`                       |
| P0-b | `24234d8` | chunk 存储访问器收口：调用方不再直接摸 `chunk.data/sky/block`，为换存储铺路                | `src/world/world.ts`、`src/world/light.ts`、`test/storage-access.test.ts`     |
| P0-c | `f71e0f2` | 方块注册表命名空间解析 + mod 方块 id 自动分配（`MOD_BLOCK_ID_START` 现为 295，容量 65241） | `src/world/blocks.ts`、`test/block-registry-namespace.test.ts`                |
| P0-d | `71e2c55` | 方块 id 16 位（`Uint16Array`）+ 图集 64×64：天花板从「id 槽位」换成「图集格数」            | `src/world/world.ts`、`src/world/blocks.ts`、`src/gfx/atlas.ts`               |
| P1a  | `260f853` | 配方 / 熔炼 / 燃料 / 食物 / 可燃表的数据表注册口；`priority` 决定匹配顺序                  | `src/core/registry.ts`、`src/player/crafting.ts`、`src/core/tuning.ts`        |
| P1b  | `e0cbe59` | 纹理注册口 + `TileSpec` 参数化 DSL；`registerTile` 同时接受 painter 与 spec                | `src/gfx/tileSpec.ts`、`src/gfx/atlas.ts`、`test/texture-spec.test.ts`        |
| P2   | `e540fe5` | `mods/` 扫描 + `mod.json` schema + 构建期生成 + CI 静态校验 + demo mod                     | `src/core/modManifest.ts`、`src/plugins/dataMod.ts`、`scripts/check-mods.mjs` |

P0 三块合起来解决「id 冲突 + 存档不可移植」，P0-d 把 id 空间真正打开（P1b 的容量守卫随之从
1024 格改判 4096 格），P1a/P1b 解决「mod 能声明什么」。
P1a 之后熔炉未知材料降级为空槽、JEI 索引可重建；P1b 之后 mod 方块能有自己的外观。
P2 之后第三方只需往 `mods/` 里放声明就能加内容，`manifest` 成为冲突（`override`）与权限的唯一声明处。

**P1 之后 mod 实际能注册什么**（`src/core/registry.ts` 的统一入口 + 各表自己的校验）：

| 内容                 | 注册的是什么                   | 同名默认行为            | 缺省 / 非法时                       |
| -------------------- | ------------------------------ | ----------------------- | ----------------------------------- |
| 方块                 | 命名空间名 + 纹理名 + 可选 id  | 报错                    | 名字非法 / id 越界 → 注册即抛       |
| 纹理                 | `TileSpec` 或 painter 函数     | 覆盖不占新格            | `validateTileSpec` 一次报出全部错误 |
| 配方                 | 有序 / 无序 + `priority`       | 报错                    | 材料标识不认识 → 永不匹配           |
| 熔炼                 | 输入 → 输出（可带经验 / 时长） | 报错                    | 熔炉侧该槽降级为空槽                |
| 燃料 / 食物 / 可燃表 | 名字 → 数值                    | 报错（`override` 可改） | 条目不存在，按「无此特性」处理      |

`priority` 只管匹配顺序（同一输入有多条配方时先试谁），**不构成覆盖**；改既有条目必须显式 `override`。

### 5.1 P2 分发层：`mods/<id>/mod.json`

数据 mod 只有声明、没有代码。构建期 `scripts/generate-mods.mjs` 扫描 `mods/*/mod.json`，
按 id 升序渲染成 `src/plugins/generated.ts`。生成物**提交进仓库**（可 diff、可 review），
`npm run check:mods` 校验它与源逐字节一致 —— 手改生成物即失败。
`package.json` 的 `prebuild` 挂着同一个脚本，所以 `npm run build` 与 CI 阶段 3 都会先重新生成。

| 字段                             | 必填 | 说明                                                                                               |
| -------------------------------- | ---- | -------------------------------------------------------------------------------------------------- |
| `id`                             | ✓    | `^[a-z0-9][a-z0-9._:-]{1,63}$`，且必须等于目录名                                                   |
| `name`                           | ✓    | 展示名                                                                                             |
| `version` / `description`        |      | 透传给插件 manifest                                                                                |
| `apiVersion`                     |      | semver 范围；引擎 `PLUGIN_API_VERSION = 2.1.0`，demo 写 `^2.1.0`（写 `^1.0.0` 会被注册拒绝）       |
| `permissions`                    |      | 13 项插件权限的子集，未知项构建期报错                                                              |
| `overrides`                      |      | `<目标名>#<字段>`，字段限 `food_value` / `flammable` / `fuel` / `smelt` / `recipe`                 |
| `tiles`                          |      | tile 名 → `TileSpec`（`base` / `noise` / `patterns`），名字必须带 `<modid>:`                       |
| `blocks`                         |      | 声明式方块：`name` + `tiles{top,bottom?,side?}` 必填，其余字段（`shape` / `hardness` / …）有默认值 |
| `recipes`                        |      | `Recipe`：`{ id, label, pattern? \| shapeless?, result: { material, count }, priority? }`          |
| `smelting`                       |      | `SmeltEntry`：`{ id, output }`（**没有** count 字段，字段名是 `id` 不是 `input`）                  |
| `fuels` / `foods` / `flammables` |      | `{ id, units }` / `{ id, food, saturation }` / `{ id, chance }`                                    |

**命名规则**：所有 mod 内容名（tile / 方块 / 配方 id / 材料名）必须带 `<modid>:` 前缀，
与内置裸名区分。`overrides` 的目标是唯一例外 —— 它指向既有条目，允许 `minecraft:stone` 形式，
`minecraft:` 前缀在生成时归一成内置裸名 `stone`。

**setup 由生成器合成**：`src/plugins/dataMod.ts` 的 `compileDataMod(manifest)` 把声明编译成
`{ manifest, setup(ctx) }`，`setup` 内部按 **tile → block → 配方 → 熔炼 → 燃料 → 食物 → 可燃表**
的固定顺序调用 `ctx.api.registerXxx`（`registerBlock` 会校验纹理已注册，顺序不能换）。
`overrides` 里的条目注册时带 `{ override: true, source: <modid> }`，其余条目只带 `source`。
`setup` 会再校验一次 manifest，失败即抛，由 `PluginService` 把该 mod 标成 `failed`（失败隔离，
不会拖垮整局游戏）。

**构建期校验（`npm run check:mods`）**：JSON 与必填字段、id 格式与目录一致、跨 mod 重名、
内容名前缀、权限白名单、tile 引用、override 目标存在与字段合法、生成物同步、图集容量预检
（已用 + mod tile + `ATLAS_MIN_FREE_TILES` ≤ `ATLAS_CAPACITY`）。脚本自带 7 组坏样本自检。

**注册路径**：组装根对 mod 调 `plugins.register(def)` + `enable(id)`，**不是** `registerBuiltin` ——
后者会打 trusted 标记、让插件拿到 `BuiltinDeps`，数据 mod 不该有宿主能力。

---

## 6. 已知约束与天花板

这一节比上面的进展更重要 —— 16 位 id 落地后，**瓶颈已经从「id 槽位」换成「图集格数」**，
下面的排序按新瓶颈重排。

| 约束                       | 现状                                                                                                                                                                                                                                                                                                                 | 影响 / 计划                                                                                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **id 不再是天花板**        | 16 位 id 已落地：`MAX_BLOCK_ID = 65535`，`Chunk.data` 是 `Uint16Array`（`sky` / `block` 仍是 `Uint8Array`，光照等级 0~15 用不到 16 位）。内置占 1..464（末尾为 458~464 流水 `water_flow_1..7`，其前为雪层变体、星铁系与溶洞系），内置插件「飘摇的植物」占 307~314，mod 分配器 `MOD_BLOCK_ID_START = 465`、容量 65071 | id 侧已经没有硬缺口。起点**已按「id 只追加」落到 465**：内置段不能后移，只能把 mod 起点顺延；日常以 `src/world/blocks.ts` 的常量实际值为准                  |
| **纹理图集才是天花板**     | `GRID = 64` → `ATLAS_CAPACITY = 4096` 格（画布 1024×1024，`TILE × grid`），已用 640（内置 604 + 插件植物 36，v1.6.14 实测），余 3456，下限守卫 `ATLAS_MIN_FREE_TILES = 1024`（容量 25%，约 341 个三面方块）                                                                                                          | 4096 ÷ 每方块 3 面 ≈ **1365 种方块**。`MAX_GRID` 已顶到 64，再往上得换多页图集（shader 与 UV 都要改），所以容量守卫必须提前叫，而不是等运行时抛「图集已满」 |
| **没有 `registerItem`**    | 物品标识只有「方块名 / `item:xxx`」两种                                                                                                                                                                                                                                                                              | 新食物只能挂在既有物品或方块名上，做不出「独立物品栏条目」。等物品体系单独设计                                                                              |
| **群系与生成阶段不可扩展** | `BiomeId` 是联合类型，`BIOME_PROFILES` 与 `TERRAIN_STAGES` 是谓词级联，mod 无法追加                                                                                                                                                                                                                                  | 加群系要改联合类型 + 配置表 + 阶段断言，成本高，留后续                                                                                                      |
| **存储访问器仍有逃逸口**   | 6 处允许碰裸缓冲：`world.ts`（`Chunk` 自身 + 生成器 payload）、`meshSource.ts`、`snapshotSource.ts`、`mesh.worker.ts`，清单在 `test/storage-access.test.ts` 顶部                                                                                                                                                     | 换存储时按清单逐条改；守卫是类型判定而非文本匹配，`as any` 洗类型也拦得住                                                                                   |

### 6.1 已废弃方案：chunk 局部 palette（保留作历史记录）

原计划是「chunk 局部 palette（位压缩 + 每 chunk 调色板）」，P0-b 的访问器层就是为它铺的路。
**结论：已废弃。** 实际走的是 **16 位 id + 图集 64×64**（PR #76，main `71e2c55`）。

没走它的理由：代价要同时改快照 / Worker / mesher 三处协议（`MeshSnapshot` 的缓冲宽度、Worker 配置、
greedy mask 的位打包全都要重做），而每格只省 1 字节；它换来的「无限 id」在 4096 tile ≈ 1365 种方块
面前是假的 —— 先撞到的是图集，不是 id。P0-b 也没白做：访问器层让这次换存储只改了 `world.ts` 一处。

---

## 7. 踩过的坑（写给未来的自己）

| 坑                       | 现象                                                                                                                                                                                                                  | 现在怎么防                                                                                   |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **门禁绿 ≠ 通过**        | 三次同类事故：① 新测试没登记进 `scripts/test-suites.mjs`，门禁根本没跑它；② 合并 `origin/main` 时 `verify.yml` 阶段 6 整段丢失，本地 `verify:node` 读 package.json 看不出来；③ 守卫测试自己写成自证式断言（断言恒真） | `npm run check:ci` 做「CI 阶段 ↔ 测试清单」集合比对并自带自检；守卫必须喂坏样本证明会 FAIL   |
| `.gitignore` 的裸 `core` | 裸模式匹配任意层级，把 `src/core/` 整个忽略掉，改 `core/` 下的文件根本不进版本库                                                                                                                                      | 已改成 `/core`（只匹配根目录）                                                               |
| 热点测试的 hash 断言     | `test/mesher-hotspot.test.ts` 只比较同进程两次结果，**不与基线比对**，跨进程漂移拦不住                                                                                                                                | 已知局限；需要跨版本守护时另建基线比对                                                       |
| 计时断言                 | 墙钟耗时在不同机器上抖动巨大，进门禁必红                                                                                                                                                                              | 一律不许进门禁（已写进 `docs/TESTING.md`），改用结构量守护                                   |
| 内容注册晚于熔炉降级     | mod 材料被判未知 → 清空槽位 → 自动保存固化，玩家丢档且无报错                                                                                                                                                          | 注册时机写进组装根 `src/main.ts` 启动序列的注释 + `test/content-registries.test.ts` 降级三例 |

---

## 8. 后续阶段

| 阶段   | 内容                                                                                                             | 前置依赖            |
| ------ | ---------------------------------------------------------------------------------------------------------------- | ------------------- |
| **P2** | `mods/` 目录扫描 + manifest schema（含 `override` 声明）+ CI 静态校验 + 一个 demo mod                            | P1a / P1b 已完成    |
| **P3** | 代码 mod（可执行扩展）：需要先定 API 稳定性承诺、加载顺序、错误隔离                                              | P2 + 信任模型再评估 |
| 扩容   | **已落地**：16 位 id + 图集 64×64（PR #76，main `71e2c55`）。原「chunk 局部 palette」方案**已废弃**，权衡见 §6.1 | —                   |

P2 的关键不是扫描目录，而是**让 manifest 成为冲突与权限的唯一声明处** —— 现在 `override`
只能写在代码里，第三方 mod 没有代码，就必须有 manifest。
