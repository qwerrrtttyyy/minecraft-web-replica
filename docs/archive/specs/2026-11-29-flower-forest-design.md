# 花之森林（flower_forest）内容更新 · 设计文档

> **归档件 · 历史设计规格**
> 状态：已实现或已被后续规格取代，仅作沿革参考。
> 现行规格见 [docs/specs/](../../specs/)、[docs/README.md](../../README.md) 与 [CHANGELOG.md](../../../CHANGELOG.md)。
> 本件引用的脚本名与数值反映编写当时，可能已随 #54 快照迁移等内容更新变化。

日期：2026-11-29
状态：待审批（brainstorming + grilling 收敛结果）
适用项目：`minecraft-web-replica` / `minecraft-ts`
工作树：`/root/.local/share/opencode/worktree/147627/flower-forest`（分支 `feat/flower-forest`，从 `main@1914959` 切出）

## 1. 意图与为什么

用户要补齐原版 Minecraft 中尚未移植的群系，一次只做一个但"做精"。本次先做**花之森林（flower_forest）**：
玩家进入该群系时，从地形轮廓（成片起伏的花丘）、色彩密度（多彩花海）到可采集物（专属簇花）
都能一眼认出，视觉美感是本群系的主要价值。

这是一项**内容更新**：允许新增 1 个方块 id 与 1 张程序化纹理，允许对地形做局部抬升；
但**不改气候判定契约、不新增生成阶段、不推进版本号**。

## 2. 目标 / 非目标 / 反目标

### 目标

- 第 19 个群系 `flower_forest` 可生成、可达，地形上是成片隆起的**花丘**，一眼可辨。
- 密集多彩花床：复用现有 20+ 种花卉，配一套专属的花床配色与密度规则。
- 1 个专属可采集方块 `bloom_cluster`（簇花，id 181）：一个 tile 上画 3–5 朵不同色小花，
  轮廓与单朵花明显不同；破坏掉落自身。下游合成/染料链路**留待后续**。
- 旧 18 个群系的气候谓词文本与相对顺序一字不改；旧方块 id / 纹理索引全部不变。
- 完整测试闭环：群系可达性、级联契约、花丘确定性与边界、方块/纹理计数、快照与浏览器实景。
- CHANGELOG / README / 测试矩阵文档同步；**版本文件不动**（仍 `1.6.0-beta.3` / `v1`）。

### 非目标

- 不做染料、蜂蜜、合成配方等资源下游链路。
- 不做花之森林专属结构（小屋 / 凉亭等）。
- 不改 F3 / 设置面板（当前没有群系展示 UI，摄影模式水印会自动显示新群系名）。
- 不改 Worker 数据契约、不改存档格式、不改移动端触控。

### 反目标（做了就算失败）

- 旧 11 条谓词或 7 条扩充谓词被改动 / 重排，导致 `test:terrain-system` 级联契约失效。
- 花丘抬升改变了气候判定或群系归属（ Climate 必须只看原始高度）。
- 新方块 id 挤占 / 重排已有 id，或新纹理插在图集中间导致旧索引漂移。
- 版本文件被顺手推进，与 `port-features` 工作树的 1.7.0 准备撞车。

## 3. 约束（来自代码勘察）

