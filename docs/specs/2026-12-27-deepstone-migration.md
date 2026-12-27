# 深岩之脉 · id 段与存档兼容说明（2026-12-27）

> 合并两份迁移口径：待合 PR #124 的「mod 起点 378→380」与本批次的「380→396」。
> 规格见 [2026-12-27-deepstone-design.md](2026-12-27-deepstone-design.md)；
> 执行计划见 [../plans/2026-12-27-deepstone.md](../plans/2026-12-27-deepstone.md)。

## 1. 当前账本（单一真源以代码为准）

| 项 | 值 | 真源 |
| --- | --- | --- |
| 内置方块 | 357 种 | `src/world/blocks.ts` 的 `registerBuiltinBlocks` |
| 内置最大 id | 395（熔核砖 `core_brick`） | 同上 |
| 下一个新内置 id | 396 | DATA-001「只追加」 |
| 378 / 379 | **预留空洞**（原版体验附魔台 / 铁砧，PR #124） | 本说明 |
| 深岩之脉段 | 380~395（16 方块） | 本批次 |
| `MOD_BLOCK_ID_START` | 396 | `src/world/blocks.ts` |
| `MOD_BLOCK_ID_CAPACITY` | 65140（396~65535） | 同上 |
| 内置 painter / 合计已用 tile | 518 / 554（含插件植物 36） | `src/gfx/atlas.ts` / `scripts/mod-schema.mjs` |
| 图集余量 | 3542（下限守卫 1024） | `ATLAS_CAPACITY - ATLAS_USED_TILES_BASELINE` |

## 2. 为什么留 378 / 379 两个空洞

`main` 上的 `MOD_BLOCK_ID_START` 原本是 378。PR #124（原版体验收口）要在末位追加
附魔台（378）与铁砧（379），把起点推到 380。本批次若从 378 起，会在 #124 合并时撞车。
因此**从 380 起末位追加**，保留 378 / 379 给 #124；`MOD_BLOCK_ID_START` 直接顺延到 396。

这不是重排：既有 1~377 的 id 与名字映射一字未动，`edits` 差分仍按原 id 指向原方块。

## 3. 两次起点顺延的叠加风险

| 起点 | 谁把它推到这里 | 对存档的影响 |
| --- | --- | --- |
| 378 | 1.6.10-beta.2 基线 | 已有实验性 mod 可能从这里开始分配方块 id |
| 380 | PR #124（附魔台 / 铁砧） | 按 378 / 379 分配过的插件方块会与内置方块冲突 |
| 396 | 深岩之脉（本批次） | 按 380~395 分配过的插件方块会再次错位 |

`allocateModId` 从 `MOD_BLOCK_ID_START` 起按注册顺序扫描空位，所以**同一个 mod 在不同版本里
拿到的 id 会变**。联机 edit log 用 `id|0x10000` 位打包，两端分配结果必须一致；版本不同的两端
不能混跑同一房间。

## 4. 处理方式（不改存档格式、不新增字段）

- **v3 存档 `palette` 两阶段解析**：`stageEdits` 只暂存 palette + 索引，插件启用后
  `commitStagedEdits` 才按方块名解析；新增的 16 个内置名可经 palette 正常解析。
- **内置优先**：注册表里 380~395 已占用，mod 分配器不会再把这段分给插件；旧档若在这些 id 上
  记录了「插件方块」语义，载入后会被解释成新的内置方块（视觉 / 掉落不同，但不会崩溃、不会截断）。
- **建议**：受影响的是实验性插件存档，清理后重新启用插件即可；正式存档只有按 id 记录的
  `edits` 差分，内置 1~377 未动，无需迁移。
- **默认世界逐位不变**：地下带装饰只在 `?deepstone=1` 开启，默认关闭时 `gen-hash` / Worker
  复刻 / 视觉回归全部零影响（由 `test:deepstone-content` 断言）。

## 5. 机械守卫

`test:ids`（`test/block-id-budget.test.ts`）、`test:registry-namespace`、
`test:terrain-system`、`test:deepstone-content`、`check:docs`、`check:mods` 共同守护上述账本；
新增 id 必须先改账本，避免内置段悄悄侵占 mod 区间（DATA-001 / DATA-002 / DOC-006）。
