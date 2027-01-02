import type { BlockId, Vec3Like } from '../../core/types';
import type { GeoKind, GeoPoint } from '../../world/geology';
import type { WeatherSnapshot } from '../../world/weather';

/**
 * 游戏事件表：事件服务的唯一契约。
 *
 * 扩展方可在任意 .d.ts / .ts 里用「声明合并」追加自定义事件：
 *
 * ```ts
 * declare module './services/events/GameEvents' {
 *   interface GameEvents { 'my:thing': { value: number } }
 * }
 * ```
 *
 * 所有 gameplay 钩子都经过事件服务派发，插件不得直接调用彼此的内部方法。
 */
export interface GameEvents {
  'block:break': { x: number; y: number; z: number; block: BlockId };
  'block:place': { x: number; y: number; z: number; block: BlockId };
  'block:ignite': { x: number; y: number; z: number };
  /** 火焰引燃一个新方块（PR3 火焰蔓延） */
  'fire:ignite': { x: number; y: number; z: number };
  /** 火焰熄灭（寿命到期 / 失去支撑 / 遇水） */
  'fire:extinguish': { x: number; y: number; z: number; cause: 'lifetime' | 'unsupported' | 'water' };
  /** 生态随机刻改变了方块（生长 / 蔓延 / 枯萎 / 成熟 / 采集），供存档与插件观测 */
  'plant:grow': {
    x: number;
    y: number;
    z: number;
    block: BlockId;
    kind: 'grow' | 'spread' | 'decay' | 'ripen' | 'harvest';
  };
  /** 植物蓄能到开花阈值 / 被采集：用于粒子、音效与生态反馈 */
  'plant:bloom': { x: number; y: number; z: number; block: BlockId; energy: number };
  /** 蜜蜂 / 玩家完成一次授粉：能量增加后发出，供粒子与统计观测 */
  'plant:pollinated': { x: number; y: number; z: number; block: BlockId; energy: number };
  /** 蜜蜂完成一次访花（与 plant:pollinated 同帧，带蜂 id 供音效 / 调试） */
  'bee:pollinate': { x: number; y: number; z: number; block: BlockId; beeId: number };
  /** 土壤养分变化（生长消耗 / 枯萎归还 / 施肥），供 F3 与插件观测 */
  'plant:soil': { x: number; y: number; z: number; delta: number };
  /** 铜材随机刻氧化推进一个阶段（铜块 → 斑驳 → 锈蚀 → 氧化） */
  'copper:oxidize': { x: number; y: number; z: number; from: string; to: string };
  /** 堆肥桶等级变化：World.setBlock 不发 block:place，需显式标记存档脏 */
  'compost:change': { x: number; y: number; z: number };
  explosion: { center: Vec3Like; radius: number };
  'player:spawn': { position: Vec3Like };
  'player:move': { position: Vec3Like };
  'player:camera': { mode: number };
  /** 玩家被实体方块包围后完成脱困（AABB 推出） */
  'player:unstuck': { position: Vec3Like; distance: number };
  'hotbar:select': { index: number; block: BlockId };
  'time:change': { dayTime: number; daylight: number };
  'chunk:generated': { cx: number; cz: number };
  'chunk:meshed': { cx: number; cz: number };
  /** v1.2.0 新增：区块卸载（内存回收可观测） */
  'chunk:unloaded': { cx: number; cz: number };
  /** v1.2.0 新增：生成队列触发背压 */
  'stream:backpressure': { dirty: number };
  'entity:spawn': { type: string; id: number };
  'entity:despawn': { type: string; id: number };
  'entity:dead': { type: string; id: number; x: number; y: number; z: number; byPlayer?: boolean };
  'entity:hurt': { type: string; id: number; hp: number; maxHp: number; x: number; y: number; z: number };
  /** 生物叫声（仅声明了 voice 的类型会发；播放与距离衰减在组装根订阅） */
  'entity:ambient': { type: string; id: number; x: number; y: number; z: number };
  /** 怪物远程射击（骷髅）：AI 层只发瞄准结果，箭矢由组装根交给 ArrowManager 结算 */
  'entity:shoot': {
    type: string;
    id: number;
    x: number;
    y: number;
    z: number;
    dx: number;
    dy: number;
    dz: number;
    damage: number;
    speed: number;
  };
  /**
   * 苦力怕引信：ignited=true 为点燃瞬间（嘶嘶声），之后每 puffInterval 发一次
   * （progress 0~1，组装根据此喷白烟做爆炸前闪烁）。
   */
  'entity:fuse': {
    type: string;
    id: number;
    x: number;
    y: number;
    z: number;
    ignited: boolean;
    progress: number;
  };
  /** 生存模式：任何来源的掉血 */
  /** kind 为伤害类型（attack / explosion / fall / drown / starve / other），旧订阅者可忽略 */
  'survival:damage': { amount: number; health: number; cause: string; kind?: string };
  /** 生存模式：死亡；lost 为掉落的背包栈（keepInventory 时缺省） */
  'survival:death': {
    cause: string;
    itemsLost?: number;
    keepInventory?: boolean;
    lost?: { key: string; count: number }[];
  };
  /** 生存模式：重生 */
  'survival:respawn': { position: Vec3Like };
  /** 生存模式：进食 */
  'survival:eat': { item: string; hunger: number; saturation: number };
  /** 经验变化（基础体验还原工程 第二轮）：经验直接入账，level 由总经验推导 */
  'experience:change': {
    xp: number;
    level: number;
    progress: number;
    gained: number;
    leveledUp: boolean;
  };
  /** 生存模式：右键箱子，请求打开储物界面 */
  'chest:open': { x: number; y: number; z: number };
  /** 箱子界面关闭 */
  'chest:close': { x: number; y: number; z: number };
  /** 鱼漂落水 */
  'fishing:cast': { x: number; y: number; z: number };
  /** 有鱼咬钩（进入收竿窗口） */
  'fishing:bite': { x: number; y: number; z: number };
  /** 成功钓起战利品 */
  'fishing:catch': { item: string; count: number };
  /** 生存模式：背包变化（kind: block/item） */
  'inventory:change': { key: string; count: number };
  /** 装备穿戴 / 耐久变化（slot 为 null 表示背包装备） */
  'equipment:change': { slot: string | null; id: string | null; durability: number };
  /** 装备耐久耗尽损坏 */
  'equipment:broken': { id: string; source: 'held' | 'armor' };
  /** 生存模式：空手右键工作台，请求打开合成界面 */
  'crafting:open': { x: number; y: number; z: number };
  // ---- P5-3：附魔台与铁砧 ----
  /** 右键附魔台，请求打开附魔界面 */
  'enchanting:open': { x: number; y: number; z: number };
  /** 右键铁砧，请求打开修理 / 合并界面 */
  'anvil:open': { x: number; y: number; z: number };
  // ---- P8-B：信标效果选择 ----
  /** 右键信标，请求打开效果选择面板 */
  'beacon:open': { x: number; y: number; z: number };
  'furnace:open': { x: number; y: number; z: number };
  /** 合成完成（配方 id / 产物材料 / 数量） */
  'crafting:crafted': { recipe: string; result: string; count: number };
  // ---- 绘画台与画（1.6.9-alpha.2）----
  /** 生存模式：右键绘画台，请求打开画板 */
  'painting:open': { x: number; y: number; z: number };
  /** 一幅画被挂上墙（face 为朝向法线下标 0..3） */
  'painting:place': { id: number; x: number; y: number; z: number; face: number };
  /** 一幅画离开墙面（被取下 / 支撑方块被破坏） */
  'painting:remove': { id: number; x: number; y: number; z: number };
  /** 画板提交像素（供存档与插件观测） */
  'painting:commit': { id: number };
  // ---- P6 展示框 ----
  /** 展示框挂上竖直墙面（face 为朝向法线下标 0..3） */
  'itemFrame:place': { x: number; y: number; z: number; face: number };
  /** 框内放入 / 替换物品（位置） */
  'itemFrame:item': { x: number; y: number; z: number };
  /** 框体旋转一级（位置） */
  'itemFrame:rotate': { x: number; y: number; z: number };
  /** 空框被取下 / 支撑方块被破坏（位置） */
  'itemFrame:remove': { x: number; y: number; z: number };
  // ---- P6 盔甲架 ----
  /** 盔甲架放上实心块顶面（基座格） */
  'armorStand:place': { x: number; y: number; z: number };
  /** 右手放入 / 替换物品（基座格） */
  'armorStand:item': { x: number; y: number; z: number };
  /** 架子转向一级（基座格） */
  'armorStand:rotate': { x: number; y: number; z: number };
  /** 架子被取下 / 支撑方块被破坏（基座格） */
  'armorStand:remove': { x: number; y: number; z: number };
  /** 生存模式：空手右键营火，请求打开营火烤制界面（PR4） */
  'campfire:open': { x: number; y: number; z: number };
  /** 农夫乐事：砧板切好一份食材（input → output 均为物品名） */
  'kitchen:cut': { x: number; y: number; z: number; input: string; output: string };
  /** 农夫乐事：汤锅放入 / 取回材料（count 为本次操作的份数） */
  'kitchen:pot': { x: number; y: number; z: number; material: string; count: number };
  /** 农夫乐事：汤锅出一道菜 */
  'kitchen:cooked': { x: number; y: number; z: number; recipe: string; output: string; count: number };
  /** 生存模式：右键床，请求设置重生点并在夜晚就寝跳夜（1.6.8-alpha.2） */
  'bed:use': { x: number; y: number; z: number };
  'game:start': { seed: number };
  /** 首次进入行星探索扇区；visited 为累计已访问扇区数 */
  'planet:sector': { index: number; visited: number };
  /** 首次完成纬线 / 经线环游；completed 为累计完成环线数 */
  'planet:journey': { line: string; completed: number };
  /** 行星式内容更新：流星雨之夜开始（每场流星雨只广播一次）；aurora 为当前极光强度 0~1（无限世界恒 0） */
  'sky:starfall': { day: number; intensity: number; aurora: number };
  /** 溶洞更新：溶洞滴水季开始（每轮只广播一次）；riverLevel 为地下河相对水位 0.35~1 */
  'cave:karstflow': { day: number; intensity: number; riverLevel: number };
  /** 1.6.14 岩浆喷涌：单口熔岩喷涌口触发（含本次写入的瞬时岩浆格数） */
  'lava:vent:eruption': { x: number; y: number; z: number; day: number; intensity: number; blocks: number };
  /** 1.6.14 岩浆喷涌：全球喷涌窗口开启（HUD toast / 音效） */
  'lava:eruption': { day: number; intensity: number };
  'game:pause': { paused: boolean };
  'save:done': { bytes: number };
  /** v1.2.0 新增：服务与插件生命周期 */
  'service:ready': { services: string[] };
  'plugin:registered': { id: string };
  'plugin:enabled': { id: string };
  'plugin:disabled': { id: string };
  'plugin:error': { id: string; error: string };
  /** v1.5.0：插件热重载完成 */
  'plugin:reloaded': { id: string };
  /** v1.5.0：WASM 内核通过自检并接管噪声计算 */
  'wasm:ready': { abi: number; bytes: number; sha256: string; samples: number };
  /** v1.5.0：WASM 失败已回退纯 JS */
  'wasm:fallback': { reason: string; code?: string };
  /**篮球投出（坐标脚底中心） */
  'basketball:throw': { id: number; x: number; y: number; z: number };
  /**篮球被拍打 */
  'basketball:slap': { id: number; x: number; y: number; z: number };
  /**篮球落地反弹，strength 为 moveBody 之前的入射速度绝对值 */
  'basketball:bounce': { id: number; x: number; y: number; z: number; strength: number };
  /**走近拾取篮球 */
  'basketball:pickup': { x: number; y: number; z: number };
  // ---- 四季与天候 ----
  /** 天气形态切换（kind/form 原子切换，darkness/intensity 为平滑值） */
  'weather:change': WeatherSnapshot;
  /** 雷暴闪光触发（用于雷声 / 粒子反馈） */
  'weather:lightning': { x: number; y: number; z: number };
  // ---- 极寒寒潮 ----
  /** 寒潮预警：即将来袭（可用来提前提示玩家囤积热源） */
  'cold:wave:warning': { day: number; intensity: number };
  /** 极寒来袭：进入极寒阶段 */
  'cold:wave:start': { day: number; intensity: number };
  /** 寒潮结束：回到平静 */
  'cold:wave:end': { day: number; intensity: number };
  // ---- 热浪（热带风光） ----
  /** 热浪预警：即将来袭（可用来提前提示玩家备好水源 / 阴凉） */
  'heat:wave:warning': { day: number; intensity: number };
  /** 热浪来袭：进入热浪阶段 */
  'heat:wave:start': { day: number; intensity: number };
  /** 热浪结束：回到平静 */
  'heat:wave:end': { day: number; intensity: number };
  // ---- 沙尘暴（荒芜的大陆） ----
  /** 沙尘暴预警：即将来袭（可用来提前提示玩家找遮蔽 / 补水分） */
  'dust:storm:warning': { day: number; intensity: number };
  /** 沙尘暴来袭：进入沙尘阶段 */
  'dust:storm:start': { day: number; intensity: number };
  /** 沙尘暴结束：回到平静 */
  'dust:storm:end': { day: number; intensity: number };
  // ---- 沙暴（沙漠与绿洲） ----
  /** 沙暴预警：即将来袭（提示玩家防风蚀 / 遮蔽） */
  'sand:storm:warning': { day: number; intensity: number };
  /** 沙暴来袭：进入沙暴阶段 */
  'sand:storm:start': { day: number; intensity: number };
  /** 沙暴结束：回到平静 */
  'sand:storm:end': { day: number; intensity: number };
  // ---- 地质活动（地脉苏醒） ----
  /** 每轮应力周期切换：插件 / 诊断只读观测 */
  'geo:stress': { day: number; cycle: number; stress: number };
  /** 前震预警 / 主震 / 平息：kind 标明本轮派生出的灾害类型 */
  'geo:quake:warning': {
    day: number;
    intensity: number;
    magnitude: number;
    epicenter: GeoPoint;
    kind: GeoKind;
  };
  'geo:quake:start': {
    day: number;
    intensity: number;
    magnitude: number;
    epicenter: GeoPoint;
    kind: GeoKind;
  };
  'geo:quake:end': { day: number; intensity: number; epicenter: GeoPoint; kind: GeoKind };
  /** 火山苏醒（warning 阶段）/ 平息 */
  'geo:eruption:start': { day: number; intensity: number; center: GeoPoint };
  'geo:eruption:end': { day: number; intensity: number; center: GeoPoint };
  /** 海啸退潮预警 / 波前登岸 / 消退 */
  'geo:tsunami:warning': {
    day: number;
    intensity: number;
    front: GeoPoint;
    direction: number;
  };
  'geo:tsunami:landfall': {
    day: number;
    intensity: number;
    front: GeoPoint;
    direction: number;
  };
  'geo:tsunami:end': { day: number; intensity: number; front: GeoPoint };
  // ---- 内容更新：弓箭 ----
  /** 玩家射出箭矢（发射点，非落点） */
  'bow:shoot': { x: number; y: number; z: number };
  /** 箭矢命中：生物给出类型，方块给出坐标 */
  'arrow:shoot': { x: number; y: number; z: number };
  /** 雪球出手（PR-2 投掷物，命中反馈复用 arrow:hit） */
  'snowball:throw': { x: number; y: number; z: number };
  'arrow:hit':
    | { kind: 'entity'; type: string }
    | { kind: 'block'; x: number; y: number; z: number }
    | { kind: 'player' };
  // ---- 内容更新：村民与流浪商人（1.6.3-alpha.1） ----
  /** 右键村民 / 流浪商人请求打开交易面板（kind 决定用哪张报价表） */
  'trade:open': { entityId: number; kind: 'villager' | 'trader' };
  /** 交易面板关闭 */
  'trade:close': { entityId: number };
  /** 一次成交：give 为实付（浮动后），get 为实得；两者都是材料标识 */
  'trade:deal': {
    entityId: number;
    kind: 'villager' | 'trader';
    offerId: string;
    give: { mat: string; count: number };
    get: { mat: string; count: number };
  };
}
