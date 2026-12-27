/**
 * 开发者工具面板（DevTools）。
 *
 * 形态：游戏内悬浮覆盖层，不暂停游戏、不改业务状态，只读观测。
 * 入口：设置页 `devTools` 开关 + F3 快捷键；URL `?devtools=1` 强制打开。
 * 样式：自包含 `<style>`，参考 `ui/jei.ts`，不侵入全局样式表。
 *
 * 七个 Tab（全部只读）：
 *  1. 日志        LogService 环形缓冲，按级别/作用域过滤，支持搜索 / 清空 / 导出 JSON
 *  2. 函数图      PerfService 逐系统耗时（p50/p95/max），柱状图定位热点
 *  3. 插件列表    PluginService 插件记录（id / state / duration / warnings / 依赖）
 *  4. JSON 概览   DiagnosticSnapshot 全量快照，可折叠展开、复制 / 下载
 *  5. 计算日志    FrameScheduler + PerfService 帧耗时、超预算、逐系统调度
 *  6. 运行时诊断  DiagnosticsRunner 检查项（ok / error / warn），逐项显示
 *  7. 错误报告    ErrorReporter 错误库（去重计数 / 堆栈 / 上下文），可复制或下载完整报告
 */

import type { Options } from '../core/options';
import { VERSION } from '../core/version';
import type { DiagnosticSnapshot, DiagnosticsRunner } from '../diagnostics/RuntimeDiagnostics';
import type { EventService } from '../services/events';
import type { ErrorReportBundle, ErrorReporter } from '../services/logging/ErrorReporter';
import { buildErrorReport, formatErrorReportText } from '../services/logging/ErrorReporter';
import { type LogLevel, type LogService, safeJson } from '../services/logging/LogService';
import type { FrameScheduler, SchedulerStats } from '../services/perf/FrameScheduler';
import type { PerfService } from '../services/perf/PerfService';
import type { PluginService } from '../services/plugins';
import { collectEnvironment } from './observability';

export interface DevToolsDeps {
  settings: Options;
  services: {
    log: LogService;
    errors: ErrorReporter;
    perf: PerfService;
    plugins: PluginService;
    events: EventService;
    scheduler: FrameScheduler;
  };
  diagnostics: {
    runner: DiagnosticsRunner;
    snapshot: () => DiagnosticSnapshot | null;
  };
  /** 完整错误报告构建器（装配根注入；缺省时用当前依赖即时拼装） */
  errorReport?: () => ErrorReportBundle;
}

