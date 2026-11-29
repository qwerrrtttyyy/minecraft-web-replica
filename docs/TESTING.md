# 测试体系

`scripts/test-suites.mjs` 是**唯一清单**：`npm run verify`、CI 的 7 个阶段、本文都以它为准。
不要在 `package.json`、workflow 或文档里再复制第二份命令链——`node scripts/run-verify.mjs --check`
会校验清单引用的 script / 文件存在、所有 `test:*` 入口都有归属、没有孤儿测试脚本。

## 常用命令

```bash
npm run verify          # 全量：gate → build → kernel → engine → content → gameplay → browser
npm run verify:node     # 不含浏览器实景（本地 / 无 GPU 环境）
npm run verify:browser  # gate + build + browser
npm run verify:logic    # 跳过静态门禁，只跑纯逻辑链
npm run verify:list     # 打印当前清单（唯一权威顺序，--json 可机读）
npm run verify:check    # 清单一致性自检

node scripts/run-verify.mjs --group engine      # 只跑一组（CI 阶段用）
node scripts/run-verify.mjs --only services     # 只跑一个用例
node scripts/run-verify.mjs --dry-run           # 只打印命令
node scripts/run-verify.mjs --keep-going       # 失败后继续跑完并汇总
```

执行器 `scripts/run-verify.mjs` 按组顺序串行运行，任一用例失败即非零退出（默认遇错即停）。
每条用例的耗时与结果写入 `test/artifacts/`：全量运行写 `verify-results.json`，
`--group` / `--profile` / `--only` 分别写 `verify-results-group-<组>.json` /
`verify-results-profile-<名>.json` / `verify-results-only-<用例>.json`，避免 CI 的 7 个分组互相覆盖。
这些文件与实景截图一并被 CI 上传。

## 七个分组

| 组         | 内容                                                                              | 环境             |
| ---------- | --------------------------------------------------------------------------------- | ---------------- |
| `gate`     | 版本一致性 / 清单自检 / 权限表 / WASM 完整性 / Biome lint + check / tsgo 类型检查 | Node             |
| `build`    | 单文件 `dist/index.html` 构建、从当前 TS 源码重建 CJS 快照                        | Node             |
| `kernel`   | 火焰性能守卫 / 掉落物 / AI / WASM 后端 / 插件体系 / TypedArray 网格               | Node（依赖快照） |
| `engine`   | 生存与地形 / Vitest 全量 / 光照 / 网格 / 服务 / 诊断 / 天候 / 区块驻留            | Node（依赖快照） |
| `content`  | 3D 实验 / 静态结构 / 摄影模式                                                     | Node（依赖快照） |
| `gameplay` | 手感 / 植物 / 能量 / 杂交 / 合成 / 装备 / 扩展点 / 熔炉                           | Node（依赖快照） |
| `browser`  | 冒烟（桌面 + 移动端）/ 设置页 / 移动组合 / 像素视觉                               | Chromium + Xvfb  |

所有依赖快照的用例都排在 `build` 组之后；`browser` 整组必须在**同一个** `xvfb-run` 会话内，
否则 `test:options` / `test:mobile` / `test:visual` 会丢失 `$DISPLAY`。

## 三层测试

- **Vitest**：`test/**/*.test.ts` 直接消费 `src` TS，不吃 CJS 快照；`isolate: true`（注册表 / 配方表
  是可变单例，关隔离会出现「单跑通过、全量偶发失败」），`pool: 'threads'`。
  `vitest.config.ts` 已配好 v8 覆盖率（输出 `test/artifacts/coverage/`）；安装可选依赖
  `@vitest/coverage-v8` 后执行 `npx vitest run --coverage` 即可生成报告。
- **CJS 断言脚本**：`*-check.cjs` / `*-check.mjs` 依赖 `test:snapshot` 现场编译的产物，
  由清单统一编排；`test:vitest` 不覆盖的部分主要靠这一层。
- **浏览器实景**：`puppeteer-core` + 软件 WebGL，固定 seed=2026，条件轮询等世界收敛，
  禁止固定长 sleep。

## 新增测试的流程

1. 写用例；纯逻辑的新入口登记进 `scripts/build-test-snapshot.mjs` 的 `entries`。
2. 在 `scripts/test-suites.mjs` 的 `SUITES` 加一条 `{ id, group, cmd, label }`；
   单组调试入口放 `package.json` 的 `test:*`。
3. 跑 `npm run verify:check`：漏登记入口、孤儿脚本、缺失 script 都会直接失败。
4. 实验 / 环境变体 / 兼容别名不进全量链的，写进清单的 `MANUAL` 并注明原因；
   fixture / 探针 / 基准文件写进 `TOOLS`。
5. 浏览器组只加断言，不要拆散 `xvfb-run` 会话。

`MANUAL` 里的手动入口都有 `npm run` 单组入口，但不进 `verify`，分三类：实验 / 环境变体
（`test:smoke:xvfb`、`test:experiment*`）、与 `test:vitest` 覆盖重叠的旧 CJS 脚本
（`test:ai` / `test:crafting` / `test:jei:vitest`），以及需要 `three` 运行时依赖、
尚未在完整依赖下验证过的 `test:content`（验证通过后再编入 `content` 组）。

## 快照机制

