# 「地脉苏醒」内容更新 · 版本方案（草案）

> **归档件 · 历史执行计划**
> 状态：已完成或已被后续方案取代，仅作沿革参考。
> 现行口径见 [docs/README.md](../../README.md)、规则集[docs/agent/rules/](../../agent/rules/README.md) 与 [CHANGELOG.md](../../../CHANGELOG.md)。
> 本件引用的脚本名与数值反映编写当时，可能已随 #54 快照迁移等内容更新变化。

> **状态：已实现并随集成版发布**（分支开发期 `1.7.0-alpha.2`，集成版收敛为 `1.6.7`；设计契约见 [GEO-UPDATE.md](../../specs/GEO-UPDATE.md)）
> **性质**：调度与版本轨草案，保留作沿革参考；本轮实现按「版本不快进」口径落地。
> **基线**：`origin/main = ec4d15e`（2026-12-06，`1.7.0-alpha.1` 「热带风光」），浅克隆 `main`。
> **体例**：调度部分参照 [VILLAGE-UPGRADE-PLAN.md](VILLAGE-UPGRADE-PLAN.md)。
> **冲突时以 `docs/PROJECT-EXPERIENCE.md` 与 `docs/` 为准。**

---

## 0. 一句话

**不新增群系、不新增方块 id**：把已有的 `volcano` 群系与火山系方块升级成活动地貌，用一套「地质应力」确定性周期轴串起地震 / 火山 / 海啸；运行时状态由 `seed + 游戏日` 推导（零新增存档字段），地形结果走既有 `edits` 差分持久化。

---

## 1. 基线事实（已核代码）

| 项                 | 现状                                                                                                                                                                                                                                                                                         | 对本方案的约束                                                                                                                |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 版本               | `VERSION = 1.7.0-alpha.1`、`RELEASE = v1`、`PLUGIN_API_VERSION = 2.1.0`（`src/core/version.ts` 唯一来源）                                                                                                                                                                                    | `RELEASE` 不动；`VERSION` 与 `package.json` / README 三处同步，bump 与断言同 commit                                           |
| 群系               | **27 个**，含 `volcano`（`t>0.82 && m<0.5` 抢占 mesa/desert 极端热端域，旧谓词不动）                                                                                                                                                                                                         | 群系计数保持 27；`check-docs` 四处计数不改；断层带用独立低频噪声场，不碰 `BIOME_PROFILES` 谓词与「抢占台账」                  |
| 火山资产           | `black_sand` / `volcanic_rock` / `volcanic_scoria` / `sulfur_block` / `magma_crust`（光 3），`volcano_vent` 喷气口（光 6）、`tiki_torch`（光 14）、`tropical_ruin` 熔岩壳发光缝；`volcano` profile 地表黑沙、填充火山岩、四层 strata                                                         | 火山不再做地貌生成，只做**状态机 + 地表改写 + 表现**                                                                          |
| 方块 id            | 内置 `1..255` 已用 **227** 个，最大 **255**；`MOD_BLOCK_ID_START = 256`，容量 **65280**，`MAX_BLOCK_ID = 65535`（`Uint16Array`）；图集 tile 只追加                                                                                                                                           | 推荐**本轮零新增方块 id**；若必须新增，只能从 256 末位追加并顺延 mod 起点，同步 `test:ids` / `test:terrain-system` / 四处文档 |
| 周期灾害           | `COLD_WAVE` / `HEAT_WAVE`（`periodDays 4`、`startOffset 1/2`、`warning 0.25`、`active 0.5`、`fading 0.25`、`minIntensity 0.6`、`blend 2`）；`ColdWaveSystem` / `HeatWaveSystem implements System`，`seed + dayCount` 确定性派生、零新增存档字段、事件 `warning/start/end`、`forced` 测试钩子 | 直接镜像这套骨架，`GEO` 参数表放 `src/core/tuning.ts`                                                                         |
| 组装点             | `src/main.ts`：`ColdWaveSystem` ≈503、`HeatWaveSystem` ≈512、`WeatherSystem` ≈540；`enabled = settings.weather && settings.coldWave`；调试钩子 `coldWaveSetForced` ≈2936                                                                                                                     | 新系统挂同一处，强度消费点集中，不散落                                                                                        |
| 写入语义           | `world.setBlock(x,y,z,id,record=true)` → `writeBlock`：`record=true` 记入 `edits` 差分并触发 `editHook('persist')`；`record=false` 只标脏 + 光照增量更新；跨区块 `markDirtyAt` + Greedy 只重算脏区块                                                                                         | **持久破坏用 `true`，瞬时表现用 `false`**；分帧队列是性能上限的硬依据                                                         |
| 变暗 / 粒子 / 伤害 | `WeatherSystem.current` 是天气统一变暗真源；`gfx/particles.ts` 单 draw call 粒子池 + `qualityGovernor`；`survival.damage()` 带无敌帧，`DamageKind` 已扩过 `overheat`                                                                                                                         | 火山灰压暗走天气真源，不另起一套；音效走 Web Audio 合成，零外部素材                                                           |
| 事件与权限         | `src/services/events/GameEvents.ts` 契约表支持声明合并；权限白名单含 `world:write` / `api:emit` / `time:write`                                                                                                                                                                               | 新事件载荷先钉死，插件只读；调试触发需 `time:write` / `world:write`                                                           |
| 门禁               | `check:version` / `check:tasks` / `check:docs` / `check:ci` / `lint` / `typecheck` / `build` + 数十个 Vitest 套件；`verify` 清单驱动，CI 7 阶段；tag 与 Release 成对；一次只合一个 PR                                                                                                        | 新测试必须挂 `verify` 与 `verify:node`、`test-suites.mjs`；文档计数同步                                                       |

