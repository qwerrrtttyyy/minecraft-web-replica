# 实体 AI 全面升级 · 设计规格

> 状态：设计已定稿，待实现（阶段 C）
> 日期：2026-12-06
> 目标版本：`1.6.10-alpha.1`（内容更新代号 **心智觉醒**）
> 关联仓库：`qwerrrtttyyy/minecraft-web-replica`（基线 commit `ec4d15e`「feat: 热带风光 1.7.0-alpha.1 (#81)」）
> 配套实施计划：[../plans/2026-12-06-entity-ai-overhaul.md](../plans/2026-12-06-entity-ai-overhaul.md)
> 配套任务卡：`docs/agent/tasks/AI00.yaml` ~ `AI09.yaml`

---

## 1. 目标与非目标

### 1.1 目标

把 `src/ai/` 从「能跑通的行为树骨架」升级为**有感知、有记忆、有寻路、有目标、有难度**的实体智能层，
并让这批能力变成可玩的游戏内容（生物会找食物、会躲阴凉、会记仇、会绕后、骷髅会射箭）。

四个强化面（本次内容更新的承诺范围）：

| 面             | 承诺                                                                        |
| -------------- | --------------------------------------------------------------------------- |
| 感知与视野     | FOV 扇形判定、DDA 精确遮挡、听觉声源、邻近实体注入、危险评估                |
| 寻路与移动     | A* 体素寻路、绕墙、跨 1 格高差（跳跃意图）、卡住重规划、群体避让            |
| 生物目标与行为 | 效用目标选择（觅食 / 避险 / 战斗 / 回家 / 搜索 / 游荡）、昼夜节律、威胁记忆 |
| 战斗与难度     | 目标选择权重、攻击前摇、远程单位（骷髅射箭）、白天躲避、四档难度            |

### 1.2 非目标（本批次明确不做）

- **不新增方块 id**：内置上限保持 255，mod 分配器起点保持 256（硬规则 2）。
- **不新增纹理 tile**：0 新 painter，图集零风险。
- **不新增存档字段**：难度走全局设置（localStorage）+ 存档 `settings` 同步，沿用现有机制。
- **不引入新运行时依赖**：仍只有 three.js；AI 层不 import three / World / DOM（沿用现有 `src/ai/Node.ts` 契约）。
- **不改渲染管线**：本批次不碰 mesh / atlas / shader。
- **不动确定性硬规则的例外区**：`entity.ts` 里游荡 / 生成坐标的历史 `Math.random()` 属既有技术债，本批次**不改**（见 RUNBOOK「内容体系与确定性」）。

---

## 2. 现状取证

以下 12 条全部在基线代码中逐条核实（文件:行号可直接复核），构成本次升级的问题清单。

| #   | 问题                                 | 证据                                                                                                                                                                                | 影响                                                                                  |
| --- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| P1  | 感知对象每 tick 重建，且不含实体列表 | `src/ai/conditions.ts:14`、`:95`、`:165` 各自 `new Perception(ctx.world)`                                                                                                           | 每实体每帧一次对象分配；感知永远只有「世界」没有「邻居」                              |
| P2  | `Perception` 的实体列表恒空          | `src/ai/Perception.ts:20` 默认 `= []`，`AIService` 从不注入                                                                                                                         | `getNearby()`（`Perception.ts:27`）恒返回空数组 → 群体感知 / 避让 / 协同没有数据源    |
| P3  | 逃跑动作不产生移动                   | `src/ai/actions.ts:71` `FleeFrom.tick` 只返回状态，不写 `moving/moveYaw/moveSpeed`；而 `src/entity/entity.ts:335` 的兜底漫步要求 `!this.aiComponent`                                | 带 AI 组件的生物「逃跑」＝原地不动；村民逃跑靠 `entity.ts` 的硬编码 `fleeTimer` 兜底  |
| P4  | 每帧重掷同一个随机数                 | `src/ai/AIService.ts:78` 每 tick 新建 `mulberry32(hashSeed(...))` 并只取首值                                                                                                        | `Wander`（`actions.ts:136`）每轮 `rng('wanderYaw')` 恒定 → 游荡方向固化、走停节奏失真 |
| P5  | AI 预算超时＝当帧丢弃                | `src/ai/AIService.ts:72` 超预算直接 `break`；且用 `Date.now()`（毫秒精度）                                                                                                          | 一旦超预算，本帧后续实体**完全不 tick**（敌对与被动生物顺序敏感）；预算不可控到亚毫秒 |
| P6  | 追击是直线、无路径                   | `src/ai/actions.ts:31` `ChasePlayer` 只写 `moveYaw`；`Perception.canReach` 只做可达性判定，从不产出路径                                                                             | 敌对生物遇墙即卡死；「能到达」判定被闲置                                              |
| P7  | 视觉无 FOV、无记忆                   | `src/ai/conditions.ts:7` `CanSeePlayer` 走 `Perception.canSee` 的 0.5 步长线性采样                                                                                                  | 360° 全向可见；薄墙可能漏检；看不到就立刻忘记                                         |
| P8  | 敌对生物隔墙锁定玩家                 | `src/ai/behaviors/zombie.json` / `skeleton.json` 只用 `DistanceLt 26`，不用 `CanSeePlayer`                                                                                          | 26 格外隔墙追击，无爬墙 / 绕路 / 记忆搜索                                             |
| P9  | 骷髅用近战行为                       | `src/ai/behaviors/skeleton.json` 复制僵尸的 `ChasePlayer + AttackPlayer`；而箭矢系统已存在（`src/entity/projectile.ts:45` `ArrowManager.shoot`、`src/core/tuning.ts:360` `RANGED`） | 远程单位近战贴脸，`RANGED` 配置大半闲置                                               |
| P10 | 白天敌对生物仍然贴脸                 | `src/entity/entity.ts:276` 白天灼烧存在，但 `zombie.json` 白天照追                                                                                                                  | 僵尸在阳光下烧着血追玩家，没有「躲阴凉」行为                                          |
| P11 | 没有难度概念                         | `src/core/options.ts` 无 difficulty；`src/core/tuning.ts:12` `POPULATION` 固定 `targetDay 6 / targetNight 9 / hostileCap 4 / cap 24`                                                | 刷怪量、感知半径、伤害倍率无法随难度变化                                              |
| P12 | 记忆无过期机制                       | `src/ai/Blackboard.ts:2` 只有 `get/set/has/del/clear`                                                                                                                               | 威胁、目标一旦写入永不衰减，「记仇」与「忘记」都无法表达                              |

补充观察（非缺陷，但影响设计选择）：

- 实体层已经具备 AI 意图消费通道（`src/entity/entity.ts:283` 起读黑板 `moving / moveSpeed / moveYaw / flyTargetY / wantAttack`），
  **AI 只出意图、物理归实体**的边界可以直接沿用，不必重构。
- `AIService.attach / detach` 生命周期完整（`src/ai/AIService.ts:33` / `:43`），实体生成 / 消亡的挂载点无需改动。
- 13 种生物行为目前一半在 `src/ai/behaviors.ts`（TS 常量）、一半在 `src/ai/behaviors/*.json`（4 个 JSON），数据源不统一。

---

## 3. 架构总览

```text
┌ 感知层  Perception v2 ───────────────────────────────────────────┐
│ 视觉(FOV + DDA 遮挡) / 听觉(声源) / 邻近实体 / 危险评估          │
│ 产出：SensorSnapshot（纯数据，无 three / DOM）                   │
└───────────────┬────────────────────────────────────────────────┘
                ▼
┌ 记忆层  Memory ────────────────────────────────────────────────┐
│ 威胁记忆(最后已知位置) / 兴趣点(食物·家·花) / 受击来源            │
│ 产出：带 TTL 与置信度衰减的条目；不写入存档                      │
└───────────────┬────────────────────────────────────────────────┘
                ▼
┌ 目标层  Goals ─────────────────────────────────────────────────┐
│ 效用打分：觅食 / 避险 / 战斗 / 搜索 / 回家 / 休憩 / 社交 / 游荡   │
│ 迟滞防抖：新目标分需超当前目标 1.15× 才切换                     │
└───────────────┬────────────────────────────────────────────────┘
                ▼
┌ 执行层  BehaviorTree v2（数据驱动 JSON，v1 向后兼容）───────────┐
│ 条件节点扩库 + 动作节点扩库 + GoalSelector 复合节点              │
│ 产出：黑板意图（moving / moveSpeed / moveYaw / jumpRequested …） │
└───────────────┬────────────────────────────────────────────────┘
                ▼
┌ 运动层  Locomotion ────────────────────────────────────────────┐
│ A* 路径跟随 / 跳跃意图 / 卡住检测 → 重规划 / 群体分离力          │
└───────────────┬────────────────────────────────────────────────┘
                ▼
┌ 实体层  entity.ts（既有消费通道，只扩 1 个 jumpRequested）──────┐
└─────────────────────────────────────────────────────────────────┘
```

**边界铁律**

1. 感知 / 记忆 / 目标 / 寻路四层**只依赖纯数据接口**（`WorldView`、`EntityLike`、`TickContext`），不 import three / World / DOM——
   与现有 `src/ai/Node.ts` 的 `TickContext` 契约一致，也满足硬规则 6（数据 / 渲染解耦）。
2. AI **只产出意图**，不直接改世界实体、不改物理、不操作 three 对象。
   远程攻击同理：AI 写 `shootRequest`（方向 + 伤害），由实体层转成 `ArrowManager.shoot`（该方法签名收 `THREE.Vector3`，three 依赖留在上层）。
3. 实体层只允许**新增消费字段**（`jumpRequested`），不改既有黑板字段语义，保证旧行为树仍可跑。

---

## 4. 分层详细设计

### 4.1 感知层：Perception v2

**文件**：`src/ai/Perception.ts`（扩写）、新增 `src/ai/sensors.ts`（声源与快照类型）

```ts
/** 感知快照：纯数据，可直接进黑板 / 存档外缓存。 */
export interface SensorSnapshot {
  vision: {
    visible: boolean; // 是否真的看得见（含 FOV 与遮挡）
    inFov: boolean; // 是否在视野扇形内（即使被挡）
    blocked: boolean; // 是否被方块遮挡
    distance: number;
  };
  hearing: { heard: boolean; loudness: number; distance: number };
  nearby: NearbyEntity[]; // 半径内其他实体（含类型与距离）
  hazard: {
    inWater: boolean;
    underSky: boolean;
    darkness: number; // 0（正午）~1（深夜）
    lavaNear: boolean;
    fallRisk: number; // 0~1
  };
}
```

规则：

- **FOV**：水平默认 120°、垂直 90°（`src/core/tuning.ts` 新增 `AI_PERCEPTION` 数值中心）；可按生物类型覆盖（蜘蛛 360°、村民 90°）。
- **遮挡**：由 0.5 步长线性采样改为 **DDA 体素步进**（只检查方块中心所在格），消除薄墙漏检。
- **听觉**：新增 `SoundCue { x, y, z, loudness }`。声源由玩家行为产生（挖掘 / 攻击 / 奔跑 / 爆炸 / 开门），
  进入 `loudness` 半径被感知。敌对生物听觉半径 > 视觉半径（沿用 MC 传统）。
- **邻近实体**：由 `AIService` 注入 `EntitySnapshotProvider`，**每 4 tick 刷新一次**（不是每帧），
  避免 O(N²) 全实体遍历；刷新频率可配。
- **危险评估**：岩浆 / 火 / 深水 / 坠落边缘 / 黑暗，供避险目标使用。
- **零分配约束**：`SensorSnapshot` 每 tick 复用同一对象（就地覆写字段），不产生新数组。

### 4.2 记忆层：Memory

**文件**：新增 `src/ai/memory.ts`

```ts
export type MemoryKind = 'threat' | 'interest' | 'damage';
export interface MemoryEntry {
  kind: MemoryKind;
  key: string; // 如 'player' / 'grass' / 'home'
  pos: { x: number; y: number; z: number };
  confidence: number; // 1 → 0 线性衰减
  ttl: number; // 剩余秒数
  stamp: number; // 游戏内时间戳
}
```

- `remember(kind, key, pos, ttl)` / `recall(kind, key)` / `forget` / `tick(dt)`。
- 置信度按 `confidence -= dt / ttl` 线性衰减；`ttl` 归零即移除。
- 「失去目标」的标准流程：视觉丢失 → 记忆仍在 → 去**最后已知位置**搜索 → 记忆过期 → 放弃并回到游荡。
- **不写入存档**：沿用「黑板读档重置」的既有约定；读档后记忆重建（玩家位置本身即新情报）。
- 记忆条目**可被插件读取**（走 `CraftAPI` 只读快照），便于外部内容（例如 mod 生物）复用。

### 4.3 目标层：Goals

**文件**：新增 `src/ai/goals.ts`

```ts
export type GoalKind =
  | 'forage'
  | 'eat'
  | 'flee'
  | 'attack'
  | 'search'
  | 'home'
  | 'sleep'
  | 'social'
  | 'wander'
  | 'custom';

export interface Goal {
  kind: GoalKind;
  score: number;
  target?: { x: number; y: number; z: number };
  ttl: number;
}
```

- **效用打分**：`score = base(kind) × weight(mobType, difficulty) × context`。
  `context` 来自感知与记忆（血量、威胁距离、饥饿度、昼夜、危险）。
- **迟滞防抖**：新目标分数需 > 当前目标 × 1.15 才切换，避免两个分数接近的目标来回抖动。
- **重算频率**：每 4 tick（与感知刷新同频）重算一次；紧急目标（被击中、濒死）立即重算。
- **目标 → 行为树**：每个 `GoalKind` 对应一棵子树，由新增复合节点 `GoalSelector` 驱动；
  子树在行为树 JSON 中以 `goal: '<kind>'` 分组声明。

### 4.4 寻路与运动：Locomotion

**文件**：新增 `src/ai/pathfind.ts`（A*）、`src/ai/locomotion.ts`（意图与跟随）

- **A***：8 邻域；高度差 ≤ 1 视为可跨越（对应 MC 的自动上 1 格）；落差 > 3 视为不可通行；
  展开上限 `maxExpansions`（默认 512），超限返回失败并退化为直冲（保持旧行为，不卡死）。
- **路径平滑**：去掉共线点；每 tick 消费路径首点，写 `moveYaw / moveSpeed`；进入节点半径取下一节点。
- **跳跃意图**：下一步需上升 1 格 → 黑板写 `jumpRequested = true`；实体层新增消费（仅在 `onGround` 时给向上速度）。
- **卡住检测**：连续 `stuckTicks`（默认 12）实际位移 < 0.05 格 → 判定路径失效 → 重规划（每秒上限 `replanBudget` 次）。
- **群体避让**：近邻同向的实体之间施加分离力（横向偏移），避免叠在一格。
- **路径缓存**：按 (起点格, 目标格) 缓存短 TTL 结果，避免一群僵尸重复求同一条路。

### 4.5 战斗与难度

**文件**：`src/ai/actions.ts`（扩）、`src/ai/behaviors.ts`（重写）、新增 `src/ai/targeting.ts`

- **目标选择**：`score = w_dist × (1 - d/maxD) + w_hp × (1 - hp/maxHp) + w_visible × visibleBonus`，
  只在**当前可见**的威胁中选；记忆中的位置用于搜索而非直接攻击。
- **攻击前摇**：`AttackPlayer` 增加 `windup`（默认 0.25s）与 `critChance`（难度相关）；前摇期间攻击者不动，可被反击。
- **远程单位**：新增 `ShootArrow` 动作——AI 只写 `shootRequest{ dirX, dirY, dirZ, damage }`，
  实体层转 `ArrowManager.shoot`。骷髅行为改为「保持 4~12 格 + 需要视线 + 射箭」，不再近战贴脸。
- **白天行为**：敌对生物在 `daylight > 0.7` 时停止追击，改为 `SeekShade`（找头顶有遮蔽的格）；已在灼烧的个体优先 `Flee`。
- **群体协同**：同类敌对生物 ≥ 2 且同时追击时，其中一只切换为 `flank`（绕侧后接近），其余正面牵制。
- **难度**：新增 `src/core/tuning.ts` 的 `AI_DIFFICULTY` 数值中心：

```ts
export const AI_DIFFICULTY = {
  peaceful: { vision: 0, hearing: 0, damage: 0, spawnCap: 0, memoryTtl: 0, attackCooldown: 1 },
  easy: { vision: 12, hearing: 10, damage: 0.8, spawnCap: 6, memoryTtl: 8, attackCooldown: 1.1 },
  normal: { vision: 16, hearing: 14, damage: 1.0, spawnCap: 9, memoryTtl: 12, attackCooldown: 1 },
  hard: { vision: 22, hearing: 20, damage: 1.25, spawnCap: 14, memoryTtl: 18, attackCooldown: 0.9 },
} as const;
```

- 难度入口：`src/core/options.ts` 新增 `difficulty`（默认 `normal`），设置页加一行；
  与游戏模式联动：**创造 / 旁观模式不生成敌对生物**（行为层同时停止索敌）。
- 刷怪量联动：`POPULATION` 的 `targetNight / hostileCap` 按 `spawnCap` 缩放（和平难度 = 0）。

### 4.6 行为树 v2

- **schema 版本**：行为树 JSON 增加 `schemaVersion: 2` 与 `goal` 分组；`BehaviorTree.fromJSON` 同时接受 v1（旧 JSON 继续可编译，向后兼容，mod 不破）。
- **新增条件节点**：`CanSeeTarget`、`HasMemory`、`MemoryFresh`、`GoalIs`、`InFov`、`NearbyCount`、`HazardNearby`、`IsShaded`。
- **新增动作节点**：`MoveTo`（寻路）、`SearchLastKnown`、`SeekShade`、`EatGrass`、`ShootArrow`、`Graze`（被动生物吃草）、`Idle`。
- **新增复合节点**：`GoalSelector`（按效用选目标子树）。
- **插件可扩展**：`AIService.registerNode(name, ctor)` 暴露节点注册表（现有 `src/ai/registry.ts` 已支持，缺对外入口）。
- **行为统一数据源**：全部生物的行为都迁移到 `src/ai/behaviors/*.json`，`src/ai/behaviors.ts` 只保留参数化工厂（如 `fishBehavior(speed)`）。
  JSON 采用 schemaVersion 2 双形态：`root` 是 v1 行为树（逐字保留既有配置，作为 goalSelector 的 fallback），
  `goals` 是与 `root` 平级的目标分组 —— 目标层写黑板 `goal` 选分支，没写目标时行为与升级前一致。

---

## 5. 数据契约（新增文件与导出）

| 文件                         | 导出                                                     | 说明                         |
| ---------------------------- | -------------------------------------------------------- | ---------------------------- |
| `src/ai/sensors.ts`          | `SensorSnapshot`、`NearbyEntity`、`SoundCue`、`SoundBus` | 感知快照与声源总线（纯数据） |
| `src/ai/memory.ts`           | `Memory`、`MemoryEntry`、`MemoryKind`                    | 记忆与衰减                   |
| `src/ai/goals.ts`            | `Goal`、`GoalKind`、`GoalSelector`、`scoreGoals`         | 效用目标选择                 |
| `src/ai/pathfind.ts`         | `findPath`、`PathNode`、`PathResult`                     | A* 寻路                      |
| `src/ai/locomotion.ts`       | `Locomotion`、`followPath`                               | 路径跟随与卡住检测           |
| `src/ai/targeting.ts`        | `pickTarget`、`TargetScore`                              | 战斗目标选择                 |
| `src/ai/Perception.ts`（扩） | `Perception`、`canSee`、`hear`、`sense`                  | 感知 v2                      |

`src/core/tuning.ts` 新增两个数值中心：`AI_PERCEPTION`（FOV / 听觉 / 危险阈值）、`AI_DIFFICULTY`（四档难度系数）。
`src/core/options.ts` 新增 `difficulty` 字段。

---

## 6. 兼容性与存档

| 面             | 结论                                                                                                     |
| -------------- | -------------------------------------------------------------------------------------------------------- |
| 存档格式       | **不变**。难度属全局设置（localStorage），沿用现有 `options` 机制并同步进存档 `settings` 字段            |
| 旧存档继续游戏 | 可继续。实体行为变聪明，但世界 / 方块 / 背包 / 进度不受影响                                              |
| 方块 id        | 不变（内置 ≤255，mod 起点 256）                                                                          |
| 纹理           | 不变（0 新 tile）                                                                                        |
| 旧行为树 JSON  | v1 继续可编译（`fromJSON` 双 schema）                                                                    |
| mod 兼容       | mod 若自建行为树，v1 语义保持；新增节点均为可选                                                          |
| 确定性         | AI 随机全部走 `mulberry32(hash(worldSeed, entityId, label))` 的**持久流**（修 P4），不新增 `Math.random` |

---

## 7. 性能预算

- AI 总预算维持 **2ms / 帧**（`src/ai/AIService.ts:13`），但实现改为**优先级调度 + 轮转续跑**：
  敌对 > 被动 > 装饰生物；超预算时本帧只跳过低优先级实体，**下一帧从断点继续**（修 P5，不再当帧丢弃）。
- 感知刷新降频到每 4 tick；邻近实体快照复用，避免每帧 O(N²)。
- 寻路加 `maxExpansions` 上限 + 结果缓存，A* 单次展开成本有界。
- 新增性能守卫：`test:ai:perf`（同屏 30 只敌对生物，AI 帧成本 ≤ 2ms，最小值取 min-of-5）。
- 目标：本次升级后 AI 总帧成本相对基线**不得上升超过 20%**（同 seed 同场景对照）。

---

## 8. 测试策略

| 测试文件                     | 覆盖                                                               | 预估组数 |
| ---------------------------- | ------------------------------------------------------------------ | -------- |
| `test/ai-perception.test.ts` | FOV 边界 / DDA 遮挡 / 听觉半径 / 危险评估 / 邻近实体注入           | ~34      |
| `test/ai-memory.test.ts`     | TTL / 置信度衰减 / 过期清理 / 威胁与兴趣点分离                     | ~20      |
| `test/ai-pathfind.test.ts`   | 绕墙 / 跨 1 格高差 / 不可达 / 展开上限 / 平滑 / 卡住重规划         | ~30      |
| `test/ai-goals.test.ts`      | 效用选择 / 迟滞防抖 / 紧急目标抢占 / 记忆驱动目标                  | ~22      |
| `test/ai-combat.test.ts`     | 目标权重 / 前摇冷却 / 远程射击意图 / 白天躲避 / 难度系数           | ~28      |
| `test/ai-tree-v2.test.ts`    | v2 schema 编译 / v1 向后兼容 / GoalSelector / 插件注册节点         | ~18      |
| `test/ai-perf.test.ts`       | AI 帧预算守卫（30 实体 ≤ 2ms）                                     | ~6       |
| `test/ai.test.ts`（既有）    | **53 项语义保持**；仅在修复 P3/P4/P5 时同步断言并在 CHANGELOG 说明 | 53       |

合计新增 ~158 项，既有 53 项保持。全部挂入 `verify` / `verify:node` 链，并登记进 `scripts/test-suites.mjs`。

---

## 9. 风险与回退

| 风险                             | 概率 | 影响 | 缓解                                                                     | 回退                   |
| -------------------------------- | ---- | ---- | ------------------------------------------------------------------------ | ---------------------- |
| 寻路开销拖慢帧                   | 中   | 中   | `maxExpansions` 上限 + 缓存 + 性能守卫                                   | AI03 单独 revert       |
| 行为树 JSON 破坏既有配置         | 低   | 高   | v1 双 schema 兼容 + 旧 JSON 冒烟                                         | AI07 单独 revert       |
| 难度设置引入存档迁移问题         | 低   | 高   | 难度只进 `settings`，不新增存档字段                                      | AI06 单独 revert       |
| 实体层被 AI 越权修改             | 中   | 高   | 任务卡 `deny: src/entity/entity.ts` 除 `jumpRequested` 一处；AI 只出意图 | 硬规则「AI 只出意图」  |
| 新旧 AI 行为差异过大（体感突变） | 中   | 中   | 难度默认 `normal` 即旧手感附近；提供 `easy`                              | 数值中心调参，不改结构 |
| 性能回退未被发现                 | 低   | 高   | `test:ai:perf` 进 verify 链                                              | 守卫失败即红           |

**分批回退粒度**：AI01~AI09 每张卡一个独立提交、建议一个独立 `feat/ai-*` 分支，任意一层可单独 revert。

---

## 10. 决策记录

| #   | 决策                | 选择                                                  | 理由                                                                 |
| --- | ------------------- | ----------------------------------------------------- | -------------------------------------------------------------------- |
| D1  | AI 层是否引入 three | 否                                                    | 沿用 `TickContext` 纯数据契约与硬规则 6；测试可脱离浏览器            |
| D2  | 远程攻击怎么落地    | AI 只写 `shootRequest`，实体层转 `ArrowManager.shoot` | `ArrowManager.shoot` 收 `THREE.Vector3`，three 依赖必须留在上层      |
| D3  | 感知刷新频率        | 每 4 tick                                             | 平衡感知新鲜度与 O(N²) 开销                                          |
| D4  | 寻路算法            | A* 8 邻域 + 高度差 ≤ 1                                | 体素世界经典做法，实现可控、可测                                     |
| D5  | 难度来源            | 全局设置而非存档字段                                  | 避免存档迁移，沿用 `options` 机制（本地存储 + 存档 `settings` 同步） |
| D6  | 随机数              | 每实体每 label 一条**持久流**                         | 同时修 P4 的「每帧同值」缺陷与确定性要求                             |
| D7  | 兼容策略            | 行为树 v1/v2 双 schema                                | 不破坏既有行为配置与潜在 mod                                         |
| D8  | 方块 / 纹理         | 0 新增                                                | 把风险集中在 AI 逻辑层，便于回退                                     |
| D9  | 版本号              | `1.6.10-alpha.1`（RELEASE 仍 `v1`）                   | 内容面与行为面同时大改，小版本号无法承载                             |
| D10 | 记忆是否入档        | 不入档                                                | 沿用「黑板读档重置」约定，读档后记忆自然重建                         |

---

## 11. 验收标准

**功能**

1. 敌对生物能绕过墙体接近玩家，遇 1 格高差会跳跃，不再直线卡墙。
2. 玩家躲到视线外后，敌对生物会前往**最后已知位置**搜索，记忆过期后放弃。
3. 骷髅保持距离射箭（不再近战贴脸），苦力怕 / 蜘蛛 / 僵尸行为各自差异化。
4. 白天敌对生物停止追击并寻找阴凉处。
5. 猪羊会低头吃草（产生可观察的觅食行为），并在入夜后回到栖息点。
6. 四档难度在感知半径、伤害倍率、刷怪量三项上产生可测差异。

**工程**

7. `npm run verify` 全绿；新增测试组全部进入 `verify` / `verify:node` 与 CI 阶段（`npm run check:ci` 绿）。
8. `npm run check:tasks` 绿；`docs/agent/validate.py` 的新关键词从阶段 A 收紧为**真实符号检查**。
9. AI 帧成本守卫通过（30 实体 ≤ 2ms），相对基线上升 ≤ 20%。
10. 版本三处同 commit 同步（`src/core/version.ts` / `package.json` / README），`npm run check:version` 绿。
11. CHANGELOG 新增 `[1.6.10-alpha.1] 心智觉醒` 章节；AGENTS / ARCHITECTURE / TESTING 同步。

**不做**

12. 不新增方块 id、不新增纹理 tile、不新增存档字段、不新增运行时依赖。
