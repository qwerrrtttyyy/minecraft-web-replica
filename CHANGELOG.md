# 更新日志（Changelog）

本项目所有值得注意的变更都记录在此文件。
版本号遵循「双轨版本」约定：正式版 `vN`（里程碑）/ 迭代版 `X.Y.Z`（日常迭代），
唯一来源为 `src/core/version.ts`。本文件是版本沿革的唯一记录；README 只描述项目当前状态。

## [未发布] 内容更新：灌木丛与草丛 - 2027-01-02

> 末位追加 7 个十字面植物方块（id 473~479，3 灌木 + 4 草丛），mod 分配器起点顺延到 480（容量 65056），
> 内置方块 436 种、最大 id 479；图集追加 10 张纹理（7 方块 + 3 灌木果实物品图标，基线 653 → 663）。
> 不改既有方块 / 物品 id 与数值契约，不引入 `Math.random`。

### 方块与生态

- **灌木（473~475）**：`hazel_bush`（榛子灌木）、`currant_bush`（红醋栗灌木）、`gooseberry_bush`（醋栗灌木）。
  破坏 / 采收掉自身与对应果实（50% 概率）；保留果实配色，不参与群系染色（与 `rose_bush` / `sweet_berry_bush` 同口径）。
- **草丛（476~479）**：`blue_fescue`（蓝羊茅）、`tufted_hairgrass`（丛生发草）、`fountain_grass`（狼尾草，`crossHeight: 0.9`）、`clumping_grass`（丛生草）。
  灰度贴图参与群系染色；加入 `spreadable`（草方块蔓延）与 `meadow` 自然生成权重；平原群系低权重生成榛子灌木、红醋栗灌木与全部草丛，森林 / 针叶林补生醋栗灌木与林下草丛。
- **物品与食物**：新增 `hazelnut`（榛子，食物 3 / 饱和 1.8）、`currant`（红醋栗，2 / 1.2）、`gooseberry`（醋栗，2 / 1.2），
  在 `ITEMS` 注册并配物品图标；植物特性写入 `PLANT_TRAITS`（灌木走作物能量体系，草丛低阈值低消耗铺开能量网络）。
- **账本同步**：`MOD_BLOCK_ID_START = 480`、`MOD_BLOCK_ID_CAPACITY = 65056`；内置方块 436 种、最大 id 479；
  图集基线 `ATLAS_USED_TILES_BASELINE = 663`（内置 627 + 插件植物 36）。
  同步更新 `AGENTS.md` / `docs/MOD-SYSTEM.md` / `docs/features/` / `scripts/check-docs.mjs` 与全部主题账本测试。

## [未发布] 联机体系升级：会话续传、房间聊天与连接治理（协议 v10） - 2027-01-01

> 联机从「连上后只能断线重来」升级为可持续运营的房间体系：断线保留座位并按水位续传、
> 房间内聊天、心跳失联与座位宽限期治理。协议 `PROTOCOL_VERSION` 9 → 10（两端须同版本，
> 旧版帧照旧被丢弃并计数）；不新增依赖，不改方块 / 物品 id 与单机模拟。

### 会话续传（RESUME / RESUME_OK）

- 访客带稳定 `clientId` 加入；宿主维护 `clientId -> 座位` 映射。传输断开或超过 `peerTimeoutMs`
  （默认 15s）无任何帧时，`suspendPeer` 把座位标为「重连中」并保留 30s（`resumeGraceMs` 可配），
  不再立即除名。
- 宽限期内访客以同一 `clientId` 发 `RESUME`（携带已应用水位 `have`），宿主回 `RESUME_OK`
  （`resumed` 标记是否沿用旧座位）并只补 `have` 之后的编辑缺口；新会话的 `EditLog` 以 `have`
  预置水位（`seedAppliedThrough`），不会把已应用的旧 seq 误登记成丢包。
- 同一 `clientId` 换了新 peerId 时，宿主迁移座位键（水位 / 冷却 / 限流 / 失联时刻）并通知链路
  迁移远端位置 / 状态 / RTT / 信令桶，避免同一访客出现两条身份。
- 宽限期到期由 `expireSeats` 真正除名并广播成员快照；过期后仍可用同一 `clientId` 续传，按新座位
  接入（`resumed=false`）但水位仍从 `have` 续上。
- 访客面板新增「重新连接」按钮（仅访客可用，`MultiplayerLink.resumeRoom`）：重新举手并产出新一轮
  待搬运信令，手工信令按 ①/③ 再交换一次即可续传；链路 `status()` 新增 `reconnecting` / `resumed`。

### 房间聊天（CHAT）

- 宿主与访客共用面板聊天区（输入框 + 发送 + 聊天史，仅房间内可用）。
- 访客提交文本经控制字符清洗 / 空白折叠 / 200 字截断后，由宿主按成员表权威重写 `id` 与 `name`
  再广播全房间；访客伪造身份无效。单访客默认 150ms 最小间隔防刷屏（超限计入 `droppedChatCount`）。
- 本地聊天史保留最近 50 条并按 `mid` 去重：访客乐观回显与宿主回声只留一条；宿主自身消息以
  `hostName`（默认「宿主」）广播。
- 宿主保留最近 50 条聊天史（`chatHistoryLimit` 可配），新成员加入或续传时定向回放；接收端按 `mid`
  去重，重连不会出现重复聊天。
- **成员禁言**：房主可在成员行「禁言 / 解除」（`mutePeer`，仅宿主可调用）；被禁言访客的聊天帧由宿主
  丢弃并计数，访客端聊天输入禁用并提示「你已被房主禁言」；`MEMBERS` 成员项新增可选 `muted`，面板把
  禁言成员标成「（已禁言）」。

### 热路径优化

- 失联判定：`HostSession.onMessage` 不再逐帧读取时钟，只记录递增帧号；`pollTimeouts` 采样时才把帧
  活动折算进 `lastHeard`（单测守卫：连续 50 帧进度上报 0 次时钟读取）。
- 面板聊天区只在「条数 + 末条 mid/文本」变化时重绘，避免 300ms 轮询反复拼接整份聊天史。
- `status().members` 对访客角色也返回成员快照（含 `connected` / `muted`），不再只对宿主可见。

### 连接治理与面板

- `MEMBERS` 成员项新增可选 `connected`（旧格式缺省按在线处理）；面板把重连中成员标为「（重连中）」，
  状态栏显示重连中人数；房主移出成员立即除名。
- 宿主侧 `HostTransport.addPeer` 回收已关闭的旧通道再重建，断线重连的新信令不会喂给死连接。
- 新增 `test/multiplayer-upgrade.test.ts`（19 项：协议往返 / 会话续传 / 座位迁移 / 聊天 / 聊天史回放 /
  禁言 / 失联热路径 / 链路泵 / 面板），登记为 `test:multiplayer-upgrade`（kernel 组）；既有联机回归同步通过。

### Headless CLI 服务端对齐 v10

此前浏览器联机宿主已具备 v10 能力，headless CLI 服务端仍停在 v9 语义（成员表只有 `id/name`、
忽略 `CHAT` / `RESUME`、断线即除名）。本轮把服务端补齐到同一口径，两条联机栈不再行为漂移：

- **`HELLO` 报名**：客户端上报昵称与稳定 `clientId`；服务端维护 `clientId -> 座位` 映射，
  世界身份（种子 / 类型 / 行星尺寸）与本机不符时定向拒绝该连接（只拒这一方，不误伤房间其他人）。
- **`CHAT` 房间聊天**：服务端按成员表权威改写 `id` / `name`（客户端自报身份作废）后广播全房间；
  150ms 最小间隔限流与禁言丢弃均计入丢弃计数；服务端保留最近 50 条聊天史，新成员加入 / 续传时定向回放。
- **`RESUME` / `RESUME_OK` 会话续传**：断线保留座位 30s（`resumeGraceMs` 可配），宽限期内以同一
  `clientId` 重连时**沿用原座位 id**（成员表引用稳定，禁言状态一并继承）并按 `have` 补发编辑缺口；
  座位过期后按新成员接入（`resumed=false`）但水位仍从 `have` 续上。
- **`PROGRESS` 水位自愈**：客户端上报已应用水位，落后即按缺口补发；水位回退（客户端丢帧）时
  立即补发、不受补发冷却限制。
- **虚拟时钟**：座位宽限期与聊天限流改走按 `flush` 累计的虚拟时钟，不读墙钟——断线重连与限流
  行为因此可离线复现（不引入墙钟断言）。
- 抽出共享模块：`services/replay/worldIdentity.ts`（世界身份判定，两端同一口径）、
  `services/replay/limits.ts`（v10 共享限额）；服务端只依赖轻量模块，不把整棵浏览器会话图拖进 Node 侧。
- 新增 `test/server-session-v10.test.ts`（8 项：HELLO 报名 / 聊天权威改写 / 限流 / 禁言 /
  续传沿用座位 / 座位过期 / 水位自愈 / 世界身份拒绝），登记为 `test:server:session:v10`（engine 组）。
## [未发布] 岩浆湖洞与熔岩喷涌：岩浆 / 喷涌口与地下湖洞 - 2027-01-01

> 未发布口径的变更记录（VERSION / RELEASE 保持 `1.6.11` / `v1` 不动）。目标：围绕岩浆湖 / 火山岛与荒芜大陆做一次
> 内容更新——岩浆液体与岩浆建材、岩浆喷涌口的 13 日周期喷涌、地下 7×5×7 岩浆湖洞。红线：不改联机协议、
> 不改既有方块 / 物品 id 与数值契约表（新增内容一律末位追加）；不新增依赖；不引入新的随机源（无
> `Math.random`）；群系只在 `BiomeId` 末尾追加（本次不新增群系），既有 45 条群系谓词一字不改。

### 方块与美术

- **方块段 458~465（8 种，末位追加）**：`lava`（液体，light 15，无掉落）、`magma_block`（掉
  `magma_clump`）、`lava_stone`、`lava_bricks`、`magma_bricks`、`lava_fountain`（light 12，喷涌口锚点）、
  `magma_crystal`（plant，掉 `lava_shard` 1~2）、`blackstone`。全部程序化像素纹理（图集 tile 基线
  634 → 647，新增 13 张：lava 3 面 + 7 个单面方块 + 3 个物品图标）；`MOD_BLOCK_ID_START` 458 → 466
  （容量 65070）。
- **新物品**：`magma_clump` / `lava_shard` / `lava_pearl`，登记创造 / 生存物品表与 JEI / 合成索引。

### 生成 / 结构 / 战利品

- **岩浆湖洞**：7×5×7 地下结构（地下 14，cell 112，chance 0.18，salt 0x1d10），只在 `volcano` /
  `wasteland` 出现；地面为熔岩石 + 岩浆块点缀，残壁为熔岩砖，穹顶为岩浆砖，中央 3×3 熔岩池（y1~2）
  中柱为 `lava_fountain`，四角 / 东侧为 `magma_crystal` 与 `magma_block` 装饰；箱锚点 `(5,1,3)`，
  战利品为 `lava_shard` / `magma_clump` / `lava_pearl`。
- **喷涌调度**（`src/world/lavaEruption.ts`）：每 13 个游戏日一个循环，第 9~11 日（0 起）为窗口、
  第 10 日峰值；全局窗口发 `lava:eruption` 事件 / HUD toast，每口喷涌口用坐标 + 种子哈希独立相位
  （0~12 偏移），只有落在窗口内才触发，事件为 `lava:vent:eruption`。

### 玩法 / 工艺

- `LavaSystem`（`src/world/lava.ts`）以水平半径 6、垂直半高 4 扫描玩家附近：岩浆接触 4 伤 /
  脚下岩浆块 1 伤，引燃可燃方块（含空气下方支撑），粒子与 `fire:ignite` 事件；伤害只认玩家 /
  实体脚与身体格或脚下岩浆块，扫描范围内的远处岩浆不会扣血。喷涌写入瞬时 lava（record=false，
  8~12 秒后回落 air），不污染存档差分；同一喷涌口同一周期相位只触发一次。总闸为
  `settings.weather`，HUD 开关、启动设置与 `applyAllSettings` 均同步 `lava.enabled`，关闭后
  不产生新伤害 / 引燃 / 喷发，已有瞬时 lava 仍会清理。
- 配方：`lava_bricks` / `magma_block` / `magma_bricks` / `magma_crystal` / `lava_fountain`；
  烧炼：`lava_stone` → `blackstone`。

### 测试与文档

- 新增 `test/lava-update.test.ts`（6 个用例：方块 / 物品账本、13 日调度与逐口相位、灼伤 / 引燃、
  离开后停止伤害、远处不接触 / 脚下岩浆块 / 总闸关闭、喷涌去重与瞬时清理），登记为
  `test:lava-update`（gameplay 组）；结构 / 战利品 / 草原顺序账本同步加入 `lava_chamber`。
  账本守卫同步：内置方块 422 种、最大 id 465、mod 起点 466、容量 65070；图集基线 647。
  文档同步（README / README_EN / AGENTS / TESTING / ARCHITECTURE / features / scripts/mod-schema.mjs）。

## [1.6.13] 溶洞更新：石灰岩、滴石与地下暗河 - 2027-01-01

> 未发布口径的变更记录（VERSION / RELEASE 保持 `1.6.11` / `v1` 不动）。目标：围绕喀斯特溶洞做一次
> 大型地下内容更新——石灰岩 / 钙华 / 滴石建材、溶洞生态与晶簇、地下暗河与溶洞厅、洞穴生物。红线：
> 不改联机协议、不改既有方块 / 物品 id 与数值契约表（新增内容一律末位追加）；不新增依赖；
> 不引入新的随机源（无 `Math.random`）；群系只在 `BiomeId` 末尾追加，生成器只做级联后的哈希改写谓词，
> 既有 43 群系谓词一字不改。

### 方块与美术

- **方块段 426~457（32 种，末位追加）**：溶洞石材 12（石灰岩 / 磨制石灰岩 / 石灰岩砖 / 錾制石灰岩 /
  石灰岩柱 / 钙华 / 磨制钙华 / 钙华砖 / 滴石岩 / 方解石 / 方解石砖 / 暗河石）、溶洞矿脉与晶簇 4
  （方解石矿石 / 溶洞晶块 / 溶洞晶簇 / 溶洞苔块）、溶洞生态 8（溶洞苔 / 洞穴蕨 / 洞穴菇 / 菇盖块 /
  钟乳石 / 石笋 / 滴藤 / 盲苇）、溶洞建材与光源 8（溶洞灯 / 荧光灯 / 滴石砖 / 錾制滴石 / 滴石柱 /
  磨制暗河石 / 暗河石砖 / 溶洞珍珠块）。全部程序化像素纹理（图集 tile 基线 597 → 634）；
  `MOD_BLOCK_ID_START` 426 → 458（容量 65078）。

### 地形与群系

- **2 个喀斯特群系（43 → 45）**：峰林石山（平原高地的石灰岩峰丛，石灰岩 / 钙华层理 + 溶洞晶簇 / 石笋 +
  地下溶洞植物）、溶洞泉谷（森林里的溶蚀谷地，草地覆石灰岩层理，洞穴植物密度最高）。
  全部走「级联后按列哈希改写」路径（与行星式 / 海洋细分同口径），`hash2i` 自带回绕，
  行星接缝两侧恒一致；既有 43 条群系谓词一字不改。
- **喀斯特地层与溶洞生态**：两群系地下层理含滴石岩 / 暗河石（自然可采）；方解石矿脉只在喀斯特群系
  生成（独立矿脉序列，不改旧矿脉随机数，允许替换喀斯特岩层）；地下洞穴地面分布溶洞苔 / 洞穴蕨 /
  洞穴菇 / 石笋 / 溶洞晶块 / 溶洞苔块，洞顶独立悬挂钟乳石 / 滴藤（`hanging` 十字面，支撑来自上方）。

### 工艺与生物

- **溶洞材料链**：方解石矿石掉方解石碎片 → 4 碎片合成方解石 / 2×2 做方解石砖；石灰岩煅烧成方解石、
  钙华磨光、滴石岩烧成钙华；石灰岩 / 钙华 / 滴石 / 暗河石三件套、溶洞灯（蝙蝠翼 + 方解石碎片 + 溶洞苔块）、
  荧光灯（方解石碎片 + 溶洞珍珠 + 甲虫壳）、溶洞苔块 / 菇盖块 / 溶洞晶块与溶洞珍珠块共 20 条新配方；
  发光菇为溶洞新食物（2 点饥饿）。蝙蝠翼与甲虫壳均有工艺用途，不再是纯收藏掉落。
- **两种新生物**：洞穴蝙蝠（夜行飞行，喀斯特群系夜里刷新，掉蝙蝠翼）与溶洞甲虫（喀斯特群系夜间敌对，
  掉甲虫壳）；行为树走 JSON 单一真源（schemaVersion 2），已在 bootstrap/entities.ts 注册到 AIService。
  顺带补齐行星式更新遗留：星蛾 / 陨星浮灵行为树此前仅导出未挂载，本次一并注册到 AIService。
- **溶洞厅**：9×5×9 地下结构（暗河石地面 + 石灰岩残壁 + 滴石岩穹顶 + 中央石笋柱 + 溶洞晶簇 + 溶洞灯暖光），
  只在两个喀斯特群系地下 14 格出现，箱内掉方解石碎片 / 溶洞珍珠 / 发光菇 / 蝙蝠翼 / 甲虫壳。

### 溶洞水文

- **溶洞滴水季**（`src/world/karstflow.ts`，与潮汐 / 流星雨同口径的确定性纯逻辑，不读系统时间、
  无 `Math.random`）：每 7 个游戏日一个周期，第 3~5 日为滴水 / 涨水窗口（强度包络 0.6 / 1 / 0.7，
  每轮有独立性格系数），地下河相对水位随强度在 0.35~1 之间抬升；窗口首日 HUD toast 并广播
  `cave:karstflow` 事件（载荷含当日强度与水位）。

### WebGPU 实验轨道（基于现行 main 重做）

- 现行 main 已移除 PostFX / QualityGovernor 体系并换过区块材质注入点，旧实验分支补丁不再适用。
  本轮按新基线重建编译期双轨（`__WEBGPU_BUILD__` define + `three/webgpu` / `tsl-compute` 别名）、
  后端决策接缝、Engine 结构接口与异步 init 门闩；默认构建逐位不变，auto 恒 WebGL、
  仅显式 `?renderer=webgpu` 启用、总闸关闭回退。
- 阶段 3 的 compute 内核与 storage 直连渲染材质按新基线重落：只读镜像与可写节点共用
  `StorageBufferAttribute`，`createSkyColumnRenderMaterial()` 在片元阶段直读 storage。
  真机同场 A/B：CPU 真源与两路径像素 `mismatches=0`、非零点 27120/27120 全对应，
  含读回约 8~10 ms vs 直连约 4~5 ms（约 1.6~2.1×，精确数值见 `bench/compute-render-report.json`）。
  边界：单区块实验面板、不接主渲染链、不替换生成 Worker、不承诺帧率收益；
  现行 main 的 GLSL / ShaderMaterial 在 WebGPU 下有已知的 NodeMaterial 兼容提示，
  `test:visual:webgpu` 单独计数并从页面错误断言排除，不冒充主场景视觉等价。
  `test:visual:webgpu:atmos` 用 `?atmos=legacy` 做天穹对照（main 已移除后处理体系）。
- 清单同步：`test:tsl-compute` / `test:tsl-compute-render`（gate）、`test:webgpu` /
  `test:renderer-factory`（kernel）、`build:webgpu`（build）登记进 SUITES；
  6 个真机入口登记为 MANUAL，5 个真机脚本登记为 TOOLS。CI 8 阶段结构不改。
  新增规格 / 计划 / 基准文档并登记索引。

### WebGPU 轨道：灰度开关 / 能力探测 / 一键回滚（L3 结构准备，1/4）

- `options.ts` 新增 `webgpuRollout: off | canary | full`（默认 off，`pick` 校验），
  经 `boot → buildBase → selectRenderer` 逐级透传；档位只在启动期读取。
- `renderBackend.ts` 新增 `canAutoPromote` / `resolveWithRollout` 与
  `WEBGPU_L2_COMPLETE` 闸门（`rendererFactory` 恒 false、由分级门禁把守）：
  只有 L2 全达成 + 实验总闸开 + canary/full + auto 档 + 能力齐备才可能升格。
  **auto 恒 WebGL 红线不动**，L3 第 1 项仍 PEND。
- 新增 `probeWebGPUCapability` 异步适配器探测（`requestAdapter()`），返回 null /
  抛异常 / 非安全上下文一律倒向 WebGL。
- 持久化一键回滚：`WEBGPU_ROLLBACK_KEY` + `set/isActive/clear`；决策层见标记即
  强制 `forced-webgl` 且不安装 TSL 注册处，下次加载走完整默认 GLSL 主链。
  Engine 新增 `rollbackRenderer()`（设备丢失重建失败自动触发 / 运行期显式调用）、
  `deviceLostRollbacks` 诊断计数；`base` 接 `onRendererRollback` 与
  `?resetRollback=1` 运维清除通道。不做「换 WebGL 后端却留着节点材质」的假恢复。
- `test/renderer-factory.test.ts` 新增 6 组数值化用例；`check:rollout` 14 项契约
  登记 gate；`test:rollback` 真机确认回滚态强制 WebGL 出画面；reset 后 WebGPU
  路径容器下 device lost，归档为 `partial` / `ok=false`，不冒充通过。
- 默认产物增约 1.2 kB 纯决策逻辑（灰度档位 / 回滚标记），不含任何
  WebGPURenderer / TSL 节点材质代码；auto 仍恒 WebGL，行为逐位不变。
- L3 门禁第 4 项从「选项里出现 webgpu」收紧为逐环能力检查；L3 0/4 → **1/4**，
  当前级别仍 L1。边界：不宣称 auto 升格、跨浏览器能力或帧率收益。

### WebGPU 轨道：单轮达成被跨轮复测推翻，判定收紧（L2 口径纠偏）

- 上一轮据三次独立运行的 3/3 档更快把「多数档端到端更快」判为达成；本轮真机
  全组复测出现 **1/3 档更快**（CPU 与 GPU 同向抖动），单轮数字不足以支撑达成。
- `test:path-ab` 支持 `MC_PATH_REPEATS=3` 同页连续 3 轮，新增
  `test:path-ab:stability` 与 `bench/path-ab-stability-report.json`：归档每档每轮
  是否更快、`perScale` 全轮达标数、每轮等价性与更快档数。容器结果 `ok=false`
  （3 轮仅 1/3 档全轮更快），判定「不成立，需真实 GPU 环境复测」。
- 就绪度门禁该项从「单轮 `fasterCount>=2`」收紧为「单轮结构完整且逐像素等价
  - 跨轮报告所有档全轮更快 + 每轮多数档更快 + 口径契约」，**回到 PEND**
    （L2 2/3 → 1/3），不把单轮结果包装成通过。旧 `compute-ab-report.json` 作为
    「含读回形状不划算」历史证据写进 evidence。
- `check:path-ab` 11 → **12 项**，新增「同页多轮框架与跨轮报告齐备、门禁基于跨轮
  判定」；契约不再依赖一次运行的 `fasterCount`，避免真机组重生成报告把门禁变红。

### WebGPU 轨道：生产路径形状同场对照（L2 口径对齐，后被上条收紧）

- 新增 `test:path-ab` / `test/webgpu-path-ab.mjs`：把「相对原版 CPU 多数档更快」
  的判定口径从**含读回**旧形状（已不代表生产路径）换成**免读回直连**。两路都
  走到「结果能用于画面」再停表，共用同一个 RT / readPixels / renderAsync，
  交错配对 6 轮取 min：A = `cpuSkyColumns` + DataTexture 上传；
  B = `compute.dispatch` + 节点材质只读 storage（无 `getArrayBufferAsync`）。
- 三轮独立真机运行，三档 [1,4,8] 全档逐像素等价、非零点与 CPU 真源全对应，
  **三轮均 3/3 档更快**（8 档省 2.1~3.8ms）。`bench/path-ab-report.json`
  记 `ok=true / fasterCount=3`；旧 `bench/compute-ab-report.json` 留作「含读回
  形状不划算」的历史证据。
- 新增 `check:path-ab` 11 项口径契约（公平性 / 交错配对 / 等价性 / 诚实字段），
  就绪度门禁该项改为基于本报告 + 契约，L2 1/3 → **2/3**，当前级别仍 L1。
- 诚实边界：容器 SwiftShader 下渲染读回主导，这是端到端形状对照而非主场景帧率
  测量；不宣称帧率收益或主场景逐像素视觉等价。

### WebGPU 轨道：派发去重与上传收益跨轮次稳定性框架（L2 基础设施）

- `tslSkyBridge.ts` 新增派发去重：FNV-1a 指纹扫整列 + 中心坐标 + 遮光表版本，
  仅当「指纹相同 + 同一活跃 compute 实例 + 门控为 1 + 非回退态」四条件成立时
  跳过上传与 dispatch。改一格方块 / 跨区块 / 注册表变化 / 设备丢失重建实例都会
  立即重派；失败与 `disable()` 清指纹。诊断与探针新增 `skipped` 计数。
  这是**结构性收益**（少传 512KiB / 少一次派发），不宣称省时。
- `check:sky-bridge` 19 → **23 项**，含指纹数值化对照（同列同参稳定、单格 /
  坐标 / 表版本变化必然改指纹）与四条件 / 实例变化 / 失败重派的断言。
- `test:upload:ab` 支持 `MC_UPLOAD_ROUNDS`，新增 `test:upload:stability`
  （同页 3 轮同场 A/B）与 `bench/upload-stability-report.json`：归档每轮等价性、
  达标档数、三档 `savedMin` 与 `perScale` 跨轮达标次数。默认 1 轮报告形状不变。
- 真机 3 轮：每轮三档逐字节等价，`savedMin` 在 -0.1~0.7ms 漂移，
  **0/3 档跨轮稳定达标**，报告 `ok=false`。L2「跨轮次稳定」门禁从「缺框架」
  收紧为「单轮 + 3 轮报告 + 每档跨轮达标 + 每轮等价」全检，仍保持 PEND。
- 三个真机脚本统一 Biome 兼容 JSON 输出，报告重生成不再让静态门禁变红。
- 真机实证：新产物 `dispatches=2 / skipped=3`（去重前同场景 4 次），
  5 次同步机会跳过 3 次、少传约 1.5MiB，画面正常 / 兼容提示 0 / 零回退。

### WebGPU 轨道：主场景帧预算与稳态多轮基准（L2 首个达成项）

- 新增 `test:frame-budget` / `test/webgpu-frame-budget.mjs`：同一实验产物、固定
  seed 直达 playing、网格收敛预热后，用页面内 rAF 采样器采 3 轮 × 90 帧间隔
  （min / p50 / p95 / max / mean），并归档引擎 fps / draw call / 三角面 / 驻留
  网格 / 天空光桥派发状态与 storage 显存口径，输出 `bench/frame-budget-report.json`。
- 真机（容器 SwiftShader）：p50=358.3ms、p95=540.5ms、fps≈2.8、漂移 37.59ms，
  `drawCalls=566`、`bridge.dispatch=25 / fallback=false`。显式写
  `claimsFpsGain=false` / `claimsBudgetMet=false`：只建立可复现基准，不宣称
  帧率达标或相对原版更快；设备丢失按 SKIP-ENV 处理，不写 ok 报告。
- 分级门禁该项从「文件存在」收紧为「脚本 + 清单登记 + 报告 3 轮 / 聚合字段 +
  桥状态 + 两个诚实字段」全检，L2 0/3 → **1/3**，当前级别仍 L1。
- 诚实边界：rAF 间隔是主循环帧节奏，不是 GPU 耗时分解；软件适配器远未达
  16.67ms 预算，需在真实 GPU 环境复测并与 WebGL 同场对照。

### WebGPU 轨道：compute 天空光列接入主渲染链（L1 收官 13/13）

- 新增 `tslSkyBridge.ts`，把 `?gwlight=storage` 的屏幕 UV 近似诊断层换成生产级
  接线：storage 索引 `idx = y*256 + lz*16 + lx` 与 `cpuSkyColumns` /
  `initColumnLight` 第 1 步逐点一致，节点材质用 `positionGeometry` 反推同一索引；
  输入取 `chunk.blockColumn()` + `buildLightTables()`，与 CPU 真源同源。
- 派发时机由 `ChunkManager.update()` 每 0.5s 节流驱动，只 `dispatch` 不读回；
  活跃 compute 实例由 WebGPU 后端创建时登记（设备丢失重建自动更新），
  实验轨道默认开启，`?gwlight=cpu` 全 CPU 对照，dispatch 失败时门控 uniform
  置 0 自动回退 CPU `aLight`。`dispose()` 关闭桥，探针 `__mcSkyBridge` 可观测
  派发 / 失败 / 回退次数。
- `materialBackend` 注册处新增 `createSkyColumnBridge`，`computeBackend` 新增
  活跃实例注册处与 `SkyColumnBridgeHandle` 纯形状；ChunkManager 不直接 import
  任何 `three/webgpu` 代码，默认 WebGL 轨道逐位不变。
- 新增 `check:sky-bridge` **19 项**契约（含 256×层数索引逐点数值对照）。
  真机 `test:visual:webgpu` 出画面、兼容提示 0、`dispatch=4 / fallback=false`，
  归档 `bench/sky-bridge-report.json`。
- 分级门禁 L1 12/13 → **13/13**，当前级别 **L1**；修正「当前级别」判定为最高
  **连续**达成级（此前取第一个，L1 达成后仍显示 L0）。下一步转向 L2 性能达标。
- 诚实边界：compute 只产出第 1 步天空光列，BFS / 方块光 / `aLight` 打包仍 CPU，
  storage 只覆盖 `vLight.x`；单区块镜像同步中心区块，所有区块共用该列
  （refined 档亮度 152→108 即覆盖生效的副作用），不宣称视觉等价或帧率收益。

### WebGPU 轨道：片元细节全链节点化（L1 最后一组 GLSL 注入）

- 新增 `tslChunkFoliage.ts`：`FOLIAGE_GLSL` 的 foliageHash / Noise / Tint
  （锚点与 `FOLIAGE_ANCHORS` 同源，标量广播显式写 `vec3` 避开 WGSL 限制）、
  花抖动 / `folMask` / 群系染色 / 季相 / 冬雪顶（`dFdx` / `dFdy` 面法线），
  以及 `SUN_SHADOW_GLSL` 的 6 步几何步进（`occ` 单调 max，构图期展开可省
  break；只压暗天空光并褪太阳染色）。至此 `injectLight` 全部 GLSL 注入
  在实验轨道都有 TSL 等价。
- `colorNode` 按 GLSL 串联注入顺序消费：邻接族 → 花抖动 → folMask → 光照 →
  染色 → 雪顶；`vFolPos` 用未位移原始坐标，阴影 / 季相 uniform 与主链同源，
  number 型继续靠 `onFrameUpdate` 回读。默认轨道仍走原 GLSL 链，逐位不变。
- 新增 `check:chunk-foliage` 20 项契约自检（逐式常量 / 注入顺序 / 6 步展开
  等价性 / uniform 同源 / 双轨零影响）。真机 `test:visual:webgpu` 确认
  全链在 WGSL 下编译通过、出画面、兼容提示 0，归档
  `bench/chunk-light-report.json` 的 `foliage` / `visual.foliageAfter`。
- 生产化门禁 L1 11/13 → **12/13**：「其余 GLSL 注入点」达成，只剩 compute
  结果升格为生产光照真源一项。不宣称两后端逐像素视觉等价或帧率收益。

### WebGPU 轨道：顶点位移节点化（L1 风摆 / 浪形）

- 新增 `tslChunkMotion.ts`：用 `MeshBasicNodeMaterial.positionNode` 等价重写
  `injectSway` / `injectWaterWave` 的 `begin_vertex` 注入，delta 基于
  `positionGeometry`、世界坐标用 `modelWorldMatrix` 计算，坐标系与时机一致。
- 风摆逐式复刻世界坐标相位 / 每株哈希 / 阵风 / 弯曲 / 抖动 / 无风呼吸与
  `aSway>0` 门控；浪形的 5 频多向浪在**构图期展开**（`fi` 只依赖循环常量，
  数值与 GLSL 运行期 for 一致），叠加潮汐后 `clamp(-0.12, 0.5)`、只改 y。
- number 型 uniform 统一用 `onFrameUpdate` 每帧回读主链，避免时间 / 风场脱钩；
  ChunkManager 按通道分发 `motion: 'sway'` ×2 / `'wave'` ×1，默认轨道不变。
- 新增 `check:chunk-motion` 18 项契约自检。真机 `test:visual:webgpu` 确认
  `positionNode` 在 WGSL 下编译通过、出画面、兼容提示 0，归档
  `bench/chunk-light-report.json` 的 `motion` / `visual.motionAfter`。
- 生产化门禁 L1 9/11 → **11/13**（新增两项具体达成，「其余注入点」清单
  相应去掉风摆 / 浪形，仍诚实保持 PEND）。

### WebGPU 轨道：邻接族节点化（L1 边框剔除 / 草侧 overlay）

- `aAdj` 高 4 位族选择子 + 低 4 位四边邻接位。`tslChunkLight.ts` 逐式重写
  `installBorderAdjacency`（族 0，透明通道）与 `installGrassOverlay`（族 1，
  不透明通道）：`fract(uv())*16` 局部坐标、四边位解码、1px 边框 alpha 清零、
  `Vector4` uniform 采样 overlay tile、边缘 2px smoothstep 淡出。
  **顺序与 GLSL 注入点一致**：都在 color_fragment 之后、光照之前消费 diffuseColor。
- ChunkManager 按通道分发 `borderAdjacency` / `grassOverlayUv`，后者与
  `atlas.uv(GRASS_OVERLAY_TILE)` 同源；默认轨道仍走原 GLSL 链，逐位不变。
- `check:chunk-light` 25 → **32 项**（族解码 / 局部坐标 / 四边位 / overlay UV /
  光照前顺序 / 按通道分发 / 签名常量）。真机 `test:visual:webgpu` 确认
  `select` / `Vector4` uniform / `aAdj` 在 WGSL 下编译通过、出画面、兼容提示 0，
  归档 `bench/chunk-light-report.json` 的 `adjacency` / `visual.adjacencyAfter`。
- 生产化门禁 L1 7/9 → **9/11**（新增两项具体达成，「其余注入点」清单相应
  去掉 overlay / 边框，仍诚实保持 PEND）。

### WebGPU 轨道：图集平铺 TSL 等价切片（L1 贴图正确性）

- 此前节点材质用 `texture(map, uv())` 直接采样，Greedy Meshing 合并大 quad 的
  UV 是 0..w，会采到图集相邻 tile —— **贴图是错的**。`tslChunkLight.ts` 逐式
  复刻 `installTiledAtlas` 的 `vTileOrigin + fract(vMapUv) * uTileSize`：
  `aTileOrigin` 顶点属性 + `fract(uv())` + `Vector2` uniform；区块无 uv transform，
  `texture()` 自带 `colorSpaceToWorking`，与 GLSL sRGB 解码口径一致。
- `tileUvSize` 由 ChunkManager 传 `this.atlas.tileUvSize`，与 GLSL 安装同源，
  图集扩容自动跟随；默认轨道仍走原 GLSL 注入链，逐位不变。
- `check:chunk-light` 20 → **25 项**（同式 / uniform 口径 / 同源传参 / sRGB /
  签名常量）。真机 `test:visual:webgpu` 出画面、兼容提示 0；色彩数
  **11552 → 2496**、截图 703109B → 424786B，是跨 tile 杂色消失而非画质倒退，
  归档 `bench/chunk-light-report.json` 的 `tiledAtlas` / `visual.tiledAtlasAfter`。
- 生产化门禁 L1 6/8 → **7/9**（新增「图集平铺等价」达成项，「其余注入点」清单
  相应去掉 `installTiledAtlas`，仍诚实保持 PEND）。

### WebGPU 轨道：区块核心光照链节点化（L1 主渲染链推进）

- 新增 `tslChunkLight.ts`：把 `injectLight` 主公式逐式重写为 TSL 节点图
  （aLight packed8 解包 → skyPart / lit / blockLit → skyTint / blockTint /
  lightTint → diffuse）。`daylight` 用 `onFrameUpdate` 每帧回读主链对象，
  `sunTint` 用 `THREE.Color` 引用，避免昼夜亮度脱钩。
- ChunkManager 四个通道在实验轨道整体切到节点材质，整段 GLSL 注入链由
  `if (!nodeTrack)` 包裹；默认轨道注册处为 null，逐位不变。节点轨道 `aLight`
  解包固定 packed8，运行期 float2 切换仍只在 GLSL 轨道支持。
- **修掉 WebGPU 顶点格式硬障碍**：`WebGPUAttributeUtils` 不支持 `Uint8Array`
  的 `itemSize=1` 顶点，导致 `createRenderPipeline` 失败、画面全黑。节点轨道把
  `aLight` / `aAdj` 提升为 `Float32Array`（数值逐位不变），默认轨道保持紧凑 8 位。
- `?gwlight=storage` 让 compute 只读 `skyStorage()` 镜像作为**诊断覆盖层**首次
  进入 ChunkManager 材质构造链；默认关闭、容器 SwiftShader 下不稳定，
  且列数据与 `aLight` 不是同一份，**不冒充生产光照真源**。
- 新增 `check:chunk-light` 20 项契约自检与 `bench/chunk-light-report.json` 归档。
  真机色彩数 **6961 → 11552**（区块烘焙光照首次在 WebGPU 轨道生效），
  `test:visual:webgpu` 出画面且兼容提示 0。
- 生产化门禁 L1 5/7 → **6/8**（把「注入点整体节点化」与「compute 生产级接入」
  拆成诚实可验的两项待办，不用字符串命中冒充达成）。

### WebGPU 轨道：天穹节点化与零兼容提示红线（L1 视觉等价推进）

- 新增 `tslDome.ts`：把 `sky.ts` 最后一个裸 `ShaderMaterial` 重写为 TSL 节点材质，
  逐式复刻 `varying(normalize(position))`、smootherstep 天顶混合、太阳光晕、
  霞光带、月光、雨后彩虹、水下混色、encodeSRGB 与蓝噪声抖动；两条轨道共用
  同一份 `domeUniforms`，每帧更新路径不变，默认轨道仍走原 GLSL。
- **颜色空间口径**：GLSL 手动 encodeSRGB 写显示域，而 WebGPU 输出 pass 会再编码一次；
  节点材质改为「encodeSRGB + 显示域抖动 → srgbToLinear 逆回线性」交给输出 pass，
  避免双重编码。不宣称逐像素相同（量化 / 插值微差），只对齐公式与口径。