---

## 2. 口径（已拍板）

| #   | 决策点       | 推荐值                                                                            | 影响                                           |
| --- | ------------ | --------------------------------------------------------------------------------- | ---------------------------------------------- |
| 1   | 定位         | **生存挑战**（会毁建筑、会掉血），创造模式可观赏                                  | 决定 `DamageKind`、掉落、堤坝动机是否做        |
| 2   | 破坏是否永久 | **不可逆，写进 `edits` 差分**；提供总闸与强度档                                   | 决定 `record` 口径与旧档兼容说明               |
| 3   | 触发方式     | **周期自动 + 调试强制 + 设置关闭**；只在地质活跃带（断层 / `volcano` / 海底）触发 | 决定 `GEO` 参数与事件载荷                      |
| 4   | 影响范围     | **玩家附近已加载区块的局部改写**，不做世界级全图                                  | 决定分帧队列与区块背压策略                     |
| 5   | 主题命名     | 「地脉苏醒」（候选：「地动山摇」「震海焚山」）                                    | 进 README / CHANGELOG / Release 标题           |
| 6   | 分期范围     | **三灾害一次性落地**（alpha.2），后续 beta 只做打磨                               | 用户要求「地震、火山与海啸」整体交付，不拆轮次 |

> 1 / 2 / 6 是硬口径，其余可在 P0 后微调。

---

## 3. 设计契约摘要

### 3.1 双真源（最重要的一条）

- **状态可推导**：`GeologySystem.current` 由 `(seed, cycle, dayCount)` 纯函数复现，与寒潮 / 热浪一致，**不新增存档字段**；读档后从已入档的 `dayCount` / `playTime` 恢复当前阶段。
- **结果走 edits**：已落盘的地形改写本身就是结果，**读档后不重放灾害**，避免二次破坏。灾害进行中读档 → 只恢复阶段表现，不重复写方块。
- 事件队列（震中、波前位置）为运行期瞬时状态，由 `playTime` 切片推导；联机两端同 seed 同刻自算，不新增同步协议。

### 3.2 三者

**地震**（P1）
独立低频噪声场生成断层带（不进 `BIOME_PROFILES`）；`warning → active → fading` 四阶段；预警为 Web Audio 低频轰鸣 + 轻镜头抖动（复用既有震动反馈）。主震通过**分帧 `setBlock` 队列**沿断层错动、开裂写 `air` / 裂缝方块、局部塌陷按「支撑判定」脱落（照 `botany.ts` 支撑脱落思路）；裂缝露出既有矿脉。玩家伤害经 `survival.damage()`，新增 `DamageKind 'quake'`。每帧写入量受预算上限，超预算顺延，不阻塞主循环。

**活动火山**（P2）
复用 `volcano` 群系与 230~255 段火山方块；状态机 `dormant → stirring → erupting → dormant`（喷气口发光已有）。喷发：火山口周边按半径改写熔岩壳 / 黑沙 / 火山岩、火山灰粒子复用 `weatherParticles` / 粒子池并压暗 `WeatherSystem` 统一变暗真源、火山弹走 `entity/projectile.ts`。**熔岩流 = 分帧写入 + 冷凝成火山岩**，不是真流体。

**海啸**（P3）
由海底地震或火山崩塌触发；「退潮预警 → 波前逐列推进 → 上岸冲刷 → 消退」。退潮与波前的水面表现走 `record=false` 瞬时写入，**不污染存档**；上岸后的冲刷 / 沉积才写 `edits`（沙 / 黏土 / 既有方块）。只处理玩家附近已加载区块；堤坝按 `solid` 高度阻挡；溺水 / 氧气沿用生存现有逻辑。

### 3.3 联动链

