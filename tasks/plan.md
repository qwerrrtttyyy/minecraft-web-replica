# 技术整肃与大幅优化——实施计划

## 概述

在 `docs/TECHNICAL-PURGE-PLAN.md` 已定稿的基础上，进入 P1（代码清理）与 P2（性能优化）的具体实施。基线：`typecheck` 0 error，`check:docs` 51 PASS，`verify:check` 通过。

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
