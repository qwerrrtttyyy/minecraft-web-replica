# Minecraft TS —— TypeScript 体素引擎复刻

<p align="center">
  <img src="docs/assets/showcase.webp" width="720" alt="实机演示：清晨森林 → 挖掘 → 黄昏 TNT → 星空">
</p>

<p align="center">
  <b><a href="https://qwerrrtttyyy.github.io/minecraft-web-replica/">▶ 在线试玩</a></b>
  &nbsp;·&nbsp; <a href="#快速开始">本地运行</a>
  &nbsp;·&nbsp; <a href="docs/features/">特性总览</a>
  &nbsp;·&nbsp; <a href="docs/ARCHITECTURE.md">架构</a>
  &nbsp;·&nbsp; <a href="docs/TESTING.md">测试</a>
  &nbsp;·&nbsp; <a href="docs/README.md">文档索引</a>
  &nbsp;·&nbsp; <a href="README_EN.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/qwerrrtttyyy/minecraft-web-replica/actions/workflows/verify.yml"><img alt="verify CI" src="https://github.com/qwerrrtttyyy/minecraft-web-replica/actions/workflows/verify.yml/badge.svg"></a>
  <a href="https://github.com/qwerrrtttyyy/minecraft-web-replica/tags"><img alt="version" src="https://img.shields.io/github/v/tag/qwerrrtttyyy/minecraft-web-replica?label=version"></a>
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white">
  <img alt="three.js 0.170" src="https://img.shields.io/badge/three.js-0.170-049ef4?logo=threedotjs&logoColor=white">
  <img alt="runtime deps: three.js only" src="https://img.shields.io/badge/runtime%20deps-three.js%20only-2ea44f">
  <a href="LICENSE"><img alt="license MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