- 兼容提示 **1 → 0**：`test:visual:webgpu` 删掉「已知边界」计数改为零容忍，
  `test:device-lost` 同样零容忍；`test:tsl-materials` 扩到 **29 项**
  （uniform 共用 / 顶点方向 / 关键公式 / 颜色空间护栏）。
- 生产化门禁 L1 4/7 → **5/7**；下一步最高价值为区块 6 处 GLSL 注入点的 TSL 等价重写。

### WebGPU 轨道：设备丢失检测与自动恢复（L1 稳定性）

- three 0.170 在 `device.lost` 时只打日志并停渲染，画面会永久冻结。
  `backend.ts` 覆盖公开 `onDeviceLost` 钩子并保留默认日志，Engine 新增
  `deviceLostRecoveries` 与 `recoverRenderer()`：复用 `contextLost` 暂停渲染，
  用原工厂重建后端并 `await init()`，复原 pixelRatio / size / colorSpace，
  换 canvas、dispose 旧渲染器、丢弃停顿 dt 后自动继续；新设备 init 之前就重新挂监视，
  `recovering` 防重入、失败交给 `onRendererError`。不改 three 内部字段，
  WebGL 路径逐位不变。
- 新增 `check:device-lost` 15 项源码级契约与 `test:device-lost` 真机脚本：
  由实验轨道探针主动 `GPUDevice.destroy()`，观测
  `deviceLostRecoveries 0→1`、`deviceLostLog=true`、截图 `49960B→81487B`、
  canvas 数前后一致、零页面脚本错误；归档 `bench/device-lost-report.json`。
- 环境口径：容器下渲染器可能回退到 WebGL 后端（无 GPUDevice）→ SKIP-ENV 重试；
  重建时也可能降级（报告 `after.hasDevice=false`），只记录不作硬断言，
  不把环境降级包装成通过。天穹 dome 的 `NodeMaterial` 兼容提示按每次
  renderer 生命周期 1 条单独计数。
- 生产化门禁 L1 3/7 → **4/7**；下一步最高价值仍为 GLSL 注入点与天穹 dome 的
  TSL 等价重写。

### WebGPU 轨道：L1 首个视觉等价切片与注册链消费者

- 新增虚拟 id `tsl-materials` 双轨与 `materialBackend` 注册处（纯契约、不 import
  `three/webgpu`）。`snowTracks.ts` 的雪迹贴花在实验轨道改用 TSL 节点材质：
  `attribute('aAlpha','float')` / `texture(map,uv())` /
  `Discard(alpha.lessThan(0.003))` / `vec4(tex.rgb, alpha)` 与 GLSL 原版逐式对照，
  严格 `<` 阈值不借用节点材质内建 `alphaTestNode`（`<=` 边界不等价）；
  默认轨道注册处为 null，仍走原 GLSL `ShaderMaterial`，逐位不变。
- compute 注册链首次拥有真实消费者：`tslMaterials` 真实现调用
  `getSkyColumnComputeFactory()` 并提供 `createComputePanel()`（实例化内核 + 只读
  storage 节点材质）。实验产物 `dist-webgpu/index.html` 内容级扫描现可检出
  `[tsl-compute]` / `skyStorage`，整条内核链不再被 tree-shaking 摇掉；
  产物 2555.91 → 2572.56 kB（+16.65 kB）。
- `test:visual:webgpu` 兼容提示 **2 → 1**（只剩天穹 dome），出画面与像素断言达标；
  已知边界断言收紧为「恰好 1 条」，并写明日后 dome 节点化后须改成 0。
- 新增 `test:tsl-materials` 21 项契约自检（节点图 / GLSL 同式 / 注册装卸载 /
  compute 消费者 / 双轨接线 / 主链零影响护栏），并入 gate 组。
- 生产化门禁 L1 2/6 → **3/7**：雪迹切片、实验产物内联内核、默认产物内容级扫描
  三项达成；`bench/production-readiness.json` 与
  [生产化分级设计](docs/specs/2027-01-01-webgpu-productionization-design.md) 同步。

### WebGPU 轨道：生产化性能与就绪度分级

- **上传量优化**：遮光代价表按引用相等跳过上传（零比对成本），单区块每轮
  768 → 512 KiB、批量同省 256 KiB，内核与光照语义不变。新增 `test:upload:ab`
  同页三路交错 A/B（`full` / `cached` 生产 / `kernelZero` 对照），三路均逐字节等价；
  「内核逐层写零省 sky 上传」经三轮交错测量收益在 -0.6~+0.9 ms 抖动、仅 1/3 档
  达 0.3 ms 下限，按纪律判定不成立并回退为实验对照档，不宣称计时胜利。
- **扩大批量**：`createSkyColumnRenderMaterial` 支持多区块（uv.y 推导全局层号），
  新增 `test:compute:render:batch`（`MC_CHUNKS=4`）。真机一次 dispatch 覆盖 4 区块，
  非零点 107992/107992 全对应、两路径像素 `mismatches=0`，含读回约 13 ms vs
  直连约 9 ms（约 1.5×）。归档 `bench/compute-render-batch-report.json`。
- **生产化就绪度**：新增 `test:production-readiness` 分级门禁（L0 实验 / L1 稳定可选 /
  L2 性能达标 / L3 默认后端），21 项自动检查归档 `bench/production-readiness.json`；
  当前 L0 9/9、L1 2/5、L2 0/3、L3 0/4，级别 L0。L0 任何退化直接 FAIL。
  新增 [生产化分级设计](docs/specs/2027-01-01-webgpu-productionization-design.md)，
  明确验收纪律与 L0→L3 路线；下一步最高价值为 GLSL 注入点的 TSL 等价重写。
- 测量纪律升级：同页三路轮换顺序（ABBA 式）交错配对计时，取各自最小值，
  避免串行测量在容器抖动下出现「优化后反而更慢」假象；跨轮次归档只写约数与口径。

### 测试与文档

- 新增 `test/karst-update.test.ts`（57 项断言：方块段完整性 / 光源与掉落语义 / 2 喀斯特群系配置与固定 seed
  ±2000 实证 / 行星接缝一致 / 生成实证（岩层 / 方解石矿脉 / 溶洞与洞顶植物）/ 溶洞生态与建材工艺闭环 /
  洞穴蝙蝠与溶洞甲虫行为树 / 溶洞厅模板与战利品 / 溶洞水文确定性与包络），登记为 `test:karst-update`
  （gameplay 组）。账本守卫同步：内置方块 414 种
  （registerBuiltinBlocks，另含雪层变体 7 = 421）、最大 id 457、mod 起点 458、图集 tile 基线 634。
  文档计数同步（README / README_EN / AGENTS / TESTING / ARCHITECTURE / features）。

## [1.6.12] 行星式内容更新：陨星、星辉与天象 - 2027-01-01

> 未发布口径的变更记录（VERSION / RELEASE 保持 `1.6.11` / `v1` 不动）。目标：围绕行星世界本身
> 做一次更大更丰富的内容更新——陨星材料链、星辉生态、极光冻原、星辉礁与观星天象。红线：不改联机协议、
> 不改既有方块 / 物品 id 与数值契约表（新增内容一律末位追加）；不新增依赖；不引入新的随机源
> （无 `Math.random`）；群系只在 `BiomeId` 末尾追加，生成器只做级联后的哈希改写谓词，
> 既有 39 群系谓词一字不改。

### 方块与美术

- **方块段 390~425（36 种，末位追加）**：陨星链 8（陨渣块 / 陨星岩 / 陨铁矿石 / 陨星砖 / 錾制陨星岩 /
  星铁块 / 陨击玻璃 / 陨星柱）、天象工艺 5（星砂 / 星璃 / 星灯 / 极光灯 / 观星台）、极光冻原 7
  （永冻土 / 极光冰 / 极光苔 / 霜地衣 / 极光晶簇 / 极地蕨 / 冰晶丛）、星辉草甸 8（荧光草 / 星辰花 /
  月见菊 / 星莓丛 / 星辉晶簇 / 月华石 / 磨制月华石 / 月华砖）、星辉礁 4（星辉珊瑚 / 珊瑚扇 / 荧光海葵 /
  星珠块）、通用星辉建材 4（极光晶砖 / 星辉石砖 / 錾制星辉石 / 熔渣堆）。全部程序化像素纹理
  （图集 tile 基线 550 → 597）；`MOD_BLOCK_ID_START` 390 → 426（容量 65110）。

### 地形与群系

- **4 个星象群系（39 → 43）**：极光冻原（积雪冻原的高纬变体，永冻土 + 极光晶簇荧光 + 极光冰斑）、
  星辉草甸（平原温和带的荧光花海，月华石浅斑 + 星莓丛）、陨星荒原（平原旱地的陨击遗迹，陨星岩层理 +
  矿石 / 陨击玻璃散落）、星辉礁（暖浅海珊瑚礁的荧光变体，星辉珊瑚 + 海葵 + 星珠浅斑）。
  全部走「级联后按列哈希改写」路径（与沙丘 / 海洋细分同口径），`hash2i` 自带回绕，
  行星接缝两侧恒一致；既有 39 条群系谓词一字不改。

### 工艺与生物

- **星铁工艺闭环**：陨铁矿石掉粗星铁 → 熔炉炼星铁锭 → 星铁工具（当前最高档：挖掘 9 / 攻击 8 /
  耐久 1750，采集等级与钻石同为 4，可采黑曜石）；星砂熔星璃、陨渣烧陨击玻璃；观星台 / 星灯 /
  极光灯 / 极光晶砖 / 星辉石砖 / 月华石三件套 / 星珠块等 16 条新配方；星莓为星辉草甸的新食物（2 点饥饿）。
- **两种新生物**：星蛾（夜行飞行，星辉草甸 / 极光冻原夜里刷新，掉星尘；实体层引入 `nightOnly` 与
  `dayOnly` 成对偶）与陨星浮灵（陨星荒原夜间敌对，掉粗星铁）；行为树走 JSON 单一真源（schemaVersion 2）。
- **星辉遗迹**：7×7 断垣观星台结构（陨星砖墙 + 观星台 + 陨星柱残段 + 星灯冷光），只在三个星象群系出现，
  箱内掉星尘 / 极光碎片 / 星铁锭 / 星莓 / 星珠。

### 天象系统

- **流星雨与极光**（`src/world/starfall.ts`，与潮汐 / 洋流同口径的确定性纯逻辑，不读系统时间、
  无 `Math.random`）：每 9 个游戏日一个周期，第 6~8 日为流星雨窗口（强度包络 0.55 / 1 / 0.75，
  每场流星雨有自己的性格系数）；极光按行星纬度计算（纬度 0.62 起现、0.9 满强度，乘夜色系数），
  无限世界恒为 0。流星雨窗口首日 HUD toast 并广播 `sky:starfall` 事件（载荷含当日强度与当前极光强度）。

### 测试与文档

- 新增 `test/planet-update.test.ts`（49 项断言：方块段完整性 / 光源与掉落语义 / 4 群系配置与固定 seed
  ±2000 实证 / 行星接缝一致 / 工艺闭环 / 生物与行为树 / 遗迹与战利品 / 天象确定性与包络），登记为
  `test:planet-update`（gameplay 组）。账本守卫同步：内置方块 382 种（registerBuiltinBlocks，另含雪层
  变体 7 = 389）、最大 id 425、mod 起点 426、图集 tile 基线 597。文档计数同步（README / README_EN /
  AGENTS / TESTING / ARCHITECTURE / features）。

## [1.6.14] 生存模式更新：铁桶三件套与分级流体体系 - 2027-01-01

> 分支 `feat/survival-update`，从 `origin/main` 独立开出并变基至最新主干，单 PR 交付。拍板范围：
> S3 铁桶三件套（铁桶 / 水桶 / 奶桶）+ 流体体系优化（海绵吸水 / 水流冲刷非实心装饰 / 奶桶清除自身 buffs），
> 外加 S1 纸书与附魔书闭环、S5 死亡掉落闭环补漏；S2 药水状态效果、S4 驯狼骑马本期不做。
> 死亡经验沿用既有 `keep_xp` 口径（甲槽与手持耐久物改为真实掉落）。`RELEASE` 保持 `v1` 不变，
> 不升 `PROTOCOL_VERSION`，不改既有方块 id（只末位追加），不引入 `Math.random` 或外部 Mojang 资产。

### 新增内容

- **铁桶三件套**：铁桶 `bucket`（3 铁锭 V 形工作台配方）、水桶 `water_bucket`、奶桶 `milk_bucket`。
  三张 16×16 程序化像素贴图末位追加到图集（内置 tile 598 → 601，含插件植物的容量基线 634 → 637）。
- **取水与倒水**：铁桶专用 DDA（穿空气 / 花草 / 流水、遇实心墙即停、6 格 REACH）舀水源；支持 2×2 等
  **无限水源**判定——满足 ≥2 个水平水源邻格且下方支撑时舀水不消耗原地水源。水桶对实心面外侧空气 / 火格倒水源，
  创造模式不消耗桶。手持桶原地转换并遵循 HUD 单 id 单标记模型。
- **挤奶与喝奶**：成年活牛右键挤奶得奶桶，每头牛 30 秒游戏时间冷却；奶桶满饥饿也可喝（+2 生命、暖度低于 60 时 +12
  暖身且封顶 60）；**喝奶清空自身全部 buffs**（食用奶制品解除状态效果的经典语义）。喝后铁桶归位。
- **海绵吸水**：干海绵在半径 5 格内吸水，把水体（含流水）替换为空气并转为湿海绵；湿海绵可自然晾干或入熔炉
  复原成干海绵，形成可复用链条。
- **水流冲刷非实心装饰**：分级水流经过花草 / 高草 / 藤蔓等非实心装饰时将其冲落（按确定性顺序），
  不复原，只影响装饰不影响实心方块。
- **纸书与附魔书闭环（S1）**：新物品纸 `paper`（3 甘蔗 → 3 张）、书 `book`（3 纸 + 1 皮革），
  书架破坏掉 3 本书；附魔台配方恢复「4 黑曜石 + 2 钻石 + 1 书」。附魔台每次成功附魔额外凝结一本同附魔 /
  同等级的附魔书（编码键 `enchanted_book:<ench>:<lvl>`，动态物品定义解析名称与图标）；铁砧右侧材料位接受附魔书，
  把对应附魔并入目标装备（仅适用类别，取最大等级，成本 2 + 等级 + 惩罚，耐久不变），复用 `EnchantState`
  与 `bumpUses`，受 `ANVIL_MAX_COST = 39` 约束。三张物品贴图（纸 / 书 / 附魔书）末位追加到图集
  （内置 tile 601 → 604，容量基线 637 → 640）。
- **死亡掉落闭环（S5）**：`keepInventory=false` 死亡时，四件甲槽装备带当前耐久实体化掉落（不再直接清空）；
  手持 / 背包装备的当前耐久挂进按 id 分队的确定性暂存队列，拾取时写回装备耐久表，同 id 多件按生成先后消费。
  死亡经验沿用既有 `keep_xp` 口径，不新增经验球。联机访客侧镜像拾取暂不继承耐久（已知简化）。
- **分级水流体系**：
  - 流水方块 `water_flow_1..7` 末位追加（id 458~464），`MOD_BLOCK_ID_START` 顺延至 465（容量 65071）；
    内置注册方块 421 种 / 含雪层变体 428 种，最大 id 464。
  - 分级液面渲染（水源 0.88 不变，流水 `0.88*(8-L)/8`）与相邻液面落差阶梯侧补面。
  - 确定性有界模拟 `FluidFlowSystem`（0.2s 一拍、160 格 / 拍、队列上限 16384）：仅在非液体实心支撑面上水平扩散，
    收敛幂等终止；水源移除后流水自动干涸；`world.setBlock` 经 `blockChangedHook` 邻域唤醒，`applyRemoteEdit`
    不触发防联机回环；暂停 / 访客 / 未加载区块保护；读档轮询恢复水体。
  - 水中顺流推力按满度差叠加（静水源推力 0、创造飞行不受推），并扩展到**生物与掉落物**：生物 AI 移动力上叠加
    漂移（飞行生物不推），流水中掉落物水平速度向下游目标收敛并跳过地面摩擦；共用 `sampleEntityDrift` 口径，
    仅宿主侧推进（本版无船实体，船类对象不在本期范围）。

## [未发布] 移动端收尾：吸底栏溢出与触控目标 - 2027-01-01

> 前两轮把桌面端的界面流程打磨完，移动端却只跟着改、没单独看。
> 这一轮按手机视口（390×844，粗指针）逐个界面量了一遍，挖出两个只有窄屏才暴露的问题。

### 创建世界页吸底栏在窄屏溢出面板

- 吸底栏靠负 margin（`-22px`）贴合面板边缘，但窄屏面板的内边距只有 `16px`——
  负 margin 写死就会比面板还宽，实测左右各溢出 3px，边框被顶出一条缝。
- 改法：面板左右内边距提为 CSS 变量 `--create-panel-pad`（桌面 22px / 窄屏 16px），
  吸底栏的负 margin 与内边距都跟着它走，任何宽度下都严丝合缝。

### 窄屏吸底栏吃掉四成视口

- 吸底栏原本是「摘要五格竖排 + 两个行动竖排」，在 390×844 上高 351px（视口的 42%），
  表单几乎看不见，滚动区被压得只剩一条缝。
- 窄屏下摘要压成行内「标签 值」并让两个行动并排，吸底栏降到 193px（视口的 23%），
  表单与确认信息能同屏共存。

### 设置页分类标签触控目标不达标

- 设置页的分类标签（全部 / 常用 / 玩法 / 实验 / 开发者）只有 29px 高，
  而它们是设置页唯一的分类入口——手指点不准。
- 粗指针下补 `min-height: 44px`，与其它可点击行对齐（五个标签仍排得下，不换行）。

### 移动端回归与截图

- `test/options-check.mjs` 移动端段落新增三条断言：吸底栏与面板内容区等宽、
  吸底栏高度受控、分类标签触控目标 ≥ 44px。
  断言一律用 `offsetWidth` / `clientWidth` / `offsetHeight` 这类**布局尺寸**，
  不用 `getBoundingClientRect`——后者会把入场动画的 `scale(0.97)` 算进去，
  低帧率环境下 44px 的命中区被量成 42.7px，断言会变成 flaky。
- `scripts/capture-ux.mjs` 增加移动端一轮截图（标题 / 创建世界 / 游戏内 / 暂停菜单 / 设置页），
  竖屏下先按玩家路径点掉旋转引导遮罩。

## [未发布] 覆盖层面板转场 + Esc 优先级链补齐 - 2026-12-31

> 上一轮把「标题 → 创建世界 → 加载 → 游戏内」这条主流程的界面切换做成了转场，
> 但游戏里的各类面板（暂停菜单 / 设置 / 关于 / 方块库 / 帮助 / 按键设置 /
> 导入导出 / 死亡，以及合成 / 营火 / 箱子 / 熔炉 / 交易 / 绘画台 / JEI）
> 仍然是 `style.display` 硬切换。这一轮把它们接进同一套转场，
> 并修掉一个真实缺陷：标题屏打开「操作说明」后按 Esc 关不掉。

### 覆盖层面板统一转场

- 暂停菜单、设置、关于、方块库、帮助、按键设置、导入导出、死亡、插件面板，
  以及合成 / 营火 / 箱子 / 熔炉 / 交易 / 绘画台 / JEI 这七个独立面板组件，
  全部改走 `src/ui/transitions.ts` 新导出的元素级 `toggleLayer`：淡入淡出取代硬切换。
- `ScreenDirector` 的显隐逻辑下沉为模块级 `showLayer` / `hideLayer`，
  不持有 director 实例的独立组件也能复用同一套规则（世代号防竞态、超时兜底、减少动效降级）。
- **退场让开指针**：退场一开始就把 `pointer-events` 关掉。渐隐中的遮罩若仍可命中，
  玩家「关掉设置页后立刻点方块」会被这层看不见的遮罩吃掉，表现为第一次点击毫无反应。
- **逻辑开合状态与 DOM 显隐解耦**：面板的「开 / 关」改由显式标记维护，不再从
  `style.display` 反推。退场动画期间元素还在屏幕上，但 Esc 优先级链、输入捕获、
  摄影模式准入都必须认为它已经关了——否则玩家会被一层看不见的遮罩卡住。
  自动化用例读的也是这份逻辑状态（`hud.menuOpen` / `optionsOpen` / `craftingOpen` 等）。
- **重复关闭不打断退场**：已经在退场中的面板再次收到关闭请求时不再重播一遍动画，
  否则画面会闪一下。

### 动效档位按层级分工

- `screen`（全屏层：标题 / 加载 / 创建世界）改为**放大入场**（从 1.02 落回 1）且不做位移：
  缩小入场或位移都会在视口边缘露出下层画面——一条肉眼可见的亮边。
- `panel`（覆盖层）只做透明度变化：遮罩跟着缩放同样会露边，
  面板自身的入场位移交给 `.overlay .mc-panel` 的既有 CSS 动画。
- 死亡面板不是 `.mc-panel`，拿不到既有入场动画，在 `ux-flow.css` 里单独补了一条。

### 顺带修掉：入场动画停摆会让面板「看不见却挡点击」

- 退场动画此前就有超时兜底（`display:none` 不只等动画结束），**入场动画却没有**：
  时间线停摆时（后台标签页 / 极低帧率）动画会停在第一帧——那是 `opacity 0`，
  面板等于消失了，却仍然铺满视口、照常吃掉点击。截图实测捕获到这一幕：
  设置页「已打开、display:flex、opacity:0」。
- 现在入场动画同样带兜底定时器，到点无条件收掉动画，元素回到基础样式（完全可见）。
- 回归：`test/ux-flow.test.ts` 用「伪动画永不 resolve」模拟时间线停摆，
  断言兜底定时器把入场动画收掉、层保持可见。

### 顺带修掉：标题屏的「操作说明」按 Esc 关不掉

- Esc 优先级链把帮助页与按键设置页只挂在「暂停中」分支里，而这两个页面在标题屏
  也能打开（标题屏底部的链接）。于是标题屏上按 Esc 毫无反应，
  玩家被一层关不掉的面板卡住，只能刷新页面。
- 现在这两个页面提到优先级链的顶层（与设置页 / 关于页同级），任何模式下 Esc 都收得住。

### 测试与文档

- `test/ux-flow.test.ts` 从 10 项扩到 18 项：新增覆盖层面板的逻辑状态解耦、
  退场让开指针、重复关闭不打断退场、设置页级联收起子面板、合成面板状态解耦、
  动效档位契约（screen 必须放大入场、panel 必须零位移零缩放），以及入场动画的兜底收尾。
- `test/options-check.mjs` 新增一条浏览器实景回归：标题屏打开「操作说明」后按 Esc 必须能关掉。
- `docs/features/ux-flow.md` 增补「覆盖层面板」一节与动效档位分工说明。

## [未发布] 界面流程与动效精修（标题 → 创建世界 → 加载 → 游戏内） - 2026-12-27

> 把贯穿主流程的界面切换从「硬切换」改成有编排的转场，并补上三处一直缺失的信息：
> 加载页的「在等什么」、创建页的「我这次要造什么」、标题屏的「上次玩的是什么」。
> 新增 [src/ui/transitions.ts](src/ui/transitions.ts)（转场编排）与 [src/ui/ux-flow.css](src/ui/ux-flow.css)（视觉层），
> 零新增方块 id / 纹理 tile / 存档字段。

### 转场编排

- 新增 `ScreenDirector`：`show` / `hide` / `swap`（交叉切换）/ `cover`（幕布覆盖）/ `stagger`（错峰入场）。
  动效走 Web Animations API，不新增 CSS 类名驱动，避免与既有三张样式表的动画互相覆盖。
- **退场动画结束后才写 `display:none`**：期间元素仍占位，标题层化开加载层、加载层化开游戏 HUD
  都是交叉转场，不再是「啪」地一下换掉。
- **世代号防竞态**：每次显隐请求带序号，异步收尾只承认自己那一次。
  快速连点时，先发起的退场收尾不会把后发起的显示状态抹掉（这是硬切换时代最常见的闪屏来源）。
- **尊重 `prefers-reduced-motion`**：系统开启「减少动效」时全部退化为立即切换；
  没有 WAAPI 的环境（jsdom / 老浏览器）同样退化，功能不受影响。
- 屏幕流转：标题 → 创建世界 → 返回、标题 → 加载 → 游戏内、游戏内 → 标题（幕布盖住场景再落标题），
  以及进入世界后 HUD 准星 / 顶栏 / 状态条 / 经验条 / 快捷栏依次就位。
- **退场收尾不只挂在动画上**：界面层的 `display:none` 与幕布揭幕原本只等动画的 `finished`；
  标签页切到后台时 rAF 停摆、动画永不结束，界面层就再也关不掉（「回到标题」会卡在幕布后面）。
  现在两者都带超时兜底，到点无条件收尾。

### 加载页

- 裸进度条不回答「现在到底在等什么」，补三件事：
  **世界上下文**（`模式 · 种子 · 世界形态`）、**阶段里程碑**
  （`准备地形 → 扩展视野 → 雕刻山丘 → 播种植被 → 唤醒生物`，越过阈值即点亮）、
  **小贴士**（轮播本作真实存在的操作，不写营销话术）。
- 启动期先收起标题屏：加载页独占画面，生成结束后标题再淡入，
  消除原先「标题被半透明加载层压着 → 加载层消失 → 标题又淡入一次」的两段式抖动。

### 创建世界页

- 新增**实时摘要条**：世界类型 / 地形 / 生成器 / 模式 / 种子五格，创建前最后确认一次。
  超平坦世界里「世界类型」与「地形」不再重复写同一个词。
- 摘要与主行动合成**吸底栏**：面板比视口高时，创建前的确认与「创建新的世界」按钮仍然在视野里，
  不用滚到最底下才知道自己选了什么。
- **Esc 现在能关闭创建页**：此前从暂停菜单进入创建页后按 Esc，会带着一层关不掉的遮罩回到游戏里。

### 标题屏

- 新增**世界档案卡**：有存档时展示上次的模式、种子与游玩时长，让「继续游戏」有上下文。
  卡片只读，不承担点击行为——主动作仍然只有「继续游戏 / 创建新世界」。
- 模式 / 世界形态 / 种子三组显式分组，替代原先一排含义不明的按钮。

### 门禁修复

- `scripts/test-suites.mjs` 里 `atmosphere` 套件 id 重复登记（两条 entry 指向同一个
  `test/atmosphere.test.ts`），导致 `npm run verify:check` 直接失败、整条 verify 链跑不起来。
  合并为一条并补全标签。

### 顺带修掉：区块光 / 实体光两套通道天气因子不同源

- **根因**：`sky.ts` 自己的注释写着「方块光（lightUniform）与本处实体光 / 云雾必须乘同一个纯函数结果，
  否则会出现『地块暗、实体亮』」，但实现没做到：天气快照每帧写入，`Sky.update` 读的是**上一帧**那份，
  而区块光侧读的是当帧的 `weather.darknessFactor()`——两侧各取一份，天险类型切换的那一帧必然差出一大截
  （实测 `chunk=0.58 entity=1`，天气突变时肉眼可见「地块暗、实体亮」）。
- **修法**：`Sky` 暴露 `weatherFactorUsed`（本帧实体光实际乘的那个数），区块光改乘同一个值。
  两条通道从此严格同源，不是把断言放宽，是让断言按构造成立。
- **影响**：两套通道的暗度因子不再有帧差；世界变暗/变亮比天气晚一帧（≤ 1 帧，肉眼不可见），
  换来的是天空、地块、实体永远同一个亮度。
- **回归**：`test/light.test.ts` 加一条机制守卫（源码级），防止有人把区块光改回各取一份天气快照；
  运行时诊断 `weather.channels` 继续盯着这条不变量。
- **对照证据**：在**未改动的上游 HEAD** 上用探针连续采样 120 次，命中 1 次同样的
  `chunk=0.58 entity=1`——这是既有的一帧相位竞争，不是本次改动引入的回归。

### 测试

- 新增 `npm run test:ux-flow`（`test/ux-flow.test.ts`，9 项）：转场契约 / 屏幕流转 / 流程信息，
  纯逻辑（jsdom），已登记进测试清单与 CI 阶段 6。

## [1.6.11] 本色工程 vanilla-max：渲染路径收敛与原版体验收口 - 2027-01-01

> 单分支 14 个提交（af1111c..d3e4b4b，基于 origin/main cf908df），按 P1–P6 推进。目标：画面收敛为
> 「唯一全分辨率直出」，并对齐原版 HUD / 战斗 / 附魔 / 结构 / 被动 AI 口径。红线：不改联机协议、
> 不改既有方块 / 物品 id 与数值契约表（新增内容一律追加）；不新增依赖；不引入新的随机源
> （无 `Math.random`）。本次发布把 `VERSION` 推进至 `1.6.11`、`RELEASE` 保持 `v1`；并汇总其后合入的
> P5-8~P6-3 雪层/装饰实体补完与主干流式加载收敛修复。

### 流式加载收敛修复（发版前收口）

- 修复未生成列在生成圆 `spiral(R)` 外、方形脏 margin `R+1` 内的脏标记永久滞留于 `world.dirty`
  （表现为主干 smoke 传送后 `gen/mesh` 已追平但 `dirty` 45s 恒定不归零）；统一未生成列按生成圆判定，
  超出圆界的脏标记移交 `deferredDirty`，已生成驻留列仍维持原方形 margin 补网格。
- 修复重建网格 Worker 池时 `teardownWorkers` 清空共享 `pendingResults` 导致生成回传丢失、`pendingGen`
  永不结算的问题；补充 `onmessageerror` 回退主线程与卡死现场 `dirtyDiagnostics` 分类诊断。

### 破坏性变更（升级前必读）

- **后处理链整体移除（P1）**：v1.6.4「流光」的 `postFx` 链删除，默认渲染回到恒直出（逐像素等同 v1.6.4 之前路径）。
  用户影响：设置页「画面效果」预设与 URL `?post=` 覆盖失效；旧 localStorage 的 `postFx` 键被忽略（不回迁移）。详见下文 P1。
- **画质档位 / SSAA / 动态分辨率撤销（P2）**：画面只有一种质量——设备原生 DPR 恒直出（移动端上限 1.25 / 桌面 2），
  运行期不可改倍率。用户影响：设置页「画质」「动态分辨率」「帧目标」、CraftAPI `settings.quality()/setQuality()` 与
  插件权限键 `settings:write` 的 `quality` 全部消失；低端设备失去运行时降档手段，性能只能依赖内部优化
  （本期未做 governor 类兜底）。旧配置自然回退，无迁移映射。详见下文 P2。
- **`keepInventory` 默认值 true→false（P5-1）**：默认死亡清空背包并掉落内容物，对齐原版 `/gamerule keepInventory`。
  用户影响：升级后死亡会掉物（本地存档中显式开启过「死亡保留物品」的老配置仍被尊重）；可在设置页
  「实验性内容 → 死亡保留物品」恢复旧行为。
- **HUD 挖掘辅助绿条移除（P4-C）**：生存模式挖掘不再有准星 / HUD 进度条，只保留方块表面 3D 裂痕（阶段 0–9）
  与音效 / 粒子反馈。用户影响：习惯看绿条判断进度的玩家需改看裂纹阶段；无机制数值变化。
- **选项键自然失效**：`refinedShading`（P3）、`quality` / `dynamicResolution` / `frameTarget`（P2）、`postFx`（P1）
  在旧 localStorage 中不再被白名单识别，忽略即可，不做迁移。

#### P5-1 · keepInventory 默认值回归原版（死亡掉落口径）

> vanilla-max 第五阶段（P5-1），仍不动联机协议 / 方块 id / 数值契约，不新增依赖。

- **默认值 true→false**：`Options.keepInventory` 与 `SurvivalState.keepInventory` 默认均改为
  false，对齐原版 `/gamerule keepInventory`——默认死亡清空背包并掉落内容物；
  `loadOptions` / `normalizeOptions` 回退语义不变，已持久化的老配置（显式 true）仍被尊重。
- **死亡掉落链路复核与补齐**：`survival:death` 的 `lost` 栈此前只有载荷、没有实体化消费者
  （PR-3 设计在装配根重构时掉了线）。本次在组装根把丢失栈经 `DropManager.spawn` 变成可见
  掉落物，位置散布复用既有确定性 `scatterOffset`（同 seed + source + index 恒同一组偏移，
  无 `Math.random`）；重生不再无条件 `drops.clear()`，掉落物由自身生命周期管理。
- **装备 / 经验现状**：甲槽与手持耐久在 `keepInventory=false` 时清空但不产生装备实体掉落；
  经验不随死亡掉落或清零。两者为已知差距，列为后续候选，本期未新增机制。
- **测试与文档**：`test/options-check.mjs` 改为验证「默认关闭 + 可开启」；`test/survival-smoke.mjs`
  死亡段验证「默认死亡掉物、keepInventory=true 保留」两条路径；新增
  `test/keep-inventory-default.test.ts` 直接锁定默认值与持久化回退语义；features 生存篇同步死亡口径。

### 视觉与渲染

#### P1 · 后处理链移除（v1.6.4「流光」）

> 「本色工程 / vanilla-max」第一阶段，单 PR 范围：只拆后处理链，**不动画质档位系统**
> （QualityMode / qualityGovernor / dynamicResolution 留待 P2），不动游戏机制 / 联机 /
> 方块 id / 数值契约。默认渲染回到恒直出，逐像素等同 v1.6.4 之前的路径。

- **模块与引擎**：删除 `src/gfx/postFx.ts`（EffectComposer / UnrealBloomPass / OutputPass /
  GradePass / 电影级 pass，off / vanilla / vivid 三档与 mood 平滑）；`Engine` 摘除
  `RenderPipeline` 分流与 `setPostFx` / `syncPostSize`，主循环恒为 `renderer.render(scene, camera)`。
- **装配与选项**：`base.ts` / `ctx.ts` / `boot.ts` / `frame.ts` / `bootstrap/hud.ts` /
  `session.ts` 的 postFx 接线全部摘除；`Options.postFx`、`POST_FX_PRESETS` / `isPostFxPreset`、
  设置页「画面效果」循环行与 URL `?post=` 覆盖一并移除。CraftAPI 从未暴露 postFx；
  `quality()` / `setQuality()` 服务画质档位，属 P2，原样保留。
- **水面 / 天空联动归零**：`Sky.cinematicBlend` 及 vivid 混合路径移除；水面 `uVivid` 片元门控
  （fresnel 反射 / 波光 / 泡沫 / 焦散）移除，chunkManager 只保留动态海洋顶点波形这套唯一实现；
  `?water=legacy` 的 URL 解析暂留占位（P3 删除），不再产生分支。
- **测试**：删除 `test/postFx-logic.test.ts` 与 `test:post-fx-logic` 脚本（verify / verify:node
  同步摘除）；`test/visual-check.mjs` 移除后处理与 uVivid 断言段，其余断言逐条保留；
  `test/experiment-post.mjs` 去掉切档轮次与 postFx 探针，保留 qScale / 噪声底门禁（供 P2 复用）。
- **兼容与验证**：旧 localStorage 中的 `postFx` 键不再被白名单识别（忽略即可）；
  画面指纹基准 `test/artifacts/quality-baseline.json` 不变（默认路径即原 off 直出）。

#### P2 · 画质档位 / SSAA / 动态分辨率整体撤销

> 同属「本色工程 / vanilla-max」，在 P1 基础上继续，仍不动游戏机制 / 联机 / 方块 id /
> 数值契约 / PROTOCOL_VERSION / VERSION。画面只保留一种质量，默认即最高清晰度。

- **撤销 SSAA 与运行时改倍率**：`AAMode` 收窄为 `off | msaa`（`AA_MODES` / URL 白名单同步），
  删除 `SSAA_SCALE` / `MAX_PIXEL_RATIO` / `MIN_QUALITY_SCALE` / `MAX_QUALITY_SCALE`；
  `Engine` 删除 `qualityScale` 字段、`setQualityScale()` 与 `applyPixelRatio()`，
  `pixelRatio` 仅在构造时设为 `basePixelRatio`（设备原生 DPR，移动端上限 1.25 / 桌面 2），
  运行期恒定；`EngineOptions.maxPixelRatio` 一并移除（`?perf=off` 的 DPR 覆盖随之撤销）。
- **动态分辨率整链删除**：`src/gfx/qualityGovernor.ts` 全文件删除（含 `oceanFxLevel()`），
  `frame.ts` 的每帧 governor 调度条目、`bootstrap/hud.ts` 的 `createApplyQuality`、
  `session.ts` 启动推送与 CraftAPI 接线全部摘除；性能靠内部优化兜底（本期未做）。
- **设置项移除**：`Options.quality` / `dynamicResolution`，以及仅服务 governor 预算的
  `frameTarget`（含 `FrameTarget` / `isFrameTarget` / 设置页三行）；旧本地配置自然回退，
  不做迁移映射。CraftAPI `settings.quality()` / `setQuality()` 与插件权限键 `settings:write`
  的 `quality` 一并摘除。
- **水面恒定最高表现**：chunkManager 删除 `uOceanQuality` 门控与 shader 内旧双正弦分支
  （恒走完整多频浪形），Sky 的水下深度雾降档门控同时移除。
- **测试与门禁**：删除 `test/quality-governor.test.ts`（随 test:vitest 全量收集自然消失，
  verify 链无专项登记）；`visual-check` / `experiment-post` / `options-check` /
  `options-persistence-check` / `survival-smoke` / `permission-table-check` 按新口径改写，
  `services.test` 的引擎隐藏键断言移除已删写入口；bench 结果保留 `qualityScale` / `pixelRatio`
  字段，前者恒为 1、后者取真实值（软件渲染下不再降档）。
- **文档**：README / README_EN / ARCHITECTURE / TESTING / EXPERIMENTS / MOD-SYSTEM /
  features 移动端篇同步为「唯一全分辨率直出」口径。

#### P3 · 细腻着色移除与水面参数归零

> vanilla-max 第三阶段，仍不动游戏机制 / 联机 / 方块 id / 数值契约 /
> PROTOCOL_VERSION / VERSION，不新增任何后处理 / 调色 / 超采样。

- **细腻着色整体删除**：`Options.refinedShading`（原默认开启）、设置页开发者组该行、
  `onRefinedShading` 回调与 `injectLight()` 的屏幕空间法线太阳调制 GLSL（`uRefined` /
  太阳方向 uniform 写入）全部移除；不透明 / 半透明通道回到「烘焙面明暗 × AO、昼夜天空光、
  方块光」的均匀光照。旧 localStorage 中的 `refinedShading` 键自然失效（不回迁移）。
  注：旧接线仅在切换 / 重置 / 导入时写 `uRefined`，冷启动未把默认值下发（shader 初始 0），
  故移除前默认截图本就几乎无该效果，A/B 未见可测差异（详见 ARCHITECTURE §8.14.1）。
