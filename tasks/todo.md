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
