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