const PANEL_CSS = `
.mc-devtools{position:fixed;top:8px;right:8px;z-index:200;width:min(980px,96vw);max-height:92vh;display:flex;flex-direction:column;background:#16161a;border:1px solid #3a3a45;border-radius:8px;overflow:hidden;box-shadow:0 8px 32px rgba(0,0,0,.6);font:13px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:#eee}
.mc-devtools.hidden{display:none !important}
.mc-devtools-bar{display:flex;gap:0;overflow-x:auto;border-bottom:1px solid #2a2a33}
.mc-devtools-bar .tab{flex:none;padding:8px 12px;background:#1e1e26;border-bottom:2px solid transparent;color:#9aa0b1;cursor:pointer;font-size:12px;white-space:nowrap}
.mc-devtools-bar .tab:hover{background:#26262f;color:#cbd2e0}
.mc-devtools-bar .tab.active{color:#fff;border-bottom-color:#58a6ff;background:#24242e}
.mc-devtools-bar .tab.dot::after{content:'';display:inline-block;width:6px;height:6px;border-radius:50%;background:#f85149;margin-left:6px}
.mc-devtools-head{display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border-bottom:1px solid #2a2a33;background:#1e1e26}
.mc-devtools-title{font-weight:600;font-size:13px;color:#cbd2e0}
.mc-devtools-actions{display:flex;gap:6px}
.mc-devtools-btn{padding:4px 10px;background:#2a2a33;border:1px solid #3e3e48;border-radius:4px;color:#cbd2e0;cursor:pointer;font:inherit;font-size:12px}
.mc-devtools-btn:hover{background:#33333e;border-color:#58a6ff}
.mc-devtools-btn.danger{background:#2a1a1a;border-color:#5a2a2a;color:#f8a1a1}
.mc-devtools-btn.danger:hover{background:#332222;border-color:#f85149}
.mc-devtools-body{flex:1;overflow:auto;padding:10px;background:#0f0f12}
.mc-devtools-section{margin-bottom:12px}
.mc-devtools-section h2{font-size:12px;margin:0 0 6px 0;color:#8b949e;text-transform:uppercase;letter-spacing:.06em}
.mc-devtools-empty{color:#6e7681;font-style:italic;padding:8px 0}
table.devtools{width:100%;border-collapse:collapse;font-size:12px}
table.devtools th{text-align:left;padding:4px 6px;color:#8b949e;border-bottom:1px solid #2a2a33;background:#16161a}
table.devtools td{padding:4px 6px;border-bottom:1px solid #1c1c24;vertical-align:top}
table.devtools tr:hover td{background:#1e1e26}
.state-badge{display:inline-block;padding:1px 6px;border-radius:9px;font-size:11px;font-weight:600;text-transform:uppercase}
.state-enabled{background:#1b4532;color:#a7f3d0}
.state-disabled{background:#452a1b;color:#fca5a5}
.state-failed{background:#5a1a1a;color:#fecaca}
.state-registered{background:#333844;color:#9aa0b1}
.level-badge{display:inline-block;padding:1px 6px;border-radius:9px;font-size:10px;font-weight:600;text-transform:uppercase}
.level-debug{background:#333844;color:#9aa0b1}
.level-info{background:#1b4532;color:#a7f3d0}
.level-warn{background:#7a5a1a;color:#fcd34d}
.level-error{background:#5a1a1a;color:#fecaca}
.devtools-bar{display:flex;gap:6px;align-items:center;margin-bottom:8px}
.devtools-search{width:220px;padding:4px 8px;background:#16161a;border:1px solid #3a3a45;border-radius:4px;color:#cbd2e0;font:inherit;font-size:12px}
.devtools-search:focus{outline:none;border-color:#58a6ff}
.devtools-select{padding:4px 8px;background:#16161a;border:1px solid #3a3a45;border-radius:4px;color:#cbd2e0;font:inherit;font-size:12px}
pre.devtools-json{background:#0d0d10;border:1px solid #2a2a33;border-radius:4px;padding:8px;overflow:auto;max-height:40vh;font:11px/1.4 'Menlo','Monaco',monospace;color:#cbd2e0}
pre.devtools-json .k{color:#ff7b72}
pre.devtools-json .s{color:#a5d6ff}
pre.devtools-json .n{color:#79c0ff}
pre.devtools-json .b{color:#d2a8ff}
pre.devtools-json .nul{color:#8b949e}
.chart{display:flex;align-items:flex-end;gap:4px;height:120px;padding-bottom:12px;background:#0d0d10;border:1px solid #2a2a33;border-radius:4px}
.chart .bar{flex:1;background:#58a6ff;border-radius:3px 3px 0 0;position:relative}
.chart .bar.warn{background:#d29922}
.chart .bar.error{background:#f85149}
.chart .bar-lab{position:absolute;bottom:100%;left:0;right:0;font-size:10px;color:#8b949e;white-space:nowrap;margin-bottom:2px}
.chart .bar-val{position:absolute;top:-14px;left:50%;transform:translateX(-50%);font-size:10px;color:#cbd2e0;white-space:nowrap}
.issue{padding:6px 8px;border-radius:4px;margin-bottom:4px;background:#0d0d10;border-left:3px solid}
.issue-error{border-left-color:#f85149;background:#1a0e0e}
.issue-warn{border-left-color:#d29922;background:#1a150b}
.issue-id{font-size:11px;font-weight:bold;color:#8b949e;text-transform:uppercase;letter-spacing:.04em}
.issue-msg{margin-top:2px;color:#cbd2e0}
.ok-bar{display:flex;align-items:center;gap:10px;padding:8px;border-radius:4px;background:#0d0d10;border:1px solid #2a2a33}
.ok-dot{width:8px;height:8px;border-radius:50%;background:#3fb950}
.ok-dot.bad{background:#f85149}
.kv{display:flex;justify-content:space-between;padding:3px 0;border-bottom:1px solid #1c1c24}
.kv .k{color:#8b949e}
.kv .v{color:#cbd2e0;font-variant-numeric:tabular-nums}
`;

