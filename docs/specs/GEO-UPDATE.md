# 「地脉苏醒」设计契约

> 版本：分支开发期 `1.7.0-alpha.2`，集成版收敛为 `1.6.7` · 调度见 [GEO-UPDATE-PLAN.md](../archive/plans/GEO-UPDATE-PLAN.md) · 更新沿革见 [../CHANGELOG.md](../../CHANGELOG.md)
> 状态：**已实现**。本文件只钉死不变量与接口口径，不记录版本沿革。

---

## 1. 一句话

不新增群系、不新增方块 id、不新增存档字段：用一套由 `seed + dayCount` 推导的「地质应力轴」串起地震 / 火山 / 海啸，地形改写走既有 `world.setBlock` 的 `edits` 差分。

## 2. 双真源（最重要的一条）

| 源   | 内容                                                                     | 读档行为                                                    |
| ---- | ------------------------------------------------------------------------ | ----------------------------------------------------------- |
| 状态 | `GeologySystem.current`：`geoAt(seed, dayCount, focus, zone)` 纯函数推导 | 从已入档的 `seed + dayCount` 恢复阶段与强度，**不重放灾害** |
| 结果 | `world.setBlock(..., record=true)` 记入的 `edits` 差分                   | 已落盘的地形改写本身就是结果，**不再二次破坏**              |

- **状态可推导 ≠ 结果可重放**：读档只恢复阶段表现（HUD / 粒子 / 事件订阅），不重新排入改写队列。
- 震中 `geoEpicenter(seed, cycle, focusX, focusZ)` 依赖玩家所在的局部坐标；同一区域确定，跨区移动换震中，这正是「局部灾害」的预期。
- 事件队列与瞬时水面均为运行期状态，不入库；联机两端同 seed 同刻自算，不新增同步协议。

## 3. 周期与联动

```
应力累积 → 触发地震（前震）
        ├─ 震中 zone='volcano' 且 base ≥ GEO.eruptionThreshold → 唤醒火山
        └─ 震中 zone='ocean'   且 base ≥ GEO.tsunamiThreshold  → 生成海啸波前
```

- 周期参数在 `src/core/tuning.ts` 的 `GEO`，骨架镜像 `COLD_WAVE` / `HEAT_WAVE`：`periodDays 5`、`warningDays 0.3`、`activeDays 0.45`、`fadingDays 0.3`。
- `geoBaseIntensity(seed, cycle)` 是**本轮基础强度**，只用它做联动阈值判定；渐变的 `intensity` 不参与，保证整轮 `kind` 稳定，不随帧抖动。
- 低强度（或陆地 / 普通群系）只释放为地震，避免每轮三灾齐发。
- `classifyZone(biome)` 把 27 个既有群系名映射到 `land | volcano | ocean`，**不修改任何群系谓词**；断层强度场是独立低频噪声，不进 `BIOME_PROFILES`。

## 4. 改写口径

| 灾害 | 持久（`record=true`）                                   | 瞬时（`record=false`）             |
| ---- | ------------------------------------------------------- | ---------------------------------- |
| 地震 | 裂缝 `air`、断层错动 `gravel`、塌陷 `air`               | —                                  |
| 火山 | `magma_crust` / `volcanic_rock` / `black_sand` 分层铺开 | —                                  |
| 海啸 | 上岸冲刷 / 沉积 `sand`                                  | 波前水面 `water`，消退时写回 `air` |

- **零新增方块 id**：`GeoMaterial` 是语义名，由组装根 `registry.byNameGet` 映射到既有方块（内置仍 227 种、最大 255、mod 起点 256）。
- **分帧队列**：`GeoWriteQueue` 每帧最多消费 `GEO.writesPerFrame` 条，单次事件排入不超过 `GEO.maxWritesPerEvent`；不做全图扫描，沿用 `markDirtyAt` + Greedy 脏区块重算与流式加载背压。
- 持久改写不可逆；总闸与强度档只影响「未来是否触发」，已落盘地形不回滚。

## 5. 事件契约（`src/services/events/GameEvents.ts`）

