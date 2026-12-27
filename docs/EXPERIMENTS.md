# 3D 优化实验（第 2 轮）

第 2 轮优化不做「拍脑袋调参」，先把三个候选改动做成**受控实验**：
每个改动都有假设、对照、翻转方式与判据，数据全部来自浏览器实景（headless Chromium + SwiftShader），
原始数据落在 `test/artifacts/experiment-3d.json`。

- 复现：`npm run build && npm run test:experiment`（**不在 `verify` 链里**，它是测量工具，不是回归门禁）
- 脚本：`test/experiment-3d.mjs`
- 环境：渲染距离 3、seed 2026、creative、1280×760

---

## 1. 实验设置

### 1.1 为什么必须「受控」

区块流式加载的最终集合随帧率漂移（生成有每帧预算），云在漂移、水在波动、
botany 会种树、粒子在动。**不把这些停掉，任何两帧画面都不相同，A/B 无从谈起。**
所以脚本在进世界后做了五件事：

| 步骤            | 做法                                                                                                          | 目的                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 换最小系统组    | 进世界后**第一件事**就是把 `engine.systems` 换成只留 `chunks` 一项                                            | `main.ts` 注册的是**闭包** system，按对象引用过滤无效，必须整组替换；botany / 物理 / 粒子都会改写世界                                |
| 等出生点收敛    | 等区块数 / 已网格数 / 脏队列 / 在途任务连续 4 s 不变                                                          | 流式加载按每帧预算推进，不收敛就往下走，两个页面的起点就不同                                                                         |
| 钉场景          | 玩家与相机固定在 `(8, surfaceHeight(8,8)+1.02, 8)`，`yaw 0.65 / pitch -0.06`，`dayTime 0.32`、`dayLength 1e6` | 落地位置会随物理帧时序漂移，两个页面的中心区块就不同                                                                                 |
| 裁剪 + 强制生成 | 先删掉渲染半径外的残留区块（复刻引擎自己的卸载步骤），再一次性 `ensureChunk` 整个半径                         | 出生点附近残留几个「已生成 / 已网格化」的区块取决于传送前那几帧的时序（实测 6 / 10 个），两页不同；裁掉后场景是确定性的 (2R+1)² = 49 |
| 冻结            | `engine.systems = []`，并把 `chunks.waterTime` / `sky.localTime` 归零后再 `sky.update(0,0)`                   | 水面微波与云/星相位是持续动画；归零后两次探针才是同一帧画面                                                                          |

前三步的顺序不能换：先收敛再钉点，否则「钉点之前」生成的集合随帧率漂移；
先裁剪再强制生成，否则残留会让 `gen` / `verts` 两个页面不一致（场景一致性闸门就是为此设的）。

> 冻结后渲染循环仍在跑，所以**帧率依然是真实渲染成本**，不是暂停时的空转。

光源阵列：以玩家为中心的 **7×7 区块**，每块中心摆一块萤石 + 一支火把（49 个）。
目的是让 E3 的对照路径必然产生 49 个独立 emissive mesh，A/B 才有东西可比。

### 1.2 度量

| 指标                                   | 采集方式                                                   | 用途                                 |
| -------------------------------------- | ---------------------------------------------------------- | ------------------------------------ |
| 帧率                                   | 页面内 rAF 计 2.5 s 帧数                                   | 端到端成本（软件渲染下即填充率成本） |
| `renderMs`                             | 连续 10 次强制 `renderer.render` 取均值                    | 渲染 CPU 成本的代理                  |
| draw calls / triangles / programs      | 强制渲染后读 `renderer.info`                               | 结构收益                             |
| 逐通道 mesh 数 / 顶点数 / 顶点缓冲字节 | 遍历 `chunks.meshes`，按 `attribute.array.byteLength` 累加 | 几何体量                             |
| 像素签名                               | 归一化坐标上抽 96×54 点，读 RGB                            | A/B 画面等价性                       |
| 噪声底                                 | B→D：同页重复测量，什么都不翻                              | 证明「零差异」不是测量失效           |

**像素签名必须在归一化坐标上抽样**：SSAA 会改变 `drawingBuffer` 尺寸，
按像素步长抽样会把「分辨率不同」误判成「画面不同」。

### 1.3 Arm 与对照

| Arm    | 内容                              | 翻转方式                                  | 对照                                           |
| ------ | --------------------------------- | ----------------------------------------- | ---------------------------------------------- |
| **E1** | 顶点属性打包：每顶点 60 B → 44 B  | **无运行时开关**（结构改动）              | 靠 `test/mesher` 的逐顶点等价断言 + 实测字节数 |
| **E2** | 抗锯齿分档 `?aa=off\|msaa\|ssaa`  | SSAA：同页改 `pixelRatio`；MSAA：单独开页 | 同页 B→C / 跨页 B→M                            |
| **E3** | 自发光并入不透明通道（`aTint=2`） | 同页改 `mergeEmissiveOption`              | `?emerge=0` 保留并入前的独立 emissive 通道     |

同页扫描（`main` 页）：

| 编号 | emerge             | pixelRatio | 角色                    |
| ---- | ------------------ | ---------- | ----------------------- |
| A    | 0                  | 1.0        | 对照（第 1 轮渲染行为） |
| B    | 1                  | 1.0        | E3                      |
| C    | 1                  | 1.5        | E2 / SSAA               |
| D    | 1                  | 1.0        | 回到 B，噪声底          |
| M    | 1（`?aa=msaa` 页） | 1.0        | E2 / MSAA               |

---

## 2. 假设与结果

### E1 顶点属性打包（60 B → 44 B / 顶点）

**假设**：把 `colors`(3) + `aTileRect`(4) 收成 `aShade`(1) + `aTileOrigin`(2)，
字节数下降而画面不变。

**为什么不给运行时开关**：两种顶点布局跨 Worker 边界传输意味着网格化与传输代码近乎翻倍，
只为多一点实验信息不划算。它的证据是**结构测量 + 逐顶点等价断言**。

**结果**：

| 项           | 值                                                                                                    |
| ------------ | ----------------------------------------------------------------------------------------------------- |
| 每顶点字节   | **44.0 B**（旧布局 60 B，-26.7%）                                                                     |
| 顶点布局     | `position(3) + uv(2) + shade(1) + light(2) + tile(2) + flags(1)`                                      |
| 实测顶点缓冲 | 11,863,984 B / 269,636 顶点                                                                           |
| 等价性       | `test/mesher` 51 项全过：Greedy 与逐面的覆盖 / 亮度 / tile 一致；自发光「并入 vs 独立通道」逐顶点一致 |

**结论**：成立。收益是显存与带宽，代价为零（无新增属性、无新增 draw call）。

### E2 抗锯齿分档

> 1.6.11 P2 起 SSAA 已撤销：`?aa` 只剩 `off|msaa`，像素比恒定，不可运行时改倍率。
> 以下数据为历史记录（存档性质，不再复测）。

**假设**：`?aa=` 三档可切换，MSAA / SSAA 都能被观测到画面差异与帧率代价。

**结果**：

| 档                  | 帧率 | 分辨率        | 像素差 MAD | 变化采样      |
| ------------------- | ---- | ------------- | ---------- | ------------- |
| off（B）            | 8.93 | 1280×760      | —          | —             |
| SSAA（C，同页 B→C） | 4.82 | **1920×1140** | 2.429      | 970 / 15552   |
| MSAA（M，跨页 B→M） | 7.00 | 1280×760      | 0.160      | 61 / 15552    |
| 噪声底（D）         | 6.91 | 1280×760      | **0.000**  | **0** / 15552 |

- SSAA 把 `drawingBuffer` 放大 2.25 倍，帧率 8.93 → 4.82（1.85×）；`renderMs`
  0.44 → 0.49 几乎不动 —— 提交成本与分辨率无关，代价全在填充率上。
