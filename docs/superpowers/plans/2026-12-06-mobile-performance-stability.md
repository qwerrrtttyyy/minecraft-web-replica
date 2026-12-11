# 移动端稳定性优化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 消除移动端走动、加载、转向时由「网格结果集中落地 / 驻留膨胀 / 分辨率抖动 / 每帧低价值工作」造成的主线程尖峰，同时把实体模型的几何、材质、纹理改为跨实例共享；画面只做移动端 DPR 1.5 → 1.25 的变化。

**Architecture:** 六个正交改动，全部由纯逻辑策略模块提供默认值与开关：

1. **D1 流式预算**：Worker 网格结果进入最近优先队列，按每帧墙钟预算落地；加载页不限制。
2. **D2 驻留收敛**：移动端 `maxResident / retentionMargin / minResidencySec` 从桌面尺寸 512 / 8 / 10 收窄到 128 / 3 / 4。
3. **D3 分辨率粗档**：动态分辨率从 0.05 连续步长改为 1 / 0.85 / 0.7 / 0.55 / 0.4 五档；移动端 `auto` 目标帧率封顶 60。
4. **D3b / D4 像素与每帧预算**：移动端 DPR 上限 1.25；透明排序 0.1s → 0.25s，HUD 生存 15Hz、挖掘 20Hz。
5. **E1 实体资源共享**：几何 / 材质 / CanvasTexture 全局缓存，保留每实例动画闭包与节点树。
6. **D5 真机基准**：`?bench=1` 固定种子 + 35 秒固定场景，输出可复制的 JSON；`?perf=off` 在同一构建内恢复旧行为做 A/B。

**Tech Stack:** TypeScript 5.6 + three.js 0.170（唯一运行时依赖）；Vitest；tsgo；Vite 单文件构建；Playwright + Xvfb（本机结构测量）；Android Chrome 真机（最终验收）。

**Baseline evidence（2026-12-06，arm64 + llvmpipe 软件渲染，绝对 FPS 不可用，只看结构与 CPU 相对成本）:**

| 指标                   | 实测                                                          |
| ---------------------- | ------------------------------------------------------------- |
| RD3 稳定后             | 37 区块 / 211 场景 mesh / 41 draw calls / 3.2 万三角面        |
| 走动 150 格后          | 553 场景 mesh / 72 draw calls（驻留膨胀）                     |
| `applyPacked`          | p50 0.3–1.3 ms、p95 3.8–6.6 ms、max 29–31 ms；24 s 内 1285 次 |
| 移动期间 `chunks` 系统 | p95 126 ms                                                    |
| `quality` 系统         | p95 232–250 ms（含 `setPixelRatio/setSize` 画布重建）         |
| 每帧系统               | gameplay 1–2 ms、fire/sky/ui/botany < 1 ms                    |

## Global Constraints

- **不改**方块 id、存档格式、网络协议、合成 / 生存数值。
- **画质**：仅允许移动端 DPR 1.5 → 1.25；不锁 30 fps，不降低默认 `renderDistance`。
- **D1 行为等价**：只改变网格落地时机，不改变最终几何内容；任何未落地结果必须最终应用，或由 `heal` 重新入队。
- **D1 预算语义**：单次 `applyPacked` 不可抢占，预算只能阻止「连续 apply」；一次 apply 的固有耗时不在本轮拆解（几何池化留待 bench 证明仍是主因后再做）。
- **`?perf=off`** 必须恢复 D1–D4 的旧行为：D1 不限制、D2 512/8/10、D3 fine 模式、D3b DPR 1.5、D4 0.1s 排序 + HUD 每帧。E1 无行为差异，不参与 A/B。
- 新增 Vitest 文件由 `test:vitest` 自动收集；新增 `.mjs` 工具必须登记 `SUITES` / `MANUAL` / `TOOLS`，否则 `verify:check` 失败。
- 不提交 `dist/`、`test/artifacts/`。
- 版本推进到 `1.6.5`；`package.json` / `src/core/version.ts` / README 版本行 / CHANGELOG 四处同步。
- 分支从 `main` 新建 `feat/mobile-perf-stability`，在工作树内执行；不直接改 main。

## 关键设计决策

- **D1 按 section 排队而不是按列**：Worker 回传粒度是 section（一列最多 5 段），按列聚齐会额外等待最慢的一段；按 section 落地能让玩家附近先出现。
- **D1 用 Map 最新覆盖**：同一 section 的旧结果被新结果替换，避免队列里堆积过期网格；落地时再校验 `configRevision` 与区块是否仍驻留。
- **D2 只作用于移动端**：桌面 512 / 8 / 10 是历史调优值，不见得适合弱机；移动端 RD3 只需要 49 个区块，512 上限没有意义。
- **D3 粗档不是单纯降分辨率**：每次 `setPixelRatio` 都会重建 drawing buffer；0.05 一档、450 ms 一降会频繁重建且容易抖。粗档把「调整次数」降一个量级。
- **D3 移动端封顶 60**：120 Hz 屏上 `effectiveTargetFps` 取 120，预算 8.3 ms 对中端机不可达，governor 会一路降到 0.4；封顶 60 让预算回到 16.7 ms。
- **E1 缓存资源而不是克隆模型**：20 个模型的 `animate` 闭包捕获各自节点；克隆根节点会让闭包指向旧树，必须逐个改模型。共享 `BoxGeometry / MeshLambertMaterial / CanvasTexture` 后，每实例仍创建自己的 Group/Mesh 与闭包，行为等价、改动面小。
- **E1 不做引用计数**：内置模型资源全集有界（约 40 个尺寸 + 50 个颜色 + 6 张纹理）；进程级缓存、页面卸载统一释放，比每次生成/销毁更省。`EntityType.build` 的契约补充「必须使用 modelResources 助手」。

