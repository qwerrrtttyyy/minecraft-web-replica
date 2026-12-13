#!/usr/bin/env node
/**
 * 组装根空桩门禁：静态扫描 `src/main.ts` 与 `src/bootstrap/*.ts`，
 * 防止「构建期占位忘了接线」这类只有浏览器实景才暴露的断链再次回潮。
 *
 * 背景（1.6.9「深化往际一切」）：bootstrap 拆分后留下了一批永不触发的占位
 * （CraftAPI 假门面 / null JEI / 恒 OK 诊断 / 空桩 HUD 回调 / 未调用的 frame.ts），
 * Node 侧测试全绿而实际功能静默失效。本门禁把「不允许存在的东西」与
 * 「必须存在的接线」都钉成可执行断言。
 *
 * 断言（任一不满足即 exit 1）：
 *   1. 组装根与 bootstrap 目录内不得出现占位标记（`下一版` / `/* main 处理` / `noopFn` /
 *      恒 OK 诊断快照 / `JeiPanel | null = null`）；
 *   2. `bootstrap/api.ts` 必须用 `createCraftAPI(` 装配门面，且不定义自己的 `noop`；
 *   3. `bootstrap/wire.ts` 不定义 `noop`，且 `ui.ts` 里 `new HUD({...})` 的每个选项
 *      都在 `hud.setOptions({...})` 里被重绑（占位回调不允许漏接）；
 *   4. `frame.ts` 声明的每个系统闭包都在 `main.ts` 的 `const systems = {...}` 里提供，
 *      `main.ts` 调用 `registerFrameSystems(systems)` 且不再手写 `scheduler.add(`。
 *
 * 纯函数入口 `scanBootStubs(sources)` 供 test/boot-wiring.test.ts 用合成样本自检。
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PLACEHOLDER_MARKERS = [
  { re: /下一版/, why: '占位标记「下一版」' },
  { re: /\/\* main 处理/, why: '未接线的空桩注释「main 处理」' },
  { re: /\bnoopFn\b/, why: 'noopFn 假返回值' },
  { re: /ok: true, checked: 0/, why: '恒 OK 的假诊断快照' },
  { re: /JeiPanel \| null = null/, why: 'JEI 面板未实例化' },
];

/** 截取 `head` 里第一个 `{` / `(` 起、到配平右括号为止的文本。 */
function balancedBlock(src, head) {
  const start = src.indexOf(head);
  if (start < 0) return '';
  const open = src.slice(start).search(/[({]/);
  if (open < 0) return '';
  let i = start + open;
  let depth = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '{' || ch === '(') depth++;
    else if (ch === '}' || ch === ')') {
      if (depth > 0) {
        depth--;
        if (depth === 0) return src.slice(start, i + 1);
      }
    }
    i++;
  }
  return '';
}

/** 对象字面量里四空格缩进的键（含简写属性）。 */
function optionKeys(block) {
  const keys = new Set();
  for (const m of block.matchAll(/^ {4}([A-Za-z]\w*)\s*[:,]/gm)) keys.add(m[1]);
  return keys;
}

/** `systems: { ... }` 声明的闭包键（frame.ts）。 */
function declaredSystemKeys(frameSrc) {
  const keys = new Set();
  const block = balancedBlock(frameSrc, 'systems: {');
  for (const m of block.matchAll(/^\s+(\w+): \(dt/gm)) keys.add(m[1]);
  return keys;
}

/** main.ts 的 `const systems = { ... }` 里实际提供的闭包键。 */
function providedSystemKeys(mainSrc) {
  const keys = new Set();
  const block = balancedBlock(mainSrc, 'const systems = {');
  for (const m of block.matchAll(/^ {4}(\w+): \(/gm)) keys.add(m[1]);
  return keys;
}

/**
 * @param {{ main: string, wire: string, ui: string, frame: string, api: string, bootstrap: Record<string, string> }} sources
 * @returns {string[]} 问题列表（空 = 通过）
 */
export function scanBootStubs(sources) {
  const problems = [];
  const files = { 'src/main.ts': sources.main, ...sources.bootstrap };

  for (const [file, src] of Object.entries(files)) {
    for (const { re, why } of PLACEHOLDER_MARKERS) {
      const line = src.split('\n').findIndex((l) => re.test(l));
      if (line >= 0) problems.push(`${file}:${line + 1} 出现${why}`);
    }
  }

  if (!/createCraftAPI\(/.test(sources.api)) problems.push('src/bootstrap/api.ts 必须用 createCraftAPI( 装配真实门面');
  if (/const noop\b/.test(sources.api)) problems.push('src/bootstrap/api.ts 不得定义占位 noop');
  if (/const noop\b/.test(sources.wire)) problems.push('src/bootstrap/wire.ts 不得定义占位 noop');

  const hudOpts = optionKeys(balancedBlock(sources.ui, 'new HUD({'));
  const reboundBlock =
    balancedBlock(sources.wire, 'hud.setOptions({') || balancedBlock(sources.wire, 'const hudOptions = {');
  const rebound = optionKeys(reboundBlock);
  if (hudOpts.size === 0) problems.push('src/bootstrap/ui.ts 里找不到 new HUD({...}) 的选项表');
  if (!/hud\.setOptions\(/.test(sources.wire)) problems.push('src/bootstrap/wire.ts 必须调用 hud.setOptions( 重绑回调');
  if (rebound.size === 0) problems.push('src/bootstrap/wire.ts 里找不到 HUD 重绑选项表');
  for (const key of hudOpts) {
    if (!rebound.has(key)) problems.push(`HUD 选项「${key}」在 ui.ts 里是占位，但 wire.ts 没有重绑`);
  }

  const declared = declaredSystemKeys(sources.frame);
  const provided = providedSystemKeys(sources.main);
  if (declared.size === 0) problems.push('src/bootstrap/frame.ts 里找不到 systems 声明');
  if (provided.size === 0) problems.push('src/main.ts 里找不到 const systems = {...}');
  for (const key of declared) {
    if (!provided.has(key)) problems.push(`frame.ts 声明的系统「${key}」在 main.ts 的 systems 里没有提供闭包`);
  }
  for (const key of provided) {
    if (!declared.has(key)) problems.push(`main.ts 提供的系统「${key}」不在 frame.ts 的调度契约里`);
  }
  if (!/registerFrameSystems\(systems\)/.test(sources.main)) {
    problems.push('src/main.ts 必须调用 registerFrameSystems(systems)（调度契约集中在 frame.ts）');
  }
  if (/scheduler\.add\(/.test(sources.main)) {
    problems.push('src/main.ts 不得手写 scheduler.add(（全部调度项必须经 frame.ts 注册）');
  }

  return problems;
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const read = (rel) => readFileSync(path.join(root, rel), 'utf8');
  const bootstrap = {};
  for (const f of readdirSync(path.join(root, 'src/bootstrap'))) {
    if (f.endsWith('.ts')) bootstrap[`src/bootstrap/${f}`] = read(`src/bootstrap/${f}`);
  }
  const problems = scanBootStubs({
    main: read('src/main.ts'),
    wire: read('src/bootstrap/wire.ts'),
    ui: read('src/bootstrap/ui.ts'),
    frame: read('src/bootstrap/frame.ts'),
    api: read('src/bootstrap/api.ts'),
    bootstrap,
  });
  if (problems.length > 0) {
    console.error(`[boot-stubs] 组装根空桩门禁失败（${problems.length} 项）：`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('[boot-stubs] PASS 组装根无占位断链：门面真实 / HUD 选项全量重绑 / 帧系统契约闭合');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
