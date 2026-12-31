# 运作手册

## 开发流程

1. 读 [PROJECT-EXPERIENCE.md](../PROJECT-EXPERIENCE.md) 了解硬规则与常见坑
2. 改代码前先跑 `npm run typecheck` 与 `npm run lint`，确认基线干净
3. 改完后按顺序跑回归（见下），提交前必须 `npm run verify` 全绿
4. 提交信息说明「修了什么 / 为什么」，不要只写「update」

## 最高原则：产品高于测试

测试是手段，产品的真实正确性与体验才是目的。当测试断言与产品应有行为冲突时，
先判定哪一方正确：产品对、测试错就修正测试（含快照 / 夹具）；产品错就修产品。
严禁为了让测试 / `verify` 变绿而篡改产品逻辑、放宽断言、加 `@ts-ignore` / `.skip` /
静默吞错或砍掉真实功能。`verify` 必须全绿，但「绿」必须来自正确的产品行为与正确的测试，
不得靠放水换取——用错误的方式「通过」比诚实地失败更糟。

此原则高于下方所有流程铁律：流程是为了交付正确的产品，不是反过来。

## 合并与发布纪律（铁律）

1. **版本 bump = 同 commit 改断言**：任何推进 `VERSION`（`src/core/version.ts` /
   `package.json`）的 commit，必须在**同一个 commit** 里同步更新所有断言旧版本号的
   位置（测试、README 版本行、文档）。禁止把 bump 与断言同步拆成两个 commit——
   中间的红色窗口就是 2026-11-15 的教训：v1.4.2 的 bump（1.4.1 → 1.4.2）没有同步
   `test/survival-smoke.mjs` 的版本断言，main 的 `verify` 红掉
   （`FAIL 版本号单一来源为 1.4.0 — 1.4.2`）。更优做法：版本断言动态读
   `package.json` / `version.ts`（`e31c482` 写法），断言中禁止硬编码版本字面量。
2. **一次只合一个 PR**：合并队列按 PR 编号一次处理一个。每次合并后**立即**在 main
   上跑全量 `npm run verify` 回归（CI 的 `verify` 与 `browser` 检查是闸门，main 分支保护要求
   两项全绿）；绿了才允许开始下一个合并。禁止多个 PR 排队后批量合入（「排队打饭」）。
   - 队首 PR 红着或冲突：先跳过（记录原因），单独修好 / rebase 后再回队列，
     不允许它堵住后面绿的 PR。
   - 合并前分支必须 rebase 到最新 main；rebase 中出现的版本 bump 冲突
     按第 1 条解决（断言同步进同一个 commit）。
3. **每个 tag 配 Release**：打 tag 的同时必须创建对应 GitHub Release——
   标题格式 `vX.Y.Z 预发布  <主题>`（正式版：`vN 正式版  <主题>`），正文包含
   自上一个 tag 起的 changelog（新增 / 修复 / 流程）与验证情况，pre-release 标记
   与版本轨道一致（迭代版 = prerelease，正式版 = release）。禁止裸 tag（v1.4.2
   曾裸奔，2026-11-15 已补 Release）。
4. **WIP 永不上 main**：任何未完成、未跑绿 `verify` 的工作只能保存在任务分支
   （`feat/*`）或 `git stash`，禁止以「先存个快照」为理由直接提交到 main。
   2026-11-21 的教训：`wip` 提交上 main 后又叠了一个 merge，导致主干红、
   Pages 线上红、后续 PR 全部被冲突阻塞，最终只能整体 revert 回绿版。
   **现场保存 = 切分支提交或 stash，绝不是 main 上的一个 WIP commit。**
5. **Pages 只在 verify 绿后部署**：`.github/workflows/pages.yml` 必须通过
   `workflow_run` 监听 `verify` 成功事件才部署（跨 workflow 不能用 `needs`），且必须是
   `push` 到 `main` 触发（排除 PR `head_sha`）。`pages.yml` 已移除 `workflow_dispatch`
   绕过入口；重发历史提交用 GitHub「Re-run jobs」重跑对应 main verify。`build` 还会核对
   目标 sha 等于 `origin/main` 最新 sha，避免较早提交晚完成 verify 后把线上回滚到旧版。
   分支保护的 required check 可被维护者绕过，单靠它不足以保证线上绿——
   2026-11-21 已经发生过一次绕过；`npm run check:ci` 会机械拦截上述配置退化。