/** 把对象/数组渲染成带着色的 HTML 片段（只读，不用于执行） */
export function jsonHtml(value: unknown, depth = 0): string {
  const indent = '  '.repeat(depth);
  const inner = '  '.repeat(depth + 1);
  if (value === null) return `<span class="nul">null</span>`;
  if (value === undefined) return `<span class="nul">undefined</span>`;
  if (typeof value === 'boolean') return `<span class="b">${String(value)}</span>`;
  if (typeof value === 'number')
    return Number.isFinite(value) ? `<span class="n">${value}</span>` : `<span class="n">Infinity</span>`;
  if (typeof value === 'string') return `<span class="s">"${escapeHtml(value)}"</span>`;
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const items = value.map((v) => `<div>${inner}${jsonHtml(v, depth + 1)},</div>`).join('');
    return `<span class="k">[</span>\n${items}\n${indent}<span class="k">]</span>`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>);
    if (keys.length === 0) return '{}';
    const items = keys
      .map(
        (k) =>
          `<div>${inner}<span class="k">${escapeHtml(String(k))}</span>: ${jsonHtml((value as Record<string, unknown>)[k], depth + 1)},</div>`,
      )
      .join('');
    return `<span class="k">{</span>\n${items}\n${indent}<span class="k">}</span>`;
  }
  return `<span class="s">"${escapeHtml(String(value))}"</span>`;
}

export function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );
}