| 约束                                           | 证据                                                                | 影响                                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 方块 id 只追加，范围 1..255                    | `src/world/blocks.ts:135-152`；`docs/PROJECT-EXPERIENCE.md:37-40`   | 新方块用 **id 181**（当前最大 180=`amethyst_ore`）；不得插入中间。                   |
| 纹理按 painter 插入顺序分配索引                | `src/gfx/atlas.ts:3193-3194, 3207-3219`                             | `bloom_cluster` painter 必须追加在构造函数**最末尾**，保证旧索引不变。               |
| 旧 11 条谓词文本 + 相对顺序是契约              | `test/terrain-system-check.cjs:511-568`                             | 新谓词只能插在旧谓词之间，不能修改旧谓词字符串。                                     |
| 群系表 / treeDensity 覆盖断言                  | `generator.ts:193-645, 114-131`；`terrain-system-check.cjs:366-410` | `BiomeId`、`BIOME_PROFILES`、`treeDensity`、测试 `biomes` 数组四处同步。             |
| seed 777 ±12 区块需覆盖全部群系                | `terrain-system-check.cjs:584-598`                                  | 新群系必须在采样中出现；否则按"可细分"授权微调湿度带。                               |
| `makeContext` 提供 `heights[]` 与 `groundAt()` | `generator.ts:1068-1104`                                            | 花丘在此按世界坐标确定性抬升并写回 `heights[]`，树 / 装饰自然落在新地面。            |
| `base()` 用原始 `height()` 做气候判定          | `generator.ts:959-1019`                                             | 花丘只能改 context 高度，**不能改 `height()` / `base()`**，否则群系归属会漂移。      |
| `TERRAIN_STAGES` 顺序是契约                    | `generator.ts:141-142`；项目经验 #5                                 | 不新增阶段，花丘复用 `columns` 阶段。                                                |
| 纯逻辑测试需快照先行                           | `AGENTS.md §1/§4`                                                   | 新增测试要确认 `generator.ts` 已在 `scripts/build-test-snapshot.mjs` 的 entries 中。 |
| 版本双轨单一来源                               | `src/core/version.ts`；项目经验 #1                                  | 本次不改版本；`check:version` 必须仍通过。                                           |

## 4. 方案取舍（已定）

| 决策点     | 考虑过的方案                                                                                         | 选择  | 理由                                                                                                                                                 |
| ---------- | ---------------------------------------------------------------------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 群系落位   | A: 从 plains 切 `t∈[0.35,0.55], m∈(0.38,0.45]`；B: cherry/savanna 边缘暖湿带；C: 从 dark_forest 拿地 | **A** | 纯做加法，不挤压任何已有群系的有效域；与 `birch_forest`（m>0.45）不重叠。用户授权"哪个合理做哪个，也可以分"：若 seed 777 不可达，再细分/微调湿度带。 |
| 做精深度   | A: 0 新方块的花海；B: 1 个签名花；C: 签名花 + 花丘地形                                               | **C** | 用户明确要"从地形上认出来 + 可采集资源 + 美感"，C 同时命中三条。                                                                                     |
| 花丘落地   | A: `makeContext` 里确定性抬升并写回 `heights[]`；B: 只堆装饰花簇；C: 新增第 6 阶段                   | **A** | 不改阶段契约、不改气候判定，树和装饰用 `groundAt()` 自动跟随。                                                                                       |
| 签名花形态 | A: `bloom_cluster` 簇花（多色小花一簇）；B: 单朵星光花；C: 夜间发光花                                | **A** | 轮廓和色彩都与现有单朵花区分，无需接光照系统。                                                                                                       |
| 版本       | A: 不动版本，只写 CHANGELOG/README；B: 推进 `1.7.0-beta.1`                                           | **A** | 版本是发布决策；`port-features` 可能有 1.7.0 在途，避免撞车。                                                                                        |

## 5. 设计

### 5.1 群系定义

- `BiomeId` 联合类型**末尾追加** `flower_forest`（第 19 个，跟在 `snowy_taiga` 后）。
- `BIOME_PROFILES.flower_forest`（追加在表末尾）：
  - `surface: 'grass'`，`filler: 'dirt'`
  - `plants`：高权重 `tall_grass` + 现有多种花（poppy / cornflower / lavender / buttercup /
    forget_me_not / oxeye_daisy / azure_bluet / tulip_* 等），总命中概率约 0.18
  - `flowerBeds`：`chance ≈ 0.30`，`radius: 3`，以现有花卉组成专属配色（粉/黄/蓝/白混色）
  - `trees` 可选稀疏 `oak` / `birch`；`DEFAULT_TERRAIN.treeDensity.flower_forest ≈ 0.16`
  - `caneChance / clayChance / cactusChance / pumpkinChance` 全部 0
  - 签名花同时进 `plants`（低权重，形成随机散布）与花床配色；**"每片花丘必有"由 §5.3 的显式种植逻辑保证**，不靠概率权重。

