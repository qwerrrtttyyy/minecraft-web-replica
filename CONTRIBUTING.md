# 参与贡献

感谢你对 **Minecraft TS** 的兴趣！本项目是非官方学习项目，欢迎任何形式的贡献：
报告缺陷、提议功能、改进文档、提交代码，或分享你基于 CraftAPI 写的插件。

> 非官方学习项目，与 Mojang / Microsoft 无关。所有纹理均为代码逐像素绘制，
> 贡献内容**不得包含任何原版资源**（贴图、音效、模型、存档格式二进制等）。

## 开发环境

- Node.js 22+（CI 与 `engines` 均要求 22；`npm ci` 可复现，typecheck / build 在 22 下全绿）
- npm（仓库自带 `package-lock.json`，请用 `npm ci` 或 `npm install`）

```bash
npm install
npm run dev      # 开发服务器（热更新）
npm run build    # 类型检查 + 单文件构建（dist/index.html）
```

## 提交前必须通过的验证

```bash
npm run verify   # 全量核验，CI 要求 100% PASS
```

`verify` 依次执行：版本一致性（`check:version`）→ 类型检查 → 构建 → 测试快照重建 →
逻辑 / 光照 / 网格 / 服务 / 诊断 / Worker 池 / 编辑差分 / 地形 / 植物 / 能量 回归 →
生存冒烟 → 视觉回归。浏览器实景测试需要 Chromium（本地可用
`xvfb-run -a npm run test:smoke:xvfb` 复现 CI 环境）。

**CI 红灯的 PR 不会被合并**。如果你的改动只涉及文档，至少跑：

```bash
npm run check:version   # 版本号三处一致
npm run check:docs      # 文档一致性 + 活文档索引完备
npm run check:rules     # 规则集与清单一致
```

## 动代码前必读的硬规则

改代码前请先读 **[docs/agent/rules/](docs/agent/rules/README.md)**——它是本项目踩坑后固化的
工程契约，共 81 条规则，每条都有稳定 ID（例如 `DATA-001`），可以直接在 PR 里引用。
违反这些规则的 PR 会被要求返工。最常被触发的几条：

- **产品高于测试（最高原则，`TST-001`）**：测试服务于产品，不是反过来。断言与产品应有行为冲突时，
  产品对就修测试、产品错就修产品；禁止为让 `verify` 变绿而改产品逻辑、放宽断言、
  加 `@ts-ignore` / `.skip` 或静默吞错。「绿」必须来自正确行为，不得靠放水换取。
- **版本双轨单一来源（`DATA-004`）**：`src/core/version.ts` 是唯一版本源。日常 PR **不要**改版本号
  （`VERSION` / `RELEASE` 的推进由维护者在里程碑提交中完成）。
- **方块 id 只追加（`DATA-001`）**：内置方块 id 1..364 不能调整或重排（旧存档 `edits` 差分会指向
  错误方块），新方块只能末位追加，且必须同步测试。
- **数据 / 渲染解耦（`ARC-004`）**：Worker 侧只允许依赖 `MeshSource` / `MeshSnapshot` 纯数据，
  禁止 `import three / World / TextureAtlas`。
- **快照机制已淘汰（`TST-009`）**：纯逻辑测试位于 `test/*.test.ts`，由 Vitest 直接消费 `src` TS；
  不再存在 `test/logic`、`test/terrain-logic` 生成目录。
- **新增高风险不变量时（`TST-010`）**，优先在 `src/diagnostics/RuntimeDiagnostics.ts` 增加检查，
  并在 `test/diagnostics.test.ts` 补注入式回归。

规则条文与背景材料的分工见 [docs/PROJECT-EXPERIENCE.md](docs/PROJECT-EXPERIENCE.md)；
架构背景见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，测试体系见 [docs/TESTING.md](docs/TESTING.md)。

## 提交与 PR 规范

- **提交信息**：沿用仓库现有风格——Conventional Commits 前缀（`feat:` / `fix:` / `docs:` /
  `chore:`）+ 简洁中文描述；涉及缺陷修复时在正文中写明根因与验证结果。
- **PR 范围**：一个 PR 只做一件事；大重构请先开 Issue 讨论。
- **PR 描述**：按模板填写，列出你实际跑过的验证命令与结果。
- **不改无关内容**：不要顺手重排格式、重命名既有标识符或「优化」无关代码。

## 关于 AI 贡献

**本项目是纯 AI 实验项目**——全部源码、测试与文档均由 AI 编程代理生成，
人类维护者只提出方向与决定合并（见 README「关于本项目（诚实说明）」）。
因此**完全由 AI 编写的贡献同样欢迎**，不限于「AI 辅助」，但必须满足：

1. **遵守硬规则**：提交前对照上文清单与 [docs/agent/rules/](docs/agent/rules/README.md)
   逐条自查（方块 id 只追加、PR 不动版本号、Worker 数据纯度、不夹带范围外重构等）——
   这是对 AI 贡献的唯一硬性门槛。
2. **如实标注**：AI 生成的内容请在提交信息或 PR 描述中明确标注（如
   `Co-authored-by: <代理名>` 或「AI 生成」说明），让维护者一眼识别。
3. **验收入口不变**：`npm run verify` 全绿、CI 100% PASS 仍是合并前提，
   红灯 PR 一律不合并。

## 报告缺陷 / 提议功能

- 使用 [Issue 模板](../../issues/new/choose) 提交，缺陷报告请附 F3 面板显示的版本号
  （如 `Minecraft TS v1 (1.4.2)`）、浏览器与设备信息、复现步骤。
- 安全相关问题请勿公开提 Issue，见 [SECURITY.md](SECURITY.md)。

## 版本与发布

双轨版本号（正式版 `vN` / 迭代版 `X.Y.Z`）的完整规则见
README「版本轨道」一节；历史变更见 [CHANGELOG.md](CHANGELOG.md)。

再次感谢你的贡献！
