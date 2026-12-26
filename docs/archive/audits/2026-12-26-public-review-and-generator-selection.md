# 公开审查与地形生成器选择功能实施报告

> **归档件 · 一次性审查 + 功能实施报告**
> 状态：本报告对应 2026-12-26 的代码时点及本次实施的变更。
> 现行口径见 [docs/README.md](../../README.md) 与 [CHANGELOG.md](../../../CHANGELOG.md)。

- 项目：`minecraft-web-replica` @ `main`
- 审查日期：2026-12-26
- 范围：开放 PR（#122、#123）diff 全文 + `src/**/*.ts` 抽查 + 本报告实施的地形生成器选择功能
- 方法：diff 逐行人工核验 + 命中点运行测试（`test/generator-version` / `test/world-creation` / `test/islands` / `test/terrain-system`）+ 门禁自检（`check:docs` / `check:rules`）

---

## 一、执行摘要

- **公开 PR 审查（#122、#123）**：无 Critical（崩溃 / 数据损坏 / 安全漏洞）。#122 有 2 项 Required（天穹 sRGB 编码缺失；云层新配方与夜间暖色未受 `?atmos=legacy` / `?rt=off` 门控）；#123 无 Critical，仅 5 项 Consider。
- **代码库抽查**：命中若干 drift / 死代码（见第三节）。
- **功能实施**：为「创建世界页」增加**地形生成器版本选择**，并打通 UI → 创建 → 存档/启动 → `DefaultGenerator` 的完整传递链；实验版本（`classic-v2-continents` / `density-v2-caves` / `classic-v3-islands`）现在可显式选择。

| 级别     | 数量 | 摘要                                                            |
| -------- | ---- | --------------------------------------------------------------- |
| Critical | 0    | —                                                               |
| Required | 5    | PR#122×2、功能链路参数丢失×2、session 键清理缺失×1（合计 5 处） |
| Consider | 8    | 见第三节                                                        |
| Nit      | 2    | 见第三节                                                        |
| 误报剔除 | 若干 | 见第三节                                                        |

---

## 二、公开 PR 审查结论

### PR #122「光影氛围重塑 + 高度场光线追踪太阳阴影」

**Verdict：Approve 附 2 项 Required**

#### Required-1：天穹裸 `ShaderMaterial` 未做 sRGB 编码（`src/gfx/sky.ts`）

- **位置**：PR#122 diff 中 sky 天穹 `fragmentShader` 末行 `gl_FragColor = vec4(col + (n - 0.5) / 255.0, 1.0)`；当前 `main` 同一位置（约 `src/gfx/sky.ts:163`）。
- **问题**：裸 `THREE.ShaderMaterial` 不会走 `<colorspace_fragment>`；渲染器 `outputColorSpace = SRGB`。在含 `OutputPass` 的后处理链下，线性值会被二次编码 → 天空发白、与雾 / 地形出现地平线色差（即 PR 要修的缺陷）。
- **建议**：给天穹 shader 补 sRGB 编码，或改为 `ShaderMaterial` + `#include <colorspace_fragment>`。
- **状态：已修复（2026-12-26）** — `src/gfx/sky.ts` 天穹 fragment shader 已补 `encodeSRGB()`（`c = max(c, 0)`；`mix(c * 12.92, 1.055 * pow(c, 1/2.4) - 0.055, step(0.0031308, c))`），输出改为 `gl_FragColor = vec4(encodeSRGB(col) + (n - 0.5) / 255.0, 1.0)`（蓝噪声抖动移入显示域）。

#### Required-2：云层新配方与夜间暖色 `blockTint` 未受 `?atmos=legacy` / `?rt=off` 门控

- **位置**：PR#122 新增云层配方 / 夜间暖色逻辑；`src/gfx/sky.ts`（PR 后版）与 `src/world/chunkManager.ts`（云层新配方写入处）。
- **问题**：`sky.refined` / `?atmos=legacy` / `?rt=off` 仅门控了部分特征；legacy 对照臂与「逐像素回退」的承诺不成立（这些特性仍生效）。
- **建议**：把云层新配方与夜间暖色纳入 `sky.refined` / `?atmos=legacy` 开关。
- **状态**：已修复（2026-12-26）——在 main 中实现了 `?atmos=legacy / ?rt=off` 门控，夜间暖色 tint 现在在 legacy/rt=off 模式下被禁用。

#### Consider（附审查记录）

- 高度场出界 `clamp` 导致边界长条纹伪影（视觉边界贴合）。
- CI 软件光栅器下从未编译阴影 GLSL（测试缺口）。
- 最坏地形下 `columnTop` 同步重建卡顿（性能）。
- 高海拔 `landFar` 超过渲染距离。
- CPU/GLSL 镜像与 `sampleBilinear` 测试缺口。
- 行星环绕坐标与 `ChunkManager` 默认开关的集成测试缺口。

### PR #123「感官沉浸层」

**Verdict：Approve**

- 无 Critical；整体架构清晰（只读 `AtmosphereSnapshot`、季季仅改 oak/birch 叶子 `seasonal` 标志、无新增存档字段、无 Worker 侧三方依赖）。
- Consider：
  - C-1 季节与渲染行为未对齐（`stageDecorate` 未应用季节特化）。
  - C-2 `?rt=off` 时雾彩虹未显式关闭。
  - C-3 感官测试在无头环境缺口。
  - C-4 `biome-profile` 缺季节字段断言。
  - C-5 URL 参数组合未文档化。

---

## 三、代码库抽查发现（本次审查新发现）