- **`?water=legacy` 彻底删除**：`LaunchState.legacyWater` 字段与 URL 解析删除，只留一套
  水面实现；顺带清掉因此失去消费者的 `waterUniforms.uSunDir / uSunColor / uSkyColor`
  与 session 每帧写入（含 `sky.sunDirection` 的共享向量调用），水面 uniform 只剩
  `uTide / uWaveAmp / uCurrentDir`（合并后收口进一步移除无 shader 消费者的
  `uCurrentDir` 与每帧 `currentAt()` 洋流采样，最终只剩 `uTide / uWaveAmp`）。
- **天色 / 雾确认**：cinematicBlend（P1）与深度雾 A5 降档门控（P2）均已无残留路径，
  基础表现即唯一实现；未做新的调色。`?perf=off` 经核查只控制内部优化开关
  （D1 预算 / 驻留、D4 节流），从不引用水面 legacy 分支。
- **文档**：ARCHITECTURE 新增 §8.14.1 并更新 §8.11；TESTING / RUNBOOK 改为当前口径；
  EXPERIMENTS §12 与 plans/2026-12-05-post-fx.md 仅加归档加注，历史正文不改。

#### P4-B · 实体姿态状态机（攻击 / 受击 / 在岗替代整体缩放）

> vanilla-max 第四阶段表现块：把「受击 = 整体缩放 1.14」的单一表现拆成分状态的程序化姿态。
> 不动游戏机制 / 联机协议 / 方块 id / 数值契约，不引入随机源。

- **状态机**：新增 `src/entity/posture.ts`（确定性 dt 积分包络，全文件无 `Math.random`），状态
  `idle / move / attack / hurt / work`，优先级固定 `受击 > 攻击 > 在岗 > 移动 > 待机`；攻击包络 0.5s
  （前摇 40% / 挥击 25% / 回位 35%），受击 0.35s，包络端点速度连续（smoothstep）不抽帧。
- **接入方式**：模型层以「叠加层」接入——先跑既有腿摆动画，再按姿态叠加 limb 变换；`animate` 增加第四参
  且向后兼容，29 种模型 builder 叠加姿态；未接入的 builder 完全不受影响（回落原有腿摆）。
- **移除项**：受击 1.14 整体缩放路径删除，`terrain-system` 旧断言按新契约更新。
- **测试**：新增 `test/entity-posture.test.ts`（状态优先级 / 包络边界 / 确定性 / 模型叠加与回落）。

#### P4-D · 植被染色改为群系色图采样（温度 × 湿度）

> vanilla-max 第四阶段渲染块，单 PR 范围：只换植被取色来源与承载通道，不动游戏机制 /
> 联机协议 / 方块 id / 后处理（P1~P3 已移除）/ 数值契约，不新增依赖。

- **色图单一真源**：新增 `src/world/foliageColormap.ts`，3×3 锚点（温度 0/.5/1 ×
  湿度 0/.5/1）双线性插值——冷 → 深绿、干热 → 黄褐、湿热 → 浓绿，形态参照
  Minecraft Wiki foliage colormap（数值为本项目自定乘数，不引入原版像素表）。
  shader GLSL 由同一张锚点表生成，TS 采样与 GPU 取色不会漂移；旧的世界坐标值噪声
  染色整段删除。
- **数据通路**：顶点布局追加 `aClimate(1)`，8 位温度 + 8 位湿度打包进一个 float
  （`(t8 << 8) | h8`），每顶点 44 B → 48 B（+9%）；气候来自生成器
  `columnInfo(x, z)`，经 `buildMeshSnapshot` 的 `climate` 缓冲（W×W 列 × 2 字节）
  随快照转移 / 回收，主线程直读路径复用同一能力。
- **兜底与合并**：自定义生成器无 `columnInfo` / 查询失败时回退色图中心中性气候
  （确定性、无噪点），由 mesher 统一处理；Greedy 把 `aClimate` 纳入相等判定
  （`maskClimate`），相邻但气候不同的植被面不合并，杜绝「半冷半暖」错误渐变，
  fixture 实测 opaque 顶点 133908 → 134812（+0.7%）。
- **测试**：新增 `test/foliage-colormap.test.ts`（锚点 / 极端气候语义、打包往返、
  顶点通道存在性与值域、同 seed 逐字节确定性、快照与 `columnInfo` 一致性）；
  `mesher-hotspot` 顶点基线按上述合并口径更新，wire format 与 typed-array 回归
  同步加入 `climate` 通道。
- **画质复核**：同一世界、冻结水面 / 风场 / 星相并关闭云层后双构建同态抓帧，像素级
  最大通道差 237（昼，叶簇与天空交界；同态噪声底平均 |Δ| < 0.01）；>8 通道差像素
  仅 0.07% 且集中在植被团块，三帧整帧亮度带符号偏移 -0.09 / -0.04 / -0.05，
  无全局色偏或闪烁。
- **文档**：ARCHITECTURE §8.3.2 / §8.4 同步 12 float / 48 B 布局与色图说明。

#### P4-E · 邻接位通道与玻璃去边框

> vanilla-max 第四阶段渲染块，单 PR 范围：新增顶点邻接位通道并用于相邻玻璃不画边框；
> 不动游戏机制 / 联机协议 / 方块 id / 后处理 / 透明排序，不引入随机源，不新增依赖。
> 草侧 overlay 属下一阶段，本阶段只预留族位接口（低 4 位通用、高 4 位保留 ≥1）。

- **邻接位布局**：`aAdj` 每顶点 1 字节，低 4 位对应所在面四边的同类邻居
  （`U0/U1/V0/V1`，与 tile 局部 UV 对齐），高 4 位为族选择子（0 = 通用边邻接，
  `1..15` 预留给草侧 overlay 等后续族）。只查面内切向邻居，跨 section 由快照 1 格 halo 保证，
  越界按空气处理（保守保留边框）。仅 `needsAdjacency(def)`（当前仅玻璃）参与计算，
  冷路径少量 `getId`，不进入 Greedy 热循环。
- **通道贯穿**：`mesher` 逐顶点写（同 quad 四顶点同值）→ `GeoArrays.adj` /
  `PackedGeo.adj: Uint8Array` → `packMesh` transfer → Worker 原样回传 → `buildGeo`
  声明 `aAdj` → shader `attribute float aAdj`；WebGL 无符号字节属性收到 0..255。
  顶点带宽 52 B → 53 B（+1.9%），quad 数与顶点总数不变。
- **玻璃去边框**：选 shader 方案——透明材质在 `fract(vMapUv)` 的 tile 局部坐标里把
  对应边 1px 边框像素 alpha 清零（`borderAdjacency.ts`）；相比「多画无边框变体 + 邻接选 tile」
  不多占图集 / 不需要第二套 tile 起点选择，且玻璃不合并、排序 / `depthWrite:false` /
  DoubleSide 行为完全不变；内部玻璃-玻璃面仍由既有 `faceVisible` 剔除，互不重复。
- **测试**：新增 `test/mesher-adjacency.test.ts`（35 项断言，含真实 seed 2026 两次哈希一致）
  与浏览器冒烟 `test/glass-adjacency-smoke.mjs`（`aAdj` 到达几何、非零位、值域、
  无运行时报错）；`mesher-hotspot` 顶点基线 134812 / 0 / 552 / 7832 不变（仅 wire 格式加 `adj`）。
- **画质 / 性能**：三帧 meanLum 与改动前备份相邻（详见验收记录），仅玻璃区域差异，
  无全局色偏；bench p95 对照未显著劣化。
- **文档**：ARCHITECTURE §8.3.2 / §8.4 补邻接通道与玻璃去边框取舍；TESTING 更新 hotspot 口径并登记两项新测试。

#### P4-F · 草方块侧面 overlay（启用 aAdj 族位）

> vanilla-max 第四阶段渲染块，单 PR 范围：实现草侧 overlay 并启用 P4-E 预留的 aAdj 族 1；
> 不动游戏机制 / 联机协议 / 方块 id / 后处理 / 透明排序，不引入随机源，不新增依赖。

- **贴图**：内置自绘 `grass_side_overlay`（绿顶带向下渐隐入泥土边缘，atlas 固定 tile）；
  材质包策略从 IGNORED 改为别名 `grass_block_side_overlay -> grass_side_overlay`，
  原版资源包可覆盖该 tile；内置 tile 总数 508→509（mod 基线 544→545）。
- **数据通路**：复用 `aAdj` 高 4 位族选择子，族 1 = 草侧 overlay，低 4 位沿用四边同类邻居位；
  overlay UV 走 shader uniform `uGrassOverlayUv`（固定 tile），**顶点布局不变，仍 53 B/顶点**，
  带宽增量只有冷路径的 `getId`/`def` 与族判定。对比「扩展 tile 字段 +8 B/顶点」与
  「族位再背第二个 tile（位数不够）」均否决。
- **邻接规则**：U 边有同类（草）邻居则该边 overlay 不内缩，否则在 tile 局部坐标做 ~2px
  smoothstep 收缩；V 边恒满。合并矩形按 any 语义逐格统计；由于收缩量按 `fract(vMapUv)`
  计算，横向合并会把块间缝两侧的 U 位藏进同一 quad 导致误判，故启用 overlay 时草侧
  **禁止横向扩宽（w=1），只允许竖向合并**（`computeFaceEdgeMaskRect`）。
- **渲染关系**：overlay 与基础面共用同一块不透明 quad，在 `color_fragment` 处逐片元
  `mix(base, overlay.rgb, overlay.a * fU0 * fU1)` 合成，合成点在光照 / 植被染色之前，
  灰度 overlay 由既有 saturation-mask 群系色图自动上色；无第二几何 / 第二 pass，
  **无 z-fight、无透明排序影响、depthWrite 不变**。
- **兜底**：旧配置缺 overlay tile（`ZERO_UV`）或快照越界返回空气 → mesher 整族不写
  （`aAdj=0`），shader 对族 != 1 无操作，退回改动前 `grass_side` 观感，不报错不发黑。
- **测试**：新增 `test/mesher-grass-overlay.test.ts`（35 项：rect 位序 / any 语义、
  逐面族 1 分布 `{族:2, 族|U0:2, 族|U1:2}`、贪心竖向 rect 与横排禁宽、packMesh 往返、
  真实种子哈希一致、缺 tile 兜底、带宽口径）与浏览器冒烟 `test/grass-overlay-smoke.mjs`
  （`npm run test:grass-overlay`：三组样本、族 1 到达几何、相邻位非零、值域 [0,31]、
  无运行时报错）；`glass-adjacency-smoke` 值域同步放宽到 [0,31]。
- **性能**：帧指纹三帧 meanLum Δ = -0.031 / +0.009 / +0.005，网格最大 |Δ| 2.23 / 1.66 / 0.70，
  |Δ|>4 的网格为 0（差异只在草侧区域）；bench p95 warmup 183.3→166.6、idle 199.9→166.7、
  walk 200→200、look 300→300.1 ms，无显著劣化。合成极端用例（16×16 纯草平台）
  mesher 0.95→1.05 ms/段（+8.4%）、顶点 24→264（禁横向合并的代价），
  混合地形 hotspot 基线 134812 / 0 / 552 / 7832 不变（fixture 区域无暴露草侧面）。
- **文档**：ARCHITECTURE §8.3.2 补 P4-F 段落（族语义表 / 合并约束 / 兜底）；
  TESTING 登记两项新测试；MOD-SYSTEM 图集占用 545。

#### P4-G · 雪面薄层（真实方块 snow_layer）

> vanilla-max 收尾批：新增 `snow_layer`（id 380 末位追加，形状 `layer`）：贴地 1/8 高开口薄壳，
> 底面被支撑剔除；Greedy 全六面按子盒 bounds 缩放合并。生成限寒冷群系（`SNOW_COVER_BIOMES`）、
> 海平面以上、地表实心非冰雪、上方为空且不在结构足迹，纯确定性；旧档无数据即无薄雪。
> 踩踏留痕 / 多层堆叠当时未做（融化已由 P5-12b 实现；两者后由 P5-13 补上，见该节）；非实心（行走高度不变，
> 脚部没入 1/8）；雪层不吸收天空光但 BFS 仍按格衰减（新增 lightPass 机制的偏离）。
> 内置 tile 509→510、mod 起点 380→381（P5-13 顺延至 388）。

### HUD 与 UI

#### P4-A · HUD 原版布局（hearts 居左 / 鸡腿居右夹快捷栏 / 护甲图标排）

> vanilla-max 第四阶段 UI 块：仅作用于 `.vanilla-ui` 主题，现代主题保持现状；不动游戏机制 /
> 联机协议 / 方块 id / 数值契约。

- **布局**：hearts 位于快捷栏左侧、hunger 位于右侧夹住快捷栏；护甲改为 hearts 上方的胸甲图标行，
  氧气泡居中于 heart 行上方，温暖指示叠在气泡之上。几何全部由槽位 / 状态图标尺寸推导，断点只改变量。
- **移动端**：触屏 landscape 回退为居中横排，避免与虚拟摇杆重叠。
- **面板收口**：空甲占位对比度、经验条间距调整；护甲行沿用 PanelHost 展示层，甲槽状态仍来自 `EquipmentState`。
- **测试**：新增 `test/hud-layout.test.mjs`（P4-A 28 项，P4-C 收尾后共 30 项全部通过）。

#### P4-C · vanillaUI 扩面与 HUD 收尾

> vanilla-max 第四阶段 UI 块：把原版主题覆盖到更多界面，并删除挖掘辅助绿条。不动游戏机制 /
> 联机协议 / 方块 id / 数值契约。

- **覆盖扩面**：`vanilla-ui.css` 扩至方块库 / JEI / 联机面板 / 护甲行 / 交易 chip / 日志 / 营火提示 /
  旋转引导 gate；清理 `styles.css` / `ui-polish.css` 中已无消费者的规则。
- **删挖掘辅助绿条**：生存模式 HUD 不再绘制挖掘进度绿条（含准星处），只保留方块表面 3D 裂痕
  （0–9 阶段）、音效与粒子；`visual-check` N3 与 `survival-smoke` 同步改为「元素不存在」语义。
- **压测收口**：横屏 hearts 与摇杆水平净空 ≥40px、hunger 与动作按钮簇左缘净空 ≥6px 纳入 `hud-layout` 断言。
- **测试**：`test/hud-layout.test.mjs` 增至 30 项；`test/visual-check.mjs` / `test/survival-smoke.mjs` 按新语义更新。

### 战斗与装备

#### P5-2 · 横扫几何与格挡基础动作

> vanilla-max 第五阶段第二块：补齐横扫命中框架与举盾格挡基础动作，为 P5-5 / P5-6 的收紧与附魔接线打底。
> 不动联机协议 / 既有 id / 数值契约表（新增字段一律追加）。

- **横扫**：`combatRules` 新增 `sweepTargets` / `sweepDamage` / `sweepProbesOf`——以主目标为中心，水平半径
  `COMBAT.sweepRadius=2.5`、竖直容差 `sweepVertical=1.5`、玩家面向前半球（`sweepArcCos=0`），排除主目标、
  按 id 去重；伤害按既有 `sweepMultiplier`（0 / 0.5 / 0.65 / 0.75）结算。
- **格挡**：新增 `blockRules.BlockGuard` 纯逻辑状态机并接入 Player——抬起 `blockRaiseTime=0.25s`，正面 ±90°
  （`blockArcCos=0`）来袭按 `blockReduction=1.0` 全额削减，举盾移动减速 `blockMoveScale=0.5`；松手立即收盾，
  `resolve()` 返回 `{blocked, amount}`；反馈沿用既有叮声 / 粒子 / 震屏。
- **输入**：键盘 `KeyR`（可重绑定、实时读取）+ 移动端按住按钮（手柄预留未映射）；`hurtPlayer` 起携带攻击者坐标。
- **当批简化（后续已收紧）**：该版本允许无盾举盾、横扫之刃尚无附魔来源，分别由 P5-5（必须持盾）与
  P5-6（`resolveSweepLevel` + `effectTierOf` 接线）收口。
- **测试**：`test/combat.test.ts` 扩展至 17 项（几何边界 / 去重 / 格挡抬起与正面判定 / 数值来源锁定）。

#### P5-5 · 盾牌物品与格挡门槛收紧

> vanilla-max 第五阶段第五块：实装可制作 / 可修复的盾牌，并把格挡从「任意手持物均可」
> 收紧为「必须持盾」。不动联机协议与既有方块 id；新**物品**沿用既有 `item:shield`
> 字符串账本（EQUIPMENT 追加，自动注册进 ITEMS / 创造模式 / 手持渲染），不占数字方块 id；
> 不新增依赖，全程无 `Math.random`。

- **物品与贴图**：`EQUIPMENT.shield` 末位追加（kind `shield`、材质 iron、耐久 336），
  经既有 `EQUIP_ITEMS` 自动注册为物品并进创造模式物品栏；自绘 1 张 16×16 tile
  （木板面 + 铁边 + 中央圆凸），图集内置 507→508。
- **配方与修复**：追加原版造型配方（`PPP/PIP/ ␣␣␣P`，P = 任一种木板，I = 铁锭）；
  铁砧按既有「铁→铁锭」材料表可修，耐久随存档序列化（`i:shield`）。
- **格挡收紧**：`BlockGuard` 仅在持盾且未被破防时有效（新增 `setShieldEquipped` /
  `disable` / `disabledRemainingTime`）；Player 每帧用主手栈判定，移动端按钮同步置灰。
- **耐久消耗**：成功格挡扣 1 点（`COMBAT.blockCost`），耗尽走既有 `equipment:broken`
  → 生存模式移除 1 面盾并 toast「盾牌已损坏」+ 震动反馈；创造模式不消耗（等同无限盾）；
  每次格挡保留既有叮声 / 粒子 / 屏幕震动。
- **斧类破防**：持斧攻击触发 5 秒无法格挡（`COMBAT.blockDisableTime`）；联机仅宿主侧生效
  （DAMAGE 帧无 toolId，协议不改，访客被破防由宿主仲裁呈现）。
- **横扫之刃接口**：`sweepDamage` 新增 `resolveSweepLevel(base, enchant)`，Player 经 P5-6 统一口径
  `effectTierOf(state, 'i:<toolId>', 'sweeping_edge')` 读取；附魔行以末位追加方式写入，不回退对方改动。
- **测试与文档**：新增 `test/shield.test.ts`（物品注册 / 配方匹配 / 持盾才可格挡 /
  破防计时 / 耐久耗尽移除 / 横扫等级归一）；`crafting.test` 装备配方数 50→51；
  `bronze-age`/`farmers-delight`/`profession` 的 `tileCount` 507→508；MOD-SYSTEM /
  mod-schema 基线 543→544（内置 508 + 插件植物 36）。

### 附魔与经验

#### P5-3 · 附魔台与铁砧（经验获取 → 消费闭环）

> vanilla-max 第五阶段第三块，单 PR 范围：只加两个功能方块与对应面板 / 结算接线，
> 不动联机协议 / 数值契约；新方块 id **只追加**（附魔台 378 / 铁砧 379），
> mod 起点顺延到 380；不新增依赖，UI 沿用既有 vanillaUI 风格并支持移动端。

- **方块与贴图**：`enchanting_table`（id 378）、`anvil`（id 379）末位追加注册，
  `MOD_BLOCK_ID_START` 378→380（容量 65156）；图集自绘 5 张 tile
  （附魔台顶 / 侧 + 铁砧底 / 侧 / 顶，内置 502→507）。两者进创造模式方块库。
- **附魔台**：右键开三选一面板，消耗 1 / 2 / 3 个青金石与等量经验等级；
  锋利 V（剑）/ 效率 V（镐·斧·锹）/ 保护 IV（盔甲）/ 耐久 III（全部装备）。
  结果确定性由「世界种子 + 台坐标 + 玩家 key + 尝试序号 + 物品」经 `villageHash` 得出，
  无 `Math.random`；「换一批」递增尝试序号（计数随存档持久化）。
- **效果接线**：经扩展点接入既有结算——`player:attack` 锋利每级 +1 起每级 +0.5、
  `player:mining` 效率按 `1/(1+L)` 缩短耗时、`combat:damage-incoming` 保护按已穿甲
  每级减伤 4%（80% 封顶）、`player:used-tool` 耐久按 `L/(L+1)` 概率豁免并置
  `skipDurability` 让 core:tools 跳过本次扣除。
- **铁砧**：左目标右材料；同名装备合并（耐久相加 + 12% 上限奖励、附魔逐项取最大），
  修理恢复 25% 上限耐久（项目内近似材料表：木→木棍 / 石→圆石 / 铁→铁锭 / 金→金锭 /
  钻石→钻石 / 皮革→皮革 / 铜→铜锭 / 青铜→青铜锭）。成本 = 基础 1（修理）或
  2 + 结果附魔总等级（合并）+ 重复使用惩罚 `2^n-1`（封顶 31），超过 **39 级**显示
  「过于昂贵」。
- **状态与面板**：附魔 / 铁砧次数 / 豁免掷点计数随 `SaveData.plugins['core:enchanting']`
  持久化；装备损坏清同 id 记录避免新装备继承；台面物品在关闭 / 死亡时退回背包（简化：无方块实体）。
  新增 `SurvivalState.spendLevels(n)` 消费口径（事件 gained 为负、leveledUp=false）。
- **已知简化**：不扫描书架（三档门槛固定 1 / 15 / 30）；附魔种类 / 等级由哈希直接决定，
  未做原版权重枚举；玩家 key 当前统一 `'local'`（架构暂无全局 selfId，维度保留在哈希中）；
  修理材料用近似表而非原版材质材料。
- **测试与文档**：新增 `test/enchanting.test.ts`（19 项：同输入一致 / 异种子·玩家·坐标·
  尝试序号差异 / 档位与青金石 / 修理合并成本递增与 39 封顶 / spendLevels / 存档往返），
  登记进 test-suites 与 verify 链；README(+EN) / AGENTS / features / ARCHITECTURE /
  TESTING / MOD-SYSTEM 同步数量与 id 段，check-docs 期望值一并更新。

#### P5-6 · 附魔效果接入结算（wiki 数值锚点收口）

> vanilla-max 第五阶段第六块：P5-3 已把四个扩展点注册好，本块核实生效路径并把数值校准到
> Minecraft Wiki，补齐读取接口与边界用例。不动联机协议 / 既有方块与物品 id / 数值契约结构；
> 不新增依赖；新增数值一律走确定性哈希口径（无新增随机源）。

- **效果读取接口**：`src/player/enchanting.ts` 新增统一口径——`effectLevel(map, id)` /
  `effectTierOf(source, itemKey, id)`。字段名即 `EnchantMap` 的键（现有 `sharpness` /
  `efficiency` / `protection` / `unbreaking`，P5-5 的 `sweeping_edge` 直接沿用），状态经
  `EnchantState.enchantMap('i:<itemId>')` 读取，缺失 / 非法 / 非正数一律归一到 0
  （无附魔 = 原值）。供结算路径与其他插件复用。
- **锋利**：仅剑生效，额外近战伤害 `0.5×(L+1)`（wiki「Sharpness」Java 式：I~V = 1 / 1.5 /
  2 / 2.5 / 3）；错工具 / 徒手无加成。
- **效率**：替换 P5-3 的 `time/(1+L)` 线性简化为 wiki「Efficiency」口径——仅当工具类别与
  方块材质匹配（`blockToolRule`）时生效，有效挖掘速度 = 工具基础倍率 + `(1+L²)`
  （附加 2 / 5 / 10 / 17 / 26）；错工具 / 徒手方块保持原耗时。
- **保护**：四甲片保护等级求和为 EPF，每点减伤 4%、总 EPF 上限 20（80%）（wiki「Protection」），
  在 core:armor 护甲点数减伤之后再乘算；仍只对 attack / explosion 生效（沿用项目白名单）。
- **耐久**：沿用 P5-3 确定性掷点（`unbreakingRoll(seed, playerKey, key, rolls)`，rolls 随存档
  持久化），豁免概率统一为 `L/(L+1)`（wiki「Unbreaking」工具 / 武器口径）；core:tools 据
  `skipDurability` 跳过本次扣除。
- **未完成（已于同版本 P5-8 收口）**：箭矢伤害加成。wiki 中 Sharpness 不作用于弓，远程伤害附魔是 Power；
  本项目弓原为普通物品（不在 EQUIPMENT）、无可附魔的远程武器——P5-8 已将弓纳入装备并接入 Power。
- **测试与文档**：新增 `test/enchanting-effects.test.ts`（18 项）：四条公式边界、效果读取接口、
  锋利 / 效率 / 保护 / 耐久的管道用例（含无附魔 = 原值、错工具不加速、EPF 叠加、确定性豁免
  逐次核对与存档往返）；features 生存篇 / ARCHITECTURE / MOD-SYSTEM 同步读取口径与公式出处。

### 世界与结构

#### P5-4 · 结构战利品箱（确定性 loot）

> vanilla-max 第五阶段第四块：为六种固定结构配置箱锚点与按结构类型分池的初始战利品。
> 不动联机协议 / 既有方块 id / 数值契约；不新增依赖，也不新增方块（箱子沿用 id 377）。

- **选点**：地牢 / 沉船 / 海底遗迹 / 火山岛遗迹 / 荒芜遗迹 / 青铜遗迹各 1 只箱，
  锚点取模板内空气格（脚下有支撑）；在既有放置流程末端挂点写入，不改布局，也不给旋转的村庄小屋放箱。
- **战利品池**：按结构分池且池间材料不重叠；每箱 2~4 组，每组数量落在条目区间内。
  数值参考 Minecraft Wiki 的地牢 / 沉船 / 海底废墟等结构战利品表做合理近似，并按本工程物品表裁剪
  （如地牢的小麦种子·煤·红石·铁锭·金锭·钻石；沉船的线·火药·羽毛·鳕鱼·鲑鱼·皮革），
  未复刻原版幸运 / 附魔 / 稀有特殊条目。
- **确定性**：由 `villageHash(seed, 箱世界坐标, 池 salt)` 驱动堆数、条目与数量；
  同 seed 同结构两次生成逐项一致，全程无 `Math.random`。
- **接入与防刷**：`chunk:generated` 扫描播种 + 开箱兜底补种（幂等）；
  玩家编辑差分 / 非结构锚点 / 已播种三道守卫；箱子存档新增可选 `seeded` 标记，
  拿空后读档不会重刷（旧档缺字段仍兼容）。
- **测试与文档**：新增 `test/structure-loot.test.ts` 10 项（锚点支撑 / 池不重叠与数量边界 /
  确定性 / 空池兜底 / 播种守卫与读档防刷 / 固定 seed 生成枚举复跑一致），
  登记进 test-suites、verify 链与 CI 阶段 5；features 生存篇「箱子储物」与 TESTING / README 同步。

### AI

#### P5-7 · 被动生物行为树补齐（牛 / 鸡 / 兔 / 马 / 羊驼 / 狐狸 / 麋鹿 / 野牛）

> vanilla-max 第五阶段第七块：为仅剩硬编码漫步的 8 种被动生物补行为树，只用现有 action /
> condition 原语，不新增依赖、不动联机协议 / 方块与物品 id / 数值契约表。

- **树设计**：八份新增 JSON（schemaVersion 2，纯 root 树）统一骨架为
  「selector(recheck) → [受击逃开守卫（HealthPctLt + DistanceLt(player) → FleeFrom）、
randomSelector(Wander, EatGrass)]」，速度沿用 `core/tuning.ts`；走停与觅食每 tick 经
  `ctx.rng('randomSelector')` 重排，不接目标层（目标层存在粘滞，白天切不进觅食，详见 ARCHITECTURE §8.15）。
- **行为差异**：狐狸反向——玩家靠近即 `FleeFrom` 远离、否则游走；麋鹿 / 野牛只有走停 + 觅食，
  受击逃跑与愤怒反击仍由实体层既有 `fleeTimer` / `angerTimer` 接管；「受击后逃开」是距离界守卫
  （拉开到 minDist 自动失效），非计时器，未新增原语。
- **兼容与性能**：未挂 AI 的实体保留实体层硬编码漫步兜底；实测 60 个新被动树实体同屏单帧
  ≈ 0.1 ms（min-of-5），约 1.7 µs / 实体 / tick，远低于 2 ms AI 预算。
- **测试与文档**：新增 `test/passive-behaviors.test.ts`（17 项）：加载与原语白名单、同种子两次
  运行逐帧序列一致（确定性）、受击逃开 / 狐怕人 / 啄食语义、回落兼容与改动文件无 `Math.random`；
  mob / ai / feel / ranged 等既有套件全绿；ARCHITECTURE §8.15 同步行为树清单与要点。

#### P5-8 · 弓与力量 Power（远程附魔路径打通）

> vanilla-max 收尾批：弓注册入 `EQUIPMENT`（新 kind `bow`、耐久 384，wiki「Bow」口径），
> 复用 `eligibleEnchantments` / `effectTierOf` 通路；附魔表末位追加 `power`（仅弓、V 级），
> `arrowDamageAt(scale, L)` 乘算：倍率 = 1 + 0.25×(L+1)（wiki「Power」每级 +25%×(L+1)，
> I~V = +50%~+150%；半心向上取整按项目浮点口径省略）。满蓄 5 → 7.5/8.75/10/11.25/12.5，
> 低蓄力同乘。弓获得耐久上限与铁砧修理/合并能力但不消耗耐久（拉弦不扣）。

#### P5-9 · 护甲耐久与 Unbreaking

> vanilla-max 收尾批：确认耐久系统存在（EquipmentState 管 4 甲槽 + 背包耐久，护甲受击走
> `survival:damage`→`damageArmor`，不经 used-tool）。新增统一入口 `unbreakingSkip` +
> `UNBREAKING_PLAYER_KEY`（used-tool 一并复用，跨路径共用 roll 序列），四甲片独立判定
> `L/(L+1)` 豁免。盾牌格挡损耗（blockCost）按分工未接，建议后续复用同一入口。

#### P5-10 · 幼崽跟随（FollowKin 原语）

> vanilla-max 收尾批：新增 action `FollowKin`（注册于 BehaviorTree），只读 `ctx.sensors.nearby`
> 既有 4-tick 节流快照（半径 8），内部 recheckSec=0.5s 低频重选，其余帧朝缓存点写移动意图；
> 只认同类成体，无同类/全幼崽/超半径/超时返回 Failure 并清零移动，追上 stopDist 站定；
> 参数在 `tuning.ts BREED.follow`（JSON 可覆盖）。接入牛/鸡/兔/猪/羊五物种（BREED_FOODS），
> 每份 JSON 加 `goals.follow = selector[FollowKin, Wander回落]`，scoreGoals 为 baby 追加 follow(40)。
> 简化：无亲子数据，母兽≈最近成年同类；脱离 8 格即放弃跟随。实测 60 实体（半幼崽）同屏
> 单帧 ≈0.23 ms（min-of-5，约 3.8µs/实体/tick）。

#### P5-11 · 跳跃手感优化（缓冲 / 土狼时间）与起跳落地反馈

> vanilla-max 续批：微创新两块——Minecraft Java 原版没有跳跃缓冲与土狼时间，属社区通行手感改进；
> 只改「何时允许起跳」，不动 JUMP_VEL / GRAVITY / 跳跃距离等数值。新增 `src/player/jumpFeel.ts`
> （resolveJump / tickCoyote / jumpBufferActive），参数入 `tuning.ts FEEL`：`jumpBufferSeconds=0.12`、
> `coyoteSeconds=0.10`（置 0 即关闭）；土狼着地回满、离地衰减、起跳清零。飞行与入水清空缓冲，
> 项目无梯子 / 骑乘，无击退浮空态（receiveAttack 仅伤害 / 格挡）。
> 反馈表现（轻量、尊重既有粒子 / 音效 / viewBob 开关）：起跳脚下尘土 + 地面材质短促音 +
> 0.025 屏震；落地尘土随冲击增量 + 既有落地音增益 0.35~0.8 + 下沉 ≤0.05 格；粒子散布改用
> mulberry32 确定源（视觉姿态，不进存档）。移动端同路径生效。

#### P5-12a · 盾牌格挡耐久与弓的拉弦耐久

> vanilla-max 续批：新增 `settleDurabilityLoss`（初始化 → `unbreakingSkip` → `damageHeld`，rolls 连续），
> `shieldRules.settleShieldBlockDamage` / `rangedRules.settleBowShotDamage` 分别接 Player 格挡与
> `fireBow`；无附魔不耗 roll、逐次行为同旧版。弓先射箭再扣 1 耐久（沿用工具「结算后损耗」口径），
> 耗尽走 `equipment:broken` + 清格并 toast「弓已损坏」；创造模式不做门控（损坏后重置＝无限），
> 与盾牌同口径。种子取 `world.generator.seed`（与插件 d.seed 同值，跨路径序列一致）。
> 弓作近战 / 挖掘工具时仍经 used-tool 扣耐久（heldToolId 涉及联机协议字段，未动）。

#### P5-12b · 雪层融化（确定性消失）

> vanilla-max 续批：新增 `SnowMeltSystem`（frame simulate priority 6，仅 playing ＋模拟世界）：
> 温度 >0.15 且天空光 ≥9 才可能融化（对齐原版量级；地下 / 浓阴不化），直射（白天＋天空光 ≥14）
> 概率 ×1.6、阴影 ×0.55，基础值随超出幅度 0.1→0.9；火 / 营火 / 灶台 / 灯笼 / 蜡烛切比雪夫半径 1
> 内必化（项目无岩浆块）。每 0.5s 一拍：聚焦点半径 2 chunk 内的区块走独立游标优先轮换
> （4 块 / 拍），余下额度（2 块 / 拍）给全局轮换游标扫描全图已生成区块——远端薄雪同样随
> 温度 / 日照融化，对齐原版口径（单拍评估 ≤256、融化 ≤64）。全量快照按坐标排序缓存，仅在
> `World.chunkRevision` 变化且距上次重建 ≥0.1s 时重排；快照滞后期间用 `getChunk(...) === chunk`
> 身份校验跳过已卸载 / 被替换的条目。实测 512 候选饱和 ≈0.7 ms/拍（`SNOW_MELT` 可调）。
> 无逐格运行状态：`(seed,x,y,z,tickIndex)` 整数哈希重掷，同种子同推进逐格复现；读档后 tickIndex
> 归零（后续节奏或与不间断运行不同）；写库 record=false，走 system 源联机广播。纯消失无粒子音效（可选后补）；踩踏形变未做。

#### P5-13 · 雪层多层堆叠与踩踏留痕

> vanilla-max 续批：层级编码进方块 id（380=1 层 … 387=8 层，末位追加；沿用堆肥桶「等级即 id」
> 先例，借 world.edits 持久化，不动 Chunk 主存储），mod 起点顺延到 388、容量 65148。几何高度 =
> layerLevel × SNOW_LAYER.heightStep（1/8 每层）；只有满 8 层（=整块高）参与碰撞，1~7 层维持
> 非实心（沿用 P4-G 偏离）。交互：手持薄雪点已有雪层原地升层、满 8 层回退在上方新放一层；破坏
> 削一层并掉 1 个雪；融化按家族最上层逐层退降；生成仍只写 380。踩踏：脚步 / 落地触发 cloth
> 雪声（0.12）+ 确定性雪雾 + 短时脚印贴花（96 槽环形池、单 draw call、8s 淡出、纯表现不进存档）。
> 持久脚印需 per-cell 状态（改动面过大）未做。实测贴花池 update ≈0.00033 ms/帧、mesher hotspot
> hash 与基线一致。新增 `src/world/snowLayer.ts`、`src/gfx/snowTrackState.ts` / `snowTracks.ts`、
> `test/snow-stack.test.ts`。

#### P5-15 · 雪层踩踏形变（真实凹陷）

> vanilla-max 续批：踩过雪面会让它真实凹陷——层级 -1（8→7→…→1→空气），复用 `prevSnowLevelId`
> 换 id，不需要 per-cell 高度状态，也不动 Chunk 主存储 / 网格带宽。触发点与贴花同处：玩家踏步
> （既有 2.3m 步距）与落地；被动陆生生物按位移累积每 1.6m 踩实一次（`SNOW_LAYER.mobTrampleStep`），
> 敌对 / 水生 / 飞行单位不参与。写库走环境通道（record=false），与融化 / 贴花同口径：不进玩家
> 编辑差分、不入存档，重载后由生成器复原（原版会保留，本分支明确取舍）。新增
> `src/world/snowTrample.ts`、`test/snow-trample.test.ts`（逐级降层 / 非雪不动 / 差分口径三项）。

#### P6-1 · 展示框（item frame）

> vanilla-max 第六阶段首项：把「挂墙展示任意物品」补上。结构照画（painting）的三件套——纯逻辑仓库 +
> 单 draw call 批量渲染器 + 存档快照；位置即身份（`(x,y,z,face)` 为主键），框内物品存背包键
> （`b:<id>` / `i:<name>`），不复制堆叠数据。口径与裁剪如下：

- **放置**：手持 `item_frame` 右键竖直墙面，在墙前空气格挂出空框（与挂画同校验：侧面 / 支撑实心 /
  目标格非实心 / 该格该向无框）；同格已有画时拒绝（画框与框背板同深度会 z-fighting）。合成配方按原版
  口径：8 木棍围边 + 1 皮革 → 1 个（3×3 工作台）。
- **交互**：右键框——手持其他物品放入 / 替换（生存消耗 1，旧物掉出），空手或手持展示框则旋转一级
  （45°，0..7 循环）；左键——有物先取物（框保留），空框直接取下；支撑方块被破坏（挖掘 / 爆炸统一走
  `block:break`）→ 框内物品与空框一并掉出。创造模式一律不掉落，与画同口径。
- **渲染**：`ItemFrameRenderer` 预分配缓冲、`revision` 事件驱动重建、光照公式与区块 shader 同源
  （天空光 × 日照 / 方块光，0.5s 节流）；动态图集 32 槽（槽 0 背板纹理，其余为框内物品图标，直接用
  `TextureAtlas.itemIcon` 落槽），整批一次 draw call。
- **存档**：`SaveData.itemFrames`（v:1，`{at:[x,y,z,face], k?, rot?}`），可选字段旧档缺省即无框；
  坏条目（位置重复 / 物品键非法 / rot 越界）逐条丢弃而不是崩档，与画仓库同一原则。
- **明确取舍**：只挂竖直墙面（不挂地板 / 天花板）；框内旋转不区分空框 / 有物；背板与物品为单层四边形，
  不做厚度几何。新增 `src/world/itemFrames.ts`、`src/gfx/itemFrameRenderer.ts`、
  `test/item-frames.test.ts`（仓库语义 / 存档往返与降级 / 射线口径共 13 项）。

#### P6-2 · 盔甲架（armor stand）