```
应力累积 → 触发地震
        ├─ 震中 biomeAt == 'volcano' → 唤醒火山（stirring / erupting）
        └─ 震中在海洋群系且强度 > 阈值 → 生成海啸波前
```

`biomeAt` / `columnInfo` 由组装根注入（镜像 `WeatherSystem` 的 `temperatureAt` 注入），新系统不 import 生成器内部实现。

### 3.4 性能与移动端

- 单一写入队列：每帧限量 `setBlock`，受 `FrameScheduler` 软帧预算调度；chunk 标脏沿用现有 `markDirtyAt`，Greedy 只重算脏区块。
- 粒子走既有池，按 `qualityGovernor` 削峰；不做全图扫描。
- 设置项 `geology`（默认开，`enabled = settings.weather && settings.geology`）+ 强度档（低 / 中 / 高，移动端默认低或关）；F3 显示应力 / 阶段 / 震中 / 队列长度。

### 3.5 事件与 API（P0 钉死载荷）

```
geo:stress              { day, cycle, stress }
geo:quake:warning|start|end   { day, intensity, epicenter:{x,z}, magnitude }
geo:eruption:start|end        { day, intensity, center:{x,z} }
geo:tsunami:warning|landfall|end { day, intensity, front:{x,z}, direction }
```

本轮交付形态：组装根调试钩子 `geology`（只读真源）/ `geologySetForced(phase)` / `geoQueueLength()`，以及 F3 只读面板与事件契约。`CraftAPI.geology` 门面与手动 `trigger(kind, x, z)` 留待 beta，避免改动旧 22 项能力签名与 `test:services` 契约断言；插件侧只读，写能力走既有白名单。

---

## 4. 版本轨与发布流程

- **版本不快进（用户拍板）**：`1.7.0-alpha.1` → **`1.7.0-alpha.2`**（主题「地脉苏醒」）。`RELEASE` 保持 `v1` 不动；不跨 minor、不跳 `beta` / `rc` / 正式版。后续按 `1.7.0-beta.1` → `1.7.0-rc.1` → `1.7.0` 逐级推进。
- **三处同步**：`src/core/version.ts` / `package.json` / README，**bump 与全部版本断言同 commit**，断言动态读 `package.json` / `version.ts`，禁硬编码字面量；`test:geology` 内含「版本不快进」回归守卫。
- **每个预览版**：独立 GitHub Prerelease + 完整 CI（`verify` 7 阶段 100% PASS），tag 与 Release **成对**（标题 `v1.7.0-alpha.2 预发布  地脉苏醒`），禁止裸 tag；`pages.yml` 部署 `dist/` 单文件 HTML。
- **合并纪律**：单 PR，内部按 Phase 分 commit，测试与实现同 commit；合并后立即在 main 跑全量 `npm run verify`，绿了才进下一个 PR。
- **CHANGELOG**：`[1.7.0-alpha.2] 地脉苏醒 - 2026-12-06` 条目已随本轮实现一并落地。

---

## 5. 分期任务表

### P0｜契约钉死 + 版本 bump（首个 commit）

| 文件                                                           | 改动                                           |
| -------------------------------------------------------------- | ---------------------------------------------- |
| `docs/GEO-UPDATE.md`                                           | 设计契约定稿（载荷、参数、双真源、id 口径）    |
| `docs/GEO-UPDATE-PLAN.md`                                      | 本方案（评审定稿）                             |
| `src/core/tuning.ts`                                           | `GEO` 参数表 + `DamageKind 'quake'` 相关数值   |
| `src/core/options.ts`                                          | `geology` 总闸 + 强度档，默认与 `weather` 联动 |
| `src/services/events/GameEvents.ts`                            | 新事件契约（声明合并）                         |
| `src/core/version.ts` / `package.json` / README / CHANGELOG.md | 版本三处同步 + CHANGELOG 骨架                  |

验收：`npm run check:version` 通过；契约无歧义；**零新增方块 id** 口径写死。

### P1｜应力轴 + 地震（alpha 主体）

| 文件                                        | 改动                                                                                            |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `src/world/geology.ts`                      | `GeologySystem implements System` + 纯函数 `geoAt(seed, day)` / `geoRoll`（镜像 `heatWave.ts`） |
| `src/world/quake.ts`                        | 断层噪声场、分帧写入队列、塌陷支撑判定、震中派生                                                |
| `src/main.ts`                               | 组装 + `enabled` 总闸 + 调试钩子 `geologySetForced` / `geoTrigger`                              |
| `src/ui/hud.ts` / F3 / `src/audio/sound.ts` | 预警提示、应力面板、低频轰鸣                                                                    |
| `test/geology.test.ts`                      | 确定性 / 阶段切换 / 事件 / 队列预算 / record 口径                                               |