| 事件                                       | 时机                   | 载荷要点                                         |
| ------------------------------------------ | ---------------------- | ------------------------------------------------ |
| `geo:stress`                               | 轮次切换               | `day / cycle / stress`                           |
| `geo:quake:warning` / `start` / `end`      | 阶段边沿               | `day / intensity / magnitude / epicenter / kind` |
| `geo:eruption:start` / `end`               | 火山苏醒 / 平息        | `day / intensity / center`                       |
| `geo:tsunami:warning` / `landfall` / `end` | 退潮预警 / 登岸 / 消退 | `day / intensity / front / direction`            |

事件只在阶段边沿发出，避免每帧事件风暴；插件只读 `current`，不直接调用改写接口。

## 6. 组装契约（`src/main.ts`）

- `GeologySystem` 的 `getTime` / `getFocus` / `classify` 由组装根注入，系统不 import 生成器内部实现（镜像 `WeatherSystem.temperatureAt`）。
- `enabled = settings.weather && settings.geology`；设置页「地质活动」总闸与「天气与季节」联动。
- `scheduler.add({ name: 'geology', phase: 'simulate', priority: 6 })`：推进系统 → 分帧消费写入队列 → 主震范围内按节拍 `survival.damage(GEO.damage, '地震', true, 'quake')`。
- 暂停 / 死亡 / 加载时不推进（`mode !== 'playing'`），与昼夜 / 寒潮同规则。
- 调试钩子：`geology`（只读真源）、`geologySetForced(phase)`、`geoQueueLength()`。
- F3：`地质: 阶段 / 类型 / 应力 / 火山状态 / 波前进度 / 队列 / 轮次`。

## 6.1 复核不变量（实验与审查后补钉）

首版实现后跑了一轮受控实验与代码审查，以下 6 条是「有用」的前提，`test:geology` 与 `scripts/geo-experiment.mjs` 均有对应回归：

1. **震中整轮锁定**：`geoEpicenter` 只在 `cycle` 切换时按当时玩家位置算一次，系统用 `geoAtEpicenter` 复用锁定坐标。若每帧跟随玩家，移动 200 格震中就漂移 200 格，地带 / kind / 伤害半径一起抖。
2. **读档不重放**：组装根在有存档时传 `restoreFromSave: true`，首帧只对齐 `current`，不发任何边沿事件、不排入改写队列、不补发 `eruption:end` / `tsunami:end`。
3. **阈值高于下限**：`GEO.eruptionThreshold=0.7` / `tsunamiThreshold=0.75` 必须 > `minIntensity=0.55`，否则火山带 / 海域每轮必定升级。实测升级率 66.8% / 55.5%。
4. **只写已生成区块**：`applyGeoWrite` 先查 `world.getChunk(cx,cz)?.generated`，否则 `setBlock → ensureChunk` 会在主线程同步生成整个区块，绕过 Worker 流式管线与背压。
5. **地表高度取世界而非生成器**：`world.surfaceHeight` 会考虑 `edits` 差分与玩家搭建的平台；用 `generator.surfaceHeight` 会让裂缝挖在已被改造的地表之下。
6. **关闸与预算**：关闭总闸时丢弃队列中未落盘的持久改写，只保留波前 `air` 写回；三类改写共用 `GEO.maxWritesPerEvent` 预算，`geoTransient` 只记录真正入队的波前条目。

详见 [EXPERIMENTS.md](../EXPERIMENTS.md) §11 的原始数据与对照实验。

## 7. 版本纪律

`src/core/version.ts` 是唯一版本源。分支开发期为 `1.7.0-alpha.1` → **`1.7.0-alpha.2`**，集成版按「迭代版号不快进」收敛为 **`1.6.7`**，`RELEASE` 保持 `v1`：
不跨 minor、不跳 `beta` / `rc` / 正式版。后续按 `1.7.0-beta.1` → `1.7.0-rc.1` → `1.7.0` 逐级推进，
每个预览版对应独立 Prerelease 与完整 `verify`，tag 与 Release 成对。`test:geology` 内含「版本不快进」回归守卫。

## 8. 不做清单

真流体 / 真物理模拟、全图持久改写、新增第 28 群系、修改既有 27 个群系谓词、改动 230~255 内置方块段、
新增外部素材或依赖、新增存档字段、联机权威灾害同步协议、独立的第二套变暗 / 粒子 / 光照系统。