> 与展示框同构的地面装饰实体：纯逻辑仓库 + 每架一组共享几何渲染器 + 存档快照；位置即身份
> （`(x,y,z)` 为主键），右手持物存背包键（`b:<id>` / `i:<name>`）。口径与裁剪如下：

- **放置**：手持 `armor_stand` 右键实心块顶面，在顶面上方两格空气处落架（校验：命中面是顶面 /
  支撑实心 / 基座格与其头顶格均非实心 / 无其他架占用）；合成配方取原版近似（6 木棍 + 1 石头
  → 1 个；本工程无石台阶，用整石代替）。方块不能塞进被架占用的格子。
- **交互**：右键架——手持其他物品放入右手 / 替换（生存消耗 1，旧物掉出），空手或手持盔甲架则转向
  一级（45°，0..7 循环）；左键——有物先取物（架保留），空架直接取下；支撑方块被破坏（挖掘 /
  爆炸统一走 `block:break`）→ 架上物品与架空架一并掉出。创造模式一律不掉落。
- **渲染**：`ArmorStandRenderer` 按 `revision` 全量重建（每架一个 Group：石座 + 双腿 + 躯干 +
  双臂 + 头，共享 BoxGeometry / Lambert），手持物为按 tile 缓存的 CanvasTexture 平面（`alphaTest`
  裁边），整架绕 y 轴随 yaw 旋转。
- **存档**：`SaveData.armorStands`（v:1，`{at:[x,y,z], yaw?, k?}`），可选字段旧档缺省即无架；坏条目
  （位置重复 / 物品键非法 / yaw 越界）逐条丢弃而不是崩档，与画 / 展示框同一原则。
- **明确取舍**：只有「站立」形态，没有坐姿 / 躺姿等姿态；手臂固定微张，不随物品类型改变持物
  姿势；不做盾牌 / 双持等槽位扩展（右手单槽）。新增 `src/world/armorStands.ts`、
  `src/gfx/armorStandRenderer.ts`、`test/armor-stands.test.ts`（仓库语义 / 存档往返与降级 /
  射线口径共 15 项）。

#### P6-3 · 装饰实体运行时冒烟

> 补上三件套的浏览器侧覆盖缺口：此前画 / 展示框 / 盔甲架只有逻辑层单测，渲染产物与存档快照
> 没有自动化断言。新增 `test/decor-entities-smoke.mjs`（8 项）并挂进 browser 组阶段 7。

- 摆放链路：在玩家前方搭浮空石台 + 竖直石墙，经 `debugHooks` 直接调用三个仓库（画 `create`/`place`、
  展示框 `place`/`setItem`、盔甲架 `place`），不依赖玩家输入模拟。
- 渲染产物：断言画 / 展示框两个批量渲染器真的产出几何（`mesh.visible` + `drawRange` 非零），
  展示框放入物品后四边形数 +1（背板之外多一片物品）；盔甲架场景内 Group 数与仓库条数一致
  （渲染器新增公开 `count` 只读访问器，避免脚本摸私有字段）。
- 存档快照：`saveSnapshot()`（`debugHooks` 新增，直出 `collectSave()`）须包含 `paintings` /
  `itemFrames` / `armorStands` 三字段，条数与仓库一致，画的已挂标记 `at` 不丢。
- 调试口径：`debugHooks` 追加 `paintings` / `itemFrames` / `armorStands` 与三个渲染器句柄。

#### P7-1 · 轻量 buff 容器（buffs）

> 为潮涌核心 / 信标这类「按来源授予的状态效果」先立一个最小容器，避免各内容各写一套计时。

- 语义：`BuffId`（当前 `haste` / `waterBreathing`）、按注入时钟的**绝对秒到期**、重复授予即续期；
  提供 `grant` / `revoke` / `has` / `remaining` / `prune` / `clear`。
- **瞬态不入库**（与雪层踩踏形变同原则）：效果来自场景中的来源方块，重进世界重新授予即可，
  持久化只会带来「过期时间旅行」类脏数据。时钟用 `world.time`（逻辑秒），暂停 / 掉帧不影响时长。
- 新增 `src/world/buffs.ts` + `test/buffs.test.ts`（授予 / 到期边界 / 续期 / prune，4 项）。

#### P7-2 · 潮涌核心（conduit）

> 水下方块：必须泡在水里才有意义——放进水体且正下方实心支撑，激活后给半径 16 格内的玩家
> 急迫（挖掘耗时减半）与水下呼吸（持续回氧、清空溺水累积）；自发光 + 周期性气泡粒子。

- **放置**：手持 `conduit` 右键视线内第一格水（被实心挡住则无效）；校验「该格是水 + 正下方实心」。
  不能当普通方块放在陆地上（专用放置路径拦截手持交互）。方块 id 388（内置末位追加），
  mod 起点顺延到 389；配方近似原版（4 海玻璃 + 1 贝壳堆 + 1 钻石；原版为 8 鹦鹉螺壳 + 海洋之心）。
- **增益**：每 0.5s 扫描玩家周围半径球（仅水下时扫），找到最近核心即续期两种 buff；
  `haste` 接在 `beginMining`（耗时 ×0.5，仍受 `MIN_MINE_TIME` 下限保护），
  `waterBreathing` 接在溺水结算分支（回氧 ×8/s 并清零 `drownAcc`）。
- **表现**：`lightEmission 15` 自发光，核心上方每 0.4s 一簇气泡粒子（青色）。
- **明确取舍**：不做守卫者 / 鲨鱼等敌对水生生物的击退伤害（本工程尚无此类生物，待接入时再补）；
  无激活光柱等一次性演出；范围判定为球体而非圆柱。新增 `src/world/conduit.ts` +
  `test/conduit.test.ts`（可放置点 / 悬空拒绝 / 球面边界，4 项）。

#### P8-A · 信标（beacon）

> 地面版增益来源：金字塔供能、头顶净空激活，光柱直冲天际；默认授予急迫，四级金字塔追加生命恢复。

- **方块 / 配方**：内置末位追加 `beacon`（id 389，`lightEmission 15`，mod 起点顺延到 390，容量 65146）；
  无序配方 `glass×5 + obsidian×3 + conch`（原版 5 玻璃 + 3 黑曜石 + 下界之星，以「海螺」作海洋之心替代），
  背包 / 工作台均可做。
- **金字塔**：1~4 层同心方形（3×3 / 5×5 / 7×7 / 9×9），层数由下往上逐层校验完整性与是否被挖缺；
  材料取项目内既有矿物块 `copper_block` / `bronze_block` / `sulfur_block` / `salt_block`
  （本工程无铁 / 金 / 钻石 / 绿宝石 / 下界合金块，属简化替代）。
- **激活口径**：金字塔至少一层，且信标所在列从顶部直到建筑高度上限**无任何不透明方块**
  （玻璃等 `opaque=false` 不遮挡）。遮挡即熄灭、无光柱；重新净空自动恢复。
- **增益**：作用半径 20 / 30 / 40 / 50 格球体（随金字塔等级），范围内续期 `haste`（挖掘减半）；
  四级追加 `regeneration`，按原版 Regeneration I 口径每 2.5s 回 1 点，独立于饱食回血且不耗饥饿。
- **发现机制**：`BeaconStore` 事件驱动（`block:place` / `block:break` 即时增删）+ 0.25s 节流轮询
  （每次扫 3 个已加载区块，读档恢复兜底）；`revision` 驱动光束渲染器按需重建。
- **表现**：`src/gfx/beaconBeam.ts` 双层半透明盒体光柱（外 0x8fd8ff / 内 0xeafcff，共享单位几何缩放），
  呼吸透明度、无后处理，符合 vanilla-max「纯色几何 + 最高质量直出」口径。
- **明确取舍**：无效果选择面板（原版 GUI 选 primary / secondary），默认固定「急迫 + 四级再生」，
  选择持久化与 speed / 跳跃 / 力量 / 抗性接线留待 P8-B；范围判定为球体而非圆柱；无信标底座 GUI / 无激活音效。
  新增 `src/world/beacon.ts`、`src/gfx/beaconBeam.ts`、`test/beacon.test.ts`（层数 / 净空 / 半径 /
  仓库扫描，6 项）；装饰实体冒烟追加信标激活 + 光柱断言（10 项）。

#### P8-B · 信标效果选择与接线

> 把原版信标 GUI 补全：五选一第一效果 + 四级解锁第二效果，选择随存档持久化；
> 同时把迅捷 / 跳跃提升 / 力量 / 抗性接到移动、起跳、近战与受伤管道。

- **面板**：右键信标打开（`beacon:open` 事件 → `BeaconPanel`），与箱子 / 营火同属暂停态面板；
  显示金字塔等级、作用半径与当前选择，未满级时第二效果置灰并提示「需要 4 层金字塔解锁」；
  Esc / ✕ / 死亡关闭。点击立即生效并写回仓库。
- **效果目录**：第一效果 `haste / speed / resistance / jumpBoost / strength`（均一级强度）；
  第二效果仅 `regeneration`（四级可选开关）。默认未设置时按当前金字塔等级推导（急迫，四级再生）。
- **数值口径**：speed 移动 ×1.3（含飞行）；jumpBoost 起跳 ×1.25（普通跳与自动上台阶共用）；
  strength 近战 ×1.3（仅生存；创造保持秒杀）；resistance 在护甲 / 附魔结算后再 ×0.8
  （饥饿 / 摔落等也一并减，简化口径）。全部沿用绝对秒到期、瞬态不入库。
- **持久化**：`SaveData.beacons`（`{v:1, cells:[key,sel][]}`），只存显式选择，增益本身不入档；
  读档先于区块扫描恢复，坏条目跳过且整份存档仍判合法。
- **明确取舍**：无「强化第一效果」分支（secondary 只做再生开关）；无 GUI 物品图标（文字按钮）；
  创造模式也可开面板配置（有意放宽，与箱子需生存不同）；范围仍为球体。
  新增 `src/ui/beacon.ts`、`test/beacon-effects.test.ts`（buff 目录 / 抗性减伤 / 再生 tick，3 项）；
  `test/beacon.test.ts` 追加选择模型、收敛与序列化往返（9 项）；装饰冒烟追加面板 / 快照 / 增益断言（14 项）。

#### P8 评审修复（PR #140 review follow-up）

- **信标改为纯方块形态（关键）**：原配方产物为 `item:beacon` 且 `ITEMS` 登记了同名物品，
  但物品栈没有放置处理器，导致生存合成出的信标无法右键放置；挖掉已放置信标后，`addDrop`
  又因 `itemDef` 优先把掉落物路由成 `i:beacon`，同样无法再放置。现配方产物改为裸方块名
  `beacon`（解析为 `b:389`），并从 `ITEMS` 移除信标条目（潮涌核心保留物品形态，它有专用
  水格放置处理器）。新增 `test/beacon-placement.test.ts` 走真实 `Player.useSelected()` 回归。
- **BeaconStore 生命周期 / 性能**：监听 `chunk:unloaded` 清理已卸载区块的信标条目（选择保留），
  避免远方卸载区块残留光柱；`scanChunk` 改为「先扫描比对、再清理消失项」，不再每轮先全删再全加，
  消除状态未变时的 revision 抖动与光柱周期性全量重建。
- **选择收敛**：`selectionAt` 对已发现但未满四级的信标把第二效果收敛为 null；`setSelection`
  在未满级时保留玩家此前的再生偏好，避免点一下第一效果就把四级时写下的 regeneration 永久抹掉；
  尚未发现（读档先于扫描）时原样返回存档选择，保证往返不丢。
- **存档容错落地**：新增 `sanitizeBeaconsSave` 并在 `normalizeSave` 校验前清洗——坏 cell 逐条丢弃、
  整份存档仍合法，整体形状错误（含未来版本号）才丢弃该字段，落实上文「坏条目跳过且整档合法」的口径。
- **潮涌气泡节奏**：气泡累加移到每帧路径（旧实现放在 0.5s 扫描分支且只加一帧 dt，实测 ~20s 才冒一簇），
  现按真实时间每 0.4s 一簇；潮涌放置补玩家 AABB 自嵌检查（与通用放置路径一致）。
- **死亡重生**：`respawn()` 显式 `player.buffs.clear()`，瞬态效果不跨死亡残留。

### 性能账本

> 口径：以下为各阶段提交记录的实测值，P6 末次采集见下。bench p95 在 SwiftShader 软件渲染下跨采集波动较大，
> 只作量级参考，不作严格回归结论。

| 项目         | 改动            | 实测                                                                                                     |
| ------------ | --------------- | -------------------------------------------------------------------------------------------------------- |
| 顶点布局     | P4-D `aClimate` | 44 → 48 B / 顶点（+9%）；fixture opaque 顶点 133908 → 134812（+0.7%）                                    |
| 顶点布局     | P4-E `aAdj`     | 52 → 53 B / 顶点（+1.9%），quad / 顶点总数不变；hotspot 基线 134812 / 0 / 552 / 7832 不变                |
| 草侧 overlay | P4-F 族位复用   | 顶点布局仍 53 B；极端 16×16 纯草平台 mesher 0.95 → 1.05 ms/段（+8.4%）、顶点 24 → 264；混合 hotspot 不变 |
| bench p95    | P4-F 相邻对照   | warmup 183.3 → 166.6、idle 199.9 → 166.7、walk 200 → 200、look 300 → 300.1 ms                            |
| AI 开销      | P5-7            | 60 个新被动树实体同屏 ≈ 0.1 ms/帧（min-of-5，约 1.7 µs / 实体 / tick，预算 2 ms）                        |
| 雪面生成     | P4-G            | hotspot opaque 顶点 134812→137244（+1.8%），透明/水通道不变；合成满覆雪段 6→11 quads                     |
| 幼崽跟随     | P5-10           | 60 实体（半幼崽）同屏 ≈ 0.23 ms/帧（min-of-5，约 3.8 µs / 实体 / tick）                                  |

**P6 末次帧指纹**（2026-12-26T08:15:59Z，seed 2026，SwiftShader）：三帧整帧 meanLum
day 88.576 / dusk 65.562 / night 16.557；bench p95 warmup / idle / walk / look =
200 / 316.7 / 300 / 300 ms。与 P0 归档（2026-12-25T11:08Z，meanLum 88.511 / 65.315 / 16.735，
p95 283.3 / 300 / 383.3 / 350 ms）相比，整帧均值差 +0.065 / +0.247 / -0.178，亮度带无可见漂移。

网格级差异不能按长间隔直接下结论：同构建相邻两次采集（噪声底）在 1.5 容差下仍有 52 / 51 / 40 格超差、
maxΔ 11.37 / 8.32 / 13.66；P0 长间隔为 76 / 92 / 61 格、maxΔ 21.46 / 22.28 / 9.06。即网格级超差被采集
相位 / 采样噪声主导，**只有相邻采集才严格可比**，本次不据此判定劣化或改进；p95 同理（复采为
116.7 / 166.8 / 266.6 / 300 ms），仅记录不改结论。

### 已知简化

- **死亡掉落（P5-1）**：甲槽装备与手持耐久在 `keepInventory=false` 时清空但不产生装备实体掉落；经验不随死亡掉落或清零。
- **附魔台（P5-3）**：不扫描书架（三档门槛固定 1 / 15 / 30）；附魔种类 / 等级由哈希直接决定，未做原版权重枚举；
  玩家 key 统一 `'local'`（架构暂无全局 selfId）；修理材料用项目内近似表；台面物品关闭 / 死亡退回背包（无方块实体）。
- **铁砧（P5-3）**：合并 / 修理成本为项目内近似公式；单次超过 39 级显示「过于昂贵」。
- **结构战利品（P5-4）**：六种固定结构各 1 箱；池按 wiki 近似裁剪，未复刻原版幸运 / 附魔 / 稀有特殊条目。
- **盾牌 / 格挡（P5-5）**：联机斧类破防仅宿主侧生效（DAMAGE 帧无 toolId，协议不改）；创造模式不消耗耐久。
- **附魔效果（P5-6）**：保护仍只对 attack / explosion 生效（沿用项目白名单）；弓的 Power 接入与护甲 Unbreaking 已由 P5-8/P5-9 收口（见上），盾牌格挡损耗亦已由 P5-12a 纳入豁免。
- **被动 AI（P5-7）**：未接目标层（避免粘滞）；受击逃开为距离界守卫而非计时器；未挂 AI 的实体保留实体层硬编码漫步兜底。
- **雪面薄层（P4-G/P5-13）**：融化已实现（P5-12b）、多层堆叠（1~8 层，层级编码进 id 380~387）
  与短时脚印贴花已实现；持久脚印 / 踩踏形变未做；1~7 层非实心（不抬升玩家，脚部没入）；
  雪层不吸收天空光但 BFS 仍按格衰减。
- **性能兜底（P2）**：撤销动态分辨率后未补 governor 类运行时降档，性能靠内部优化；本期未做新的兜底机制。
- **全局**：所有新增内容不使用 `Math.random`，随机性一律来自既有确定性哈希 / 种子口径。

## [未发布] Headless CLI 服务端与状态输出（P0 骨架）- 2026-12-28

> 分支 `feat/headless-server`（基于 origin/main a33f1e4）。目标：把游戏模拟从浏览器渲染层剥离，
> 提供 **state_output**（标准状态输出）+ **前端可自由选择** + **插件化**的 CLI 服务端，
> 并保留上游全部玩法能力。本条目为**未发布口径**的 P0 骨架记录。

### 新增能力

- **`npm run build:server` / `npm run server`**：Node CLI（`dist-server/cli.js`）以固定步长驱动完整模拟，
  输出 JSON Lines 状态快照（`--seed / --ticks / --dt / --radius / --game-mode / --every / --out`），
  运行期零新增依赖（three 仍是唯一运行时依赖，@types/node 仅 devDependencies）。
- **`src/server/`**：`host.ts`（组装根 + 爆炸结算）、`logicChunks.ts`（纯逻辑区块调度：确定性螺旋生成 +
  光照续接 + 驻留淘汰 + dirty 排空）、`syntheticInput.ts`（命令通道输入源）、`state.ts`（快照序列化）、
  `view/`（HeadlessAtlas / NullSound / NullParticles / 占位模型）。
- **模拟内核抽取**：`bootstrap/sim.ts` 承载全部逻辑推进（含联机策略门控），`bootstrap/coreSystems.ts`
  承载纯环境系统构造；浏览器 `bootstrap/frame.ts` 薄化为「SimFx 表现钩子 + 粒子 / UI 注册」，
  两条路径共用同一份世界模拟（同一 seed / 同一输入序列状态一致，见 `test/server-headless.test.ts`）。
- **历法单一真源**：`world/calendar.ts`（WorldCalendar）从 `gfx/sky.ts` 抽出，Sky 改为转发；
  服务端与浏览器不再各跑一条时间线。
- **测试**：`test/server-headless.test.ts`（确定性 / 不同 seed 地形差异 / 世界推进 / dirty 不泄漏 /
  合成输入驱动 / 爆炸结算 / 快照可序列化）登记进 verify 清单 engine 分组。

### 兼容性

- 浏览器路径行为等价：所有逻辑系统注册顺序、门控与参数保持原状（`scheduler-wiring` 等结构回归同步更新）。
- 结构端口收窄均为**兼容变更**：`TextureAtlas→AtlasLike`、`SoundEngine→SoundLike`、`Particles→ParticlesLike`、
  `Input→InputLike`（`touchJump` 等由 private 转 public）、`Player`/`Entity`/`PrimedTnt`/玩家模型新增**可选**
  注入参数（缺省即浏览器原路径）。
- 按 GIT-007 不推进版本号：本分支合入主线 `1.6.11`，版本仍由 `src/core/version.ts` 单一维护。

### 服务模式与状态流（P1）

- **`npm run server -- --serve [--port N] [--tick-rate HZ] [--verbose]`**：持续监听 WebSocket（零第三方依赖，
  `src/server/net/wsServer.ts` 为 Node `http` + 手写 RFC6455 子集：粘包 / 分片重组 / ping-pong / close）。
  任意前端可直接连接——已用裸 Node WebSocket 客户端与一次性 CLI 探针双路验证。
- **权威会话** `src/server/net/serverSession.ts`：服务端为世界唯一权威；帧层复用 `services/replay/protocol.ts`
  v9 信封并扩展类型表 `COMMAND`(28) / `FULL_SNAPSHOT`(29) / `STATE`(30)，下行增量复用
  `EDIT` / `ENTITY_SPAWN_BATCH` / `ENTITY_DESPAWN_BATCH` / `ENTITY_MOVE` / `MEMBERS`，实体表每 5s 全量校正。
  `COMMAND` 支持 input.key / input.look / input.edge / input.touch / ping，直接驱动 `SyntheticInput`。
- 回归：`test/server-session.test.ts`（命令帧编解码健壮性 + WebSocket 端到端：join 快照 / STATE /
  输入驱动位移 / ping 回执），登记进 verify engine 分组（`test:server:session`）。

### 插件化（P2）

- `src/server/plugins/`：headless 版 `UiCapabilities`（registerPanel 登记、addFrameSystem 接调度器、
  anchor/decorateSlot 无界面返回空）与 `PanelHost` 空实现；`enablePlugins(ids?)` 幂等启用并按分级跳过
  UI 类内置插件（hud-feedback / armor / tools / logs / multiplayer），权限裁剪沿用既有 deny 桩（不放宽）。
- 回归：`test/server-plugins.test.ts`（启用 / 幂等 / dispose 收敛 / 未授权抛错 / 启用后世界仍推进）。

### 尚未做（后续）

- 官方 Web 前端 adapter（把单文件客户端接到本会话协议）；存档读档（FileSaveProvider + CLI `--load`）；
  L2 网格档（MeshSnapshot 流）；`state:emit` / `server:command` 插件权限与帧体 schema 文档。
- headless 下不建网格；`src/gfx` / `src/ui` / `src/audio` / DOM 版 `src/input` 仍只服务浏览器路径。

## [未发布] 光影重塑（天空 / 雾 / 昼夜 / 光照） - 2026-12-20

> 渲染氛围更新（定版时并入下一个迭代版号）：把散落在 `Sky.update` 里的调色常数收进**纯函数大气模型**（`src/gfx/atmosphere.ts`），
> 天空 / 雾 / 昼夜光比由同一份关键帧驱动；新增**月光方向光**、**夜间暖色方块光**与**太阳高度光比**。
> 第二轮观感修正修掉了天穹漏 sRGB 编码这个根因，并按「世界亮度要跟着太阳走」重排光比。
> 零新增方块 id / 纹理 tile / 存档字段。

### 根因修正：天穹输出漏了 sRGB 编码

- 天穹是裸 `ShaderMaterial`，不会自动走 `<colorspace_fragment>`；渲染器 `outputColorSpace = SRGB`，
  而天穹写出去的是线性值 → 天空比调色板**更暗更艳**，雾与地形（内置材质已编码）却是正常值，
  于是地平线出现一圈亮雾带和天空 / 地面的色差，黄昏 / 黎明被看成「整屏加滤镜」。
- 现在在 shader 末尾做 sRGB OETF 编码，并在**显示域**抖动；天空、雾、地形使用同一套颜色。

### 天空与昼夜

- **关键帧调色**：以太阳高度角为自变量（不是 dayTime），在「深夜 → 蓝调 → 玫瑰 → 金橙 → 白天」之间用 smoothstep 插值；
  **黎明偏粉、黄昏偏橙**（`dawnWeight` 余弦权重，回绕连续）。
- **白天新基线**：编码修正后旧常量在屏幕上会发白，白天两帧下沉到 `0x4f93ff / 0xb7d4ff`（比旧值深一档）。
- **天穹混合曲线**：`pow(t, 0.68)` 抬高天顶色权重，视平线以上 30° 不再被地平线色糊成一片白。
- **夜间压深**：天顶 / 地平线 `0x070c22 / 0x131c38`，夜空是深蓝而不是纯黑，星点与剪影都更清楚。
- **太阳染色**：地平线附近 `0xff9a5c`，正午回到 `0xfff2c0`，深空回到近白（避免给夜间方块光染橙）。

### 光照

- **太阳高度光比**：`sunHeightFactor(elev) = smoothstep(-0.02, 0.4, elev)`，直射光 `0.10 + 0.98 × sunHeight`。
  改造前只看 `daylight`，太阳贴着地平线时仍是正午亮度，天空变色而地面不变——这是「贴滤镜」感的主要来源；
  现在黄昏 / 黎明的世界会真的暗下来。
- **区块天空光**：`skyLightBase` 跟天穹亮度走、只对低太阳做温和惩罚（`0.45 + 0.55 × sunHeight`），
  避免黎明把没有方向光的区块压成一团死黑剪影。
- **半球光取天顶与地平线的混色**：晨昏的阴影染上暖色天光，不再是冷色天顶造成的黑剪影。
- **月光**：与太阳反向的冷色方向光（`0x9db9ff`），太阳贴近地平线时淡入，深夜满强度 0.36；太阳方向光退到 0.10 底噪。
- **方块光暖调**：夜里乘 `(1.10, 0.97, 0.82)` 暖色、白天回到中性（复用既有 `uDaylight`，零新增 uniform）。

### 云与雾

- **云层跟随太阳高度染色**：低太阳时偏暖奶油色、夜里向月光冷色靠拢并压暗、透明度随光下降。
  改造前云只看 `daylight`，黄昏仍是刺眼纯白，像剪纸贴在橙色天上；夜里则是比天空亮的灰块。
- **能见度模型**：远雾跟渲染距离，降水按形态压短（雪 > 雨 > 雷暴附加）、高海拔拉长，入水切近距蓝雾；
  雾色取地平线色，编码修正后与天穹完全同色。

### 对照路径与实验

- `?atmos=legacy`（或 `sky.refined = false`）回到改造前的调色 / 光照 / 雾距曲线，供受控实验同页翻转。
- 新增 `test/experiment-atmosphere.mjs`（`npm run test:experiment-atmosphere`，不挂 `verify`）：
  四个时刻 × legacy/refined ABBA 同页对照，19/19 闸门通过，噪声底 0，
  信号 MAD：正午 2.26 / 黎明 13.83 / 黄昏 15.92 / 深夜 4.01。
- 新增 `test/atmosphere.test.ts`（30 项）：关键帧白天基线、夜间压深、黎明黄昏分色、扫描无硬跳、太阳染色、
  星空门控、降水雾、雾区间、太阳高度光比、区块天空光、昼夜光比与月光、海拔归一。
- 视觉回归扩到 38 项：新增「大气模型为 refined 路径 / 黄昏地平线显著暖于正午 / 夜间月光接替日照 / 夜间雾色压暗」。

### 兼容性

- 存档格式不变（0 新增字段）；方块 id 与图集不变；`Sky` 对外字段保持兼容，`visualState()` 只追加只读字段。
- 诊断的天气因子反推改为读 `sky.sunIntensityBase` / `sky.lightBase`，两套光照通道仍共用同一个 `weatherFactor`。

### 验证

- `npx vitest run`：136 文件 / 1092 项全绿。
- 浏览器实景：`test:visual` 38/38、`test:smoke` 142/142 全绿（Xvfb + 软件 WebGL）。
- 受控实验 19/19 闸门通过（场景一致 · 噪声底 · 信号 · 模型状态）。

## [未发布] 光线追踪太阳阴影（高度场 ray march） - 2026-12-20

> 渲染更新：在 **WebGL / 体素世界** 的既有技术栈下加了一层「光线追踪阴影」。
> 零新增方块 id / 纹理 tile / 存档字段；零额外渲染 pass、零 depth 依赖；`?rt=off` 逐像素回到无投影阴影的旧观感。

### 技术取舍：为什么是「高度场光线追踪」

| 方案                         | 可行性（现有 WebGL2 + 流式区块）                                                                                                      | 结论     |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 全路径追踪 / 逐像素光线求交  | 无硬件 RT；流式区块数据在 CPU，逐帧上传 BVH 不现实，SPP 个位数 → 硬边阴影全是噪点                                                     | 否决     |
| 屏幕空间阴影（SSR / SSAO）   | 需要深度纹理；`gfx/postFx.ts` 的 EffectComposer（RenderPass → Bloom → OutputPass → Grade）不产出 depth，要重做整条后处理链            | 否决     |
| Shadow Map（方向光投影）     | 需要额外 depth pass + 光空间贴图 + 级联，等于给渲染管线加一整个子系统，且体素世界硬边仍然锯齿                                         | 否决     |
| **高度场 ray march（选中）** | 体素地表本质 2.5D：一列只有一个「顶面高度」决定它上方是否被遮挡。CPU 烘一张 160×160 的 8 位高度图，shader 里沿太阳方向做 6 步几何步进 | **采用** |

### 实现

- 新增 `src/world/sunShadows.ts`：`SunShadowField`（`THREE.DataTexture`，`RedFormat` + `UnsignedByteType`，1 texel = 1 格、覆盖玩家周围 160×160 格）
  - 纯函数 `columnTop` / `sunShadowOccupancy` / `sunShadowStrength`（与 GLSL 逐行对应，可 Node 侧断言）。
- `ChunkManager.updateSunShadows(px, pz)`：按驻留区块把「每列最高遮挡方块的顶面」写进高度图；
  **液体与十字面植物不投影**（否则水下 / 熔岩上方整体压暗）。只改 uniform 内容，不触发任何重网格化。
- 区块 shader（`injectLight`）：沿太阳方向几何步进（2 → 2×1.7⁵ ≈ 28 格，近密远疏），
  命中地形高度即判遮蔽；**只压暗天空光分量**（方块光 / 火把在阴影里照常发亮），
  并**褪掉太阳染色**（`mix(skyTint × uSunTint, skyTint, occ)`）——日落时受光偏暖、背光偏冷，色相分离才不像「脏」。
- 更新节奏：`bootstrap/session.ts` 按 **1 秒 / 玩家移动 8 格** 节流重建；强度按太阳高度角 `smoothstep(0.14, 0.42, elev)`
  与昼夜亮度双重淡入（夜间 / 地下自动退化为 1）。
- 开关：`?rt=off` 关闭（shader 不注入任何阴影指令）、`?rt=on` 强制开启；
  `auto` 档在**移动端与软件光栅器**（SwiftShader / llvmpipe）上自动关闭 ——
  它是填充率型效果，软件渲染下会把帧预算拖到影响时序敏感的实景用例，真实 GPU 无此问题。

### 验证与量化

- 新增 `test/sun-shadows.test.ts`（20 项）：列顶面扫描（空 section 跳过 / 水不投影 / 顶层夹取）、
  高度场居中与裁剪、跨区块接缝、阴影几何（墙后成影 / 墙顶无遮挡 / 站位自阴影为 0 / 半影比例）、昼夜与高度门控、填图成本守卫。
- 高度场重建（21248 列）：**1.5~2.3ms**（min-of-5，Node 侧守卫阈值 15ms）。
- 同页 ABBA（1280×760、软件 WebGL）：噪声底 MAD **0.000**；信号 MAD 正午 1.17 / 下午 1.59 / 日落 3.93，
  整帧平均亮度变化 −1.2 ~ −4.8（受影响像素为 −32% 天空光，被大面积天空稀释）。
- 实景回归：`test:smoke` 142/142（软件光栅器走 auto 关档）、`test:visual` 38/38、`npx vitest run` 144 文件 / 1168 项全绿（含 1.6.10-beta.2 主线既有用例）。
## [1.6.10-beta.2] 动态海洋 · 基础体验 · 联机 QoS · 文档重构（本轮最终版） - 2026-12-20

> 里程碑集成版：把 1.6.10-alpha.2 之后并行推进的五条线合并进主线——联机 MP-NG（#115）、
> 基础体验还原工程第二轮（#116）、文档体系重构与 Agent 规则集（#118）、世界热访问性能优化（#119）、
> 动态海洋与更真实的岛屿（#120）。
> 最终账本：内置方块 **341** 种、最大 id **377**、mod 分配器起点 **378**（容量 **65158**）、
> 群系 **39**（含环礁 `atoll`）、图集内置 **502** tile / 合计 **538**（含插件植物 36）、
> `RELEASE` 仍为 `v1`。

### 内容更新：联机 MP-NG（QoS 双通道 + AOI 兴趣域 + 多访客握手闭环）

- **出站通道 QoS 双轨**：可靠通道（编辑 / 控制 / 补发，有序）+ 实时通道 `live`（位置帧 / 实体位移，无序、`maxRetransmits: 0`）。
  按消息类别路由（`critical` / `resync` → 可靠，`position` / `entity` → `live`），实时拥塞只丢最新低价值帧、**不退回可靠通道**，
  避免位置流把编辑流一起堵住。
- **出站预算与背压**：per-peer 出站预算（1s / 64KiB）+ `bufferedAmount` 水位；可靠通道背压不丢帧，
  通道未开通时进本地队列（FIFO、溢出丢最旧、`requeue` 保序）。
- **AOI 兴趣域**：默认半径 64（可配），位置帧与实体位移按收件人水平距离裁剪；生成 / 移除保持全局可见，
  收件人位置未知（`null`）时不裁剪。
- **多访客握手闭环**：修掉既有握手死锁——访客 `joinRoom` 先举手（空占位带 tag），宿主建命名 PC；
  首个命名 peer 建立时预建的 `DEFAULT_PEER` 通道退役；访客只接受发给本端 tag 的信令。
  ICE 候选早于远端描述时缓存、描述就位后补投；重复投递的 `offer` / `answer` 幂等短路；
  `kick` / 掉线清理 produced 桶，非本端信令忽略并计数。
- 主动方按 `[live, edits]` 顺序创建数据通道，兼容旧 polite 端 attach 契约；不支持 `sendOn` 的传输实现
  按既有约定**退回可靠通道**（`NetChannel` 契约），新旧端仍可互通。

### 性能：光照初始化的列内计算搬进生成 Worker

- 新增 `src/world/lightColumn.ts`（纯函数 `initColumnLight`）：天空光列、列内影子边界种子、方块光种子；
  主线程与生成 Worker 共用同一份实现，数值不会走偏。
- 生成 Worker 生成完地形后**就地**算列内光照，`sky` / `block` / 两个种子数组随 `genResult` 零拷贝转移回传；
  `LightEngine.initChunk(chunk, pre?)` 有预计算就直接装填，主线程只保留跨块三步
  （本块四条边天空光种子、高层边界种子、邻块边界种子、BFS + flush）。
- 存在玩家编辑差分或 `worldgen:column` 扩展点改写时整段放弃预计算、退回主线程重算
  （列内容变了，预计算必然失效）；预计算命中率随编辑密度下降，属正确性优先的取舍。
- `Chunk` 新增只读列视图 `blockColumn()` 与 `loadLight(preserve)`；`ChunkManager.genConfig` 携带光照表
  （与 `LightEngine` 同一构建函数产出、`invalidateConfig` 后重建），新增诊断计数 `preLightColumnCount`。
- 主线程 **0.692 → 0.289 ms/列（−58.2%，38 列冷启动 −15.3 ms）**；Worker 侧新增 0.365 ms/列，
  消息多转移 128KB/列但为零拷贝；与「整列直供」方案相比不引入 Worker 侧列缓存、不放大拷贝量。
- **世界热访问优化**：`stageColumns` 洞穴双判据短路（阈值 ≥1 时跳过对应噪声求值，第一判据命中后短路第二噪声求值，
  噪声输出 ∈ [-1, 1]，结果逐位一致）；`initColumnLight` 天空光列改为 y 外层连续访问、列状态放 256 项小数组，
  避免按列跨步 256 反复换缓存行——16 区块冷启动 **1.37×** / 热路径 **1.56×**
  （见 `docs/experience/performance-optimizations.md` §11）。
- 光照**逐格等价**：预计算路径与主线程路径差异 0 格，画面无变化（视觉回归 34/34）。

### 内容更新：基础体验还原工程 第二轮（经验与等级 / 箱子储物 / 钓鱼）

延续第一轮「原版体验还原工程」（床 / 农作物 / 刷怪亮度 / 掉落物 / 堆肥 / 烹饪），本轮补齐三项基础生存体验：

- **经验与等级系统**（新增 `src/player/experience.ts`）：对齐原版分段经验曲线（0~15 级 `2L+7`、16~30 级 `5L-38`、31 级以上 `9L-158`，上限 1000 级）。总经验 `xp` 是唯一真源，等级 / 进度条实时派生；HUD 经验条接入 `setExperience`。矿石按原版给经验（煤 / 铜 / 孔雀石 / 锡 1、铁 / 青金石 / 银 / 紫水晶 2、金 / 红石 3、钻石 / 绿宝石 4），玩家击杀生物按敌对性结算（僵尸 / 骷髅 / 苦力怕 / 蜘蛛 / 蝎子 5、雪豹 / 金雕 8、秃鹫 / 野牛 / 鹿 2、被动 1、村民 / 商人 0）；创造模式与死亡状态不入账。新增事件 `experience:change`，升级时播放音效 / toast / 绿色粒子。`entity:dead` 载荷追加 `byPlayer` 归属标记，弓 / 雪球等投射物击杀同样结算。
- **箱子储物**（新增方块 `chest`，id 377；`src/player/chest.ts` + `src/ui/chest.ts`）：27 格方块实体，单格堆叠 64，右键打开储物面板（背包点击存入、点击箱格整叠取回）；破坏箱子掉落全部内容；合成配方 8 木板围一圈（3×3 工作台）。状态经存档 `chests` 字段持久化，载档按存档差分过滤、注册完成后对未注册材料降级清空；新增事件 `chest:open` / `chest:close`。与动态海洋的 id 冲突消解：箱子由 365 顺延至 **377**（海洋方块占 365~376）。
- **钓鱼竿**（新增物品 `fishing_rod`；`src/player/fishing.ts`）：木棍 + 线合成（3×3 工作台）。右键对 16 格内水面抛竿，等待 2~6 秒咬钩（注入确定性 rng，不新增 `Math.random`），咬钩后 1.5 秒收竿窗口内再点收竿得鱼；等待期间再点提前拉回，窗口过期鱼跑掉。战利品表：鳕鱼 / 鲑鱼 / 皮革 / 木棍 / 铁锭 / 钻石，成功钓鱼 +2 经验；新增事件 `fishing:cast` / `fishing:bite` / `fishing:catch` 与咬钩 / 上钩 toast。

### 内容更新：动态海洋与更真实的岛屿

- **潮汐与波浪**：一天两次涨落（半日潮），叠加 8 游戏日的朔望月大潮；视觉潮差夹在 [-0.12, +0.5] 格，
  水面升降不越过方块顶面（避开历史上的蓝边 / 共面闪烁）。多频波浪跟随风场，近岸与礁盘上浪自然衰减。
- **洋流**：低频噪声 + 缓慢环流派生方向与强度（上限 0.35 格/秒），由 seed + 坐标 + 时间确定性推导，
  兼容行星世界回绕；游泳与水中掉落物只读叠加，不改存档。
