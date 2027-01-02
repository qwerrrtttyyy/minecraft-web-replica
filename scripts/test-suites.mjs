/**
 * 测试清单（唯一权威）—— `npm run verify`（--profile all）与 CI 的 8 个阶段都读这份清单。
 *
 * 新增 / 删除 / 重排测试只改这里：
 * - package.json 的 `verify` / `verify:node` 只是统一执行器调用（CI 与本地同链）；
 * - `verify:list` / `verify:check` / `verify:<profile>` 提供分组运行与一致性自检；
 * - 不要再往 package.json 或 workflow 里复制命令链，`--check` 会报出未登记入口。
 * `node scripts/run-verify.mjs --check` 校验清单与 package.json / 测试文件的一致性。
 *
 * 纯逻辑用例统一由 Vitest 直吃 src TS；browser 组需要 Xvfb / 软件 WebGL。
 */

/** 分组顺序即执行顺序。 */
export const GROUPS = [
  { id: 'gate', label: '静态门禁', browser: false },
  { id: 'build', label: '构建与快照', browser: false },
  { id: 'kernel', label: 'WASM / 插件 / 性能', browser: false },
  { id: 'engine', label: '网格 / 地形 / 服务', browser: false },
  { id: 'content', label: '内容 / 摄影 / 3D 实验', browser: false },
  { id: 'gameplay', label: '玩法系统', browser: false },
  // 浏览器实景拆成两段并行 job：smoke 单套约 5.5 分钟，其余 7 套合计约 3 分钟；
  // 拆开后 CI 墙钟从「verify + 整组 browser」串行约 9.5 分钟降到约 6.5 分钟。
  { id: 'browser', label: '浏览器实景 · 核心冒烟（需 Xvfb）', browser: true },
  { id: 'browser-ui', label: '浏览器实景 · 界面 / 视觉（需 Xvfb）', browser: true },
];

