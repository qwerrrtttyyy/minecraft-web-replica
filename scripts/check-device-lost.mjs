/**
 * WebGPU 设备丢失恢复契约自检（生产化 L1 · 稳定性）。
 *
 * 源码级护栏：three 0.170 在 device.lost 时只打日志 + 停渲染，不会自行恢复；
 * Engine 必须完成「暂停 → 重建后端 → 换 canvas → 恢复渲染」闭环，且 WebGL 路径
 * 逐位不变。真机闭环由 `test:device-lost` 主动 destroy device 验证。
 *
 * 用法：node scripts/check-device-lost.mjs
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const checks = [];
const ok = (name, cond, hint = '') => checks.push({ name, cond: !!cond, hint });

const backend = src('src/gfx/webgpu/backend.ts');
const engine = src('src/core/engine.ts');
const factory = src('src/gfx/rendererFactory.ts');
const base = src('src/bootstrap/base.ts');
const suites = src('scripts/test-suites.mjs');

ok(
  '覆盖 three 公开钩子 onDeviceLost 且保留默认日志',
  backend.includes('const original = r.onDeviceLost.bind(r)') &&
    backend.includes('r.onDeviceLost = (info: any)') &&
    backend.includes('original(info);'),
);
ok(
  '不写 three 内部字段（_isDeviceLost / _initialized 无赋值）',
  !/_(?:isDeviceLost|initialized|initPromise)\s*=/.test(backend) && backend.includes('不修改 three 内部字段'),
);
ok(
  '实验轨道诊断探针可主动 destroy 且能查询 device 存在',
  backend.includes('__mcWebGPUDeviceProbe') &&
    backend.includes('destroy: () => r.backend?.device?.destroy()') &&
    backend.includes('hasDevice:'),
);

ok('EngineOptions 声明 watchDeviceLost 钩子', engine.includes('watchDeviceLost?:'));
ok('Engine 暴露恢复计数（WebGL 恒 0）', engine.includes('deviceLostRecoveries = 0'));
ok(
  'device lost 复用 contextLost 暂停语义（不渲染、不空转报错）',
  engine.includes('private handleDeviceLost()') &&
    engine.includes('this.contextLost = true;') &&
    engine.includes('if (this.contextLost) return;'),
);
ok(
  'recoverRenderer 用原工厂重建并 await 异步 init',
  /private async recoverRenderer\(\)[\s\S]*?const next = this\.recreateRenderer\(this\.aaMode\);[\s\S]*?await this\.initRenderer\(next\);/.test(
    engine,
  ),
);
ok(
  '恢复时逐项复原渲染器配置（pixelRatio / size / colorSpace）',
  [
    'next.setPixelRatio(this.basePixelRatio)',
    'next.setSize(this.container.clientWidth',
    'next.outputColorSpace = THREE.SRGBColorSpace',
  ].every((t) => engine.includes(t)),
);
ok(
  '替换 canvas 并释放旧渲染器',
  engine.includes('this.container.appendChild(next.domElement)') &&
    engine.includes('prev.domElement.remove()') &&
    engine.includes('prev.dispose();'),
);
ok(
  '新设备继续被监视 + 计数 + 丢弃停顿 dt',
  engine.includes('this.attachDeviceLostWatch(next)') &&
    engine.includes('this.deviceLostRecoveries++') &&
    engine.includes('this.clock.getDelta();'),
);
ok(
  '恢复失败不静默（交给 onRendererError）且 recovering 防重入',
  engine.includes('this.onRendererError(error)') && engine.includes('this.recovering'),
);
ok(
  'WebGL 路径逐位不变：仅在提供 watchDeviceLost 时挂监视',
  engine.includes('if (options.watchDeviceLost && options.createRenderer && options.initRenderer)') &&
    engine.includes("if (this.backendKind === 'webgl')"),
);

ok(
  'rendererFactory 仅在 webgpu 分支返回 watchDeviceLost',
  /watchDeviceLost:\s*watchWebGPUDeviceLost/.test(factory) &&
    (factory.match(/watchDeviceLost: null/g) ?? []).length >= 2,
);
ok('base.ts 把监视钩子传入 Engine', base.includes('watchDeviceLost: selection.watchDeviceLost ?? undefined'));
ok(
  '真机入口与契约自检都已登记清单',
  suites.includes("'test:device-lost':") &&
    suites.includes("'test/webgpu-device-lost-check.mjs'") &&
    suites.includes('npm run check:device-lost'),
);

for (const c of checks) {
  console.log(`${c.cond ? 'PASS' : 'FAIL'}  ${c.name}${c.hint && !c.cond ? `  (${c.hint})` : ''}`);
}
const failed = checks.filter((c) => !c.cond).length;
console.log(`[device-lost] ${checks.length} 项设备丢失恢复契约检查${failed ? `，${failed} 项失败` : '全部通过'}`);
if (failed) process.exitCode = 1;