- **泡沫与水下光影**：岸线白色泡沫带随时间脉动，风暴天密度放大；水下焦散与随深度变化的雾色，
  走 `qualityGovernor` 降级路径，`?perf=off` 可回退。
- **岛屿地貌**：火山岛 / 沙洲 / 环礁三类，带岛核、礁盘、沙滩、海蚀崖与环礁潟湖；
  剖面从岛心到外海单调下降到海床，岛的礁盘显式压过原有海沟深度场；跨区块做邻域扫描 + 裁剪，
  岛心过 `planet.wrapGrid`，出生点周围不生成岛。新增生成器版本 `classic-v3-islands` 做单一分流，旧档地形逐位不变。
- **方块与生态**：新增湿沙 / 潮池 / 藤壶岩 / 贻贝床等 12 个方块（id **365~376**，末位追加，旧存档 `edits` 差分保持有效），
  新增被动实体海鸥 `seagull`，岸边新增灯塔与木栈桥结构；群系 38 → **39**（新增环礁 `atoll`）；
  既有方块 id / tile 索引 / 群系谓词顺序一律不动。

### 文档体系重构与 Agent 规则集

### 文档重构

- **README 拆分**：79KB / 753 行的 README 拆成精简入口（194 行）+ `docs/features/` 八篇分册；
  英文版 README 同步重写（此前 170 行且与中文版脱节，停留在 1.6.0-beta.5 的事实）。
- **AGENTS.md 瘦身**：41KB → 14KB。删除 40 行测试命令表（唯一真源改为
  `scripts/test-suites.mjs`，由 `npm run verify:list` 打印）与十余段版本流水账，
  改为「命令 + 目录地图 + 数据地图 + 规则索引」。
- **消除事实重复**：群系计数、方块 id 段、测试矩阵原本在 README / AGENTS / TESTING /
  ARCHITECTURE 四处各写一份且已有漂移，现按「单一真源」归位到 AGENTS.md 的数据地图、
  `docs/TESTING.md` 与 `docs/features/`；`docs/TESTING.md` 里与 CHANGELOG 重复的
  版本流水账整段移除。
- **目录重组**：`docs/agents/` 与 `docs/agent/` 两套近似目录合并为 `docs/agent/`；
  `docs/superpowers/{plans,specs}` → `docs/{plans,specs}`；
  `docs/archive/superpowers/` → `docs/archive/{plans,specs}`；根目录 `AUDIT_REPORT.md`
  → `docs/archive/audits/`；根目录 `tasks/` → `docs/archive/plans/`；
  已完成的一次性计划（技术整肃 / 地脉苏醒调度 / 村民与村庄调度）移入归档区并标注取代关系。
- **文档纪律入规**：新增 DOC-001~DOC-011 共 11 条文档规则（分层 / 单一真源 / 索引完备 /
  事实随代码 / 链接可达 / 机械校验 / 体量预算 / 归档标注 / 条文与背景分离 / 术语一致 /
  过期内容显式标注）。

### Agent 规则集（新增）

- 新增 `docs/agent/rules/`：8 个主题分册、**81 条规则**、稳定 ID
  （WF / ARC / DATA / TST / DOC / GIT / AGT / EXP）、机器可读清单 `rules.json`。
- 覆盖此前散落在 AGENTS.md 与 RUNBOOK.md 的硬规则，并补齐三条此前没有明文的主题：
  **文档纪律（DOC）**、**Agent 行为守则（AGT）**、**受控实验与性能（EXP）**。
- 新增 `scripts/check-agent-rules.mjs`：校验规则 ID 唯一性与格式、级别合法性、正文非空、
  `rules.json` 未过期、索引覆盖全部规则、交叉引用锚点可解析、入口文档指向规则集——
  共 **542 项**机械检查。
- 新增 `npm run check:rules` / `npm run check:rules:write`，并接入 `verify` /
  `verify:node` 链与 CI 阶段 1。

### 门禁增强

- `scripts/check-docs.mjs` 从 **69 项扩到 133 项**：新增**活文档索引完备性**、
  **文档相对链接可达**、**入口文档体量预算**、**根目录卫生**四类守卫。
  同一套守卫在本次重构中当场抓出并修掉了：迁移导致的 6 处断链、
  9 处指向已删除测试脚本的引用、2 处过期方块计数。
- 修复既有漂移：失效测试脚本名（`test/*-check.cjs` → `test/*.test.ts`）、
  `docs/experience/blocks-atlas.md` 的过期 id 上限、RUNBOOK 的过期方块总数。

### 不变的部分

- **零源码改动**：`src/` 与 `test/` 未修改，运行时行为不变。
- **零版本推进**：`VERSION`（1.6.10-alpha.1）与 `RELEASE`（v1）未变——普通文档 PR 不动版本号。

### 最终账本与兼容性

- **存档**：新增可选字段 `survival.xp`（旧档缺省 0）、`chests`（旧档缺省无箱子）；旧档照常加载，`validateSave` 仅做形状校验。
- **方块 id**：内置方块 **341** 种（1..377），最大 id **377**，mod 分配器 `MOD_BLOCK_ID_START = 378`、容量 **65158**；
  新增方块段为动态海洋 **365~376** 与基础体验还原 **377**（箱子）。
- **图集**：内置 painter **502**（含动态海洋 12、基础体验 3）+ 插件 36 = **538**（`ATLAS_USED_TILES_BASELINE`）。
- **群系**：**39** 个（含环礁 `atoll`）。
- **协议 / 版本**：`PROTOCOL_VERSION` 仍为 9，`PLUGIN_API_VERSION` 仍 2.1.0，`RELEASE` 仍 `v1`；
  版本号推进到 **1.6.10-beta.2**（本轮最终版；`src/core/version.ts` / `package.json` / `README.md` 三处同步，`RELEASE` 仍 `v1`）。
- **验证**：`npm run verify` / `verify:node` 全链绿；新增 `test:experience` / `test:chest` / `test:fishing` /
  `test:tide` / `test:current` / `test:islands` / `test:multiplayer-channel-qos` / `test:multiplayer-aoi` /
  `test:multiplayer-room` 等回归套件，已登记 `scripts/test-suites.mjs`、`package.json` 与 CI 阶段。

## [1.6.10-alpha.1] 心智觉醒（实体 AI 全面升级） - 2026-12-18

### 内容更新：实体 AI 全面升级

把 `src/ai/` 从「能跑通的行为树骨架」升级为**有感知、有记忆、有寻路、有目标、有难度**的实体智能层。

- **感知层 v2**：FOV 扇形（水平 120° / 垂直 90°，无朝向信息时不限制）、**DDA 体素步进遮挡**（替换旧 0.5 步长线性采样，薄墙不再漏检）、听觉声源总线、邻近实体注入、危险评估（液体 / 危险方块 / 露天 / 黑暗 / 坠落风险）。感知对象不再每 tick 重建，快照就地复用（零分配）。
- **记忆层**（新增 `src/ai/memory.ts`）：威胁 / 兴趣点 / 受击三类记忆，带 TTL 与置信度线性衰减——**看得见会追，看不见会搜，记忆过期会放弃**。记忆不入存档（沿用「黑板读档重置」约定）。
- **寻路与运动**（新增 `src/ai/pathfind.ts` / `src/ai/locomotion.ts`）：A\*（8 邻域 + 跨 1 格高差 + 展开上限 512）、路径平滑、跳跃意图（`jumpRequested`，实体层新增消费）、卡住检测 → 重规划、群体避让。
- **目标层**（新增 `src/ai/goals.ts`）：效用打分（战斗 / 避险 / 躲阴凉 / 搜索 / 觅食 / 回家 / 休憩 / 社交 / 游荡）+ 迟滞防抖（新目标分需超当前 1.15×）。
- **战斗升级**（新增 `src/ai/targeting.ts`）：目标选择权重（距离 / 血量 / 可见性）、攻击前摇（0.25s）与暴击、远程射箭与苦力怕引信沿用上游 PR #107 的实现（`ArrowManager` 箭矢系统，AI 只写意图）、白天寻阴凉、群体协同。
- **难度系统**：四档（和平 / 简单 / 普通 / 困难）——感知半径、听觉半径、伤害倍率、敌对数量上限、记忆时长、攻击冷却六项联动；设置页新增「难度」循环行；**普通档对齐升级前基线**（敌对上限 4、伤害 ×1）。
- **行为树 v2**：`schemaVersion: 2` 与 v1 双 schema 向后兼容（既有行为配置与潜在 mod 不破）；新增 `goalSelector` 复合节点与 16 个条件 / 动作节点；插件可经 `AIService.registerNode` 注册自定义节点。
- **行为配置统一到 JSON**：16 种生物行为（含秃鹫 / 蝎子 / 雪豹 / 金雕）此前散落在 TS 常量（`src/ai/behaviors.ts`），只有 4 个未被引用的 JSON 文件；现改为 `src/ai/behaviors/*.json` 单一真源（schemaVersion 2：`root` 保留 v1 行为树、`goals` 为并列的 v2 目标分组，编译成 goalSelector 且以 `root` 为 fallback），参数化行为（鱼按种类给速度）保留工厂函数。

### 修复（全部带回归断言）

| 编号 | 问题                                                           | 修复                                                           |
| ---- | -------------------------------------------------------------- | -------------------------------------------------------------- |
| P1   | 感知对象每 tick 重建（`conditions.ts` 三处 `new Perception`）  | 感知对象复用 + 快照就地填充                                    |
| P2   | `Perception` 实体列表恒空，`getNearby()` 永远返回空            | 邻近实体按节流频率注入感知层                                   |
| P3   | 逃跑动作只返回状态、不产出移动意图（有 AI 组件时生物原地不动） | 逃跑写移动意图，实体层消费                                     |
| P4   | 每帧重掷同一个随机数（`mulberry32` 每 tick 重建只取首值）      | 每实体每 label 一条持久随机流                                  |
| P5   | AI 预算超支＝当帧丢弃后续实体                                  | 优先级调度（敌对 → 被动 → 环境）+ 断点续跑                     |
| P6   | 直线追击，遇墙即卡死                                           | A\* 绕障 + 跨格跳跃 + 卡住重规划                               |
| P7   | 视觉无 FOV、无记忆，薄墙漏检                                   | FOV 扇形 + DDA 遮挡 + 威胁记忆                                 |
| P8   | 敌对生物隔 26 格隔墙锁定玩家                                   | 需视线 + 记忆搜索最后已知位置（与上游 PR #107 的目标记忆互补） |
| P9   | 骷髅用近战行为                                                 | 远程射箭 + 保持距离（已由上游 PR #107 覆盖，本批保留其实现）   |
| P10  | 白天敌对生物仍贴脸（原地燃烧）                                 | 白天寻阴凉 + 灼伤优先避险                                      |
| P11  | 没有难度概念                                                   | 四档难度数值中心 + 设置项                                      |
| P12  | 记忆无过期机制                                                 | TTL + 置信度衰减                                               |

### 兼容性

- **存档格式不变**（0 新增字段）：难度走全局设置（localStorage）并同步进存档 `settings`。
- **0 新增方块 id、0 新增纹理 tile、0 新增运行时依赖**；内置方块仍 328 种（最大 id 364），mod 分配器起点仍 365。
- 行为树 v1 JSON 继续可编译，既有行为配置与潜在 mod 不破。
- 实体层只**新增**消费 `jumpRequested` 与 `wantCrit` 两个黑板字段，既有黑板字段语义不变；
  远程箭矢沿用上游 PR #107 的 `entity:shoot` 事件通道（不再新增 `shootRequest` 字段）。
- `src/` 下新增 16 份行为 JSON：`resolveJsonModule` 会把它们带进 TS 程序，存储访问器守卫（`test/storage-access.test.ts`）的「扫描面自检」口径同步纳入 `.json`，守卫本身判定逻辑不变。
- v1 行为树（`root`）逐字保留上游 16 种生物的既有配置：未接目标层时行为与升级前完全一致，接上目标层后按 `goals` 分组切换；上游 `tropic` / `wasteland` / `ocean` / `continent` 断言保持绿。
- 既有 `test/ai.test.ts` 47 项断言语义保持不变。

### 与上游 PR #107 的关系

- 上游 PR #107（暗处刷怪 + 敌对 AI 升级）已先行实现目标记忆、骷髅远程射箭、绕障与苦力怕引信；
  本批在其之上补齐**感知 v2（FOV + DDA）**、**通用记忆层**、**A\* 寻路**、**目标效用层**、
  **四档难度**、**行为树 v2** 与**行为配置 JSON 单一真源**，两者不重复造轮子。

### 验证

- 新增 8 组测试：`test/ai-perception` / `ai-memory` / `ai-pathfind` / `ai-goals` / `ai-combat` / `ai-tree-v2` / `ai-service` / `ai-difficulty`，另加 `test/ai-perf` 帧预算守卫（60 实体同屏单帧 ≤ 10ms，min-of-5）。
- `npm run verify` 全链通过；`npm run check:ci` 绿（新增套件已进 verify / verify:node / 清单 / CI 阶段四处）。

## [1.6.9-alpha.3] 村民职业与工作站 - 2026-12-19

> 内容更新：给 1.6.3 的村庄装上「职业 + 工作站」骨架——6 个工作站方块 + 6 种职业，
> 村民按村内工作站获得职业，报价按职业分化；附带职业外观、在岗动作、工作站环境粒子
> 与交易面板职业徽标。内置方块 **322 → 328**（新增 6，id **359~364** 末位追加，旧存档 `edits` 差分保持有效），
> 最大 id **358 → 364**；mod 分配器起点顺延到 **365**（容量 **65171**）。

### 职业与工作站

- **6 个工作站方块**：农具台（359）/ 铁砧（360）/ 晒鱼架（361）/ 熏肉炉（362）/ 讲台（363）/ 制图台（364），
  圆石基座 + 职业方块，由村庄布局确定性摆放（每村 3~4 个）；铁砧与熏肉炉带炉火余温的自发光（13 / 12）。
- **工作站可自制**：6 个工作站都进了 `CRAFTING_RECIPES`——农具台（2 木板 + 2 木棍 + 铁锭）、铁砧（3 铁锭 + 4 圆石，有序 3×3）、
  晒鱼架（3 木棍 + 2 线）、熏肉炉（熔炉 + 煤 + 任意原木，2×2 个人格可做）、讲台（3 木板 + 皮革 + 羽毛）、
  制图台（2 木板 + 皮革 + 墨囊 + 羽毛）。
- **6 种职业**：农夫 / 铁匠 / 渔夫 / 屠夫 / 图书管理员 / 制图师。村民按村内序号取模绑定工作站职业；
  职业由布局派生，**不入存档**，重进世界与联机两端结论一致；无工作站的旧村回退 1.6.3 默认口径。
- **报价分化**：新增 12 条职业专属报价（每职业 2 条），只对绑定该职业的村民可见；
  未指定职业的村民只看通用池（1.6.3 的 17 条通用报价不变）。口径修正：此前未指定职业会拿到整张表。

### 视觉

- **职业外观**：袍色 / 胸扣色与配件（草帽 / 围裙 / 斗笠 / 头巾 / 眼镜与书 / 背囊）按职业派生；
  材质按颜色走共享缓存，不按实例克隆（6 职业材质总量有上界）。
- **在岗动作**：村民靠近自己的工作站（≤ 2.4 格）且未受惊时播放工作动作，离开后恢复；只影响表现，不改移动。
- **工作站环境粒子**：在岗时按职业色在工作站上方低频冒一簇（每 0.9s、每簇 4 粒），
  受设置项「粒子效果」与「村庄内容」双重门控，关闭时不产生任何粒子。
- **交易面板**：标题显示职业 + 职业徽标，报价按「出售 / 购买 / 以物易物」分组；付不起的条目仍置灰可点，结算语义不变。

### 工程与验证

- 图集 +19 tile（6 顶面 + 6 侧面 + 1 共用底面 + 6 职业徽标），内置 468 → 487，基线 504 → 523。
- 新增 `test:profession`（16 项，含工作站合成配方）挂入 verify / verify:node / `scripts/test-suites.mjs`（gameplay 组）/ CI 阶段 6。
- `test:ids` / `test:terrain-system` / `test:bronze-age` / `test:farmers-delight` / `test:painting` 等账本同步 328 / 364 / 365；`check:docs` 新增 359~364 id 段守卫。
- 验证：typecheck 0 error；`test:profession` / `test:village` / `test:villager` / `test:trade` / `test:trader` /
  `test:structure` / `test:ids` / `test:terrain-system` / `test:bronze-age` / `test:entity-model-share` 全绿。
  版本推进至 `1.6.9-alpha.3`，`RELEASE` 保持 `v1`。

## [1.6.9-alpha.2] 绘画台与画 - 2026-12-19

> 内容更新：新增绘画台（`painting_table`，id **358**，末位追加）与 16×16 像素画——
> 手持画布 / 画在绘画台上绘画，提交的像素画作为物品入包，手持画右键墙面挂出、左键取下，
> 支撑方块被破坏时掉落；内置方块 **321 → 322**，最大 id **357 → 358**，mod 分配器起点顺延到 **359**（容量 **65177**）。

### 绘画台与画

- **画板**：16 色调色板 + 铅笔 / 填充 / 橡皮 / 清空 / 撤销 / 重做 / 网格；脏矩形 + rAF 合并重绘。
- **挂画 / 取下**：手持画右键竖直墙面挂到墙前空气格；左键或触屏轻点直接取下；
  画占着的空气格不能放置方块；支撑方块被破坏（挖掘 / 爆炸统一走 `block:break`）时画掉落。
- **性能**：所有挂墙画合成单个 Mesh / 单次 draw call，缓冲预分配、事件驱动重建、
  光照 0.5 秒节流；动态图集 256×256 仅画作提交时上传；图标按像素版本缓存。
- **配方**：绘画台 = 3 木板 + 2 木棍（3×3）；画布 = 3 白色羊毛 + 2 木棍 → 2 张（3×3）。

### 工程与验证

- 新增 `src/world/paintings.ts`（纯逻辑画仓库 / 像素算子 / RLE 存档）、`src/gfx/paintingRenderer.ts`、
  `src/gfx/paintingIcons.ts`、`src/ui/paintingTable.ts`。
- 存档新增可选字段 `paintings`（RLE 编码，旧档缺省即无画）；`SaveData` 校验拦截坏条目。
- 新增 `painting:open` / `painting:place` / `painting:remove` / `painting:commit` 四个事件。
- 新增 `test:painting`（13 项）挂入 `verify`、`verify:node` 与 CI 阶段 6；
  `test:ids` / `test:terrain-system` / `test:bronze-age` / `test:farmers-delight` 等账本同步到 322 / 358；
  图集基线更新为 504（内置 468 + 插件植物 36）。

## [1.6.9-alpha.1] 农夫乐事 - 2026-12-14

> 内容更新：把「种地」从只有小麦扩成一条完整的厨房链——沃土、四种蔬菜（番茄 / 卷心菜 / 洋葱 / 玉米）
> 三阶段作物，砧板切配，灶台 + 汤锅烹饪出九道菜。内置方块 **296 → 312**（新增 16，id 333~348 末位追加，
> 旧存档 `edits` 差分保持有效），最大 id 332 → 348；mod 分配器起点顺延到 349（容量 65187）。

### 种植

- **沃土**：泥土 + 肥料（2×2 无序）合成，作物种在上面生长概率翻倍（0.22 → 0.44）。
- **四种蔬菜**：番茄 / 卷心菜 / 洋葱 / 玉米各三个生长阶段（十字面，stage0 → stage1 → stage2），
  光照 ≥9 才生长；未成熟只掉种子，成熟掉食材 + 2 份种子。种子物品右键种在实心方块上。
- **野外来源**：草丛额外掉落四种蔬菜种子（各 6%），保证新玩家也能凑齐第一块菜地。
- **能量与采收**：12 个作物阶段登记为 `crop` 特性，成熟阶段蓄能后可额外采收一份食材。

### 厨房

- **砧板**：手持食材右键切配（番茄 → 番茄丁、卷心菜 → 卷心菜丝、洋葱 → 洋葱丝、玉米 → 玉米粒、
  大蒜 → 蒜末）；空手 / 不可切 / 产出堆满 999 分别给出不同结果，先查满再扣料。
- **灶台 + 汤锅**：汤锅最多容纳 6 份材料，正下方是灶台或营火才受热，8 秒出一道菜；
  产出槽堆满或堆着别的菜时暂停，未受热保留进度。
- **九道菜**：番茄汤 / 洋葱煎蛋 / 番茄炒蛋 / 蒜蓉卷心菜 / 玉米浓汤 / 卷心菜卷 / 玉米粥 / 农家炖菜 / 农夫盛宴
  （最高 12 饥饿 / 7.2 饱和）。匹配与合成同一口径——**材料多重集严格相等**才出菜，
  多一份不相干材料就不成菜；空手可取回最后放入的一份作为兜底。
- **挖锅掉落**：汤锅被挖掉 / 炸掉时，材料与产出全部掉出，不会凭空吞掉一锅菜。

### 工程与验证

- 新增 `src/player/cooking.ts` 纯逻辑层（切配表 / 菜谱 / 严格匹配 / `CookingPots` 运行时 / 存档往返 /
  `filterPotSaves` / 交互纯函数），不依赖 three / DOM / World。
- 存档新增可选字段 `cookingPots`（`v: 1` + 每口锅的位置 / 材料 / 产出 / 进度），旧档缺省即无运行中的汤锅；
  载档判据读存档差分（与熔炉同口径），未注册材料在插件注册完成后由 `degradeUnknown` 降级。
- 新增 `kitchen:cut` / `kitchen:pot` / `kitchen:cooked` 三个事件；玩家右键砧板 / 汤锅一律交给宿主。
- 新增 `test:farmers-delight`（23 组）：方块与 id 账本 / 物品与数值 / 4 配方 / 切配边界 / 严格匹配 /
  汤锅运行时 / 存档校验与降级 / 作物链（含沃土翻倍实测统计）/ 图集 43 张 tile 像素核验，
  挂入 `verify`、`verify:node` 与 CI 阶段 6。
- `test:ids` / `test:terrain-system` 等账本同步到 312 / 348；图集基线更新为 480（内置 444 + 插件植物 36）。

## [1.6.8-alpha.1] 铜矿工艺与青铜时代 - 2026-12-12

> 大型内容更新：把「铜」从一种普通矿石扩展成一条完整的工艺链——铜的氧化 / 切制 / 涂蜡与铜制照明，
> 再用铜锡合金打开「青铜时代」：青铜工具、青铜盔甲、青铜建材、孔雀石矿脉与可探索的青铜遗迹。
> 内置方块 **278 → 296**（新增 18，id 315~332 末位追加，旧存档 `edits` 差分保持有效），
> 最大 id 306 → 332；mod 分配器起点顺延到 333（容量 65203）。

### 铜的氧化与加工（铜矿工艺）

- **铜的氧化**：铜块 / 切制铜暴露在空气中会按随机刻逐步氧化，共四个阶段：
  铜块 → 斑驳铜块 → 锈蚀铜块 → 氧化铜块（切制铜同理）。被实心方块或水完全包住时不氧化；
  雨天氧化概率翻倍；每次推进发出 `copper:oxidize` 事件（`from` / `to` 方块名）。
- **涂蜡**：铜块 + 蜂巢可合成「涂蜡铜块」，四个氧化阶段各有对应涂蜡版本，涂蜡后停止氧化；
  涂蜡版本身带浅色蜡光纹理，与未涂蜡铜材一眼可分。
- **切制铜 / 錾制铜**：4 铜锭 → 4 切制铜块（2×2），2 切制铜块 → 1 錾制铜块；
  切制铜同样走四阶段氧化。
- **铜格栅**：带孔洞的半透明建材，4 切制铜块 → 4 铜格栅；孔洞由纹理 alpha + alphaTest 实现，不遮挡视线。
- **铜灯**：4 铜锭 + 1 萤石（3×3 工作台）合成，光照 15，铜工艺的照明成品。
- **孔雀石**：新增孔雀石矿石（id 332），绿色条带状铜伴生矿，中浅层矿脉生成，
  破坏后掉 2~3 粗铜，也可直接入炉炼成铜锭。

### 青铜时代

- **青铜合金**：2 铜锭 + 1 锡锭 → 2 青铜锭（2×2 个人合成格可做），铜锡比为 2:1，
  比逐件熔炼更省锡；青铜锭可压成青铜块，也可拆回 9 锭。
- **青铜装备**：新增青铜剑 / 镐 / 斧 / 锹 / 锄与青铜头盔 / 胸甲 / 护腿 / 靴子（共 9 件）。
  工具档位落在铁与钻石之间（挖掘 7、耐久 400），护甲点 17（铁 15、钻石 20 之间），
  采集等级与铁相同（黑曜石仍需钻石镐）。
- **青铜建材**：青铜块 / 切制青铜块 / 錾制青铜块，硬度 4（高于铜、低于铁）。
- **物品图标**：补齐青铜锭、9 件青铜装备与 4 件铜工具的图集贴图（此前这些装备会回退到首格纹理）。

### 世界与探索

- **孔雀石矿脉**：中浅层（y 8~44）与铜脉同层伴生，每个区块约 7 团，受 `oreRichness` 统一控制。
- **青铜遗迹**：新增地表结构「青铜遗迹」（第 11 种结构）——7×7 古铸造场残垣，
  石砖墙体、铜材地面、青铜块立柱，中央青铜祭坛上镶孔雀石，室内保留熔炉与工作台，
  铜灯照明；稀有生成（112 格网格约 18%），所有非海洋 / 海滩群系均可出现。
- **生成一致性**：结构模板、矿脉 salt 与放置规则全部进入确定性哈希，Worker 与主线程逐位一致。

### 工程与验证

- 新增 `src/world/copperAging.ts` 纯逻辑氧化规则（阶段表 / 涂蜡表 / 暴露判定 / 雨天概率），
  由 `Botany` 随机刻调度；新增 `copper:oxidize` 事件类型。
- 新增 `test:bronze-age`（29 项）：方块账本 / 装备档位 / 合成与熔炼 / 氧化规则 /
  孔雀石生成 / 青铜遗迹结构 / 装备端到端实证（真实 `EquipmentState` 穿戴、耐久
  扣减与 `equipment:broken` 事件、挖掘门槛、图集 tile 像素核验），挂入 `verify` 与 `verify:node`。
- `test:ids` 与 `test:terrain-system` 账本同步到 296 / 332；`test:structure` 扩为 11 种结构。
- 图集基线更新为 437（内置 401 + 插件植物 36）；`check:docs` 新增 315~332 与 333 起点守卫。

## [1.6.7-alpha.3] 焕然一新（视觉大更新 · 合并版） - 2026-12-12

全项目视觉效果的总体升级，并入既有「灵动视效」档交付（不另立第四档）；同时优化 3D 密度场
地形生成、现代化设置页。**不改世界模拟契约、方块 id、存档与联机**，画面效果默认仍为「关闭」，
`off` / `vanilla` 两档观感逐像素不变，密度模式三条契约与确定性保持。

- **灵动视效合并电影级增强**：原独立的 `cinematic`（焕然视效）档撤销，其内容整体并入 `vivid`。
  `CinematicPass`（链尾、sRGB 空间）由 `uIntensity` 门控，仅在 vivid 启用；单 pass 叠加 ACES 近似
  tonemap、阴影冷 / 高光暖分色、太阳径向体积光束（12 步亮度采样、昼夜天气门控）、径向色差、暗角与
  轻胶片颗粒。`vivid` 底座参数上调（辉光 1.35 / 对比 1.09），`?post=vivid` 直达增强画面。
- **天空 / 水面联动**：`Sky.cinematicBlend` 由 vivid 档平滑驱动天穹提饱和、暮光加艳、太阳光晕放大与
  双层星空提亮，为 0 时逐位回到原版天空；水面复用既有 `uVivid` 升级，不另立时钟。
- **3D 密度场地形优化**：洞穴由「阈值透镜空腔」改为「脊线场（1-|fbm|）连通隧道」并加厚地表结壳
  （陆地 3 / 海床 6 格）；岩檐厚度 `floor`→`round` 连续化；浮岛厚度与岛心强度正相关形成纺锤 / 倒锥
  轮廓。形态参数集中在 `DENSITY` 常量便于受控实验；`3d-experiments` 契约（可站顶面 / 头部两格留空 /
  悬挑存在 / 确定性）全绿。
- **设置页现代化**：新增分类导航（全部 / 常用 / 玩法 / 实验 / 开发者）+ 实时搜索框 + 分组标题点击折叠；
  过滤只切显示，不动任何选项行 DOM 引用与 `syncOptions` 逻辑；浏览器实测分类 / 搜索过滤正确、0 报错。
- **验证**：`test:post-fx-logic` 8 项（断言恰三档、无独立 cinematic、vivid 辉光 / 对比强于 vanilla）；
  `check:version` / `check:docs` / `check:tasks` / `test:options-preload` / `test:options-closure` /
  `3d-experiments` 全绿；像素级 `test:visual` 34/34。版本推进至 `1.6.7-alpha.3`，`RELEASE` 保持 `v1`。

## [1.6.7-alpha.2] 合并剩余 PR 并回退版本 - 2026-12-12

- 并入 PR #100（地形生成器版本显示、地形提速、Node 22 升级）、PR #102（联机插件化 v3：能力开放 / 协议 v5-v9 / 日志工具 / 性能与权限）、PR #101（集成 1.7.0 全量剩余分支，Supersedes #99，draft 保留）；
- 版本按「迭代版号不快进」回退到 `1.6.7-alpha.2` 轨道，RELEASE 保持 `v1`；
- 修复 `scripts/mod-schema.mjs` PERMISSIONS 镜像未随 multiplayer-v3 同步新增 5 项权限（ui:panel / ui:hud / loop:frame / net:transport / net:message），导致 `test/mods.test.ts` 白名单一致性失败，已补齐（13→18 项）；
- 修复 `src/services/plugins/PluginService.ts` setup 走 `base.batchAsync` 退回直接调用，兼容测试替身未暴露 batchAsync 的情况；
- 验证：typecheck 0 error；check:version 双轨一致；multiplayer/plugin/mods/generator/save 233/234 通过；全量 verify 需 GPU 环境。

## [1.6.7-alpha.1] 集成内容（剩余全部分支） - 2026-12-12

本次集成分支 `integrate/all-remaining-20261212` 逐提交接入 5 股工作（每个提交保留原作者与来源）：

- `feat/api-governance-perf`：`d3c9e38` `1403ec8` `fa0639e` `06b8e65` `99fa712`（API 治理 / 熔炉与脏队列性能 / 背包一键整理）
- `feat/mod-dispatch`：`e540fe5` `93fbcae`（数据 mod P2：`mods/*/mod.json` + 构建期生成 + CI 静态校验 + demo mod）
- `feat/continent-1.7.0`：`609b351` `ecec248`（大陆高地 / 生物 / 世界高度 256）
- `feat/planet-world-1.7.0`（PR #99）：`623a47d` `4f4edaf` `04ba967` `1f49df7` `cb5fbb4`（有限行星世界 / 双轴环游 / 纬度气候）
- `feat/83-cleanup` 的 `c4b06bf` 已在主线，cherry-pick 为空，跳过。

关键冲突决策：

- 公共文件一律以主线为底：主线方块 id 段（至 306）、插件段 307~314、mod 起点 315 全部保留；旧分支的版本号 / 文档表格不回写。
- `WORLD_HEIGHT` 80 → 256 连同存档、section、光照与联机坐标一起接入；群系真源 35 → 38，配套文档计数同步。
- 行星世界身份握手移植到主线多访客会话之上（HELLO / WELCOME 携带种子 + 尺寸，不一致只定向拒绝该访客）。
- 版本按「迭代版号不快进」回退到 `1.6.7-alpha.1` 轨道（`test:geology` 版本守卫），RELEASE 保持 `v1`。

### 大陆主题（集成中）

- 世界高度 80 → 256（16 个 16³ section），配套存档 / 光照 BFS / 网格快照 / 联机坐标边界同步收口。
- 稀有大陆板块与 3 个高地群系（高地 / 云峰 / 大陆森林）落地到 `BIOME_PROFILES`，方块 id 账本不变。
- 新增麋鹿 / 野牛 / 雪豹 / 金雕四种生物与 7 张追加在末尾的物品图标；野牛数值按草原体型 + 大陆生命 / 敌对合并，兼顾两套测试口径。
- 新增 `test:continent`（12 项）挂入 verify 与 CI 阶段 6。

### 行星式世界（集成中）

- **世界类型与尺寸**：创建世界可选择经典无限或行星模式；行星提供 13,440 / 26,880 / 53,760 格三档边长，尺寸随 v3 存档保存。旧档缺省为无限世界，经典地形噪声与固定种子哈希保持不变。
- **双轴环绕拓扑**：X/Z 均为有限周期，跨越边界不重置镜头或打断物理。方块、区块、编辑差分、植物与熔炉状态使用规范坐标；区块加载 / 卸载、网格最近副本、光照 BFS、边界 AO、爆炸、掉落、实体 AI 与村庄生成使用同一套环形距离。
- **闭合地形与结构**：大陆、丘陵、山脉、河流、温湿度、洞穴与密度场使用整数晶格周期噪声；树木、花丛、矿石、结构候选格和村庄按各自网格周期规范化，跨接缝的树冠、建筑与布局保持一致。
- **纬度气候与环游**：沿 Z 轴形成极地—温带—赤道—温带—极地的闭合温度梯度，与天气、寒冷、中暑及干燥系统共用 `columnInfo`。HUD 显示规范坐标、气候带和 16×16 扇区探索；完成纬线 / 经线环游时提示、播音效、发出事件并持久化。
- **存档 / 联机 / 插件**：新增可选 `world` 与 `journey` 存档字段；联机 HELLO / WELCOME 校验种子、类型与尺寸，不同世界停止编辑同步；`CraftAPI.world` 新增 `info / canonical / distance / latitude`，事件表新增 `planet:sector / planet:journey`。
- **无新增方块 id**：复用现有方块与结构色板，内置最大 id 仍为 280，mod 分配起点仍为 281。

### 验证

- 新增 `test:planet`（15 项，含 DOM 冒烟）与 `test:continent`（16 项）；挂入 verify / verify:node / CI。
- 本轮可执行局部门禁全部通过（typecheck、check:version、check:docs、test:permtable、test:planet、test:continent、test:multiplayer-session）；全量 `npm run verify` 需 GPU 环境执行。

## [Unreleased]

### 技术整肃（本计划）

- 新增 `docs/TECHNICAL-PURGE-PLAN.md`：技术整肃计划，按 P0~P4 分期清理死代码、未使用导入/参数、版本与测试口径漂移、孤儿测试脚本，收口 `check:docs` / `verify:check` / `verify:node` 门禁；整肃期不新增方块 id、不新增群系、不改存档字段、不改 `RELEASE`。
- `docs/README.md` 活文档索引登记 `TECHNICAL-PURGE-PLAN.md`。
- 测试层 `as any` / 未使用导入清理：8 个测试文件（atlas-equivalence / postFx-logic / services /
  plugin-v2 / planet / entity-model-share / smelting / terrain-system）改用具体类型或
  `unknown` 收窄、`let mobs: any` 收窄为 `EntityManager`、删除非法的局部变量
  `import type`，Biome 全量检查 444 文件 0 诊断；`npm run typecheck` 与 affected 测试全绿。

### 架构整理

- **地形声明拆分 + 严格未使用检查**：`src/world/generator.ts` 的纯声明与群系表
  （`BiomeId` / `BiomeProfile` / `BIOME_PROFILES` / `TerrainOptions` / `TERRAIN_STAGES` 等）
  拆到新模块 `src/world/terrainTypes.ts`，`generator.ts` 以 `export *` 再导出，
  既有 import 路径与 Worker 契约不变；`tsconfig.json` 的 `noUnusedLocals` /
  `noUnusedParameters` 由 `false` 收紧为 `true`，并清掉 20 处未使用的导入 / 参数 / 私有成员
  （含 `Entity.strike()` 这段从未被调用的死代码——苦力怕自爆逻辑随之失效，属既有问题，
  已在同期的缺陷修复 PR 中接回）。

### 修复

- **实体每帧推进两次（集成事故）**：`main.ts` 的 `gameplay` 调度项里，`aiService.update` /
  `entities.update` / 篮球拾取 / `maintainPopulation` 被写了两份（一份无门控、一份在
  `simulateWorldSystems` 内），宿主侧实体 AI 与物理每帧推进两次，移动速度与攻击冷却翻倍。
  删除无门控的那份，恢复「访客不本地推进、宿主每帧一次」；新增 `test/scheduler-wiring.test.ts`
  做结构断言（同一条调度项里 `aiService.update` 只能出现一次），防止再被复制。
- **苦力怕不会自爆**：两条攻击路径此前各自内联「伤害 + 前扑」，都漏掉 `explodeRadius` 分支，
  而唯一实现了自爆的 `strike()` 无人调用。两条路径改为共用 `strike()`（冷却判定也收进去），
  自爆后立即死亡进入掉落流程；新增 `test/entity-attack.test.ts`（10 项：自爆 / 普攻 / 冷却 /
  玩家已死）。
- **重置设置后地形生成线程数不生效**：`applyAllSettings`（启动、导入、重置共用）漏推
  `genThreads`，重置后需手动再改一次才生效。
- **「正确工具才掉落」无 UI 入口**：该设置一直只被 `tools` 插件实时读取，设置页却没有开关行，
  用户只能靠导入设置修改。视频页「游戏规则」补「正确工具才掉落」开关。

### 实验性特性

- **Rust 插件 V2**：在既有插件体系 V2 下新增 Rust→WASM 插件（宿主运行时不动，B 路线）。
  两个 crate 覆盖两种载体——`calc`（`wasm:module`，零 import 确定性矿脉场）与 `host`
  （`wasm:host`，订阅 `worldgen:column` 写银/锡/紫水晶矿脉）；工具链为 `rustc --target
  wasm32-unknown-unknown` + C ABI（不用 wasm-bindgen，保持多语言通用）。「用 WASM 注册
  服务」限定在编译层：`services/manifest.json` 静态声明服务，组装根按清单 provide 进容器，
  运行时不开放动态注册。复用 `settings.experimental` 开关整组启用/停用，启用失败容错回滚。
  产物 base64 随源码提交、CI 无需 Rust 工具链；设计见 `docs/RUST_PLUGIN_V2.md`，
  回归入口 `npm run test:plugin-rust-v2`。

### 视觉效果：后处理链与水面（流光，实验性，默认关闭）