---

### Task 0: 隔离工作区与基线

**Files:** 无代码修改。

**Interfaces:**

- Consumes: `main` 当前 HEAD（干净工作树）。
- Produces: 工作树 `/workspace` 外的 `feat/mobile-perf-stability` 分支；基线门禁通过。

- [ ] **Step 1: 创建工作树与分支**

用 OpenCode 原生工具创建 worktree（优先），或：

```bash
git worktree add ../minecraft-ts-perf -b feat/mobile-perf-stability main
```

把会话工作目录切到新工作树，后续命令都在其中执行。

- [ ] **Step 2: 基线门禁**

Run:

```bash
npm ci
npm run typecheck
npm run verify:check
```

Expected: 全部 EXIT 0；`verify:check` 输出「清单自检通过」。

- [ ] **Step 3: 记录基线**

```bash
git rev-parse HEAD
git status --short
```

Expected: 工作树干净；记下 HEAD 供最终对比。

- [ ] **Step 4: 提交计划文档**

```bash
git add docs/superpowers/plans/2026-12-06-mobile-performance-stability.md
git commit -m "docs(plan): 移动端稳定性优化实施计划"
```

---

### Task 1: D1 纯逻辑队列 `MeshApplyQueue`

**Files:**

- Create: `src/world/meshApplyQueue.ts`
- Test: `test/mesh-apply-queue.test.ts`

**Interfaces:**

```ts
import type { MeshStats, PackedMesh } from './meshTypes';

export interface PendingMeshApply {
  readonly key: string;
  readonly cx: number;
  readonly sy: number;
  readonly cz: number;
  readonly mesh: PackedMesh;
  readonly stats: MeshStats;
  /** 派发时的配置版本：落地前仍要再校验一次 */
  readonly configRevision: number;
}

/** 最近优先的待落地网格队列；同一 section 只保留最新一份。 */
export class MeshApplyQueue {
  get size(): number;
  enqueue(item: PendingMeshApply): void;
  /** 取距离 (x,z) 最近的 section；同距离按 key 字典序，保证确定性。空队列返回 null。 */
  takeNearest(x: number, z: number): PendingMeshApply | null;
  clear(): void;
}
```

- [ ] **Step 1: 先写失败测试**

覆盖：

1. 三个 section 入队，`takeNearest` 按距离从近到远返回；
2. 同 key 二次入队 → `size` 仍为 1，取到的是最新 `mesh` 引用；
3. 距离相同 → 按 `key` 字典序稳定；
4. 空队列返回 `null`；
5. `clear()` 后 `size === 0`。

Run: `npx vitest run test/mesh-apply-queue.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 2: 实现队列**

实现要点：

- 内部 `Map<string, PendingMeshApply>`；`enqueue` 直接 `set`，天然最新覆盖。
- `takeNearest` 线性扫描 `Map` 找最小 `(dx² + dz²)`，`n` 由 `BACKLOG_LIMIT` 约束，O(n) 可接受；同距离比较 `key`。
- 找到后 `delete` 并返回；不要每帧排序整表。
- 距离用 section 中心：`cx * CHUNK_SIZE + CHUNK_SIZE / 2`，`cz * CHUNK_SIZE + CHUNK_SIZE / 2`；从 `../core/types` 引 `CHUNK_SIZE`。

Run: `npx vitest run test/mesh-apply-queue.test.ts`
Expected: PASS。

- [ ] **Step 3: 提交**

```bash
git add src/world/meshApplyQueue.ts test/mesh-apply-queue.test.ts
git commit -m "perf(stream): 增加最近优先的网格落地队列"
```

---

### Task 2: D1 接入 `ChunkManager`

**Files:**

- Modify: `src/world/chunkManager.ts`
- Modify: `src/main.ts`（`ChunkManager` 选项、`chunkStats`、`__mc`）
- Test: 复用 `test/mesh-apply-queue.test.ts` + 浏览器 `npm run test:smoke`

**Interfaces:**

```ts
export interface ChunkManagerOptions {
  // ...existing
  /** 每帧网格落地预算 ms；0 / Infinity = 不限制；默认移动端 3、桌面 6 */
  applyBudgetMs?: number;
}

export class ChunkManager {
  /** 基准 / 诊断用：待落地队列与预算命中 */
  get meshApplyStats(): {
    queued: number;
    applied: number;
    peak: number;
    budgetMisses: number;
  };
  get applyBudgetMs(): number;
}
```

**实现步骤：**

- [ ] **Step 1: 增加常量与字段**

```ts
/** 每帧落地预算：单次 apply 不可抢占，预算只阻止连续 apply */
const APPLY_BUDGET_MOBILE_MS = 3;
const APPLY_BUDGET_DESKTOP_MS = 6;
/** 即使每项都很便宜，也限制单帧最多落地多少 section */
const MAX_APPLY_PER_FRAME = 12;