- MSAA 页 `mc.engine.aaMode === 'msaa'` 且 `gl.getContextAttributes().antialias === true`，
  帧率 8.93 → 7.00，像素差集中在边缘（MAD 0.160、61 个采样）→ 硬件 MSAA 生效。

**结论**：当时成立。默认 `?aa=off`；MSAA 是「要边缘质量」的选项。SSAA 已由 1.6.11 P2 移除（画面恒全分辨率直出）。

> 诚实标注：SwiftShader 是软件渲染，`renderMs` 只反映 CPU 侧成本，MSAA 的真实带宽代价在
> 真 GPU 上才会完全显现；这里的帧率数字**只在同一页内做相对比较**才有意义。

### E3 自发光并入不透明通道

**假设**：萤石 / 南瓜灯 / 火把不需要光照与染色，复用不透明材质 + `aTint=2` 跳过光照，
可以省掉一份材质、一次 draw call 与一份几何，而画面完全不变。

**对照的保真度**：并入前的独立 emissive 材质是 `MeshBasicMaterial({map, vertexColors:true})`，
栅格化时乘的是 `aShade`（面定向 × AO）。所以新路径的 shader 在 `unlit` 分支里
**保留 `vShade`**，`?emerge=0` 也用 `injectLegacyEmissive` 复现旧行为，而不是「大概像」。

**结果（同页 A→B，只翻这一个变量）**：

| 项                          | A（独立 emissive 通道） | B（并入 opaque）                     |
| --------------------------- | ----------------------- | ------------------------------------ |
| draw calls                  | 64                      | **47**（-17）                        |
| emissive mesh（派发半径内） | 49                      | **0**                                |
| programs                    | 10                      | 10                                   |
| 顶点数                      | 269,636                 | **269,636**                          |
| 顶点索引字节                | 1,617,816               | **1,617,816**                        |
| 像素差                      | —                       | **MAD 0.000 / max 0 / 0 个采样变化** |
| 帧率                        | 8.97                    | 8.93                                 |

**结论**：成立，且是纯收益。几何缓冲逐字节相同（顶点数与索引字节完全一致），
只是少了一份材质与 17 次 draw call；画面 15552 个采样点**零差异**。

> `triangles` 从 79,454 变成 79,580 不是几何变化（索引字节相同），
> 而是拆分通道时 emissive mesh 的包围球与 opaque mesh 不同，导致逐 mesh 视锥剔除结果不同。
>
> 「派发半径内」= `renderDistance + 1`。半径外的区块在 `ChunkManager.update` 的
> step 2 里直接丢掉脏标记、根本不会被重新网格化，它们保留旧通道是引擎的正常行为，
> 不该算进对照里（低渲染距离下能观察到 1~2 个这样的残留）。

---

## 3. 原始数据

一次完整运行的摘录（`npm run test:experiment`，2026-11-20）：

| Arm    | fps  | calls | tris   | prog | geo | renderMs | opaque | emissive | water | meshes | verts   | buffer    | pr  | aa   |
| ------ | ---- | ----- | ------ | ---- | --- | -------- | ------ | -------- | ----- | ------ | ------- | --------- | --- | ---- |
| main:A | 8.97 | 64    | 79,454 | 10   | 56  | 0.55     | 49     | 49       | 21    | 119    | 269,636 | 1280×760  | 1.0 | off  |
| main:B | 8.93 | 47    | 79,580 | 10   | 39  | 0.44     | 49     | 0        | 21    | 70     | 269,636 | 1280×760  | 1.0 | off  |
| main:C | 4.82 | 47    | 79,580 | 10   | 39  | 0.49     | 49     | 0        | 21    | 70     | 269,636 | 1920×1140 | 1.5 | off  |
| main:D | 6.91 | 47    | 79,580 | 10   | 39  | 0.42     | 49     | 0        | 21    | 70     | 269,636 | 1280×760  | 1.0 | off  |
| msaa:A | 6.66 | 64    | 79,454 | 10   | 56  | 0.76     | 49     | 49       | 21    | 119    | 269,636 | 1280×760  | 1.0 | msaa |
| msaa:B | 7.00 | 47    | 79,580 | 10   | 39  | 0.49     | 49     | 0        | 21    | 70     | 269,636 | 1280×760  | 1.0 | msaa |
| msaa:C | 3.35 | 47    | 79,580 | 10   | 39  | 0.51     | 49     | 0        | 21    | 70     | 269,636 | 1920×1140 | 1.5 | msaa |
| msaa:D | 5.33 | 47    | 79,580 | 10   | 39  | 0.50     | 49     | 0        | 21    | 70     | 269,636 | 1280×760  | 1.0 | msaa |

比对：

| 比对                | MAD   | max | 变化采样    |
| ------------------- | ----- | --- | ----------- |
| E3（A→B，同页）     | 0.000 | 0   | 0 / 15552   |
| SSAA（B→C，同页）   | 2.429 | 236 | 970 / 15552 |
| MSAA（B→M，跨页）   | 0.160 | 111 | 61 / 15552  |
| 噪声底（B→D，同页） | 0.000 | 0   | 0 / 15552   |

其它：`bytesPerVert = 44.0`，两页各摆放 49 个光源区块，两页都是 `gen=49` / `verts=269,636`，无运行时错误。

> 帧率是软件渲染下的单次采样，**跨次运行会浮动**（同一配置能差 1~2 fps）。
> 结论只依赖「同页翻转前后的差值」与「噪声底为零」，不依赖绝对帧率。

---

## 4. 有效性检查（脚本自带，失败即 exit 1）

`test/experiment-3d.mjs` 在写出 JSON 后跑一轮闸门，任何一项不满足就非零退出：

- E3 同页翻转**必须零画面差异**；打开后派发半径内**不得有** emissive mesh；对照路径必须有；
  draw call 必须下降；program 数必须不变；翻转前后几何体量必须一致。
- SSAA 必须产生像素差异、必须降低帧率、必须提高渲染分辨率。
- MSAA 页必须先通过**场景一致性闸门**（`gen` / 顶点数 / opaque mesh 数 / 分辨率 / 摆放数
  与主场景相同：两页都必须是 49 / 269,636），且 `antialias === true`、有像素差异、帧率下降。
- 噪声底必须为零，否则上面的「零差异」结论不可信。
- 每顶点字节必须是 44；两个页面都不得出现运行时错误。

---

## 5. 复现

```bash
npm run build
npm run test:experiment        # 默认渲染距离 3
MC_RD=2 npm run test:experiment  # 换渲染距离
MC_URL=http://localhost:8080/index.html npm run test:experiment  # 换宿主
```

产物：`test/artifacts/experiment-3d.json`（完整指标 + 像素签名）、
`test/artifacts/exp-main.png` 与 `exp-msaa.png`（整页截图）。

## 6. 后续

- 区块边界的光照 1 格光晕接缝仍未解决（修它会把重网格化成本成倍放大），本轮刻意不动。
- E1 的 44 B 布局已是最小；再压需要把 `aLight` 量化成 1 字节，会牺牲平滑光照的角点精度，
  在 E1 的实测收益（显存 / 带宽）与观感之间不做这个交易。
- E2 的 MSAA 默认关闭：软件渲染下帧率代价明显，真 GPU 上是否默认开启需要真机数据。

---

## 7. 新一轮受控实验（第 3 轮）

环境说明：本机无可用浏览器（playwright 的 chromium 启动时 SIGBUS，puppeteer 的 chrome 归档
是损坏的 zip），`npm run test:experiment` 在本环境无法执行 —— 以下是完整的受控实验**设置**
（假设 / 对照 / 翻转方式 / 判据，同页翻转原则见 §1.1）；执行环境：`npm run build && npm run test:experiment`。

### E4：区块边界光晕接缝的修复尝试

**假设**：区块边界上 `aLight` 的接缝（§6 第一条）来源于角点光照的跨边界采样：一侧区块读到
的是另一侧已更新而本侧未重网格化的补丁格，手工挖一道光井后边界段的暗纹明显。

