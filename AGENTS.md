# AGENTS.md · Minecraft TS

TypeScript + three.js 的体素 Minecraft 复刻。**运行时依赖为 three.js**（渲染，内联）与 **qr-creator**（按需动态加载，用于房间码二维码），其余全部手写：
体素世界、区块流式加载、带 AO 的网格生成、程序化像素纹理、昼夜天空、物理碰撞、实体 AI、
触控适配、存档与扩展 API。构建产物是**单文件 `dist/index.html`**，可 `file://` 直接打开。

> 本文件是**入口**，只给命令、目录地图、数据地图与规则索引。
> 规则正文在 **[docs/agent/rules/](docs/agent/rules/README.md)**（带稳定 ID，可直接引用），
> 架构细则见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，
> 测试矩阵见 [docs/TESTING.md](docs/TESTING.md)，
> 运作手册与排查见 [docs/agent/RUNBOOK.md](docs/agent/RUNBOOK.md)，
> 文档总索引见 [docs/README.md](docs/README.md)。
> **冲突时以 `docs/` 为准**，不要在这里另立一套口径。

---

## 1. 常用命令

```bash
npm ci
npm run typecheck        # tsgo --noEmit（strict），必须 0 error
npm run build            # typecheck + 单文件 dist/index.html
npm run verify           # 唯一验收入口（清单驱动）
npm run verify:node      # 跳过浏览器实景（本地 / 无 GPU 环境）
npm run verify:list      # 打印当前清单（唯一权威顺序）
npm run verify:check     # 清单 / package.json / CI 一致性自检
npm run build:server     # typecheck + 打 headless CLI（dist-server/cli.js，无渲染依赖）
npm run server           # 本地批处理：--seed / --ticks / --dt / --radius / --game-mode / --every / --out
npm run server -- --serve # 服务模式：WebSocket 状态流（--port / --tick-rate / --verbose）
npm run check:docs       # 文档一致性门禁（版本 / 计数 / 索引完备性）
npm run check:rules      # Agent 规则集门禁（ID / 级别 / 清单 / 索引）
```

| 命令             | 覆盖内容                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------ |
| `check:version`  | 双轨版本号格式、package.json / version.ts / README 三处一致、源码禁硬编码版本字面量        |
| `check:tasks`    | 任务卡契约（`python3 docs/agent/validate.py --strict`），outputs 逐条机械校验              |
| `check:docs`     | 文档一致性：版本、方块与群系数量、id 段、测试清单登记、活文档索引完备、入口文档体量预算    |
| `check:rules`    | 规则集：ID 唯一与格式、级别合法、正文非空、rules.json 不过期、索引覆盖全部规则、锚点可解析 |
| `check:mods`     | 数据 mod 静态校验：schema、跨 mod 重名、生成物与源同步、图集容量预检                       |
| `lint` / `check` | Biome 静态门禁（lint + format + import 排序）                                              |
| `typecheck`      | TypeScript strict，0 error                                                                 |
| `verify`         | 全量：静态门禁 → 构建 → 逻辑 / 光照 / 网格 / 服务 / 诊断 / 玩法 → 浏览器实景 → 视觉回归    |
| `verify:node`    | 同上但跳过浏览器实景（无 GPU 环境用这个）                                                  |
| `verify:browser` | 只跑门禁 + 构建 + 实景                                                                     |

**命令清单不要在文档里复制第二份**：`scripts/test-suites.mjs` 是唯一权威清单，
`npm run verify:list` 打印它，`npm run verify:check` 校验它与 package.json、CI 工作流一致，
`npm run check:ci` 校验 CI 的 8 个阶段与清单分组一一对应，并守卫 Pages 门禁、main 并发策略与 Action 版本。

单组运行：`node scripts/run-verify.mjs --group <分组>` 或 `--only <用例>`，
`--dry-run` 只打印命令，`--keep-going` 失败后继续跑完并汇总。

Linux 无 GPU 环境跑浏览器组（整组共用一个 Xvfb 会话）：

```bash
CHROME_PATH=/usr/bin/chromium MC_HEADLESS=0 MC_GL=desktop \
  xvfb-run -a -s "-screen 0 1280x760x24" node scripts/run-verify.mjs --group browser
```