private readonly applyQueue = new MeshApplyQueue();
private readonly applyBudget: number;
private applyStats = { applied: 0, peak: 0, budgetMisses: 0 };
```

构造函数解析：`options.applyBudgetMs` 若为有限数或 `Infinity` 则使用；否则按 `mobileMode` 取 3 / 6。`0` 与 `Infinity` 都表示不限制。

- [ ] **Step 2: `drainResults` 改为入队**

当前 `msg.type === 'result'` 分支直接 `applyPacked`。改为：

```ts
if (msg.type === 'result') {
  if (this.world.getChunk(msg.cx, msg.cz)?.generated) {
    this.applyQueue.enqueue({
      key,
      cx: msg.cx,
      sy: msg.sy ?? 0,
      cz: msg.cz,
      mesh: msg.mesh,
      stats: msg.stats,
      configRevision: msg.configRevision,
    });
    this.applyStats.peak = Math.max(this.applyStats.peak, this.applyQueue.size);
  } else {
    // 区块已卸载：这份结果作废，不占队列
    this.accumulate(msg.stats);
  }
}
```

注意：

- `recycleSnapshots(msg.snapshotBuffers)` 仍然在入队前立即执行；`packMesh` 已把几何复制成独立 typed array，队列持有 `msg.mesh` 不会引用快照池。
- `inFlight` / `busy` 的回收时机**不变**（仍在收到结果时），否则派发计数会永久偏高。
- `configRevision` 入队，落地前再校验；避免入队后到落地前发生 `invalidateConfig()`。

- [ ] **Step 3: 新增 `flushApply`**

```ts
private flushApply(budgetMs: number): void {
  if (this.applyQueue.size === 0) return;
  const unlimited = !(budgetMs > 0) || !Number.isFinite(budgetMs);
  const start = performance.now();
  const camX = this.camera ? this.camera.position.x : this.centerX * CHUNK_SIZE;
  const camZ = this.camera ? this.camera.position.z : this.centerZ * CHUNK_SIZE;
  let applied = 0;

  while (this.applyQueue.size > 0 && applied < MAX_APPLY_PER_FRAME) {
    if (!unlimited && applied > 0 && performance.now() - start >= budgetMs) {
      this.applyStats.budgetMisses++;
      break;
    }
    const item = this.applyQueue.takeNearest(camX, camZ);
    if (!item) break;
    // 入队后配置失效：丢弃并交回 dirty，由正常调度重新网格化
    if (isStaleConfigRevision(item.configRevision, this.configRevision)) {
      this.world.dirty.add(item.key);
      continue;
    }
    if (!this.world.getChunk(item.cx, item.cz)?.generated) continue;
    const firstOfColumn = !this.meshedColumns.has(chunkKey(item.cx, item.cz));
    this.applyPacked(item.key, item.cx, item.sy, item.cz, item.mesh);
    this.accumulate(item.stats, firstOfColumn);
    this.applyStats.applied++;
    applied++;
  }
}
```

要点：

- `applied === 0` 时允许至少做一次，避免「上一帧超预算 → 永远 0 次」。
- 落地时重新计算 `firstOfColumn`，保证 `chunk:meshed` 每列只发一次、`totals.chunks` 不重复计数。
- 统计口径：`accumulate` 放在落地时；因替换 / 卸载而丢弃的结果不累计 `merged/ms`，诊断只关心累计工作量，允许轻微低估。

- [ ] **Step 4: 接到 `update` 与 `initialLoad`**

`update()`：

```ts
this.drainResults();
this.flushApply(this.loading ? Number.POSITIVE_INFINITY : this.applyBudget);
if (this.loading) return;
```

`initialLoad` 的两个等待循环内，每次 `drainResults()` 后调用 `this.flushApply(Number.POSITIVE_INFINITY)`；循环结束后的 `this.drainResults()` 后同样 flush，保证预载完成前所有网格已落地。

- [ ] **Step 5: 释放**

`dispose()` 中 `this.applyQueue.clear()`；`meshApplyStats` 返回队列长度与累计值。

- [ ] **Step 6: 组装根接线**

`main.ts` 构造 `ChunkManager` 时：

```ts
applyBudgetMs: perfProfile === 'off' ? 0 : undefined,
```

`chunkStats()` 增加 `apply: chunks.meshApplyStats`；`__mc` 已暴露 `chunks`，bench 可直接读。

- [ ] **Step 7: 验证**

Run:

```bash
npm run typecheck
npx vitest run test/mesh-apply-queue.test.ts test/chunk-retention.test.ts
```

浏览器实景（本机必需 Xvfb）：

```bash
xvfb-run -a -s "-screen 0 1280x760x24" env MC_HEADLESS=0 MC_GL=desktop node test/survival-smoke.mjs
```

Expected: PASS；加载时间不劣化，移动端区块最终数量与基线一致。

- [ ] **Step 8: 提交**

```bash
git add src/world/chunkManager.ts src/main.ts
git commit -m "perf(stream): 网格结果按帧预算最近优先落地"
```

---

### Task 3: D2 驻留策略纯逻辑与移动端默认值

**Files:**

- Modify: `src/world/chunkRetention.ts`
- Modify: `src/world/chunkManager.ts`
- Modify: `src/main.ts`
- Test: `test/chunk-retention.test.ts`

**Interfaces:**

```ts
export interface ResidencyPolicy {
  maxResident: number;
  retentionMargin: number;
  minResidencySec: number;
}

export const RESIDENCY_POLICY: {
  readonly desktop: ResidencyPolicy;
  readonly mobile: ResidencyPolicy;
};

