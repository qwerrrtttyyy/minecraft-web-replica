# 硬规则：生态与掉落

> 索引：[PROJECT-EXPERIENCE.md](../PROJECT-EXPERIENCE.md) · 基线命令单表：[AGENTS.md](../../AGENTS.md#1-常用命令)

## 确定性掉落（硬规则只管掉落判定）

掉落判定只能走 `rollDrops()`（`src/world/drops.ts`），可见掉落物的散开 / 加权抽取走
`dropHash(seed, source, index)`（`src/world/dropLogic.ts`），禁止在掉落路径再写 `Math.random`；
来源标识用 `b:x,y,z` / `e:id:serial` 保证同 seed 可复现。**范围澄清**：既有实体 AI 的游荡 /
生成坐标 `Math.random()` 属技术债，本轮不动，也不承诺跨会话复现；不要把「禁止新增 `Math.random`」
误读成要重构既有 AI / 生成坐标。

## 新纯数据模块编译进快照

`ecology.ts` / `soil.ts` / `drops.ts` / `compost.ts` 被 `botany.ts` / `blocks.ts` 传递引入，
`tuning.ts` / `breeding.ts` 被 `dropLogic.ts` / `entity.ts` 传递引入，tsc 快照会自动包含；
需要被测试直接 require 的入口才显式加进 `scripts/build-test-snapshot.mjs` 的 `entries`——
`dropLogic.ts`（纯逻辑、无 three / DOM）与 `droppedItem.ts`（依赖 three，供 `test:drop` 注入暂停回归）
已显式登记，和 `entity.ts` / `models.ts` 一样。

## 生态状态存档

`SaveData.botany` / `dayCount` 是可选字段，旧档缺省必须仍通过 `validateSave`；
`restoreEcology()` 对坏档逐条丢弃不抛错。堆肥等级不进存档（编码在 block id 里，走 `world.edits`）。

## compost:change 必须标脏

`World.setBlock` 不发 `block:place`，堆肥等级变化必须显式发 `compost:change`，autosave 插件已监听；
新增类似的「仅 setBlock 的状态变化」时同样处理。

## 生态扩展点

插件植物通过 `CraftAPI.botany.registerPlant/registerRule` 接入，`Botany` 只在内置规则全部未命中时
按方块 id 兜底分派；禁止把插件植物写进 `PLANT_TRAITS` / `BotanyIds`，也不要为单个插件植物加 `if` 分支。
插件停用必须按 owner 注销规则与特性，规则写入统一走 `PlantRuleContext`（自带 `plant:grow` 事件）。