CI（`.github/workflows/verify.yml`）分 7 个阶段调用同一执行器，与本地 `npm run verify`
等价，要求全部用例 **100% PASS**；`pages.yml` 把 `npm run build:web` 的多文件产物 `dist-web/`
部署到 GitHub Pages。

---

## 2. 目录地图

```
src/
├── main.ts            组装根入口（接线在 src/bootstrap/）
├── core/              引擎内核：主循环、类型常量、唯一版本源、tuning 数值中心
├── services/          服务层：ServiceContainer（类型化 DI）/ events/ / plugins/ / perf/ / net/ / replay/
├── api/               CraftAPI 门面（薄适配层，兼容旧 22 项 + plugins / events 命名空间）
├── world/             体素世界：world / chunkManager / generator / terrainTypes / mesher / light /
│                     botany / plantTraits / workerPool / drops / ecology / geology
├── gfx/               渲染：atlas（程序化像素纹理）/ atmosphere（天空·雾·光比纯模型）/ sky / particles / highlight
├── player/            玩家：player / physics / survival / crafting / smelting / jei
├── entity/            实体：entity / models / tnt / droppedItem / breeding
├── ai/                实体 AI 五层：Perception / Memory / Pathfind / Goals / BehaviorTree
├── input/             键鼠 input 与触控 touch
├── ui/                HUD、合成界面与样式
├── save/              存档：LocalStorageProvider、validateSave、palette
├── audio/             音效
├── diagnostics/       运行时诊断组（只读快照检查、F3 报告、10s 自动采样）
└── plugins/           builtin/（默认启用）/ example/（示例，默认不启用）

docs/
├── README.md          活文档总索引（完备性由 check:docs 守卫）
├── features/          特性分册（README 拆出的当前能力说明）
├── agent/             Agent 工作区：RUNBOOK / 任务卡 / 领域词表 / rules/
│   └── rules/         规则集：8 个主题分册 + rules.json 清单 + 索引页
├── specs/ plans/      现行设计规格与执行计划
├── experience/        踩坑背景与原理推导
└── archive/           归档：历史计划、审计报告（只作沿革参考）

scripts/               verify 执行器 / 清单 / 各类 check 脚本
src/server/            Headless CLI 服务端：组装根 / 逻辑区块调度 / 合成输入 / 状态输出 / WebSocket 会话 / 插件宿主
test/                  Vitest 单测（test/*.test.ts）+ 浏览器实景脚本
native/rust-plugin-v2/ Rust 插件 V2（WASM 载体）
mods/                  数据 mod
```

**依赖方向单向**：`main → services → 业务模块`。`api/` 只做适配；
插件只依赖 `PluginContext`，**不 import 引擎内部实现**。

关键常量（`src/core/types.ts`）：`CHUNK_SIZE=16`、`WORLD_HEIGHT=256`（16 个 16³ section）、
`SEA_LEVEL=30`、`MAX_BLOCK_ID=65535`。

---

## 3. 数据地图（速查）

> 这一节是**唯一**记录这些数字的地方；其它文档一律链接过来，不要复制。
> 规则条文见 [data-integrity.md](docs/agent/rules/data-integrity.md)。

### 方块 id 段

内置方块 id **只追加**，不得调整或重排（旧存档 `edits` 差分按 id 指向方块）。

