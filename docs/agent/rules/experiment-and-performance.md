# 规则集 · 受控实验与性能（EXP）

> 规则索引：[README.md](README.md) · 背景材料：[docs/EXPERIMENTS.md](../../EXPERIMENTS.md)
> · [performance-optimizations.md](../../experience/performance-optimizations.md)

本册约束「看不出好不好」的改动怎么验证。渲染类改动没有直觉可依赖，必须做成可复现、
可对照的受控实验。

### EXP-001 · 画面类改动做成受控实验

**级别**：MUST

改通道归属、顶点布局、抗锯齿、后期处理这类「改完看不出好不好」的渲染改动，
先定四件事：**假设 / 对照 / 翻转方式 / 判据**，再用 `npm run test:experiment` 同页翻转
测量。设置与原始数据见 [docs/EXPERIMENTS.md](../../EXPERIMENTS.md)。

### EXP-002 · A/B 必须同页

**级别**：MUST

A/B 必须在同一页面内翻转，跨页区块集合不可比。对比前先证明两侧场景一致
（同一 seed、同一相机、同一区块集合、冻结水面与天空相位）。

### EXP-003 · 单独测噪声底

**级别**：MUST

任何测量都要先单独测噪声底：空场景下重复测量的波动幅度必须显著小于待测差异，
否则差异不可归因。实验脚本自带有效性闸门（含「噪声底必须为零」这类硬条件）。

### EXP-004 · 大二进制不入库

**级别**：MUST

大于 1MB 的媒体与产物不提交 git。演示动画用 WebP（`docs/assets/showcase.webp`），
其余放 Release / Artifacts。

### EXP-005 · 性能结论需真机复现

**级别**：SHOULD

软件渲染（llvmpipe）与 Xvfb 下的绝对 FPS 不可作数。以 p95、超时帧数、驻留几何、
`apply.peak` 为准，结论须在真机中端机上复现后才能写进文档结论。

### EXP-006 · 实验工具不挂 verify

**级别**：MUST

实验脚本产出数据与结论，不产出通过 / 失败判定，因此**不挂 `verify` 链**
（`test:experiment` / `test:experiment-post` / `test:experiment-gameplay` 等）。
回归守卫才挂 `verify`。两者混淆会让「测量工具」变成随机红灯源。

### EXP-007 · 优化先测不变再改

**级别**：MUST

先确认相关测试能捕捉回归，再改实现。mesher / light / chunkManager 有快照与等价性
测试覆盖；没有等价性断言的性能改动不得合入。

### EXP-008 · 回归守卫用结构量

**级别**：MUST

性能路径的守卫优先断言**结构量**（逐通道顶点总数、方块计数区间、阶段调用次数），
而不是毫秒数。结构量跨机器稳定，耗时跨机器漂移。正例：
`test/mesher-hotspot.test.ts` 断言逐通道顶点总数，毫秒只打印。