/** @type {{ id: string, group: string, cmd: string, label: string }[]} */
export const SUITES = [
  // ---- 1. 静态门禁 ----
  { id: 'version', group: 'gate', cmd: 'npm run check:version', label: '双轨版本一致性' },
  { id: 'docs', group: 'gate', cmd: 'npm run check:docs', label: '文档一致性门禁' },
  { id: 'rules', group: 'gate', cmd: 'npm run check:rules', label: 'Agent 规则集门禁' },
  // 任务卡契约：CI 一直单独执行它，但清单漏登记，导致本地 `verify` 全绿而
  // CI 在这条上失败（bootstrap 重构后有 5 张卡的接线断言恒假就是这么漏过去的）。
  { id: 'tasks', group: 'gate', cmd: 'npm run check:tasks', label: '任务卡契约（validate.py --strict）' },
  {
    id: 'mods-static',
    group: 'gate',
    cmd: 'npm run check:mods',
    label: 'mod 声明 / 生成物同步 / 图集容量预检',
  },
  { id: 'suites-check', group: 'gate', cmd: 'node scripts/run-verify.mjs --check', label: '测试清单自检' },
  { id: 'ci-suites', group: 'gate', cmd: 'npm run test:ci-suites', label: 'CI 链覆盖守卫' },
  {
    id: 'options-preload',
    group: 'gate',
    cmd: 'npm run test:options-preload',
    label: '移动端预载语义守卫（阈值不放宽）',
  },
  { id: 'snapshot-retired', group: 'gate', cmd: 'npm run test:snapshot-retired', label: 'CJS 快照机制已淘汰' },
  { id: 'biome-guard', group: 'gate', cmd: 'npm run test:biome-guard', label: 'BIOME_PROFILES 缺字段负向守卫' },
  { id: 'permtable', group: 'gate', cmd: 'npm run test:permtable', label: '权限表一致性' },
  {
    id: 'removed-options',
    group: 'gate',
    cmd: 'npm run test:removed-options',
    label: '已移除渲染 / 画质选项负向守卫',
  },
  { id: 'wasm-check', group: 'gate', cmd: 'npm run wasm:check', label: 'WASM 二进制完整性' },
  { id: 'lint', group: 'gate', cmd: 'npm run lint', label: 'Biome lint' },
  { id: 'check', group: 'gate', cmd: 'npm run check', label: 'Biome lint + format + import' },
  { id: 'typecheck', group: 'gate', cmd: 'npm run typecheck', label: 'TypeScript strict' },
  {
    id: 'device-lost-contract',
    group: 'gate',
    cmd: 'npm run check:device-lost',
    label: 'WebGPU 设备丢失恢复契约',
  },
  {
    id: 'rollout-contract',
    group: 'gate',
    cmd: 'npm run check:rollout',
    label: '灰度 / 能力探测 / 一键回滚契约',
  },
  {
    id: 'path-ab-contract',
    group: 'gate',
    cmd: 'npm run check:path-ab',
    label: '生产路径同场对照口径契约',
  },
  {
    id: 'sky-bridge-contract',
    group: 'gate',
    cmd: 'npm run check:sky-bridge',
    label: '天空光列同步桥契约',
  },
  {
    id: 'chunk-foliage-contract',
    group: 'gate',
    cmd: 'npm run check:chunk-foliage',
    label: '区块片元细节 TSL 等价契约',
  },
  {
    id: 'chunk-motion-contract',
    group: 'gate',
    cmd: 'npm run check:chunk-motion',
    label: '区块顶点位移 TSL 等价契约',
  },
  {
    id: 'chunk-light-contract',
    group: 'gate',
    cmd: 'npm run check:chunk-light',
    label: '区块核心光照链 TSL 等价契约',
  },
  {
    id: 'tsl-materials',
    group: 'gate',
    cmd: 'npm run test:tsl-materials',
    label: 'TSL 节点材质契约（生产化 L1 切片）',
  },
  {
    id: 'production-readiness',
    group: 'gate',
    cmd: 'npm run test:production-readiness',
    label: 'WebGPU 轨道生产化就绪度分级门禁',
  },
  { id: 'tsl-compute', group: 'gate', cmd: 'npm run test:tsl-compute', label: 'TSL compute 内核契约' },
  {
    id: 'tsl-compute-render',
    group: 'gate',
    cmd: 'npm run test:tsl-compute-render',
    label: 'compute storage 直连渲染契约',
  },

  // ---- 2. 构建与快照（必须先于所有 require 快照的纯逻辑用例）----
  { id: 'build', group: 'build', cmd: 'npm run build', label: '类型检查 + 单文件 dist/index.html' },
  { id: 'gen-hash', group: 'build', cmd: 'npm run test:gen-hash', label: 'gen 池同 seed 逐位哈希等价' },
  { id: 'build-webgpu', group: 'build', cmd: 'npm run build:webgpu', label: 'WebGPU 实验构建轨道（dist-webgpu）' },

  // ---- 3. WASM / 插件 / 性能 ----
  { id: 'webgpu-backend', group: 'kernel', cmd: 'npm run test:webgpu', label: '渲染后端决策纯函数' },
  { id: 'renderer-factory', group: 'kernel', cmd: 'npm run test:renderer-factory', label: '后端工厂与启动接线契约' },
  { id: 'perf', group: 'kernel', cmd: 'npm run test:perf', label: '火焰系统每拍成本守卫' },
  { id: 'drop', group: 'kernel', cmd: 'npm run test:drop', label: '掉落物纯逻辑' },
  { id: 'ai-vitest', group: 'kernel', cmd: 'npm run test:ai:vitest', label: '实体 AI Vitest' },
  { id: 'ai-cjs', group: 'kernel', cmd: 'npm run test:ai', label: '旧 CJS AI 回归（对照）' },
  {
    id: 'ai-overhaul',
    group: 'kernel',
    cmd: 'npm run test:ai:overhaul',
    label: '实体 AI 五层回归（感知 / 记忆 / 寻路 / 目标 / 战斗 / 行为树 v2 / 服务 / 难度）',
  },
  { id: 'ai-perf', group: 'kernel', cmd: 'npm run test:ai:perf', label: 'AI 帧预算守卫' },
  { id: 'wasm', group: 'kernel', cmd: 'npm run test:wasm', label: 'WASM ABI / 等价性 / 权限' },
  { id: 'wasm-choice', group: 'kernel', cmd: 'npm run test:wasm-choice', label: 'WASM 后端选择' },
  { id: 'wasm-install-decision', group: 'kernel', cmd: 'npm run test:wasm-install-decision', label: 'WASM 安装决策' },
  { id: 'plugin-v2', group: 'kernel', cmd: 'npm run test:plugin-v2', label: '插件体系 v2' },
  { id: 'plugin-ui-caps', group: 'kernel', cmd: 'npm run test:plugin-ui-caps', label: '插件 UI / 帧循环能力' },
  { id: 'plugin-net-caps', group: 'kernel', cmd: 'npm run test:plugin-net-caps', label: '网络扩展点 / 插件门控' },
  { id: 'multiplayer-state', group: 'kernel', cmd: 'npm run test:multiplayer-state', label: '玩家状态同步（v5）' },
  { id: 'multiplayer-combat', group: 'kernel', cmd: 'npm run test:multiplayer-combat', label: '战斗帧搬运（v6）' },
  { id: 'multiplayer-pickup', group: 'kernel', cmd: 'npm run test:multiplayer-pickup', label: '联机拾取（v6）' },
  { id: 'multiplayer-aim', group: 'kernel', cmd: 'npm run test:multiplayer-aim', label: '访客准星目标解析（v6）' },
  { id: 'multiplayer-mob', group: 'kernel', cmd: 'npm run test:multiplayer-mob', label: '生物→远端玩家威胁（v6）' },
  { id: 'logging', group: 'kernel', cmd: 'npm run test:logging', label: '统一日志工具' },
  { id: 'mirror-flash', group: 'kernel', cmd: 'npm run test:mirror-flash', label: '镜像受击反馈（v6）' },
  {
    id: 'multiplayer-panel',
    group: 'kernel',
    cmd: 'npm run test:multiplayer-panel',
    label: '面板成员行复用 / 移出按钮',
  },
  {
    id: 'multiplayer-upgrade',
    group: 'kernel',
    cmd: 'npm run test:multiplayer-upgrade',
    label: '联机体系升级 v10（会话续传 / 房间聊天 / 连接治理 / 面板）',
  },
  { id: 'plugin-carrier', group: 'kernel', cmd: 'npm run test:plugin-carrier', label: '插件载体 / ABI' },
  {
    id: 'plugin-rust-v2',
    group: 'kernel',
    cmd: 'npm run test:plugin-rust-v2',
    label: 'Rust 插件 V2（实验性，两载体 + 服务清单）',
  },
  { id: 'review-fixes', group: 'kernel', cmd: 'npm run test:review-fixes', label: '代码审查修复回归' },
  { id: 'perf-services', group: 'kernel', cmd: 'npm run test:perf-services', label: '逐系统采样与帧预算调度' },
  { id: 'mesh-typed-arrays', group: 'kernel', cmd: 'npm run test:mesh-typed-arrays', label: '网格 TypedArray 快照' },

  // ---- 4. 网格 / 地形 / 服务 ----
  { id: 'logic', group: 'engine', cmd: 'npm run test:logic', label: '生存 / 地形 / 拾取纯逻辑' },
  { id: 'logic-vitest', group: 'engine', cmd: 'npm run test:logic:vitest', label: '生存 / 地形 Vitest' },
  { id: 'vitest', group: 'engine', cmd: 'npm run test:vitest', label: 'Vitest 全量（src TS 直连）' },
  { id: 'light', group: 'engine', cmd: 'npm run test:light', label: '天空光 / 方块光' },
  { id: 'mesher', group: 'engine', cmd: 'npm run test:mesher', label: '网格快照 / Greedy / 光照等价' },
  { id: 'mesher-hotspot', group: 'engine', cmd: 'npm run test:mesher-hotspot', label: '网格化热点基线' },
  {
    id: 'mesher-adjacency',
    group: 'engine',
    cmd: 'npm run test:mesher-adjacency',
    label: '邻接位纯逻辑：面内边掩码 / aAdj 写入 / packMesh 往返 / 确定性',
  },
  { id: 'section', group: 'engine', cmd: 'npm run test:section', label: '16³ section 调度' },
  { id: 'services', group: 'engine', cmd: 'npm run test:services', label: '容器 / 事件 / 插件 / 存档校验' },
  {
    id: 'server-headless',
    group: 'engine',
    cmd: 'npm run test:server',
    label: 'Headless CLI 内核（确定性 / 模拟推进 / 输入通道 / 爆炸结算）',
  },
  {
    id: 'server-session',
    group: 'engine',
    cmd: 'npm run test:server:session',
    label: 'CLI 服务端会话（命令帧编解码 + WebSocket 端到端：快照 / 状态 / 输入驱动）',
  },
  {
    id: 'server-session-v10',
    group: 'engine',
    cmd: 'npm run test:server:session:v10',
    label: 'CLI 服务端会话 v10（房间聊天 / 会话续传 / 成员在线态）',
  },
  {
    id: 'server-plugins',
    group: 'engine',
    cmd: 'npm run test:server:plugins',
    label: 'Headless 插件宿主（能力端口 / 分级启用 / 权限不放宽 / 生命周期）',
  },
  { id: 'diagnostics', group: 'engine', cmd: 'npm run test:diagnostics', label: '运行时诊断注入回归' },
  { id: 'weather', group: 'engine', cmd: 'npm run test:weather', label: '天候 / 季节 / 冻伤' },
  // test:atmosphere 登记在 content 组（与 sun-shadows 同组），同一套件只保留一条。
  { id: 'cold-wave', group: 'engine', cmd: 'npm run test:cold-wave', label: '极寒寒潮 / 事件 / 冻伤加剧' },
  { id: 'worker-pool', group: 'engine', cmd: 'npm run test:worker-pool', label: 'Worker 池退回与配置同步' },
  { id: 'unstuck', group: 'engine', cmd: 'npm run test:unstuck', label: 'AABB 脱困' },
  { id: 'edits', group: 'engine', cmd: 'npm run test:edits', label: '世界编辑差分' },
  { id: 'save-v3', group: 'engine', cmd: 'npm run test:save-v3', label: '存档 v3 palette / 两阶段解析 / 缺 mod 降级' },
  {
    id: 'save-migration',
    group: 'engine',
    cmd: 'npm run test:save-migration',
    label: '存档迁移守卫（golden schema / 坏档拒绝）',
  },
  {
    id: 'storage-access',
    group: 'engine',
    cmd: 'npm run test:storage-access',
    label: '存储访问器守卫（禁止绕过 chunk.data / sky / block）',
  },
  {
    id: 'registry-namespace',
    group: 'engine',
    cmd: 'npm run test:registry-namespace',
    label: '方块命名空间解析 / mod 方块 id 自动分配',
  },
  {
    id: 'content-registries',
    group: 'engine',
    cmd: 'npm run test:content-registries',
    label: '配方 / 熔炼 / 数值注册表 + 存档降级',
  },
  {
    id: 'texture-spec',
    group: 'engine',
    cmd: 'npm run test:texture-spec',
    label: '纹理 spec 校验 / 参数化 painter 确定性 / 图集容量守卫',
  },
  {
    id: 'mods',
    group: 'engine',
    cmd: 'npm run test:mods',
    label: 'mod 分发层：schema / 生成器幂等 / 端到端注册 / 存档往返 / 图集预检',
  },
  {
    id: 'planet',
    group: 'engine',
    cmd: 'npm run test:planet',
    label: '行星拓扑 / 接缝生成与光照 / 环游 / 存档 / DOM 创建',
  },
  { id: 'retention', group: 'engine', cmd: 'npm run test:retention', label: '区块驻留 / 配置竞态' },
  { id: 'terrain-system', group: 'engine', cmd: 'npm run test:terrain-system', label: '方块表 / 群系 / 矿脉 139 组' },
  {
    id: 'generator-version',
    group: 'engine',
    cmd: 'npm run test:generator-version',
    label: '地形生成器版本注册表 / 存档兼容',
  },
  {
    id: 'terrain-cache-key',
    group: 'engine',
    cmd: 'npm run test:terrain-cache-key',
    label: '地形列缓存数值 key 无碰撞 / 边界安全',
  },
  { id: 'block-id-budget', group: 'engine', cmd: 'npm run test:ids', label: '方块 id 预算守卫' },
  {
    id: 'atlas-equivalence',
    group: 'engine',
    cmd: 'npm run test:atlas-equivalence',
    label: '图集扩容：GRID 32 / 64 逐像素等价',
  },
  {
    id: 'mesher-16bit',
    group: 'engine',
    cmd: 'npm run test:mesher-16bit',
    label: '16 位 id：greedy mask 不截断',
  },
  {
    id: 'id-range',
    group: 'engine',
    cmd: 'npm run test:id-range',
    label: '16 位 id 端到端：编辑日志 / 联机 / 存档 / 植物',
  },

  // ---- 5. 内容 / 摄影 / 3D 实验 ----
  { id: '3d-experiments', group: 'content', cmd: 'npm run test:experiments3d', label: '3D 实验 23 项' },
  {
    id: 'atmosphere',
    group: 'content',
    cmd: 'npm run test:atmosphere',
    label: '大气模型：天空关键帧 / 雾区间 / 昼夜光比 / 月光',
  },
  {
    id: 'sun-shadows',
    group: 'content',
    cmd: 'npm run test:sun-shadows',
    label: '高度场光线追踪太阳阴影：列顶面扫描 / 越过区块接缝 / 阴影几何 / 昼夜门控',
  },
  { id: 'structure', group: 'content', cmd: 'npm run test:structure', label: '静态结构 21 项' },
  { id: 'structure-loot', group: 'content', cmd: 'npm run test:structure-loot', label: '结构战利品箱 10 项' },
  { id: 'photo', group: 'content', cmd: 'npm run test:photo', label: '摄影模式 50 项' },

  // ---- 6. 玩法系统 ----
  { id: 'feel', group: 'gameplay', cmd: 'npm run test:feel', label: '跳跃缓冲 / 挖掘裂痕' },
  {
    id: 'planet-update',
    group: 'gameplay',
    cmd: 'npm run test:planet-update',
    label: '行星式内容更新：方块段 / 星象群系 / 星铁闭环 / 生物 / 星辉遗迹 / 天象调度',
  },
  {
    id: 'karst-update',
    group: 'gameplay',
    cmd: 'npm run test:karst-update',
    label: '溶洞更新：方块段 / 喀斯特群系 / 溶洞生态与工艺 / 洞穴生物 / 溶洞厅 / 溶洞水文',
  },
  {
    id: 'lava-update',
    group: 'gameplay',
    cmd: 'npm run test:lava-update',
    label: '岩浆湖洞与熔岩喷涌：方块段 / 13 日喷涌调度 / 灼伤 / 引燃 / 喷涌与瞬时清理',
  },
  {
    id: 'ux-flow',
    group: 'gameplay',
    cmd: 'npm run test:ux-flow',
    label: 'UX 流程与动效：转场契约 / 屏幕流转 / 流程信息',
  },
  { id: 'botany', group: 'gameplay', cmd: 'npm run test:botany', label: '植物随机刻 34 组' },
  { id: 'plant-energy', group: 'gameplay', cmd: 'npm run test:plant-energy', label: '植物内在能量 55 组' },
  { id: 'crossbreed', group: 'gameplay', cmd: 'npm run test:crossbreed', label: '杂交品系 18 项' },
  { id: 'botany-rules', group: 'gameplay', cmd: 'npm run test:botany-rules', label: '生态扩展点' },
  { id: 'litter', group: 'gameplay', cmd: 'npm run test:litter', label: '凋落物沉积 / 分解 / 回田闭环' },
  { id: 'wind', group: 'gameplay', cmd: 'npm run test:wind', label: '风场 / 授粉 / 花卉标记' },
  {
    id: 'soundscape',
    group: 'gameplay',
    cmd: 'npm run test:soundscape',
    label: '环境声景：风 / 海浪 / 鸟虫 / 室内与水下闷音',
  },
  {
    id: 'music',
    group: 'gameplay',
    cmd: 'npm run test:music',
    label: '留白流 BGM：情绪映射 / 曲式规划 / 静默区间',
  },
  { id: 'bee', group: 'gameplay', cmd: 'npm run test:bee', label: '蜜蜂模型 / 飞行 / 访花 / 种群' },
  { id: 'ocean', group: 'gameplay', cmd: 'npm run test:ocean', label: '深邃之海：群系 / 方块段 / 鱼群 / 食物链' },
  {
    id: 'tide',
    group: 'gameplay',
    cmd: 'npm run test:tide',
    label: '潮汐：确定性 / 半日周期 / 视觉位移包络 / phase 四态 / 不读系统时间',
  },
  {
    id: 'current',
    group: 'gameplay',
    cmd: 'npm run test:current',
    label: '洋流：确定性 / 强度范围 / 行星回绕连续',
  },
  {
    id: 'islands',
    group: 'gameplay',
    cmd: 'npm run test:islands',
    label: '岛屿：确定性 / 跨区块完整 / 剖面单调 / 出生点保护 / 行星回绕 / 旧档逐位不变',
  },
  {
    id: 'tropic',
    group: 'gameplay',
    cmd: 'npm run test:tropic',
    label: '热带风光：群系 / 方块段 / 中暑 / 结构 / 花卉',
  },
  {
    id: 'wasteland',
    group: 'gameplay',
    cmd: 'npm run test:wasteland',
    label: '荒芜的大陆：群系 / 方块段 / 干燥 / 沙尘暴 / 结构',
  },
  {
    id: 'desert',
    group: 'gameplay',
    cmd: 'npm run test:desert',
    label: '沙漠与绿洲：2 群系 / 10 方块段 / 芦苇·仙人掌蔓延 / 沙漠热应激 / 沙暴',
  },
  {
    id: 'desert-perf',
    group: 'gameplay',
    cmd: 'npm run test:desert-perf',
    label: '沙漠与绿洲每拍成本守卫（蔓延 + 热应激 + 沙暴，开 / 关对照 min-of-5）',
  },
  {
    id: 'geology',
    group: 'gameplay',
    cmd: 'npm run test:geology',
    label: '地脉苏醒：应力轴 / 三灾害联动 / 改写 record 口径 / 分帧队列 / 版本不快进',
  },
  {
    id: 'bronze-age',
    group: 'gameplay',
    cmd: 'npm run test:bronze-age',
    label: '铜矿工艺与青铜时代：18 方块 / 青铜装备 / 合成与熔炼 / 铜氧化 / 孔雀石与青铜遗迹',
  },
  {
    id: 'farmers-delight',
    group: 'gameplay',
    cmd: 'npm run test:farmers-delight',
    label: '农夫乐事：16 方块 / 22 物品 / 4 配方 / 切配 / 汤锅严格匹配 / 存档 / 作物链 / 图集',
  },
  {
    id: 'sway-plants',
    group: 'gameplay',
    cmd: 'npm run test:sway-plants',
    label: '飘摇的植物：id 段 307~314 / crossHeight / 风场联动规则 / 生成权重',
  },
  {
    id: 'prairie',
    group: 'gameplay',
    cmd: 'npm run test:prairie',
    label: '草原生态：方块段 / 结构 / 生物刷新 / 生成概率',
  },
  {
    id: 'snowpeak',
    group: 'gameplay',
    cmd: 'npm run test:snowpeak',
    label: '山地之王：雪峰群系 / 方块段 295~302 / 生成实证',
  },
  {
    id: 'distant-horizon',
    group: 'gameplay',
    cmd: 'npm run test:distant-horizon',
    label: '遥远的地平线：远山/礁屿群系 / 方块段 303~306 / 超视距 LOD',
  },
  {
    id: 'continent',
    group: 'gameplay',
    cmd: 'npm run test:continent',
    label: '大陆：256 格高度 / 稀有大陆 / 3 高地群系 / 四种生物',
  },
  { id: 'crafting-vitest', group: 'gameplay', cmd: 'npm run test:crafting:vitest', label: '合成系统 Vitest' },
  { id: 'crafting-cjs', group: 'gameplay', cmd: 'npm run test:crafting', label: '旧 CJS 合成 99 项（对照）' },
  { id: 'equipment', group: 'gameplay', cmd: 'npm run test:equipment', label: '装备回归 + A2-6 穿戴闭环' },
  { id: 'tools', group: 'gameplay', cmd: 'npm run test:tools', label: 'A2-7 工具档位 / 采集等级 / 耐久' },
  { id: 'hooks', group: 'gameplay', cmd: 'npm run test:hooks', label: '玩家扩展点' },
  {
    id: 'combat',
    group: 'gameplay',
    cmd: 'npm run test:combat',
    label: 'PR-1 战斗核心：蓄力 / 暴击 / 击退 / 横扫系数',
  },
  {
    id: 'ranged',
    group: 'gameplay',
    cmd: 'npm run test:ranged',
    label: 'PR-2 弓蓄力曲线 / 初速伤害映射 / 雪球物品与配方',
  },
  {
    id: 'profession',
    group: 'gameplay',
    cmd: 'npm run test:profession',
    label:
      '村民职业与工作站：职业表 / 工作站方块段 359~364 / 职业报价池隔离 / 布局与生成落地 / 职业外观材质共享 / 徽标 tile / 工作站合成配方',
  },
  { id: 'smelting', group: 'gameplay', cmd: 'npm run test:smelting', label: '熔炉烧炼' },
  {
    id: 'survival-buckets',
    group: 'gameplay',
    cmd: 'npm run test:survival-buckets',
    label: '生存模式更新：铁桶三件套 / 海绵吸水 / 水流冲刷 / 奶桶清 buff / 纸书与附魔书闭环 / 死亡掉落装备',
  },
  {
    id: 'painting',
    group: 'gameplay',
    cmd: 'npm run test:painting',
    label: '绘画台与画：像素算子 / RLE 存档 / 画仓库 / 射线拾取 / 配方 / 存档校验',
  },
  {
    id: 'experience',
    group: 'gameplay',
    cmd: 'npm run test:experience',
    label: '基础体验还原 第二轮：经验曲线 / 等级进度 / 矿石与击杀经验 / 生存状态机 xp / 存档校验',
  },
  {
    id: 'enchanting',
    group: 'gameplay',
    cmd: 'npm run test:enchanting',
    label: '附魔台与铁砧：确定性三选一 / 等级与青金石消耗 / 修理合并成本递增 / 存档往返',
  },
  {
    id: 'chest',
    group: 'gameplay',
    cmd: 'npm run test:chest',
    label: '基础体验还原 第二轮：箱子方块 377 / 27 格堆叠合并 / 存档往返与过滤 / 配方 / 存档校验',
  },
  {
    id: 'fishing',
    group: 'gameplay',
    cmd: 'npm run test:fishing',
    label: '基础体验还原 第二轮：钓鱼竿物品与配方 / 战利品表 / 状态机 / 经验常量',
  },

  // ---- 7/8. 浏览器实景（每个分组各自在一个 xvfb-run 会话内执行；smoke 单独成组以便 CI 并行）----
  { id: 'smoke', group: 'browser', cmd: 'npm run test:smoke', label: '桌面 + 移动端冒烟 125 项' },
  { id: 'options', group: 'browser-ui', cmd: 'npm run test:options', label: '设置页持久化 67 项' },
  { id: 'options-closure', group: 'browser-ui', cmd: 'npm run test:options-closure', label: '设置项持久化闭环' },
  { id: 'mobile', group: 'browser-ui', cmd: 'npm run test:mobile', label: '移动端组合回归' },
  { id: 'visual', group: 'browser-ui', cmd: 'npm run test:visual', label: '像素级视觉回归' },
  {
    id: 'glass-adjacency',
    group: 'browser-ui',
    cmd: 'npm run test:glass-adjacency',
    label: '玻璃邻接 / aAdj 运行时冒烟',
  },
  {
    id: 'grass-overlay',
    group: 'browser-ui',
    cmd: 'npm run test:grass-overlay',
    label: '草侧 overlay / aAdj 族 1 运行时冒烟',
  },
  {
    id: 'decor-entities',
    group: 'browser-ui',
    cmd: 'npm run test:decor-entities',
    label: '装饰实体（画 / 展示框 / 盔甲架）运行时冒烟',
  },
  {
    id: 'fluid-buckets',
    group: 'browser',
    cmd: 'npm run test:fluid-buckets',
    label: '生存模式更新：铁桶三件套与分级水流运行时冒烟',
  },
];