/** 平台默认值 + 显式覆盖（覆盖值优先，非法值回落平台默认）。 */
export function resolveResidencyPolicy(
  mobile: boolean,
  overrides?: Partial<Record<keyof ResidencyPolicy, number | undefined>>,
): ResidencyPolicy;
```

默认值：

| 平台    | maxResident | retentionMargin | minResidencySec |
| ------- | ----------- | --------------- | --------------- |
| desktop | 512         | 8               | 10              |
| mobile  | 128         | 3               | 4               |

- [ ] **Step 1: 扩展 `test/chunk-retention.test.ts`**

在现有「全部断言」里追加：

1. `resolveResidencyPolicy(false)` 返回 512/8/10；
2. `resolveResidencyPolicy(true)` 返回 128/3/4；
3. `maxResident: 64` 覆盖生效；
4. `maxResident: NaN` / `retentionMargin: 0` / `minResidencySec: -1` 回落默认并做下限钳制（margin ≥ 2、residency ≥ 0、cap ≥ 1）；
5. 不传 overrides 时不返回共享可变对象（修改返回值不影响下一次调用）。

Run: `npm run test:retention`
Expected: 新增断言 FAIL。

- [ ] **Step 2: 实现策略函数**

`chunkRetention.ts` 保持纯数据、无 three / DOM 依赖。返回值每次新建对象，避免调用方修改常量。

- [ ] **Step 3: 构造函数改用策略**

`ChunkManager` 构造：

```ts
const policy = resolveResidencyPolicy(this.mobileMode, {
  maxResident: options.maxChunks,
  retentionMargin: options.retentionMargin,
  minResidencySec: options.minResidencySec,
});
this.maxResident = policy.maxResident;
this.retentionMargin = policy.retentionMargin;
this.minResidencySec = policy.minResidencySec;
```

删除原来的 `Number.isFinite` 分支与三个 `DEFAULT_*` 常量（或保留仅供常量引用，避免双份口径）。

- [ ] **Step 4: `?perf=off` 恢复旧值**

`main.ts` 构造选项：

```ts
maxChunks: maxChunksParam != null ? Number(maxChunksParam) : perfProfile === 'off' ? 512 : undefined,
retentionMargin: perfProfile === 'off' ? 8 : undefined,
minResidencySec: perfProfile === 'off' ? 10 : undefined,
```

显式 URL 参数仍然最优先。

- [ ] **Step 5: 验证**

Run:

```bash
npm run test:retention
npm run typecheck
```

Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add src/world/chunkRetention.ts src/world/chunkManager.ts src/main.ts test/chunk-retention.test.ts
git commit -m "perf(chunks): 移动端驻留收敛到 128/3/4"
```

---

### Task 4: D3 动态分辨率粗档 + 移动端 60 帧上限

**Files:**

- Modify: `src/gfx/qualityGovernor.ts`
- Modify: `src/main.ts`
- Test: `test/quality-governor.test.ts`（新建）

**Interfaces:**

```ts
export interface QualityGovernorConfig {
  targetFps: number;
  minScale: number;
  maxScale: number;
  /** 移动端 auto 模式的目标帧率上限；不设 = 不额外封顶 */
  maxTargetFps?: number;
  /** 'coarse'（默认）= 离散档位；'fine' = 旧 0.05 步长（?perf=off 对照） */
  stepMode?: 'coarse' | 'fine';
  /** 测试 / 基准：固定刷新率，跳过自动探测 */
  displayHzOverride?: number;
}

export interface QualityGovernorStats {
  scale: number;
  p75: number;
  displayHz: number;
  effectiveTargetFps: number;
  stepMode: 'coarse' | 'fine';
}
```

档位（从高到低，按 `maxScale/minScale` 过滤后使用）：

```ts
const COARSE_SCALES = [1, 0.85, 0.7, 0.55, 0.4] as const;
```

调节规则：

| 模式       | 降档条件              | 降档冷却 | 升档条件              | 升档稳定 |
| ---------- | --------------------- | -------- | --------------------- | -------- |
| coarse     | `p75 > budget × 1.35` | 300 ms   | `p75 < budget × 0.8`  | 3000 ms  |
| fine（旧） | `p75 > budget × 1.08` | 450 ms   | `p75 < budget × 0.92` | 2500 ms  |

- [ ] **Step 1: 写失败测试**

`test/quality-governor.test.ts` 覆盖：

1. **粗档降一档**：`displayHzOverride: 60`、`targetFps: 120`、`maxTargetFps: 60`，连续喂 25 ms 帧 → 300 ms 后 `scale === 0.85`；
2. **粗档不越界**：继续喂 40 ms 帧 → 最终停在 `minScale`（0.4），不会低于；
3. **升档慢**：降档后喂 10 ms 帧，2999 ms 内不升，超过 3000 ms 升一档；
4. **fine 模式兼容**：`stepMode: 'fine'` 时 30 ms 帧 450 ms 后为 0.95（旧语义）；
5. **60 上限**：`displayHzOverride: 120`、`targetFps: 120`、`maxTargetFps: 60` → `stats().effectiveTargetFps === 60`；
6. **`configure` / `reset`**：改 `minScale` 后当前档位被钳到合法档；`reset()` 回 `maxScale`。

Run: `npx vitest run test/quality-governor.test.ts`
Expected: FAIL（编译错误 / 断言失败）。

- [ ] **Step 2: 实现档位化**

- 构造函数与 `configure()` 后调用 `rebuildLadder()`：`[maxScale, ...COARSE_SCALES, minScale]`，过滤到 `[minScale, maxScale]`，去重、降序；`fine` 模式不建 ladder，保持现有 `startScale ± STEP`。
- `configure()` 后把当前档位索引钳到新 ladder 的最近值，避免 `maxScale` 变化后 `scale` 越界。
- `effectiveTargetFps()`：`min(targetFps, displayHzOverride ?? displayHz ?? 60, maxTargetFps ?? 240)`，下限 24。
- `update()` 中按模式选择阈值 / 冷却；粗档一次降 / 升一档，不做 0.05 累加。
- `stats()` 增加 `stepMode`；保留 `scale/p75/displayHz/effectiveTargetFps` 字段。

