import type { LogEntry, LogService } from '../../services/logging/LogService';
import { LOG_LEVEL_WEIGHT } from '../../services/logging/LogService';

/**
 * 「运行日志」面板视图：订阅 LogService，提供级别 / 作用域过滤、自动滚动、复制与清空。
 * 纯表现层——不改日志内容（清空除外，那是用户显式动作）。
 */

const MAX_ROWS = 300;

const LEVEL_LABEL: Record<LogEntry['level'], string> = {
  debug: '调试',
  info: '信息',
  warn: '警告',
  error: '错误',
};

export function createLogsPanel(log: LogService): { root: HTMLElement; refresh: () => void; dispose: () => void } {
  let minWeight = 0;
  let scopeFilter = '';

  const root = document.createElement('div');
  root.style.cssText = 'display:flex;flex-direction:column;gap:8px;height:100%;min-height:0;font-size:12px';

  const toolbar = document.createElement('div');
  toolbar.style.cssText = 'display:flex;gap:6px;align-items:center;flex-wrap:wrap';

  const levelSelect = document.createElement('select');
  levelSelect.className = 'logs-select';
  for (const [value, label] of [
    ['all', '全部级别'],
    ['info', '信息以上'],
    ['warn', '警告以上'],
    ['error', '仅错误'],
  ] as const) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    levelSelect.append(opt);
  }
  levelSelect.onchange = () => {
    minWeight = levelSelect.value === 'all' ? 0 : LOG_LEVEL_WEIGHT[levelSelect.value as 'info' | 'warn' | 'error'] - 1;
    render();
  };

  const scopeInput = document.createElement('input');
  scopeInput.className = 'logs-scope';
  scopeInput.placeholder = '作用域过滤，如 net / plugin:';
  scopeInput.style.cssText = 'flex:1;min-width:120px';
  scopeInput.oninput = () => {
    scopeFilter = scopeInput.value.trim().toLowerCase();
    render();
  };

  const copyBtn = document.createElement('button');
  copyBtn.className = 'logs-btn';
  copyBtn.textContent = '复制';
  copyBtn.onclick = () => {
    // 复制包含绝对时间 / 级别 / 作用域 / detail 的可读文本，便于直接贴进问题反馈
    const text = log.exportText(visibleEntries());
    void navigator.clipboard?.writeText(text).catch(() => {});
  };

  const clearBtn = document.createElement('button');
  clearBtn.className = 'logs-btn';
  clearBtn.textContent = '清空';
  clearBtn.onclick = () => log.clear();

  toolbar.append(levelSelect, scopeInput, copyBtn, clearBtn);

  const list = document.createElement('div');
  list.className = 'logs-list';
  list.style.cssText =
    'flex:1;overflow:auto;min-height:120px;background:#0d1117;color:#d7e0ea;border-radius:6px;padding:6px 8px;font-family:ui-monospace,monospace;line-height:1.5';

  const colorOf = (level: LogEntry['level']): string =>
    level === 'error' ? '#ff7b72' : level === 'warn' ? '#f2cc60' : level === 'debug' ? '#8b949e' : '#d7e0ea';

  const timeOf = (e: LogEntry): string => new Date(e.wallTime || e.time).toLocaleTimeString('zh-CN', { hour12: false });

  const visibleEntries = (): readonly LogEntry[] =>
    log
      .entries()
      .filter(
        (e) =>
          e.seq >= 0 &&
          LOG_LEVEL_WEIGHT[e.level] > minWeight &&
          (scopeFilter === '' || e.scope.toLowerCase().includes(scopeFilter)),
      );

  const render = (): void => {
    const rows = visibleEntries().slice(-MAX_ROWS);
    list.replaceChildren(
      ...rows.map((e) => {
        const row = document.createElement('div');
        row.style.color = colorOf(e.level);
        row.textContent = `${timeOf(e)} #${e.seq} [${LEVEL_LABEL[e.level]}] ${e.scope}: ${e.message}`;
        return row;
      }),
    );
    list.scrollTop = list.scrollHeight;
  };

  root.append(toolbar, list);
  const offLog = log.subscribe(render);
  render();

  return {
    root,
    refresh: render,
    dispose: () => {
      offLog();
      root.remove();
    },
  };
}