验收：`test:geology` 全绿；固定 seed 同操作序列逐次一致；预警提前量可观测。

### P2｜活动火山（beta）

复用 `volcano` profile 与 230~255 段方块；`src/world/volcano.ts` 状态机 + 分帧地表改写 + 火山弹 / 火山灰表现；`test:geology` 扩火山断言。验收：`test:terrain-system` 群系计数仍 27；不新增 tile 索引以外的图集改动。

### P3｜海啸 + 联动链（beta）

`src/world/tsunami.ts`（退潮 / 波前 / 冲刷 / 消退）；联动触发（海底或 `volcano` 震中）；`record=false` 瞬时水面与 `edits` 冲刷分离；`test:geology` 扩海啸断言。

### P4｜表现层与移动端

镜头抖动、粒子削峰、音效合成、`qualityGovernor` 预算、`test:mobile` 组合回归；移动端默认低档或关闭。

### P5｜账本与文档同步

`test:ids` / `test:terrain-system` 账本（零新增则断言不变）、`docs/TESTING.md` 登记 `test:geology`、`docs/README.md` 索引登记两份新文档、`check-docs` 四处群系计数核对、`AGENTS.md` / README 当前状态段落、`verify` / `verify:node` / `test-suites.mjs`（gameplay 组）挂入。

### P6｜发布

CHANGELOG 正文补全、tag + Prerelease 成对、main 全量 `verify`、`dist/` 走 Pages。

---

## 6. 验收与测试矩阵

| 入口                                            | 要求                                                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `test:geology`（新增，纯 Vitest 直吃 `src` TS） | 确定性哈希、四阶段与强度、事件载荷、分帧队列预算、`record=true/false` 分离、联动触发条件、总闸关闭回平静 |
| `test:terrain-system`                           | 群系计数 **27** 不变；若 P0 决定零新增 id，则方块段断言不变                                              |
| `test:ids`                                      | 内置 227 / 最大 255 / mod 起点 256 / 容量 65280 保持不变（或按 P0 新口径同步）                           |
| `check-docs` / `check:version` / `check:ci`     | 四处计数、三处版本、清单一致性全绿                                                                       |
| `npm run verify`（含 `verify:node`）            | 全量 100% PASS；CI 7 阶段等价                                                                            |
| `test:smoke` / `test:mobile` / `test:visual`    | 桌面 + 移动端实景；若火山灰改天穹亮度，评估像素视觉回归基线                                              |

---

## 7. 兼容性与风险

- **旧存档**：`edits` 差分按坐标生效；新增灾害改写也走同一差分，旧档载入后不重放。若 `GEO` 参数改变触发节奏，只影响未经历的事件，已落盘地形不变。
- **id 风险（最高）**：230~255 刚被热带风光占满，再动 `MOD_BLOCK_ID_START` 会牵动 `test:ids` / `test:terrain-system` / 四处文档 / mod 生态。**故推荐零新增方块 id**，把「灾后新产物」推迟到 beta 评估。
- **性能风险**：灾害集中写方块会瞬间拉高脏区块数 → 必须分帧 + 每帧上限 + 与流式加载背压（dirty 积压超 24 暂停生成）协同。
- **确定性风险**：任何 `Math.random()` / 帧率相关累加都会破坏回档复现；一律走 `(seed, cycle)` 哈希 + `dt` 指数逼近（照 `HEAT_WAVE.blend`）。
- **读档歧义**：状态可推导 ≠ 结果可重放；契约 3.1 必须写进 `docs/GEO-UPDATE.md` 并配回归用例。

---

## 8. 不做清单

真流体 / 真物理模拟、全图持久改写、新增第 28 群系、修改既有 27 个群系谓词、新增外部素材或依赖、原版资源、联机权威灾害同步协议、改动 230~255 内置方块段、独立的第二套变暗 / 粒子 / 光照系统。

---

## 9. 已定口径

1. **定位**：生存挑战（会毁建筑、会掉血），创造模式可观赏。
2. **破坏不可逆** + `geology` 总闸（关闭后已落盘地形不回滚）。
3. **触发**：周期自动 + 调试强制阶段 + 设置可关；只在地质活跃带升级为火山 / 海啸。
4. **范围**：玩家附近已加载区块的局部改写，不做全图扫描。
5. **主题命名**：地脉苏醒。
6. **范围**：三灾害一次性落地，不拆 alpha / beta 轮次。
7. **id 策略**：零新增（内置 227 / 最大 255 / mod 起点 256 全部不变）。
8. **版本**：`1.7.0-alpha.2`，不快进；`RELEASE` 保持 `v1`。

> 实现详见 [GEO-UPDATE.md](../../specs/GEO-UPDATE.md) 与 `src/world/geology.ts` / `src/world/geoHazards.ts`。