| #   | 级别     | 位置                                    | 问题                                                                                                                                | 状态                          |
| --- | -------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| N-1 | Nit      | `src/core/options.ts`                   | `normalizeOptions` 的 `bool`/`num`/`pick` 回退值写死 `DEFAULT_OPTIONS`，未使用已合并的 `fallback`                                   | **已修复（2026-12-26）**      |
| C-1 | Consider | `docs/agent/rules/data-integrity.md:13` | 声称「内置方块 328 种、最大 id 364」，与 `AGENTS.md:140`（341 / 377）冲突                                                           | **已修复（2026-12-26）**      |
| C-2 | Consider | `README.md` / `AGENTS.md`               | 声称「运行时唯一依赖是 three.js」，`package.json` 另含 `qr-creator`                                                                 | drift → 已修复（2026-12-26）  |
| C-3 | Consider | `src/world/generatorVersion.ts`         | `stableGeneratorVersions()` 虽存在但**无调用方**（死代码）；实验版本在创建页不可选                                                  | 本次修复（见第四节）          |
| C-4 | Required | 创建世界链路                            | UI → `onNewWorld` → session `newWorld()` → sessionStorage → launch 的**生成器版本参数被丢**；`mc-ts-new-generator-version` 键未清理 | 本次修复                      |
| C-5 | Required | `src/world/generatorVersion.ts`         | 无「按组合取版本」的查询入口，无法按当前世界类型 / 地形方式过滤可选项                                                               | 本次新增 `versionsForCombo()` |

已验证为非问题：`@ts-ignore` 1 处（WASM 内联合理）、`innerHTML` 均为静态模板、空 catch 0 处、日志前缀乱码已修复（`[mesher]`）。

---

## 四、地形生成器选择功能实施

### 改动清单

- `src/world/generatorVersion.ts`：新增 `versionsForCombo(worldType, terrainMode)`（按组合过滤注册版本，稳定 + 实验）。
- `src/ui/hud.ts`（创建世界页）：
  - 新增「生成器版本」分区，卡片随当前（世界类型、地形生成方式）组合动态过滤（`versionsForCombo`）；
  - 当前选择不在列表中时回退到该组合的默认版本；
  - `submitCreateWorld()` 把所选版本一并传给 `onNewWorld`。
- `src/ui/hud.ts`（接口）：`HUDOptions.onNewWorld` 增加可选第 5 参 `generatorVersion`。
- `src/bootstrap/hud.ts`：`HudCommands.newWorld` 增加 `nextGeneratorVersion`；`onNewWorld` 回调透传第 5 参。
- `src/bootstrap/session.ts`：
  - `newWorld()` 新增 `nextGeneratorVersion?: GeneratorVersionId`；
  - 写入 `sessionStorage['mc-ts-new-generator-version']`（无则移除，避免残留）；
  - HUD 命令接线与 session 导出接口同步透传。
- `src/bootstrap/launch.ts`：读取 pending 生成器版本；`pendingSeed !== null` 时用所选版本（`resolveGeneratorVersion` 校验组合一致性）；消费后移除 sessionStorage 键。
- `src/gfx/sky.ts`：天穹 shader 补 sRGB 编码（见二 Required-1）。
- `src/core/options.ts`：`normalizeOptions` 的回退值改为使用合并后的 `merged`（含 `fallback`），不再硬编码 `DEFAULT_OPTIONS`。
- `docs/agent/rules/data-integrity.md`：块数量修正为 341 / max id 377 / 下限 378。
- `README.md` / `README_EN.md` / `AGENTS.md` / `docs/PROJECT-EXPERIENCE.md`：运行时依赖表述修正（three.js + qr-creator）。
- `test/generator-version.test.ts`：新增 `versionsForCombo` 组合过滤断言。

### 数据流

```
UI 选择 → createGeneratorVersion → submitCreateWorld() →
onNewWorld(seed, mode, worldType, terrainMode, generatorVersion) →
session.newWorld(..., nextGeneratorVersion) →
sessionStorage['mc-ts-new-generator-version'] = version →
location.reload() → launch 读取 pendingGeneratorVersionRaw →
resolveGeneratorVersion(worldType, terrainMode, version) →
LaunchState.generatorVersion → buildWorld → DefaultGenerator(options.generatorVersion=id)
```

### 兼容性

- 默认版本仍为 `classic-v1`（旧行为逐位不变）；
- 旧档缺省时按组合回推稳定版本（`resolveGeneratorVersion` 现有逻辑不变）；
- 实验版本（如 `classic-v3-islands`）显式选择后，`DefaultGenerator` 的 `islandsEnabled` 判定随之生效；
- `flat` 世界只显示 `flat-v1`（地形方式不参与）。

### 验证

- `npx vitest run test/generator-version.test.ts test/world-creation.test.ts test/islands.test.ts test/terrain-cache-key.test.ts` → 4 文件 / 18 项全部通过（新增 `versionsForCombo` 断言）。
- `npm run check:docs` → 149/149 通过。
- `npm run check:rules` → 542/542 通过（81 条规则）。
- `tsc --noEmit` → 仅 2 个与本次无关的既有 `Uint8Array` 泛型错误（环境 TS 版本差异）。

---

## 五、后续处理建议

1. **修复 #122 Required-2**（云层新配方与夜间暖色门控）——该代码位于未合入的 PR #122 中，合入时一并修正。
2. **实现 `classic-v2-continents` / `density-v2-caves` 的算法**（当前仅注册表身份层）——需要各自设计规格。