- 后处理链三档：`off`（默认，直出，零额外开销）/ `vanilla`（微饱和对比）/ `vivid`（泛光 + 调色 + 暗角 + 入水扭曲，参数随昼夜天气联动）；URL `?post=off|vanilla|vivid` 供实验，`?water=legacy` 单独回退旧水面；关闭档完全绕过 composer。
- 水面观感升级：跟随 `vivid` 档启用；屏幕空间导数法线 + 双层正弦波纹、fresnel 加权天空反射、昼夜太阳色 pow140 波光、透明度随 fresnel 微调；`uVivid=0` 时与原实现逐像素一致。
- 分两段合入：底座 `feat/post-fx`、水面 `feat/water-vivid`（均基于最新 main）。

## [1.6.8-alpha.1] 生成器版本 · 地形提速 · Node 22 - 2026-12-11（预发布）

本次为维护更新，四位一体：地形生成器版本化、地形生成提速、Node 工具链升级与文档对齐。
不改任何地形算法的逐位输出，`gen-hash` / `terrain-system` 全绿。

### 地形生成器版本（抽象层 + 显示）

- **版本注册表**：新增 `src/world/generatorVersion.ts`——把每种地形组合登记为带版本号、
  可枚举、可扩展的生成器身份（`classic-v1` / `density-v1` / `flat-v1` 三个稳定版，
  另预留两个实验版）。这里是**身份 / 展示层**，不参与生成计算，逐位哈希不变。
  新增算法版本只需在注册表追加一项并声明其 `worldType` + `terrainMode`。
- **界面显示**：F3 调试面板新增「地形生成器：`名称 版本` [id]（族 …）」一行；
  「关于本项目」页新增「地形生成器」字段。两者都从注册表派生，不硬编码。
- **存档记录**：`SaveData` 新增可选 `generatorVersion` 字段，创建世界时写入；
  旧档无此字段时按 `worldType` + `terrainMode` 回推稳定版本（schema 快照同步更新），
  显式 id 非法或与世界选项冲突时以世界选项为准。校验失败按坏档处理。

### 性能：地形列缓存数值 key

- 生成器 `height()` / `base()` 的列缓存 key 由 `` `${x},${z}` `` 字符串改为无损数值打包
  （±2^21 范围，越界回退字符串），消除每列字符串分配带来的 GC 压力。
- 对照基准（同进程交替预热，8×8 区块 × 20 轮）：字符串 key ~62~64 ms/64 区块 →
  数值 key ~52~56 ms/64 区块，**提速约 1.15~1.20×**；`gen-hash` 逐位哈希一致。
- 新增 `test:terrain-cache-key`（4 项）：守护打包无碰撞 / 边界安全整数 / 越界回退；
  基准数据记于 `docs/experience/performance-optimizations.md`。

### Node 工具链：20 → 22

- 三个 CI 工作流（`verify` / `pages` / `showcase`）`node-version` 统一升级到 `22`，
  `package.json.engines.node` 设为 `>=22`。Node 22 下 `npm ci` / `typecheck` / `build` 全绿。
- 修复 `package-lock.json`：历史 resolved URL 指向已失效的腾讯 http 镜像（npm 10 拒绝
  remote fetch，`npm ci` 直接失败），统一改写为官方 `https://registry.npmjs.org/`，恢复可复现安装。
- RUNBOOK 移除「Node 本地噪声」技术债条目，改为升级记录。

### 验证

- 新增 `test:generator-version`（7 项）、`test:terrain-cache-key`（4 项），挂入 `verify` / `verify:node`。
- `npm run check:version` / `check:docs` / `check:ci` / `typecheck` / `build` 全绿。

## [1.6.7] 地脉苏醒（集成版） - 2026-12-06

> 集成说明：本版把长期并行的 10 条功能线一次合入 `main`（#82 地形生成、#87 视觉精修、
> #88 战斗 / 武器、#89 + #95 草原生态、#90 地脉苏醒、#85 山地之王 / 遥远的地平线、
> #86 联机、#94 移动端稳定性、#83 存档迁移守卫）。方块 id 统一按「只追加」重排为
> 281~290 沙漠 / 291~294 草原 / 295~306 山地 / 307~314 风摇植物，mod 起点 315。
> 版本号按「迭代版号不快进」定为 `1.6.7`；各分支内的 `1.7.0-alpha.2` / `1.6.5-alpha.x`
> 编号仅作开发史，不单独发布。

### 内容更新：地形生成（#82）

- **世界创建页**：标题屏「创建新的世界…」与暂停菜单入口统一为独立创建页，可选世界类型、
  地形生成方式、世界种子与游戏模式；种子支持数字 / 文字（文字走哈希）与「随机」按钮。
- **世界类型**：新增「超平坦」——基岩 + 2 层泥土 + 草方块，群系恒为平原；按世界类型配置表
  跳过矿脉 / 晶洞 / 树木 / 结构与水体，地表只保留少量草丛与野花。
- **地形生成方式**：新增「3D 密度场」——在经典高度场之上叠加三维密度噪声，生成陡坡岩檐、
  悬空岩块与三维洞穴；保留地表可站立顶面与头部两格净空，海洋列在密封海床下同样参与雕刻。
- **存档兼容**：`worldType` / `terrainMode` 为可选字段，旧档按「默认世界 + 经典高度场」补齐；
  非法取值在载入校验阶段拒绝。

### 兼容性

- 旧存档继续游戏时沿用创建时的世界类型 / 地形方式；旧档无此字段时按默认世界处理。
- 超平坦世界跳过结构阶段，不生成村庄 / 村民 / 流浪商人；已生成的默认世界不受影响。

### 内容更新：草原生态（#89 / #95）

- **草原植被**：大草甸 / 热带草原地表加入银草（灰绿高草束）、草甸蓟、金菊；新增干草捆方块（id **291~294**，末位追加）。**集成重编号**：原分支占 256~259，与荒芜大陆冲突，统一顺延到 291~294，旧 id 与旧存档差分不受影响。
- **草原专属动物**：马、野牛、羊驼、狐狸，只在草原群系刷新、不占全局种群配额；顺带修复热带草原因干草方块不满足草地方块判定而长期不刷被动动物的空缺。
- **草原地标**：干草堆、废弃畜棚、牧场围栏院（含饮水槽与干草），经群系白名单只在草原出现。
- **范围限定**：本批只做「生态外观」，畜牧玩法（骑乘 / 剪毛 / 挤奶 / 干草燃料闭环）留下一批。

### 验证

- `test:prairie` 28 项挂入 `verify` / `verify:node` 与 CI 阶段 6；`test:structure` 结构种类账本扩为 10 种；`test:ids` / `test:terrain-system` 同步到集成后账本。

### 视觉与 UI/UX 精修（#87）

- 新增 `src/ui/ui-polish.css` 增量增强层（`main.ts` 单点引入，删除即可回滚），零游戏逻辑改动。
- 标题屏：Logo 立体阴影 + 呼吸浮动、像素网格背景、按钮阶梯入场；HUD：准星描边、选中槽位呼吸、经验条发光、图标像素化、低血量警示。
- 动效与可达性：按钮下压、面板淡入、Toast 弹性、滚动条美化；移动端触控反馈、焦点框 / 高对比 / `prefers-reduced-motion` 降级。
- 纯 CSS 增量层，不改 DOM 契约与游戏逻辑；浏览器视觉回归 `test:visual` 覆盖。

### 战斗核心

- **蓄力攻击**：近战从固定 0.55s 冷却改为按武器类别的完整冷却（剑 0.63s / 镐·锹 0.83s / 斧 1.0s / 锄 0.9s，徒手 0.55s）；伤害按蓄力完成度走二次曲线缩放（保底 20%、蓄满 100%），允许提前出手但保留最小间隔。HUD 经验条下方新增蓄力细条，满蓄高亮。
- **暴击（会心一击）**：空中下落攻击 ×1.5，需未入水 / 未潜行 / 未飞行；命中以亮色粒子与更强屏震区分。
- **击退分级**：实体受击新增击退倍率参数（基础 3.2、上限 6.4）；剑 1.0 / 斧 1.2 / 其余工具 0.8~0.9，为后续「击退」附魔留出倍率空间。
- **横扫框架**：装备表新增 `sweepLevel`，基础剑为 0（对齐 Java 版：由「横扫之刃」附魔解锁），系数 1/2/3 级 = 50% / 65% / 75%。
- 数值中心新增 `COMBAT`（`src/core/tuning.ts`）；规则集中于 `src/player/combatRules.ts`（纯逻辑）。

### 武器库（PR-2）

- **弓蓄力**：弓从「一键满伤」改为 Java 式拉弦——按住右键拉弦（1 秒拉满），松开按蓄力发射；蓄力系数走幂次 1.5 曲线，初速保留 35%~100%、伤害 20%~100%，满蓄等于原有满伤口径。HUD 蓄力条复用（拉弓时显示弓进度），并新增 `src/player/rangedRules.ts` 纯逻辑层。
- **雪球**：新投掷物，0 伤害但击退倍率 2.2（命中反馈为白色粒子）；1 个雪块合成 4 个，2×2 个人格可做。`ArrowManager` 泛化为投射物管理器：初速 / 重力 / 击退倍率 / 贴图 / 命中色均可参数化，非箭投射物的网格与材质按需懒加载共享。
- **数值与事件**：`RANGED` 扩充 `bowDrawTime` / `bowMinSpeedScale` / `bowMinDamageScale` 与雪球三项；新增 `snowball:throw` 事件；弓改为松手击发后不再有 0.24s 连发路径。

### 验证

- 新增 `test:combat` 8 组（蓄力曲线 / 冷却表 / 击退封顶 / 暴击条件 / 横扫系数 / 结算缩放），挂入 `verify` 与 `verify:node`；`test:hooks` / `test:tools` / `test:armor` 回归通过，typecheck 通过。
- 新增 `test:ranged` 8 组（蓄力曲线边界 / 初速·伤害映射单调与越界截断 / 雪球物品与配方），全量 Vitest 76 文件 / 493 项全绿。

### 内容更新：地震 / 火山 / 海啸

- **地质应力轴**：新增 `GeologySystem`（`src/world/geology.ts`）与 `GEO` 数值中心，镜像 `COLD_WAVE` / `HEAT_WAVE` 的 `seed + dayCount` 确定性周期骨架（预警 → 活跃 → 消退 → 平静）。运行时状态完全由已入档的 `seed + dayCount` 复现，**不新增存档字段**；阶段原子切换、强度按 `dt` 指数逼近，帧率无关。
- **三灾害联动**：震中由 `(seed, cycle, 玩家所在位置)` 派生，地带由 `generator.biomeAt` 经 `classifyZone` 注入。低强度只释放为地震；达到阈值后 `volcano` 群系唤醒火山、海洋 / 沿海群系推海啸。地震是另两者的前震，`geo:quake:*` / `geo:eruption:*` / `geo:tsunami:*` 事件只在阶段边沿发出。
- **活动火山复用既有资产**：地质更新本身不新增群系 / 方块 id（集成版最终账本为 35 群系、278 种内置方块、最大 id 306、内置插件段 307~314、mod 起点 315）。喷发改写复用 230~255 段的 `magma_crust` / `volcanic_rock` / `black_sand`，按距火山口半径分层铺开。
- **海啸波前 / 冲刷分离**：`tsunamiWrites` 把波前水面标为 `record=false`（瞬时、不进 `edits`，消退时写回 `air`），上岸冲刷 / 沉积标为 `record=true`（不可逆）。地震裂缝与火山熔岩同样持久写入 `edits` 差分。
- **分帧写入队列**：`GeoWriteQueue` 每帧最多消费 `GEO.writesPerFrame` 条，单次事件排入上限 `GEO.maxWritesPerEvent`；持久改写走 `world.setBlock(..., true)`，沿用既有光照增量更新与脏区块重网格，不做全图扫描。
- **生存挑战与总闸**：主震范围内按节拍经 `survival.damage(..., 'quake')` 掉血（复用无敌帧）；设置页新增「地质活动」开关（`geology`，默认开，随「天气与季节」总闸联动，关闭后平滑回平静、已落盘地形不回滚）；F3 新增应力 / 灾害类型 / 火山状态 / 波前进度 / 队列长度；预警走 Web Audio 既有低频轰鸣与粒子池，零外部素材。
- **双真源约定**：状态可推导 ≠ 结果可重放。读档只恢复阶段表现，已落盘的地形改写本身就是结果，不再二次破坏；瞬时水面不入库，重载即消失。

### 兼容性

- **版本按规则回溯**：地脉苏醒分支原以 `1.7.0-alpha.1` → `1.7.0-alpha.2` 记录，集成时按「迭代版号不快进」统一收敛到 `1.6.7`，`RELEASE` 保持 `v1`；三处版本源同步，`test:geology` 的版本守卫同步到本轮 1.6.x 轨道。
- **地质更新本身零新增方块 id / 零新增群系 / 零新增依赖 / 零新增存档字段**：旧存档 `edits` 差分按坐标继续生效；既有群系谓词与「抢占台账」一字未改，断层强度场是独立低频噪声。
- 新增事件全部走 `GameEvents` 契约表，插件只读；`DamageKind` 末位追加 `'quake'`，既有伤害类型不变。

### 验证

- 新增 `test:geology`（`test/geology.test.ts`，纯 Vitest 直吃 `src` TS）：确定性哈希 / 四阶段曲线 / 周期边界、联动阈值与地带映射、事件边沿与总闸 / 强制钩子、**震中锁定与读档不重放**、断层场连续性与确定性、三类灾害改写的 `record` 口径与高地守卫、分帧队列预算、火山 / 波前状态派生、版本不快进守卫（83 组断言）。
- 新增受控实验 `scripts/geo-experiment.mjs`（Node 原生 TS，**不进 `verify` 链**）：确定性 11000 组逐位复现、三灾害触发率 / 玩家感知率、分帧吞吐与队列调度开销、存档差分增量与入队截断、地表高度修正效果、震中漂移对照、读档边沿事件计数、版本轨；原始数据与结论见 docs/EXPERIMENTS.md §11。
- 设计契约见 docs/GEO-UPDATE.md，调度与版本轨见 docs/GEO-UPDATE-PLAN.md。

### 内容更新：山地之王 + 遥远的地平线（#85）

- **3 个远景 / 高山群系（第 33~35，末尾追加）**：`snowpeak` 雪峰（抢占 alpine 的极冷山巅格，地表积雪、雪线下霜岩、无乔木）、`distant_ridge` 远山脊（极高暖脊露岩，稀疏云杉与石南）、`skerry` 礁屿群岛（最浅暖海浅滩，礁盘珊瑚 + 海草 / 海带 + 睡莲）。旧群系谓词一字不改，仅新增前置分支。
- **12 种方块 id 295~306 末位追加**（片麻岩起、礁珊瑚收尾；内置总数 **278**、最大 id **306**）：山岩建材 4（片麻岩 / 片岩 / 霜岩 / 霜岩砖）、冰晶系 2（半透明冰晶块 / 15 级冰晶灯）、高山植物 2（雪峰花 / 霜茅）、远景建材 4（脊岩 / 脊石南 / 礁砂 / 礁珊瑚）。纹理全部追加在 atlas 末尾，旧 tile 索引不漂移。
- **超视距 LOD 采样内核 `src/world/distantLod.ts`**：在精细渲染距离之外按「方位 × 距离环」采样地形高度 / 群系，取每方位最高点构成远景「远山脊」轮廓；low / medium / high 三档 `segments × rings` 预设，纯逻辑、确定性、零 three / DOM 依赖；F3 新增「远景：最高脊 / 群系数 / LOD 段数」只读行。

### 兼容性

- 方块 id 严格末位追加（295~306），旧存档 `edits` 差分不受影响；地形生成随新群系规则变化（极冷山巅现为雪峰、极高暖脊现为远山脊、最浅暖海现为礁屿浅滩）。
- **mod 方块自动分配器起点 315（容量 65221）**——「id 只追加」，295~306 已被本次内置方块占满，307~314 留给内置插件「飘摇的植物」；`MAX_BLOCK_ID` 保持 65535（`Uint16Array`）。

### 验证

- 新增 `test:snowpeak` / `test:distant-horizon` 专注测试（方块段完整性 / 群系配置 / seed 777 生成实证 / 地表雪与霜岩 / LOD 采样确定性·段数·高度范围·档位 / 纹理登记），挂入 `verify`、`verify:node` 与 CI 阶段 6。
- `test:terrain-system` 扩为 143 组（**35 群系**）；`test:terrain-system` / `test:ids` / `test:botany-rules` / `test:registry-namespace` / `test:tropic` 的账本同步为「内置 278 / 最大 306 / 插件段 307~314 / mod 起点 315 / 容量 65221」。
- `check-docs` 群系计数口径同步为 35、内置方块计数同步为 278 / 最大 id 306 / 新内置从 315 起。

### 联机：独乐不如众乐（#86）

把 v1.6 的「单人 + 一个同伴」扩成多访客房间，并补上「对局域网开放」的前端交互仿真。

- **多访客房间**：星型拓扑（宿主权威，每对端一条 PeerConnection）；暂停菜单「联机」面板创建房间（默认上限 8），成员名单实时刷新、满房拒收；每位访客独立信令通道。
- **位置同步**：宿主与访客位置以约 15Hz 量化帧广播（x/z 1/16 格、yaw/pitch 整度），访客侧远端玩家插值渲染；位置只作表现层，不参与世界权威。
- **实体同步**：生物生成 / 移除 / 批量位移与掉落物由宿主权威广播，稳定 netId 句柄；访客连实体 AI / 掉落物推进一并冻结，只按帧增删插值。
- **出站预算与慢 peer 降级**：per-peer 滚动窗口（1s / 64KiB）；编辑 / 成员 / 房间控制恒放行，位置 / 实体增量 / 历史补发超限丢弃并计数；编辑水位落后超 240 条的对端只收关键帧。
- **局域网按钮 + 扫码加入**：暂停菜单「联机」→「对局域网开放」开房，展示房间短码 / 文本房间码 / 二维码（`qr-creator` 动态 import）；同伴粘贴文本码或扫码后「加入房间」。
- **平台限制**：浏览器无 UDP 监听 / mDNS 自动发现，本功能是无服务器交互流程仿真，底层仍为 WebRTC 手工信令，需同一网络 + 一次人工搬运（可扫码）；二维码只编码房间码文本，不经手任何服务器。

### 兼容性

- 不创建房间时游戏与未安装本功能逐项一致；联机协议升版到 v4，旧版本帧会被丢弃并计数提示。
- 无方块 id / 存档格式 / 玩法数值变化；后处理与水面视觉更新默认关闭，不进入同步流。

### 验证

- 新增联机纯逻辑 / 协议 / 预算 / 房间码 / 实体同步回归；`test:smoke`、`test:mobile`、`test:visual` 全绿。
- 五段合入后审查修复 7 项（慢 peer 补发豁免、实体源接线、访客门控、资源释放等）均补回归。

### 内容更新：飘摇的植物（重编号 307~314）

- 8 种风摇植物以内置插件 `core:sway-plants` 注册，原 281~288 与沙漠 / 草原 / 山地内置段冲突，集成时统一顺延到 **307~314**（mod 起点 315）；方块 / 纹理注册、7 条风场联动规则与自然生成详见 [1.6.5-alpha.2] 条目。
- 插件已登记进 `builtinPlugins`，并补「插件确已登记」回归（否则方块与规则永不生效）。

### 工程改进：存档迁移守卫（取自 #83）

- 新增 `test/save-migration.test.ts` 与 golden 快照 `test/fixtures/save-v3.schema.json`：v3 顶层字段集合增删必须同步快照并在 CHANGELOG 说明兼容性；v1 / v2 / 未知版本 / 非对象输入一律判 `null`；`dayTime` 越界整档拒绝；palette 越界索引不污染载档结果。
- 挂入 `verify` / `verify:node` / CI 阶段 5 与 `test-suites.mjs` 清单；`#83` 的 `terrainTypes.ts` 拆分与 `noUnused*` 收紧属纯工程重构，留作后续独立 PR，不阻塞本次功能集成。

### 移动端稳定性（#94）

### 性能

- **D1 帧预算队列**：网格落地按每帧预算限流（移动端 3 ms / 桌面 6 ms）、最近优先、加载不限制；`?perf=off` 不限制。
- **D2 移动端驻留收敛**：512/8/10 → 128/3/4（maxResident / retentionMargin / minResidencySec）。
- **D3 五档分辨率**：1 / 0.85 / 0.7 / 0.55 / 0.4，auto 模式移动端封顶 60 fps。
- **D3b 像素比**：移动端 DPR 1.5 → 1.25。
- **D4 每帧低价值工作**：透明排序 0.1s → 0.25s，HUD 生存条 15Hz、挖掘裂纹 20Hz；`?perf=off` 恢复每帧。
- **E1 实体模型资源共享**：缓存几何 / 材质 / 纹理，保留每实例动画闭包，页面卸载统一释放。

### 对照入口

- `?perf=off`：同一构建内恢复 D1–D4 旧行为（真机 A/B 用）。
- `?bench=1`：35 秒固定场景基准，左上角 JSON 覆盖层与 `window.__mcBench.result()`。

### 兼容性

- 无方块 id / 存档格式 / 网络协议 / 玩法数值变化；`?maxChunks` 等 URL 参数仍优先。

### 验证

- 新增 4 个 Vitest 文件（mesh-apply-queue / quality-governor / entity-model-share / bench-stats）；`verify` / `verify:node` 全绿；真机 A/B 数据待补。

### 修复（集成期）

- **创建世界后无法进入**：`newWorld` 清档 reload 后没有存档，标题页只剩「创建新的世界…」，再次点击会回到创建页，形成回环。新增 `mc-ts-new-autostart` 会话标记，boot 消费后直接进入新世界；`pendingSeed` 与自动进入解耦，固定种子的测试 / 调试路径仍先回标题。浏览器冒烟 / 设置 / 视觉用例同步改为「标题 → 创建页 → 创建」。

## [1.6.6] 沙漠与绿洲 - 2026-12-06

### 内容

- 新增 2 个沙漠群系：`desert_dunes`（沙丘）与 `oasis`（绿洲），末位追加，既有 30 群系谓词一字不改。
- 新增 10 个方块（id 281~290）：`dune_sand` 起、夜开仙人掌 `night_blooming_cactus` 收尾，内置方块总数 262、最大 id 290。
- 芦苇 / 绿洲花 spreadable 蔓延 + 沙漠仙人掌丛化 + 夜开仙人掌夜间绽放（plantRules 扩展通道）。
- 沙漠热应激（`desertHeat.ts`，镜像 `aridity.ts`）与沙暴（`sandStorm.ts`，镜像 `dustStorm.ts`）纯逻辑系统，新增设置项 `sandStorm`。
- 性能守卫 `test:desert-perf`：每拍成本开 / 关对照，min-of-5 取最小值，阈值 50ms。

### 兼容性

- id 严格末位追加 281~290，既有 id 与旧存档 `edits` 差分保持有效；群系字符串记录不变。
- mod 分配器起点后移到 **291**（`MOD_BLOCK_ID_START = 291`，容量 **65245**，291~65535）。

### 验证

- 新增 `test:desert`（60+ 项）与 `test:desert-perf`，挂入 verify 与 verify:node。
- `test:ids` / `test:terrain-system` 账本更新（32 群系、内置 262、最大 id 290）。

## [1.6.5] 荒芜的大陆 - 2026-12-06

### 内容更新：荒芜群系与干燥生存

- **3 个荒芜群系**：`wasteland` 荒原（温带极干格 `t∈[0.35,0.68] 且 m<0.24`，抢占 plains 兜底域）、`dead_forest` 枯木林（温带中干格 `m∈(0.24,0.42]`，插在花之森林谓词之后、重叠带 0.38~0.42 由花之森林优先）、`salt_flat` 盐碱滩（近海平面干盆地 `h∈(SEA+1,SEA+4] 且 m<0.2`）——三条谓词全部只从 plains 兜底域取格，遵循「抢占台账」契约，既有 27 条谓词一字不改。
- **25 种方块 id 256~280 末位追加**（干裂土起、余烬岩收尾，内置总数 **252**、最大 id **280**）：荒芜土 8（干裂土 / 枯败土 / 荒黏土 / 粗岩 / 灰沙（下落）/ 灰烬层 / 焦土 / 盐壳）、盐与骨 2（盐块 / 骨片）、枯木 5（枯木 / 枯木板 / 枯叶 / 枯枝 / 枯木苗）、遗迹 3（风化砖 / 苔纹风化砖 / 远古石碑）、荒芜植物 4（枯草 / 旱丛 / 凋零玫瑰 / 苍白百合）、照明 3（鬼火火把 12 级光 / 鬼火灯笼 14 级光 / 余烬岩 5 级光）。
- **干燥应激机制（镜像寒冷 / 中暑侧）**：荒芜群系白日开阔地表持续积累干燥消耗（`environmentAridity` 按日晒插值），走生存系统的 exhaustion 池（4 点折 1 点饱和 / 饥饿）；树荫 / 屋檐衰减、泡水清零；盐粒 / 骨粉进入荒芜资源循环。新增 `DustStormSystem` 沙尘暴周期事件（镜像寒潮 / 热浪四阶段，seed + 游戏日确定性派生，不新增存档字段），沙尘暴期消耗叠加。设置项 `dustStorm` 默认开，随「天气与季节」总闸联动。
- **2 种荒芜生物**：秃鹫（荒芜群系上空飞行日行盘旋，镜像鹦鹉框架，掉羽毛与骨粉）、蝎子（荒芜群系夜行敌对，不进全局敌对池，敌对总量仍受「同屏 < 4」约束，掉骨粉）——条件刷挂 `maintainPopulation`，`biomeAt` 由组装根注入。
- **结构**：荒原 / 枯木林 / 盐碱滩的村庄房改用枯木 + 风化砖配色板；新增 `wasteland_ruin` 荒芜遗迹（7×7 风化砖断塔 + 中央远古石碑 + 鬼火灯笼冷光，东北角坍塌只剩残柱）。
- **合成 / 烧炼闭环**：枯木 → 枯木板（并入 `#planks` / `#log` 材料组，营火与工作台配方任选）；4 盐粒 → 盐块；凋零玫瑰 + 木棍 → 2 鬼火火把（1×2 竖排，2×2 个人格可做）；枯木烧木炭、骨片磨骨粉（熔炉）；枯木 / 枯木板可作燃料。新增 `item:salt` 盐粒物品。
- **内陆风蚀贴面**：`shallowPatch` 配置在非海洋群系按海平面以上列生效（荒原的灰沙斑块），与浅滩路径共用同一张配置表。
- 图集 27 + 1 张新纹理（含盐粒物品图标）全部追加在末尾，既有 tile 索引不变。

### 兼容性

- 方块 id 严格末位追加（256~280），旧存档 `edits` 差分不受影响；地形生成随新群系规则变化（温带干燥格出现荒原 / 枯木林，近海干盆地出现盐碱滩）。
- **mod 方块自动分配器起点 256 → 281（容量 65265）**——「id 只追加」是硬规则，256~280 已被本次内置方块占满，mod 起点只能顺延到 281；`MAX_BLOCK_ID` 保持 65535（`Uint16Array`）。本次起内置方块首次进入 16 位区段（> 255），与 mod 分配器共用同一 id 空间。
- 沙尘暴 / 干燥应激为会话级系统，不入库；回档后由已入档的 seed + dayCount 自然复现。
- 插件植物仍为 28 种（id 92~97 / 159~164 / 181~188 / 190~197，无新增洞位）。

### 复核修复（合入前）

- **棕榈叶 / 红树叶纹理近黑**（热带风光遗留）：`leavesPainter` 的调参应传全彩 RGB（内部按 BT.601 转灰度），误传的短值（`0x9a` 等）被当作深蓝绿色求亮度，两张叶子贴图实际亮度仅 ~15/255，乘群系染色后近乎黑色。改为正常绿调（亮度 119 / 102，对齐橡树叶的 107）；枯叶不走灰度映射，直接画枯棕棋盘斑块（不染色方块）。

### 验证

- 新增 `test:wasteland` 60 项挂入 `verify` / `verify:node` 与 `test-suites.mjs`（gameplay 组）：方块段完整性、群系配置与固定 seed 实证、枯木树形、`environmentAridity` / `AriditySystem` 纯逻辑与端到端（exhaustion → 饱和度）、`dustStormAt` / `DustStormSystem` 确定性与事件、行为树与实体数值、结构模板账本、合成 / 烧炼闭环。
- `test:terrain-system` 扩为 **143 组**（**30 群系**，新增荒原 / 枯木林 / 盐碱滩）；`test:ids` 账本更新为「内置 252 / 最大 280 / 插件 28 种 / mod 起点 281 / 容量 65265」。
- `check-docs` 群系计数口径同步为 30（README / ARCHITECTURE / TESTING / AGENTS），并新增「CHANGELOG 已记录荒芜的大陆」「verify 链包含 test:wasteland」断言。
- 地形回归适配：`test:mesher-hotspot` 顶点数基线随 seed 2026 出生区新群系更新（opaque 133020 → 133324，其余通道不变）；`test:structure` / `test:botany-rules` / `test:block-registry-namespace` / `test:tropic` 的 id 预算与结构 kinds 断言同步（256~280 被内置占满后 mod 起点后移到 281）。
## [1.6.6] 精细化 API 治理与性能提升 - 2026-12-06

工程向迭代：收窄公开契约、把批量注册的刷新成本从「注册数 × 全量重建」降为常数次。

### 新增功能

- **`api.batch(steps)` 注册事务**：一批连续 `register*` 只在退出时刷新一次。默认每次
  `registerBlock / registerTile` 都会触发宿主刷新（全量重建 Worker 网格配置 + 下发所有
  Worker + 重排全部已入网区块），每次数据表注册都会重建 JEI 倒排表与合成面板；批量注册
  mod 内容时这是「注册数 × 全量重建」。批次内注册表写入仍逐条同步生效，被延迟的只是消费方
  刷新；嵌套批次只在最外层结束刷新，`steps` 抛错也会在 `finally` 中刷新已执行部分；权限
  逐项生效（未声明权限的写入口依旧抛错）。
- **`api.batchAsync(steps)` 异步注册事务**：与 `batch` 同语义，但批次覆盖到 Promise
  settle——`batch` 的 `finally` 在 `steps` 返回 Promise 时就执行，`await` 之后的注册不会被
  合并。插件启用路径统一改用 `batchAsync`，异步 setup 场景真实受益（此前同步 `batch`
  包不住 async setup 中 await 后的注册）；resolve / reject / 同步抛错都会刷新已执行部分。
- **plugins 权限收口**：`reload` / `enableAll` / `install` 三个写入口原本只靠
  `PluginService` 里的手写 deny 桩兜底，现统一登记进 `WRITE_CAPABILITIES['plugins:manage']`
  并删除手写兜底——写入口只剩权限表一个事实来源。`test/permission-table-check.cjs` 新增
  「plugins 命名空间全量覆盖」校验：表内每个方法必须显式归入 write / readonly，未分类即失败，
  防止再长出绕过权限表的旁路。
- **返回类型精确化**：`world.raycast()` 由 `unknown` 改为 `RayHit | null`，
  `entities.spawn()` 由 `unknown` 改为 `Entity | null`，与运行时实现一致，便于 mod 类型推导。
- **`events.scope(ns, options)` 契约落地**：`options`（含 `canEmit`）不再被静默丢弃，与
  `EventChannelOptions` 的类型承诺一致；插件裁剪路径仍按 `api:emit` 权限强制约束（不变）。
- **photo 视图治理口径**：`CraftAPI.photo` 注释明确其不对插件开放——不在 `scopeAPI` 的
  顶层白名单与各命名空间内，插件侧副本拿不到该视图，仅供宿主与调试视图（F3 / 设置页）使用。
- **`api.engine` 收窄为只读诊断视图**：旧实现把整个 Engine 实例整段复制给插件，零权限即可
  `dispose()` / `start()`、注入 `onRawFrame` 每帧钩子、拿 `scene` / `renderer` / `camera` /
  `systems`、改 `paused` / `cameraOwner`。现只保留 `isMobile / fps / elapsed /
  basePixelRatio / aaMode` 五个只读标量（活值转发，不是快照），其余一律不可见；
  宿主（`window.CraftAPI`）仍是完整实例，收窄只发生在插件视图。字段清单 `ENGINE_VIEW_KEYS`
  与 `CraftAPI.EngineView` 由机械校验双向锁定。
- **权限表机械校验推广到全量**：`test/permission-table-check.cjs` 从「settings / input /
  save / plugins 四个命名空间」扩到**全部 16 个命名空间 + 顶层方法**的双向分类——写集合
  必须入对应权限、只读集合不得入表、未分类即失败；顶层方法必须挂权限或列入
  `SAFE_TOP_LEVEL`（version / release / batch / batchAsync）。新增 API 方法时静默漏权会直接 CI 失败。
- **背包一键整理**：合成界面标题栏新增「整理」按钮，把生存背包按「方块（id 升序）→
  物品（键名字典序）→ 未知键」重排（`SurvivalState.sortInventory`，纯确定性排序）；
  只影响展示与存档顺序，数量与键集合不变，已按该顺序排列时为无操作。按钮经
  `CraftingHost.sortMaterials?()` 可选回调下发，宿主不支持时不渲染入口。行为由
  `test/inventory-sort.test.ts` 五项回归锁定。

### 性能

- **熔炉面板背包格签名去重**：主循环每帧调 `refresh()`，原实现每帧清空重绑
  全部背包格 DOM（数十次创建 + 事件监听）。现按材料列表签名（JSON 序列化）
  跳过未变化的重建；数量 / 种类变化仍立即重建。烧炉面板开启期间不再有
  持续布局抖动（行为由 `test/furnace.test.ts` 五项回归锁定）。
- **脏队列构建池化**：`ChunkManager` 派发前把 `world.dirty` 转 `DirtyEntry[]`，
  entry 与列表按下标复用、解析走新的 `parseSectionKeyInto` 暂存数组，消除
  快速移动时每帧等量分配。合成微基准（min-of-7）：dirty=64 时
  0.049 → 0.034 ms/帧，分配 128 → 0/帧。
- **AI 每帧上下文复用**：`AIService.update` 原实现每个 AIComponent 每帧新建
  `TickContext` 字面量 + `rng` 闭包。现按实体 WeakMap 缓存复用，仅首帧创建，
  后续逐帧只更新会变化的字段（`playerPos / daylight / playerDead / api / dt`）。
  行为树节点都在 tick 内即时读取 ctx、无跨帧持有（已核对 actions / conditions /
  decorators / composites / Perception），行为不变。
- **AI 黑板条件写**：`onGround / hp / maxHp` 原每帧无条件 `map.set`，改为值变化
  才写回，去掉每帧固定 Map 写。
- **AI 帧上下文对象复用**：`main.ts` 原每帧向 `aiService.update` 传新字面量
  `{ playerPos, daylight, playerDead }`，改为主循环外复用同一对象逐帧覆写
  （`update` 只读取、不持有该引用）。
- **`processEdges` 去中间数组**：原实现 `input.consumeEdges().filter(...)` 每帧
  产生过滤用中间数组，过滤条件内联进遍历。
- **风场写回复用**：`WindSystem.update` 每帧调 `sampleWind` 生成新采样对象，改为
  `sampleWindInto` 写回既有 `current`；关闭风场分支同样写回 `ZERO_WIND` 字段而非
  展开新对象。消费方只读字段，引用语义不变。
- **网格快照邻居数组复用**：`buildMeshSnapshot` 的 3×3 邻居暂存数组由每次调用
  `new Array(9)` 改为模块级单例复用（唯一调用方 `chunkManager` 同步串行调用，
  用前 `fill(null)` 清空）。

### 兼容性

- 非批处理路径行为逐项不变；插件视图白名单同步加入 `batch` / `batchAsync`。
- plugins 管理面方法集合不变（`reload` / `enableAll` / `install` 仍在白名单内），仅拦截
  来源由手写 deny 桩换成权限表；已声明 `plugins:manage` 的插件行为不变。
- **`api.engine` 是破坏性收窄**：第三方 mod 若读取过引擎句柄（`scene` / `renderer` /
  `dispose` 等）会拿到 `undefined`；项目内置插件与示例均未使用，正常 mod 只读诊断字段即可平滑迁移。
- **与 main（1.6.5 荒芜的大陆）合流**：main 已占用 `1.6.5`，本工程迭代顺延为
  **`1.6.6`**；合流时同步收口 main 带出的两处欠账——`world.getGenPayload` 补入只读
  分类（权限表与 `permission-table-check.cjs` 同步）、main 新增的 `experiment-post.mjs`
  探针与 `test:post-fx-logic` 入口补登进 verify 清单（否则清单自检失败）。
- 不改世界状态、方块 id、存档格式与联机协议；无新增依赖。

### 验证

- `test/services.test.ts` 扩到 **72 项**全过：注册事务（同步基线 / 混合合并与返回值透传 /
  嵌套批次 / 异常 finally / 插件可见性与权限逐项 / 同步 setup 启用零改动受益 / 异步 setup
  启用 / `batchAsync` 覆盖 await 后注册与 reject / `batchAsync` 同步抛错 / `batchAsync`
  插件可见）+ plugins 管理面 `reload` / `enableAll` / `install` 权限约束 +
  engine 只读视图（活值转发、句柄不可见）用例。
- `test/permission-table-check.cjs`：**68 条权限路径 · 16 个命名空间全量分类 · 顶层 16 项**全过
  （含 engine 视图与 EngineView interface 双向一致）。
- `npm run test:vitest` 全量 **511 项 / 79 文件**全过（含新增 `test/furnace.test.ts` 五项、
  `test/inventory-sort.test.ts` 五项；rebase 到 main 后总口径随之扩大）；
  `typecheck` 0 error；`biome check` 0 error；`build` 单文件产物通过；
  `check:version` / `check:docs` / `run-verify --check`（77 用例 / 7 分组 / 11 手动入口清单自检）全过。
  上述每帧小分配清理（AI / 风场 / 快照 / 边沿过滤）与背包整理落地后同样重跑了
  typecheck / biome / vitest 全量 / build / permission-table-check / check:version /
  check:docs / run-verify --check，全部通过；小分配清理为行为保持型改动，由既有 AI 与交互用例兜底。

## [1.6.5-alpha.2] 飘摇的植物 - 2026-12-06

### 内容更新：8 种风摇植物与风场联动生态

