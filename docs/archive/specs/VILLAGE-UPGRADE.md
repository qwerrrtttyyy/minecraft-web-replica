# 「村民与村庄」设计契约（v1.7 候选内容）

> **归档件 · 历史设计规格**
> 状态：已实现或已被后续规格取代，仅作沿革参考。
> 现行规格见 [docs/specs/](../../specs/)、[docs/README.md](../../README.md) 与 [CHANGELOG.md](../../../CHANGELOG.md)。
> 本件引用的脚本名与数值反映编写当时，可能已随 #54 快照迁移等内容更新变化。

> 讨论来源：工作区 `_village-npc-discussion.md`（现状证据与取舍）。
> 已拍板口径：**结构簇化**（多栋成村 + 中心设施，散点孤屋降频保留）；
> **本批不做职业 / 工作站**（数据结构预留扩展位）；**一次性大 PR**；
> **绿宝石为主、允许少量以物易物**。
>
> 状态：**待评审**。基线 `origin/main = f241296`（v1.6.1-alpha.2），
> 分析检出见工作区 `_wt-main/`。

---

## 1. 目标与非目标

**目标**

1. 村庄从「随机孤屋」升级为「多栋成村 + 中心设施」，视觉上有村落感。
2. 新增村民实体：绑村生成、轻量行为（徘徊 / 归巢 / 注视 / 逃跑）、可交易。
3. 新增交易系统：绿宝石货币为主、少量以物易物，报价确定性可复现。
4. 新增流浪商人：限时刷新、出售稀有货。

**非目标（本批明确不做）**

- 村民职业、工作站方块、转职、等级 / 折扣 / 涨价。
- 铁傀儡、灾厄村民、袭击事件。
- 联机实体同步（维持现状：只同步方块编辑）。
- 村民寻路导航（不做 A*，移动沿用既有 `moveBody` + 障碍转向）。

---

## 2. 版本与命名

- 版本号已钉死：**`1.6.3-alpha.1`**（P0 已同步 `src/core/version.ts` /
  `package.json` / `README.md` 版本标记行；`check:version` 需保持通过）。
- 命名对齐既有风格：「村民与村庄」内容更新。

---

## 3. 村庄生成（确定性结构簇）

### 3.1 结构类型扩展

`src/world/structures.ts` 新增 kind `village`（村庄），与既有 `village_house`
（散点孤屋，降频保留）并存：

| 参数               | `village`（新） | `village_house`（既有，调整） |
| ------------------ | --------------- | ----------------------------- |
| `STRUCTURE_CELL`   | 128             | 64                            |
| `STRUCTURE_CHANCE` | **0.85**        | 0.32 → **0.12**               |
| `STRUCTURE_DEPTH`  | 0               | 0                             |
| `STRUCTURE_SALT`   | `0x1d10`        | `0x1d01`                      |

### 3.2 布局算法（纯函数）

新增 `villageLayout(gx, gz, seed)`（与生成器同模块，Worker 与主线程共用）：

```
villageLayout(gx, gz, seed) -> {
  cx, cz,                    // 村中心（世界坐标，井所在列）
  houses: [{ x, z, rot }],   // 3~6 栋，环绕中心；x/z 为旋转后包围盒西北角
  lamps: [{ x, z }],         // 2~4 盏路灯（中心四周半径 6）
  radius,                    // 村界半径（AI 徘徊用）
}
```

**确定性来源**：全部参数取自 `villageHash(seed, gx, gz, salt + k)`（k 为固定序号），
禁止 `Math.random()`。栋数、朝向、间距、设施位置均为哈希派生，
同一 `(seed, gx, gz)` 永远同一布局（含跨区块 / 跨 Worker）。

**放置约束**（复用现有 `stageStructures` 判定）：

- 整村一次性判定：村中心与各栋占地不得为 ocean/beach、村界圆内抽样不得落水、
  中心坡度上限 0.35、距出生点 ≥ 48 格，任一不满足整村不生成（避免跨区块半村）。
- 栋间最小间距 ≥ 12 格：环半径 17 ± 2、角度均分 + ±0.1rad 抖动
  （由「房屋对角 ≈ 10.8 不重叠」反推，6 栋时最小栋距 ≈ 13.7）。
- 正门朝向村中心（`rot`：0 门朝 -z，1 朝 +x，2 朝 +z，3 朝 -x）。
- 房屋模板沿用 `village_house`（`rotateStructure` 旋转），地基整平沿用既有做法
  （低处补地板、高处削到基面 -1）。

