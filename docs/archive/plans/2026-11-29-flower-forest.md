# 花之森林（flower_forest）内容更新 Implementation Plan

> **归档件 · 历史执行计划**
> 状态：已完成或已被后续方案取代，仅作沿革参考。
> 现行口径见 [docs/README.md](../../README.md)、规则集[docs/agent/rules/](../../agent/rules/README.md) 与 [CHANGELOG.md](../../../CHANGELOG.md)。
> 本件引用的脚本名与数值反映编写当时，可能已随 #54 快照迁移等内容更新变化。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为体素世界新增第 19 个群系「花之森林」：可辨识的花丘地形、多彩花海、专属可采集簇花（id 181），不推进版本号。

**Architecture:** 群系规则全部进 `BIOME_PROFILES` 与气候级联；花丘抬升在 `makeContext` 内按世界坐标确定性完成并写回 `heights[]`，气候 `base()` 仍看原始高度；公开 `surfaceHeight()` / `columnInfo()` 暴露抬升后高度供刷怪与装饰使用；签名花在 `stageDecorate` 按花丘噪声显式种植。

**Tech Stack:** TypeScript 5.6（strict）、three.js 0.170（唯一运行时依赖）、Node CJS 快照测试、Vitest。`docs/specs/2026-11-29-flower-forest-design.md` 为规格来源。

## Global Constraints

- 版本保持 `src/core/version.ts` 的 `VERSION = '1.6.0-beta.3'`、`RELEASE = 'v1'`；本计划**不修改**版本文件、`package.json` 版本字段、README 版本文字。
- 0 新依赖；运行时依赖仅 three.js。
- 方块 id 只追加、范围 1..255；当前最大 id 180（`amethyst_ore`）；新方块**必须恰好 id 181**，旧 id 不变。
- 纹理图集 16×16=256 格，索引按 painter 插入顺序分配；新 painter **必须追加在 `TextureAtlas` 构造函数最末尾**，旧索引不变。
- `TERRAIN_STAGES = ['columns', 'ores', 'trees', 'decorate', 'structures']` 顺序不变；不新增阶段。
- `base()` 级联中旧 11 条谓词与 7 条扩充谓词的文本和相对顺序不变；新谓词只插入其间。
- 不手改、不提交 `test/logic/`、`test/terrain-logic/`、`dist/`、`test/artifacts/`。
- 所有 require 快照的测试前先跑 `npm run test:snapshot`；`npm run verify` 必须 100% PASS。

## Review Focus

- **跨区块边界的负坐标与边界列**：花丘抬升必须按世界坐标确定性，相邻区块不能出现高度断层 → Task 3 用两个 seed 相同生成器 + 负坐标断言 `surfaceHeight` 一致。
- **高度上限 `WORLD_HEIGHT = 80`**：花丘抬升不得越过 `H-2` → Task 3 断言抬升后高度 `<= H-2` 且抬升值在 `1..3`。
- **seed 777 ±12 区块必须出现第 19 个群系**：新谓词若太窄会不可达 → Task 2 的 19 群系可达性断言。
- **旧存档 id 与纹理索引稳定性**：误插 id/painter 会让旧存档指向错方块 → Task 1 断言方块总数 169、id 181、painter 位于 `amethyst` 之后。
- **树被花丘埋住 / 动物刷进花丘**：树干仍用原始高度会下陷 → Task 3 断言树干落点等于 `surfaceHeight()+1`，且 `biomeAt()` 不受抬升影响。

---

### Task 1: 签名方块 `bloom_cluster` 与纹理

**Files:**

- Modify: `src/world/blocks.ts`（`registerBuiltinBlocks` 末尾，`amethyst_ore` 之后）
- Modify: `src/gfx/atlas.ts`（`TextureAtlas` 构造函数 painter 注册末尾，`amethyst` painter 之后、`let i = 0` 之前）
- Test: `test/terrain-system-check.cjs`

**Interfaces:**

- Consumes: `BlockRegistry.registerBuiltinBlocks`、`plant(name, label, drops?)` 局部 helper、`Px` / `jitter` / `blob` 绘图工具。
- Produces: 方块名 `bloom_cluster`，id `181`，默认 `drops: [{ name: 'self' }]`；纹理 key 同名，供 `BIOME_PROFILES` 与 `stageDecorate` 引用。

- [ ] **Step 1: 写失败测试**（追加到 `test/terrain-system-check.cjs` 的第 1 节方块断言附近）

