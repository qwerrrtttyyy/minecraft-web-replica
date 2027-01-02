/**
 * 灰度开关 / 能力探测 / 一键回滚 契约自检（生产化 L3 结构准备）。
 *
 * 目的不是宣称 L3 达成，而是防止「加了个设置项就算灰度回滚完成」的虚报：
 * 逐项核对升格闸门、异步适配器探测、持久化回滚、Engine 运行期回滚、
 * 运维清除通道、以及 L3 门禁与分级口径是否仍然诚实（auto 升格仍 PEND）。
 *
 * 用法：node scripts/check-rollout.mjs
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const checks = [];
const ok = (name, cond) => checks.push({ name, cond: !!cond });

const backend = src('src/gfx/renderBackend.ts');
const factory = src('src/gfx/rendererFactory.ts');
const engine = src('src/core/engine.ts');
const options = src('src/core/options.ts');
const base = src('src/bootstrap/base.ts');
const boot = src('src/bootstrap/boot.ts');
const vitest = src('test/renderer-factory.test.ts');
const readiness = src('scripts/check-production-readiness.mjs');
const suites = src('scripts/test-suites.mjs');
const doc = src('docs/specs/2027-01-01-webgpu-productionization-design.md');
let report = null;
try {
  report = JSON.parse(src('bench/production-readiness.json'));
} catch {
  /* 报告缺失时相应断言会失败 */
}