### 3.3 中心设施

- **水井**：3×3 圆石圈 + 中心水格 + 木顶（既有方块组合，零新增 id）。
- **路灯**：两根圆石柱 + 灯笼（灯笼是 slab 形状，需下方实心支撑；本批不新增 `fence`）。
- **村道**：以沙砾/陶瓦铺出中心到各栋的简单路径（装饰，非碰撞体）。
- **小农田**：`wheat` 已存在；耕地与田埂视 §7 决定是否新增。

### 3.4 生成器改动

`generator.stageStructures`：`village` 与 `village_house` 走两套 cell 网格
（`VILLAGE.cell` / `STRUCTURE_CELL`），各自扫描候选格（含 halo），互不干扰。
村庄不走 `buildStructure('village')` 单一模板，而是 `villageLayout` 派生布局后
由 `placeVillage` 逐件摆放：中心广场 5×5 与到各栋的直线小径铺沙砾（只换地表、
不改高度），水井 / 路灯 / 房屋各自按 `surfaceHeight` 整平后写模板。
`IWorldGenerator` 新增可选 `villageAt?(gx, gz)`（带缓存），实体侧与 Worker
共用同一份整村判定；`STRUCTURE_BLOCK_NAMES` 由模板推导，自动纳入井 / 路灯 / 村道方块。

## 4. 村民实体

### 4.1 类型与模型

- `EntityType` 新增 `villager`：`width 0.6 / height 1.9 / speed 1.0`，
  可选字段 `profession?: string`（本批恒为 `'none'`，仅占位预留）。
- 模型 `buildVillager()`：程序化盒装（头 + 长鼻 + 袍 + 臂腿），
  袍色由群系调色板派生（`STRUCTURE_PALETTES` 或独立 `VILLAGER_ROBES` 表）。
- 村民为**中立生物**：不主动攻击；被攻击触发 `FleeFrom` + 粒子。

### 4.2 生成与容量（绑村，不走玩家附近随机刷）

- 主线程通过 `villageLayout` 同套哈希自算玩家周边村庄（cell 128 → 扫 3×3 格），
  无需 Worker 回传数据。
- `maintainPopulation` 扩一段：玩家进入某村半径 → 按 `VILLAGES.capPerVillage`
  （候选 6）补生成；全局另设 `VILLAGES.capTotal`（候选 12）。
- 生成落点：村内哈希派生的候选格，校验 `surfaceHeight` 与上方两格为空、
  非火源附近（复用 `trySpawnNear` 的既有判定）。
- 清退：沿用 `d > 88` despawn；村民**不计入**被动动物目标数（参照蜜蜂），
  避免挤占猪羊配额。
- 实体不入库（维持现状）；重进世界按同种子重建，报价仍确定性。

### 4.3 行为（一级）

`src/ai/behaviors/villager.json` + 新增两个节点：

| 节点                  | 作用                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------- |
| `VillageWander`（新） | 限村界徘徊：目标点取村内哈希派生格，遇界内障碍/悬崖调头（复用 `Wander` 骨架 + 边界约束） |
| `GoHome`（新）        | 夜间走向指定「家」（生成时写入 blackboard 的屋门坐标）；无家可回则退化为村内徘徊         |

行为树形态：

```
selector
├── sequence night      : condition DaylightLt(0.35) → GoHome
├── sequence playerNear : condition DistanceLt(player, 5) → LookAt(player)
└── action              : VillageWander
```

- 「注视玩家」用现成 `LookAt`；「被击逃跑」用现成 `FleeFrom`（挂在 `entity:hurt`
  后由行为树条件触发，或在 selector 顶部加受击序列）。
- 村民 AI 计入 `AIService` 现有 2ms/帧预算；村民主体不止一个时按分量 tick。

---

## 5. 交易系统

### 5.1 数据（纯配置，便于 Vitest）

```ts
// src/core/tuning.ts
export interface TradeOffer {
  id: string;
  profession?: string; // 预留键，本批统一 'any'
  give: { mat: MaterialId; count: number }; // 玩家付出
  get: { mat: MaterialId; count: number }; // 玩家获得
  jitter?: number; // 价格浮动幅度（0 表示固定）
}
export const TRADES: readonly TradeOffer[] = [
  /* 见 §5.2 */
];
```

