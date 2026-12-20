# 技术整肃与大幅优化——实施计划

> **归档件 · 历史执行计划**
> 状态：已完成或已被后续方案取代，仅作沿革参考。
> 现行口径见 [docs/README.md](../../README.md)、规则集[docs/agent/rules/](../../agent/rules/README.md) 与 [CHANGELOG.md](../../../CHANGELOG.md)。
> 本件引用的脚本名与数值反映编写当时，可能已随 #54 快照迁移等内容更新变化。

## 概述

在同目录的 [TECHNICAL-PURGE-PLAN.md](TECHNICAL-PURGE-PLAN.md) 已定稿的基础上，进入 P1（代码清理）与 P2（性能优化）的具体实施。基线：`typecheck` 0 error，`check:docs` 51 PASS，`verify:check` 通过。

本轮不改行为、不新增方块 id/群系/存档字段、不改 `RELEASE`；只做：

1. 清理 Biome lint errors（FIXABLE 项优先，无风险自动/半自动修复）；
2. 清理 `noUnusedVariables` 与死代码（Entity.strike() 等）；
3. 性能热点优化（mesher 贪心合并、光照 BFS 分帧、区块渲染裁剪）；
4. 回归验证：`typecheck` / `lint` / `check` / `verify:node` 全绿。

## 架构决策

- 只改 `src/` 与 `test/`；`agentmesh/`、`.commandcode/` 是外部 untracked 目录，不动。
- Biome `noExplicitAny`（`as any` 行为树注册）不在本轮强制消除，因需改 `AIService.registerType` 签名并波及行为树类型，风险高收益低，列入后续。
- 优化先「测不变，再改」：mesher/light/chunkManager 有对应 Vitest 快照/等价性测试，改前确认测试可捕捉回归。

## 任务列表（tasks/todo.md）

### Phase 1：lint / 未使用项清理（低风险，可并行）

- [ ] T1: 修复 `useLiteralKeys`（test/mesher.test.ts ×2）
- [ ] T2: 修复 `useNodejsImportProtocol`（test/photo.test.ts ×2）
- [ ] T3: 修复 `useMathMinMax`（src/gfx/atlas.ts, src/services/perf/FrameScheduler.ts, src/services/perf/PerfService.ts）
- [ ] T4: 修复 `noImportantStyles`（src/ui/ui-polish.css ×4）
- [ ] T5: 修复 `noUnusedVariables`（test/content-update.test.ts, test/crafting.test.ts, test/experiment-3d.mjs, test/ocean.test.ts, test/options-persistence-check.cjs）

### Phase 2：死代码与重复清理

- [ ] T6: 确认并清理 `Entity.strike()` 死代码（src/entity/entity.ts）及其调用点
- [ ] T7: 扫描并清理 src/ 未使用的导入/参数/私有成员（tsc noUnusedLocals/noUnusedParameters 残留）

### Phase 3：性能优化（有测试保护）

- [ ] T8: mesher.ts 贪心合并热点：减少面扫描重复遍历、scratch 数组复用确认
- [ ] T9: light.ts 光照 BFS：确认分帧预算、避免全图重算
- [ ] T10: chunkManager.ts：区块加载/卸载与脏区块重网格裁剪热点

### Checkpoint / 验收

- [ ] `npm run typecheck` 0 error
- [ ] `npm run lint` + `npm run check` 通过（Biome 无 error）
- [ ] 相关 `test:*` 全绿（mesher / light / section / services / perf 等）
- [ ] `npm run verify:node` 全绿

---

## 执行清单（已归档）

# 技术整肃与大幅优化 — 任务列表（保守方向：已完成清理，暂不做性能优化）

## Phase 1：lint / 未使用项清理（已完成，全部提交）

- [x] T1 修复 `useLiteralKeys` — test/mesher.test.ts ×2
- [x] T2 修复 `useNodejsImportProtocol` — test/photo.test.ts ×2
- [x] T3 修复 `useMathMinMax` — src/gfx/atlas.ts:3655, src/services/perf/FrameScheduler.ts:164, src/services/perf/PerfService.ts:87
- [x] T4 修复 `noImportantStyles` — src/ui/ui-polish.css ×4（改为重复 ID 选择器提特异性，去掉 `!important`）
- [x] T5 修复 `noUnusedVariables` — test/content-update.test.ts, test/crafting.test.ts, test/experiment-3d.mjs, test/ocean.test.ts, test/options-persistence-check.cjs
- [x] 消除 src/ `noExplicitAny`：AIService.registerType/reloadConfig → NodeConfig；actions.ts 4 处构造函数参数类型化；EntityLike 接口追加 aiComponent；main.ts 去掉 20 处 `registerType(... as any)`；BehaviorTree.NodeConfig.children 改 readonly
- [x] 清理 test/ 未使用项：mk / fired / materialOf / e / passed / AIR 等；smelting 3 处逗号操作符拆为两条语句；未用参数改下划线前缀
- [x] `.gitignore` 追加 `.commandcode/`、`agentmesh/`（外部工具目录，不进入 lint/verify）
- [x] test/services.test.ts / test/plugin-v2.test.ts：将全部 `any` 替换为具体类型（PluginDefinition / PluginContext / SaveLike / BlockDef / CraftAPI），保留括号与语义
- [x] test/planet / postFx-logic / atlas-equivalence / entity-model-share / terrain-system / smelting：去掉 `as any`

## Phase 3：性能优化（保守方向，已搁置）

- [ ] T8 mesher.ts 贪心合并热点 —— 已调研：有 scratch 复用、3×3 光照补丁预计算、mask 贪心合并，无明显 O(n²)
- [ ] T9 light.ts 光照 BFS 分帧 —— 已调研：有 2ms 预算、touchedY0/Y1 脏范围、cacheCx/cz/chunk 缓存
- [ ] T10 chunkManager.ts 区块裁剪 —— 已调研：有 dirtyPool/dirtyListBuf、backlog 背压、三层驻留卸载
- 结论：三块热点均已有防抖/缓存/分帧/脏范围优化，未发现可低风险“大幅”优化点；按用户“保守”指示，不再盲目改动，待有明确基准测试再单点优化。

## 验收（全部达标）

- [x] `npm run typecheck` → 0 error
- [x] `npm run check`（Biome，项目自身） → 0 error / 0 warning / 0 info
- [x] 受影响测试全绿：mesher / light / section / atlas-equivalence / services(73) / perf / planet(15) / postFx-logic(5) / smelting / entity-model-share(5) / terrain-system(4)
- [x] `npm run verify:node`（本地 Node 侧全量门禁） → 全绿（链末到达 test:mobile 且全过）

## 提交记录

- `828d0c6` 新增技术整肃计划并登记文档索引
- `3c96098` 清理 lint 错误与未使用项，verify:node 全绿
- `03ab40c` 清理测试文件 lint 错误与 as any（services/plugin-v2/planet/postFx/atlas等）
