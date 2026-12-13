# 细节更新（Detail Update）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给体素世界补上近景细节：新增 `pebble` 立体小石子形状与 6 种细节方块、按群系撒布、落叶氛围粒子、3 种小结构，并补齐已有遗迹的细节。

**Architecture:** 四条支柱按共享依赖排序：先做方块与 id 账本（决定 mesher 形状与 mod 起点），再做撒布（消费方块名），再做小结构与遗迹（消费方块名与 `STRUCTURE_BLOCK_NAMES`），最后做落叶粒子与文档/版本收口。`pebble` 走 `mesher.ts` 现有的 `emitBox` 子盒路径，`isPlainCube` 只允许 `cube` 进 greedy，因此不动快照 mask key 契约。

**Tech Stack:** TypeScript strict + three.js + Vitest；构建产物单文件 `dist/index.html`。

**Spec:** `docs/superpowers/specs/2026-12-13-detail-update-design.md`

## Global Constraints

- 内置方块 id 只追加：既有 `1..306` 与插件 `307..314` 绝对不变；本次新增固定 6 个内置方块，id `315`（`pebble`）… `320`（`bone_scrap`）；`MOD_BLOCK_ID_START = 321`，`MOD_BLOCK_ID_CAPACITY = 65535 - 321 + 1 = 65215`。
- 图集 64×64 = 4096 tile，`ATLAS_MIN_FREE_TILES = 1024`；新增纹理只追加，不重排。
- Worker 侧只依赖 `MeshSource` / `MeshSnapshot`，禁止 import three / World / TextureAtlas；主线程与 Worker 共用 `mesher.ts`。
- 快照必须拷贝 `data / sky / block` 三缓冲；section 为 18 层（16 + 上下 halo）；Greedy mask key 含 `id | ao<<8 | sky<<10 | block<<14`；四角光照不一致的面退回逐面。
- `TERRAIN_STAGES` 顺序固定为 `['columns', 'ores', 'trees', 'decorate', 'structures']`；不新增阶段。
- 地形规则进 `BIOME_PROFILES`，结构规则进 `structures.ts` 六张表；不在生成阶段散落 `if (biome === ...)`。
- 版本双轨：`VERSION = 1.6.7-alpha.2`（不快进 1.7.0），`RELEASE = v1`；`package.json.version` 与 README 两行标记同步。
- 输入状态机：暂停 / 死亡 / 返回标题调用 `input.reset()`；`keyup` 无条件处理。
- 新增测试入口必须在 `scripts/test-suites.mjs`、`package.json` 的 `verify` / `verify:node`、`scripts/check-ci-suites.mjs` 守卫的 `.github/workflows/verify.yml` 三处登记。
- 不提交 `dist/`、`test/artifacts/`；演示动画用 WebP。

## Review Focus

- **旧存档 edits 指向错方块**：id `1..306` 必须逐一保持原名原 id，新方块只能出现在 `315..320`（Task 1 测试断言首末 id 与既有段完整性）。
- **mod 分配器静默跳过新方块**：`MOD_BLOCK_ID_START` 若仍是 315，`allocateModId()` 会从被占用的 315 之后开始，导致 `first.id === 321`、`autoIds[0] === 321` 与容量断言全失败（Task 1 测试断言起点、容量、满表末 id）。
- **`pebble` 几何破坏 greedy / 快照等价**：mesher 只允许 `isPlainCube`（`shape === 'cube'`）进 greedy；`pebble` 必须走 `emitBox` 且 bounds 为贴地小盒（Task 1 测试用 `meshChunk` 断言 6 个面、y 上界 0.28、x/z 落在 0.36~0.64，并断言 greedy 开关下输出一致）。
- **落叶在沙漠 / 海洋也飘、颜色不随季节**：探针必须对非森林群系返回 `null`，`leafColorFor` 按季节返回不同颜色（Task 3 测试断言 `leafDensityFor('desert') === 0`、`leafDensityFor('forest') > 0`、春夏秋冬四色互不相同）。
- **新结构 / 遗迹细节方块没进 `STRUCTURE_BLOCK_NAMES`**：Worker 会把未解析的方块名静默跳过，导致主机与 Worker 网格不一致（Task 4/5 测试断言模板中每个 `block` 都在 `STRUCTURE_BLOCK_NAMES` 中，且 `DefaultGenerator` 解析出的 id 非 0）。