### 5.2 气候谓词（插在 `dark_forest` 之后、`birch_forest` 之前）

```ts
// 新：温和中湿的低地花海（从 plains 兜底域细分，m 上限 0.45 不与 birch_forest 重叠）
else if (t >= 0.35 && t <= 0.55 && m > 0.38 && m <= 0.45 && height <= SEA_LEVEL + 18) biome = 'flower_forest';
```

- 抢占台账注释补一行：`flower_forest | plains | 温和中湿低地细分，旧谓词不动`。
- 不改动任何既有谓词字符串；测试 `NEW_BEFORE_OLD` 增加该规则位于 `m > 0.56) biome = 'forest'` 之前的断言。

### 5.3 花丘地形（不改 `base()` / 不加阶段）

在 `makeContext` 的第二遍循环（算 slope 之前）对 `b.biome === 'flower_forest'` 的列：

1. 用已有噪声场以**世界坐标**取一个平滑值（建议 `this.biomeJitter.fbm2(wx / 11 + 333, wz / 11 - 77, 2)`，
   高频细节可用 `hash2i` 微调），保证跨区块边界一致。
2. 值超过阈值时抬升 `1..3` 格，上限 `H - 2`；写回 `heights[k]` 与 `cols[k].height`。
3. `groundAt()` 的域外回退也用同一抬升函数，避免边缘列拿到未抬升地面。
4. `base()` / `height()` / `biomeAt()` 完全不感知抬升——气候仍看原始高度。
   但**公开的 `surfaceHeight()` / `columnInfo()` 要返回抬升后的地面高度**：实体刷新与既有
   装饰测试都以它们为准，否则动物会刷在花丘内部、装饰断言也会错位。实现上加一个内部
   `flowerLift(wx, wz, biome)` 帮助函数，`surfaceHeight()` / `columnInfo()` 在原始高度上叠加它，
   `base()` 永不调用它。
5. `stageColumns` 用 `c.height` 填土（草顶 + dirt 填充）；`stageDecorate` 用
   `c.height` / `groundAt()` 落在花丘顶上。
6. `stageTrees` 当前树干写在 `base(wx, wz).height + 1`（原始高度），只有树叶裁剪用 `groundAt()`；
   **树干落点改为 `groundAt(wx, wz) + 1`**。该改动对其他群系是 no-op（那里 `groundAt === height`），
   但必须显式改，否则花之森林的树会被花丘埋住。
7. **签名花的"每片花丘必有"**：在 `stageDecorate` 里对 `flower_forest` 且花丘抬升达到阈值的列，
   按同一套花丘噪声做一次确定性判定，在 `groundAt()+1` 种下 `bloom_cluster`。
   花床/植物表里的权重只负责随机散布，不负责"必有"这个保证。

**边界与安全**：抬升只在 `flower_forest` 生效；高度钳在 `H-2` 内；不碰水体（`height >= SEA_LEVEL` 的谓词限制）；
密度地形实验开关开启时，既有 `densityTerrain` 逻辑仍叠加在花丘之上，不互斥。

### 5.4 签名方块与纹理

- `src/world/blocks.ts`：`registerBuiltinBlocks` **末尾**追加
  `plant('bloom_cluster', '簇花')`（id 181，默认 `drops: [{ name: 'self' }]`）。
- `src/gfx/atlas.ts`：在 `TextureAtlas` 构造函数 painter 注册**最末尾**追加 `bloom_cluster` painter：
  16×16 上画 3–5 朵粉 / 黄 / 白小花（复用 `Px` 的 `rect/blob/jitter`），中心亮色、茎叶绿色；
  不修改任何已有 painter 顺序。
