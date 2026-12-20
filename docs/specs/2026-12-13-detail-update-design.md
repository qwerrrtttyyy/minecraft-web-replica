# 细节更新（Detail Update）设计

日期：2026-12-13 · 状态：待批准 · 路线：A（真实体素方块）

## 意图与为什么

项目此前的大型内容更新都是"一片新大陆 / 一种新生态"（花之森林、深邃之海、热带风光、荒芜的大陆、大陆、行星世界……）。但这些更新主要在"远处"做文章，玩家低头看脚下时世界仍然是空的：没有小石子、落叶、碎石这类近景细节，没有随风飘落的东西，已有遗迹也只剩骨架。

本次更新要补的是**近景细节密度**：让玩家视线落到地面、小 structures 和遗迹时，有值得看的东西。典型期望来自用户原话：

- 细节方块，典型例子是**小石子**（pebble）；
- 氛围，典型例子是**落叶**这类飘落粒子；
- **更多小结构**；
- **遗迹细节补齐**。

## 目标 / 非目标 / 反目标

### 目标

1. 新增 `pebble` 方块形状，落地一小组细节方块（从 id 315 起末尾追加），由 `decorate` 阶段按群系撒在地表。
2. 新增一层落叶 / 飘落粒子：相机跟随、池复用、风驱动横移、颜色随群系与季节。
3. 扩充小结构模板（石堆、小神龛、路牌等），按现有 `STRUCTURE_KINDS` 配方接入。
4. 已有遗迹模板（地牢 / 矿井 / 沉船 / 海底遗迹 / 热带遗迹 / 荒芜遗迹）补上碎石、苔藓、散落物等细节。
5. 配套 Vitest 测试入口挂入 verify / verify:node，写设计文档、CHANGELOG、迭代版本号。

### 非目标

- 不新增群系，不改 `TERRAIN_STAGES` 顺序，不改 `WORLD_HEIGHT`，不改存档结构（若确需新增字段必须是可选且旧档兼容）。
- 不新增环境生物（蝴蝶 / 萤火虫 / 鸟）——用户已把"氛围"收敛到落叶粒子。
- 不引入 PNG 素材；纹理继续逐像素绘制。
- 不动 `RELEASE`（保持 `v1`）；不快进到 `1.7.0`。

### 反目标（即使技术上跑通也算失败）

- 小石子做成扁平贴片而不是可挖、可拾取、带 AO 的立体方块。
- 粒子层变成每帧高分配 / 显存泄漏；必须相机跟随盒 + 复用池 + 空转跳过。
- 新增方块 id 与已有段重叠，或改动既有 id（旧存档 `edits` 会指向错方块）。
- mesher 改动破坏 greedy / 快照等价（硬规则 8），导致区块闪烁或光照错乱。

## 约束

- **方块 id 只追加**：内置当前最大 306，插件 307~314，新内置从 315 起；mod 分配起点随之从 315 后移到 `315 + N`（N = 新增细节方块数）。方块 id 必须落在 `1..65535`（`Chunk.data` 是 `Uint16Array`）。
- **图集**：64×64 tile 上限（约 4096 tile），新纹理只追加。
- **数据 / 渲染解耦**：Worker 侧只允许依赖 `MeshSource` / `MeshSnapshot`，禁止 import three / World / TextureAtlas；主线程与 Worker 共用 `mesher.ts`。
- **快照契约**：带光照的快照必须同时拷贝 `data / sky / block`；section 序列化 18 层（16 + 上下各 1 halo）；Greedy mask key 含 `id | ao<<8 | sky<<10 | block<<14`；四角光照不一致的面退回逐面。
- **输入状态机**：暂停 / 死亡 / 返回标题时 `input.reset()`；`keyup` 无条件处理。
- **版本双轨**：只推进 `VERSION`（沿用 `1.6.7-alpha.x`，不快进），`RELEASE` 保持 `v1`。
- **测试入口**：新增纯逻辑测试入口必须在 `scripts/test-suites.mjs` 登记；`verify` 全绿才算完成。
- 大二进制不入库；演示动画用 WebP。

## 方案（Approaches）

### 细节方块的实现路线（用户已拍板 A）

