# 硬规则：版本与发布

> 索引：[PROJECT-EXPERIENCE.md](../PROJECT-EXPERIENCE.md) · 基线命令单表：[AGENTS.md](../../AGENTS.md#1-常用命令)

## 版本双轨单一来源

`src/core/version.ts` 是唯一来源——`VERSION`（非正式版 `X.Y.Z`）与 `RELEASE`（正式版 `vN`）分开维护；
`package.json` 只跟 `VERSION` 一致，README 必须含两行版本标记。`npm run check:version` 机械校验
双轨格式、一致性与源码唯一版本源。日常迭代只动 `VERSION`，`RELEASE` 仅在发布正式版时推进；
Git 标签统一带 `v`：正式版打 `vN`，历史迭代标签为 `vX.Y.Z`（`v1.3.0` / `v1.3.1`）。

## 版本 bump 与断言同步同 commit

任何推进 `VERSION` 的 commit 必须同 commit 更新所有断言版本号的位置（测试 / README / 文档），
禁止拆成两个 commit；版本断言一律动态读 `package.json` / `version.ts`，断言中禁止硬编码版本字面量
（2026-11-15 v1.4.2 教训：bump 未同步断言，main `verify` 红掉）。

## 一次只合一个 PR，绿了再下一个

合并队列按 PR 编号一次处理一个，每次合并后立即在 main 跑全量 `npm run verify` 回归，
绿了才合下一个；禁止批量合入。细则见
[RUNBOOK「合并与发布纪律」](../agent/RUNBOOK.md#合并与发布纪律铁律)。

## tag 与 Release 成对

打 tag 的同时创建对应 GitHub Release（标题 `vX.Y.Z 预发布  <主题>` / `vN 正式版  <主题>`，
正文含自上一 tag 的 changelog 与验证情况），禁止裸 tag。