`scripts/build-test-snapshot.mjs` 用项目自己的 `tsgo` 把纯逻辑入口编译到
`test/logic/` 与 `test/terrain-logic/`，再写入 `{"type":"commonjs"}`。
两个目录都在 `.gitignore` 中，**不要手改、也不要提交**；唯一作用是让 Node 测试
跑在最新 TS 源码上，杜绝「测试通过但源码已改」。测试里统一 require
`./terrain-logic/...` 或 `./logic/...`。

## 存档 v2 生态回归哨兵

`Botany.serializeEcology()` 产出 `{ v: 2, plants, soil, strains }`，而旧版
`validateSave` 只认 `v: 1`，会把整份存档判为坏档并隔离、按新世界开局（植物能量 / 品系全丢）。
修复后有三层回归，改动存档 schema 时不要删：

- `test:services`：v2 + strains 通过校验、`strains` 缺省按「无品系」接受、
  坏 strains 被拒绝、`collectSave` 形状的 JSON 往返保留生态 / 熔炉字段。
- `test:crossbreed`：`serializeEcology()` 的真实产物直接喂给 `validateSave`。
- `test:smoke`：导出存档断言 `botany.v === 2 && Array.isArray(strains)`，
  重载后断言 `.title-buttons` 里真的出现「继续游戏（…）」按钮。必须限定标题屏容器——
  暂停菜单也有一个常驻 DOM 的「继续游戏」按钮，用全局 `.mc-btn-big` 会形成假阳性；
  只检查 localStorage key 存在同样不能证明读档成功。

## 当前内容口径

以下数字以测试断言为准，新增方块 / 配方后同步更正本节与对应测试组描述：

| 项目         | 当前值                                                                     | 断言出处              |
| ------------ | -------------------------------------------------------------------------- | --------------------- |
| 内置方块总数 | 168（141 基线 + 内容植物 11 + 铜 / 树种 5 + 砂岩 4 + 火光地基 4 + 矿产 3） | `test:terrain-system` |
| 方块 id 上限 | 180（插件植物占 159~164 与 181~184，内置 id 未动）                         | `test:terrain-system` |
| 合成配方     | 58                                                                         | `test:crafting`       |
| 装备配方     | 41                                                                         | `test:crafting`       |
| 熔炼配方     | 16                                                                         | `test:smelting`       |

内置扩展包含 10 种插件植物（159~164 / 181~184，后者为补移植的攀墙藤 / 缢丝花 /
风信草 / 日晷花）与 8 条生态规则，由 `test:botany-rules` 断言 id 末位追加与确定性行为。

## 固定种子与确定性

| 种子            | 用途                                    |
| --------------- | --------------------------------------- |
| 2026            | 实景 / 视觉回归（出生点稳定、群系多样） |
| 777             | `terrain-system` 大范围扫描             |
| 4242            | `terrain-check` 群系多样性 / 矿石分层   |
| 20261115        | `botany` / `plant-energy` 平坦测试世界  |
| 120 以内多 seed | 跨区块树冠双向连续性                    |

确定性硬规则只约束**掉落判定**（`dropHash(seed, source, index)`，禁止新增 `Math.random()`）；
既有实体 AI 游荡 / 生成坐标的 `Math.random()` 属技术债，不作为回归断言目标。
新增自然方块时，在 `terrain-system-check.cjs` 断言「固定种子 + 固定半径内一定出现」，
不要放宽成「偶尔出现」。数值集中在 `src/core/tuning.ts`。

## 浏览器环境

无 GPU 的 Linux / CI：

```bash
CHROME_PATH=/usr/bin/chromium MC_HEADLESS=0 MC_GL=desktop \
  xvfb-run -a -s "-screen 0 1280x760x24" node scripts/run-verify.mjs --group browser
```

- `MC_HEADLESS=0` 走 Xvfb；`MC_GL=desktop` 用 Mesa 桌面 GL；纯 headless 需要
  `--enable-unsafe-swiftshader`（脚本已内置）。
- 截图、`results.json`、`verify-results.json` 写入 `test/artifacts/`（已 gitignore）。
- 触控 / 横屏断言依赖 Chromium 的触控合成与 `screen.orientation.lock`；换裁剪版浏览器
  构建时先比对同版本输出再判断是否回归。

预期计数以脚本实际输出为准（`合计 N 项，失败 M 项`）。

## 新增测试的硬规则

1. 纯逻辑优先：能放进 Node 的规则不要放进浏览器组。
2. 新方块 / 群系 / 生成阶段同步更新 `test:terrain-system`；生长 / 蔓延 / 枯萎规则同步
   `test:botany`；代谢 / 能量 / 采集产物同步 `test:plant-energy`。
3. 插件生态规则 / 扩展植物同步 `test:botany-rules`，并登记快照 `entries`。
4. 修复真实缺陷时补一条能复现该缺陷的回归，而不是只改实现。
5. 断言输出带可诊断信息（坐标、种子、实际值），失败时无需加日志重跑。
6. 不提交 `test/logic`、`test/terrain-logic`、`test/artifacts`、`dist`。
7. 掉落 / 繁殖判定必须可复现，新增随机性走 `dropHash` / `createRng`。
8. 图集新增纹理追加在全部既有 painter 之后，既有 tile 索引不变；方块 id 只追加。
   新增后同步 `test:terrain-system` 的 id / tile 断言、本文「当前内容口径」，
   并在 `scripts/test-suites.mjs` 里确认对应用例仍被清单引用。