- [ ] **Step 3: 组装根配置**

`main.ts`：

```ts
const qualityGovernor = new QualityGovernor({
  targetFps: 120,
  maxTargetFps: isMobile ? 60 : 240,
  minScale: isMobile ? 0.4 : 0.5,
  maxScale: 1,
  stepMode: perfProfile === 'off' ? 'fine' : 'coarse',
});
```

`applyQuality()` 的 `configure()` 同步：

```ts
qualityGovernor.configure({
  maxScale: 1,
  targetFps: settings.frameTarget === 'auto' ? 120 : settings.frameTarget,
  maxTargetFps: isMobile && settings.frameTarget === 'auto' ? 60 : 240,
  stepMode: perfProfile === 'off' ? 'fine' : 'coarse',
});
```

用户显式选择 120 帧时尊重设置，不强制封顶。

- [ ] **Step 4: 验证**

```bash
npx vitest run test/quality-governor.test.ts
npm run typecheck
```

另外在浏览器里用 `?bench=1` 观察 `qualityScale` 不再短时间内反复 0.05 跳变（Task 7 完成后再做正式对照）。

- [ ] **Step 5: 提交**

```bash
git add src/gfx/qualityGovernor.ts src/main.ts test/quality-governor.test.ts
git commit -m "perf(quality): 动态分辨率改为五档粗调并封顶移动端 60"
```

---

### Task 5: D3b / D4 像素比与每帧低价值工作

**Files:**

- Modify: `src/core/engine.ts`
- Modify: `src/world/chunkManager.ts`
- Modify: `src/main.ts`

**Interfaces:**

```ts
export const MOBILE_MAX_PIXEL_RATIO = 1.25;
export const DESKTOP_MAX_PIXEL_RATIO = 2;

export interface EngineOptions {
  aa?: AAMode;
  /** 像素比上限覆盖（?perf=off 用 1.5 恢复移动端旧行为） */
  maxPixelRatio?: number;
}

export interface ChunkManagerOptions {
  /** 透明排序节流（秒），默认 0.25；?perf=off 用 0.1 */
  transparentSortIntervalSec?: number;
}
```

- [ ] **Step 1: 引擎像素比**

- `Engine` 构造选项增加 `maxPixelRatio`。
- `basePixelRatio = Math.min(devicePixelRatio || 1, options.maxPixelRatio ?? (this.isMobile ? MOBILE_MAX_PIXEL_RATIO : DESKTOP_MAX_PIXEL_RATIO))`。
- `main.ts` 的 `new Engine(app, { aa, maxPixelRatio: perfProfile === 'off' ? 1.5 : undefined })`。
- 保留 `MAX_PIXEL_RATIO = 2.5` 作为最终硬钳制，不改 `applyPixelRatio()` 的倍率公式。

- [ ] **Step 2: 透明排序节流**

- `chunkManager` 增加字段 `private readonly sortIntervalSec: number`，构造时取 `options.transparentSortIntervalSec ?? 0.25`。
- `update()` 中 `if (this.sortAcc >= this.sortIntervalSec)`。
- `main.ts` 传 `transparentSortIntervalSec: perfProfile === 'off' ? 0.1 : undefined`。
- 注释同步更新：相机位移 > 0.25 格仍会触发重排，只是检查频率降低；转动视角不影响距离排序，不需要每帧。

- [ ] **Step 3: HUD 降频**

在 `ui` 系统的状态变量区增加：

```ts
let hudStatsAcc = 0;
let hudMiningAcc = 0;
let lastMiningStage = -1;
const hudStatsInterval = perfProfile === 'off' ? 0 : 1 / 15;
const hudMiningInterval = perfProfile === 'off' ? 0 : 1 / 20;
```

把 `hud.setSurvival({...})` 包进：

```ts
hudStatsAcc += dt;
if (hudStatsInterval === 0 || hudStatsAcc >= hudStatsInterval) {
  hudStatsAcc = 0;
  hud.setSurvival({ ...survival, weather: weather.current.kind, wave: { ... } });
}
```

挖掘：

- `mining` 为 `null` 且上一帧非空 → 立即 `hud.setMining(null)` 并清 `lastMiningStage`；
- `mining.stage !== lastMiningStage` → 立即更新（裂纹阶段切换不能延迟）；
- 其余情况按 `hudMiningInterval` 节流。
- `crackOverlay.set` 只在 `mining` 从无到有、阶段变化或消失时调用；同一阶段内不重复设置。

- [ ] **Step 4: 验证**

```bash
npm run typecheck
npm run test:mobile
```

浏览器官能：

```bash
xvfb-run -a -s "-screen 0 1280x760x24" env MC_HEADLESS=0 MC_GL=desktop node test/survival-smoke.mjs
```

Expected: PASS；移动端截图与交互无回归。`test:visual` 是桌面 1280×760 / DPR1，不受 DPR 上限影响，仍应全绿。

- [ ] **Step 5: 提交**

```bash
git add src/core/engine.ts src/world/chunkManager.ts src/main.ts
git commit -m "perf(mobile): DPR 封顶 1.25 并降低透明排序与 HUD 频率"
```

---

### Task 6: E1 实体模型资源共享

**Files:**

- Create: `src/entity/modelResources.ts`
- Test: `test/entity-model-share.test.ts`（新建）
- Modify: `src/entity/models.ts`
- Modify: `src/entity/entity.ts`
- Modify: `src/main.ts`（teardown）

**Interfaces:**