- **绿宝石为主**：多数条目 `give.mat = 'item:emerald'` 或 `get.mat = 'item:emerald'`。
- **混排以物易物**：少数条目双方都是普通材料（如「6 小麦 ↔ 1 皮革」）。
- 价格浮动必须确定性：`finalCount = base ± hash(seed, entityId, offerId) % jitter`，
  禁止随机。

### 5.2 报价表（示例，Phase 1 定稿）

| 类型     | 玩家给              | 玩家得      |
| -------- | ------------------- | ----------- |
| 货币     | 小麦 ×18            | 绿宝石 ×1   |
| 货币     | 生牛肉 / 生猪排 ×10 | 绿宝石 ×1   |
| 货币     | 绿宝石 ×1           | 苹果 ×6     |
| 货币     | 绿宝石 ×1           | 蜂巢 ×4     |
| 货币     | 绿宝石 ×2           | 铁锭 ×1     |
| 以物易物 | 线 ×8               | 羽毛 ×4     |
| 以物易物 | 甜浆果 ×12          | 小麦种子 ×6 |

每个村民抽取 **4~6 条**（哈希确定性），条目池按 `profession` 过滤（本批全池）。

### 5.3 面板与事件

- UI：`src/ui/trade.ts` 的 `TradePanel`，完全复刻营火/熔炉范式
  （面板类 + `CraftingHost` + `xxx:open` 事件），不直接碰 `SurvivalState`；
  结算逻辑抽成纯函数 `settleTrade()`（不足时全额回滚，绝不吞材料）。
- 交互入口：`player.useSelected()` 中 `tryFeedEntity()` 之后新增 `tryTrade()`——
  准星命中 `type.village` 且村庄开关开启即发 `trade:open`；空手 / 持物均可，
  不消耗手上物品直到成交（优先于放置方块，避免对着村民误放）。
- 事件契约：
  - `trade:open { entityId, kind }`（kind = `'villager' | 'trader'`）；
  - `trade:deal { entityId, kind, offerId, give, get }`（每次成交一条）；
  - `trade:close { entityId }`。
- **报价 key 必须稳定**：报价由 `villagerOffers(seed, key)` / `traderOffers(seed, key)`
  按 key 抽取，而 key 绝不能用运行期 `entity.id`（实体增删会漂移，重进世界 /
  联机两端会看到不同价格）。村民走 `villagerOfferKey(seed, gx, gz, index)`
  （村庄候选格 + 村内序号），商人走 `traderOfferKey(seed, serial)`（到访窗口序号）。
- 关闭面板不产生任何副作用（无持久状态）；Esc / ✕ 都收敛到 `closeTrade()`。

### 5.4 经济平衡

- 绿宝石来源：高山脉 `emerald_ore`（稀有）+ 村民回收农作物 → 形成正循环。
- 报价定价 Phase 1 用 `FOOD_VALUES` / 材料稀缺度粗标定，避免刷绿宝石失衡；
  不设无限膨胀机制。

---

## 6. 流浪商人

实现形态（与实际代码一致）：

- 类型 `trader`：模型 `buildTrader()`（深紫袍 + 兜帽 + 眼罩 + 金腰带 + 斜挎肩带，
  手臂自然下垂），**不做随从羊驼**；同为 `village` 成员（不占普通种群配额、
  受惊逃跑、可交易），但不绑村、不参与 `maintainVillagers` 的村内容量。
- 刷新（`src/core/trader.ts` + `EntityManager.maintainTraders()`）：
  **窗口制**——`slot = floor(world.playTime / TRADER.cooldown)`，窗口是否出现与落点
  都由 `(seed, slot)` 哈希决定；存在期 `TRADER.lifetime`（420s）到点自行离开。
  计时基准是 `world.playTime`（累计游玩秒，暂停 / 菜单不流失），不用 `Date.now`，因此重进世界 /
  联机两端看到同一位商人，报价也不漂移。
- 参数（`TRADER`）：`checkInterval 20` / `cooldown 600` / `lifetime 420` /
  `spawnMin 28` / `spawnMax 40` / `radius 8` / `offers 4` / `chance 0.55` / `max 1`。
- 报价：独立小表 `TRADER_TRADES`（8 条，一律收绿宝石，偏向别处难稳定获取的货），
  确定性抽取 + 价格浮动（同 §5）。
- 行为：`traderBehavior`（单一 `VillageWander`，活动半径取 `TRADER.radius`，
  黑板 `home` 写在生成落点），无战斗、不夜归。