**对照**：现状 —— `computeCornerLightInto`（mesher.ts）只对本区块算 9 格补丁；边界上方的两行
（偏移落在 [0, CS) 外）读的是邻区块当前 `sky/block` 值，`World.setBlock` 改动时才标脏邻区块。

**翻转方式**：`computeCornerLightInto` 的角点采样时，若偏移落在边界外，直接读
`world.getSkyLight/getBlockLight` 的邻区块位置（同页、仅该变量翻转）。

**判据**：

- 同页 A→B 像素签名差异在噪声底内（或为 0）；
- draw calls / programs / 顶点数不变；
- 截图检查：接缝处暗纹消失。
  不满足即回滚，实验作废。

### E5：aLight 量化为 1 字节

**假设**：`aLight`（2B/顶点）可量化为 1B（取值仍为整数 0~15），在实测收益（显存 / 带宽）
与观感之间做权衡（§6 第二条前提）。

**对照**：现状 —— `chunkManager.buildGeo` 用 `aLight` 2 字节，E1 实测 44 B/顶点。

**翻转方式**：`mesher.ts` 的 `quadSky/quadBlock` 改为 8 位存储；`chunkManager.buildGeo`
改为 `new THREE.BufferAttribute(p.lights, 1)`；`test/mesher` 逐顶点等价断言在实验分支放宽为定量等价。

**判据**：

- `test/mesher` 全绿；
- 实测 bytesPerVert = 43（E1 实测 44.0，预期 -1B）；
- 同页 A→B 像素差在量化误差内（实测 ≤ 1 档位），噪声底 B→D = 0。

### E6：云透明度下调（lowerCloudOpacity —— tuning-tweaks.json 待实验项）

**假设**：云材质透明度降低（`sky.ts` L202-205 云 MeshBasicMaterial opacity 0.82 → 约 0.6）
提升可读性，且在软件渲染下不显著回收帧率（§2 帧率噪声下云未独立报告，真机数据待评）。

**对照**：当前云材质 opacity（`Sky` 的 `this.clouds.material`）。

**翻转方式**：改云材质 opacity，同页 B→C 翻转测量（`npm run test:experiment` 的 main:B→main:C arm）。

**判据**：

- 像素差 MAD > 0（云可见性变化，达成可读性目标）；
- 噪声底 B→D = 0（说明差异可信）；
- fps 无明显下降；若明显下降则记录「可读性换了帧率」的决策点。

### E7：setBlock 跳过脏标记（reduceDirtyOnSetBlock —— tuning-tweaks.json 待实验项）

**假设**：`World.setBlock` 的 `dirty.add`（本块 + 8 邻/对角块，`World.setBlock` L228-238）
是热路径上的高频 Set 操作；跳过后，ChunkManager 第 0 步「已生成但无网格、无在途 → 重新入队」
自愈网格，正确性仍成立。

**对照**：现状 —— `setBlock` 每次写记录 1（本块）+ 8（邻/对角）dirty key。

**翻转方式**：移除 `setBlock` 中的 `dirty.add` 调用（保留 `recordEdit` 与 `light.updateBlock`）；
`npm run test:edits` + `npm run test:logic` 必须全绿。

**判据**：

- `test:edits` / `test:logic` 全绿；
- 实景实验：fps 无显著回报；若有（快速在线编辑场景）则记录；
- 若发现渲染过期（自愈滞后）则回滚翻转。

### E8：网格化 Worker 池扩容（increaseWorkerPool —— tuning-tweaks.json 待实验项）

**假设**：`ChunkManager.decidePoolSize` 默认上限 4（hc-1）在 8+ 核机上可扩；网格吞吐
（`MAX_DISPATCH_PER_FRAME=6`）可能成为瓶颈，worker 池扩容能提升 fps。

**对照**：现状 —— 默认池 `min(hc - 1, 4)`，`setWorkerPoolSize` 上限 8。

**翻转方式**：本地实验性改为 `Math.min(hc - 1, 8)`；`npm run test:mesher`（网格结构等价）；
实景实验：fps。

**判据**：

- `test:mesher` 全绿（网格结构不变）；
- 实景 fps 有明显提升（≥5%）或无回报；
- 若 busy 队列排水更差则回滚。

---

## 8. 玩法/生存机制实验（node 实景）

环境说明：本机浏览器不可用，但以下模块全为纯逻辑，`SurvivalState` / `Botany` / `Entity` /
`rollDrops` / `resolvePenetration` / `World.raycast` 都可直接在 node 跑（compiled snapshot，
`npm run test:snapshot` 之后即可运行）。脚本：`test/experiment-gameplay.cjs`
（`npm run test:experiment-gameplay`），不挂 `verify`，运行于 2026-11-21。

### E9：生存状态机经济与死亡阈值

**假设**：饥饿消耗率按 `SurvivalState.tick` 的常量：walk 0.06/s、sprint 0.20/s、mining 0.09/s
（带宽换算：每 4s 扣 1 点）；饱食回血在 `hunger >= 18 && health < 20` 时 1HP/4s 且附赠
`exhaustion += 3`；饥饿掉血为 `damage(1, '饥饿')` 每 4s；`damage` 在 iframes（0.32s）内无效。

**对照**：`src/player/survival.ts` — `drain += ctx.sprinting ? 0.2 : 0.06` / `0.09`（mining）；
`while (exhaustion >= 4) { exhaustion -= 4; hunger = max(0, hunger - 1); }`；
`if (hunger >= 18 && health < MAX_HEALTH) { regenAcc >= 4 → exhaustion += 3; heal(1); }`；
`starveAcc >= 4 → damage(1, '饥饿', false)`；`iframes = 0.32`。

**翻转方式**：纯测量（无翻转）；若要翻转：把 `hunger >= 18` 改为更低阈值重跑 E9。

**判据**：

- 运动消耗：walk rate ∈ [0.008, 0.03]，sprint ∈ [0.028, 0.072]，mining ∈ [0.012, 0.033]；无死亡副作用。
- 饱食回血：heals ≥ 1，health ∈ [10,16]，hunger ∈ [12,20]。
- 饥饿掉血：damage=1/4s，死亡（health=0, dead=true）。
- 伤害免疫：免疫 0.32s 内返回 false。

**原始数据（实测，T=200s/40s）**：

- walk rate=0.0100/s，sprint rate=0.0500/s，mining rate=0.0200/s，healthLost 0/0/0。
- regen: heals=3，health=13，hunger=17。
- starve: damages=5，health=0，dead=true。
- iframes: d1=true, d2=false, d3=false, d4=true, health=9。

### E10：生态随机刻节奏（Botany.setTickSpeed 0/1/2/3）

**假设**：`setTickSpeed(tier)` → `attempts = round(baseAttempts × scale[tier])`，
`scale = [0, 0.35, 1, 2.2]`；`update()` 每秒对应 `attempts` 次 `randomAttempt`；tier 0 → 0 次（暂停）。

**对照**：`src/world/botany.ts` — `setTickSpeed` 与 `update` 的 attempts 循环；实验量度
`world.getBlock` 调用次数（`randomAttempt` 每次恰好 1 次 getBlock）。

**翻转方式**：纯测量；若要翻转：scale 表 [0, 0.35, 1, 2.2] → [0, 0.5, 1, 3.0]，
tier3/tier2 比例应变为 ≈3.0。

**判据**：

- tier 0 → 0 calls；
- tier3/tier2 比例 ∈ [1.85, 2.75]；
- tier2 > tier1（标准 56 > 慢档 round(56×0.35)=20）。

**原始数据（实测，300 updates × 0.1s/tick）**：

- c0=0（tier 0），c1=510（tier 1），c2=1450（tier 2），c3=3168（tier 3）
- ratio = c3/c2 = 2.18（理论 123/56 = 2.196）。

