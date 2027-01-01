# 性能优化实践指南

> 索引：[PROJECT-EXPERIENCE.md](../PROJECT-EXPERIENCE.md) · 基线命令单表：[AGENTS.md](../../AGENTS.md#1-常用命令)

## 1. 优化原则

- **先测量后修改**：用 Node 微基准或浏览器探针确认热点，不要凭感觉改代码。
- **行为等价**：所有优化后必须输出相同的光照哈希、方块 id 等关键数据。
- **受控实验**：画面类改动挂 `test/experiment-3d.mjs`，不进入 `npm run verify`。
- **移动端为上限**：优化目标是低端 Android / iOS，桌面端的 GPU 优化不计入此页。

---

## 2. 光照 `initChunk` 种子扫描上界

### 背景

`initChunk` 每个新区块扫描全 y 范围（0..79），寻找天空光种子。新鲜区块的种子上界只需到「最高地表 / 最高遮蔽起点」，但旧实现总是扫到 y=0。

### 优化

```typescript
// 1. 记录种子上界（maxAttenY：树叶 / 水柱衰减起点；maxRoof：悬空结构下方）
const seedEnd = fresh ? Math.min(H - 1, Math.max(maxAttenY, maxRoof) + 1) : H - 1;
for (let y = fresh ? minLitY : 0; y <= seedEnd; y++) { ... }

// 2. 高层（> seedEnd）本块全是 15，只检查四条边界能否照进邻块暗区
if (fresh) {
  for (let y = seedEnd + 1; y < H; y++) {
    // 四边界格：用 borderSkyImprovesAt 只查一次邻块，不逐格 getChunk
  }
}
```

### 基准结果（Node 81 区块 × 3 轮）

| 指标           | 基线        | 优化后      | 节省 |
| -------------- | ----------- | ----------- | ---- |
| total wall avg | ~8.2 ms     | ~4.8 ms     | ~41% |
| seed phase     | ~3.9 ms     | ~3.0 ms     | ~23% |
| 哈希           | 3f092863... | 3f092863... | 一致 |

### 技术点

- `borderSkyImprovesAt` 预存邻块，避免每个边界格反复 `getChunk` + 字符串 key 哈希。
- 边界种子：只在邻块已点亮且能提升时才推入，空转显著减少。

---

## 3. `chunkManager.update` 扫描节流

### 背景

`selectEvictions` 每帧遍历 ~512 区块做驻留决策，2000 次调用约 244 ms，60fps 下占 423 ms/分钟。

### 优化

```typescript
// 以 0.25s 为周期节流，玩家移动一瞬看不出差别
const EVICT_SCAN_INTERVAL_SEC = 0.25;
private evictAcc = 0;

update(dt) {
  this.evictAcc += dt;
  if (this.evictAcc >= EVICT_SCAN_INTERVAL_SEC) {
    this.evictAcc = 0;
    this.evictSurplus(cx, cz);
  }
}
```

### 结果

- 512 区块基准：`selectEvictions` ~0.12 ms/call → 实际帧耗 0.14 ms/调用
- 每秒约 4 次扫描，总开销显著下降
- 测试：`test/chunk-retention.test.ts` 已验证节流不破坏逻辑

---

## 4. 粒子 `update` 空转跳过

### 背景

`Particles.update` 即使 `count=0` 也会 `setDrawRange(0, 0)` + `needsUpdate=true`，
three.js 会重新上传 19KB 动态缓冲，每帧 100~200 FPS 卡顿明显。

### 优化

```typescript
update(dt) {
  if (!this.enabled) {
    if (this.count > 0) {
      this.count = 0;
      this.geo.setDrawRange(0, 0);
    }
    return;  // 停用时彻底跳过
  }
  if (this.count === 0) return;  // 无活粒子时不写入缓冲
  // ... 恢复正常更新
}
```

### 测试

`test/particles-idle.test.ts` 验证：

- 空闲帧 `position.version` 不变
- `geo.drawRange.count === 0` 时不触发 `needsUpdate`

---

## 5. `WeatherParticles.update` 空转跳过

### 背景

雨雪粒子在无天气时仍每帧调用 `setDrawRange` 和 `needsUpdate`。

### 优化

```typescript
const target = active ? Math.floor(this.capacity * intensity) : 0;
if (target === 0) {
  if (this.count !== 0 || this.points.visible) {
    this.count = 0;
    this.points.visible = false;
    this.geo.setDrawRange(0, 0);
  }
  return;
}
```

---

## 6. `runQueue` 时间检查降频

### 背景

光照 BFS 的 `runQueue` 每遍历一个节点就查 `performance.now()`，
在 6 邻遍历里会反复调用，成本约占总时间的 10%。

### 优化

```typescript
// 每 32 个节点查一次时钟：最多多跑 31 个节点，预算仍在毫秒级
let processed = 0;
while (head < q.length) {
  // ... 处理节点 ...
  if ((++processed & 31) === 0 && performance.now() - start >= maxMs) break;
}
```

同时 `performance.now()` 的调用本身也被优化：

- 新实现改为索引循环 `for (let d = 0; d < DIRS.length; d++)`
- 避免解构 `[dx, dy, dz] = DIRS[d]` 的数组创建

---

## 7. 验证与回归

所有优化必须通过：

```bash
npm run test:light           # 光照哈希一致
npm run test:mesher          # 网格快照等价
npm run test:chunk-retention # 驻留策略正确
npm run test:particles-idle  # 粒子空转回归
npm run verify:node          # 完整 Node 链
```

### 哈希一致性基准

```
BASE hash=3f09286328563c749b5e6573b4c1f4eda89637293adde815b53bb0d6c14fad86
NEW hash=3f09286328563c749b5e6573b4c1f4eda89637293adde815b53bb0d6c14fad86
```

---

## 8. 未计划优化（暂缓）

- 透明排序 `sortTransparent`：当前约 1.5 ms/帧，优化收益 < 5%
- 实体数组复制：`[...this.entities]` 触发 O(n) 分配，AI 测试已接受
- `selectEvictions` 的 O(n) 遍历：已在 chunkManager 中节流，进一步优化需重新设计数据结构

## 9. 移动端尖峰治理（1.6.5）

基线数据来自移动端中端机实景（RD3 稳定 37 区块 / 211 mesh / 41 draw call；走动 150 格后 553 mesh / 72 draw call）。瓶颈为 `applyPacked` p95 3.8~6.6 ms / max 29~31 ms，移动期间 `chunks` p95 126 ms，`quality` p95 232~250 ms，驻留上限 512 过大。

| 改动              | 机制                                                 | 默认值                                             | 对照开关              |
| ----------------- | ---------------------------------------------------- | -------------------------------------------------- | --------------------- |
| D1 帧预算队列     | 网格落地按每帧预算限流，最近优先；加载不限制         | 移动端 3 ms / 桌面 6 ms，单帧 ≤12 section          | `?perf=off` 不限制    |
| D2 移动端驻留     | 驻留策略收敛，减少 GC 尖峰与长帧                     | 128 / 3 / 4（maxResident / margin / residency）    | `?maxChunks=N` 优先   |
| D3 五档分辨率     | 离散档位替代 0.05 微调，减少画面「呼吸」与帧缓冲重建 | 1 / 0.85 / 0.7 / 0.55 / 0.4；auto 封顶 60 fps      | `?perf=off` fine 模式 |
| D3b 像素比        | 移动端 DPR 下限，压缩填充率至约 70%                  | 1.25                                               | `?perf=off` 1.5       |
| D4 每帧低价值工作 | 透明排序 0.25s 节流；HUD 生存条 15Hz、挖掘裂纹 20Hz  | 0.25s / 15Hz / 20Hz                                | `?perf=off` 每帧      |
| E1 实体资源共享   | 几何 / 材质 / 纹理进程级缓存，页面卸载统一释放       | 共享 BoxGeometry / LambertMaterial / CanvasTexture | —                     |

### 复现命令

本机 Xvfb：

```bash
xvfb-run -a -s "-screen 0 1280x760x24" env MC_HEADLESS=0 MC_GL=desktop \
  node test/survival-smoke.mjs
```

真机 A/B（同一设备冷启动，2 次取中位数）：

```text
?bench=1&seed=2026&perf=off   # 旧行为对照
?bench=1&seed=2026             # 本轮优化
```

35 秒后点「复制 JSON」，比较 walk 阶段的 p95、>33 ms / >50 ms 帧数、`chunks.apply.peak` 与驻留区块数。

### 结论边界

软件渲染（llvmpipe / SwiftShader）的绝对 FPS 不可作数；以 p95、>50 ms 帧数、驻留几何为准。`?perf=off` 与 `?bench=1` 在同一构建内可做 A/B，E1 资源共享不参与对照。

> **现状加注（P3，2026-12-25）**：上表 D2 / D3 / D3b 已随 vanilla-max P2 整体移除，
> `?perf=off` 现只保留 D1 / D4 的语义；水面只有唯一实现，`?water=legacy` 已删除，
> 不再有画面质量对照分支。本节以上数据仍为 1.6.5 当时口径，留作沿革参考。

---

## 10. 地形列缓存数值 key（1.6.8）

### 背景

`DefaultGenerator.height()` / `base()` 的列缓存用 `` `${x},${z}` `` 作 Map key。
`generateChunk` 每区块访问数百列，`base()` 又串接 `height()`，两处缓存每列各分配一个字符串，
形成稳定的短命对象分配与 GC 压力（纯 CPU，不随渲染分辨率变化）。

### 优化

把字符串 key 换成无损数值打包，常见路径零分配：

```typescript
const KEY_BIAS = 1 << 21; // ±209 万格，远超玩法 / 远景 LOD 范围
const KEY_SPAN = 1 << 22;
const columnKey = (x, z) => {
  if (!Number.isInteger(x) || !Number.isInteger(z) || x < -KEY_BIAS || x > KEY_BIAS || z < -KEY_BIAS || z > KEY_BIAS) {
    return `${x},${z}`; // 越界防御回退
  }
  return (x + KEY_BIAS) * KEY_SPAN + (z + KEY_BIAS);
};
```

- 打包结果落在 `[0, 2^42]`，远小于 `Number.MAX_SAFE_INTEGER(2^53)`，**完全无损无碰撞**；
- 越界 / 非整数坐标回退字符串 key，数值与字符串在 Map 中不相等，可安全共存；
- 缓存淘汰仍依赖 Map 插入顺序（`evictOldest`），LRU 语义不变；
- 生成的逐位输出不变（`gen-hash` 一致）。

### 基准结果（同进程交替预热，8×8 区块 × 20 轮，Node 22）

| 版本             | ms / 64 区块（两轮） | 相对提速   |
| ---------------- | -------------------- | ---------- |
| 旧（字符串 key） | 64.37 / 61.77        | 基线       |
| 新（数值 key）   | 55.83 / 51.64        | 1.15~1.20× |

基准方法：新旧两个生成器在同进程内交替跑（抵消 JIT 预热偏差），同一 seed 生成相同区块范围。
绝对数值随机器浮动，**相对提速**才是判据。

### 守护

`test:terrain-cache-key`（4 项）断言打包在 ±2048 采样范围内无碰撞、边界落在安全整数、
越界回退字符串；`gen-hash` 守住逐位哈希不变。若未来把 key 改回字符串，性能会隐性回退，
本测试不直接测速度（机器噪声），但记录了设计意图与正确口径供复核。

---

## 11. 世界方块访问与地形生成热路径（2026-12-20）

### 背景

用 Node CPU 采样（`--cpu-prof`）定位到两类稳态热点：

- `World.getBlock / getSkyLight / getBlockLight / isSolidAt`：旧实现先 `chunkAt(x,z)` 再做一次
  `chunkCoords(x,z)`，同一坐标换算两次、每格分配两个临时对象；`writeBlock / setBlocks` 还通过
  `touchChunk(cx,cz)` 重复 wrap + 构造 `chunkKey` 字符串。
- 地形生成：`stageColumns`（洞穴 `planet3` 逐 y 调用）、`noise3`（`hash3` 三层查表）、`base` /
  `continentalField`（字符串 key、重复计算 warp）、`initColumnLight` 与 `initChunk`（邻块边界种子、
  BFS `runQueue` 每节点 `cell()` 对象分配）。

### 优化

1. **World 热路径**（`src/world/world.ts`）
   - 无限世界（`planet.enabled === false`）跳过 `wrapBlock`；
   - 新增 `chunkAtCanonical / ensureChunkCanonical`（调用方完成 wrap 后复用单条目区块缓存）；
   - `getBlock / getSkyLight / getBlockLight / isSolidAt` 内联坐标换算，只算一次并直接传本地坐标；
   - `writeBlock / setBlocks` 直接 `chunk.lastTouch = this.time`，并用已解析坐标的 `recordEditAt`
     写入差分（免去 `blockKey` 反解析与二次换算）。
2. **地形生成**（`src/world/generator.ts`）
   - `continentalCache` / `villageCache` 改用 `columnKey` 数值 key；
   - `continentalField` 的 `warped(x,z)` 改为缓存未命中时再算（`base()` 命中大陆场缓存时不再白算
     两次 warp 噪声）；
   - `stageColumns` 把洞穴噪声的 XZ 域坐标提出 y 循环，并用线性下标步进替代逐格 `idx()` 调用；
   - `stageColumns` 洞穴双判据在阈值 `>= 1` 时直接跳过对应噪声求值（噪声输出 ∈ `[-1,1]`，
     判据必不成立），第一判据命中后短路第二噪声求值（结果逐位一致）。
3. **噪声**（`src/world/noiseMath.ts` / `src/world/noise.ts`）
   - `makeNoiseFunctions` / `makePeriodicNoiseFunctions` 的 `hash2 / hash3` 改为按轴复用整数置换表
     查表（纯整数查表等价；浮点表达式与 `lerp` 顺序逐字未动，结果逐位一致）；
   - `Noise.planet2 / planet3 / planetFbm2 / planetFbm3 / planetRidged2` 在无限世界
     （`periodX <= 0`）直接调用 JS 实现，跳过 `scalePlanet`。
4. **光照**（`src/world/light.ts` / `src/world/lightColumn.ts`）
   - `initColumnLight` 天空光列扫描改为 y 外层连续访问（列状态放 256 项小数组），
     避免按列跨步 256 反复换缓存行；逐列语义与统计上界不变；
   - `initChunk` 邻块边界种子循环合并空值判断（`sl <= 1 && bl <= 1` 直接跳过方块 / 遮光查询）；
   - `runQueue` 内联坐标换算，去掉每个 BFS 节点与 6 个邻居的 `cell()` 对象分配，并新增
     `chunkAtCanonical` 避免重复 `wrapChunk`。

### 基准结果（Node v24.21.0，同进程交替，best of 5）

World 访问热路径（100 万 / 400 万次调用）：

| 基准                      | 基线     | 优化后   | 提速  |
| ------------------------- | -------- | -------- | ----- |
| `getBlock` 同区块 4M      | 458.3 ms | 329.5 ms | 1.39× |
| `getBlock` 跨区块 1M      | 161.9 ms | 130.3 ms | 1.24× |
| `isSolidAt` 跨区块 1M     | 168.0 ms | 140.2 ms | 1.20× |
| `getSkyLight` 同区块 2M   | 223.0 ms | 166.6 ms | 1.34× |
| `getBlockLight` 同区块 2M | 223.4 ms | 166.9 ms | 1.34× |

地形生成（seed=2026；冷启动 = 新生成器 4×4 区块；热路径 = 同生成器重复 4×4；
世界 = `World.ensureChunk` 48 区块，含光照初始化与收尾）：

| 场景               | 基线      | 优化后   | 提速  |
| ------------------ | --------- | -------- | ----- |
| 16 区块冷启动      | 297.1 ms  | 217.0 ms | 1.37× |
| 16 区块热路径      | 162.1 ms  | 103.9 ms | 1.56× |
| 48 区块 World 落地 | 1012.9 ms | 923.3 ms | 1.10× |

绝对数值随机器浮动，以同进程交替的相对提速为判据。

### 等价性守护

`test:gen-hash`（主线程与 gen 池 89 区块逐位一致）、`test:planet`、`test:world-edits`、
`test:light`、`test:world-creation`、`test:3d-experiments`、`test:chunk-retention` 全部通过；
地形输出与光照结果不变。