- **独立内置插件 `core:sway-plants`**：8 种风摇植物 id **307~314** —— 风苇 `sway_reed` 307 / 垂藤 `hanging_vine` 308 / 蒲苇 `pampas` 309 / 气生藓 `gust_moss` 310 / 风絮草 `drift_puff` 311 / 飘带草 `ribbon_grass` 312 / 翠帷蕨 `veil_fern` 313 / 风郁金香 `wind_tulip` 314。**集成版重编号**：原 281~288 与沙漠 / 草原 / 山地等内置段冲突，按「id 只追加」统一挪到内置段末尾 307~314；内置插件先于 mod 注册，分配器「线性扫描第一个空位」确定性跳过这些 id，mod 自动分配从 315 起，两端一致。
- **摇曳几何**：8 种全部走 cross 十字面 + 差异化 `crossHeight`（气生藓 0.35 贴地矮丛 → 风苇 1.0 顶格高秆），摇曳权重由 mesher 现有 `aSway` 顶点通道按高度渐变，底部固定、顶部随风摆，不新增 shader 通道。
- **风场联动机制（全部以 WindSystem 采样为唯一真源）**：风苇借风拔高（持续风 ≥0.5 补能、阵风 ≥0.6 + 蓄能足时竖直拔高一节）；垂藤静风贴地、风起才朝树冠攀垂（顶棚或侧墙支撑限定）；蒲苇强风捕风蓄能；气生藓孢子随风上树、贴干才活跃；风絮草阵风沿下风最远 3 格落种（概率乘季节倍率，冬季减半）；飘带草雨天 + 起风叠加补能；翠帷蕨只在柔光窗口 [0.15, 0.5) 舒展、直晒静默；风郁金香阵风背风面落种，与风铃草「迎风播种」互补。
- **7 条生态规则**全部通过 `CraftAPI.botany.registerRule` 注入，owner 为 `core:sway-plants`，停用即整体注销；既有生态回归路径不变。
- 纹理沿用项目约定：代码逐像素绘制 16×16，经插件 `registerTile` 通道注册，不占内置 tile 索引。
- 停用语义：方块与纹理保留（注册表不支持反注册），植物退回静态装饰；存档差分按方块名（palette）持久化，不依赖 id 稳定。

### 验证

- 新增 `test:sway-plants` 8 组挂入 `verify` / `verify:node` 与 `test-suites.mjs`（gameplay 组）：id 段契约、crossHeight / spawn 域、7 条新规则的确定性 fake-ctx 行为（静风不动作 / 阵风播种 / 背风落种 / 遮荫窗口 / 风雨叠加）、planSwaySpawn 确定性与临水约束。
- `test:ids` 账本更新为「插件 36 种（botany-expansion 28 + sway-plants 8，新增 307~314 段）」。

## [1.6.4] 热带风光 - 2026-12-05

> 版本回溯：本条目原以 `1.7.0-alpha.1` 记录（PR #81 → main `ec4d15e`，未打 tag）；
> 迭代版号不快进、沿 1.6.x 补丁线编号，2026-12-06 改标为 `1.6.4`。

### 内容更新：热带群系与高温生存

- **3 个热带群系**：`palm_beach` 棕榈岛滩（暖岸格 `height ≥ SEA_LEVEL && ≤ SEA_LEVEL+1 && t>0.66`，抢占 beach 域）、`mangrove` 红树林湿地（`t>0.68 && m>0.62` 低洼，抢占 jungle 域）、`volcano` 火山岛（`t>0.82 && m<0.5`，抢占 mesa/desert 极端热端域）——遵循「抢占台账」契约，旧谓词一字不改；jungle 已是湿热雨林，不重复建设。
- **26 种方块 id 230~255 末位追加**（棕榈原木起、红树树苗收尾，内置总数 **227**、最大 id **255**）：棕榈木套件 6（原木 / 木板 / 树叶 / 树苗 / 全皮原木 / 茅草块）、椰子系 3、红树林系 4、火山系 5（黑沙 / 火山岩 / 浮石 / 硫磺 / 熔岩壳）、贝壳与装饰 4（海螺 / 星砂 / 浮木 / 热带草丛）、照明与底座 4（棕榈灯 14 级光 / 喷气口 6 级光 / 提基火把 14 级光 / 红树树苗）。
- **中暑机制（镜像寒冷侧）**：高温列正午暴晒积累热应激（`environmentHeat` 按温度超出幅度 × 日晒线性缩放），树荫 / 屋檐衰减、泡水清零、椰子系做下游资源；新增 `HeatWaveSystem` 热浪周期事件（镜像寒潮四阶段，seed + 游戏日确定性派生，不新增存档字段），热浪期惩罚叠加、中暑节拍加速。伤害走新 `DamageKind 'overheat'`。设置项 `heatWave` 默认开，随「天气与季节」总闸联动。
- **2 种热带生物**：沙滩蟹（palm_beach / mangrove / volcano 地表漫步，掉蟹腿 `item:crab_leg`，可熔炼成熟蟹腿）、鹦鹉（热带群系上空飞行日行，掉羽毛）——条件刷挂 `maintainPopulation`，`biomeAt` 由组装根注入。
- **结构**：棕榈岛滩 / 红树林的村庄房改用棕榈木 + 茅草配色板；新增 `tropical_ruin` 火山岛遗留遗迹（7×7 火山岩残垣 + 熔岩壳发光缝）。
- **6 种插件热带花卉 id 92~97**（内置 1..158 段历史洞位）：朱槿 / 鸡蛋花 / 天堂鸟 / 红掌 / 火炬姜 / 积水凤梨，均 flower trait + 蜜源，只落在 3 个热带群系。
- **树种扩展**：`TreeSpecies` 新增 `palm`（裸干 + 顶部羽状散开叶冠）与 `mangrove`（基部支柱根 + 低矮宽冠），自然树与树苗共用同一份 `buildTree`。
- 图集 28 + 2 张新纹理全部追加在末尾，既有 tile 索引不变。

### 兼容性

- 方块 id 严格末位追加（230~255），旧存档 `edits` 差分不受影响；地形生成随新群系规则变化（暖岸出现棕榈滩、极端热端出现火山岛）。
- **mod 方块自动分配器起点 230 → 256（容量 65280）**——「id 只追加」是硬规则，230~255 已被本次内置方块占满，mod 起点只能顺延到 256；`MAX_BLOCK_ID` 保持 65535（`Uint16Array`）。
- 插件花卉进入 92~97 洞位：`botanyContent` 存档差分按方块名持久化，不依赖 id 稳定。

### 验证

- 新增 `test:tropic` 45 项挂入 `verify` / `verify:node` 与 `test-suites.mjs`（gameplay 组）：方块段完整性、群系配置与固定 seed 实证、树形结构、`environmentHeat` / `heatstrokeDue` / `HeatWaveSystem` 纯逻辑、行为树、结构模板账本、插件花卉 spawn 域。
- `test:terrain-system` 扩为 140 组（**27 群系**，新增棕榈岛滩 / 红树林 / 火山岛）；`test:ids` 账本更新为「内置 227 / 最大 255 / 插件 28 种（新增 92~97 段）/ mod 起点 256 / 容量 65280」。
- `check-docs` 群系计数口径同步为 27（README / ARCHITECTURE / TESTING / AGENTS）。
- **`test:perf` 保留 main 版 min-of-5 + 50ms 绝对阈值**，开 / 关比值降级为打印项：比值对「on / off 同步退化」完全失明（`fire.ts` 加全图扫描时两边一起慢，比值不变），且 1.5× 相对实测 1.07× 只有 1.4 倍余量，跨 CI 机器极易 flaky。AGENTS.md / docs/TESTING 口径同步。
- 地形回归适配新群系：`test:terrain` 矿脉扫描改为多候选区块取含煤样本（火山岛地层不产矿属合法新行为）、跨区块树冠搜索扩至 400 seed 并加镜像根位；`test:structure` / `test:wind` / `test:save-v3-palette` / `test:block-registry-namespace` / `test:botany-rules` 的 id 预算与结构 kinds 断言同步（230~255 被内置占满后 mod 起点后移到 256）。

## [1.6.3] 正式版 - 2026-12-05

稳定迭代发布（`RELEASE` 仍为 v1），汇总自 `v1.6.1-alpha.2` 以来的内容：
深邃之海（1.6.2-alpha.1）、村民与村庄（1.6.3-alpha.1）、mod 内容注册基础设施
与发布前复核修复。详细内容见下方对应条目。

## [1.6.3-alpha.1] 村民与村庄 - 2026-12-04

### 内容更新

- **村庄簇化**：新增 `VILLAGE` 结构表（cell 128 / chance 0.85）与纯函数
  `villageLayout(gx, gz, seed)`——每个候选格按哈希派生中心、栋数（3~6）、环半径
  （17±2）与逐栋方位 / 门朝向；生成器新增 `villageAt()`（带缓存）与
  `placeVillage()`，摆放水井（圆石井栏 + 水 + 顶盖）、路灯（圆石柱 + 灯笼）与
  广场沙砾小径；孤屋概率 0.32 → 0.12（保留散点但降频）。
- **村民实体**：模型 `buildVillager()`（袍 / 鼻 / 眉 / 双臂合拢姿态）；类型
  `villager` 为村庄成员（不占普通种群配额、受击逃跑、可交易），绑村补员
  （单村 6 / 全局 12），落点与归属全部确定性；行为树 `villagerBehavior`
  白天村内徘徊、夜晚回中心，由 `VillageWander` / `GoHome` 两个新节点驱动。
- **交易系统**：`TradePanel`（报价行 + 背包区，付不起压暗）+ 纯函数
  `settleTrade()`（材料不足全额回滚）；事件 `trade:open / trade:close /
  trade:deal`；村民右键即开（空手 / 持物均可，优先于放置方块）。报价以绿宝石
  为主、少量以物易物，抽取与价格浮动全部走 `(seed, key)` 哈希。
- **报价 key 稳定性**：村民按「村庄候选格 + 村内序号」、商人按「到访窗口序号」
  派生 key，**不使用运行期 entity.id**——重进世界与联机两端看到同一组报价。
- **流浪商人**：模型 `buildTrader()`（深紫袍 + 兜帽 + 眼罩 + 金腰带）；窗口制
  刷新（`src/core/trader.ts`：`slot = floor(world.playTime / cooldown)`，出现与落点
  由 `(seed, slot)` 决定，存在 420s 自行离开）；`TRADER_TRADES` 8 条稀有货；
  行为为落点附近徘徊（半径 8），同一时刻最多 1 位。
- **设置**：实验性玩法「村庄与村民」总闸（关闭后不再生成村民 / 商人，
  交易入口失效；已生成地形不回滚）。职业 / 工作站体系不在本批范围，
  数据结构已预留 `profession` 扩展位。

### 兼容性

- 结构只在未生成区块生效：新村庄仅出现在新世界 / 新生成区域；老存档已生成区块不变。
- 村民与商人为会话级实体，不入库、不进联机编辑流。
- 无新增方块 id（水井 / 路灯复用圆石、水、灯笼与沙砾）。
- mod 集合变更后，背包 / 热键栏 / 植物存档里的数字方块 id 不做名字重映射
  （v3 palette 目前只覆盖世界编辑差分）；同一 mod 集合下不受影响。

### 复核修复（合入前）

- 村民补员改为占用集合取首个空位：清掉中段村民后不再产生同序号双胞胎，`test/villager.test.ts` 增加回归。
- 流浪商人生改走 `world.playTime`（仅 playing 帧推进）：暂停 / 死亡 / 面板停留都不再消耗出现窗口寿命，逻辑时钟仍只用于区块驻留。
- 交易产出失败不再静默吞材料：`produce` 返回布尔，满仓时按「未扣材料」回滚并提示，同时拦截超过 999 的异常产出。
- 打开面板前拒绝无归属实体（无村庄或无窗口序号），避免异常目标弹出空面板。
- 测试强化：报价 key 增跨调用稳定性与无自比断言，perf 用例迁移为 Vitest；`solve-smoke` 摄影退出位移阈值放宽到 0.15 并注明高负载容器可达 0.04，严格冻结仍由 `<1e-6` 守卫。

### 发布前复核修复

- **热键栏插件方块**：载档早解析发生在插件 `enable` 之前，插件方块会被判成未知并清空；
  现在插件注册完成后用完整注册表复解析一次（与熔炉槽位降级同一时序原则）。
- **隔离失败保护**：旧档 / 坏档隔离失败时暂停自动保存，避免第一次 autosave 覆盖唯一的旧档。
- **`playTime` 入档**：累计游玩秒数随存档持久化，流浪商人窗口跨会话延续（旧档缺省 0）。
- **采集门槛**：未达标判定同时要求对口工具，高 Tier 的错工具（铁斧挖铁矿）不再绕过门槛拿到掉落。
- **合成满仓**：产出被 999 堆叠上限拒收时保留网格材料并提示，不再「材料扣了产物没拿到」。
- **熔炉坐标校验**：收紧到 `y < WORLD_HEIGHT`，拒绝越界格。

### 验证

- 新增回归：`test/village.test.ts`（布局 / 旋转 / 生成级 49 项）、
  `test/villager.test.ts`（模型 / AI / 绑村 / 逃跑 29 项）、
  `test/trade.test.ts`（结算回滚 / 面板 / 报价 key 58 项）、
  `test/trader.test.ts`（窗口 / 落点 / 限时到访 27 项）。
- 全量 `vitest run`：61 文件 / 370 测试通过；`npm run verify` 全链通过
  （含 typecheck / biome / build / 各专项套件）。
- 顺手清理 main 既存遗留：#54 迁移 Vitest 后残留的 `test/logic/`、
  `test/terrain-logic/` 快照目录（被 .gitignore 忽略）删除，`snapshot-retired`
  守卫转绿；`test:perf` 不再依赖旧快照模块，改为 `test/perf.test.ts`
  直吃 TS 源码（火焰蔓延每拍基准保留）。
## [1.6.2-alpha.1] 深邃之海 - 2026-12-04

### 内容更新：海洋生态重构

- **海洋深度场**：`base()` 引入海沟噪声，把海平面以下的列按平滑深度场压向 y≈9
  （最深海床实测 y=9），biome 判定与柱状填充读同一份最终高度；`surfaceHeight` /
  `groundAt` 同步改为读取深度场后的高度。天空光在水柱逐格衰减，深海是真正的黑暗。
- **4 个海洋细分群系**（id 追加不改旧群系，级联契约保持）：冰冻海洋 `frozen_ocean`
  （t<0.14，海面低频噪声铺浮冰，内部混霜冰、边缘退化为薄冰）、深海海沟 `deep_ocean`
  （h≤18，海沟石 / 深海泥海床）、暖海珊瑚礁 `coral_reef`（t>0.66 且浅水）、
  海带森林 `kelp_forest`（m>0.62 高密度海带柱）。浅滩黏土升级为海洋群系共享规则。
- **29 种海洋方块（id 201~229，末位追加）**：海沟石 / 深海泥；珊瑚块 5 色 + 珊瑚扇 5 色
  （配置表驱动珊瑚簇与贝砂贴面）；海晶石 / 海晶砖 / 暗海晶 / 海晶柱 / 苔海晶 / 海晶灯（光 15）；
  海绵 / 湿海绵 / 骨块 / 海带块（燃料 2）/ 气泡柱 / 发光藻（光 7）/ 高海草 / 薄冰 / 贝砂 / 海星 / 海胆。
  内置方块总数 201、最大 id 229，剩余预算 26（230~239 内置预留、240~255 紧急预留）。
- **4 种水生生物**：鳕鱼 / 鲑鱼 / 热带鱼（礁石色板随机取色）按同种 3~5 只小群在 ≥3 格深水体
  刷新（`FISH.cap=12` 独立于地面动物配额）；河豚靠近 2.2 格膨胀 1.6 倍并造成接触毒素
  （2 伤 / 1.05s 冷却）。鱼肉走 `item:xxx` 食物链：生鱼微量充饥、熔炉 / 营火可烤
  （烤鳕鱼 5 / 烤鲑鱼 6），海带块作燃料。
- **海底结构**：`StructureKind` 新增沉船 `shipwreck`（浸水杉木船壳 + 断桅，嵌海绵 /
  珊瑚宝物，半埋海床）与海底遗迹 `ocean_ruins`（海晶砖残垣 + 骨块断柱 + 海晶灯）。
  新的水下放置路径：水深 ≥6、坡度 ≤0.3、整座脚印逐格校验海洋群系与淹没深度；
  不掏空包围盒，模板方块直接覆盖水体（浸水质感）。
- **气泡柱氧气玩法**：遗迹中央气泡柱直通海面；玩家在柱内快速回氧（6/秒）并被上升流
  推回海面，是深海探索的供氧点。`SurvivalContext` 新增可选 `inBubbleColumn`。
- **图集**：24 个海洋方块纹理 + 6 个鱼肉物品图标，全部 `painters.set()` 追加在索引循环
  之前，既有 tile 索引不变。

### 兼容性

- 方块 id 全部末位追加，旧存档 `edits` 差分保持有效；地形生成结果会随深度场与
  新群系变化（新探索区域按新规则生成）。

### 验证

- 新增 `test:ocean`（30 项：id 段完整性与光源 / 水生属性、固定 seed 下 4 群系 / 浮冰 /
  珊瑚 / 海带实证、鱼群数值与食物链、海底结构与气泡柱供氧、氧气状态机注入回归），
  挂入 `verify` 与 `verify:node`；`test:terrain-system` 扩为 139 组（级联契约 +
  海洋细化顺序断言），`test:structure` 扩为 24 项，`test:ids` 断言 201 / 229 / 预算 26。
- `check:version` / `check:docs` / `typecheck` / `verify:node` 全绿（详见 verify 输出）。

## [1.6.1-alpha.2] 极寒寒潮 - 2026-12-04

### 内容更新

- 周期性寒潮（确定性四阶段）与生存压力升级；新增冰川群系与 `frost_ice`(198) / `packed_ice`(199) / `blue_ice`(200)。
- 方块 id 顺延说明：春风花卉占 190~197，极寒冰从 198 起追加；内置总数 172、最大 id 200、群系 20。

### 修复与回归

- **CI 全红修复**：`verify` 阶段 5 仍直调已随 #54 删除的 `test/3d-experiments-check.cjs`，
  阶段 4 的 `test:perf` 又依赖同批删除的 `test/logic` 快照目录——2026-12-04 12:02（UTC）起
  主分支每次 CI 均失败。阶段 5 改用 Vitest 版 `npm run test:experiments3d`；`test:perf`
  原样迁移为 `test/perf.test.ts`（直吃 src TS，断言与输出不变）。
- **守卫补盲**：`biome-profile-guard` 改用 tsgo（`typescript` 已从依赖移除，fresh install
  下旧守卫自身失效）；快照淘汰守卫扩展覆盖 `*-check.mjs`（此前只扫 `.cjs`，
  `perf-check.mjs` 因此漏网），`test:snapshot` 判定改词边界避免误伤带后缀入口。
- **CI 与 verify 链对齐**：阶段 1 补入 `check:docs` / `test:ci-suites` / `test:options-preload` /
  `test:biome-guard` / `test:snapshot-retired`，消除「本地 verify 与 CI 执行集不一致」的同类盲区。
- **文档漂移修正**：README / ARCHITECTURE / TESTING 群系计数 18/19 → 20（对齐
  `BIOME_PROFILES` 真源 20 键）；9 处指向已删除 `-check.cjs` 的引用改为对应 Vitest 文件；
  `check-docs` 新增「群系计数全量断言」与「文档引用的测试脚本必须存在」两项守卫。

### 兼容性

- 仅保证 main 旧档 `edits` 差分有效；未发布的 PR 测试存档 190~192 不做迁移。

### 验证

- `check:version` / `typecheck` / `verify:node` 与 CI `verify` 全绿。

## [1.6.0-beta.5] Issue 批次清理 + 春风内容整合 - 2026-11-29

### 修复与回归

- **gen 池逐位等价修复**：`workerConfig.ids` 此前只含驼峰别名键，Worker 侧按源名
  （`oak_log` / `coal_ore` 等）复刻生成器时解析落 0，gen 池产物缺矿石 / 缺树。
  构造器现记录全部「源名→id」映射并随 `workerConfig` 下发；新增
  `test/gen-hash-check.cjs` 常驻主线程与 gen 池 89 区块逐位哈希对比（#56）。
- **诊断**：`RuntimeDiagnostics` 新增 `chunks.configDrift`——已生成区块存在而
  `configReady` 不齐时报警（invalidateConfig 漏调检测），含注入式回归（#55）。
- **数值中心**：`LITTER` 提取进 `src/core/tuning.ts`，与 FOOD_VALUES / FIRE / WARMTH 对齐（#57）。
- **设置持久化闭环回归**：`test/options-persistence-check.cjs` 覆盖 fireSpread 与
  渲染类设置的「改 → 存 → 载 → 生效」闭环（#59）。
- **photo 生命周期事件**：CraftAPI events 补 `photo:enter` / `photo:exit`（#60）。

### 测试体系

- `test:logic` 遗留组 basketball、`test:services`（59 项）迁移到 Vitest 直吃 TS 源码（#52 / #53）；
- `check:tasks`（docs/agent/tasks 契约校验）挂入 verify 链（#61）。

## [1.6.1-alpha.1] 愿春风永续 - 2026-11-29

### 内容更新：风、花、蜂

- **风场系统**：新增 `src/world/wind.ts`（纯逻辑）与 `WindSystem`，把「风」提升为与天气同级的确定性环境轴——
  方向由季节 + 天数决定（春东 / 夏南 / 秋西 / 冬北，隔日顺时针偏一格），持续强度与阵风包络由
  seed / day / elapsed 推导。区块 shader、花粉粒子、生态规则共用同一份 `current`。
- **风摆升级**：`injectSway` 从单一各向 `sin` 升级为「风向弯曲 + 阵风波 + 每株相位/幅度哈希 + 高频花穗抖动」；
  花海沿风向低头，阵风扫过时整片起伏，相邻区块相位连续。
- **8 种新花卉**（插件植物 id 190~197 末位追加，旧存档 id 不变）：报春花 `primrose`（早春黎明蓄能）、
  鸢尾 `iris`（临水 / 雨天补能）、三色堇 `pansy`（异花传粉）、风铃草 `campanula`（强风沿下风播种）、
  波斯菊 `cosmos`（高秆大花 / 风传粉）、油菜花 `rapeseed`（蜜源 ×2）、翠菊 `aster`（秋季开花）、
  蜜蜂花 `bee_balm`（招蜂枢纽 / 蜜源 ×2）。每种都有独立 16×16 程序化纹理、能量特性与群系权重。
- **6 条新生态规则**：报春花黎明、鸢尾雨天、三色堇异花传粉、风铃草 / 波斯菊借风传粉、
  油菜花 / 蜜蜂花蜜蜂花园、翠菊秋季物候；`PlantRuleContext` 新增 `wind()`，规则可读风场采样。
- **蜜蜂**：新增 `bee` 实体（黄黑条纹 + 半透明双翼，飞行 / 日行），行为树节点 `BeeForage`
  负责「寻最近花 → 飞过去 → 悬停 1.6s 授粉 → 换下一朵」；白天在花旁刷新、同屏上限 4，
  夜晚 / 雨天清退；授粉经 `CraftAPI.botany.pollinate` 给花补能量并发出 `plant:pollinated` /
  `bee:pollinate` 事件。蜜蜂掉落蜂巢，4 蜂巢可合成蜂蜜（新食物 / 新物品 / 新配方）。
- **花朵视觉增强**：新增 `FlowerParticles`——白天在玩家附近的花朵顶部逸出花粉，随风漂移、缓慢上浮；
  破坏花朵时按花色爆开花瓣，开花 / 授粉有粒子反馈；shader 对非染色十字面植物做逐株色相抖动，
  同一片花海不会是同一种蓝紫色。

### 工程修复（按评估报告还债）

- **图集扩容**：`GRID` 16 → 32（256 → 1024 槽），解决 8 种新花 + 蜂巢 / 蜂蜜把旧图集用满的问题；
  UV 尺寸由 GRID 推导、shader 走 uniform，顶点布局不变。
- **图集增量重绘**：`registerTile` 改为只画单张 tile（`paintOne`），不再每注册一张就全量重绘 256 格；
  只有构造 / `resetTiles` 才全量。
- **文档一致性门禁**：新增 `scripts/check-docs.mjs` 与 `npm run check:docs`，机械校验版本、
  方块 / 群系 / 植物数量、id 分配、测试清单与 CHANGELOG 落款，挂入 `verify` gate 阶段。
- **方块 id 预算守卫**：新增 `test:block-id-budget-check.cjs`（`npm run test:ids`），
  固定「内置 169 / 最大 189、插件 22 / 最大 197、下一个内置从 198 起、240~255 紧急预留」账本。
- **日志前缀**：`chunkManager.ts` 六处 `esher]` 修正为 `[mesher]`。
- **暂停仪式去重**：`main.ts` 抽出 `pauseForPanel()`，7 处手写「暂停 + 释放指针锁 + 发事件」收敛为一处。
- **设置扇出补漏**：`applyAllSettings()` 补上 `weather.enabled`，导入 / 重置设置后天气开关现在真的生效。
- **编译器锁定**：`@typescript/native-preview` 从 `^7.0.0-dev...` 改为精确版本，避免 `npm install`
  拉到行为不同的 nightly；`orientation-gate` / `crack-overlay` 两个测试改为直接 require tsgo 快照，
  移除仓库里第二套 TypeScript 5.6.3 编译器（`typescript` devDependency 已删除）。

### 机制深化与审查修复（1.6.1-alpha.1）

- **蜜蜂引力**：`PlantTrait.beeAttract`（0~8 格）——寻花评分按 `距离² − 引力²` 扣减，
  蜜蜂花 7 / 油菜花 4 / 向日葵 4 / 蜜星花 4 / 波斯菊 2 / 薰衣草 2；
  `nearestFlower` 同时做三项审查修复：未生成区块列廉价跳过、水生花卉（月莲类）不参与寻花、
  y 扫描收窄到地表上 0~2 格。
- **蜜蜂-花正循环**：`bee-garden` 规则在蓄能 ≥90 时以 6% 概率向邻格扩散新株——
  蜜蜂授粉补能 → 蜜源花扩散 → 新株再吸引蜜蜂，花海会随时间缓慢生长。
- **花田条带**：`planFlowerCluster`（纯函数）以 5 格聚类单元在 flower_forest 铺设
  「同一种花的色块」，单元内同一花色、跨单元切换；聚类为显式装饰，不占 planSpawn 散布预算，
  生成顺序无关、可复现。
- **蜜蜂 AI 加固**：目标花每帧用 `api.isFlower` 复核，被挖掉立即重寻（不再对空气授粉）；
  前下方两格被实心方块挡住时侧向绕行并抬高目标；无花漫游时六成概率沿「花田记忆」漂回上一朵花的方向。
- **雨雪随风斜飘**：`WeatherParticles.setWind` 接入风场真源，雨丝按风向斜落（推力 2.4）、
  雪花被风推得更飘（1.0）；F3 面板新增「风」一行（方向 / 强度 / 阵风 / 蜜蜂数）。

### 口径

- 内置方块 id 上限仍为 **189**，旧存档 id 不变；本轮 0 新依赖。
- 插件植物共 **22** 种（新增 8 种花卉），生态规则共 **16** 条 + 凋落物循环 1 条。
- 新增测试：`test:wind` 34 项、`test:bee` 27 项、`test:ids` 10 项；均挂入 `verify` / `verify:node`。

## [1.6.0-beta.4] - 2026-11-29

### 文档重构

- 入口索引 `AGENTS.md` 瘦身为命令 / 地图 / 硬规则摘要，细则统一落 `docs/`；新增 `docs/README.md` 活文档索引。
- `docs/ARCHITECTURE.md` / `docs/TESTING.md` / `docs/PROJECT-EXPERIENCE.md` / `docs/releases.md` / `docs/agent/RUNBOOK.md` 按现行口径重写，硬规则拆为 `docs/experience/` 6 个主题子页；历史 plan / spec 移入 `docs/archive/superpowers/`。
- `docs/TESTING.md` 补 `test:litter` 入口与生态扩展职责说明；`verify` / `verify:node` 链均纳入新测试。

### 树木形态差异化

- 白桦树干 5~7 → 6~9，改用窄长渐尖冠（冠幅 1~2、顶端收单点），不再与橡树共用圆冠。
- 橡树改为低矮宽厚阔冠（中段半径 3、多一层冠幅），与白桦形成明确剪影反差；其余树种造型注释补齐，生成逻辑不变。

### 四种功能花卉

- 插件植物 id 185~188 末位追加：靛铃草 `indigo_bell`（靛蓝染料）、薄荷草 `mint_herb`（薄荷药草 + 秋落叶）、蜜星花 `nectar_star`（花蜜 ×2 + 半径 4 根系枢纽）、夜光兰 `lumen_orchid`（自发光 9 + 夜间开花）。
- 各花有独立产物、纹理与群系权重，不挤占 `plains` / `beach` 既有选种；插件 id 185~188 与后续簇花 189 末位追加，旧档 id 不错位。

### 生态模拟增强

- 新增 `src/world/litter.ts`（纯函数）：沉积 / 同格合并与上限、按拍分解、`tickLitterAt` 定向推进、`cycleLitterAt` 回田；插件只订阅 `plant:grow`（`kind='decay'` 即凋零）沉积，不修改核心 botany。
- 新增竞争规则（同类四邻 ≥3 时按土壤肥力扣能）与季节物候规则（冬季休眠失能、秋季低能触发 `kind='decay'` 落叶）。
- 回归：新增 `test:litter`，扩充 `test:botany-rules` 至 14 种植物 / 11 条规则的 id、产物、群系权重与闭环断言；两者挂入 `verify`。

### 花之森林群系

- **第 19 个群系「花之森林」**：花丘地形（确定性抬升 1~3 格）与高密度多色花床，花丘签名花由 `stageDecorate` 显式种植。
- **可采集签名方块**：末位追加 `bloom_cluster`（簇花，id **189**；181~188 已被插件植物占用），一 tile 绘多朵小花，破坏掉落自身。
- **契约保持**：旧群系谓词与相对顺序、旧方块 id 与图集索引不变；0 新依赖、0 新生成阶段。

## [1.6.0-beta.3] - 2026-11-28

### 摄影模式

- **自由相机取景**：按 P 进入摄影模式，WASD / 方向键平移、空格 / Shift 升降、拖拽 / 鼠标转向、滚轮改 FOV；水平位置限制在已加载区域内。世界继续模拟，只冻结玩家与昼夜时刻 / 天气预览，退出一律还原，不写存档、不标脏、不改区块加载中心。
- **覆盖层与截图**：HUD 隐藏并显示取景信息（坐标 / FOV / 群系 / 季节 / 天气 / 时刻），可切换时段预设、天气、水印；截图在引擎渲染后同帧经离屏 canvas 导出 PNG，`CraftAPI.photo` 暴露运行时状态，`lastDataUrl` 供控制台 / 自动化测试读取。
- **引擎与存档**：新增同帧 `onAfterRender` 钩子与 `cameraOwner` 相机归属标识；摄影模式期间 `collectSave()` 用 `savedDayTime` / `savedDayCount` 快照，避免预览时刻串入存档。
- **诊断**：`DiagnosticSnapshot.photo` 可选字段与 `photo-camera-owner` 检查；激活时相机归属必须是 `photo`，非激活时不得为 `photo`，旧快照缺字段时跳过。`test/diagnostics-check.cjs` 增加 4 组注入回归，`test:photo` 与浏览器实景断言覆盖运行时行为。
- **口径**：摄影模式本身 0 新方块 / 0 地形改动 / 0 新依赖；`RELEASE` 保持 `v1`，版本单一来源仍为 `src/core/version.ts`。

### 内容更新（静态结构探索）

- **三类结构**：`src/world/structures.ts` 纯数据模板 + 16 群系村庄配色板；`DefaultGenerator` 新增第 5 阶段 `structures`，按世界网格哈希生成村庄小屋 / 废弃矿井 / 地牢，跨区块裁剪沿用树木的确定性做法。
- **硬规则保持**：0 新方块 id（总数仍 165、最大 id 177）、0 新依赖、无矿石 / glowstone 入结构、Worker 由 `workerConfig` 自动逐位复刻；群系与出生点按整座结构判定，避免海岸 / 接缝半座。
- **回归**：新增 `test:structure`（21 项：模板纯度 / 确定性 / 跨区块连续 / 群系与出生点守卫 / Worker 一致性），挂入 `verify` 与 `verify:node`。

## [1.6.0-beta.2] - 2026-11-28

### 性能优化（PR #36）

- **渲染调度三段优先级**：`ChunkManager` 派发拆为首次网格化 → 视野内边界刷新 → 视野外刷新（每帧限 2），视锥外派发占比 62% → 24%，缓解移动时 pop-in。
- **地形生成 Worker 化**：独立 gen 池只算 `data`，光照初始化留主线程；同 seed 89 区块逐位哈希 0 差异，单区块落地 3.35 → 1.15 ms。
- **帧预算 governor**：近窗 p75 判定、降快升慢、探测实测刷新率；设置页新增「动态分辨率 / 目标帧率 / 生成线程」，`高/均衡/省电` 三档仍固定倍率不参与。
- **实测**（SwiftShader 高速移动）：chunks 系统 14.45 → 4.41 ms/帧，建几何 0.62 → 0.13 ms/帧，派发快照 p50 0.50 ms（p99 17 → 11 ms）。

### 依赖安全升级

- 直接依赖升级：vite 5.4.11 → 6.4.6、vitest 2.1.9 → 5.1.2、puppeteer-core 23.11.1 → 25.19.0，配套插件 `vite-plugin-singlefile` 2.3.4 / `vite-plugin-pwa` 1.1.0；`package.json` 新增 `overrides` 锁定传递依赖。
- `npm audit` 高危 / 严重漏洞清零（剩 3 个中危来自 workbox 链，需强制降级才能消除，保持现状）；vite 6 构建、vitest 5 全量 173 项、`verify:node` 均通过。

### CI 修复

- `verify` workflow 拆为 7 个命名阶段，改用镜像自带 google-chrome / Chrome for Testing，弃用不稳定的 snap `chromium-browser`。
- 修复阶段 7 的 Xvfb 作用域 bug：整条浏览器测试链包进同一个 `xvfb-run` 会话，避免 `test:options/mobile/visual` 丢失 `$DISPLAY`。

## [1.6.0-beta.1] - 2026-11-28

### 多 PR 收敛

- **单一 PR #35**：把开放的 #34（AI 节点类型收紧）、#20（画面 / UI 还原开关）、#23（Java 1.20 HUD / 横屏）合并为一个 PR 后合入 main；#26 已随早前的 consolidate 合入 main，单独关闭。
- **冲突处理**：#20 / #23 的多数内容已被 main 的后续实现吸收，冲突统一保留当前分支较新实现；按「大二进制不入库」硬规则未纳入 #23 的 4 张截图（其中 1 张 >1 MB）及重复说明文档。
- **AI 类型修复**：合并后 `conditions.ts` 两处构造分支改为按 `string` / `number` 窄化，typecheck 恢复 0 error。

### 审查修复与测试

- **天候开关**：`ColdSystem` 新增 `enabled` 上下文，关闭「天气与季节」后冬季 / 夜晚惩罚也一并停止，不再继续触发冻伤。
- **冷色提示**：低温暖 + 恶劣天气时给 `#warmth-glow` 设置可见度下限，避免在最需要提示时因透明度接近 0 而看不见。
- **覆盖补齐**：新增 `test:weather`（26 组：确定性派生 / 变暗因子 / 闪电 / 指数逼近 / 环境惩罚 / 冻伤节拍 / ColdSystem 开关），诊断组新增 3 组天气因子与双通道一致性注入回归；两者挂入 `verify` 与 `verify:node`。

### 验证

- `npm run check:version` 一致；`python3 docs/agent/validate.py` 30 张任务卡 FAIL 0；`npm run verify:node` EXIT 0；CI `verify` 双轨通过。
- 浏览器实景组仍受限于本环境无可用 Chromium，未在 release 前本地执行。

## [1.6.0-alpha.1] - 2026-11-27

### 四季与天候

- **确定性天候**：新增 `weather.ts` / `weatherSystem.ts`，按 seed + 天数 + 温度 + 季节派生晴 / 雨 / 雪 / 雷暴，指数逼近平滑切换；闪电节拍与预警可复现。
- **统一变暗源**：`WEATHER.darkness` 作为方块光 / 实体光 / 粒子共用的唯一天气因子；`chunkDarkness` / `entityDarkness` 进入运行时诊断，避免两套通道漂移。
- **寒冷与冻伤**：新增 `cold.ts`，恶劣天气 / 冬季 / 夜晚按温暖值累积惩罚，有遮蔽时减半；低于阈值定期触发 `freeze` 伤害，护甲按 `DamageKind` 过滤。
- **表现与设置**：新增 `weatherParticles.ts`（雨 / 雪 / 闪电）与 HUD 指示；设置页新增「天气与季节」开关（关闭后平滑回晴）。

### 审查修复

- **插件生命周期**：修复 setup 取消后并发 enable 重复初始化 / teardown 被 drain；manifest 可变字段注册期防御性拷贝；`reload()` 失败不再谎报成功；`install()` 权限表与 `register()` 对齐。
- **世界 / 渲染**：主线程回退路径遵守液体 N4 未知邻居规则；视距外脏标记暂存并靠近时回队，滞留网格不再永久保留旧配置；透明排序重开强制重排。
- **玩法 / 存档**：熟浆果丛采集保留扣除后的储能；挖掘品系植物发放附加产出；快捷栏满不吞持有物；完全吸收的攻击不赠送无敌帧；存档 `slot` 拒绝小数；版本限定依赖诊断不再误报。
- **工程规范**：`showcase.webp` 压至 685 KB（<1 MB）；版本文档改为引用唯一版本源；`.test-build/` 加入 `.gitignore`。

## [1.5.6-alpha.1] - 2026-11-27

### 合入剩余内容

- **A2-5 核心接口**：`DamageKind` 透传、四个玩家扩展点、插件存档袋与 `PanelHost`，新增 `test:hooks`。
- **火光与饥饿**：营火 / 灯笼 / 蜡烛 / 火焰方块（id 174~177）、火焰蔓延、饱和度、温暖系统、远端熔炉与营火直接烤，新增 `test:perf` / `test:vitest`。
- **WASM 后端自适应**：`chooseNoiseBackend` / `resolveWasmMode` 与基准诊断，新增 `test:wasm-choice` 等。
- **版本**：`VERSION` 推进至 `1.5.6-alpha.1`，`package.json` / README 同步。

### 内容更新（c5ae5b3 / 76bc731）

- **铜材料链**：新增方块 `copper_block`（id 165）与铜锭 ⇄ 铜块双向合成；铜工具 4 条按模板生成、
  铜锄 1 条，合成配方 49 → 58。装备新增 `copper` 档位（攻击 5 / 挖掘 5 / 耐久 190，
  数值介于石与铁之间，既有档位不变），装备配方 36 → 41。