| id 段        | 内容                                                            |
| ------------ | --------------------------------------------------------------- |
| 1~91         | 基础方块 + 早期植物                                             |
| 92~119       | 花海扩充 28 种植物                                              |
| 120~147      | 28 种花卉                                                       |
| 148~188      | 早期扩充与插件植物 181~188                                      |
| 189          | 簇花 `bloom_cluster`                                            |
| 190~197      | 「愿春风永续」插件花卉                                          |
| 198~200      | 极寒冰                                                          |
| 201~229      | 深邃之海                                                        |
| 230~255      | 热带风光                                                        |
| 256~280      | 荒芜的大陆                                                      |
| 281~290      | 沙漠与绿洲                                                      |
| 291~294      | 草原生态                                                        |
| 295~306      | 山地之王 / 遥远的地平线                                         |
| 307~314      | 内置插件「飘摇的植物」                                          |
| 315~332      | 铜矿工艺与青铜时代                                              |
| 333~348      | 农夫乐事                                                        |
| 349~357      | 原版体验还原工程                                                |
| 358          | 绘画台                                                          |
| 359~364      | 村民职业与工作站                                                |
| 365~376      | 动态海洋与更真实的岛屿                                          |
| 377          | 基础体验还原（箱子 `chest`）                                    |
| 378~379      | 基础体验还原（附魔台 / 铁砧）                                   |
| 380          | 基础体验还原（雪面薄层 `snow_layer`）                           |
| 381~387      | 基础体验还原（薄雪层家族变体 `snow_layer_2..8`，层级编码进 id） |
| <<<<<<< HEAD |
| 388~389      | 基础体验还原（潮涌核心 `conduit` / 信标 `beacon`）              |
| 390~425      | 行星式内容更新（陨星链 / 天象工艺 / 星辉生态与建材 / 观星台）   |
| 426~457      | 溶洞更新（石灰岩 / 钙华 / 滴石建材、溶洞生态、暗河与溶洞厅）    |
| 458~464      | 生存模式更新（流水 `water_flow_1..7`，`fluidLevel` 1~7）        |
| =======      |
| 388          | 潮涌核心 `conduit`（P7-2，vanilla-max）                         |
| 389          | 信标 `beacon`（P8-A，vanilla-max）                              |
| 390~396      | 生存模式更新（流水 `water_flow_1..7`，`fluidLevel` 1~7）        |
> > > > > > > 32e143f (chore(rebase): 并入上游后同步方块 id / 图集账本与文档格式)

当前内置方块（含雪层变体）**428** 种、最大 id **464**，新内置方块**从 465 起**。
mod 自动分配器 `MOD_BLOCK_ID_START = 465`、容量 **65071**（465~65535），按注册顺序确定性分配。

### 其他

- **群系**：45 个群系（含环礁 `atoll`、行星式 4 个星象群系与溶洞 2 个喀斯特群系），定义在 `src/world/terrainTypes.ts` 的 `BiomeId`，
  地表与装饰规则收在 `BIOME_PROFILES` 一张表里。
- **植物**：内置 28 种（id 92~119）、28 种花卉（id 120~147）；插件 22 种
  （id 159~164 / 181~188 / 190~197）。
- **图集**：64×64 = 4096 tile，按每方块 3 面算约 1365 种方块——真正的容量天花板。
- **版本**：[src/core/version.ts](src/core/version.ts) 是唯一来源。

---

## 4. 工作流

1. 先读 [docs/agent/rules/README.md](docs/agent/rules/README.md)，按主题打开相关分册。
2. 改之前跑 `npm run typecheck` 与 `npm run lint`，确认基线干净。
3. 改完后：相关 `test:*` → `npm run check` → `npm run verify` 全绿（无 GPU 用 `npm run verify:node`，必须整链退出码 0；禁止只跑 `lint` / 单组就把门禁留给 CI；仅浏览器组可留 CI 且需如实说明）。新增 CraftAPI 方法同步权限表三处，见 [WF-003](docs/agent/rules/workflow.md)。
4. 提交信息写清「修了什么 / 为什么」，不要只写 `update`。

**不要提交**：`dist/`、`test/artifacts/`、`coverage/`。CJS 快照目录与脚本已随 #54 删除。

---

## 5. 扩展点速查

| 想做什么          | 入口                                                                    |
| ----------------- | ----------------------------------------------------------------------- |
| 加方块 / 纹理     | `src/world/blocks.ts` 的 `registerBuiltinBlocks` + `src/gfx/atlas.ts`   |
| 加地形 / 群系装饰 | `src/world/terrainTypes.ts` 的 `BIOME_PROFILES`                         |
| 加植物与生态规则  | `src/world/plantTraits.ts`（能量特性）+ `src/world/botany.ts`           |
| 加实体            | `src/entity/`                                                           |
| 加玩法            | `src/player/survival.ts`                                                |
| 写插件            | `src/plugins/example/welcome.ts` 是完整契约示例                         |
| 加运行时检查      | `src/diagnostics/RuntimeDiagnostics.ts`                                 |
| 改太阳投影阴影    | `src/world/sunShadows.ts`（高度场）+ `chunkManager.ts` 的 `injectLight` |