> 🤖 **本项目完全由 AI 生成**——全部源码、测试与文档均出自 AI 编程代理，人类仅提出方向。  
> ⚠️ **警告：项目处于激进改进阶段**——迭代极快，API、存档格式与游戏行为随时可能变动，请勿用于生产环境。  
> 📖 生成方式、审核边界与质量边界见 [「关于本项目（诚实说明）」](#关于本项目诚实说明)。

**简体中文** | [English](README_EN.md)

一个架构清晰、依赖极轻的前端 Minecraft 基础复刻。运行时主要依赖为 **three.js**（渲染，内联）与 **qr-creator**（按需动态加载，用于房间码二维码），
其余全部手写：体素世界、区块流式加载、带 AO 的网格生成、程序化像素纹理、昼夜天空、
物理碰撞、实体 AI、触控适配、存档与扩展 API。构建产物是**单个自包含 HTML**，
离线、无外部资源、`file://` 双击即可运行；所有纹理均为代码逐像素绘制，不含任何原版资源。

> 当前正式版：v1 ｜ 当前非正式版：1.6.14（双轨版本号，规则见 [版本轨道](#版本轨道)）

## 当前能力速览

| 能力       | 现状                                                                                                                                                                                                                                          | 详见                                                           |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 世界与地形 | 45 个群系（含环礁、动态海洋岛屿、行星式星象群系、溶洞喀斯特群系与火山 / 荒原地底岩浆湖洞），默认 / 超平坦两种世界类型，经典高度场 / 3D 密度场两种生成方式，五阶段生成管线                                                                     | [地形与群系](docs/features/terrain-and-biomes.md)              |
| 方块与美术 | 内置方块 **436** 种（含雪层变体共 443）、最大 id 479，含岩浆 / 岩浆建材 / 喷涌口 / 岩浆晶簇与灌木丛 / 草丛，全部程序化像素纹理                                                                                                                | [方块与美术](docs/features/blocks-and-art.md)                  |
| 生存与合成 | 生命 / 饥饿 / 呼吸 / 挖掘 / 掉落 / 背包 / 经验与等级 / 附魔台与铁砧（含附魔书）/ 盾牌与格挡 / 箱子储物 / 钓鱼 / 铁桶取水倒水与挤奶 / 分级水流（海绵吸水、冲刷装饰、生物与掉落物顺流漂移）/ 死亡掉落装备 / 岩浆危害与喷涌 + 3×3 合成与熔炉烧炼 | [生存与合成](docs/features/survival-and-crafting.md)           |
| 光照       | 天空光 / 方块光双通道，烘焙进顶点色，昼夜与火把不增加 draw call                                                                                                                                                                               | [光照与天空](docs/features/lighting-and-sky.md)                |
| 生态       | 内置 28 种植物（id 92~119）、28 种花卉（id 120~147）；插件 22 种植物、16 条规则                                                                                                                                                               | [生态扩展点](docs/features/ecosystem-and-content.md)           |
| 实体 AI    | 感知 v2 / 记忆 / A* 寻路 / 目标效用 / 战斗五层 + 四档难度                                                                                                                                                                                     | [扩展 API](docs/features/extension-api.md)                     |
| 联机       | 多访客房间，宿主权威同步编辑、位置、实体与玩家状态                                                                                                                                                                                            | [多人联机](docs/features/multiplayer.md)                       |
| 扩展       | CraftAPI 门面 + 插件 / 事件服务 + WASM 载体                                                                                                                                                                                                   | [扩展 API](docs/features/extension-api.md)                     |
| 移动端     | 帧预算调度、触控适配、真机基准                                                                                                                                                                                                                | [实验性内容与移动端](docs/features/experimental-and-mobile.md) |
| 无头服务端 | Node CLI 跑完整模拟（同一份逻辑内核），固定步长驱动，JSON Lines 状态输出；前端可自由选择                                                                                                                                                      | [架构文档](docs/ARCHITECTURE.md)                               |
> 完整的特性清单见 [docs/features/](docs/features/)；版本沿革见 [CHANGELOG.md](CHANGELOG.md)。

## 快速开始

**在线试玩（GitHub Pages）**：<https://qwerrrtttyyy.github.io/minecraft-web-replica/>

```bash
npm install
npm run dev      # 开发服务器
npm run build    # 类型检查 + 构建为单文件 dist/index.html（可直接双击打开）
npm run lint     # Biome 代码质量门禁（构建 / CI 前置）

# Headless CLI 服务端：无渲染依赖地跑完整游戏模拟
npm run build:server
npm run server -- --seed 42 --ticks 900 --out state.jsonl        # 本地批处理：JSON Lines 全量快照
npm run server -- --serve --port 8080 --tick-rate 30            # 服务模式：WebSocket 状态流，任意前端可连
```

构建产物是**自包含的单文件 HTML**（three.js 已内联），无网络、无外部资源即可运行。

## 操作

| 按键             | 功能                                                                                |
| ---------------- | ----------------------------------------------------------------------------------- |
| WASD / 方向键    | 移动                                                                                |
| 空格             | 跳跃 / 水中上浮 / 飞行上升                                                          |
| 双击空格 或 F    | 切换飞行（Shift 下降，仅创造模式可用）                                              |
| Shift            | 潜行                                                                                |
| Ctrl / 双击 W    | 疾跑                                                                                |
| 鼠标左键（按住） | 破坏方块（按方块硬度计时，生存模式需按住挖掘，方块表面显示裂痕阶段，无 HUD 进度条） |
| 鼠标右键         | 放置方块 / 手持食物时进食 / 空手采集蓄能植物                                        |
| 鼠标中键         | 取样准星方块                                                                        |
| 滚轮 / 1-9       | 切换快捷栏                                                                          |
| E                | 方块库（全部注册方块，可搜索）                                                      |
| F5               | 第一 / 第三人称视角                                                                 |
| F3               | 调试面板                                                                            |
| F1               | 隐藏 HUD                                                                            |
| Esc              | 菜单（菜单里可进「设置」）                                                          |

**设置页**（标题屏「设置」链接 / 暂停菜单「设置」按钮）：音效开关与音量、视野 FOV、
渲染距离、视角灵敏度、反转 Y 轴，以及一键重置；**视频**组含粒子效果与视角摇晃。
画面只有唯一质量：设备原生 DPR 按平台上限恒直出，无画质档位 / 动态分辨率 / 超采样
（v1.6.4「流光」后处理链与 1.6.10 的动态分辨率 governor 已于 1.6.11 整体移除）。
设置页顶部另有分类导航与实时搜索，分组标题可点击折叠，便于快速定位。
**控制**组新增自动跳跃与触控灵敏度（仅移动端），**开发者**组提供调试信息常显、Greedy 网格合并、
网格化线程、自动保存间隔与设置导入导出。设置自动写入本机 localStorage，
换世界 / 删存档都不丢；游戏内核可用 `CraftAPI.settings.volume(v)` / `invertY(v)` /
`mesherThreads(v)` 等接口调整。

移动端：左下虚拟摇杆移动（推满疾跑），右侧空白处拖动转视角，
右下按钮为跳跃 / 破坏（长按持续挖）/ 放置（手持食物时变“进食”）/ 上升 / 下降，自带自动跳台阶。

玩法彩蛋：放置 **TNT** 后左键敲击点燃，1.6 秒后爆炸（可连锁，会波及玩家与生物）。

## 测试与门禁

全量核验由 `scripts/test-suites.mjs` 单一清单驱动，本地 `npm run verify` 与 CI 的 7 个阶段跑同一条链：

```bash
npm run verify        # 全量核验（唯一验收入口）
npm run verify:node   # 跳过浏览器实景（无 GPU 环境用这个）
npm run verify:list   # 打印当前清单（唯一权威顺序）
```

| 命令                          | 内容                                                                                                                                                                                                                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run check:version`       | package.json / version.ts / README 三处版本一致 + 源码禁硬编码版本字面量                                                                                                                                                                                                       |
| `npm run check:docs`          | 文档一致性：数量、id 段、测试登记、活文档索引完备、入口文档体量预算                                                                                                                                                                                                            |
| `npm run check:rules`         | Agent 规则集门禁：规则 ID、级别、清单与索引一致性                                                                                                                                                                                                                              |
| `npm run typecheck` / `build` | TypeScript strict + 单文件 `dist/index.html`                                                                                                                                                                                                                                   |
| `npm run lint` / `check`      | Biome 静态门禁（lint + format + import 排序）                                                                                                                                                                                                                                  |
| `npm run verify`              | 100+ 测试组全量（`test:terrain-system` / `test:ocean` / `test:wasteland` / `test:desert` / `test:desert-perf` / `test:farmers-delight` / `test:painting` / `test:profession` / `test:wind` / `test:bee` / `test:planet-update` / `test:karst-update` / `test:lava-update` 等） |

玩法与内容专项回归（均在 `npm run verify` 链中，详情见 [docs/TESTING.md](docs/TESTING.md)）：
`test:wind` / `test:bee` / `test:ocean` / `test:tide` / `test:current` / `test:islands` /
`test:wasteland` / `test:desert` / `test:desert-perf` / `test:farmers-delight` /
`test:painting` / `test:profession` / `test:experience` / `test:enchanting` / `test:chest` /
`test:structure-loot` / `test:survival-buckets` / `test:lava-update` / `test:fishing` / `test:atmosphere`（天空 / 雾 / 光比纯模型）/
`test:sun-shadows`（高度场光线追踪太阳阴影）。

完整测试矩阵、各测试组职责与断言数见 [docs/TESTING.md](docs/TESTING.md)。

## WebGPU 实验轨道（可选）

默认构建恒走 WebGL。只有 `WEBGPU=1` 的实验构建（`npm run build:webgpu`）才内联
`three/webgpu` 与 TSL compute 内核；显式 `?renderer=webgpu` 且实验开关开启时才启用。
阶段 3 的「compute storage 直连渲染」真机对照见 `npm run test:compute:render` 与
[基准口径](docs/BENCHMARKS.md)；该轨道是单区块实验面板，不接主渲染链、不替换生成 Worker。

## 版本轨道

- `vN`（如 `v1`、`v2`）是**正式里程碑**标签，只在里程碑发布时推进；
- `vX.Y.Z`（如 `v1.4.9`、`v1.5.0`）是**迭代版**标签，随日常迭代递增；
- 预发布版使用 SemVer 预发布标签：`1.5.0-alpha.1` → `1.5.0-beta.1` → `1.5.0-rc.1` → `1.5.0`。

双轨版本号的完整规范（`RELEASE` / `VERSION` 的含义、出现位置与推进纪律）见规则
[DATA-004](docs/agent/rules/data-integrity.md#data-004--版本双轨单一来源)，
`npm run check:version` 机械校验三处一致。

## 文档导航

| 文档                                             | 用途                                               |
| ------------------------------------------------ | -------------------------------------------------- |
| [docs/features/](docs/features/)                 | 特性分册：玩法、方块、地形、生态、联机、扩展 API   |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)     | 分层设计、服务契约、插件生命周期、网格化与地形管线 |
| [docs/TESTING.md](docs/TESTING.md)               | 测试体系、Vitest 入口、各测试组职责与断言数        |
| [docs/EXPERIMENTS.md](docs/EXPERIMENTS.md)       | 受控实验：设置、原始数据、结论与复现               |
| [docs/MOD-SYSTEM.md](docs/MOD-SYSTEM.md)         | mod 系统设计与 id / 图集天花板                     |
| [docs/RUST_PLUGIN_V2.md](docs/RUST_PLUGIN_V2.md) | Rust 插件 V2（WASM 载体）                          |
| [docs/agent/rules/](docs/agent/rules/README.md)  | Agent 规则集：81 条规则，8 个主题分册，稳定 ID     |
| [docs/agent/RUNBOOK.md](docs/agent/RUNBOOK.md)   | 运作手册：开发流程、运行时诊断、常见问题           |
| [docs/README.md](docs/README.md)                 | 活文档总索引（完备性由 `check:docs` 守卫）         |
| [CHANGELOG.md](CHANGELOG.md)                     | 版本沿革唯一记录                                   |
| [CONTRIBUTING.md](CONTRIBUTING.md)               | 贡献指南与提交规范                                 |

## 技术栈

- Node.js 22+（`engines.node >= 22`，CI 与本地统一；`npm ci` 可复现）
- TypeScript（`tsgo` native-preview 7.0；测试工具链保留 TS 5.6.3）
- three.js 0.170（唯一运行时依赖）
- Vite 6 + vite-plugin-singlefile（`npm run build` 产出单文件 HTML）

## 关于本项目（诚实说明）

### 生成方式

本项目——包括**全部源码、测试、构建脚本、CI 配置与文档**——**完全由 AI 生成**。
人类维护者的角色仅限于提出方向、拆分任务与决定何时合并，不进行逐行人工编写。

### 关于自动化审核与本文档的改进

- 仓库此前的测试体系、CI 全绿结果、诊断组与「工程化」承诺，**同样是 AI 产出的一部分**，
  不构成人工代码审计。测试通过只证明既有断言未被违反，不等于没有缺陷。
- 本文档此前的**工程化改进**（贡献指南、Issue/PR 模板、CHANGELOG、徽章、英文版、
  「参与贡献」区块）与本节的诚实说明，**也由 AI 分析生成**——包括对项目历史提交、
  PR 记录与代码质量的审核结论，均来自 AI，请以审慎态度对待。

### 质量边界

- **激进改进阶段**：接口、存档格式与玩法仍在快速演进，破坏性变更是常态，
  请勿将本项目作为依赖或用于生产。
- **已知限制**：方块 id 是 16 位（`Uint16Array`，上限 65535），mod 分配器起点 480；真正的天花板是纹理图集（4096 格）；
  JS 插件只做能力裁剪、没有沙箱（真正的隔离只在 WASM 载体）；浏览器软渲染（llvmpipe）
  帧率有限，真实 GPU 未做 profiling；部分子系统仅有 AI 编写的测试覆盖。
- **最好的验证方式不是相信本文件，而是亲手跑 `npm run verify` 或打开
  [在线试玩](https://qwerrrtttyyy.github.io/minecraft-web-replica/) 实际体验**，
  并以 Issue / PR 指出问题——外部反馈比任何 AI 自评都可靠。

## 参与贡献

欢迎任何形式的贡献——报告缺陷、提议功能、改进文档或提交代码。
请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)，其中包含动代码前必读的**硬规则清单**
（方块 id 只追加、PR 不动版本号、Worker 数据纯度等，源自
[docs/PROJECT-EXPERIENCE.md](docs/PROJECT-EXPERIENCE.md)）。

- 🐛 [报告缺陷](../../issues/new?template=bug_report.yml) · [提议功能](../../issues/new?template=feature_request.yml)
- 📜 [更新日志](CHANGELOG.md) · [行为准则](CODE_OF_CONDUCT.md) · [安全策略](SECURITY.md)
- 🔒 发现安全漏洞请按 [SECURITY.md](SECURITY.md) 私密报告，**不要**公开提 Issue

完全由 AI 编写的贡献同样欢迎（本项目是纯 AI 实验项目）：遵守硬规则、在提交信息或
PR 描述中如实标注 AI 参与即可。

内容由 AI 生成