### E11：实体攻击 + 弹道射线

**假设**：僵尸 `attackCooldown = 1.05` → 敌对攻击节奏 ≈ 1/1.05s；`hurt(amount, fromX, fromZ)` 语义：
`hp = max(0, hp - amount)`，hp→0 时 `dead=true`；`Entity.update` 的 `burnInDay` 在
`daylight > 0.55` 时每秒扣 `dt*2.2`（实验里用 `daylight=0`）；`World.raycast(origin, dir, maxDist)`
弹道均值 < 1ms/call。

**对照**：`src/entity/entity.ts` — `hurt` / `update` 的 attack 分支；`src/world/world.ts` — `raycast`。

**翻转方式**：纯测量；可翻转 `attackCooldown 1.05 → 0.525`，预期节奏翻倍。

**判据**：

- 10s 内攻击次数 ∈ [8, 13]（预期 ≈ 10，≈1/1.1s）；
- 攻击伤害 = 僵尸 `damage=3`；
- 弹道命中石墙（hit.x=8，dist=4）；弹道均值 < 1ms。

**原始数据（实测）**：

- 敌对节奏：hits=10（攻击间隔约 1.1s）。
- `hurt`：hp=14 → hurt(3,20,10) → hp=11 → hurt(3) → hp=8 → hurt(100) → hp=0, dead → hurt(1) → hp=0；hurtCooldown=0.35。
- 弹道：hit.x=8, dist=4；0.0067 ms/call。

### E13：脱困解算

**假设**：pos(10.5, 10.5, 10.5) 嵌入石柱（AABB 重叠 3 个 block）→ `resolvePenetration` ≤ 10 轮解算，
`resolved=true`，位移有界；解算均值 < 1ms。

**对照**：`src/player/unstuck.ts` - `resolvePenetration(pos, width, height, isSolid, maxIterations=10, maxDisplacement=128)`。

**翻转方式**：纯测量。

**判据**：resolved=true，moved=true，iterations ≤ 10，位移 ∈ (0, 4]；解算均值 < 1ms。

**原始数据（实测）**：resolved=true, moved=true, dx=0, dy=0, dz=0.801, iterations=1；
解算均值 0.1158 ms/call。

### E12：确定性掉落判定

**假设**：僵尸掉落率 ≈ 配表 chance（apple 0.35、iron_ingot 0.15、iron_sword 0.04），5σ 内；
`rollDrops` 同参数确定、按 source 稳定但分布随 source；`nightOnly` 按 `daylight < 0.3` 生效；
biome 过滤生效；`min/max` 控制 count ∈ [min,max]。

**对照**：`src/world/drops.ts` - `rollDrops(specs, {seed, source, daylight, biome})`；
`src/entity/entity.ts` 僵尸 drops 表。

**翻转方式**：纯测量。

**判据**：

- 掉落率：apple ≈ 0.35、iron_ingot ≈ 0.15、iron_sword ≈ 0.04（5σ 内）；
- 同参数两次相同，有源变化；
- nightOnly：daylight=0.1 → 100 掉落；daylight=0.5 → 0；
- biome：desert → 50；plains → 0；
- min~max：count ∈ [2,5] 且不全相同。

**原始数据（实测，N=20000）**：

- apple 0.3534（expected 0.35，|Δ|=0.0034）；iron_ingot 0.1505（0.15）；iron_sword 0.0416（0.04）。
- 确定性：两次结果相同；不同 source 有分布变化 ✓。
- nightOnly：0.1→100，0.5→0；biome：desert→50，plains→0。
- min~max：count=4,2,5,3,5,2（前 6 次）。

---

## 9. mesher 热点：标量化 Greedy 内层循环（E14，2026-11-22）

本机浏览器不可用（见 §7），本实验是 **Node 快照基准 + 逐字节输出护栏**（不挂 `verify`，
脚本 `test/mesher-hotspot.test.ts`，命令 `npm run test:mesher-hotspot`）。基线数据先于任何
优化记录并提交在 `test/mesher-hotspot-baseline.json`。

**假设**：`meshChunk` 占 CPU 采样 90.6%，是玩家移动 / 传送时的主要开销；其 Greedy 内层循环里
的可变坐标数组 `bb`、循环内可选调用 `src.isKnown?.()`、以及 `FACE_GEOMS` 未预存法线分量
是可去除的常数成本。把这些成本标量 / 提升 / 预计算后，`meshChunk` 可提速 ≥1.5×，且输出不变。

**对照**：优化前的生产路径（seed 2026，`cx=0..5, cz=0..3` 共 24 区块，`SnapshotMeshSource`

- 与 `test/mesher.test.ts::makeConfig` 相同的确定性 UV 替身，`greedy=true`，`mergeEmissive=true`，
  8 轮预热 + 8 轮计时），完整输出缓冲按固定通道 / 属性顺序拼成 Buffer 后取 SHA-256。

**翻转方式**：三个独立子项，逐项跑护栏（hash 变化即回滚该子项）：

1. `meshTypes.ts` 的 `GeoArrays` 放宽为 typed array，`packMesh` 用 `subarray(0,length)` 只打包已用前缀；
   `newGeo()` 改为带容量倍增的 typed array。
2. `mesher.ts` 的 `blockAt` 用局部标量 `bx/by/bz` 替代可变数组；`FACE_GEOMS` 预存 `nx/ny/nz`；
   `isKnown` 提升到循环外。AO / 角点光 / mask key / `emitFace` 数学一字不改。
3. 合并两次全量扫描（B.3）**未执行**——目标已超额达成，且该子项会改变特殊方块发射顺序、威胁逐字节一致。

**判据**：

- 输出 SHA-256 与基线完全一致（quad 顺序 + 全部顶点属性）；
- `msPerChunk <= baseline.msPerChunk / 1.5`；
- `test:mesher` 61 项、`test:mobile` 四项、`verify:node` 全绿。

**原始数据（实测，本机口径）**：

- 基线：`msPerChunk = 142.561`，hash `816ba4ba6eb4c6a5b0ef381077fe4ab191fa7e2d1e3154537998bfdbd8e8a5eb`。
- 优化后：`msPerChunk = 20.505`，**6.95×**（阈值 ≤95.04 / 1.5×，超额达成），hash 不变。
- 硬件 / 机器与 tuning 副本文档记录的 87.27 ms/区块不同，倍数按本机基线计算。

**待验证目标**：用户关心的 `p95 帧时 < 33ms @ 默认移动设置` 是浏览器实景指标，本环境无可用浏览器
无法测量；已降级为记录目标，留给 CI / 真机环境用 `test:smoke` + 帧时采样验证。Node 基准（6.95×）
只是代理指标，不等价于帧时结论。

**总门验证结果（集成分支，2026-11-22）**：

- `python3 docs/agent/validate.py --strict`：exit 0，26 张卡 FAIL 0 / WARN 0。
- `npm run verify:node`：exit 0，全绿（含 18 群系可达性 / botany spawn 权重 / mesher 61 项 / mobile 四项）。
- `npm run verify`：exit 1——但失败点是 `test:logic` 里 `test/terrain.test.ts:301` 的机器性能断言
  （`单区块平均生成耗时 < 40ms` 实测 133.8ms），非功能回归；该断言在 base commit 即以同样方式失败
  （两条线均复现），属本机负载 / 性能限制。
- `npm run test:smoke` 单独执行：exit 1，`Command '/usr/bin/chromium-browser' requires the chromium snap to be installed.`
  ——浏览器步骤的环境阻塞与 §7 记录一致，属 CI-only 项。

**已知限制**：frost_bloom 在 snowy_tundra / snowy_taiga 的 spawn 权重被 `botanyContent.ts` 既有的
frostline 规则衰减（spawn 后即枯死）——该规则属既有生态逻辑，本轮按范围锁定未改；若日后希望霜花
在雪原存活，需单独一轮改规则。

---