---

### Task 1: `pebble` 形状、6 种细节方块与 id 账本后移

**Files:**

- Create: `test/detail-blocks.test.ts`
- Modify: `src/world/blocks.ts`, `src/world/meshTypes.ts`, `src/world/mesher.ts`, `src/gfx/atlas.ts`
- Modify: `test/block-id-budget.test.ts`, `test/block-registry-namespace.test.ts`, `test/tropic.test.ts`, `test/wasteland.test.ts`, `test/desert.test.ts`, `test/snowpeak.test.ts`, `test/distant-horizon.test.ts`, `test/id-range-16bit.test.ts`

**Interfaces:**

- Consumes: `BlockRegistry` / `registerBuiltinBlocks`（`src/world/blocks.ts`）、`meshChunk(src: MeshSource, yBase, yCount)`（`src/world/mesher.ts`）、`buildMeshConfig`（`src/world/meshSource.ts`）、atlas painter 注册块（`src/gfx/atlas.ts` 第 4798 行 `eagle_talon` 之后、`let i = 0` 之前）。
- Produces:
  - `BlockShape = 'cube' | 'cross' | 'slab' | 'candle' | 'pebble'`；`MeshBlockDef.shape` 同扩展；`needsSupport('pebble') === true`。
  - 6 个方块（`id` / `name` / `label` / 形状 / 纹理名同名）：`315 pebble 小石子 pebble`、`316 rubble 碎石 pebble`、`317 twig 细枝 cross`（`crossHeight: 0.18`）、`318 leaf_litter 落叶堆 cross`（`crossHeight: 0.14`）、`319 moss_patch 苔斑 pebble`、`320 bone_scrap 骨屑 pebble`。全部 `solid: false`、`opaque: false`、`hardness: 0.1~0.3`、`sound: 'stone'`（`twig` / `leaf_litter` 为 `'plant'`）、`drops: [{ name: 'self' }]`（`bone_scrap` 可 `{ name: 'item:bone_meal', chance: 0.4 }`）。
  - `PEBBLE_BOUNDS: BoxBounds = [0.36, 0, 0.36, 0.64, 0.28, 0.64]`，`emitBlock` 中 `pebble | slab | candle` 共用 `emitBox`。
  - `MOD_BLOCK_ID_START = 321`、`MOD_BLOCK_ID_CAPACITY = 65215`。
  - 6 张 16×16 纹理 painter（`pebble` 灰点噪、`rubble` 深灰碎斑、`twig` 棕细条、`leaf_litter` 橙褐落叶点、`moss_patch` 绿斑、`bone_scrap` 米白碎骨点）。

- [ ] **Step 1: 写失败测试 `test/detail-blocks.test.ts`**

断言：注册表 `byNameGet` 上述 6 个名字的 `id` 恰为 315..320、`shape` 如上、`needsSupport('pebble') === true`、`MOD_BLOCK_ID_START === 321`、`MOD_BLOCK_ID_CAPACITY === 65215`、既有 `stone`=1 / `skerry_coral`=306 / 插件段 307..314 不变；再构造一个只含 `pebble`（id 315）的 `MeshSource`（`defs` 由 `buildMeshConfig` 生成、`uv` 用确定性替身、`getSkyLight/getBlockLight` 返回 15、`greedy: false`），调用 `meshChunk(src, 0, 16)`，断言 `out.opaque` 非空、`out.opaque.used?.positions` 非空、positions 中出现 `0.36 / 0.64 / 0.28`（容差 1e-5）、quad 数为 6；最后断言 `isPlainCube` 语义不变（源文件中 `'cube'` 是唯一进 greedy 的形状——用 `meshChunk` 在 `greedy: true` 与 `false` 下对同一 pebble 得到相同 quad 数）。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run test/detail-blocks.test.ts`
Expected: FAIL（`byNameGet('pebble')` 为 undefined / 形状联合类型缺 `pebble` 导致 tsgo 报错）。

- [ ] **Step 3: 实现形状、方块、纹理与账本**

按 Interfaces 修改：`blocks.ts`（联合类型 + `BLOCK_SHAPES` + `needsSupport` + 常量 + `registerBuiltinBlocks` 末尾显式 `id: 315..320` + 头注释）、`meshTypes.ts`（`MeshBlockDef.shape`）、`mesher.ts`（`PEBBLE_BOUNDS` + `emitBlock` 分流）、`atlas.ts`（第 4798 行后追加 6 个 painter，用现有 `fillNoise` / `jitter` / `rect` 助手）；然后把 8 个旧测试文件里的 `315` / `65221` 全部替换为 `321` / `65215`，并给 `block-id-budget.test.ts` 增加「内置 284 个、最大 id 320、315~320 段首末无空洞」三条断言。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run test/detail-blocks.test.ts test/block-id-budget.test.ts test/block-registry-namespace.test.ts test/mesher.test.ts && npm run typecheck`
Expected: 全部 PASS，typecheck 0 error。

