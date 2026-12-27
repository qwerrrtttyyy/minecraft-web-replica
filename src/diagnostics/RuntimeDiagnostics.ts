import type { GameMode } from '../core/types';
import { VERSION } from '../core/version';
import { parseDependency } from '../services/plugins/semver';

/**
 * 运行时诊断组（v1.3.2）。
 *
 * 只读取组装根收集的快照，不依赖 three.js / DOM 业务对象，因此：
 * - 浏览器内可经 `CraftAPI.diagnostics.run()` / F3 面板按需执行；
 * - Node 侧可直接用假快照做纯逻辑回归（test/diagnostics-check.cjs）；
 * - 检查项覆盖近期修复过的高风险不变量：Worker 配置、区块网格收敛、
 *   暂停态输入残留、插件生命周期、死亡状态一致性、保存脏标记。
 */

/**
 * section 化后 dirty / inFlight 都按 section key 计数（每列最多 16 段），
 * 与 chunkManager.BACKLOG_LIMIT 保持一致。诊断模块只读快照，不 import 业务模块，
 * 因此在此镜像该常量；改动 chunkManager.BACKLOG_LIMIT 时必须同步。
 */
const BACKLOG_WARN_LIMIT = 80;

export type DiagnosticSeverity = 'error' | 'warn';

export interface DiagnosticIssue {
  id: string;
  severity: DiagnosticSeverity;
  message: string;
}

export type DiagnosticMode = 'title' | 'loading' | 'playing' | 'paused' | 'dead';

export interface DiagnosticSnapshot {
  version: string;
  mode: DiagnosticMode;
  gameMode: GameMode;
  player: { x: number; y: number; z: number; fallDistance: number } | null;
  input: { enabled: boolean; pressedKeys: string[] };
  chunks: {
    loading: boolean;
    mesherMode: 'worker' | 'main';
    workerCount: number;
    renderDistance: number;
    generated: number;
    meshed: number;
    dirty: number;
    inFlight: number;
    configReady: boolean;
    configRevision: number;
    missingMeshes: number;
    unlitChunks: number;
    /** v1.5.1：累计网格化 quad 数（可选，旧快照不含此字段时跳过相关检查） */
    meshQuads?: number;
    /** v1.5.1：累计网格化区块数（可选） */
    meshChunks?: number;
    /** 当前驻留区块总数（可选，旧快照不含时跳过驻留上限检查） */
    resident?: number;
    /** 驻留上限（可选） */
    maxResident?: number;
    /** 卸载后重新生成的累计次数（可选，仅作观测） */
    regenerations?: number;
  };
  plugins: { id: string; state: string; dependencies?: string[] }[];
  events: { subscribers: number; channels: number; emitted: number };
  survival: { health: number; hunger: number; breath: number; dead: boolean } | null;
  entities: number;
  save: { dirty: boolean; lastOkAt: number };
  /** 观测层错误库快照（可选，旧快照不含此字段时跳过相关检查） */
  errors?: {
    unique: number;
    total: number;
    lastMessage?: string;
  };
  /** v1.6：植物生态快照（可选，旧快照不含此字段时跳过相关检查） */
  plant?: {
    /** 当前跟踪的植物数量 */
    tracked: number;
    /** 平均能量 0~100 */
    avgEnergy: number;
    /** 恢复后发现的能量越界条目数，正常应为 0 */
    invalidEnergy: number;
  };
  /** v1.6.0-beta.3：摄影模式快照（可选，旧快照缺字段时跳过相关检查） */
  photo?: {
    active: boolean;
    cameraOwner: string | null;
    fov: number;
  };
  /** 四季与天候快照（可选，旧快照缺字段时跳过相关检查） */
  weather?: {
    kind: string;
    form: string;
    intensity: number;
    darkness: number;
    /** 由实际写入值反推的方块光天气因子 */
    chunkDarkness: number;
    /** 由实际写入值反推的实体光天气因子 */
    entityDarkness: number;
    flash: number;
    rainLevel: number;
  };
  /** 1.6.1-alpha.1 极寒寒潮快照（可选，旧快照缺字段时跳过相关检查） */
  coldWave?: {
    phase: string;
    intensity: number;
    cycle: number;
  };
  /** v1.5.0：WASM 运行时快照（可选，旧快照不含此字段时跳过相关检查） */
  wasm?: {
    status: string;
    abi: number;
    fallbackCount: number;
    selfCheckMismatches?: number;
    /** v1.5.4：实际生效的噪声后端；旧快照缺字段时跳过相关检查 */
    backend?: 'js' | 'wasm' | 'pending';
    /** v1.5.4：自适应对称基准耗时（毫秒）；旧快照缺字段时跳过 */
    benchJsMs?: number;
    benchWasmMs?: number;
  };
  /** 高性能服务体系快照（调度器 + 采样，可选，旧快照不含时跳过相关检查） */
  perf?: {
    frames: number;
    systems: number;
    frameAvgMs: number;
    frameP95Ms: number;
    budgetMs: number;
    schedulerFrames: number;
    skippedBudget: number;
    errors: number;
  };
}

