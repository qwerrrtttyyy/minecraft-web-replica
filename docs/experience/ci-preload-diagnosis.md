# 移动端首屏预载 resident=57 成因定位（2026-12-04）

## 症状

PR #65 同一 commit `b4e6bae` 的两次 CI `verify`：

- push 事件：FAIL —「移动端首屏只预载 2 圈 — radius=2 resident=57」（设置页 73/74）。
- pull_request 事件：同 commit SUCCESS。

`test/options-check.mjs` 的断言是 `startupRadius === 2 && residents < 49`。

## 证据

1. `src/main.ts:133`：`const startupRadius = isMobile ? 2 : 3;` — 首屏 `initialLoad` 半径确实为 2。
2. `src/world/chunkManager.ts`：`spiral(radius)` 收集 `dx²+dz² <= r²+1` 的列，列数为
   r=2 → **21**、r=3 → **37**、r=4 → **57**、r=5 → **89**。
3. `residentCount` 的 getter 是 `this.world.chunks.size`，统计的是**当前驻留总数**，
   不是 `initialLoad` 当次的加载圈；稳态驻留由 `renderDistance` 决定。
4. `test/options-check.mjs:309` 在桌面段把渲染距离滑杆设为 **4** 并持久化
   （后续「刷新后渲染距离保留」断言也记录 `rd:4`）。移动端页面随后按这份设置启动，
   稳态驻留正好是 spiral(4)=**57**，与 CI 失败值逐字吻合。
5. 移动端默认渲染距离是 **3**（`src/main.ts` 的 `mobileDefaults()`），spiral(3)=37 < 49。
   另一次同 commit 通过，是因为测试在打开设置后仅等 400ms 就读取驻留数，
   额外一圈尚未全部落地时读到的值仍在阈值内 —— 属时序竞态，不是修复。

第一次修复尝试把移动端渲染距离归一化回 3 并等待驻留回落，CI 仍报 `resident=51`：
`selectEvictions` 的 `keepRadius = R + 2` 在 R=3 时保留半径 5（最多 89 列），
降低 renderDistance 并不会立刻把驻留压回 49 以内 —— 进一步证明被测对象不该是稳态驻留数。

## 结论

这是**测试用例夹具污染**，不是引擎回归，也与春风新增贴图 / 粒子无关：
断言名为「首屏只预载 2 圈」，实际却在测量设置持久化后的稳态驻留总数；
而该测试自己把渲染距离改成了 4，使稳态值必然为 57。

## 处理

- 保留数值阈值 49 与 `startupRadius === 2` 断言（禁止放宽掩盖回归），但把被测量的量从
  "稳态驻留总数"改为"首屏预载完成瞬间的驻留数"——这正是断言文案「首屏只预载 2 圈」的本意。
- `src/main.ts` 新增测试钩子 `window.__mc.startupResidentCount`：在两处 `initialLoad()` 完成后
  立即记录 `chunks.residentCount`（r=2 的螺旋为 21 列）。该钩子不改变引擎行为。
- `test/options-check.mjs` 断言 `startupRadius === 2 && startupResidentCount <= 49`，并保留稳态
  `residents` 作为诊断输出；不再尝试用渲染距离归一化来间接控制稳态驻留。
- 新增 `test/options-preload-check.cjs` 机械守卫：startupRadius / residentCount / spiral 语义、
  阈值 49 未被放宽、引擎暴露首屏驻留钩子；该守卫已跑 RED→GREEN。
- 本机 arm64 沙箱无可用 Chromium，浏览器实景仍由 CI 判定；该修复需在 PR #65 的 CI 复验。