## 10. 第 4 轮：3D 实验功能（2026-11-28）

本轮保留两个用户入口；渲染光照压缩改为默认路径，不再占用普通设置。

| 实验              | 入口                                                | 行为                                                                                                     | 对照 / 判据                                                                                      |
| ----------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| E15 3D 密度场地形 | 设置「3D 密度场地形（新区块）」/ `?terrain=density` | 在高度场基础上用 3D fBm 雕刻近地表空洞、陡坡岩檐与高空浮岛；保留每列顶面，且不在玩家头部两格新增实体方块 | 固定 seed 确定性；经典模式默认不变；只影响之后生成的区块                                         |
| E16 8 位顶点光照  | **默认开启**；`?lighting=float2` 回退对照           | `aLight` 从 2×float32 压成 1×uint8（高 4 位天空光、低 4 位方块光），shader 解码                          | 打包往返误差 ≤ 1/15；每顶点光照 8 B → 1 B；默认路径无需用户设置                                  |
| E17 材质包加载器  | 「导入材质包」                                      | 导入 Java / Bedrock 资源包 ZIP、`.mcpack`、`pack.json` 或同名 PNG；按第一帧缩放后热更新图集              | 支持原版别名、动画纹理首帧、32/64 等分辨率；未知 tile 计入未匹配；ZIP 单文件 / 总量 / 压缩比受限 |

清理决定：

- 移除暖色 / 冷色 / 高对比内置预设及 `texturePack` 设置。它们只是全图集调色，不是实际材质包，且存在累积应用后失效的问题。
- 移除 `packedLighting` 普通设置项。压缩布局改为默认，`?lighting=float2` 只用于开发和 A/B 对照。
- 材质导入串行化并带序号校验，较新的导入请求不会被较旧结果覆盖。

### E16 受控 A/B（顶点布局，硬规则 #14）

- **假设**：8 位打包布局与 float2 对照在**同一场景**下像素等价；收益是每顶点光照 8 B → 1 B。
- **对照 / 翻转方式**：同一页内调用已有运行时钩子 `window.__mc.chunks.setPackedLighting(v)`，
  依次测 A（packed8）→ B（float2）→ A′（再翻回 packed8），A′ 单独作为噪声底。
  不跨页比较——跨页区块集合不一致。
- **判据**：三态 `vertexLightBytes` 精确为 1 / 8 / 1；A 与 B 的采样像素差不超过 A 与 A′
  的噪声底 + 2 个采样点；场景网格数不变；页面无运行时错误。
- **执行**：`npm run test:experiment-light`（脚本 `test/experiment-light-layout.mjs`，
  结果写 `test/artifacts/experiment-light-layout.json`）。该测量工具**不挂 `verify`**。
- **状态**：本地环境无可用 Chromium（`/usr/bin/chromium-browser` 是缺失的 snap，
  puppeteer 缓存的压缩包不完整），A/B 未执行，需在 CI 的浏览器环境跑一次。
  逻辑层证据已由 `test:experiments3d` 覆盖：打包往返误差 ≤ 1/15、每顶点 8 B → 1 B。

复现（逻辑层，离线）：

```bash
npm run test:experiments3d
```

浏览器实景验证（CI Chromium + SwiftShader）：

- `?terrain=density` 启动后 `chunks.lightingMode === 'packed8'`、`vertexLightBytes === 1`、生成器配置 `densityTerrain === true`。
- 设置页只保留「3D 密度场地形（新区块）」和「导入材质包」；旧的「8 位顶点光照 / 材质包」循环行已移除。
- 导入 `assets/minecraft/textures/block/grass_block_top.png`、`oak_planks.png` 与 Bedrock `textures/blocks/log_oak.png` 后，三张图集 tile 的实际平均色均发生变化，状态显示 3 张纹理。
- `?lighting=float2` 可回到 2×float32 路径（8 B/顶点），用于对照。
- 页面无运行时错误。

## 11. 后处理预设受控实验（v1.6.4「流光」，2026-12-05）

脚本 `test/experiment-post.mjs`（不挂 `verify`），数据落 `test/artifacts/post-exp/`
（`post-exp-results.json` + 逐轮截图）。 chromium + SwiftShader，1280×760。

**设置**：固定种子 2026、创造模式、渲染距离 4；画质钉死 `high` 且关闭动态分辨率
（四轮同分辨率，MAD 才可解释；该注入口径随 P2 移除，本段为历史记录）。同页 ABBA：`off#1 → vanilla → off#2 → vivid`，
三个场景（白昼 / 夜晚火光 / 湖泊，湖泊口径见 §12），每轮采集整帧 160×90 签名、平均亮度、
颜色数、2 秒帧率与 `qualityScale`（全程 = 1）。下表为白昼 / 夜晚两组，数据为 rebase 到 main #76/#77 后的复测值。

**数据（摘要）**：

| 指标                              | 白昼  | 夜晚 |
| --------------------------------- | ----- | ---- |
| 噪声底 off#2 vs off#1（MAD/通道） | 0.50  | 0.28 |
| vanilla vs off（MAD）             | 8.09  | 2.90 |
| vivid vs off（MAD）               | 10.78 | 9.22 |
| vivid 帧率代价（fps）             | -5    | -3   |

**结论**：

- 默认关闭档可重复（噪声底 < 1/通道），证明「默认零变化」不是说法而是实测。
- 原彩档效果量小但稳定可测（白天 8.1 / 夜晚 2.9），符合「轻美化」定位。
- 灵动视效效果明显大于噪声底与 vanilla，泛光在夜晚把光源周围暗部明显提亮
  （网格扫描定位的最敏感单元 Δ 达 95/255）；白天通过抬高阈值 + 收强度避免天空洗白。
- 帧率代价来自 bloom 的多级模糊与全屏调色 pass；本环境为软件渲染、绝对值偏小，
  真实 GPU 上开销更低，且默认关闭档零开销，开启后由动态分辨率 governor 兜底。
  真机帧率需在目标设备人工复测（脚本口径只固定分辨率，不覆盖 governor 形态）。

## 12. 水面升级受控实验（PR-B，2026-12-05）

> **现状加注（P3，2026-12-25）**：本节是历史受控实验记录，数据保留存档、不再复现。
> 此后 P1 移除了后处理链与 `uVivid` 片元路径，P2 移除了 `uOceanQuality` 门控，
> P3 又删除了 `?water=legacy` 参数与细腻着色；文中 `vivid / uVivid / ?water=legacy`
> 等口径在当前构建已不存在，水面只有唯一的顶点波形实现。

承接 §11 的脚本与口径（`test/experiment-post.mjs` 已扩展），追加湖泊场景验证
「灵动视效」水面配方，并用 `test:visual` 做门控语义断言。

**设置**：§11 的 ABBA 固定画质流程不变，场景从两组扩为三组——白昼 / 夜晚火光 /
湖泊（白天与黑夜）。湖泊为侧向 5×5×2 人工水池 + 石沿，每轮把玩家飞到湖心斜上方
俯视，让水面铺满画面主体。vivid 档下 `uVivid` 按帧收敛到 1，其余档恒 0；
`?water=legacy` 单独开页对照。

**像素级对照（test:visual 水面段，同实例仅翻 uVivid）**：

| 指标                                   | 数值                      |
| -------------------------------------- | ------------------------- |
| 水面 patch 亮度 off → on               | 92.2 → 125.6（Δ = +33.4） |
| 水面 patch 颜色数 off → on             | 652 → 788（不降反升）     |
| 诊断复测 Δlum / 噪声底 / 重复性        | +28.16 / 0.00 / 0.00      |
| uVivid：vanilla / vivid / water=legacy | 0.000 / 0.963 / 0.000     |

**experiment-post 湖泊数据（摘要，rebase 后复测）**：