export function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms.toFixed(2)}ms`;
}

export function stateColor(state: string): 'enabled' | 'disabled' | 'failed' | 'registered' {
  if (state === 'enabled') return 'enabled';
  if (state === 'failed') return 'failed';
  if (state === 'disabled') return 'disabled';
  return 'registered';
}

export function levelColor(level: LogLevel): string {
  return `level-${level}`;
}

export class DevToolsPanel {
  readonly root: HTMLElement;
  private readonly deps: DevToolsDeps;
  private activeTab: 'log' | 'graph' | 'plugins' | 'json' | 'compute' | 'diagnostics' | 'errors' = 'log';
  private logFilterLevel: LogLevel | null = null;
  private logFilterScope = '';
  private logSearch = '';
  private jsonExpanded = true;

  constructor(deps: DevToolsDeps) {
    this.deps = deps;

    if (!document.getElementById('mc-devtools-css')) {
      const style = document.createElement('style');
      style.id = 'mc-devtools-css';
      style.textContent = PANEL_CSS;
      document.head.appendChild(style);
    }

    this.root = this.mk('div', 'mc-devtools');
    // 面板默认隐藏：显隐由 settings.devTools / F3（toggle）控制
    if (!this.deps.settings?.devTools) {
      this.root.classList.add('hidden');
    }
    const close = this.mk('button', 'mc-devtools-btn', '✕') as HTMLButtonElement;
    close.title = '关闭开发者工具 (F3)';
    close.addEventListener('click', () => this.hide());

    const head = this.mk('div', 'mc-devtools-head');
    head.appendChild(this.mk('div', 'mc-devtools-title', '开发者工具'));
    const actions = this.mk('div', 'mc-devtools-actions');
    actions.appendChild(close);
    head.appendChild(actions);
    this.root.appendChild(head);

    const bar = this.mk('div', 'mc-devtools-bar');
    const tabs: Record<string, string> = {
      log: '日志',
      graph: '函数图',
      plugins: '插件列表',
      json: 'JSON 概览',
      compute: '计算日志',
      diagnostics: '运行时诊断',
      errors: '错误报告',
    };
    for (const [key, label] of Object.entries(tabs)) {
      const tab = this.mk('div', `tab ${key}`, label);
      tab.addEventListener('click', () => this.switchTab(key as DevToolsPanel['activeTab']));
      bar.appendChild(tab);
    }
    this.root.appendChild(bar);

    this.renderBody();
  }

  get isOpen(): boolean {
    return !this.root.classList.contains('hidden');
  }

  show(): void {
    this.root.classList.remove('hidden');
  }

  hide(): void {
    this.root.classList.add('hidden');
  }

  toggle(): void {
    if (this.isOpen) this.hide();
    else this.show();
  }

  private mk(tag: string, cls?: string, html?: string): HTMLElement {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (html !== undefined) el.innerHTML = html;
    return el;
  }

  private switchTab(tab: DevToolsPanel['activeTab']): void {
    this.activeTab = tab;
    this.renderBody();
  }

  private renderBody(): void {
    const old = this.root.querySelector('.mc-devtools-body');
    if (old) old.remove();
    const body = this.mk('div', 'mc-devtools-body');

    switch (this.activeTab) {
      case 'log':
        this.renderLog(body);
        break;
      case 'graph':
        this.renderGraph(body);
        break;
      case 'plugins':
        this.renderPlugins(body);
        break;
      case 'json':
        this.renderJson(body);
        break;
      case 'compute':
        this.renderCompute(body);
        break;
      case 'diagnostics':
        this.renderDiagnostics(body);
        break;
      case 'errors':
        this.renderErrors(body);
        break;
    }

    // 重建 Tab 高亮；有错误记录时「错误报告」Tab 显示红点
    const hasErrors = this.deps.services.errors.summary().total > 0;
    const tabs = this.root.querySelectorAll('.mc-devtools-bar .tab');
    for (const t of tabs) {
      const cls = t.classList as DOMTokenList;
      if (cls.contains(this.activeTab)) cls.add('active');
      else cls.remove('active');
      if (cls.contains('errors')) cls.toggle('dot', hasErrors);
    }

    this.root.appendChild(body);
  }

  // ============ Tab 1: 日志 ============
  private renderLog(body: HTMLElement): void {
    const section = this.mk('div', 'mc-devtools-section');
    section.appendChild(this.mk('h2', undefined, '开发者日志'));

    const bar = this.mk('div', 'devtools-bar');
    const levelSel = this.mk('select', 'devtools-select');
    for (const lv of ['debug', 'info', 'warn', 'error'] as LogLevel[]) {
      const o = document.createElement('option');
      o.value = lv;
      o.textContent = lv;
      if (this.logFilterLevel === lv) o.selected = true;
      levelSel.appendChild(o);
    }
    const allOpt = document.createElement('option');
    allOpt.value = '';
    allOpt.textContent = '全部级别';
    if (this.logFilterLevel === null) allOpt.selected = true;
    levelSel.prepend(allOpt);
    levelSel.addEventListener('change', (e) => {
      this.logFilterLevel = ((e.target as HTMLSelectElement).value || null) as LogLevel | null;
      this.renderBody();
    });

    const scopeIn = this.mk('input', 'devtools-search') as HTMLInputElement;
    scopeIn.type = 'text';
    scopeIn.placeholder = '按作用域过滤';
    scopeIn.value = this.logFilterScope;
    scopeIn.addEventListener('input', (e) => {
      this.logFilterScope = (e.target as HTMLInputElement).value;
      this.renderBody();
    });

    const searchIn = this.mk('input', 'devtools-search') as HTMLInputElement;
    searchIn.type = 'text';
    searchIn.placeholder = '搜索日志内容';
    searchIn.value = this.logSearch;
    searchIn.addEventListener('input', (e) => {
      this.logSearch = (e.target as HTMLInputElement).value;
      this.renderBody();
    });

    const clearBtn = this.mk('button', 'mc-devtools-btn', '清空') as HTMLButtonElement;
    clearBtn.addEventListener('click', () => {
      this.deps.services.log.clear();
      this.renderBody();
    });

    const exportBtn = this.mk('button', 'mc-devtools-btn', '导出 JSON') as HTMLButtonElement;
    exportBtn.addEventListener('click', () => this.exportLogs());

    bar.appendChild(this.mk('div', undefined, '级别'));
    bar.appendChild(levelSel);
    bar.appendChild(this.mk('div', undefined, '作用域'));
    bar.appendChild(scopeIn);
    bar.appendChild(this.mk('div', undefined, '搜索'));
    bar.appendChild(searchIn);
    bar.appendChild(clearBtn);
    bar.appendChild(exportBtn);
    section.appendChild(bar);

    const entries = this.deps.services.log.entries().filter((e) => {
      if (this.logFilterLevel !== null && e.level !== this.logFilterLevel) return false;
      if (this.logFilterScope && !e.scope.includes(this.logFilterScope)) return false;
      if (this.logSearch && !e.message.includes(this.logSearch)) return false;
      return true;
    });

    const table = this.mk('table', 'devtools');
    const thead = document.createElement('thead');
    thead.innerHTML = '<tr><th>#</th><th>时间</th><th>级别</th><th>作用域</th><th>消息</th><th>详情</th></tr>';
    table.appendChild(thead);
    const tbody = document.createElement('tbody');
    for (const e of entries.slice(-200).reverse()) {
      const tr = document.createElement('tr');
      const detail = e.detail !== undefined ? jsonHtml(e.detail) : '';
      tr.innerHTML = `
        <td class="v">${e.seq}</td>
        <td class="v">${new Date(e.wallTime || e.time).toLocaleTimeString('zh-CN', { hour12: false })}</td>
        <td><span class="level-badge ${levelColor(e.level)}">${e.level}</span></td>
        <td class="v" title="${escapeHtml(e.scope)}">${escapeHtml(e.scope)}</td>
        <td class="v" title="${escapeHtml(e.message)}">${escapeHtml(e.message)}</td>
        <td class="v">${detail ? `<details><summary>详情</summary><pre style="margin:4px 0 0;font-size:11px">${detail}</pre></details>` : '—'}</td>
      `;
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    section.appendChild(table);

    if (entries.length === 0) section.appendChild(this.mk('div', 'mc-devtools-empty', '暂无日志条目'));
    body.appendChild(section);
  }

  private exportLogs(): void {
    const entries = this.deps.services.log.entries();
    this.downloadText(
      `mc-devtools-log-${Date.now()}.json`,
      JSON.stringify(safeJson(entries), null, 2),
      'application/json',
    );
  }

  private downloadText(filename: string, text: string, type: string): void {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  private buildReport(): ErrorReportBundle {
    if (this.deps.errorReport) return this.deps.errorReport();
    const { log, errors, perf, scheduler } = this.deps.services;
    const safe = (fn: () => unknown): unknown => {
      try {
        return fn();
      } catch {
        return null;
      }
    };
    return buildErrorReport({
      version: VERSION,
      log,
      errors,
      diagnostics: {
        report: this.deps.diagnostics.runner.last,
        snapshot: this.deps.diagnostics.snapshot(),
      },
      perf: {
        stats: safe(() => perf.stats()),
        scheduler: safe(() => scheduler.stats()),
      },
      environment: collectEnvironment(),
    });
  }

  // ============ Tab 2: 函数图（性能热点） ============
  private renderGraph(body: HTMLElement): void {
    const section = this.mk('div', 'mc-devtools-section');
    section.appendChild(this.mk('h2', undefined, '函数图 — 逐系统耗时热点'));

    const report = this.deps.services.perf.report();
    const offenders = report.offenders.slice(0, 16);

    const bar = this.mk('div', 'devtools-bar');
    const info = this.mk('div', undefined);
    info.innerHTML = `<span class="kv"><span class="k">帧数:</span><span class="v">${report.frames}</span></span>
      <span class="kv"><span class="k">耗时 last/avg/p95:</span><span class="v">${report.frameLast.toFixed(1)} / ${report.frameAvg.toFixed(1)} / ${report.frameP95.toFixed(1)} ms</span></span>
      <span class="kv"><span class="k">系统数:</span><span class="v">${report.systems}</span></span>`;
    bar.appendChild(info);
    section.appendChild(bar);

    const chart = this.mk('div', 'chart');
    const maxP95 = offenders.length > 0 ? Math.max(...offenders.map((o) => o.p95)) : 1;
    for (const o of offenders) {
      const pct = Math.max(6, (o.p95 / maxP95) * 100);
      const cls = o.p95 > 5 ? 'error' : o.p95 > 2 ? 'warn' : '';
      const barEl = this.mk('div', `bar ${cls}`);
      barEl.style.height = `${pct}%`;
      barEl.title = `${o.name}: last=${o.last.toFixed(1)} avg=${o.avg.toFixed(1)} p50=${o.p50.toFixed(1)} p95=${o.p95.toFixed(1)} max=${o.max.toFixed(1)} calls=${o.calls} totalMs=${o.totalMs.toFixed(1)}`;
      barEl.innerHTML = `<div class="bar-lab">${escapeHtml(o.name)}</div><div class="bar-val">${o.p95.toFixed(1)}ms</div>`;
      chart.appendChild(barEl);
    }
    if (offenders.length === 0) chart.appendChild(this.mk('div', 'mc-devtools-empty', '暂无系统耗时样本'));
    section.appendChild(chart);

    const table = this.mk('table', 'devtools');
    const thead = document.createElement('thead');
    thead.innerHTML =
      '<tr><th>系统</th><th>last</th><th>avg</th><th>p50</th><th>p95</th><th>max</th><th>calls</th><th>totalMs</th><th>samples</th></tr>';
    table.appendChild(thead);
    const tbody = document.createElement('tbody');
    for (const o of offenders) {
      const cls = o.p95 > 5 ? 'error' : o.p95 > 2 ? 'warn' : '';
      {
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td class="v" title="${escapeHtml(o.name)}"><span class="${cls}">●</span> ${escapeHtml(o.name)}</td>
          <td class="v">${o.last.toFixed(2)}</td>
          <td class="v">${o.avg.toFixed(2)}</td>
          <td class="v">${o.p50.toFixed(2)}</td>
          <td class="v">${o.p95.toFixed(2)}</td>
          <td class="v">${o.max.toFixed(2)}</td>
          <td class="v">${o.calls}</td>
          <td class="v">${o.totalMs.toFixed(1)}</td>
          <td class="v">${o.samples}</td>
        `;
        tbody.appendChild(tr);
      }
    }
    table.appendChild(tbody);
    section.appendChild(table);
    body.appendChild(section);
  }

  // ============ Tab 3: 插件列表 ============
  private renderPlugins(body: HTMLElement): void {
    const section = this.mk('div', 'mc-devtools-section');
    section.appendChild(this.mk('h2', undefined, '插件列表'));

    const records = this.deps.services.plugins.list();
    const stats = this.deps.services.plugins.stats ? this.deps.services.plugins.stats() : null;

    if (stats) {
      const bar = this.mk('div', 'devtools-bar');
      bar.innerHTML = `<span class="kv"><span class="k">总数:</span><span class="v">${stats.total}</span></span>
        <span class="kv"><span class="k">启用:</span><span class="v">${stats.enabled}</span></span>
        <span class="kv"><span class="k">失败:</span><span class="v">${stats.failed}</span></span>
        <span class="kv"><span class="k">耗时总计:</span><span class="v">${stats.totalEnableMs.toFixed(1)}ms</span></span>`;
      section.appendChild(bar);
    }

    const table = this.mk('table', 'devtools');
    const thead = document.createElement('thead');
    thead.innerHTML =
      '<tr><th>ID</th><th>版本</th><th>状态</th><th>启用耗时</th><th>依赖</th><th>警告 / 错误</th></tr>';
    table.appendChild(thead);
    const tbody = document.createElement('tbody');
    for (const r of records) {
      const tr = document.createElement('tr');
      const deps = (r.manifest.dependencies ?? []).join(', ') || '—';
      const warns = (r.warnings ?? []).concat(r.error ? [r.error] : []).join('； ') || '—';
      tr.innerHTML = `
        <td class="v" title="${escapeHtml(r.manifest.id)}">${escapeHtml(r.manifest.id)}</td>
        <td class="v">${escapeHtml(r.manifest.version ?? '—')}</td>
        <td><span class="state-badge state-${stateColor(r.state)}">${r.state}</span></td>
        <td class="v">${r.durationMs !== undefined ? r.durationMs.toFixed(1) + 'ms' : '—'}</td>
        <td class="v" title="${escapeHtml(deps)}">${escapeHtml(deps)}</td>
        <td class="v" title="${escapeHtml(warns)}">${escapeHtml(warns)}</td>
      `;
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    section.appendChild(table);

    if (records.length === 0) section.appendChild(this.mk('div', 'mc-devtools-empty', '未加载任何插件'));
    body.appendChild(section);
  }

  // ============ Tab 4: JSON 概览 ============
  private renderJson(body: HTMLElement): void {
    const section = this.mk('div', 'mc-devtools-section');
    section.appendChild(this.mk('h2', undefined, 'JSON 概览 (运行时快照)'));

    const bar = this.mk('div', 'devtools-bar');
    const copyBtn = this.mk('button', 'mc-devtools-btn', '复制 JSON') as HTMLButtonElement;
    copyBtn.addEventListener('click', () => this.copyJson());
    const dlBtn = this.mk('button', 'mc-devtools-btn', '下载 JSON') as HTMLButtonElement;
    dlBtn.addEventListener('click', () => this.downloadJson());
    const toggleBtn = this.mk('button', 'mc-devtools-btn', this.jsonExpanded ? '折叠' : '展开') as HTMLButtonElement;
    toggleBtn.addEventListener('click', () => {
      this.jsonExpanded = !this.jsonExpanded;
      this.renderBody();
    });
    bar.appendChild(copyBtn);
    bar.appendChild(dlBtn);
    bar.appendChild(toggleBtn);
    section.appendChild(bar);

    const snap = this.deps.diagnostics.snapshot();
    const html = snap
      ? this.jsonExpanded
        ? jsonHtml(snap)
        : jsonHtml({ keys: Object.keys(snap), count: Object.keys(snap).length })
      : '<div class="mc-devtools-empty">尚未运行诊断</div>';

    const pre = this.mk('pre', 'devtools-json', html);
    section.appendChild(pre);
    body.appendChild(section);
  }

  private copyJson(): void {
    const text = JSON.stringify(this.deps.diagnostics.snapshot(), null, 2);
    navigator.clipboard?.writeText(text).then(
      () => {},
      () => {},
    );
  }

  private downloadJson(): void {
    const text = JSON.stringify(safeJson(this.deps.diagnostics.snapshot()), null, 2);
    this.downloadText(`mc-devtools-snapshot-${Date.now()}.json`, text, 'application/json');
  }

  // ============ Tab 5: 计算日志 ============
  private renderCompute(body: HTMLElement): void {
    const section = this.mk('div', 'mc-devtools-section');
    section.appendChild(this.mk('h2', undefined, '计算日志 — 帧与调度'));

    const perfStats = this.deps.services.perf.stats();
    const schedStats: SchedulerStats = this.deps.services.scheduler.stats();

    const bar = this.mk('div', 'devtools-bar');
    bar.innerHTML = `<span class="kv"><span class="k">帧数:</span><span class="v">${perfStats.frames}</span></span>
      <span class="kv"><span class="k">帧 last/avg/p95:</span><span class="v">${perfStats.frameLast.toFixed(1)} / ${perfStats.frameAvg.toFixed(1)} / ${perfStats.frameP95.toFixed(1)} ms</span></span>
      <span class="kv"><span class="k">超预算帧:</span><span class="v">${perfStats.overBudgetFrames}</span></span>
      <span class="kv"><span class="k">预算:</span><span class="v">${schedStats.budgetMs} ms</span></span>
      <span class="kv"><span class="k">调度帧:</span><span class="v">${schedStats.frame}</span></span>
      <span class="kv"><span class="k">跳过:</span><span class="v">${schedStats.skippedBudget}</span></span>`;
    section.appendChild(bar);

    const table = this.mk('table', 'devtools');
    const thead = document.createElement('thead');
    thead.innerHTML =
      '<tr><th>系统</th><th>阶段</th><th>重要度</th><th>启用</th><th>运行次数</th><th>被预算跳过</th><th>被间隔跳过</th><th>错误</th></tr>';
    table.appendChild(thead);
    const tbody = document.createElement('tbody');
    for (const slot of schedStats.slots) {
      const tr = document.createElement('tr');
      const errCls = slot.errors > 0 ? 'state-failed' : '';
      tr.innerHTML = `
        <td class="v" title="${escapeHtml(slot.name)}">${escapeHtml(slot.name)}</td>
        <td class="v">${slot.phase}</td>
        <td class="v">${slot.tier}</td>
        <td class="v">${slot.enabled ? '是' : '否'}</td>
        <td class="v">${slot.runs}</td>
        <td class="v">${slot.skipsBudget}</td>
        <td class="v">${slot.skipsInterval}</td>
        <td class="v ${errCls}">${slot.errors}</td>
      `;
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    section.appendChild(table);

    if (schedStats.slots.length === 0) section.appendChild(this.mk('div', 'mc-devtools-empty', '未注册调度系统'));
    body.appendChild(section);
  }

  // ============ Tab 6: 运行时诊断 ============
  private renderDiagnostics(body: HTMLElement): void {
    const section = this.mk('div', 'mc-devtools-section');
    section.appendChild(this.mk('h2', undefined, '运行时诊断'));

    const report = this.deps.diagnostics.runner.last;
    if (!report) {
      section.appendChild(this.mk('div', 'mc-devtools-empty', '尚未运行诊断，请在游戏中稍后再打开'));
      body.appendChild(section);
      return;
    }

    const okBar = this.mk('div', 'ok-bar');
    okBar.innerHTML = `<div class="ok-dot ${report.ok ? '' : 'bad'}"></div>
      <div><div style="font-weight:600">${report.ok ? '全部正常' : '存在异常'}</div>
      <div style="font-size:11px;color:#8b949e">checked=${report.checked} error=${report.errors} warn=${report.warnings} dur=${report.durationMs.toFixed(1)}ms</div></div>`;
    section.appendChild(okBar);

    for (const issue of report.issues) {
      const cls = issue.severity === 'error' ? 'issue-error' : 'issue-warn';
      const el = this.mk('div', `issue ${cls}`);
      el.innerHTML = `<div class="issue-id">${escapeHtml(issue.id)} [${issue.severity}]</div><div class="issue-msg">${escapeHtml(issue.message)}</div>`;
      section.appendChild(el);
    }

    if (report.issues.length === 0) section.appendChild(this.mk('div', 'mc-devtools-empty', '未检测到异常'));
    body.appendChild(section);
  }

  // ============ Tab 7: 错误报告 ============
  private renderErrors(body: HTMLElement): void {
    const section = this.mk('div', 'mc-devtools-section');
    section.appendChild(this.mk('h2', undefined, '错误报告 — 未捕获异常 / 系统错误 / 控制台错误'));

    const reporter = this.deps.services.errors;
    const summary = reporter.summary();
    const records = reporter.list();

    const bar = this.mk('div', 'devtools-bar');
    bar.innerHTML = `<span class="kv"><span class="k">唯一错误:</span><span class="v">${summary.unique}</span></span>
      <span class="kv"><span class="k">总次数:</span><span class="v">${summary.total}</span></span>
      <span class="kv"><span class="k">最近:</span><span class="v">${summary.lastTime ? new Date(summary.lastTime).toLocaleTimeString('zh-CN', { hour12: false }) : '—'}</span></span>`;

    const copyBtn = this.mk('button', 'mc-devtools-btn', '复制错误报告') as HTMLButtonElement;
    copyBtn.addEventListener('click', () => {
      const text = formatErrorReportText(this.buildReport());
      navigator.clipboard?.writeText(text).then(
        () => {},
        () => {},
      );
    });
    const dlTextBtn = this.mk('button', 'mc-devtools-btn', '下载错误报告') as HTMLButtonElement;
    dlTextBtn.addEventListener('click', () => {
      this.downloadText(
        `mc-error-report-${Date.now()}.txt`,
        formatErrorReportText(this.buildReport()),
        'text/plain;charset=utf-8',
      );
    });
    const dlJsonBtn = this.mk('button', 'mc-devtools-btn', '下载 JSON') as HTMLButtonElement;
    dlJsonBtn.addEventListener('click', () => {
      this.downloadText(
        `mc-error-report-${Date.now()}.json`,
        JSON.stringify(this.buildReport(), null, 2),
        'application/json',
      );
    });
    const clearBtn = this.mk('button', 'mc-devtools-btn danger', '清空错误') as HTMLButtonElement;
    clearBtn.addEventListener('click', () => {
      reporter.clear();
      this.renderBody();
    });
    bar.append(copyBtn, dlTextBtn, dlJsonBtn, clearBtn);
    section.appendChild(bar);

    if (records.length === 0) {
      section.appendChild(this.mk('div', 'mc-devtools-empty', '未捕获到错误'));
      body.appendChild(section);
      return;
    }

    const table = this.mk('table', 'devtools');
    const thead = document.createElement('thead');
    thead.innerHTML =
      '<tr><th>#</th><th>次数</th><th>最近</th><th>来源</th><th>作用域</th><th>错误</th><th>堆栈 / 上下文</th></tr>';
    table.appendChild(thead);
    const tbody = document.createElement('tbody');
    for (const e of records.slice().reverse()) {
      const tr = document.createElement('tr');
      const loc =
        e.filename !== undefined || e.line !== undefined
          ? `<div style="font-size:11px;color:#8b949e">${escapeHtml(e.filename ?? '?')}:${e.line ?? '?'}:${e.column ?? '?'}</div>`
          : '';
      const stack = e.stack
        ? `<details><summary>堆栈</summary><pre style="margin:4px 0 0;font-size:11px;white-space:pre-wrap">${escapeHtml(e.stack)}</pre></details>`
        : '';
      const ctx =
        e.context !== undefined
          ? `<details><summary>上下文</summary><pre style="margin:4px 0 0;font-size:11px;white-space:pre-wrap">${escapeHtml(JSON.stringify(e.context, null, 2))}</pre></details>`
          : '';
      tr.innerHTML = `
        <td class="v">${e.id}</td>
        <td class="v">${e.count}</td>
        <td class="v">${new Date(e.lastTime).toLocaleTimeString('zh-CN', { hour12: false })}</td>
        <td><span class="level-badge level-error">${escapeHtml(e.source)}</span></td>
        <td class="v" title="${escapeHtml(e.scope)}">${escapeHtml(e.scope)}</td>
        <td class="v" title="${escapeHtml(e.message)}">${escapeHtml(e.name)}: ${escapeHtml(e.message)}${loc}</td>
        <td class="v">${stack}${ctx}${stack || ctx ? '' : '—'}</td>
      `;
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    section.appendChild(table);
    body.appendChild(section);
  }
}

export function buildDevtools(deps: DevToolsDeps): DevToolsPanel {
  return new DevToolsPanel(deps);
}