```ts
import * as THREE from 'three';

export function sharedBoxGeometry(w: number, h: number, d: number): THREE.BoxGeometry;
export function sharedSphereGeometry(
  radius: number,
  widthSegments: number,
  heightSegments: number,
): THREE.SphereGeometry;
export function sharedLambert(color: number): THREE.MeshLambertMaterial;
export function sharedMappedLambert(key: string, map: THREE.Texture): THREE.MeshLambertMaterial;
export function sharedBasic(key: string, make: () => THREE.MeshBasicMaterial): THREE.MeshBasicMaterial;
export function sharedCanvasTexture(key: string, draw: (ctx: CanvasRenderingContext2D) => void): THREE.CanvasTexture;

export interface ModelResourceStats {
  geometries: number;
  materials: number;
  textures: number;
}
export function modelResourceStats(): ModelResourceStats;
/** 测试隔离 / 页面卸载：dispose 并清空全部缓存 */
export function clearModelResourceCache(): void;
```

- [ ] **Step 1: 写失败测试**

`test/entity-model-share.test.ts`（Vitest node 环境）：

1. `buildPig()` 两次 → 第一只身体 mesh 的 `geometry` 与 `material` 分别严格相等（`===`）；
2. `buildPig()` 与 `buildSheep()` 的黑色眼睛材质共享（同色 lambert）；
3. 连续构建全部内置模型两轮，`modelResourceStats()` 的 `geometries/materials/textures` 第二轮不再增长；
4. `clearModelResourceCache()` 后统计归零；再次 `buildPig()` 得到新的 geometry 引用，且旧引用已被 `dispose()`（用 `geometry.attributes.position` 是否被清空不可靠，改为断言缓存 key 集合变化 / stats 归零即可）；
5. `buildTropicalFish()` 仍能返回模型（随机调色板不破坏缓存）。

Run: `npx vitest run test/entity-model-share.test.ts`
Expected: FAIL（模块不存在 / 引用不相等）。

- [ ] **Step 2: 实现 `modelResources.ts`**

- `Map` 缓存，key：`${w}x${h}x${d}`、`${r}:${wSeg}:${hSeg}`、颜色数字、材质 label。
- `sharedCanvasTexture` 内联原 `faceTexture` 的 8×8 + `NearestFilter` + `SRGBColorSpace` 设置。
- `sharedBasic(key, make)`：仅首次调用 factory；调用方把 opacity / side / color 编进 key。
- `clearModelResourceCache()` 遍历 dispose 后清空；重复调用幂等。

- [ ] **Step 3: 改 `models.ts`**

- `lambert` → `sharedLambert`；`box` → `sharedBoxGeometry`。
- `faceTexture(draw, key)` 增加必填 key，5 个调用点：
  - `steve:front` / `steve:side` / `steve:top` / `steve:skin` / `basketball`。
- `steveHeadMaterials` 中 `mk(t)` → `sharedMappedLambert(key, t)`；`buildBasketball` 的 `MeshLambertMaterial({map})` 同理。
- 蜜蜂 / 鹦鹉翅膀的 `MeshBasicMaterial` → `sharedBasic('bee:wing', () => ...)` / `sharedBasic('parrot:wing', () => ...)`。
- 篮球 `SphereGeometry` → `sharedSphereGeometry`。
- `Group` / `Mesh` 仍每实例创建；动画闭包不动。

- [ ] **Step 4: 改释放路径**

`entity.ts` 的 `disposeModel` 改为：

```ts
/**
 * 实体模型资源（geometry / material / texture）由 modelResources 进程级共享，
 * 单个实例离场不得 dispose，否则会破坏同类型的其他实例。
 * 共享资源在页面卸载时由 clearModelResourceCache() 统一释放。
 */
function disposeModel(_root: THREE.Object3D): void {
  // intentionally empty
}
```

`main.ts` 的 `teardown()` 在 `engine.dispose()` 前调用 `clearModelResourceCache()`。

- [ ] **Step 5: 检查材质可变性**

Run:

```bash
grep -rn "\.material\.\|material\.color\|material\.opacity" src/entity
```

Expected: 除构造与 `disposeModel` 外无每实例材质写入。若有新增，改为不共享该材质或在实例上克隆。

- [ ] **Step 6: 验证**

```bash
npx vitest run test/entity-model-share.test.ts
npm run typecheck
npm run test:smoke
```

Expected: PASS；实体外观、受击缩放、翅膀扇动、篮球自旋无变化。

- [ ] **Step 7: 提交**

```bash
git add src/entity/modelResources.ts src/entity/models.ts src/entity/entity.ts src/main.ts test/entity-model-share.test.ts
git commit -m "perf(entity): 共享实体模型几何、材质与纹理"
```

---

### Task 7: D5 真机基准 `?bench=1`

**Files:**

- Create: `src/diagnostics/benchStats.ts`
- Create: `src/diagnostics/bench.ts`
- Test: `test/bench-stats.test.ts`（新建）
- Modify: `src/main.ts`
- Modify: `README.md`、`docs/agent/RUNBOOK.md`

**Interfaces:**

```ts
export interface FrameSummary {
  count: number;
  mean: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  over33: number;
  over50: number;
}
export function summarizeFrames(samples: readonly number[]): FrameSummary;

export interface LongTaskSummary {
  count: number;
  totalMs: number;
  maxMs: number;
}
export function summarizeLongTasks(entries: readonly { duration: number }[]): LongTaskSummary;

export interface BenchDeps {
  engine: Engine;
  player: Player;
  input: Input;
  chunks: ChunkManager;
  scheduler: { stats(): unknown };
  version: string;
  seed: number;
  perfProfile: 'on' | 'off';
}
export interface BenchController {
  start(): void;
  stop(): void;
  result(): unknown | null;
}
export function createBench(deps: BenchDeps): BenchController;
```

