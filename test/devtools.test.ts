// @vitest-environment jsdom
import { describe, expect, it, vitest } from 'vitest';
import type { EventService } from '../services/events';
import type { FrameScheduler } from '../services/perf/FrameScheduler';
import type { PluginRecord, PluginService } from '../services/plugins';
import {
  type DevToolsDeps,
  DevToolsPanel,
  escapeHtml,
  fmtMs,
  jsonHtml,
  levelColor,
  stateColor,
} from '../src/bootstrap/devtools';
import { VERSION } from '../src/core/version';
import { type DiagnosticSnapshot, DiagnosticsRunner } from '../src/diagnostics/RuntimeDiagnostics';
import { createLogsPanel } from '../src/plugins/builtin/logsPanel';
import { ErrorReporter } from '../src/services/logging/ErrorReporter';
import { LogService } from '../src/services/logging/LogService';
import { PerfService } from '../src/services/perf/PerfService';

function makePluginRecord(overrides: Partial<PluginRecord> = {}): PluginRecord {
  return {
    manifest: { id: 'test:demo', version: '1.0.0', dependencies: [] },
    state: 'enabled',
    ...overrides,
  } as PluginRecord;
}

function makeSnapshot(overrides: Partial<DiagnosticSnapshot> = {}): DiagnosticSnapshot {
  return {
    version: VERSION,
    mode: 'playing',
    gameMode: 'survival',
    player: { x: 0.5, y: 40, z: 0.5, fallDistance: 0 },
    input: { enabled: true, pressedKeys: [] },
    chunks: {
      loading: false,
      mesherMode: 'worker',
      workerCount: 4,
      renderDistance: 5,
      generated: 10,
      meshed: 10,
      dirty: 0,
      inFlight: 0,
      configReady: true,
      configRevision: 1,
      missingMeshes: 0,
      unlitChunks: 0,
    },
    plugins: [],
    events: { subscribers: 5, channels: 2, emitted: 10 },
    survival: { health: 10, hunger: 10, breath: 15, dead: false },
    entities: 3,
    save: { dirty: false, lastOkAt: Date.now() },
    ...overrides,
  } as DiagnosticSnapshot;
}

function makeDeps(overrides: Partial<DevToolsDeps> = {}): DevToolsDeps {
  const log = new LogService({ capacity: 64 });
  const errors = new ErrorReporter();
  const perf = new PerfService();
  const plugins = {
    list: (): PluginRecord[] => [],
    stats: () => ({
      total: 0,
      registered: 0,
      enabled: 0,
      disabled: 0,
      failed: 0,
      capabilities: [],
      totalEnableMs: 0,
      warnings: 0,
    }),
  } as unknown as PluginService;
  const events = {} as unknown as EventService;
  const scheduler = {
    stats: () => ({ frame: 100, budgetMs: 12, throttled: false, skippedBudget: 0, slots: [] }),
  } as unknown as FrameScheduler;

  const snap = makeSnapshot();
  const runner = new DiagnosticsRunner(() => snap);
  runner.run();

  const base = {
    settings: { devTools: false } as unknown as never,
    services: { log, errors, perf, plugins, events, scheduler },
    diagnostics: { runner, snapshot: () => runner.lastSnapshot ?? null },
  };
  return {
    ...base,
    ...overrides,
    services: { ...base.services, ...(overrides.services ?? {}) },
    diagnostics: { ...base.diagnostics, ...(overrides.diagnostics ?? {}) },
  };
}

