/**
 * 观测层的装配辅助：环境信息采集与错误报告组装。
 *
 * 只做「把已有服务 / 诊断快照拼成可导出报告」，不持有业务状态；
 * 纯逻辑部分（错误归一化 / 报告格式化）在 `services/logging/ErrorReporter.ts`。
 */

import { RELEASE, VERSION } from '../core/version';
import type { Services } from '../services';
import { buildErrorReport, type ErrorReportBundle, formatErrorReportText } from '../services/logging/ErrorReporter';
import type { DiagnosticsBundle } from './diagnostics';

/** 采集浏览器环境信息（Node / 无 DOM 环境下返回空字段，不抛错） */
export function collectEnvironment(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof navigator !== 'undefined') {
    const nav = navigator as Navigator & { deviceMemory?: number };
    if (nav.userAgent) out.userAgent = nav.userAgent;
    if (nav.platform) out.platform = nav.platform;
    if (nav.language) out.language = nav.language;
    if (typeof nav.hardwareConcurrency === 'number') out.hardwareConcurrency = nav.hardwareConcurrency;
    if (typeof nav.deviceMemory === 'number') out.deviceMemory = nav.deviceMemory;
  }
  if (typeof location !== 'undefined') {
    out.url = location.href;
    if (location.search) out.search = location.search;
  }
  if (typeof screen !== 'undefined') out.screen = `${screen.width}x${screen.height}`;
  if (typeof devicePixelRatio !== 'undefined') out.devicePixelRatio = devicePixelRatio;
  if (typeof document !== 'undefined') out.visibility = document.visibilityState;
  return out;
}

export interface ErrorReportSource {
  services: Pick<Services, 'log' | 'errors' | 'perf' | 'scheduler'>;
  diagnostics: Pick<DiagnosticsBundle, 'runner'>;
  environment?: () => Record<string, unknown>;
  now?: () => number;
}

const safeCall = (fn: () => unknown): unknown => {
  try {
    return fn();
  } catch {
    return null;
  }
};

/** 组装当前会话的完整错误报告（环境 + 错误库 + 诊断 + 性能 + 日志） */
export function buildSessionErrorReport(source: ErrorReportSource): ErrorReportBundle {
  const { services, diagnostics } = source;
  // 首次自动采样前 last 为空：显式生成报告时补跑一次，避免报告缺少诊断与快照
  let report = diagnostics.runner.last;
  let snapshot = diagnostics.runner.lastSnapshot;
  if (!report || !snapshot) {
    report = diagnostics.runner.run();
    snapshot = diagnostics.runner.lastSnapshot;
  }
  return buildErrorReport({
    version: VERSION,
    release: RELEASE,
    log: services.log,
    errors: services.errors,
    diagnostics: { report, snapshot },
    perf: {
      stats: safeCall(() => services.perf.stats()),
      scheduler: safeCall(() => services.scheduler.stats()),
    },
    environment: source.environment ? source.environment() : collectEnvironment(),
    now: source.now,
  });
}

/** 组装并格式化为可读文本错误报告 */
export function formatSessionErrorReport(source: ErrorReportSource): string {
  return formatErrorReportText(buildSessionErrorReport(source));
}