- [ ] **Step 1: 写 `benchStats` 失败测试**

`test/bench-stats.test.ts`：

1. `[10,20,30,40]` → `p50=20`、`p95=40`、`p99=40`、`mean=25`、`over33=1`、`over50=0`；
2. 空数组 → 全 0；
3. 单元素 → 所有分位数等于该值；
4. `summarizeLongTasks([{duration:60},{duration:120}])` → `count=2`、`totalMs=180`、`maxMs=120`。

分位数用 nearest-rank：排序后 `index = Math.min(n - 1, Math.ceil(q * n) - 1)`；在注释里写清，避免与 `PerfService` 的插值口径混淆。

Run: `npx vitest run test/bench-stats.test.ts`
Expected: FAIL。

- [ ] **Step 2: 实现 `benchStats.ts`**

纯函数、无 DOM / three / performance 依赖；对空数组与非法值（NaN / Infinity）做过滤。

- [ ] **Step 3: 实现 `bench.ts`**

场景（总 35 s）：

| 阶段   | 时长 | 行为                                       |
| ------ | ---- | ------------------------------------------ |
| warmup | 5 s  | 不采样；确认 `mode === 'playing'`          |
| idle   | 5 s  | 静止采样                                   |
| walk   | 20 s | 按住 `KeyW` 前进（`input` 的键盘监听）     |
| look   | 5 s  | 松开 `KeyW`，每帧 `player.yaw += 1.2 * dt` |

采样与控制用一个独立 `requestAnimationFrame` 循环：

- 帧间隔 = 相邻 rAF 时间戳差；阶段切换时清空该阶段首帧。
- `PerformanceObserver({ entryTypes: ['longtask'] })`，不支持时跳过。
- 结束时读取：
  - `summarizeFrames`（每阶段各一份）；
  - `chunks.meshApplyStats`、`chunks.meshStats`、`__mc.chunkStats()`；
  - `engine.qualityScale`、`renderer.getPixelRatio()`、`basePixelRatio`；
  - `scheduler.stats()`；
  - `navigator.userAgent`、`devicePixelRatio`、`innerWidth/innerHeight`、`seed`、`perfProfile`。
- 覆盖层：`position:fixed; top:8px; left:8px; z-index:99999`，等宽字体、`pointer-events:auto`，包含 `<pre>` JSON 与「复制 JSON」按钮；复制失败时自动全选文本。
- 结果同时挂到 `window.__mc.bench.result()`。
- `stop()` 释放按键、断开 observer、取消 rAF；覆盖层保留结果。

- [ ] **Step 4: 组装根接线**

在 `boot()` 顶部：

```ts
const perfProfile = qs.get('perf') === 'off' ? 'off' : 'on';
const benchMode = qs.get('bench') === '1';
```

seed 解析后：

```ts
if (benchMode) {
  saved = null;
  saveBlocked = true;
  gameMode = 'creative';
  seed = Number(qs.get('seed')) || 2026;
}
```

在 `engine.start()` / `diagnostics.start()` 之后：

```ts
if (benchMode) {
  await startGame(false);
  const bench = createBench({ engine, player, input, chunks, scheduler, version: VERSION, seed, perfProfile });
  (window as unknown as Record<string, unknown>).__mcBench = bench;
  bench.start();
}
```

注意：

- `startGame` 内部会 `input.requestLock()`，无用户手势时可能失败但不影响进入世界；若某些浏览器抛错，用 `try/catch` 包住 requestLock 的调用点（不改变正常路径）。
- bench 不写存档：`saveBlocked = true` 同时挡住 `saveNow` 与 `unloadSave`。
- 不写 `sessionStorage`，避免 Playwright 探针中曾出现的启动挂死。

- [ ] **Step 5: 文档入口**

README「移动端优化」段落补充：

```md
### 真机基准（可选）

同一台设备、同一个构建，分别打开：

- `?bench=1&seed=2026&perf=off`：旧行为对照
- `?bench=1&seed=2026`：本轮优化

35 秒后点「复制 JSON」，比较 walk 阶段的 p95、>33 ms / >50 ms 帧数、`apply.peak`
与驻留区块数。`perf=off` 只关闭 D1–D4，不影响 E1 资源共享。
```

`docs/agent/RUNBOOK.md` 增加相同入口与「不要以软件渲染的 FPS 作为结论」。

- [ ] **Step 6: 验证**

```bash
npx vitest run test/bench-stats.test.ts
npm run typecheck
npm run build
```

用 `file://` 打开 `dist/index.html?bench=1&seed=2026`，确认 35 秒后出现 JSON 覆盖层且 `mode === 'playing'`。

- [ ] **Step 7: 提交**

```bash
git add src/diagnostics/benchStats.ts src/diagnostics/bench.ts test/bench-stats.test.ts src/main.ts README.md docs/agent/RUNBOOK.md
git commit -m "feat(bench): 增加移动端 35 秒真机 A/B 基准"
```

---

### Task 8: 文档、版本与全量验证

**Files:**

- Modify: `package.json`
- Modify: `src/core/version.ts`
- Modify: `README.md`
- Modify: `CHANGELOG.md`
- Modify: `docs/TESTING.md`
- Modify: `docs/experience/performance-optimizations.md`
- Modify: `docs/EXPERIMENTS.md`（追加真机 A/B 入口，不新增自动实验）

- [ ] **Step 1: 版本 1.6.5**

三处同步：

```text
package.json: "version": "1.6.5"
src/core/version.ts: export const VERSION = '1.6.5';
README.md: 当前非正式版：1.6.5
```