6. **main push 的 verify 不被后续合并取消**：`verify.yml` 的 concurrency 对 PR 仍按 ref 取消旧跑，
   但对 `push` 按 `github.sha` 分组且 `cancel-in-progress` 为 false，保证每次 main 合并都有完整
   `verify` 结论（GIT-002），且不会因新提交取消而让 Pages 一直等不到绿灯。

## 已知技术债

- **Node 版本（v1.6.8 已升级 20 → 22）**：CI 与三个工作流（verify / pages / showcase）统一
  `node-version: '22'`（由本地复合 action `./.github/actions/setup-node-deps` 封装
  `actions/setup-node@v7` + `npm ci`），`package.json.engines.node` 为 `>=22`。
  工作流与复合 action 的官方 Action 已升级至 node24 运行时主版本（checkout@v7 / setup-node@v7 /
  upload-artifact@v7 / configure-pages@v6 / upload-pages-artifact@v5 / deploy-pages@v5），
  消除了旧 v4 系列的 Node 20 弃用告警；`check:ci` 会拦截回退到低主版本。
  历史 TS2345 的根因是
  `Uint8Array<ArrayBufferLike>` 不兼容 `BufferSource`，已通过显式 `as ArrayBuffer`
  收窄修复（`src/wasm/kernel.ts` 的 `compileRaw`、`src/services/plugins/carriers/index.ts`
  的 `toBytes` 返回 `Uint8Array<ArrayBuffer>`），Node 22 下 `typecheck` / `build` 全绿。
  另：`package-lock.json` 的历史 resolved URL 指向已失效的腾讯 http 镜像（npm 10 拒绝
  remote fetch），已统一改写为官方 `https://registry.npmjs.org/`，`npm ci` 可复现。

## 基线命令

```bash
npm ci
npm run check:version
npm run lint
npm run typecheck
npm run test:logic
npm run test:light
npm run test:mesher
npm run test:services
npm run test:diagnostics
npm run test:worker-pool
npm run test:edits
npm run test:terrain-system
npm run test:drop       # 可见掉落物：散开 / 拾取 / 合并 / 入水 / 暂停不推进 age
npm run test:botany
npm run test:plant-energy
npm run test:botany-rules
npm run verify          # 以上全部 + build + 浏览器实景 + 视觉回归
```

纯逻辑测试已全部迁到 Vitest（直吃 `src` TS），无 CJS 快照前置；`npm run test:vitest` 覆盖全部 `test/*.test.ts`。

浏览器实景在 Linux 无 GPU 环境下：

```bash
xvfb-run -a -s "-screen 0 1280x760x24" env MC_HEADLESS=0 MC_GL=desktop npm run test:smoke
```

## 运行时诊断

- `CraftAPI.diagnostics.run()`：手动执行全部检查，返回结构化报告
- `CraftAPI.diagnostics.last()`：读取最近一次自动采样结果
- F3 面板：查看「运行时诊断」行与「错误记录」行
- DevTools →「错误报告」Tab：查看去重后的错误列表 / 堆栈 / 上下文，一键复制或下载完整报告
- 控制台：`__mc.errorReport()` 返回结构化报告，`__mc.errorReportText()` 返回可读文本
- `?log=info|warn|error`：降低日志记录阈值（默认 `debug` 全收）；运行时可用 `__mc.log.setMinLevel('debug')` 切回
- 自动采样每 10 秒一次，仅当异常集合变化时输出 `console.groupCollapsed`

新增检查项时，同时更新 `test/diagnostics.test.ts`，并在注入异常的快照上断言对应
`issue.id`，确保检查项本身不会静默失效。

## 真机基准（移动端稳定性）

- `?bench=1&seed=2026`：运行 35 秒固定场景（warmup 5s / idle 5s / walk 20s / look 5s），结束后左上角弹出 JSON 覆盖层，点「复制 JSON」获取结果；结果也挂在 `window.__mcBench.result()`。
- `?bench=1&seed=2026&perf=off`：同一构建内关闭仍保留的内部优化（D1 网格落地预算 / 区块驻留上限、
  D4 透明排序与 HUD / 挖掘节流），作为旧行为对照，与上一项做真机 A/B。