- **A（选定）· 真实体素方块**：在 `BlockShape` 增加第五种 `pebble`，`mesher.ts` 增加 `PEBBLE_BOUNDS`（贴地小立方体，约 0.28 格），`emitBlock` 中让 `pebble` 与 `slab` / `candle` 共用 `emitBox` 路径。关键风险点：`isPlainCube` 只让 `cube` 进入 greedy，所以 `pebble` 天然走逐面路径，**不触碰 greedy mask key 与快照契约**——这是路线 A 风险可控的原因。方块非 solid、`needsSupport`，可挖可拾取，光照 AO 与现有子盒方块一致。
- **B（弃）· 低 cross / slab 贴片**：零 mesher 改动，但看起来是贴片不是立体小石子，撑不起"细节方块"这个名字。
- **C（弃）· InstancedMesh 独立层**：不吃 id、可大量铺，但不可交互，需要新数据管线，与存档 / 快照体系割裂，最不像"方块"。

### 其他三条支柱的实现方式

- **落叶粒子**（出现规则由用户选定为③）：新增独立一层 `gfx/leafParticles.ts`，采用 `gfx/flowerParticles.ts` 的 per-vertex color + 探针注入模式——`weatherParticles.ts` 的 `PrecipLayer` 只有单一 material color，做不到按粒子着色，不能直接照搬。相机跟随盒 + Points 池复用，`setWind` 驱动横移，`daylight` / 季节驱动颜色，开关沿用 `settings.particles`，移动端降预算；在 `main.ts` 注册为 `System` 并注入群系探针、接入 `setWind` / `daylight` / `setFocus`。全年都飘，森林 / 树木群系更密，沙漠 / 海洋几乎不飘；颜色随群系与季节变化（春绿、秋黄）。刻意与 `gfx/particles.ts`（碎屑语义，重力 -16）和 `weatherParticles.ts`（降水语义）分开。
- **小结构**：在 `src/world/structures.ts` 增加 `StructureKind`（石堆 / 小神龛 / 路牌等），补齐 `STRUCTURE_KINDS` / `STRUCTURE_CELL` / `STRUCTURE_CHANCE` / `STRUCTURE_SALT` / `STRUCTURE_DEPTH` 五张表与 `buildStructure` 分支；`STRUCTURE_BLOCK_NAMES` 由模板推导自动覆盖，不手抄第二份。群系白名单按主题配置，不新增生成阶段。
- **遗迹细节**：在已有的 `dungeon` / `mineshaft` / `shipwreck` / `ocean_ruins` / `tropical_ruin` / `wasteland_ruin` 模板里追加细节方块（碎石、苔藓、骨屑、散落物），复用已有 palette 的 `accent` / `light` 与新增细节方块，保持确定性哈希。

## 已决定的 how（builder 不要再纠结）

- 形状名固定 `pebble`；bounds 取贴地小立方体；非 `solid`、`needsSupport`。
- 细节方块数量控制在 6~8 个，从 id 315 起顺序追加，不占用插件段 307~314；**mod 分配器 `MOD_BLOCK_ID_START` 同步后移到 `315 + N`，`MOD_BLOCK_ID_CAPACITY` 与所有硬编码 `315` / `65221` 的断言、`blocks.ts` 头注释、id 账本文档一起更新**——这是每次内置段扩张的既有惯例；不后移会让 mod 静默跳过新方块并使多条断言失败。
- 落叶粒子独立于碎屑粒子与降水粒子，单独一层；采用 `FlowerParticles` 的 per-vertex color + 探针注入模式；出现规则为全年、森林 / 树木群系更密、沙漠海洋几乎不飘，颜色随群系与季节变化；开关沿用 `settings.particles`；移动端降预算。
- 四条支柱一次更新完成；`VERSION` 顺延为 `1.6.7-alpha.2`（按当前轨道，不快进），`RELEASE` 保持 `v1`。

## 留给 builder 的

- 具体方块名、纹理像素画法、每个群系的撒布概率、小结构模板坐标：按现有配置表风格追加，由实现阶段定，不要在阶段里散落 `if (biome === ...)`。
- 新增测试入口名称与断言数由 builder 定，但必须挂入 `verify` 与 `verify:node`。
- 同步 `docs/PROJECT-EXPERIENCE.md` 硬规则索引、`docs/experience/blocks-atlas.md` 的 id 账本、`docs/TESTING.md` 测试组、`docs/README.md` 活文档索引与 `CHANGELOG.md` 新条目。