/** profile = 分组子集；`--group` 可覆盖。 */
export const PROFILES = {
  all: ['gate', 'build', 'kernel', 'engine', 'content', 'gameplay', 'browser', 'browser-ui'],
  node: ['gate', 'build', 'kernel', 'engine', 'content', 'gameplay'],
  browser: ['gate', 'build', 'browser', 'browser-ui'],
  logic: ['build', 'kernel', 'engine', 'content', 'gameplay'],
};

/** 有意不进全量链的单组入口：实验 / 环境变体 / 兼容别名 / 可选报告。 */
export const MANUAL = {
  'test:armor': 'test:equipment 的兼容别名，同一脚本不重复跑',
  'test:content': '旧内容回归需要 three 运行时依赖，历史上未挂链；补了单组入口，验证通过前不进全量',
  'test:jei:vitest': 'test:vitest 的子集（include 覆盖 test/**/*.test.ts），不重复跑',
  'test:coverage':
    'test:vitest 的覆盖率变体（vitest run --coverage），CI 阶段 4 用 --group engine --coverage 产出 lcov，本地全量仍走 test:vitest',
  'test:experiment': '手动 3D 实验，非回归断言',
  'test:experiment-gameplay': '手动玩法实验，非回归断言',
  'test:experiment-light': '手动光照实验（会重新构建），非回归断言',
  'test:experiments3d': 'Vitest 直吃 TS 源码；verify / CI / 清单同一入口',
  'test:experiment-perf': '同页 A/B/A′ 受控实验，非回归断言，不挂 verify',
  'test:experiment-atmosphere': '手动光影受控实验（同页 legacy/refined 翻转 + 噪声底），非回归断言',
  'test:glass-adjacency': '浏览器冒烟（需先构建），P4-E 玻璃邻接 aAdj 运行时验证，未挂 verify',
  'test:grass-overlay': '浏览器冒烟（需先构建），P4-F 草侧 overlay 运行时验证，未挂 verify',
  'test:smoke:xvfb': 'Xvfb 变体；CI 由 browser 组外层 xvfb-run 提供',
  'test:upload:ab': '上传量优化同场 A/B（full vs optimized，需 WebGPU 适配器）',
  'test:upload:stability': '上传量优化跨轮次稳定性归档（同页 3 轮，需 WebGPU 适配器）',
  'test:path-ab': '生产路径形状同场端到端对照（CPU 形状 vs 免读回直连，需 WebGPU 适配器）',
  'test:path-ab:stability': '生产路径同场对照跨轮次稳定性归档（同页 3 轮，需 WebGPU 适配器）',
  'test:rollback': '灰度 / 一键回滚真机验证（需先 build:webgpu + Xvfb）',
  'check:path-ab': '生产路径同场对照口径契约（公平性 / 交错配对 / 等价性 / 诚实字段）',
  'check:rollout': '灰度 / 能力探测 / 一键回滚契约（升格闸门 / 持久化回滚 / 红线不越级）',
  'test:frame-budget': '主场景帧预算与稳态多轮基准（需先 build:webgpu + Xvfb，实验轨道按需本地跑）',
  'test:device-lost': 'WebGPU 设备丢失恢复真机（主动 destroy → 重建 → 再出画面，需 Xvfb）',
  'test:compute:webgpu': 'WebGPU compute 真机逐字节等价（需 WebGPU 适配器，实验轨道按需本地跑）',
  'test:compute:ab': 'compute 同场 A/B 真机（原版 / 优化前 / 当前 / 免读回四路，实验轨道按需本地跑）',
  'test:compute:render:batch': '批量 4 区块 storage 直连渲染真机（需 Xvfb + WebGPU 适配器）',
  'test:compute:render': 'compute storage 直连渲染同场 A/B 真机（需 Xvfb + WebGPU 适配器）',
  'test:visual:webgpu': 'dist-webgpu 出画面像素回归（需先 build:webgpu + Xvfb）',
  'test:visual:webgpu:atmos': 'dist-webgpu atmos=legacy 天穹对照视觉回归（需先 build:webgpu + Xvfb）',
  'test:webgpu:experimental': '实验性语义真机（auto 恒 WebGL / 显式启用 / 总闸关闭回退）',
};

/** 非测试入口：fixture / 探针 / 基准 / 数据文件（不参与孤儿检查）。 */
export const TOOLS = [
  'test/capture.mjs',
  'test/qa-hotbar-probe.mjs',
  'test/test.mjs',
  'test/tuning-baseline.mjs',
  'test/tuning-nodebench.mjs',
  'test/quality-baseline.mjs',
  'test/mesher-fixture.ts',

  'test/experiment-post.mjs',
  'test/experiment-atmosphere.mjs',

  // WebGPU 实验轨道真机脚本：由上面的 MANUAL 入口驱动，不参与孤儿检查
  'test/webgpu-compute-ab.mjs',
  'test/webgpu-upload-ab.mjs',
  'test/webgpu-device-lost-check.mjs',
  'test/webgpu-compute-check.mjs',
  'test/webgpu-compute-render-check.mjs',
  'test/webgpu-experimental-check.mjs',
  'test/webgpu-visual-check.mjs',
  'test/webgpu-frame-budget.mjs',
  'test/webgpu-path-ab.mjs',
  'test/webgpu-rollback.mjs',
];

export const RESULTS_FILE = 'test/artifacts/verify-results.json';