- 生成互斥：同一时刻最多 `TRADER.max` 位（默认 1），与村民共享村庄开关。

---

## 7. 方块与 id 提案

内置方块余量充足（当前最大 id **200**，硬上限 255；插件占 22，剩余预算 55）。
**优先零新增方案**，把新方块列为可选增强，Phase 1 评审核定：

| 提案                 | 用途              | 替代方案                       |
| -------------------- | ----------------- | ------------------------------ |
| `fence`（201，细盒） | 路灯杆 / 农田围栏 | 用既有窄盒（蜡烛形）或木棍堆叠 |
| `farmland`（202）    | 农田可耕作视觉    | 用土径 / 木板「示意田」        |

若两者都做，占用 201~202，仍需同步：atlas 纹理、mesher 形状、
`test:terrain-system` id 断言、`docs/TESTING.md`。

---

## 8. 数据结构与扩展位预留

- `EntityType.profession?: string`（本批 `'none'`）。
- `TradeOffer.profession?: string`（本批 `'any'`，未来按职业分组过滤）。
- 村民生成时把 `home` 坐标写入 blackboard（`GoHome` 消费）。
- 不在世界编辑流 / 存档中记录任何村民 / 商人的状态（会话级）；两者的报价 key
  都能由 `seed + 归属 / 到访序号` 复算，重进世界与联机两端自然一致。

---

## 9. 事件契约（GameEvents 追加）

| 事件          | 载荷                                                                     | 用途                            |
| ------------- | ------------------------------------------------------------------------ | ------------------------------- |
| `trade:open`  | `{ entityId: number; kind: 'villager' \| 'trader' }`                     | 打开交易面板（kind 决定报价表） |
| `trade:close` | `{ entityId: number }`                                                   | 关闭面板                        |
| `trade:deal`  | `{ entityId, kind, offerId, give: { mat, count }, get: { mat, count } }` | 成交统计 / 音效                 |

复用既有：`entity:spawn` / `entity:despawn` / `entity:hurt` / `inventory:change`。

---

## 10. 测试策略

| 层     | 入口                                                                  | 内容                                                                                    |
| ------ | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 地形   | `test:terrain-system`（扩展）                                         | `village` 模板存在、CELL/CHANCE/SALT 表、id 预算、固定 seed 布局回归、跨区块接缝一致    |
| 纯逻辑 | 新 `test/village.test.ts`                                             | `villageLayout` 确定性（同 seed 同布局）、报价抽取确定性、价格浮动确定性、容量/清退规则 |
| 实体   | 新 `test/villager.test.ts` / `test/trader.test.ts`（参照 `test:bee`） | 模型构建、生成绑定、行为树 tick、村民/商人上限、限时到访                                |
| UI     | 新 `test/trade.test.ts`（jsdom + FakeHost）                           | 结算回滚、报价 key 稳定、面板开合与成交扣发                                             |
| 全量   | `npm run verify`                                                      | 100% PASS 才允许合并                                                                    |

---

## 11. 性能与移动端

- 村庄簇写方块量上升 → 关注 structure 阶段耗时；必要时对 `village` 生成加节流。
- 村民 AI 走既有 2ms 预算；交易面板为静态 DOM，开销可忽略。
- 移动端复测：首屏驻留、帧预算、村庄生成卡顿（对齐寒潮批次的移动端守卫经验）。

---

## 12. 风险与红线

1. **确定性红线**：布局 / 报价 / 刷新一律走 `hash`，禁 `Math.random`。
2. **老存档兼容**：结构只在未生成区块生效；CHANGELOG 注明「新村庄仅出现在
   新世界 / 新生成区域」。已生成村庄孤屋不会被改写。
3. **方块 id 只追加**：若启用 201~202，同步全部断言与文档（AGENTS.md 硬规则 2）。
4. **单 PR 体量**：内容偏大 → 内部按 Phase 分 commit、每 Phase 自查测试，
   PR 描述汇总验收矩阵；必要时与维护者确认拆分。
5. **设置开关**：建议加 `villageContent`（默认开）作为整体降级开关，
   便于线上问题快速回退（对齐 `fireSpread` 先例）。

---

## 13. 验收

- 固定 seed 下：村庄成簇出现、中心设施完整、无跨区块错位。
- 村民只在村内 / 村附近自然出现，交易可完成且货币扣发正确。
- 流浪商人限时出现 / 离开，报价稳定。
- `npm run verify` 全绿；移动端首屏与帧预算不劣化。