- [ ] **Step 5: Commit**

```bash
git add test/detail-blocks.test.ts src/world/blocks.ts src/world/meshTypes.ts src/world/mesher.ts src/gfx/atlas.ts test/block-id-budget.test.ts test/block-registry-namespace.test.ts test/tropic.test.ts test/wasteland.test.ts test/desert.test.ts test/snowpeak.test.ts test/distant-horizon.test.ts test/id-range-16bit.test.ts
git commit -m "feat(detail): 新增 pebble 形状与 6 种细节方块，mod 起点后移到 321"
```

---

### Task 2: 按群系在地表撒布细节方块

**Files:**

- Modify: `src/world/terrainTypes.ts`, `src/world/generator.ts`
- Test: `test/detail-blocks.test.ts`（追加用例）

**Interfaces:**

- Consumes: Task 1 的 6 个方块名；`BiomeProfile` / `ResolvedProfile`（`src/world/terrainTypes.ts` 第 210 / 1113 行）、`DefaultGenerator`（`src/world/generator.ts`）。
- Produces:
  - `BiomeProfile` 新增可选 `detailChance?: number` 与 `details?: readonly { name: string; weight: number }[]`。
  - `ResolvedProfile` 新增 `detailChance: number`、`details: { id: number; weight: number }[]`、`detailTotal: number`。
  - `BIOME_PROFILES` 中 `plains / forest / birch_forest / taiga / snowy_taiga / savanna / cherry / alpine` 配置 `detailChance: 0.16~0.26`，权重以 `pebble` 为主、`twig` / `leaf_litter` / `rubble` 为辅；`desert / ocean / deep_ocean / coral_reef / kelp_forest / frozen_ocean / wasteland` 显式 `detailChance: 0`（或不配置，由生成器视为 0）。
  - `stageDecorate` 在 `if (h < SEA_LEVEL)` 分支之后、植物撒布之前，按 `detailChance` 与列哈希 `0x0de1` 命中，且 `data[idx(lx, h+1, lz)] === 0 && c.slope <= 0.5` 时按权重放置一个细节方块。

- [ ] **Step 1: 写失败测试**

在 `test/detail-blocks.test.ts` 追加：用 `DefaultGenerator(seed, reg)` 生成 16×16 区块（`World.ensureChunk`），断言 (a) 配置表中 `forest.detailChance > 0`、`desert.detailChance === 0`；(b) 同一个 seed 两次生成的区块 `data` 逐字节相同；(c) 生成的列中至少有一格 id ∈ 315..320，且这些格下方是实心方块；(d) 海洋群系列不出现细节方块。

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run test/detail-blocks.test.ts`
Expected: FAIL（`detailChance` 不存在 / 区块中无 315..320）。

- [ ] **Step 3: 实现配置与撒布**

按 Interfaces 给 `BiomeProfile` / `ResolvedProfile` 加字段，在 `generator.ts` 的 profile 解析处（约 281 行 `plants` 解析旁）加入 `details` 的 id 解析与 `detailTotal`，在 `stageDecorate` 对应位置加入撒布分支；`BIOME_PROFILES` 只追加字段，不改既有 `surface` / `filler` / `plants` / 阶段顺序。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run test/detail-blocks.test.ts test/terrain-system.test.ts test/gen-hash.test.ts && npm run test:biome-guard`
Expected: 全部 PASS；`test:biome-guard` 仍因缺 `caneChance` 负向用例按预期拒绝。

- [ ] **Step 5: Commit**

```bash
git add src/world/terrainTypes.ts src/world/generator.ts test/detail-blocks.test.ts
git commit -m "feat(detail): 按群系在地表撒布小石子等细节方块"
```