- Worker / mesher：`plant` 形状是现有 cross quad，无需改 `mesher.ts`；注册在初始化期完成，
  不需要运行时 `invalidateConfig()`。

### 5.5 资源与下游

- 破坏 `bloom_cluster` 掉落自身（默认规则即可），可被拾取进背包；不新增 item 字符串、
  不新增合成配方、不接染料链路——这是后续内容更新的范围。

### 5.6 文档

- `CHANGELOG.md` 顶部加一条本次更新说明；`README.md` "当前进行中"补一句花之森林。
- `docs/TESTING.md`：`BIOME_PROFILES` 18→19、方块总数 168→169；
  `docs/PROJECT-EXPERIENCE.md`：最大方块 id 180→181；
  `AGENTS.md` 测试矩阵同步计数（仅计数，不改硬规则表述）。
- 不写新任务卡（本次是内容更新，不是流程任务）。

### 5.7 测试清单

`test/terrain-system-check.cjs`：

- `biomes` 数组 18→19，覆盖断言 / 树密度断言同步；
- 级联契约：旧 11 条谓词逐字 / 顺序不变，新规则位于 `forest` 之前；
- seed 777 ±12 区块覆盖 19 个群系；若 `flower_forest` 缺失，按用户授权细分/微调湿度带并重测；
- 新增：花丘确定性（同一 `(wx,wz)` 在相邻区块结果一致）、抬升幅度 `1..3` 且不超过 `H-2`、
  仅 `flower_forest` 抬升、`biomeAt()` 不受抬升影响；
- 方块总数 168→169、id 181 断言；纹理索引新增且不改变旧索引（可用 atlas 的 indices 顺序断言）。
- 植物白名单 `NATURAL_PLANTS` / `FLORA_RULES` 里被花之森林复用的花（cornflower / azure_bluet /
  tulip_* / lavender / forget_me_not / oxeye_daisy 等）要允许 `flower_forest`，否则会误报非法群系。
- 新增：`surfaceHeight()` / `columnInfo()` 返回抬升后的高度，而 `biomeAt()` 仍返回原气候结果；
  花丘列上 `stageDecorate` 必种 `bloom_cluster`；树干落点等于 `groundAt()+1`。

其他：`npm run typecheck`、`npm run test:snapshot`、`npm run test:terrain-system`、
`npm run test:mesher`（新植物形状）、`npm run verify`（全量含浏览器实景）。

## 6. 实施顺序（交给 builder）

1. 基线：`npm run typecheck` 确认干净。
2. 方块 + 纹理：`blocks.ts` id 181、painter 追加末尾。
3. 群系：`BiomeId` / `treeDensity` / `BIOME_PROFILES` 末尾追加。
4. 气候谓词 + 台账注释（严格插在既定位置，不改旧谓词）。
5. 花丘：`makeContext` 抬升 + `groundAt()` 回退同步。
6. 测试断言更新 + 新增花丘回归；文档计数同步。
7. 按 §5.7 顺序验证；全绿后提交（提交信息写清"加了什么 / 为什么"）。

## 7. 待确认

无。所有设计决策已由用户确认或明确授权我代定（Q6 落位）。

### Builder 审查后由设计方拍板的四项（我的调用）

1. **地面高度 API**：花丘抬升通过 `surfaceHeight()` / `columnInfo()` 暴露；`base()` / `height()` /
   `biomeAt()` 继续看原始高度。理由：刷怪与既有装饰断言依赖公开地面高度，内部抬升会让实体刷在花丘里。
2. **树落点**：`stageTrees` 树干改用 `groundAt()+1`。理由：否则花之森林的树被埋；其他群系是 no-op，风险可控。
3. **签名花保证**：在 `stageDecorate` 按花丘噪声显式种植，不依赖概率权重。理由：兑现"每片花丘必有"的核心视觉价值。
4. **测试白名单**：扩展 `NATURAL_PLANTS` / `FLORA_RULES` 到 `flower_forest`。理由：复用的花本就合法，只是旧断言按群系白名单写死。