| 指标                         | 湖泊·白天 | 湖泊·夜晚 |
| ---------------------------- | --------- | --------- |
| 噪声底 off#2 vs off#1（MAD） | 0.53      | 0.29      |
| vivid vs off（MAD）          | 17.47     | 6.81      |
| vivid 帧率代价（fps）        | -2        | -3        |

**结论**：

- 新水面在 vivid 档效果远超噪声底（白天 MAD 17.5，约 33 倍噪声底），夜晚月光波光
  可见但不过曝；颜色数不腰斩，符合「反射天空而非涂色」的设计目标。
- 门控语义逐条实测：只有 vivid 档拉高 `uVivid`；vanilla / off / `?water=legacy`
  全程为 0，旧水面路径零变化（切档收敛按帧指数进行，低帧率下需轮询等待，
  测试已按此改写）。
- 帧率代价与 §11 各组同量级（-2 ~ -3 fps，软件渲染），水面注入本身只是片元
  分支，额外开销可忽略；真实 GPU 与 governor 形态仍需真机复测。

## 13. 第 5 轮：超视距远景 LOD（E-Horizon，2026-12-06）

「遥远的地平线」（1.6.6）引入 `src/world/distantLod.ts`：在精细渲染距离之外按「方位 × 距离环」
采样地形，取每方位最高点构成远景「远山脊」轮廓，供远景剪影渲染 / F3 调试复用。
本轮先对 **LOD 采样内核** 做受控实验。

### E-Horizon：LOD 档位的成本-保真权衡（离线确定性实验）

- **假设**：降低 LOD 档位（更少方位段 / 距离环）能近线性降低采样成本，代价是远景山脊轮廓精度下降；
  同一档位两次采样逐位一致（噪声底 = 0）。
- **对照 / 翻转**：单变量 = LOD 预设 `low / medium / high`（`segments × rings` = 24×2 / 48×3 / 96×4）。
  以 `high` 为保真基准；各档轮廓按统一 96 方位最近邻重采样后比较。
- **判据**：① 采样成本随档位单调下降；② 轮廓平均绝对误差 `low > medium > high(=0)`；
  ③ 同档两次采样 JSON 逐位相等（噪声底 0）。
- **环境**：本机无可用 Chromium（`test:experiment` 因 `/usr/local/bin/chromium` 缺失而无法启动），
  故本轮采用**离线、确定性**的采样内核测量（零 GPU、可复现），不涉及像素。

**实测**（seed=777，相机 (8,8)，`surfaceHeight` 命中缓存后的纯 LOD 循环成本，40 次均值）：

| 档位   | 总采样点 (segments×rings) | 单次耗时 | 轮廓 MAE vs high（格） | 最大误差（格） | 确定性 |
| ------ | ------------------------- | -------- | ---------------------- | -------------- | ------ |
| low    | 48                        | 0.072 ms | 10.98                  | 33             | ✓      |
| medium | 144                       | 0.181 ms | 7.95                   | 32             | ✓      |
| high   | 384                       | 0.365 ms | 0.00（基准）           | 0              | ✓      |

- 噪声底：同档（medium）两次轮廓 JSON 逐位相等 → 差异可信。
- **结论**：成立。成本随档位近线性下降（48/144/384 点 → 0.072/0.181/0.365 ms），轮廓误差随之上升；
  `medium` 为桌面/移动均衡默认，`low` 用于极端省电，`high` 用于近景远山剪影。`distantLod`
  纯逻辑、确定性、零依赖，可安全作为远景渲染或 F3 的可复用内核。

复现（离线，逻辑内核）：用一个**临时** Vitest 用例调用
`sampleDistantProfile(gen, 8, 8, DISTANT_LOD_PRESETS[arm])`，对 low/medium/high 各重复 N 次统计耗时、
按 96 方位重采样比较轮廓误差；测量完即删（不挂 `verify`，避免测量用例污染全量门禁）。

真实视觉 A/B（需 CI Chromium + SwiftShader，本机缺失，未执行）：

- 远景剪影环渲染接入后，用 `?horizon=0|1` 在同一页内翻转，测 draw calls / triangles / 帧率 / 像素签名；
- 判据：`horizon=0` 与 `1` 的场景网格数、区块集合一致（同页一致性闸门）；开启后 draw calls 增加 O(1)
  （单个环 mesh），帧时增幅在软预算内；像素差异集中在天空近地平线带（远景剪影可见）。
- 该远景环渲染**尚未落地**——避免在无浏览器环境提交无法实测的画面改动；本轮先交付可离线验证的
  LOD 采样内核与受控实验。

## 14. 多访客出站预算受控实验（v1.7.1「独乐不如众乐」PR-4，2026-12-06）

脚本 `test/multiplayer-experiment.test.ts`（Vitest 全量内联，确定性、无墙钟阈值）。
与 §11 / §12 的 `experiment-post.mjs` 形态不同：本实验不依赖 Chromium，直接以回环星型
（`LoopbackBus.star`）驱动真实会话层 + 传输聚合语义。预算与慢 peer 降级的逐项行为已在
`test/multiplayer-budget.test.ts` 单测覆盖，本文件只做端到端量级对照。
帧率 / 内存对照仍需真机（本机无 Chromium，浏览器组由 CI / 用户执行）。

**设置**：1 宿主 + N 访客；每轮固定流量 = 位置 15 帧 + 编辑 5 条 + 实体生成 5 帧，共 4 轮；
预算窗口固定为 1s 等效（`windowMs` 放大，消除墙钟依赖）；发送器按真实装配注入
（`sendOut` → per-peer `charge`，`send` 广播不记账）。三访客总流量约 6 KB/轮·人。

**数据（4 轮合计，字节为实际送达量）**：

| Arm                   | critical | position | entity | drops(pos/ent/resync) | 访客水位 |
| --------------------- | -------- | -------- | ------ | --------------------- | -------- |
| solo 基线（预算关闭） | 497      | 1320     | 570    | 0 / 0 / 0             | 20       |
| trio 无预算           | 2076     | 3960     | 1710   | 0 / 0 / 0             | 20 × 3   |
| trio 正常预算 64 KiB  | 2076     | 3960     | 1710   | 0 / 0 / 0             | 20 × 3   |
| trio 极小预算 200 B   | 2076     | 594      | 0      | 153 / 60 / 0          | 20 × 3   |

位置帧交付条数：180（无预算 / 正常预算）→ 27（极小预算）；所有档位 20 条编辑全部送达、
全员水位追平宿主（head=20）。

**判据与结论**：

- 问题复现成立：非关键出站随人数线性放大——position / entity 恰为 3 倍，
  critical 因 WELCOME / MEMBERS 等逐人控制帧略高于 3 倍。
- 默认 64 KiB/窗口对常规流量零丢弃：预算只在异常积压（重连风暴 / 慢消费）时生效，
  不是常态限流器。
- 极小预算下丢弃全部落在 position / entity：权威链路（编辑 / 成员 / 房间控制）零丢弃
  且会话收敛，表现层降级可感知（位置交付 -85%）但不破坏世界一致性。慢 peer 判定
  （编辑水位差 > `SLOW_LAG_EDITS`=240）再叠一层：落后过多的对端直接只收关键帧。
- 内存核对（同批单测）：编辑史仍是一份（4 访客 vs 单人 `bufferedEdits` 差 ≤ 4 条）；
  per-peer 预算窗口随 `removePeer` / `forget` 同步收缩，不留历史 peer。
- strict 口径未动：本轮改动全部位于联机装配与会话发送路径；单机渲染 / 模拟零变化
  （`worldSimulationPolicy` 门控自 PR-3 起生效），帧率对照留真机复测。

## 15. 局域网按钮 + 扫码：依赖与构建体积（v1.7.1 PR-5，2026-12-06）

**背景**：Java 式「对局域网开放 → 他人加入」在浏览器里没有 UDP / mDNS 支撑，本段是
交互流程仿真：同一套 WebRTC + 人工信令之上，把「开房 / 房间码 / 二维码 / 投递」做成
明确按钮与文案。测量目标只有一个——新增 QR 生成器带来的构建增量。