describe('DevToolsPanel', () => {
  it('构造后面板处于关闭状态', () => {
    const deps = makeDeps();
    const panel = new DevToolsPanel(deps);
    expect(panel.isOpen).toBe(false);
    expect(panel.root.id).toBe('');
    expect(panel.root.className).toContain('mc-devtools');
  });

  it('show/hide/toggle 控制显隐', () => {
    const deps = makeDeps();
    const panel = new DevToolsPanel(deps);
    panel.show();
    expect(panel.isOpen).toBe(true);
    panel.hide();
    expect(panel.isOpen).toBe(false);
    panel.toggle();
    expect(panel.isOpen).toBe(true);
    panel.toggle();
    expect(panel.isOpen).toBe(false);
  });

  it('切换 Tab 后 body 内容不同', () => {
    const deps = makeDeps();
    const panel = new DevToolsPanel(deps);
    panel.switchTab('log');
    const logHtml = panel.root.innerHTML;
    panel.switchTab('graph');
    const graphHtml = panel.root.innerHTML;
    expect(logHtml).not.toBe(graphHtml);
    expect(logHtml).toContain('开发者日志');
    expect(graphHtml).toContain('函数图');
  });

  it('JSON 渲染包含快照字段', () => {
    const deps = makeDeps();
    const panel = new DevToolsPanel(deps);
    panel.switchTab('json');
    const html = panel.root.innerHTML;
    expect(html).toContain('version');
    expect(html).toContain(VERSION);
  });

  it('日志过滤按级别和作用域', () => {
    const log = new LogService({ capacity: 64 });
    log.debug('scope:a', 'debug msg');
    log.info('scope:b', 'info msg');
    log.warn('scope:a', 'warn msg');

    const deps = makeDeps({ services: { log } });
    const panel = new DevToolsPanel(deps);
    panel.switchTab('log');

    // 断言 panel 能读到日志（通过 innerHTML 包含消息）
    expect(panel.root.innerHTML).toContain('debug msg');
    expect(panel.root.innerHTML).toContain('info msg');
    expect(panel.root.innerHTML).toContain('warn msg');
  });

  it('插件列表渲染插件记录', () => {
    const plugins = {
      list: () => [makePluginRecord({ state: 'enabled' }), makePluginRecord({ state: 'failed', error: 'boom' })],
      stats: () => ({
        total: 2,
        registered: 0,
        enabled: 1,
        disabled: 0,
        failed: 1,
        capabilities: [],
        totalEnableMs: 10,
        warnings: 0,
      }),
    } as unknown as PluginService;
    const deps = makeDeps({ services: { plugins } });
    const panel = new DevToolsPanel(deps);
    panel.switchTab('plugins');
    expect(panel.root.innerHTML).toContain('test:demo');
    expect(panel.root.innerHTML).toContain('failed');
  });

  it('函数图渲染系统耗时', () => {
    const perf = new PerfService();
    perf.record('chunks', 4.1);
    perf.record('chunks', 2.5);
    perf.endFrame(14.5);

    const deps = makeDeps({ services: { perf } });
    const panel = new DevToolsPanel(deps);
    panel.switchTab('graph');
    expect(panel.root.innerHTML).toContain('chunks');
    expect(panel.root.innerHTML).toContain('ms');
  });

  it('运行时诊断显示报告摘要', () => {
    const snap = makeSnapshot();
    const runner = new DiagnosticsRunner(() => snap);
    const report = runner.run();
    expect(report.checked).toBeGreaterThan(0);

    const deps = makeDeps({
      diagnostics: { runner, snapshot: () => runner.lastSnapshot ?? null },
    });
    const panel = new DevToolsPanel(deps);
    panel.switchTab('diagnostics');
    expect(panel.root.innerHTML).toContain('全部正常');
  });

  it('运行日志面板显示时间戳，复制包含绝对时间与 detail 的可读文本', () => {
    const log = new LogService({ capacity: 32 });
    log.info('net', '房间已创建');
    log.write('error', 'chunks', ['网格失败'], { cx: 1 });
    const panel = createLogsPanel(log);
    document.body.appendChild(panel.root);
    const hadClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vitest.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      expect(panel.root.textContent).toContain('房间已创建');
      expect(panel.root.textContent).toContain('网格失败');
      const copyBtn = [...panel.root.querySelectorAll('button')].find((b) => b.textContent === '复制');
      (copyBtn as HTMLButtonElement).click();
      expect(writeText).toHaveBeenCalledTimes(1);
      const text = writeText.mock.calls[0][0] as string;
      expect(text).toContain('[INFO] net: 房间已创建');
      expect(text).toContain('[ERROR] chunks: 网格失败');
      expect(text).toContain('"cx": 1');
      expect(text).not.toContain('1970-');
    } finally {
      panel.dispose();
      if (hadClipboard) Object.defineProperty(navigator, 'clipboard', hadClipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('错误报告 Tab：空态 / 错误列表 / 去重次数 / 堆栈', () => {
    const errors = new ErrorReporter();
    const deps = makeDeps({ services: { errors } });
    const panel = new DevToolsPanel(deps);
    panel.switchTab('errors');
    expect(panel.root.innerHTML).toContain('错误报告');
    expect(panel.root.innerHTML).toContain('未捕获到错误');
    expect(panel.root.querySelector('.tab.errors')?.classList.contains('dot')).toBe(false);

    const err = new Error('渲染失败');
    err.stack = 'Error: 渲染失败\n    at render (main.ts:10:2)';
    errors.report(err, 'scheduler', 'render', { frame: 7 });
    errors.report(err, 'scheduler', 'render');
    panel.switchTab('errors');
    const html = panel.root.innerHTML;
    expect(html).toContain('渲染失败');
    expect(html).toContain('scheduler');
    expect(html).toContain('render');
    expect(html).toContain('main.ts:10:2');
    expect(html).toContain('堆栈');
    expect(html).toContain('上下文');
    expect(html).toContain('>2<');
    expect(html).not.toContain('未捕获到错误');
    expect(panel.root.querySelector('.tab.errors')?.classList.contains('dot')).toBe(true);
    // 缺省构建器路径：复制按钮即时拼装报告，不应抛错
    const copyBtn = [...panel.root.querySelectorAll('button')].find((b) => b.textContent === '复制错误报告');
    expect(copyBtn).toBeTruthy();
    expect(() => (copyBtn as HTMLButtonElement).click()).not.toThrow();
  });

  it('错误报告 Tab：构建报告回调提供完整数据', () => {
    const errors = new ErrorReporter();
    errors.reportMessage('plain failure', 'console', 'console');
    let called = 0;
    const deps = makeDeps({
      services: { errors },
      errorReport: () => {
        called++;
        return {
          generatedAt: '2026-01-01T00:00:00.000Z',
          version: VERSION,
          environment: {},
          errorSummary: errors.summary(),
          errors: errors.list(),
          diagnostics: null,
          perf: null,
          logStats: {
            total: 0,
            written: 0,
            dropped: 0,
            capacity: 16,
            byLevel: { debug: 0, info: 0, warn: 0, error: 0 },
            scopes: [],
          },
          logs: [],
        };
      },
    });
    const panel = new DevToolsPanel(deps);
    panel.switchTab('errors');
    expect(panel.root.innerHTML).toContain('plain failure');
    expect(panel.root.innerHTML).toContain('复制错误报告');
    expect(panel.root.innerHTML).toContain('下载错误报告');
    expect(called).toBe(0);

    const buttons = [...panel.root.querySelectorAll('button')];
    (buttons.find((b) => b.textContent === '复制错误报告') as HTMLButtonElement).click();
    expect(called).toBe(1);
    (buttons.find((b) => b.textContent === '清空错误') as HTMLButtonElement).click();
    expect(errors.list()).toHaveLength(0);
    expect(panel.root.innerHTML).toContain('未捕获到错误');
  });
});

describe('DevTools 纯函数', () => {
  it('jsonHtml 渲染基本类型', () => {
    expect(jsonHtml(null)).toContain('null');
    expect(jsonHtml(true)).toContain('true');
    expect(jsonHtml(42)).toContain('42');
    expect(jsonHtml('hi')).toContain('"hi"');
    expect(jsonHtml([1, 2])).toContain('1');
    expect(jsonHtml({ a: 1 })).toContain('a');
  });

  it('escapeHtml 转义特殊字符', () => {
    expect(escapeHtml('<script>')).toContain('&lt;');
    expect(escapeHtml('a&b')).toContain('&amp;');
  });

  it('stateColor 映射状态', () => {
    expect(stateColor('enabled')).toBe('enabled');
    expect(stateColor('failed')).toBe('failed');
    expect(stateColor('disabled')).toBe('disabled');
    expect(stateColor('registered')).toBe('registered');
    expect(stateColor('unknown')).toBe('registered');
  });

  it('levelColor 映射级别', () => {
    expect(levelColor('debug')).toBe('level-debug');
    expect(levelColor('info')).toBe('level-info');
    expect(levelColor('warn')).toBe('level-warn');
    expect(levelColor('error')).toBe('level-error');
  });

  it('fmtMs 格式化毫秒', () => {
    expect(fmtMs(5)).toBe('5.00ms');
    expect(fmtMs(1500)).toBe('1.50s');
  });
});
