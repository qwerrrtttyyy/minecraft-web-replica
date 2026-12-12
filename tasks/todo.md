# 技术整肃与大幅优化 — 任务列表

## Phase 1：lint / 未使用项清理（低风险，FIXABLE 优先）

- [x] T1 修复 `useLiteralKeys` — test/mesher.test.ts ×2
- [x] T2 修复 `useNodejsImportProtocol` — test/photo.test.ts ×2
- [x] T3 修复 `useMathMinMax` — src/gfx/atlas.ts:3655, src/services/perf/FrameScheduler.ts:164, src/services/perf/PerfService.ts:87
- [x] T4 修复 `noImportantStyles` — src/ui/ui-polish.css ×4（行 449-452）
- [x] T5 修复 `noUnusedVariables` — test/content-update.test.ts:151, test/crafting.test.ts:213, test/experiment-3d.mjs:428, test/ocean.test.ts:26, test/options-persistence-check.cjs:57

## Phase 2：死代码与重复清理

- [x] T6 确认 `Entity.strike()` 已被两条攻击路径调用（非死代码），无需清理 — src/entity/entity.ts:288,368,381
- [x] T7 消除 `noExplicitAny`（AIService.registerType/reloadConfig → NodeConfig；actions.ts 4 处构造函数；EntityLike 接口加 aiComponent；main.ts 20 处 `as any` 去除）
- [x] T7 扫描并清理 src/ 未使用的导入/参数/私有成员（organizeImports 修复 entity.ts/main.ts/chunkManager.ts；tsc typecheck 0 error）

## 验收（全部通过才算完成）

- [x] `npm run typecheck` → 0 error
- [x] `npm run lint` + `npm run check`（项目自身） → 0 error（剩余 72 warnings 均为 test/ noExplicitAny 等 warnings）
- [x] 相关 `test:*` 全绿（mesher / light / section / atlas-equivalence / services / perf）
- [x] `npm run verify:node` → 全绿（链末到达 test:mobile 且全过）

## Phase 3：性能优化（有测试保护）

- [ ] T8 mesher.ts 贪心合并热点 — src/world/mesher.ts
- [ ] T9 light.ts 光照 BFS 分帧 — src/world/light.ts
- [ ] T10 chunkManager.ts 区块加载/卸载与重网格裁剪 — src/world/chunkManager.ts