**方案**：`qr-creator@1.0.0`（MIT，基于 kazuhikoarase qrcode-generator 裁剪版，
官方口径 12.2 KB minified / 4.75 KB gzipped），**动态 import**：仅在宿主开房且房间码
非空时加载，首屏不常驻。无 canvas 2D / 文本超 QR V40-L 容量 / 库加载失败时容器内降级
为文字提示，「复制文本房间码」始终是保底路径。

**构建实测**（`npm run build`，dist 单文件，同一命令前后对比）：

| 口径                      | 变更前    | 变更后    | 增量                      |
| ------------------------- | --------- | --------- | ------------------------- |
| `dist/index.html`（字节） | 1,363,526 | 1,380,095 | **+16,569 B（约 +1.2%）** |

增量为 qr-creator minified 库体 + 面板/短码逻辑；PWA precache 条目数不变（5 条）。
无运行时网络请求、无新增设置项、strict 性能口径不涉及（纯 UI 文本绘制，不进渲染循环）。

**验证**：`test/multiplayer-roomcode.test.ts` 7 项（短码确定性锚定值、面板 jsdom
流程、QR 降级三态）；真实扫码识别率与移动端相机体验由用户在浏览器组复测。

## 16. 联机性能基线（v3 能力开放 + 战斗 / 拾取，合成微基准，2026-12-12）

**背景**：v3 把联机从「编辑同步」扩到玩家状态 / 战斗 / 拾取，协议升到 v6，链路新增
NetRegistry、自定义消息通道与宿主仲裁。性能口径要求「全局帧率 + 多访客负载」，本节先建立
可复现的协议层基线（C1），供后续清扫对照；浏览器帧率与内存留真机复测。

**方案**：`test/multiplayer-perf-bench.test.ts`（测量工具，按惯例**不挂 verify**）。
动态星型总线（端点在传输工厂里按需建立，语义同 HostTransport 广播 / 定向），
固定动作各 2000 帧，取两次运行（首次预热避开 JIT）的耗时：

- 上行：向宿主注入 `PLAYER_STATE` 帧（解码 → 权威表 → 转发编码广播）；
- 下行：宿主发实体增量帧（预算记账 + 逐 peer 投递入队）。

**实测**（Linux 容器，Node 22，`npx vitest run test/multiplayer-perf-bench.test.ts`）：

| 访客数 | 上行 2000 帧 | 下行 2000 帧 | 出站累计 |
| ------ | ------------ | ------------ | -------- |
| 0      | 0.2 ms       | 1.3 ms       | 64.0 KiB |
| 1      | 7.3 ms       | 0.6 ms       | 64.0 KiB |
| 3      | 7.0 ms       | 0.4 ms       | 64.0 KiB |
| 7      | 7.2 ms       | 0.5 ms       | 64.0 KiB |

**读法**：

- 上行单帧约 3.6 µs，且不随人数放大——状态帧处理是「解码 + 入表 + 一次重编码广播」，
  成本恒定；N=0 那档没有对端可注入，故只有基线噪声。
- 下行单帧约 0.2~0.6 µs（投递走 microtask，计时不含在途交付）；出站字节只与帧大小 × 帧数
  相关，符合「广播 = N 份拷贝但同一份数据」的预期，预算窗口未触发丢弃。
- 结论：协议 / 会话 / 预算这一层不是当前瓶颈候选；C2 的清扫优先级应来自真机
  `PerfService.top`（渲染 / 网格 / DOM），本基线提供对照锚点。

**补充（同批复测）— 场景 C：访客准星目标解析**（`pickRemoteTarget`，按住攻击键时每帧调用）：

| 镜像实体数 | 20000 次耗时 | 单次     |
| ---------- | ------------ | -------- |
| 0          | 3.2 ms       | ≈0.16 µs |
| 8          | 10.0 ms      | ≈0.50 µs |
| 32         | 9.4 ms       | ≈0.47 µs |

即便实体镜像涨到 32 个，每次解析也不到 0.5 µs（16ms 帧预算的约 0.003%），
且成本几乎不随数量增长（提前按距离剪枝）。结论：攻击目标准星不需要优化，
C2 的清扫候选仍应来自真机 `PerfService.top`（渲染 / 网格 / DOM）。

**场景 D：浏览器采样探针（C1 落地）**。`test/survival-smoke.mjs` 在桌面主流程末尾读
`PerfService.format(6)` 并打印（只测量、不设阈值）。首测（无头 Chromium + 软件 WebGL，seed=2026）：

- `帧 98.6ms (avg 76.5 / p95 95.5) · 热点 gameplay 0.5 · warmth 0.5 · chunks 0.3 · fire 0.2 · photo 0.1 · sky 0.1`
- 读法：逐系统 CPU 耗时都在 1ms 量级，整帧时间由软件光栅化主导——这正是无头环境的
  预期；真机 GPU 下该差值会显著收窄。多访客 arm 的对照（同一探针 + 联机负载）仍需在
  真机执行，用同一行输出即可横向比较。

**strict 口径**：本轮只新增测量工具与文档，不改渲染 / 模拟路径，strict 性能断言不受影响。

**场景 E：宿主实体广播 tick（每 200ms 一次）——优化前后对照（C2 首项清扫）**。
优化点：① 数据源改位置参数回调遍历（原来 `listMobs()`/`listDrops()` 每次全量 `map` 出数组
与条目对象）；② 快照「本 tick 见过」用 epoch 标记替代每 tick 一个 `Set`；③ 变更缓冲复用
（不再每 tick 新建数组）；④ `encodeEntityMove` 改复用 scratch + `TextEncoder.encodeInto`
（原来每条记录造 Uint8Array 再拼 body）。基准脚本内同时保留旧写法做对照：

| 实体数 | 300 tick 旧 | 300 tick 新 | 提速 |
| ------ | ----------- | ----------- | ---- |
| 50     | 8.0 ms      | 2.7 ms      | 3.0× |
| 200    | 35.8 ms     | 6.7 ms      | 5.4× |

单 tick 从约 119µs 降到约 22µs（200 实体），且随实体数增长的斜率明显变缓（主要成本从
分配转向回调遍历本身）。工具：`test/multiplayer-perf-bench.test.ts` 场景 E（不挂 verify）。

## 17. 高性能服务体系：帧预算调度器与区块扫描热路径（2026-12-19）

**背景**：需求是「增强性能 + 提供一个高性能服务体系」。先用 `PerfService.report()` 做逐系统剖面，
定位到稳态下逐系统 CPU 合计仅约 0.5ms，尖峰集中在两处**周期性立方区域的 `world.getBlock` 密集扫描**：
`warmth`（每 0.2s 扫 13³ 格）与 `fire`（每 0.25s 扫 25×17×25 格）。

### 17.1 观测层（服务体系）

- `PerfService`：定长环形窗口 `WINDOW=120`；`record()` 热路径零分配（命中 Map 后只写 `Float32Array`），
  `report()` 低频按 p95 降序输出逐系统热点；`endFrame()` 记录整帧墙钟并统计 `overBudgetFrames`。
- `FrameScheduler`：阶段 `input → simulate → render → post`，排序键 `phase → priority → seq`（稳定）；
  `critical` 每帧必跑；`background` 在系统 CPU 累计 `spent >= budget` 时让位（`deferred < maxDeferFrames=6` 防饿死）；
  `intervalFrames` 每 N 帧；系统抛错 `try/catch` 隔离并计数。软预算单一来源：`setBudget(ms)` 同时下推 `PerfService`。
  接线在 `src/bootstrap/frame.ts`，预算由 `?sched=ms` 解析（默认 12ms，0 = 关裁剪）。
- 纯逻辑回归：`test/perf-services.test.ts`（32 项，挂 verify）。