`RELEASE` 保持 `v1`。

- [ ] **Step 2: CHANGELOG**

在 `[1.6.4]` 上方新增 `## [1.6.5] 移动端稳定性 - 2026-12-06`，至少包含：

- **性能**：D1 帧预算队列（移动端 3 ms / 桌面 6 ms、最近优先、加载不限制）；D2 移动端驻留 512/8/10 → 128/3/4；D3 五档分辨率 + auto 封顶 60；D3b DPR 1.5 → 1.25；D4 透明排序 0.25 s、HUD 15/20 Hz；E1 实体模型资源共享。
- **对照入口**：`?perf=off` 与 `?bench=1`。
- **兼容性**：无方块 id / 存档 / 网络协议变化；`?maxChunks` 等 URL 参数仍优先。
- **验证**：新增 4 个 Vitest 文件；`verify` / `verify:node` 全绿；真机 A/B 数据待补（写明数据回填位置）。

- [ ] **Step 3: 测试文档**

`docs/TESTING.md`：

- `test:vitest` 条目补充 `mesh-apply-queue / quality-governor / entity-model-share / bench-stats` 四个主题；
- 若表格有总项数，按实际 Vitest 输出更新（不要猜）；
- `engine` 分组描述补「网格落地队列 / 分辨率档位」，`gameplay` 或 `content` 分组补「实体资源缓存」。

- [ ] **Step 4: 性能经验文档**

`docs/experience/performance-optimizations.md` 追加一节「移动端尖峰治理（1.6.5）」：

- 基线数据表（本计划开头）；
- 每个改动的机制、默认值、对照开关；
- 复现命令（本机 Xvfb + 真机 bench）；
- 结论边界：软件渲染 FPS 不可作数，以 p95 / >50 ms 帧数 / 驻留几何为准。

- [ ] **Step 5: 全量门禁**

```bash
npm run check:version
npm run check:docs
npm run verify:check
npm run typecheck
npm run test:vitest
```

Expected: 全绿。

然后：

```bash
xvfb-run -a -s "-screen 0 1280x760x24" npm run verify
```

Expected: 全绿（browser 组需要 GPU/软件 WebGL 环境；若本机 Xvfb 不可用，至少跑 `npm run verify:node` 并在 CI 补 browser 组）。

- [ ] **Step 6: 提交**

```bash
git add package.json src/core/version.ts README.md CHANGELOG.md docs/TESTING.md docs/experience/performance-optimizations.md docs/EXPERIMENTS.md
git commit -m "chore(release): 1.6.5 移动端稳定性优化"
```

---

## 真机验收协议（Task 8 之后执行）

1. `npm run build`，把 `dist/index.html` 通过局域网 HTTP 服务或直接传到手机；使用 Android Chrome。
2. 同一设备、同一亮度 / 刷新率、竖屏或横屏保持一致，冷启动每次。
3. 依次运行：
   - `?bench=1&seed=2026&perf=off`（对照）；
   - 强制停止 Chrome，再运行 `?bench=1&seed=2026`（优化）；
   - 重复优化组 2 次，取中位数。
4. 回填数据到 `docs/experience/performance-optimizations.md` 与 CHANGELOG 的「验证」段。
5. 判定标准（walk 阶段）：
   - p95 帧时间下降 ≥ 25%；
   - `>33 ms` 帧数下降 ≥ 40%，`>50 ms` 帧数下降 ≥ 50%；
   - `apply.peak > 0` 且 `budgetMisses` 不持续增长（说明预算生效且队列未失控）；
   - 走动结束后 `resident` 区块 ≤ 128（RD3 默认）；
   - 目视无新增 pop-in、透明排序穿帮或实体材质异常。

## 风险与回退

| 风险           | 触发信号                                        | 回退 / 缓解                                                                     |
| -------------- | ----------------------------------------------- | ------------------------------------------------------------------------------- |
| D1 队列滞留    | `meshApplyStats.queued` 持续 > 48，画面区块缺失 | `?applyBudget=0` 或 `?perf=off`；`heal` 会重新入队；先查单次 apply 是否异常大   |
| D2 pop-in      | 转身看到未加载区块                              | 把移动端 `retentionMargin` 从 3 调到 4；URL `?maxChunks` 可临时放大             |
| D3 粗档抖动    | `qualityScale` 在相邻档来回跳                   | 提高升档稳定到 4000 ms 或降档阈值到 1.45×；`?perf=off` 回旧行为                 |
| DPR 1.25 观感  | 文字 / 边缘明显变软                             | 调回 `MOBILE_MAX_PIXEL_RATIO = 1.5`，只保留 D1–D4                               |
| E1 材质串改    | 某类实体颜色 / 透明度互相影响                   | 定位后把该材质改为实例克隆；`disposeModel` 已不再释放共享资源                   |
| 浏览器像素回归 | `test:visual` / `test:mobile` 失败              | `test:visual` 为桌面 DPR1，不应受影响；若失败先确认是否桌面路径误用了移动端上限 |

## 成功标准

- `npm run verify` / `verify:node` 全绿，新增 4 个 Vitest 文件稳定通过。
- 本机 CPU 探针：`chunks` 系统 p95 从 126 ms 降到 < 50 ms；`applyPacked` 单帧集中落地次数显著下降；移动端走动 150 格后场景 mesh 从 553 降到 < 300。
- 真机：walk 阶段 p95、>33 ms、>50 ms 三项达到上面的阈值，且无新增视觉 / 交互回归。
- 所有优化都能通过 `?perf=off` 在同一构建内关闭 D1–D4，便于后续继续迭代。