插件契约要点：`manifest.id`（建议 `作者:名称`）、`dependencies`、`permissions`
（`world:write` / `player:write` / `save:write` / `api:emit` / `blocks:register`
/ `botany:register` / `plugins:manage` 等）；未声明的写能力在插件上下文里会抛错。
`setup(ctx)` 可返回 teardown 函数或用 `ctx.onDispose(fn)`，二者都会执行。

---

## 6. 文档索引

当前口径只认下表列出的活文档；历史 spec / plan、验收报告与旧专题文档都在归档区
（统一索引见 [docs/README.md](docs/README.md)）。

| 文件                                                     | 管什么                                                      |
| -------------------------------------------------------- | ----------------------------------------------------------- |
| [README.md](README.md)                                   | 对外说明：定位、快速开始、当前能力速览与文档导航            |
| [README_EN.md](README_EN.md)                             | 英文版入口（与中文版同步维护）                              |
| [CHANGELOG.md](CHANGELOG.md)                             | **版本沿革唯一记录**：各版本变更、修复与验证情况            |
| [docs/README.md](docs/README.md)                         | 活文档总索引（完备性由 `check:docs` 守卫）                  |
| [docs/agent/rules/README.md](docs/agent/rules/README.md) | **Agent 规则集**：81 条规则，8 个主题分册，稳定 ID          |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)             | 分层设计、三大服务契约、插件生命周期、网格化 / 地形管线     |
| [docs/features/](docs/features/)                         | 特性分册：玩法、方块、地形、生态、联机、扩展 API            |
| [docs/MOD-SYSTEM.md](docs/MOD-SYSTEM.md)                 | mod 系统：已定决策、启动时序契约、失败降级、id / 图集天花板 |
| [docs/TESTING.md](docs/TESTING.md)                       | 测试体系、Vitest 入口、各测试组职责与断言数                 |
| [docs/EXPERIMENTS.md](docs/EXPERIMENTS.md)               | 3D 优化的受控实验：设置 / 原始数据 / 结论与复现             |
| [docs/RUST_PLUGIN_V2.md](docs/RUST_PLUGIN_V2.md)         | Rust 插件 V2：两种 WASM 载体、编译层服务注册                |
| [docs/PROJECT-EXPERIENCE.md](docs/PROJECT-EXPERIENCE.md) | 硬规则索引（旧入口，现指向规则集）                          |
| [docs/experience/](docs/experience/)                     | 踩坑背景与原理推导                                          |
| [docs/agent/RUNBOOK.md](docs/agent/RUNBOOK.md)           | 运作手册：开发流程、基线命令、运行时诊断、常见问题          |
| [docs/agent/tasks/](docs/agent/tasks/)                   | 任务卡（`touch.allow` / `outputs` 契约）                    |
| [docs/agent/domain.md](docs/agent/domain.md)             | 领域文档约定（GLOSSARY / ADR 懒创建）                       |
| [docs/specs/ plans/](docs/specs/)                        | 现行设计规格与执行计划                                      |
| [docs/archive/](docs/archive/)                           | 归档：历史 plan / spec、审计报告，仅作沿革参考              |

非官方学习项目，与 Mojang / Microsoft 无关。所有纹理均为代码逐像素绘制，不含任何原版资源。

---

## Agent skills

### Issue tracker

Issues / specs live as GitHub issues via the `gh` CLI (repo `qwerrrtttyyy/minecraft-web-replica`).
See [docs/agent/issue-tracker.md](docs/agent/issue-tracker.md).

### Triage labels

The five canonical triage roles. See [docs/agent/triage-labels.md](docs/agent/triage-labels.md).

### Domain docs

Single-context layout: one `GLOSSARY.md` + `docs/adr/` at the repo root (created lazily).
See [docs/agent/domain.md](docs/agent/domain.md).