---

### Task 3: 落叶氛围粒子层

**Files:**

- Create: `src/gfx/leafParticles.ts`, `test/leaf-particles.test.ts`
- Modify: `src/main.ts`

**Interfaces:**

- Consumes: `System`（`src/core/types.ts`）、`seasonAt`（`src/world/ecology.ts`）、`generator.biomeAt?.(x, z)`、`world.surfaceHeight(x, z)`、`wind.current`、`sky.daylight`、`settings.particles`。
- Produces（均从 `src/gfx/leafParticles.ts` 导出）：
  - `export interface LeafProbeResult { y: number; color: [number, number, number]; density: number }`
  - `export type LeafProbe = (x: number, z: number) => LeafProbeResult | null`
  - `export interface LeafParticleOptions { scene: THREE.Scene; capacity?: number; probe: LeafProbe; radius?: number; isMobile?: boolean }`
  - `export function leafDensityFor(biome: string): number`：`forest / birch_forest / cherry / taiga / snowy_taiga / alpine / dark_forest / mushroom_grove / jungle` 返回 `0.8~1`，`plains / savanna / swamp / bamboo_grove` 返回 `0.3~0.5`，`desert / ocean / deep_ocean / coral_reef / kelp_forest / frozen_ocean / wasteland / salt_flat` 返回 `0`。
  - `export function leafColorFor(season: string, biome: string): [number, number, number]`：`spring` 嫩绿、`summer` 深绿、`autumn` 橙黄、`winter` 枯褐；同季节的针叶群系偏冷绿。
  - `export class LeafParticles implements System`：`name = 'leaf-particles'`、`enabled = true`、`daylight = 1`、`setWind(sample: { dx: number; dz: number; strength: number; gust: number }): void`、`setFocus(x, y, z): void`、`update(dt: number): void`、`dispose(): void`。行为照 `FlowerParticles`：每 `isMobile ? 0.22 : 0.12` 秒在焦点半径内抽样 `isMobile ? 2 : 3` 列，探针返回 `null` 或 `density` 未通过随机门槛则跳过；per-vertex color + `PointsMaterial({ size: 0.11, vertexColors: true, sizeAttenuation: true, transparent: true, opacity: 0.95, depthWrite: false })`；下落速度 0.5~1.2 + 风横移，`life` 3~6 秒，末尾淡化；空池时不写 drawRange / needsUpdate；`enabled = false` 时清空并跳过上传。

- [ ] **Step 1: 写失败测试 `test/leaf-particles.test.ts`**

断言：四季节颜色互不相同且每分量在 `0..1`；`leafDensityFor('desert') === 0`、`leafDensityFor('coral_reef') === 0`、`leafDensityFor('forest') > leafDensityFor('plains') > 0`；`new LeafParticles({ scene: new THREE.Scene(), probe: () => ({ y: 8, color: [1, 0.5, 0.2], density: 1 }) })` 在 `setFocus(0, 8, 0)` 后 `update(1)` 时 `Points.geometry.drawRange.count > 0` 且 position buffer 的 y 逐帧下降；探针恒返回 `null` 时 drawRange 恒为 0；`enabled = false` 后再 `update` 清空且不再写缓冲（用 `BufferAttribute.version` 对比，照 `test/particles-idle.test.ts` 写法）。

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run test/leaf-particles.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `leafParticles.ts`**

按 Interfaces 实现；`spawn` / 死亡回收用与 `FlowerParticles` 相同的末尾交换删除，避免每帧分配。

- [ ] **Step 4: 接线 `src/main.ts`**

在 `flowerParticles` 构造（第 598~612 行）之后构造 `leafParticles`：`capacity: isMobile ? 90 : 220`、`isMobile`、`radius: 18`，探针内 `const biome = generator.biomeAt?.(x, z) ?? 'ocean'`、`const density = leafDensityFor(biome)`，`density <= 0` 返回 `null`，否则 `{ y: world.surfaceHeight(x, z), color: leafColorFor(seasonAt(sky.dayCount), biome), density }`。在 `settings.particles` 两处赋值（第 903 / 1846 行）同步 `leafParticles.enabled`；在 `wind` 调度（第 3178~3181 行）加 `setWind(wind.current)`、`daylight = sky.daylight`、`setFocus(player.pos.x, player.pos.y, player.pos.z)`；在 `flowerParticles` 调度（第 3216 行）之后加同参数（`phase: 'simulate'`, `priority: 5`, `tier: 'background'`, `maxDeferFrames: 2`）的 `leafParticles` 调度项；并在调试钩子对象（第 3512 行 `weatherParticles,` 旁）加入 `leafParticles,`，便于冒烟脚本检查粒子数。