### 17.2 E18：帧预算调度器同页受控实验（硬规则 #14）

工具 `test/experiment-perf-scheduler.mjs`（**不挂 verify**）。同一页四相位 A(0) → B(12) → A'(0) → C(0.05)，
逐相位前 `perf.reset()` 隔离窗口：

| 相位 | budget | 帧 avg / p95  | 系统CPU p50 | bg 执行率 | 跳过 |
| ---- | ------ | ------------- | ----------- | --------- | ---- |
| A    | 0      | 185.0 / 252.8 | 0.400 ms    | 100.0%    | 0    |
| B    | 12     | 182.1 / 255.1 | 0.300 ms    | 100.0%    | 0    |
| A'   | 0      | 181.6 / 264.9 | 0.500 ms    | 100.0%    | 0    |
| C    | 0.05   | 180.9 / 253.6 | 0.300 ms    | 55.6%     | 240  |

读法：稳态 12ms 软预算**永不触发裁剪**（系统 CPU 合计远低于预算，符合预期）；C 相位证明让位机制有效，
且 `critical` 系统 CPU 不因裁剪变慢。整帧墙钟（约 180ms）由无头软件 WebGL 主导，不代表真机。

### 17.3 热路径：warmth / fire 的立方扫描

**根因（含一处隐藏的内存泄漏）**：温暖系统的逐格热源判定原先调用 `Smelting.cell(x,y,z).burn`——
而 `cell()` 是**写路径**（缺省会创建空 cell 并入 `cells` 表）。13³ 格 / 每 0.2s 等于每秒给熔炉表插入约
1.1 万个空 cell，随玩家移动无限膨胀（GC 压力 + Map 扩容，即 warmth 3.3ms 尖峰的来源）。

改动（不改玩法数值与存档结构）：

- `Smelting.heatAt()`：只读访问器（不创建 cell）；`hasBurning` 加 `cells.size === 0` 短路，常态零分配。
- 热源名一次性解析为方块 id 集合，热路径改按 id 数值预筛（省去逐格 `registry.get(id).name` 的 Map 查找 + 字符串比较）。
- `scanHeatSources` 遍历顺序改为 **x/z 在外、y 在内**：y 不改变区块列，可让 `World.chunkAt` 的单条目
  区块缓存整列命中，避免逐格换列触发 `chunkKey` 字符串构造 + Map 哈希（命中集合不变，仅 `onFound` 顺序不同）。
- 装配根 `gameplay` 的 `entities.update` / `maintainPopulation` 参数对象与闭包提升为复用对象（沿用 `aiFrameCtx` 做法）。

**实测**（`PerfService` 逐系统剖面，无头 Chromium + 软件 WebGL，seed=2026，各 300 帧）：

| 系统     | 指标 | 优化前  | 优化后  |
| -------- | ---- | ------- | ------- |
| warmth   | max  | 3.300ms | 0.300ms |
| warmth   | p95  | 0.900ms | 0.200ms |
| fire     | max  | 3.200ms | 0.900ms |
| fire     | p95  | 0.600ms | 0.400ms |
| gameplay | p95  | 0.500ms | 0.400ms |

护栏：`test/smelting.test.ts` 新增「大量只读探测不膨胀 cells 表」；`test:warmth` / `test:fire` 语义不变。

**验证口径**：`verify` 的版本 / 清单 / lint / typecheck / build / 逻辑 / AI / 服务 / 诊断 / 地形 / 内容 /
移动端 / 视觉各组全绿。浏览器端到端 `test:smoke` 在**空闲环境**下 142 项全过（`SMOKE_EXIT=0`）；
唯一不稳定项是「玩家受伤」类时序断言（火焰灼烧、僵尸攻击、摄影预览位移阈值）——它们对帧率敏感，
在软件渲染 + 并发负载下（实测帧时可达 287ms avg / 500ms p95，即约 3~4 fps）会偶发轮询超时，
**同一二进制多次运行 pass/fail 不一致**，属沙箱环境抖动而非产品回归（火焰灼烧走的伤害分支
`FireSystem.applyDamage → isHeatAt(脚下格)` 不经过本轮改动的任何代码路径）。

顺带修一处harness 不确定性（硬规则 #16「产品对、测试错就修正测试」）：`test/survival-smoke.mjs`
的僵尸用例原先依赖 `Entity.yaw` 的随机初值（`Math.random()`），而 AI 目标选择首步 `CanSeeTarget`
受 120° FOV 约束——僵尸若出生即背对玩家则不会主动转身，只能等游荡状态机每 3.5~7.5s 随机换向，
低帧率下极易超出 10s 轮询窗口。改为出生后把僵尸 yaw 正对玩家（`atan2(-dx,-dz)`，与 entity.ts 追敌同式），
使该断言只检验产品行为本身。浏览器组在本沙箱需 `CHROME_PATH` 指向缓存 Chrome。

## 18. 光影重塑受控实验（2026-12-20）

**假设**：把天空 / 雾 / 昼夜光比改为「以太阳高度角为自变量的关键帧模型」，加入月光方向光、夜间暖色方块光与
**太阳高度光比**，并修正天穹 shader 漏 sRGB 编码后，黄昏 / 黎明的画面差异明显且可测，正午也不再发白
（白天关键帧下沉一档 + 编码修正）。

**对照与翻转**：同一页内翻转 `sky.refined`（`?atmos=legacy` 是同一开关的 URL 入口）：

| Arm        | 内容                                                |
| ---------- | --------------------------------------------------- |
| `legacy1`  | 改造前：夜 / 昼两色混合 + 暮光单点叠加 + 正午不衰减 |
| `refined1` | 关键帧模型 + 太阳高度光比 + 月光 + 雾距模型         |
| `refined2` | 同 `refined1`（噪声底）                             |
| `legacy2`  | 同 `legacy1`（噪声底）                              |

**冻结**：停掉全部调度槽位（区块 / 天空 / 玩家 / 粒子都会改画面），相机与视角钉死，
`sky.localTime = 0`、`sky.weather = null`、`chunks.waterTime = 0`，每个 arm 手工 `sky.update(0, 0)` 一次。
四轮的分辨率 / 顶点数 / 视角必须完全一致（闸门 1），同 arm 两次测量 MAD 必须为 0（闸门 2）。

**判据**：四个时刻都要求 `signalMAD > max(0.8, 3 × noise)`；
模型状态另验「正午无月光 / 深夜月光接替日照 / 夜空更暗 / 正午天穹更深 / 黄昏直射光衰减 / 黎明与黄昏地平线分色」。

**实测**（无头 Chromium + SwiftShader，1280×760，seed=2026，渲染距离 4，281,076 顶点）：

| 时刻 | signalMAD | noiseMAD | refined 地平线 | legacy 地平线 | refined 直射光基值 |
| ---- | --------- | -------- | -------------- | ------------- | ------------------ |
| 正午 | 2.259     | 0        | `#b7d4ff`      | `#c4ddff`     | 1.08               |
| 黎明 | 13.832    | 0        | `#e0b5bf`      | `#cecddf`     | 0.14               |
| 黄昏 | 15.922    | 0        | `#ecb486`      | `#c7bac3`     | 0.19               |
| 深夜 | 4.012     | 0        | `#131c38`      | `#1b2547`     | 0.10（月光 0.36）  |

正午信号来自「白天关键帧下沉 + 编码修正」导致的整体色域变化；黄昏信号最大，因为除调色外世界亮度也随太阳高度
从 legacy 的 0.92 压到 0.19，画面从「白天加橙滤镜」变成真正的日落。深夜信号来自夜空从纯黑提为深蓝、
月光方向光上线（云层同时压暗偏冷）。

**复现**：`npm run test:experiment-atmosphere`（= build + `test/experiment-atmosphere.mjs`，不挂 `verify`）；
产物在 `test/artifacts/atmosphere-exp/`。19/19 闸门通过才退出 0。
