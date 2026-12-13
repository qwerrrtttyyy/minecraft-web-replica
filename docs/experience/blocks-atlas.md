# 硬规则：方块 / 地形 / 图集

> 索引：[PROJECT-EXPERIENCE.md](../PROJECT-EXPERIENCE.md) · 基线命令单表：[AGENTS.md](../../AGENTS.md#1-常用命令)

## 方块 id 只追加

内置方块 id 不能调整或重排，否则旧存档 `edits` 差分指向错误方块。新方块只能末位追加且
id 必须 1..65535（`Uint16Array` 存储）；新增后同步 `test/terrain-system.test.ts` 的 id 断言与
`docs/TESTING.md`。插件扩展植物显式固定 id（见 `botanyContent.ts`），其余内置方块均为末位追加：
后续新增内置方块要显式指定 id 并避开 mod 分配器已占的槽位。当前内置最大 id 为 **332**
（`malachite_ore`，铜矿工艺与青铜时代段 315~332），新内置方块从 **333** 起；各段占用：
159~164 / 181~188 / 190~197 插件植物、198~200 极寒冰、201~229 深邃之海、230~255 热带风光、
256~280 荒芜的大陆、281~290 沙漠与绿洲、291~294 草原生态、295~306 山地之王 / 遥远的地平线、
307~314 内置插件「飘摇的植物」。数字以 `src/world/blocks.ts` 为唯一真源，
`scripts/check-docs.mjs` 会从源码推导最大 id 与 mod 起点并核对 README / AGENTS / 本页。

**mod 方块走命名空间注册，不再硬编码 id**：`name` 含 `:`（`<modid>:<name>`）即视为 mod 方块，
`BlockRegistry.register` 会从 **MOD_BLOCK_ID_START（当前 333）** 起按注册调用顺序自动分配
（333~65535 共 65203 个槽位，用尽抛错）；
传 `id` 直接抛错。名字本身是唯一键（`byNameGet` 精确匹配）。分配确定性是硬要求——多人联机
edit log 用 `id|0x10000` 位打包（id 占低 16 位、system 标志在 bit16），两端顺序不一致会静默错乱。存档 v3 的 `edits` 按 palette 存名字，
所以数字 id 可跨版本重排（同一构建内必须稳定）。裸名内置方块仍走显式 id / 自增位，行为不变。

## 地形规则进配置表 + 阶段顺序是契约

地表 / 填充 / 花草 / 浅滩黏土 / 仙人掌 / 甘蔗写在 `BIOME_PROFILES`；生成阶段顺序
（`TERRAIN_STAGES`）是契约，不要随意插入新阶段。

## 图集 tile 只追加

图集 64×64=4096 槽，新 painter 必须注册在全部既有 painter **之后**，既有 tile 索引保持不变，
否则旧存档 `edits` 指向的方块几何错位。方块 id 同样只追加。当前内置方块总数 296、内置 id 到 332
（以 `src/world/blocks.ts` 为准），图集既有索引不变。新增内容段的纹理全部注册在构造函数末尾、
`let i = 0` 索引冻结之前。

## 新增群系的可达性契约（1.6.6 沙漠与绿洲复盘）

新群系谓词「能写进去」不等于「seed 777 采样区真能采到」。`test:terrain-system` 与 `test:desert`
都用固定 seed（777）扫 ±12 区块断言每个群系都有地表实例，群系判定是**级联抢占**——
新谓词若被级联前段（mesa / volcano / alpine / jungle / savanna…）先落格就会「零实例」，测试直接挂。

两个可靠姿势（本次 `desert_dunes` 踩坑 3 次后定稿）：

1. **从既有群系窗口抽稀**：像海洋分层（`if (biome === 'ocean') {...}` 后处理改写）那样，
   在级联**全部结束后**对已落格的 biome 做后处理改写。`desert_dunes` = desert 窗口里列哈希
   `<0.06` 的子集——既有 desert 占比不变（94%），dunes 是它的稀有子集（6%），**绝不在级联
   中间插一个独立 `if (biome === 'desert') {...}` 去改 `biome`**，那会打断 `else if` 链让 cherry
   / jungle 全部错判（实测 `desert=0`、`dd` 计数错乱）。
2. **列哈希「岛化」**：oasis 用 `t>0.55 && m>0.5 && hash2i(x,z,seed) < 0.08` 把「暖湿格」
   抽成稀疏的绿洲岛，避免全图泛化。哈希 seed 要单独挑一个既有谓词没用的盐值。

诊断手段：写一个临时 `biomeprobe.test.ts` 扫 seed 777 ±192 列 `columnInfo`，统计各阈值
（t / m / height）下的候选格数与当前 `biomeAt` 赢家分布，**先确认目标窗口非空再写谓词**。
本次 `m<0.18` 的极干窗口在 777 采样区是空的（被 alpine / mesa 先占），改成「从 desert 抽稀」才稳。

数值 / 系统进 `core/desertTuning.ts` 而非 `core/tuning.ts`：tuning.ts 是多分支合并热点，
新内容数值块隔离成独立文件能把合并冲突面降到 0（本次 `desertHeat` / `sandStorm` 数值全在这）。