- [ ] **Step 5: 运行确认通过**

Run: `npx vitest run test/leaf-particles.test.ts test/particles-idle.test.ts && npm run typecheck`
Expected: 全部 PASS，typecheck 0 error。

- [ ] **Step 6: Commit**

```bash
git add src/gfx/leafParticles.ts test/leaf-particles.test.ts src/main.ts
git commit -m "feat(detail): 新增随季节与群系变化的落叶氛围粒子"
```

---

### Task 4: 三种小结构

**Files:**

- Modify: `src/world/structures.ts`, `test/structure.test.ts`

**Interfaces:**

- Consumes: `StructureTemplate` / `buildStructure` / `STRUCTURE_*` 六张表（`src/world/structures.ts`）；`DefaultGenerator` 的 `stageStructures` 已遍历 `STRUCTURE_KINDS`，无需改生成器。
- Produces:
  - `StructureKind` 与 `STRUCTURE_KINDS` 追加 `stone_cairn`（石堆）、`wayside_shrine`（小神龛）、`trail_sign`（路牌）。
  - `STRUCTURE_CELL`：`64 / 80 / 48`；`STRUCTURE_CHANCE`：`0.22 / 0.14 / 0.3`；`STRUCTURE_SALT`：`0x1d0b / 0x1d0c / 0x1d0d`；`STRUCTURE_DEPTH`：均 `0`。
  - `buildStructure` 三个新分支：`stone_cairn` 用 `pebble` / `rubble` 堆成 3×3 的不对称小堆（高 2~3）；`wayside_shrine` 用 `rubble` 基座 + `moss_patch` / `bone_scrap` 供台 + `palette.light` 灯（3×3×3）；`trail_sign` 用 `twig` 立柱 + `palette.wall` 指示板（1×3×1）。配色沿用 `paletteFor(biome)`，无需新 palette。
  - `STRUCTURE_BLOCK_NAMES` 仍由模板推导，自动包含新细节方块名。

- [ ] **Step 1: 写失败测试（追加到 `test/structure.test.ts`）**

断言：三个新 kind 都在 `STRUCTURE_KINDS`；`buildStructure(kind, paletteFor('plains')).blocks.length > 0`；模板所有 `block` 名都在 `STRUCTURE_BLOCK_NAMES` 中；`rotateStructure(t, 1..3)` 后包围盒与坐标仍在 `0..width-1 / 0..depth-1`；同一 seed 下 `villageLayout` 结果不变（回归保护）。

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run test/structure.test.ts`
Expected: FAIL（kind 不存在）。

- [ ] **Step 3: 实现三种模板与表项**

按 Interfaces 追加；不新增 `TERRAIN_STAGES` 阶段，不改 `STRUCTURE_PALETTES` 既有条目。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run test/structure.test.ts test/gen-hash.test.ts && npm run typecheck`
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add src/world/structures.ts test/structure.test.ts
git commit -m "feat(detail): 新增石堆、小神龛与路牌三种小结构"
```

---

### Task 5: 补齐已有遗迹的细节

**Files:**

- Modify: `src/world/structures.ts`, `test/structure.test.ts`

**Interfaces:**

- Consumes: Task 1 的 6 个细节方块；Task 4 的 `STRUCTURE_BLOCK_NAMES` 推导链。
- Produces: `dungeon` / `mineshaft` / `shipwreck` / `ocean_ruins` / `tropical_ruin` / `wasteland_ruin` 六个 `buildStructure` 分支各追加 3~6 个细节方块：`pebble` / `rubble` 散落地面、`moss_patch` 贴苔墙角、`bone_scrap` 散落骸骨、`twig` / `leaf_litter` 只在陆地遗迹（dungeon / mineshaft / wasteland_ruin）出现。追加位置用现有确定性 `(dx + dy * 2) % 4` 一类跳格，不引入 `Math.random`。

- [ ] **Step 1: 写失败测试（追加到 `test/structure.test.ts`）**

断言：六个遗迹模板的 `blocks` 中至少各含 3 个 `315..320` 的细节方块名（按 `STRUCTURE_BLOCK_NAMES` 解析后的 id 判定）；`shipwreck` / `ocean_ruins` 不含 `twig` / `leaf_litter`；同一个 `buildStructure` 调两次结果逐字段相同。

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run test/structure.test.ts`
Expected: FAIL（遗迹模板中无细节方块）。