- `perf=off` 不涉及画面质量：P2 起画面恒为设备原生 DPR 直出，P3 起水面只有一种实现且
  `?water=legacy` 已删除，两者都没有对照分支；它也不影响 E1 实体模型资源共享。
- 走动（hold W）阶段是主负载：重点比较 walk 阶段的 p95、>33 ms / >50 ms 帧数、`chunks.apply.peak` 与驻留区块数。
- 软件渲染 / Xvfb 的绝对 FPS 不可作数，以 p95 / 超时帧数 / 驻留几何为准；结论须在真机 Android 中端机上复现。

## 内容体系与确定性

- 四个新模块：`core/tuning.ts`（数值中心）、`world/dropLogic.ts`（掉落纯判定）、
  `entity/droppedItem.ts`（`DropManager` 渲染与生命周期）、`entity/breeding.ts`（繁殖纯规则）。
  新增动物 / 掉落 / 繁殖参数只改 `tuning.ts`；掉落判定与渲染分离，`dropLogic` /
  `breeding` 可脱离 three / DOM 单测。
- **确定性范围**：硬规则只约束掉落判定——散开 / 加权抽取走 `dropHash(seed, source, index)`，
  掉落路径禁止新增 `Math.random()`。既有实体 AI 的游荡 / 生成坐标 `Math.random()` 属技术债，
  本轮不动、不承诺跨会话复现；不要为了「消灭 `Math.random`」去重构它们。新增高风险不变量仍按
  硬规则 13 在 `RuntimeDiagnostics.ts` 加检查并在 `test/diagnostics.test.ts` 做注入式回归。

## 地形与方块

- 方块 id 只能末尾追加；新增内置方块后同步更新 `test/terrain-system.test.ts`
  的 id 断言与 `docs/TESTING.md`。本轮不新增方块（煤炭 / 动物 / 掉落物分别是物品 / 实体），
  当前内置方块总数 328、最大 id 364（口径见 [AGENTS.md 的「数据地图」](../../AGENTS.md#3-数据地图速查)）。
- **图集 tile 只追加**：新 painter 注册在全部既有 painter 之后，既有 tile 索引保持不变，
  否则旧存档 `edits` 指向的方块几何错位；新物品纹理同样末位追加，图集既有 0..63 等索引不动。
- 地表 / 装饰规则统一写进 `src/world/generator.ts` 的 `BIOME_PROFILES`，
  不要在地形阶段里散落 `if (biome === ...)`。
- 新增生成阶段会改变 `TERRAIN_STAGES` 契约，必须同时更新阶段顺序断言。

## 常见问题

> 本节同时收录原 [PROJECT-EXPERIENCE.md](../PROJECT-EXPERIENCE.md) 的「常见排查」，
> 排查口径以这里为准。

- **测试快照过期**：#54 已淘汰 CJS 快照机制；若看到 `test/logic/` 目录，说明回到了旧版本，应重新迁移而非重建快照
- **Worker 配置不生效 / 没收到配置**：确认 `invalidateConfig()` 已重建并下发，且 `chunks.configReady`
  为 true；否则检查 `config-ack` 是否被 `drainResults` 消费。也可用 `CraftAPI.diagnostics.run()`
  或 F3 的「运行时诊断」确认 `configReady`
- **区块有数据但没网格**：先看 `world.dirty` / `chunks.inFlightCount`；自愈只会处理
  「无网格且无在途任务」的区块，诊断组会在队列静默时报告 `chunks.missingMesh`
- **CI 浏览器启动超时 / 失败**：基础设施抖动时优先重跑；持续失败检查 Chromium / Xvfb / Mesa 安装。
  本地复现用 `xvfb-run -a -s "-screen 0 1280x760x24" env MC_HEADLESS=0 MC_GL=desktop npm run test:smoke`
- **软件渲染帧率低**：引擎把 `dt` 钳制到 0.05，游戏时间约为真实的一半；测试必须用
  `waitForFunction` 条件轮询，不要固定 sleep
- **旧存档方块错位**：方块 id 必须保持 append-only，禁止在中间插入内置方块