ok(
  '灰度档位：off / canary / full，默认 off，loadOptions 与合并路径都用 pick 校验',
  backend.includes("export const ROLLOUT_STAGES: readonly RolloutStage[] = ['off', 'canary', 'full']") &&
    options.includes("webgpuRollout: 'off' | 'canary' | 'full'") &&
    options.includes("webgpuRollout: 'off'") &&
    (options.match(/pick\(o\.webgpuRollout/g) ?? []).length === 1 &&
    (options.match(/pick\(base\.webgpuRollout/g) ?? []).length === 1,
);
ok(
  'boot → buildBase → selectRenderer 逐级透传档位，默认 off 时决策逐位不变',
  boot.includes('buildBase(app, opts.experimental, opts.webgpuRollout, probedCapability)') &&
    base.includes("rollout: 'off' | 'canary' | 'full' = 'off'") &&
    base.includes('selectRenderer(location.search, experimental, undefined, rollout, undefined, probedCapability)'),
);
ok(
  '升格闸门恒 false 且由分级门禁把守（L2 未全达成不得单点放行）',
  factory.includes('export const WEBGPU_L2_COMPLETE = false') &&
    factory.includes('check-production-readiness') &&
    factory.includes('WEBGPU_MATERIALS_READY'),
);
ok(
  '升格只在 L2 达成 + 实验总闸开 + canary/full + auto 档 + 能力齐备时生效',
  backend.includes('return l2Complete && stage !==') &&
    backend.includes("request === 'auto' && experimental && canAutoPromote") &&
    factory.includes("request === 'auto' && canAutoPromote(stage, capability, WEBGPU_L2_COMPLETE)") &&
    backend.includes("reason: 'webgpu-rollout'"),
);
ok(
  '自检修复 #1：探测真接入决策链（boot await → base 透传 → selectRenderer 优先用探测结果）',
  boot.includes('await probeRendererCapability()') &&
    boot.includes('probedCapability') &&
    base.includes('probedCapability: RendererCapability | null = null') &&
    factory.includes('export async function probeRendererCapability') &&
    factory.includes('const capability = probedCapability ?? detectStaticCapability(env)') &&
    vitest.includes('探测结果优先于静态快照传入决策'),
);
ok(
  '自检修复 #2：resolveWithRollout 公开导出也守实验总闸',
  backend.includes("!experimental && request === 'webgpu'") &&
    backend.includes("reason: 'experiment-off', fellBack: true") &&
    vitest.includes('实验总闸关闭时绝不产出 WebGPU'),
);
ok(
  '自检修复 #3：Engine 回滚态不被后续 device lost 重建覆盖',
  engine.includes('this.disposed || this.recovering || this.rolledBack') &&
    engine.includes("this.rollbackRenderer('device-lost')") &&
    vitest.includes('Engine 一键回滚'),
);
ok(
  '自检修复 #4：去重以逐字节复核为准，遮光表按定义引用重建',
  src('src/gfx/webgpu/tslSkyBridge.ts').includes('lastColumn.every') &&
    src('src/gfx/webgpu/tslSkyBridge.ts').includes('defsChanged') &&
    src('scripts/check-sky-bridge.mjs').includes('逐字节复核'),
);
ok(
  '异步适配器探测：requestAdapter 成功 / 返回 null / 抛异常都收敛到能力快照',
  backend.includes('export async function probeWebGPUCapability') &&
    backend.includes('gpu.requestAdapter()') &&
    backend.includes('adapter != null') &&
    backend.includes('catch {'),
);
ok(
  'auto 恒 WebGL 红线保持：升格是独立函数，不改 resolveRenderer 语义',
  backend.includes("if (request === 'auto') {") &&
    backend.includes("reason: 'auto-webgl'") &&
    backend.includes('return resolveRenderer(request, capability)') &&
    readiness.includes("!src('src/gfx/renderBackend.ts').includes(\"reason: 'auto-webgl'\")"),
);
ok(
  '持久化回滚纯函数三件套 + 标记优先于显式请求与灰度档位',
  backend.includes("WEBGPU_ROLLBACK_KEY = 'mc-ts-webgpu-rollback'") &&
    backend.includes('export function isWebGPURollbackActive') &&
    backend.includes('export function setWebGPURollback') &&
    backend.includes('export function clearWebGPURollback') &&
    factory.includes('if (isWebGPURollbackActive(storage))') &&
    factory.includes("resolution: { kind: 'webgl', reason: 'forced-webgl', fellBack: true }"),
);
ok(
  'Engine 一键回滚：重建失败不反复撞适配器，运行期可显式调用，计数可诊断',
  engine.includes("rollbackRenderer(reason: 'device-lost' | 'explicit' = 'explicit')") &&
    engine.includes("this.rollbackRenderer('device-lost')") &&
    engine.includes('deviceLostRollbacks++') &&
    engine.includes('onRendererRollback?.(reason)') &&
    engine.includes("onRendererRollback?: (reason: 'device-lost' | 'explicit') => void"),
);
ok(
  '不做「换 WebGL 后端但留着 TSL 节点材质」的假恢复，回滚走持久化 + 刷新',
  engine.includes('不做「同场景换 WebGL 后端」这种假恢复') &&
    base.includes('setWebGPURollback(localStorage)') &&
    base.includes('刷新页面将以 WebGL 默认模式启动'),
);
ok(
  '运维通道：?resetRollback=1 可清除回滚标记，不改动默认后端决策',
  base.includes("qs.get('resetRollback') === '1'") && base.includes("localStorage.removeItem('mc-ts-webgpu-rollback')"),
);
ok(
  'L3 门禁第 4 项收紧为能力检查，不是「选项里出现 webgpu 就算完成」',
  readiness.includes('probeWebGPUCapability') &&
    readiness.includes('rollbackRenderer') &&
    readiness.includes('WEBGPU_L2_COMPLETE = false') &&
    readiness.includes("'check:rollout'"),
);
ok(
  '契约与单测 / 清单 / 规格文档同步登记',
  suites.includes("'check:rollout'") &&
    existsSync(path.join(ROOT, 'scripts/check-rollout.mjs')) &&
    vitest.includes("describe('生产化 L3：灰度升格闸门与一键回滚'") &&
    doc.includes('灰度') &&
    doc.includes('回滚'),
);
let rollbackReport = null;
try {
  rollbackReport = JSON.parse(src('bench/rollback-report.json'));
} catch {
  /* 报告缺失时相应断言会失败 */
}
ok(
  '真机证据：回滚态强制 WebGL 且画面非纯色；环境跳过时只写 partial / ok=false',
  !!rollbackReport &&
    rollbackReport.rolledBack?.backend === 'webgl' &&
    rollbackReport.rolledBack?.reason === 'forced-webgl' &&
    rollbackReport.rolledBack?.fellBack === true &&
    rollbackReport.rolledBack?.distinct > 100 &&
    rollbackReport.claimsAutoPromotion === false &&
    (rollbackReport.ok === true
      ? rollbackReport.afterReset?.backend === 'webgpu'
      : rollbackReport.partial === true && rollbackReport.afterReset?.status === 'env'),
);
ok(
  '分级报告诚实：L3 第 1 项（auto 升格）仍 PEND，当前级别不越级',
  !!report &&
    report.items.some((i) => i.level === 'L3' && i.name.includes('auto 决策升格') && i.status === 'pending') &&
    report.currentLevel === 'L1',
);

for (const c of checks) console.log(`${c.cond ? 'PASS' : 'FAIL'}  ${c.name}`);
const failed = checks.filter((c) => !c.cond).length;
console.log(`[rollout] ${checks.length} 项灰度 / 回滚契约检查${failed ? `，${failed} 项失败` : '全部通过'}`);
if (failed) process.exitCode = 1;