export interface DiagnosticReport {
  ok: boolean;
  checked: number;
  errors: number;
  warnings: number;
  durationMs: number;
  issues: DiagnosticIssue[];
}

const finite = (v: number) => Number.isFinite(v);

/**
 * 单区块平均 quad 数预算。
 *
 * 参照值：逐面输出约 2080 quad/区块，Greedy 合并后约 1240 quad/区块，
 * 平滑光照（四角光照不一致时退回逐面）后实测约 1420 quad/区块。
 * 预算取 2400：统计口径已改为「当前驻留几何」（不再被重复网格化虚增），
 * 16³ 分段会在段边界损失少量跨段合并；逐面基线的量级远高于此，仍能抓住合并失效。
 */
export const MERGE_BUDGET_QUADS_PER_CHUNK = 2400;

export function runRuntimeDiagnostics(s: DiagnosticSnapshot, now = Date.now()): DiagnosticReport {
  const started = typeof performance !== 'undefined' ? performance.now() : 0;
  const issues: DiagnosticIssue[] = [];
  let checked = 0;

  const check = (id: string, pass: boolean, message: string, severity: DiagnosticSeverity = 'error') => {
    checked++;
    if (!pass) issues.push({ id, severity, message });
  };

  check('version', s.version === VERSION, `版本号不一致：运行时 ${s.version}，常量 ${VERSION}`);

  // ---- 玩家 ----
  const p = s.player;
  check(
    'player.position',
    !!p && finite(p.x) && finite(p.y) && finite(p.z) && p.y >= -1 && p.y < 512,
    p ? `玩家坐标异常：${p.x},${p.y},${p.z}` : '玩家对象缺失',
  );
  check(
    'player.fallDistance',
    !!p && finite(p.fallDistance) && p.fallDistance >= 0,
    p ? `摔落距离异常：${p.fallDistance}` : '玩家对象缺失',
  );

  // ---- 输入状态机 ----
  check('input.enabled', s.mode !== 'playing' || s.input.enabled, '处于 playing 但 input.enabled=false');
  check(
    'input.staleKeys',
    s.input.pressedKeys.length === 0 || s.input.enabled,
    `输入已禁用但仍有按键未释放：${s.input.pressedKeys.join(', ')}`,
  );

  // ---- 区块 / Worker ----
  const c = s.chunks;
  check('chunks.config', c.configReady && c.configRevision >= 0, '网格配置未就绪（Worker 可能仍在使用旧方块元数据）');
  // invalidateConfig 漏调检测：已有生成区块却配置未对齐，说明注册方块/纹理后漏调
  // invalidateConfig()，或部分 Worker 未确认当前 revision —— 这些区块在用旧元数据。
  // 空世界（generated === 0）时 configReady=false 可能只是启动竞态，由 chunks.config 兜底。
  check(
    'chunks.configDrift',
    c.generated === 0 || c.configReady,
    `已生成 ${c.generated} 个区块但配置未对齐（invalidateConfig 漏调或 Worker 未确认 revision=${c.configRevision}）`,
  );
  if (c.mesherMode === 'worker') {
    check('chunks.worker', c.workerCount >= 1 && c.workerCount <= 8, `Worker 池数量异常：${c.workerCount}`);
  }
  if (s.mode === 'playing' || s.mode === 'paused') {
    check('chunks.unlit', c.unlitChunks === 0, `有 ${c.unlitChunks} 个已生成区块未初始化光照`);
    check('chunks.ghostMesh', c.meshed <= Math.max(1, c.generated), `网格数 ${c.meshed} 超过已生成区块 ${c.generated}`);
    check(
      'chunks.missingMesh',
      c.loading || c.missingMeshes === 0 || c.dirty > 0 || c.inFlight > 0,
      `${c.missingMeshes} 个视距内区块既无网格也无在途任务`,
    );
    check(
      'chunks.backlog',
      c.dirty + c.inFlight <= BACKLOG_WARN_LIMIT,
      `网格队列积压：dirty=${c.dirty} inFlight=${c.inFlight}`,
      'warn',
    );
    if (c.resident !== undefined && c.maxResident !== undefined) {
      check(
        'chunks.residentCap',
        c.resident <= c.maxResident,
        `驻留区块 ${c.resident} 超过上限 ${c.maxResident}（LRU 淘汰可能失效）`,
        'warn',
      );
    }
    // 平滑光照会让「四角光照不一致」的面退回逐面输出，Greedy 收益因此变薄。
    // 这个预算专门盯住「合并彻底失效」：一旦平均 quad 数逼近逐面基线，
    // 说明合并规则被改坏了（而不是单纯变慢），必须报出来而不是默默吃掉帧率。
    if (c.meshQuads !== undefined && c.meshChunks !== undefined && c.meshChunks > 0) {
      const perChunk = c.meshQuads / c.meshChunks;
      check(
        'chunks.mergeBudget',
        perChunk <= MERGE_BUDGET_QUADS_PER_CHUNK,
        `平均每区块 ${perChunk.toFixed(0)} quad 超过预算 ${MERGE_BUDGET_QUADS_PER_CHUNK}` + '（Greedy 合并可能已失效）',
      );
    }
  }

  // ---- 插件 / 事件 ----
  const failed = s.plugins.filter((pl) => pl.state === 'failed');
  check('plugins.failed', failed.length === 0, `插件初始化失败：${failed.map((pl) => pl.id).join(', ')}`);
  const byId = new Map(s.plugins.map((pl) => [pl.id, pl]));
  // dependencies 允许 `id@^1.2.0` 形式；必须用与 PluginService 相同的解析取出裸 id，
  // 否则版本限定的依赖会被误判为「未启用」。
  const dangling = s.plugins.filter(
    (pl) =>
      pl.state === 'enabled' &&
      (pl.dependencies ?? []).some((dep: string) => byId.get(parseDependency(dep)?.id ?? dep)?.state !== 'enabled'),
  );
  check(
    'plugins.dependency',
    dangling.length === 0,
    `启用中的插件缺少已启用的依赖：${dangling.map((pl) => `${pl.id}→${(pl.dependencies ?? []).join(',')}`).join('；')}`,
  );
  check('events.subscribers', s.events.subscribers >= 0 && s.events.channels >= 0, '事件服务统计为负值');
  if (s.mode === 'playing') {
    check('events.alive', s.events.subscribers > 0, 'playing 状态下事件总线没有任何订阅者', 'warn');
  }

  // ---- 生存 / 死亡状态 ----
  if (s.gameMode === 'survival' && s.survival) {
    const v = s.survival;
    check(
      'survival.ranges',
      finite(v.health) &&
        v.health >= 0 &&
        v.health <= 20 &&
        finite(v.hunger) &&
        v.hunger >= 0 &&
        v.hunger <= 20 &&
        finite(v.breath) &&
        v.breath >= 0 &&
        v.breath <= 15,
      `生存数值越界：health=${v.health} hunger=${v.hunger} breath=${v.breath}`,
    );
    check('survival.deadState', !(s.mode === 'playing' && v.dead), '生存状态已死亡，但主状态机仍在 playing');
    check('survival.deadOverlay', !(s.mode === 'dead' && !v.dead), '主状态机为 dead，但生存状态未标记死亡', 'warn');
  }

  // ---- 植物生态（v1.6）----
  const pl = s.plant;
  if (pl) {
    check('plant.tracked', Number.isInteger(pl.tracked) && pl.tracked >= 0, `跟踪植物数异常：${pl.tracked}`);
    check(
      'plant.energy',
      finite(pl.avgEnergy) &&
        pl.avgEnergy >= 0 &&
        pl.avgEnergy <= 100 &&
        Number.isInteger(pl.invalidEnergy) &&
        pl.invalidEnergy === 0,
      `植物能量快照异常：avg=${pl.avgEnergy} invalid=${pl.invalidEnergy}`,
    );
  }

  // ---- 摄影模式（v1.6.0-beta.3）----
  // 相机归属必须与模式一致：取景时若被玩家控制回路抢回，或退出后没有归还，
  // 都会留下「模式与相机不一致」的隐蔽故障，必须在诊断里报出来。
  const photoSnap = s.photo;
  if (photoSnap) {
    check(
      'photo-camera-owner',
      photoSnap.active ? photoSnap.cameraOwner === 'photo' : photoSnap.cameraOwner !== 'photo',
      `摄影模式 active=${photoSnap.active} 但相机归属为 ${photoSnap.cameraOwner}`,
    );
  }

  // ---- WASM（v1.5.0）----
  const w = s.wasm;
  if (w) {
    check(
      'wasm.status',
      ['disabled', 'unavailable', 'ready', 'fallback'].includes(w.status),
      `WASM 状态非法：${w.status}`,
    );
    check(
      'wasm.abi',
      w.status === 'disabled' || w.status === 'unavailable' || w.abi >= 1,
      `WASM 已就绪但 ABI 非法：${w.abi}`,
    );
    check(
      'wasm.fallback',
      w.status === 'fallback' || w.status === 'disabled' || w.fallbackCount === 0,
      `WASM 状态 ${w.status} 却记录了 ${w.fallbackCount} 次回退`,
    );
    check(
      'wasm.selfcheck',
      (w.selfCheckMismatches ?? 0) === 0 || w.status !== 'ready',
      `WASM 自检存在 ${w.selfCheckMismatches} 处不一致却仍处于 ready`,
      'warn',
    );
    // 新字段可选：旧快照缺字段时跳过，不误报
    if (w.backend !== undefined) {
      check(
        'wasm.backend',
        w.backend === 'js' || w.backend === 'wasm' || w.backend === 'pending',
        `WASM 后端取值非法：${w.backend}`,
      );
    }
    if (w.benchJsMs !== undefined && w.benchWasmMs !== undefined) {
      check(
        'wasm.bench',
        finite(w.benchJsMs) && w.benchJsMs >= 0 && finite(w.benchWasmMs) && w.benchWasmMs >= 0,
        `WASM 基准耗时非法：js=${w.benchJsMs} wasm=${w.benchWasmMs}`,
      );
    }
  }

  // ---- 四季与天候 ----
  const weatherSnap = s.weather;
  if (weatherSnap) {
    check(
      'weather.factor',
      finite(weatherSnap.darkness) &&
        weatherSnap.darkness >= 0 &&
        weatherSnap.darkness <= 1 &&
        finite(weatherSnap.flash) &&
        weatherSnap.flash >= 0 &&
        weatherSnap.flash <= 1,
      `天气因子非法：darkness=${weatherSnap.darkness} flash=${weatherSnap.flash}`,
    );
    check(
      'weather.intensity',
      finite(weatherSnap.intensity) &&
        weatherSnap.intensity >= 0 &&
        weatherSnap.intensity <= 1 &&
        finite(weatherSnap.rainLevel) &&
        weatherSnap.rainLevel >= 0 &&
        weatherSnap.rainLevel <= 1,
      `降水强度非法：intensity=${weatherSnap.intensity} rainLevel=${weatherSnap.rainLevel}`,
    );
    // 闪电瞬间两套通道存在一帧相位差，跳过该帧避免误报
    if (weatherSnap.flash < 0.01) {
      check(
        'weather.channels',
        finite(weatherSnap.chunkDarkness) &&
          finite(weatherSnap.entityDarkness) &&
          Math.abs(weatherSnap.chunkDarkness - weatherSnap.entityDarkness) < 1e-3,
        `两套光照通道天气因子不一致：chunk=${weatherSnap.chunkDarkness} entity=${weatherSnap.entityDarkness}`,
      );
    }
  }

  // ---- 高性能服务体系（调度器 + 采样）----
  // 调度器隔离系统异常，因此单看主循环「没崩」不能说明系统健康；这里把被吞掉的
  // 异常次数翻出来：只要有一个系统在每帧抛错，就会被调度器静默隔离，必须报出来。
  const pf = s.perf;
  if (pf) {
    check(
      'perf.counters',
      Number.isInteger(pf.frames) &&
        pf.frames >= 0 &&
        Number.isInteger(pf.systems) &&
        pf.systems >= 0 &&
        Number.isInteger(pf.schedulerFrames) &&
        pf.schedulerFrames >= 0 &&
        Number.isInteger(pf.skippedBudget) &&
        pf.skippedBudget >= 0 &&
        finite(pf.budgetMs) &&
        pf.budgetMs >= 0 &&
        finite(pf.frameAvgMs) &&
        pf.frameAvgMs >= 0 &&
        finite(pf.frameP95Ms) &&
        pf.frameP95Ms >= 0,
      `性能服务统计非法：frames=${pf.frames} systems=${pf.systems} avg=${pf.frameAvgMs} p95=${pf.frameP95Ms}`,
    );
    check('perf.systemErrors', pf.errors === 0, `调度器隔离了 ${pf.errors} 次系统异常（有系统在持续抛错）`);
  }

  // ---- 极寒寒潮 ----
  const coldWaveSnap = s.coldWave;
  if (coldWaveSnap) {
    check(
      'coldWave.intensity',
      finite(coldWaveSnap.intensity) && coldWaveSnap.intensity >= 0 && coldWaveSnap.intensity <= 1,
      `寒潮强度非法：${coldWaveSnap.intensity}`,
    );
    check(
      'coldWave.phase',
      ['calm', 'warning', 'active', 'fading'].includes(coldWaveSnap.phase) &&
        Number.isInteger(coldWaveSnap.cycle) &&
        coldWaveSnap.cycle >= 0 &&
        (coldWaveSnap.phase === 'calm' ? coldWaveSnap.intensity === 0 : coldWaveSnap.intensity >= 0),
      `寒潮阶段与强度不一致：phase=${coldWaveSnap.phase} intensity=${coldWaveSnap.intensity}`,
    );
  }

  // ---- 观测层错误记录 ----
  // 错误库汇总的是全局未捕获异常 / 调度器系统抛错 / 事件订阅者抛错 / console.error。
  // 这些异常大多被隔离层接住，主循环「没崩」不代表没出错，必须显式报出来。
  const errSnap = s.errors;
  if (errSnap) {
    check(
      'errors.counters',
      Number.isInteger(errSnap.unique) &&
        errSnap.unique >= 0 &&
        Number.isInteger(errSnap.total) &&
        errSnap.total >= errSnap.unique,
      `错误统计非法：unique=${errSnap.unique} total=${errSnap.total}`,
    );
    check(
      'errors.captured',
      errSnap.unique === 0,
      `捕获到 ${errSnap.unique} 条错误记录（共 ${errSnap.total} 次）${errSnap.lastMessage ? `：${errSnap.lastMessage}` : ''}`,
      'warn',
    );
  }

  // ---- 实体 / 存档 ----
  check('entities.count', intOrZero(s.entities), `实体数量异常：${s.entities}`);
  check('entities.cap', s.entities <= 200, `实体数量偏高：${s.entities}`, 'warn');
  check(
    'save.staleness',
    !s.save.dirty || s.save.lastOkAt <= 0 || now - s.save.lastOkAt < 30_000,
    `存档已脏超过 ${Math.round((now - s.save.lastOkAt) / 1000)} 秒`,
    'warn',
  );

  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.length - errors;
  return {
    ok: issues.length === 0,
    checked,
    errors,
    warnings,
    durationMs: (typeof performance !== 'undefined' ? performance.now() : 0) - started,
    issues,
  };
}

