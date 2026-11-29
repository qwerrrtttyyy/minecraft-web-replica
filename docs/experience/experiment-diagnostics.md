# 硬规则：实验与诊断

> 索引：[PROJECT-EXPERIENCE.md](../PROJECT-EXPERIENCE.md) · 基线命令单表：[AGENTS.md](../../AGENTS.md#1-常用命令)

## 诊断

新增高风险不变量时，优先在 `src/diagnostics/RuntimeDiagnostics.ts` 增加检查，并在
`test/diagnostics-check.cjs` 补一条注入式回归。

## 画面类改动必须做成受控实验

只要是「改完看不出好不好」的渲染改动，先写清楚假设 / 对照 / 翻转方式 / 判据，再动手。
A/B 必须在**同一页内翻转变量**，因为区块流式加载的最终集合随帧率漂移；对比前要证明场景一致
（顶点总数 / 逐通道 mesh 数 / 分辨率 / 摆放数），并单独测一次「噪声底」（什么都不翻的重复测量），
噪声底不为零则所有「零差异」结论作废。测量工具不挂进 `verify`（它慢且受机器影响），
但必须自带有效性闸门并非零退出。实操见 `test/experiment-3d.mjs` 与
[EXPERIMENTS.md](../EXPERIMENTS.md)。

## 冻结场景不是「把 system 过滤掉」

`main.ts` 注册的是**闭包** system（内部自己调 `chunks.update` / `sky.update`），按对象引用过滤无效，
必须整体替换 `engine.systems`；且 `chunks.waterTime` / `sky.localTime` 是持续动画，冻结时要归零再
`sky.update(0,0)`，否则两次探针不是同一帧。

## 大二进制不入库

禁止向 git 提交 >1MB 的二进制（演示动画 / 视频 / 打包产物等）。演示媒体优先转成 animated WebP
（README 首屏 `docs/assets/showcase.webp`），否则放 GitHub Release 资产或 Actions Artifacts；
录制与压缩流程见 `.github/workflows/showcase.yml`。