- **金合欢 / 樱花树种闭环**：原木（id 106 / 108）与树叶已有，补齐 `acacia_planks`（166）、
  `cherry_planks`（167）、`acacia_sapling`（168）、`cherry_sapling`（169）。原计划的 159~163
  因插件植物占用 159~164 而后移，插件植物 id 未动、旧档不错位。图集新增 6 个 painter
  全部追加在末尾，既有 tile 索引不变。
- **熔炼补齐**：新增 `cobblestone → stone`，熔炼配方 11 → 12。`clay → brick`、熟兔肉、
  熟鸡肉因对应物品 id 不存在，本次未纳入实现。
- **口径**：内置方块总数 152 → 157，最大 id 169。
### 新增（群系扩展 · 2026-11-22）

- **11 → 18 群系**：`BIOME_PROFILES` 与 `BiomeId` 末尾追加 7 个群系——jungle、snowy_tundra、mushroom_grove、bamboo_grove、dark_forest、birch_forest、snowy_taiga；全部复用现有方块（0 新 id / 0 新 tile），各自配置表层 / 填充 / 植物 / 树种 / 花圃 / 洞穴植物。
- **气候级联**：`base()` 在旧 11 条谓词一字不改的前提下插入 7 条判定，代码注释留存逐条抢占台账；可达性实测 seed 777 需 ±12 区块（±192）覆盖全部 18 群系，未改气候阈值。
- **botany 联动**：6 个既有插件植物（id 159~164）补 22 条新群系 spawn 权重，未加新植物 / 品系。
- **已知限制**：frost_bloom 在雪原群系的权重被既有 frostline 规则衰减（本轮按范围锁定未改规则）。

### 性能（mesher 热点 · 2026-11-22）

- **Greedy 网格化提速 6.95×**：`mesher.ts` 内层循环标量化 + `meshTypes.ts` 几何缓冲 typed array 化（`packMesh` 用 `subarray(0,length)`）；本机 24 区块基准 142.561 → 20.505 ms/区块，输出 SHA-256 逐字节一致，`test:mesher` 61 项绿。
- **新增 `verify:node`**：完整 verify 链去掉三个浏览器步骤、保留 `test:mobile`，本机可全绿；`p95<33ms @ 默认移动设置` 记为待浏览器验证目标（见 `docs/EXPERIMENTS.md` §9）。
- B.3（合并两次全量扫描）因威胁逐字节一致且目标已超额达成，未执行。

### 新增（植物杂交品系 · minecraft-web-replica-botany）

- **品系系统**：新模块 `src/world/plantStrains.ts`——品系是挂在既有植物方块上的数据层（生长耗能 / 开花阈值 / 采收产出 / 耐阴覆盖），不新增方块与物品注册；`STRAIN_ORDER` 存档顺序只允许末尾追加（与 `BIOME_IDS` 同纪律）。
- **自然杂交**：成熟植株旁存在组合表匹配的另一株成熟植物、满足土壤养分 / 雨天条件且附近有空位时，随机刻小概率长出带品系的后代；全部随机走 Botany 确定性 rng。首批 5 条组合：大穗小麦、莓穗、藤莓、霜酿葡萄、金穗小麦（隐藏）。
- **存档 V2**：`serializeEcology` 升级为 `v:2`（追加 `strains` 表，plants / soil 形状不变）；`restoreEcology` 同时接受 v1 旧档（迁移为无品系）与 v2，越界品系下标静默丢弃。破坏植株即清除品系。
- **品系附加产出**：`PlantHarvest` / `PlantBonus` 支持可选 `extra`（莓穗额外掉甜浆果、金穗小麦掉花蜜），采集结算在 `player.harvestPlant` 入库。
- **测试**：新增 `test:crossbreed`（17 项，挂入 verify 链）；`test:plant-energy` 的存档版本断言随契约升级为 v2。

### 说明（杂交品系）

- 杂交逻辑作为 Botany 内置 tick 实现而非 `PlantRule` 插件：小麦 / 浆果丛走内置随机刻分支，插件规则不会为其分派；组合表与品系数据全部隔离在新文件，对 botany.ts 的改动收敛在少量挂钩点，便于合并回上游。

### 内容更新（更多生物 / 弓箭 / 沙石）

- **三种新生物**：苦力怕（贴近自爆、掉落火药）、蜘蛛（更快更远、掉落线）、鱿鱼（水中悬浮、掉落墨囊）；模型 / 行为树 / 夜间生成池与近岸水域生成一并接入。
- **弓箭远程战斗**：新增弓 / 箭 / 线 / 火药 / 墨囊 / 燧石物品与像素纹理；`燧石 + 木棍 + 羽毛 → 4 箭`、`3 线 + 2 棍 → 弓`（需工作台），砂岩可烧炼为平滑砂岩。新增箭矢投射物系统：沿视线飞行、重力下坠、命中实体走 `Entity.hurt` 并造成伤害、命中方块即消失、到期回收；右键射击消耗箭，创造模式无限。
- **砂岩家族**：末位追加平滑 / 錾制 / 切制 / 红砂岩四种方块（id 170~173：159~164 留给插件植物、165~169 为铜 / 树种方块，既有 id 不动），沙漠地层按深度自然生成砂岩层；新增对应纹理与合成配方。
- **测试**：新增 `test/content-update-check.cjs`（`node test/content-update-check.cjs`，需先 `npm run test:snapshot`），覆盖砂岩 / 弓箭 / 生物 / 投射物；同步方块总数（161）与 id 断言。

### 新增（移植 PR #23 优良部分）

- **Java 1.20 HUD/UI**：深灰石板面板、立体按钮与悬停 `» «` 记号（修复了原 PR 中伪元素宽度恒为 0 导致记号不可见的缺陷）；新增标志性经验条（`HUD.setExperience(level, progress)` 为视觉占位，当前无调用点）。
- **横屏模式（实验性内容）**：锁定横屏 + 宽屏 HUD 重排 + 竖屏「请旋转设备」提示；提示卡片提供「关闭横屏模式」按钮（修复遮罩盖住设置页无法退出的缺陷）；提示显隐只由当前方向与开关决定，锁定成功后转回竖屏可重现（修复原 PR 的陈旧锁状态缺陷）。
- **设置修复**：重置全部设置时移动端 `autoJump` 不再被关；导入 / 重置会把 experimental 推送到 WASM 内核与插件载体；死亡界面文案随「死亡保留物品」开关动态显示；experimental 注释改为「即时生效」。

### 说明

- 未移植 PR #23 的 >1MB 截图与其自带变更文档（截图违反「大二进制不入库」硬规则；文档中的临时验证声称无法复现）。
- 浏览器回归断言已补进 `test/options-check.mjs`；本机无可运行 Chromium，`test:options` / `test:visual` / `test:smoke` 留待 CI 执行。

## [1.5.4] - 2026-11-22 · 火光与饥饿（融合远端熔炉烧炼）

### 新增

- **火光方块地基**：新增 4 个内置方块（显式 id 174~177，末位追加）：营火 `campfire`(174，`slab`，光 15)、灯笼 `lantern`(175，`slab`，光 15)、蜡烛 `candle`(176，`candle`，光 9)、火焰 `fire`(177，`cross`，光 15，不可破坏、无掉落)。`BlockShape` 扩展 `'slab' | 'candle'`；`mesher.emitFace` 支持任意盒 `bounds` 并新增 `emitBox`，`meshSource.toMeshDef` 透传形状，`icon` / `makeBlockGeometry` 支持子盒；补齐此前缺失的 `furnace_top` / `furnace_side` 纹理。方块总数 165 → 165。
- **完整饱和度**：`ItemDefinition.saturation` 与 `SurvivalState.saturation`（0~20）；进食叠加饱和度且不超过当前饥饿值，消耗（exhaustion 每满 4）先扣饱和度再扣饥饿，回血额外要求 `saturation > 0`；存档往返与旧档缺省满值；HUD 饥饿条 `satiated` / `drained` 视觉。数值集中在 `tuning.ts` 的 `FOOD_VALUES`（16 种可食物，`saturation = food × 0.6`）。
- **火焰系统**（`src/world/fire.ts`）：`campfire` / `fire` 双热源，6 邻真实蔓延（邻格本身可燃则直接引燃，正下方支撑除外；空气格下方实心可燃亦可引燃），寿命熄灭（默认 18s ±30%），失去支撑自熄；玩家与生物站在火 / 营火上每 0.5s 受 1 点火焰伤害（实体由系统自管计时，因 `Entity.hurt` 无无敌帧）；刷怪落点 3 格内有火 / 营火则该次生成失败；火焰粒子与 `fire:ignite` / `fire:extinguish` 事件、音效 `crackle()`。可燃表 `FLAMMABLE` 103 条。设置项 `fireSpread` 默认开启，设置页「实验性玩法」组可关（关闭时只熄灭不蔓延，火焰与伤害仍在）。
- **熔炉与烹饪（融合远端）**：熔炉本体采用远端 `src/player/smelting.ts` + `src/ui/furnace.ts`（per-block 三槽 `input/fuel/output` + `burn/burnMax/progress`，10s 烧一件，燃料表 `FUEL_UNITS`，破坏 `take()` 掉落，状态入存档 `SaveData.furnaces.cells`）；扩展 `rabbit_meat → cooked_rabbit` 配方与 `crafting_table` / `bookshelf` 燃料。营火为无燃料「直接烤」（`src/ui/campfire.ts` 两槽面板，点输出即烤，可烤物判定与熔炉共用 `smeltOutputOf`）。熟肉数值统一到 `FOOD_VALUES`（熟牛 / 熟猪排 8、熟兔肉 7）。新增配方：8 圆石 → 熔炉、圆石×3 + `#log`×3 + 煤×1 → 营火。
- **温暖状态**（`src/world/warmth.ts`）：靠近热源（火 / 营火 / 灯笼 / 蜡烛 / 燃烧中的熔炉）温暖值 0~100 上升、远离下降；温暖达标（≥50）时回血饥饿门槛从 18 降到 14；HUD 火焰细条 + 全屏暖光；存档往返。
- **测试**：新增 `test/fire.test.ts`、`test/warmth.test.ts`、`test/survival-saturation.test.ts`、`test/campfire.test.ts`（Vitest）；`test/smelting-check.cjs` 扩展兔肉配方与新燃料；`terrain-system-check` / `botany-rules-check` 的方块总数 152→156。

### 说明

- 本版本在远端 `main`（含 1.5.3 行为树 AI、「矿物→材料→熔炼」闭环，以及 1.5.4-alpha.1/2 的篮球物理、移动端原版 UI、挖掘裂纹覆盖层）之上完成 rebase 并融合；熔炉部分按「以远端为准」：删除本地 `src/world/furnace.ts` 与 `src/ui/cooking.ts` 的熔炉实现，保留营火直接烤并改用 `smeltOutputOf` 判定，`save.ts` 采用远端 `furnaces.cells` 存档格式。
- 冲突处理：`mesher.faceVisible` 同时保留远端 N4「邻居来源未知时液体不生成虚假水面」与本地子盒 `bounds` 剔除（`emitBox` 补上 `isKnown` 判定）；`entity.ts` 火焰灼烧与篮球物理并存；`verify` 链合并为「远端全链 + `test:vitest` + `test:perf`」共 36 步；CHANGELOG 保留 `1.5.4-alpha.1` / `1.5.4-alpha.2` 两条预发布记录，本版为 1.5.4 收口。
- `package.json` / lock 以远端为准（jsdom `^30.1.3`），保留本地新增的 `test:vitest` 与 `test:perf` 脚本。

### 验证

- `check:version` 三处一致（`VERSION=1.5.4` / `package.json` / README；`RELEASE=v1`）；`typecheck` 0 error；`lint`（Biome）0 error；`build` 通过。
- `npm run verify` **36 步全绿（exit 0）**，浏览器实景组同时通过：`test:smoke` 125/125、`test:options` 67/67、`test:visual` 21/21、`test:mobile`（旋转引导 11 + 手感 19 + 裂纹 10）。
- 关键组计数：`test:vitest` 173 项（fire 21 / warmth 14 / survival-saturation 8 / campfire 5 / ai 47 / logic 15 / terrain 15 / crafting 48）、`test:mesher` 70 项（含 slab / candle 盒几何与 N4 未知来源液面）、`test:smelting` 35 项、`test:services` 59 项、`test:terrain-system` 90 组。
- `test:perf`：64 个营火、200 拍实测，蔓延开 0.544 ms/拍 vs 关 0.497 ms/拍（1.09×），远低于 5 ms/拍上限。

## [1.5.4-alpha.2] - 2026-11-22 · 审查清理

### 修复

- `verify` 去重：`test:mobile` 不再重复执行 `test/visual-check.mjs`（原本与 `test:visual` 各跑一次）。
- 文档一致性：篮球事件注释与 `test/basketball-check.cjs` 头部的过期「v1.5.2」字样改为版本无关措辞。
- 移动端投掷键图标由「圆圈 + X」换成篮球线条，与 aria-label「投掷篮球」一致。
- 创造模式拾取篮球时 `addItem` 不入库，现仅在确实入库时提示「篮球已收回」。
- 还原 PR #24 中 12 个文件被意外从 `100755` 改成 `100644` 的权限位。

### 流程 / 验证

- 修复提交 `2cf0528` 的 `verify` CI 全绿（含浏览器实景组）；版本推进 `1.5.4-alpha.1 → 1.5.4-alpha.2`，预发布标签 `v1.5.4-alpha.2`。

## [1.5.4-alpha.1] - 2026-11-22 · 篮球物理与移动端原版体验（PR #24）

### 新增

- **世界内篮球**：可拍可投的篮球实体（`src/entity/basketball.ts`），弹跳 / 滚动物理、走近拾取、程序化模型与音效；创造模式快捷栏无限取用。
- **原版 UI 与触控**：`vanillaUI` 默认开启，按钮 / 布局高仿 Java 1.20；触屏控件改为 PE 风格圆角方形按键 + 方形底盘摇杆。
- **移动端**：PWA 锁定横屏 + 竖屏引导兜底；10 阶段程序化挖掘裂纹覆盖层（`src/gfx/crackOverlay.ts`）。

### 修复

- 水体渲染穿透：区块边界未知邻居保守不生成水面。
- 背包 / 快捷栏点击穿透（`pointer-events`）与自动保存提示遮挡快捷栏。
- 移动端设置页触控目标补足到 44px，满足既有无障碍断言（合并期修正，未放宽测试）。

### 流程 / 验证

- PR #24 由旧基线 rebase 到最新 main，解决 `src/ui/hud.ts` 设置说明冲突；rebase 同时带入 main 的 jsdom 25.x 修复，消除 Node 20 下 undici 8 导致的 `verify` 红。
- 修复后 PR #24 两条 `verify` CI 全绿（含浏览器实景组），随后合并入 main（合并提交 `5a3ac25`）。
- 版本：`VERSION=1.5.4-alpha.1` / `RELEASE=v1`，预发布标签 `v1.5.4-alpha.1`。

## [1.5.3] - 2026-11-21 · 实体 AI 系统（行为树）

### 新增

- **AI 系统（方案 A：数据驱动行为树）**：新增 `src/ai/` 模块（Node/Blackboard/AIContext/composites/decorators/conditions/actions/Perception/BehaviorTree/registry/AIComponent/AIService），节点只依赖 `TickContext` 接口，不 import three / World / DOM；副作用经 `ctx.events` / `ctx.api` 发送。
- **行为树 JSON 配置**：`src/ai/behaviors.ts` + `behaviors/*.json` 为猪/羊/僵尸/骷髅提供行为树配置；猪/羊 wander，僵尸/骷髅 chase+attack+wander，与 v1.4.9 行为等价。
- **AIService 集成**：主循环每帧调 `aiService.update(dt, frameCtx)`，分帧预算 2ms；`EntityManager` spawn/despawn 时 attach/detach AIComponent；`Entity.update` 委托 AI 黑板决策（移动/攻击）。
- **测试**：新增 `test:ai`（53 项断言，覆盖节点状态/复合/装饰器/条件/动作/BehaviorTree JSON 编译/AIService 生命周期/4 种生物行为树冒烟）并挂进 `verify` 链；`validate.py` 新增 AI 系统 11 个契约关键词。

### 说明

- 确定性：AI 随机性走 `mulberry32(hash(worldSeed, entityId, label))`，无新增 `Math.random`；既有实体游荡/生成坐标的 `Math.random()` 技术债不动。
- 方块 id / 纹理不变；运行时唯一依赖仍为 three。

## [1.5.2] - 2026-11-21 · 内容体系完善（正式版）

### 新增

- **新动物**：牛 / 鸡 / 兔三种被动动物加入加权生成表（`ANIMALS` / `BREED_FOODS`，权重来自 `dropHash`）；猪 / 羊既有数值原样搬入。新动物掉落全部带 `item:` 前缀（皮革 / 牛肉 / 鸡蛋 / 羽毛 / 兔肉），与既有物品同键可堆叠。
- **繁殖**：猪 / 羊 / 牛 / 鸡 / 兔五种被动动物均可喂食进入求爱窗口，半径 8 格内同类成体双亲冷却结束后产幼崽，幼崽 120 秒长成（0.55 缩放）；择偶按实体 id 升序稳定选择，同种子同状态可复现。食物白名单与所有数值集中在 `src/core/tuning.ts`。
- **可见悬浮掉落物**：新增 `src/entity/droppedItem.ts`（`DropManager` / `DroppedItem`）与纯逻辑 `src/world/dropLogic.ts`；掉落物以小方块实体弹出、浮动自转，0.8 格内同类合并（上限 999），仅限 `playing` 推进 age，超时 / 掉出世界消失，入水终端下沉 `-waterSink` 且水平 `exp(-8*dt)` 衰减、出水恢复重力；拾取回背包并带粒子 / 音效反馈，**不进存档**。散开偏移由 `scatterOffset(seed, source, index)` 用 `dropHash` 生成。
- **物品与配方闭环**：煤矿石改掉 `item:coal`（1~2），新增 6 种物品（煤炭 / 皮革 / 牛肉 / 鸡蛋 / 羽毛 / 兔肉）与对应图集纹理（追加在末尾，既有 tile 索引不变）；新增「煤炭 + 木棍 → 4 火把」配方（`torch_fuel`）。**方块总数 152（原 141 基线 + v1.7.0 内容植物扩充 11 种，内置 id 到 177），本分支不新增方块**。
- **测试**：新增 `test:drop`（9 项：确定性散开 / 拾取半径与延迟 / 同类合并异类不合并 / 超时与掉出世界 / 入水出水 / 暂停不推进 age）并挂进 `verify`；`validate.py` 增加阶段-B CHECK。

### 说明

- 确定性硬规则范围澄清：只约束掉落判定（禁止在掉落路径写 `Math.random`，散开 / 加权抽取走 `dropHash`）；既有实体 AI 的游荡 / 生成坐标 `Math.random()` 属技术债，本轮不动。运行时唯一依赖仍为 three。

### 验证

- `check:version` 三处一致（VERSION 1.5.2 / `package.json` / README；`RELEASE=v1` 正式版）；`typecheck` 0 error；非浏览器回归链（含 `test:drop`、`test:crafting`）全绿；`python3 docs/agent/validate.py --strict` 0 FAIL / 0 WARN。浏览器实景组 `test:smoke` / `test:visual` / `test:options` 因本机无可用 Chromium 未执行（用户决定放弃），故未宣称 `npm run verify` 全绿。

## [1.5.2] - 2026-11-21

### 新增（整合自 AtomGit v1.6.0 植物扩充线）

- **画面调参**：收敛黄昏过曝、云体积化、树叶镂空与星空；属受控实验硬规则 #14 范围，已在 Release Notes 标注需在 CI 复核。
- **28 种新植物（内置 id 120~147 末位追加）**：温带花甸（薰衣草 / 金凤花 / 勿忘我 / 万寿菊 / 毛地黄 / 蜀葵 / 紫罗兰）、林下阴湿（林地银莲花 / 野蒜 / 风信子 / 常春藤 / 荧光苔）、雪线花卉（雪滴花 / 雪绒花 / 雪莲 / 番红花 / 高山龙胆）、沙漠旱生（丝兰 / 沙漠金盏 / 幽灵花）、海岸盐生（海滩草 / 海石竹）、水生（浮萍 / 海葵 / 红藻）、洞穴发光（月光花 / 荧光蕨）。
- **成片花圃与植被表现力**：`BIOME_PROFILES` 新增 `flowerBeds` 按群系生成同色系花团；植物高度分层、世界坐标风摆动画、新花卉像素贴图；新植物接入能量体系与随机刻（常春藤垂挂 / 浮萍铺水 / 发光植物暗处扩散）。
- **装备与掉落**：猪 / 羊新增皮革掉落，装备非堆叠拾取接入背包；插件 6 种植物 id 顺延 159~164（内置方块扩充后）（`lavender` 更名 `thistle`）。
- **展示资源**：首屏演示 GIF 换 animated WebP（6.5MB → 2.8MB），确立「大二进制不入库」规则。

### 修复（整合自 v1.5.1 收尾线）

- 冰面内部面剔除、竹子扩繁坐标、AABB 碰撞切向、音效缓冲 3s、输入脱困/触摸守卫、手柄映射、存档数值范围校验、光照缓存失效、Worker 重建配置下发。

## [1.5.2-beta.1] - 2026-11-21

### 新增

- **季节与天气**：`src/world/ecology.ts` 提供 6 日一季的纯函数历法与 seed 派生的天气；季节 / 天气倍率按 solar / hydro / fungal 三代谢调制正向蓄能与生长概率，默认 spring/clear 对旧行为逐值中性。`Sky` 新增 `dayCount` 与 `setTime`。
- **确定性掉落**：`src/world/drops.ts` 的 `rollDrops()` 替代玩家 / 实体掉落里的 `Math.random`，支持 chance / 数量区间 / 昼夜 / 群系条件；`DropSpec` 增 `min/max/nightOnly/biome`。
- **土壤养分 + 肥料**：`src/world/soil.ts` 懒初始化 100 的第二资源；`grow()` 成功才扣、枯萎 / 破坏归还；新增 `item:fertilizer`（+35 养分）与 `item:bone_meal`（+55 养分且 +15 能量），`plant:soil` 事件与 F3 `soilAvg` 观测。
- **堆肥桶**：9 个方块（id 110~118，末位追加），等级编码进 block id 借 `world.edits` 持久化；`src/world/compost.ts` 提供 `levelOf/nextId/harvestOf`；满级收肥、手持可堆肥物投放；`compost:change` 接入存档脏标记。
- **肥料来源**：猪 / 羊 12% 掉有机肥；新增骷髅怪（夜间生成，75% 掉骨粉）。
- **插件扩展点**：`PlantRuleContext` 增 `day/season/weather/soil/enrichSoil`；`PlantRule.priority` 按 `(priority, id)` 双键排序；内置 `core:botany-expansion` 加雨天补能演示规则。
- **生态状态存档**：`Botany.serializeEcology()/restoreEcology()`，紧凑元组、逐条校验、去重、分别截断 1024；`SaveData` 加可选 `botany/dayCount`，旧档兼容；修复柱状植物中间段被拆后锚点储能残留。

### 验证

- `typecheck` 0 error；`test:botany` 28/28、`test:plant-energy` 51/51、`test:botany-rules` 51/51、`test:logic` 9/9、`test:terrain-system` 49/49、`test:services` 55/55、`test:diagnostics` 28/28、`test:armor` 全绿（合并后）。

## [1.5.2-alpha.1] - 2026-11-21

### V2 预备工作

- **1.5.1 正式迭代版**：由预发布 `1.5.1-alpha.1` 转正，内容不变（PR #17 审查修复 / #18 实验性玩法 / #19 3D 优化）。
- **护甲插件化落地（v2.0 路线图第一支柱）**：
  - 新增管道语义扩展点 `combat:damage-incoming`（`ExtensionRegistry.reduce`，处理器可覆写伤害；
    错误隔离：抛错处理器被跳过，其余照常）与通知语义扩展点 `equipment:durability` 常量。
  - `SurvivalState` 伤害结算入口接入管道（可选注入 `extensions`，未注册处理器时零行为变化）。
  - 装备纯逻辑层自 WIP 快照 `8281895` 提炼落地：`EquipmentState`（4 甲槽 / 耐久 / 序列化对称 / 旧档清空）。
  - 新增内置插件 `core:armor`：每护甲点减伤 4%（20 点封顶 80%），受击扣甲耐久，
    状态经插件存储持久化，卸载后伤害路径与未安装完全一致。
  - 新增 `test:armor` 独立回归（12 组断言）。
- **设计文档**：`docs/DESIGN-V2-ARMOR.md`（护甲插件扩展点与 A2-1~A2-3 任务卡）、
  `docs/DESIGN-V2-MULTIPLAYER.md`（联机基础协作架构与协议草案：WebRTC 星型拓扑、
  `WELCOME` 全量同步 + `EDIT` 增量事件流，复用编辑差分模型与存档三态校验）。
- 已知限制：护甲穿戴 UI 与熔炉/烧炼（WIP E03）尚未迁移，分别由 A2-3 后续与 A2-4 卡承接。

## [1.5.2-alpha.1] - 2026-11-21

### 新增

- **护甲插件化（v2.0 路线图第一支柱）**：
  - 管道语义扩展点 `combat:damage-incoming`（`ExtensionRegistry.reduce`，处理器可依次覆写伤害，
    抛错处理器被隔离跳过）与通知语义扩展点 `equipment:durability` 常量。
  - `SurvivalState` 伤害结算入口接入管道（可选注入扩展注册表；无处理器注册时伤害路径零行为变化）。
  - 装备纯逻辑层：`EquipmentState` 管理 4 甲槽 / 背包装备耐久（`i:<id>` 键，不改背包结构），
    序列化对称、旧档无字段时清空不残留。
  - 内置插件 `core:armor`：每护甲点减伤 4%（20 点截断上限，减伤 80% 封顶），受击扣甲耐久；
    状态经插件存储持久化，插件卸载后伤害路径与未安装完全一致。
  - 新增 `test:armor` 独立回归（12 组断言）与快照构建入口覆盖装备源文件。

### 设计文档

- `docs/DESIGN-V2-ARMOR.md`：护甲插件扩展点设计与 A2-1~A2-3 任务卡。
- `docs/DESIGN-V2-MULTIPLAYER.md`：联机「基础协作」里程碑架构与协议草案（WebRTC 星型拓扑、
  `WELCOME` 全量同步 + `EDIT` 增量事件流，复用编辑差分模型与存档三态校验）。

## [1.5.1] - 2026-11-21

本迭代版整合三个开放 PR（#17 审查修复、#18 实验性玩法、#19 3D 优化）并在合并后统一审查修正；由预发布 `1.5.1-alpha.1` 收敛而来，内容不变。

### 整合自 PR #17 / #18

- **4 个新群系 / 地貌**：恶地（彩色陶瓦层理 + 红沙）、沼泽（泥地表 + 苔藓/睡莲）、热带草原（干草 + 伞形金合欢）、樱花林（粉冠樱花树）；仍由 `BIOME_PROFILES` 驱动。
- **12 个新方块**（id 98~109，append-only；92~97 保留给插件）：5 色陶瓦、红沙、泥、干草、金合欢/樱花原木与树叶，配套逐像素纹理与两种新树形。
- **跳跃输入缓冲**（落地前 120ms）与**命中反馈**（碎屑 + 封顶屏震 + 音效去疲劳），新增 `test:feel`(8)。
- **实验性玩法 7 开关**：随机刻速度 / 昼夜循环 / 死亡保留物品 / 生物生成 / 体素云层 / 方块重力 / 透明排序；即时生效并持久化，`Options` 新增 7 字段，`survival:death` 补 `itemsLost` / `keepInventory`。
- **审查修复**：存档三态与坏档隔离、权限表 52 条路径机械校验、物理子步扫掠与去嵌入、光照 BFS 时间片（M03）、爆炸批量写入 + 光照 deferred flush（M04）、对角区块标脏（M07）、发光装饰补光（M08）、方块 ID 冲突治理（M09）、v2 存档缺 mode 拒绝（M10）、过期 off() 守护（M11）、爆炸视线遮挡（M13）。

### PR #19：两轮 3D 优化

两轮 3D 优化合并于本版本：第 1 轮逐顶点平滑光照，第 2 轮渲染通道与顶点布局整理。
第 2 轮的三个改动全部以**受控实验**形式落地（假设 / 对照 / 翻转方式 / 判据），
设置、原始数据与复现步骤见 [docs/EXPERIMENTS.md](docs/EXPERIMENTS.md)，
测量脚本 `test/experiment-3d.mjs`（`npm run test:experiment`，不挂进 `verify`）。

### 第 1 轮：逐顶点平滑光照

#### 新增

- **平滑光照**：光照从「整面一个值」改为**逐顶点**——每个角点取「空气侧」相邻 4 格光照的均值
  （原版同款模型）。墙面、地面、树干底部、洞口与火把周围不再是大片死平，
  接触阴影与光源衰减都变成连续渐变。实测方块展示墙的像素颜色数从 6877 涨到 12968。
- 角点光照的 3×3 补丁采样（9 格取样供 4 个角点共用），比逐角点各取 4 格省一半采样。
- 运行时诊断新增 `chunks.mergeBudget`：盯住「Greedy 合并被改坏」这一高风险不变量
  （平滑光照会让部分面退回逐面输出，若合并彻底失效则平均 quad 数会回到逐面基线）。
- 新增回归：`test/mesher` 平滑光照生效性 3 项（梯度确实存在、占比在合理区间、
  Greedy 与逐面的梯度面占比一致）、`test/diagnostics` 合并预算 3 项。

#### 变更

- Greedy mask key 的 `sky / block` 字段改为写**角点光照等级**（位布局不变，
  `id | ao<<8 | sky<<10 | block<<14`）；四角光照不一致的面退回逐面输出，
  以保证合并结果与逐面输出严格等价。
- 网格化 quad 数 8039 → 8526（+6%），单区块网格化 CPU 34 ms → 35.8 ms（+5%）。
  面覆盖集合、贴图 tile、逐格亮度全部不变（`test/mesher` 实测亮度差 `0.0e+0`）。
- 已知限制更新：光照不再是「15 级硬边无插值」，改为逐角点插值（角点间仍有 1/15 台阶）。

#### 说明

- 角点光**不需要新的顶点属性**（`aLight` 本就是逐顶点 vec2），
  也**不需要新的快照字段**（1 格 halo 已足够取到角点所需的 4 格）——
  数据/渲染解耦与 Worker 边界均未变化。

### 第 2 轮：渲染通道与顶点布局整理

#### 新增

- **顶点属性打包**：每顶点 60 B → **44 B**。`colors`(3) + `aTileRect`(4) 收成
  `aShade`(1) + `aTileOrigin`(2)，tile 尺寸改由 uniform `uTileSize` 提供。
  显存与带宽下降，着色完全不变。
- **抗锯齿分档** `?aa=off|msaa|ssaa`（默认 `off`）：`msaa` 在创建 GL 上下文时打开硬件抗锯齿，
  `ssaa` 按 `SSAA_SCALE = 1.5` 超采样（受 `MAX_PIXEL_RATIO` 封顶）。二者都可在运行时切换
  （`setQuality` / `applyPixelRatio` 同一套路径）。
- **实验测量脚本** `test/experiment-3d.mjs`：固定种子 / 固定相机 / 固定区块集合 /
  最小系统组 / 冻结水面与天空相位，同页翻转变量并做像素级 A/B，自带 12 项有效性闸门
  （含「噪声底必须为零」），数据落 `test/artifacts/experiment-3d.json`。

#### 变更

- **自发光并入不透明通道**：萤石 / 南瓜灯 / 火把不再开独立 emissive 通道，改为复用不透明材质
  - 顶点开关 `aTint = 2`，shader 跳过光照与植被染色（保留面定向 × AO 明暗）。
    实测 draw call 64 → 47、emissive mesh 49 → 0、program 数不变，
    **顶点缓冲与索引缓冲逐字节相同**，15552 个归一化像素采样**零差异**。
    `?emerge=0` 保留旧的独立 emissive 通道作对照。
- 网格通道从「不透明 / 自发光 / 半透明 / 水」收敛为**不透明 / 半透明 / 水**三通道，
  自发光几何与不透明几何同材质、同 draw call 批次。
- `MeshConfig` 增加 `mergeEmissive` 字段，贯通 `mesher` / `chunkManager` / `main`；
  `MeshSource` 暴露 `mergeEmissive`，Worker 侧行为与主线程一致。

#### 说明

- 顶点布局与通道归属都不改变着色：`test/mesher` 新增「并入 vs 独立通道」逐顶点等价断言
  （51 项全过），`test:visual` 13/13，`npm run verify` 全绿。
- 抗锯齿默认关闭：软件渲染下 MSAA / SSAA 的帧率代价明显，是否默认开启留待真机数据。

## [1.5.0] - 2026-11-20

### 新增

- **实验性内容开关**（设置页，默认关闭）：开启后启用真实 WebAssembly 噪声内核（逐位等价性自检 + 失败自动回退）、插件三载体（js / wasm:module / wasm:host）与扩展点注册表（世界生成 / 游戏循环）；关闭后回到与 v1.4.9 一致的纯 JS 路径。
- 插件体系 v2：semver 依赖约束、可选依赖、apiVersion/capabilities/priority/timeoutMs/config、热重载、enableAll、stats、命名空间存储、私有服务、反向依赖保护（force=true 级联）。
- 代码审查修复：EventService/EventChannel.once 幂等、Engine.dispose 解绑监听、相机远平面共享常量、fallbackToMain 先 settle、moveBody 最近面钳制等 8 项。
- 新增回归：`test:wasm`(24)、`test:plugin-v2`(21)、`test:plugin-carrier`(15)、`test:review-fixes`(15)。

### 保留（自 v1.4.9）

- 设置页高级项与导入导出、生存合成系统、IndexedDB 存档、PWA、按键重绑定与手柄、AABB 脱困与透明排序、群系染色与方块重力、Biome 门禁。
- 双轨版本：`RELEASE=v1`（正式里程碑）/ `VERSION=1.5.0`（迭代）；预览版标签 `1.5.0-alpha.1` → `beta.1` → `rc.1` → `1.5.0`。

## [1.4.9] - 2026-11-15

### 新增

- 整合此前的开放 PR：插件体系强化、设置页、合成系统、体验优化（群系染色/方块重力/IndexedDB/PWA/按键重绑定与手柄）、Biome 门禁、文档工程化。
- 统一版本号为 1.4.9，`check:version` 与全量回归通过。

### 修复

- 透明通道按距离排序、AABB 脱困（原 PR #7）
- 插件权限门禁补全、订阅归属、manifest 防篡改、级联停用（原 PR #5）

## [1.4.2] - 2026-11-15

### 新增

- 天空光 / 方块块双通道 BFS 传播、Greedy Meshing 光照通道（`test:light` 回归）
- Web Worker 网格化池（least-busy 派发，失败整体回退主线程）
- 8 相月贴图、双层星点异相闪烁
- 44 种方块（光源 / 建材 / 植物 / 羊毛）

## [1.4.1] - 2026-11-15

### 新增

- 35 种植物 / 树种方块（id 57~91，末位追加）
- 随机刻生态引擎 `Botany` 与植物内在能量系统（solar / hydro / fungal 代谢、
  根系共享、开花采集、发光地衣供能、蘑菇趋火枯萎）
- `test:botany`（28 组）与 `test:plant-energy`（29 组）回归

## [1.4.0] - 2026-11-14

### 新增

- 10 种方块（铜 / 绿宝石 / 青金石 / 红石矿石、黏土、灰化土、仙人掌、甘蔗、蕨、花岗岩）
- `DefaultGenerator` 重构为 `columns → ores → trees → decorate` 四阶段管线 +
  群系配置表 `BIOME_PROFILES`（配置驱动自然生成）
- `test:terrain-system`（20 组断言）
- 双轨版本体系（`RELEASE=v1` / `VERSION=1.4.0`）与 `check:version` 合并护栏

### 修复

- Worker 池构造失败整体回退；存档过期回调改写状态（seq 保护）
- 编辑差分数值分桶提速（-61% ~ -77%）

## [1.3.2] - 2026-11-14

### 修复

- 运行时注册方块后 Worker 配置不刷新
- 暂停 / 死亡期间按键卡住；菜单 → 方块库关闭后直接恢复游戏
- 入水后残留摔落伤害；Worker ACK 与 busy 计数泄漏

### 新增

- 运行时诊断组（`CraftAPI.diagnostics.run()`、F3 面板、10 秒自动采样）与 `test:diagnostics`

## [1.3.1] - 2026-11-14

### 新增

- 画面润色 4 项（天穹去色带、地平线霞光、体素云立体化、水下大气）
- 光照 + 18 新方块（id 27~44）+ 图集重绘 + 视觉回归移植
- MIT LICENSE

### 修复

- 天空光遮挡后不回收；重复放置同一方块白扣背包

## [1.3.0] - 2026-11-14

### 新增

- 服务化架构（`ServiceContainer` / `EventService` / `PluginService`，CraftAPI 薄门面）
- 区块网格化迁入 Web Worker 池 + Greedy Meshing（quad 数下降约 40%）
- 天空光 / 方块光双通道光照（0~15 级，顶点进 shader）
- 性能预算与移动端优化

## [1.2.0] - 2026-11-14

### 新增

- 事件与插件独立为服务层，插件热插拔、事件错误隔离
- 浏览器实景测试纳入 `npm run verify` 与 CI

### 修复

- 流式加载竞态与多项实测缺陷

## [1.1.2] - 2026-11-13

### 变更

- 地形生成重写（域扭曲、脊线山脉、温度 × 湿度群系、渐隐洞穴、分层矿脉、跨区块树木）

## [1.1.1] - 2026-11-13

### 修复

- 模式写回等审查修复项

## [1.1.0] - 2026-11-13

### 新增

- 生存模式（生命 / 饥饿 / 挖掘耗时 / 掉落背包 / 僵尸 / 死亡重生）
- 移动端性能与交互优化（动态分辨率、触控震动、大按钮布局）

---

[Unreleased]: https://github.com/qwerrrtttyyy/minecraft-web-replica/compare/v1.4.2...HEAD
[1.4.2]: https://github.com/qwerrrtttyyy/minecraft-web-replica/releases/tag/v1.4.2
[1.4.0]: https://github.com/qwerrrtttyyy/minecraft-web-replica/compare/v1.3.2...v1.4.2
[1.3.2]: https://github.com/qwerrrtttyyy/minecraft-web-replica/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/qwerrrtttyyy/minecraft-web-replica/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/qwerrrtttyyy/minecraft-web-replica/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/qwerrrtttyyy/minecraft-web-replica/compare/v1.1.2...v1.2.0
[1.1.2]: https://github.com/qwerrrtttyyy/minecraft-web-replica/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/qwerrrtttyyy/minecraft-web-replica/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/qwerrrtttyyy/minecraft-web-replica/releases