- [ ] **Step 3: 实现遗迹细节**

按 Interfaces 在六个分支末尾追加确定性细节块；不新增方块 id、不改 palette 既有字段。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run test/structure.test.ts test/gen-hash.test.ts && npm run typecheck`
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add src/world/structures.ts test/structure.test.ts
git commit -m "feat(detail): 为六类遗迹补上碎石、苔斑与骨屑细节"
```

---

### Task 6: 版本、测试入口与文档收口

**Files:**

- Modify: `src/core/version.ts`, `package.json`, `README.md`, `scripts/test-suites.mjs`, `.github/workflows/verify.yml`, `CHANGELOG.md`, `AGENTS.md`, `docs/TESTING.md`, `docs/experience/blocks-atlas.md`, `docs/README.md`, `docs/PROJECT-EXPERIENCE.md`
- Test: `test/detail-update.test.ts`

**Interfaces:**

- Consumes: Task 1~5 的全部产出。
- Produces:
  - `VERSION = '1.6.7-alpha.2'`；`package.json.version = "1.6.7-alpha.2"`；README 的「当前非正式版」行同步；`RELEASE` 不变。
  - `package.json` 新增 `"test:detail": "vitest run test/detail-blocks.test.ts test/leaf-particles.test.ts"`；在 `verify` 与 `verify:node` 两条链中，紧接 `npm run test:structure` 之后插入 `npm run test:detail`。
  - `scripts/test-suites.mjs` 的 `SUITES` 中在 `structure` 条目后追加 `{ id: 'detail', group: 'content', cmd: 'npm run test:detail', label: '细节更新：方块 / 撒布 / 落叶 / 小结构' }`；`.github/workflows/verify.yml` 阶段 5 加 `npm run test:detail`。
  - `test/detail-update.test.ts` 为汇总门禁：`VERSION === '1.6.7-alpha.2'` 且 `RELEASE === 'v1'`，6 个细节方块 id 连续 315..320、mod 起点 321、三种新结构在 `STRUCTURE_KINDS` 中、六个遗迹含细节方块、`leafDensityFor('forest') > 0`。
  - 文档同步：`CHANGELOG.md` 加 `[1.6.7-alpha.2] 细节更新` 条目；`AGENTS.md` 的内置最大 id 306→320、新内置起点 315→321、mod 起点 315→321 / 容量 65221→65215；`docs/experience/blocks-atlas.md` 同口径；`docs/TESTING.md` 加 `test:detail`；`docs/README.md` 活文档索引登记设计文档路径；`docs/PROJECT-EXPERIENCE.md` 的索引说明同步数字。

- [ ] **Step 1: 写失败测试 `test/detail-update.test.ts`**

按 Interfaces 写汇总断言，运行确认 FAIL（版本仍为 alpha.1 / 入口未登记）。

- [ ] **Step 2: 改版本与测试入口**

按 Interfaces 修改五处；注意 `check-version.mjs` 会扫描 `src/**/*.ts` 的版本字面量，凡引用版本处必须 import `VERSION`。

- [ ] **Step 3: 同步文档**

按 Interfaces 修改七份文档；`docs/superpowers/specs/2026-12-13-detail-update-design.md` 不回写（它是历史设计）。

- [ ] **Step 4: 全量门禁**

Run: `npm run verify:check && npm run typecheck && npm run verify:node`
Expected: 全部 PASS，`verify:node` 中 `test:detail` 与 CI 守卫无缺失；浏览器组 `npm run verify` 需 Xvfb 环境，若本地无 GPU 只跑 `verify:node` 并在提交信息注明。

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "chore(detail): 1.6.7-alpha.2 版本、测试入口与文档收口"
```

> 提交前确认 `git status` 不含 `dist/` 或 `test/artifacts/`；如有则用 `git restore --staged` 摘出。