/** 控制台分组输出：只在有问题时调用（warn 不会污染 pageerror 断言） */
export function logDiagnosticReport(report: DiagnosticReport): void {
  if (report.issues.length === 0) return;
  const title = `[diagnostics] ${report.issues.length} 项异常（error ${report.errors} / warn ${report.warnings}）`;
  if (typeof console.groupCollapsed === 'function') console.groupCollapsed(title);
  else console.warn(title);
  for (const issue of report.issues) console.warn(`[${issue.severity}] ${issue.id}: ${issue.message}`);
  if (typeof console.groupEnd === 'function') console.groupEnd();
}

/**
 * 定时运行器：组装根注入快照收集函数。
 * 自动运行只负责产生最新报告；是否输出控制台由 onReport 决定（避免刷屏）。
 */
export class DiagnosticsRunner {
  private report: DiagnosticReport | null = null;
  private lastSnapshotStore: DiagnosticSnapshot | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private signature = '';

  constructor(
    private readonly collect: () => DiagnosticSnapshot,
    private readonly onReport?: (report: DiagnosticReport) => void,
  ) {}

  run(): DiagnosticReport {
    const snap = this.collect();
    this.lastSnapshotStore = snap;
    const report = runRuntimeDiagnostics(snap);
    this.report = report;
    this.onReport?.(report);
    return report;
  }

  /** 最近一次采集的原始快照（供 DevTools JSON 面板只读消费） */
  get lastSnapshot(): DiagnosticSnapshot | null {
    return this.lastSnapshotStore;
  }

  /** 定时运行；问题集合发生变化时才回调，持续故障不会每 10 秒刷一次日志 */
  start(intervalMs = 10_000): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      const report = this.run();
      const sig = report.issues.map((i) => `${i.id}:${i.message}`).join('|');
      if (sig !== this.signature) {
        this.signature = sig;
        if (report.issues.length > 0) logDiagnosticReport(report);
      }
    }, intervalMs);
  }

  stop(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  get last(): DiagnosticReport | null {
    return this.report;
  }

  dispose(): void {
    this.stop();
  }
}

function intOrZero(v: number): boolean {
  return Number.isInteger(v) && v >= 0;
}