```js
{
  const bloom = reg.byNameGet('bloom_cluster');
  ok('簇花末位追加为 id 181', !!bloom && bloom.id === 181, bloom ? `${bloom.id}` : 'missing');
  ok('簇花掉落自身', !!bloom && bloom.drops.length === 1 && bloom.drops[0].name === 'self');
  ok('方块总数由 168 增至 169', reg.all().length === 169, `${reg.all().length}`);
  const atlasSrc = fs.readFileSync(path.join(__dirname, '../src/gfx/atlas.ts'), 'utf8');
  const ameAt = atlasSrc.indexOf("set('amethyst'");
  const bloomAt = atlasSrc.indexOf("set('bloom_cluster'");
  const indexAt = atlasSrc.indexOf('for (const name of this.painters.keys())');
  ok(
    '簇花纹理追加在图集末尾，旧索引不漂移',
    ameAt > 0 && bloomAt > ameAt && bloomAt < indexAt,
    `${ameAt} < ${bloomAt} < ${indexAt}`,
  );
}
```

并将同文件两处 `all.length === 168`（约 211、940 行）改为 `169`。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm run test:snapshot && npm run test:terrain-system`
Expected: FAIL，首条失败为「簇花末位追加为 id 181」。

- [ ] **Step 3: 注册方块**

在 `src/world/blocks.ts` 的 `registerBuiltinBlocks` 最后一行（`amethyst_ore` 之后）加：

```ts
// 花之森林（id 181 末位追加）：一簇多色小花，破坏掉落自身，下游染料链路后续再做
plant('bloom_cluster', '簇花');
```

- [ ] **Step 4: 绘制纹理**

在 `src/gfx/atlas.ts` 构造函数中 `amethyst` painter 之后、`let i = 0` 之前追加 `this.painters.set('bloom_cluster', (p, rng) => { ... })`：
用 `p.clear()` 起手，画绿色茎叶（`0x4c8a3f` / `0x66a84d`），再画 3–5 朵半径 2–3 的小花，颜色取粉 `0xf48fb8`、黄 `0xffd65c`、白 `0xf7f4ea`，每朵中心用 `0xffb03a` 点缀；用 `blob(p, rng, color, cx, cy)` 与 `jitter(color, rng, 10)` 保持现有像素风格。不使用任何外部图片。

- [ ] **Step 5: 运行测试确认通过**

Run: `npm run test:snapshot && npm run test:terrain-system`
Expected: PASS（全部断言通过）。

- [ ] **Step 6: 提交**

```bash
git add src/world/blocks.ts src/gfx/atlas.ts test/terrain-system-check.cjs
git commit -m "feat(biome): add signature bloom_cluster block and atlas tile (id 181)"
```

---

### Task 2: 群系定义、树密度与气候落位

**Files:**

- Modify: `src/world/generator.ts`（`BiomeId` 联合类型末尾；`DEFAULT_TERRAIN.treeDensity`；`BIOME_PROFILES` 表末尾；`base()` 级联 `dark_forest` 与 `birch_forest` 之间及抢占台账注释）
- Test: `test/terrain-system-check.cjs`

**Interfaces:**

- Consumes: Task 1 的 `bloom_cluster` 方块名。
- Produces: `BiomeId = ... | 'flower_forest'`；`BIOME_PROFILES.flower_forest`（`surface: 'grass'`、`filler: 'dirt'`、密集花床）；`DEFAULT_TERRAIN.treeDensity.flower_forest = 0.16`；新气候谓词。

- [ ] **Step 1: 写失败测试**（修改 `test/terrain-system-check.cjs`）

1. `biomes` 数组末尾加 `'flower_forest'`；两处 `biomes.length === 18` 改为 `19`；断言名「覆盖全部 18 个群系」改为 19。
2. 在 `NEW_BIOMES`（约 387 行）末尾加 `'flower_forest'`，使 treeDensity / profile 覆盖断言自动包含它。
3. 在级联契约 `NEW_BEFORE_OLD` 数组里加：

```js
[
  "t >= 0.35 && t <= 0.55 && m > 0.38 && m <= 0.45 && height <= SEA_LEVEL + 18) biome = 'flower_forest'",
  "m > 0.56) biome = 'forest'",
],
```

4. 可达性断言（约 586 行）标题 18→19；循环不变（`biomes.filter` 自动覆盖新群系）。
5. 植物白名单：`NATURAL_PLANTS` 段约 752 行的 `['plains', 'forest', 'taiga', 'jungle', 'snowy_taiga', 'birch_forest']` 加 `'flower_forest'`；`FLORA_RULES` 中 `lavender`、`buttercup`、`marigold`、`foxglove`、`violet`、`forget_me_not` 的值加 `|flower_forest`。
6. 追加专属配置断言：

```js
{
  const p = BIOME_PROFILES.flower_forest;
  ok('花之森林地表为草、填充为泥土', p && p.surface === 'grass' && p.filler === 'dirt');
  ok('花之森林有高密度花床', !!p && !!p.flowerBeds && p.flowerBeds.chance >= 0.25 && p.flowerBeds.radius >= 2);
  ok('花之森林树密度为 0.16', DEFAULT_TERRAIN.treeDensity.flower_forest === 0.16);
  ok(
    '花之森林配置含簇花',
    !!p && [...p.plants, ...(p.flowerBeds?.plants ?? [])].some((x) => x.name === 'bloom_cluster'),
  );
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm run test:snapshot && npm run test:terrain-system`
Expected: FAIL，首条为「群系配置表覆盖全部 19 个群系」。

- [ ] **Step 3: 定义群系**

在 `src/world/generator.ts`：

- `BiomeId` 联合类型末尾（`snowy_taiga` 之后）追加 `'flower_forest'`。
- `DEFAULT_TERRAIN.treeDensity` 末尾加 `flower_forest: 0.16,`。
- `BIOME_PROFILES` 表末尾追加 `flower_forest` 条目：`surface: 'grass'`、`filler: 'dirt'`、`clayChance/cactusChance/caneChance/pumpkinChance: 0`；`plants` 用高权重 `tall_grass` + 现有花（poppy / cornflower / lavender / buttercup / forget_me_not / oxeye_daisy / azure_bluet / tulip_*），总概率约 0.18，并含低权重 `bloom_cluster`；`flowerBeds: { chance: 0.3, radius: 3, plants: [...] }`；`trees` 用 `[{ species: 'oak', weight: 0.7 }, { species: 'birch', weight: 0.3 }]`。所有名字必须能在方块表解析。

- [ ] **Step 4: 插入气候谓词**

在 `base()` 的 `dark_forest` 分支之后、`birch_forest` 分支之前插入：

```ts
// 新：温和中湿的低地花海（从 plains 兜底域细分；m ≤ 0.45 不与 birch_forest 重叠）
else if (t >= 0.35 && t <= 0.55 && m > 0.38 && m <= 0.45 && height <= SEA_LEVEL + 18) biome = 'flower_forest';
```

并在「抢占台账」注释表补一行 `| flower_forest | plains | 温和中湿低地细分，旧谓词不动 |`。不得改动任何其他谓词字符串。

- [ ] **Step 5: 运行测试确认通过**

Run: `npm run test:snapshot && npm run test:terrain-system`
Expected: PASS；若「19 个群系都有地表实例」失败且缺失 `flower_forest`，按用户授权把湿度带细分为两段互不重叠的区间并合到同一 biome（例：`m > 0.38 && m <= 0.42` 与 `m > 0.42 && m <= 0.45`），重跑直至通过。

- [ ] **Step 6: 提交**

```bash
git add src/world/generator.ts test/terrain-system-check.cjs
git commit -m "feat(biome): add flower_forest profile and climate slot"
```

---

### Task 3: 花丘地形、公开高度、树落点与签名花保证

**Files:**

- Modify: `src/world/generator.ts`（新增私有 `flowerLift`；`surfaceHeight`；`columnInfo`；`makeContext` 两次循环与 `groundAt` 回退；`stageTrees` 树干；`stageDecorate` 签名花显式种植）
- Test: `test/terrain-system-check.cjs`

**Interfaces:**

- Consumes: Task 2 的 `'flower_forest'` 与方块名 `bloom_cluster`。
- Produces: `private flowerLift(wx: number, wz: number, biome: BiomeId): number`（返回 0 或 1..3）；`surfaceHeight(x, z): number` 与 `columnInfo(x, z).height` 返回抬升后地面；`biomeAt(x, z)` 仍返回原气候结果。

- [ ] **Step 1: 写失败测试**（追加一节到 `test/terrain-system-check.cjs`）

```js
{
  const { reg, gen } = make(777);
  const I = reg.byNameGet('bloom_cluster').id;
  let hill = null;
  const seen = new Set();
  for (let x = -192; x < 192 && !hill; x += 2) {
    for (let z = -192; z < 192; z += 2) {
      const b = gen.biomeAt(x, z);
      const lift = gen.surfaceHeight(x, z) - gen.height(x, z);
      seen.add(b);
      if (b === 'flower_forest' && lift > 0) {
        hill = { x, z, lift };
        break;
      }
    }
  }
  ok('找到带花丘的花之森林列', !!hill, hill ? JSON.stringify(hill) : 'none');

  if (hill) {
    ok('花丘抬升限制在 1..3', hill.lift >= 1 && hill.lift <= 3, `${hill.lift}`);
    ok('抬升后不超过 WORLD_HEIGHT-2', gen.surfaceHeight(hill.x, hill.z) <= H - 2);
    ok('公开高度与 columnInfo 一致', gen.columnInfo(hill.x, hill.z).height === gen.surfaceHeight(hill.x, hill.z));
    ok('气候群系不受花丘影响', gen.biomeAt(hill.x, hill.z) === 'flower_forest');
    const gen2 = make(777).gen;
    ok('花丘按世界坐标确定性', gen2.surfaceHeight(hill.x, hill.z) === gen.surfaceHeight(hill.x, hill.z));

    const cx = Math.floor(hill.x / CS);
    const cz = Math.floor(hill.z / CS);
    const data = chunk(gen, cx, cz);
    let bloomCount = 0;
    for (let i = 0; i < data.length; i++) if (data[i] === I) bloomCount++;
    ok('花丘所在的区块必有簇花', bloomCount > 0, `${bloomCount}`);
  }

  const other = [...seen].find((b) => b !== 'flower_forest' && b !== 'ocean' && b !== 'beach');
  if (other) {
    // 任取一个非花之森林列：公开高度必须等于原始高度
    let found = false;
    for (let x = -192; x < 192 && !found; x += 4) {
      for (let z = -192; z < 192; z += 4) {
        if (gen.biomeAt(x, z) === other) {
          ok('非花之森林群系不抬升', gen.surfaceHeight(x, z) === gen.height(x, z));
          found = true;
          break;
        }
      }
    }
  }
  const genSrc = fs.readFileSync(path.join(__dirname, '../src/world/generator.ts'), 'utf8');
  ok('树干落点使用 groundAt', genSrc.includes('const baseY = groundAt(wx, wz) + 1'));
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm run test:snapshot && npm run test:terrain-system`
Expected: FAIL，首条为「找到带花丘的花之森林列」（此时 `surfaceHeight === height`）。

- [ ] **Step 3: 实现 `flowerLift` 与公开高度**

在 `src/world/generator.ts`：

```ts
private flowerLift(wx: number, wz: number, biome: BiomeId): number {
  if (biome !== 'flower_forest') return 0;
  const n = this.biomeJitter.fbm2(wx / 11 + 333, wz / 11 - 77, 2);
  if (n <= 0.18) return 0;
  return Math.min(3, 1 + Math.floor((n - 0.18) * 6));
}
```

- `surfaceHeight(x, z)` 改为 `return Math.min(H - 2, this.height(x, z) + this.flowerLift(x, z, this.biomeAt(x, z)));`
- `columnInfo(x, z)` 返回的 `height` 改为 `surfaceHeight(x, z)`（其余字段仍来自 `base()`）。
- `base()` / `height()` / `biomeAt()` 不得调用 `flowerLift`。

- [ ] **Step 4: 花丘写回 context**

在 `makeContext` 第一遍循环里，对 `b.biome === 'flower_forest'` 的列计算 `const lift = this.flowerLift(wx, wz, b.biome);`，把 `heights[k]` 与 `cols[k].height` 都设为 `Math.min(H - 2, b.height + lift)`（先算 slope 所需 `heights` 再算 `cols`，顺序保持）。
`groundAt()` 的域外回退改为 `Math.min(H - 2, this.height(wx, wz) + this.flowerLift(wx, wz, this.biomeAt(wx, wz)))`。

- [ ] **Step 5: 树与签名花**

- `stageTrees` 把 `const baseY = b.height + 1;` 改为 `const baseY = groundAt(wx, wz) + 1;`（其他群系中 `groundAt === b.height`，行为不变）。
- 先在 `DefaultGenerator` 的 `this.ids` 显式映射（约 800 行）里追加 `bloom_cluster: id('bloom_cluster'),`——该映射不是从注册表自动展开的，不补则 `I.bloom_cluster` 为 `undefined`。
- `stageDecorate` 在花之森林分支中：当 `this.flowerLift(wx, wz, c.biome) >= 2` 且 `h + 1 < H` 时，在 `(wx, h + 1, wz)` 处写入 `I.bloom_cluster`；用确定性 hash 控制密度，但同一花丘上至少种下 1 朵（例如抬升==3 必种、抬升==2 用 `hash2i(wx, wz, 0xb100) < 0.6`）。不得覆盖已有树干或树叶（写入前检查目标格为空气）。

- [ ] **Step 6: 运行测试确认通过**

Run: `npm run test:snapshot && npm run test:terrain-system && npm run test:mesher`
Expected: PASS；`test:mesher` 的新植物 cross quad 不改变旧快照。

- [ ] **Step 7: 提交**

```bash
git add src/world/generator.ts test/terrain-system-check.cjs
git commit -m "feat(biome): deterministic flower hills with public height and signature blooms"
```

---

### Task 4: 文档同步、botany-rules 计数修复与整体验收

**Files:**

- Modify: `test/botany-rules-check.cjs`（新增方块后的计数同步，156–160、431 行）
- Modify: `src/world/generator.ts`（仅注释：11→19 群系计数、花床/簇花说明）
- Modify: `test/terrain-system-check.cjs`（仅注释：18→19、7→8 群系计数）
- Modify: `CHANGELOG.md`（顶部新增条目）
- Modify: `README.md`（「当前进行中」补一句花之森林）
- Modify: `docs/TESTING.md`（群系 18→19、方块 168→169）
- Modify: `docs/PROJECT-EXPERIENCE.md`（最大方块 id 180→181）
- Modify: `AGENTS.md`（测试矩阵计数同步，仅数字）

**Interfaces:**

- Consumes: Task 1–3 的全部产物。
- Produces: 文档与实现一致；版本号仍为 `1.6.0-beta.3` / `v1`。

- [ ] **Step 1: 修复 `test:botany-rules` 的旧计数**

Task 1 新增 id 181 后，`test/botany-rules-check.cjs` 仍有 3 处硬编码旧值，导致 `verify` 失败：
第 156–157 行「内置方块为 168 种」断言改为 169 并在说明里补「+ 簇花 1」；
第 160 行「内置最大 id 为 180（紫水晶矿石…）」改为 181（簇花）；
第 431 行「内置方块总数未变」改为 `=== 169`。
Run: `npm run test:botany-rules`
Expected: PASS（该文件全绿）。

- [ ] **Step 2: 同步文档**

`CHANGELOG.md` 顶部写：新增群系「花之森林」——花丘地形、密集花海、可采集簇花（id 181）；0 新依赖、版本不变。
`README.md` 的「当前进行中」句补入花之森林已合入（待发布）。
按 Global Constraints 的数字改 `docs/TESTING.md`、`docs/PROJECT-EXPERIENCE.md`、`AGENTS.md`。**不要改任何版本字面量**。
Task 2 审查的两条 Minor 也在此收尾：`src/world/generator.ts` 中「11 → 18 群系扩展」改为 19，`flower_forest` 条目里「成片效果由 flowerBeds 承担」改为准确表述（签名花密集种植由 `stageDecorate` 的花丘逻辑负责，花床负责混色）；`test/terrain-system-check.cjs` 注释里残留的 18/7 群系计数同步为 19/8。仅改注释，不改断言。

- [ ] **Step 3: 全量验收**

Run: `npm run verify`
Expected: 100% PASS（含 `check:version`、`test:snapshot`、`test:terrain-system`、`test:mesher` 与 Chromium 实景）。
若 Linux 无 GPU 环境导致 `test:smoke` 失败，按 AGENTS.md 用 `xvfb-run -a -s "-screen 0 1280x760x24" env MC_HEADLESS=0 MC_GL=desktop npm run test:smoke` 复核。

- [ ] **Step 4: 提交**

```bash
git add test/botany-rules-check.cjs CHANGELOG.md README.md docs/TESTING.md docs/PROJECT-EXPERIENCE.md AGENTS.md
git commit -m "docs: document flower_forest content update and refresh counts"
```

## Self-Review

- **Spec coverage:** §5.1–5.7 全部有对应任务：群系/谓词 Task 2、花丘/高度/树/签名花 Task 3、方块纹理 Task 1、测试 Task 1–3、文档 Task 4；版本不变由 Global Constraints + `check:version` 守卫。
- **Step scan:** 每步均为单一动作（写测试 / 跑失败 / 实现签名给定代码 / 跑通过 / 提交）。
- **Type consistency:** `flowerLift(wx, wz, biome)`、`surfaceHeight`、`columnInfo`、`bloom_cluster`、`flower_forest` 在各任务中名称一致。
- **Review Focus:** 五类风险分别由 Task 3（边界确定性、上限、树与刷怪）、Task 2（可达性）、Task 1（id/纹理稳定性）的断言覆盖。
- **Proportion:** 计划比设计文档稍长，但主要来自可执行的测试代码与命令，未写产品实现全文。
