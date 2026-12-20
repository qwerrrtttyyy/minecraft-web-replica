# 全量代码审查报告

> **归档件 · 一次性代码审查报告**
> 状态：结论对应 2026-12 的代码时点，所列问题已在后续提交处理完毕。
> 现行口径见 [docs/README.md](../../README.md) 与 [CHANGELOG.md](../../../CHANGELOG.md)；
> 本件只作沿革参考，不代表当前代码状态。

- 项目：`minecraft-web-replica` @ `1.6.8-alpha.1`
- 审查日期：2026-12-12
- 范围：`src/**/*.ts` 全量 188 个文件 / 57,890 行（含本次功能更新改动）
- 方法：五轴审查（正确性 / 可读性 / 架构 / 安全 / 性能）+ 全仓库模式扫描 + 命中点人工验证

## 执行摘要

仓库整体健康度**高**。未发现 Critical（数据丢失 / 功能损坏 / 安全漏洞）问题。
扫描命中的高风险项多数为**有意为之的设计边界**（已在代码中注释说明），逐项验证后予以剔除。
真实发现 1 处低危缺陷（日志前缀乱码）、3 项架构 / 类型债（Consider 级）。

| 级别     | 数量 | 摘要                                          |
| -------- | ---- | --------------------------------------------- |
| Critical | 0    | —                                             |
| Required | 0    | —                                             |
| Consider | 3    | 超大文件、AI 层 `as any` 桥接、缓存键编码范围 |
| Nit      | 1    | 日志前缀乱码（2 处）                          |
| 误报剔除 | 5    | 详见「已验证为非问题」                        |

## 发现详情

### Nit-1：日志前缀乱码 `[m[m[mesher]`

**位置**：`src/world/chunkManager.ts:1032`、`:1215`

```ts
console.error(`[m[m[mesher] 主线程网格化失败 (...)，跳过该分段：`, e);
console.error(`[m[m[mesher] 主线程补算失败 (...)，跳过该区块：`, e);
```

**问题**：`[m[m[` 是编辑残留，破坏日志前缀一致性（其余均为 `[mesher]` / `[worldgen]`）。
仅影响日志可读性与日志聚合规则，**无功能影响**。全仓库 grep 确认仅此 2 处。

**状态：已修复（2026-12-12）** — 两处均改为 `[mesher]`，全仓库 grep 确认无残留。

### Consider-1：4 个超大文件超过健康边界

| 文件                     | 行数 | 职责              |
| ------------------------ | ---- | ----------------- |
| `src/gfx/atlas.ts`       | 5119 | 图集 / 纹理生成   |
| `src/main.ts`            | 3562 | 组装根 / 启动编排 |
| `src/world/generator.ts` | 2632 | 地形生成          |
| `src/ui/hud.ts`          | 2112 | HUD / 全部菜单    |

**问题**：code-review 规范建议单文件约 1000 行为检查信号。这些文件是长期迭代沉淀，
拆分成本高、风险大，**不建议本次处理**。仅作为技术债登记。

**建议**：后续若需改动这些文件，优先「先抽取 helper / 子模块，再加功能」，避免继续膨胀。

### Consider-2：AI 层 `as any` 桥接（43 处 `as unknown as` / `as any`）

**位置**：`src/main.ts:510-532`（18 处行为注册）、`src/ai/AIService.ts`、`src/ai/actions.ts`

```ts
aiService.registerType('pig', pigBehavior as any);
```

**问题**：`registerType(typeId: string, json: { root: any })` 与行为树 JSON 类型未对齐，
调用方用 `as any` 绕过。属于类型边界不显式——但 AI 行为树配置来自 JSON，本质是动态结构，
完全强类型化需要为行为树 schema 建模，收益有限。

**建议**：低优先级。若要改善，可为 `BehaviorTree.fromJSON` 输入定义 `BehaviorJSON` 接口，
把 `any` 收敛到单一 deserialization 边界。

### Consider-3：`columnKey` 打包范围声明（本次审查已修复碰撞）

**位置**：`src/world/generator.ts`

本次审查发现并已修复：原 `KEY_SPAN=1<<22` 在 `z=+2^21` 边界进位串列，
改为 `KEY_SPAN=KEY_BIAS*2+1`。当前打包范围 ±2^21（±209 万格），
**超出该范围的坐标回退字符串 key**（行为正确，但字符串分配恢复）。
实际玩法 / 远景 LOD 坐标远小于此界，无实际影响。仅作范围认知登记。

## 已验证为非问题（误报剔除）

| 命中                                               | 结论                     | 依据                                                                                                                                       |
| -------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `new Function`（`services/plugins/loader.ts`）     | 设计权衡，非漏洞         | 仅接受调用方显式传入字符串，不 fetch 远程、不提供 import；64KB 上限 + manifest 校验 + 权限白名单 + `Object.freeze`；头部有明确安全边界注释 |
| `Math.random` 37 处（`entity/entity.ts`）          | 表现层随机，非确定性破坏 | 实体类型抽取 / 掉落用 `dropHash(seed, serial)`；`Math.random` 仅用于游荡朝向、生成位置抖动等表现层；核心可复现性由 seed 派生保证           |
| `rng(label)` 同 label 恒定（`ai/AIService.ts:78`） | 有意设计                 | `Node.ts` 规定「所有随机性经 ctx.rng」；带状态 label（如 `beeSteer:${x},${z}`）实现「同情境恒定」，是确定性采样而非序列，消费方语义匹配    |
| `setInterval` 5 处                                 | 生命周期完整             | 全部有 `clearInterval` / `dispose()` / `stop()` 配对                                                                                       |
| 存档 localStorage 镜像（`main.ts:274`）            | 竞态已处理               | 比较 `savedAt` 取较新者 + JSON 损坏 try/catch 兜底                                                                                         |

## 其他扫描结果（干净项）

- `@ts-ignore`：1 处（`rustV2Binary.ts`），WASM 二进制内联场景，合理
- `TODO` / `FIXME` / `HACK` / `XXX`：0 处
- 空 `catch {}` 吞异常：0 处
- `innerHTML` 26 处：均为静态 SVG 模板或 `= ''` 清空，无用户输入拼接（无 XSS 面）
- `console.*`：29 处，均为错误 / 告警日志（失败降级、teardown、订阅异常），无调试残留
- WASM 边界（`wasm/kernel.ts`）：字节校验 + import 拒绝 + export 限额 + `as ArrayBuffer` 显式处理 ArrayBufferLike，防护到位
- 类型检查 / 格式 / 构建：`typecheck` 绿、Biome 0 error、`build` 成功

## 结论与建议

**Verdict：Approve（附低优先级清理项）**

代码库可维护性好，安全边界清晰，确定性设计贯穿生成 / 掉落 / AI。
唯一真实缺陷 `[m[m[mesher]` 日志乱码已修复（2026-12-12）。
其余为长期技术债登记，不建议在功能更新中一并处理（遵循「重构与功能分离」原则）。

## 后续处理（2026-12-12）

1. **Nit-1 日志乱码**：已修复，`chunkManager.ts` 两处 `[m[m[mesher]` → `[mesher]`。
2. **确立「产品高于测试」最高原则**：写入三处治理文档——
   `AGENTS.md` 硬规则第 16 条、`docs/agent/RUNBOOK.md` 铁律之前的新章节、
   `CONTRIBUTING.md` 硬规则摘要。要义：测试是手段、产品正确性是目的；
   断言与产品行为冲突时先判对错，禁止为让 `verify` 变绿而放水。
