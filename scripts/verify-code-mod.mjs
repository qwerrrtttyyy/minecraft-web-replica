#!/usr/bin/env node
/** 
 * Code mod 验证脚本
 * 绕过 vitest/esbuild 转换问题，直接用 Node.js 校验
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { generateModsSource } from '../scripts/generate-mods.mjs';
import { validateMods } from '../scripts/check-mods.mjs';

const root = path.resolve('.'); // 项目根目录

console.log('Code mod 验证脚本');
console.log('================');

// 1. 检查 mod.json 是否存在
const demoModDir = path.join(root, 'mods', 'demo_code');
const demoModJson = path.join(demoModDir, 'mod.json');

if (!existsSync(demoModJson)) {
  console.error('❌ mods/demo_code/mod.json 不存在');
  process.exit(1);
}

console.log('✓ mods/demo_code/mod.json 存在');

// 2. 读取 mod.json 并验证基本字段
const modJsonContent = readFileSync(demoModJson, 'utf8');
const modManifest = JSON.parse(modJsonContent);

const requiredFields = ['id', 'name', 'version', 'apiVersion', 'entry'];
for (const field of requiredFields) {
  if (!(field in modManifest)) {
    console.error(`❌ mod.json 缺少必填字段: ${field}`);
    process.exit(1);
  }
}

console.log(`✓ mod.json 基本字段完整: id=${modManifest.id}, entry=${modManifest.entry}`);

// 3. 检查 entry 是否为 index.ts
if (modManifest.entry !== 'index.ts') {
  console.error(`❌ entry 应为 index.ts，实际为 ${modManifest.entry}`);
  process.exit(1);
}

console.log('✓ entry 为 index.ts');

// 4. 运行 generate-mods 并检查生成物
try {
  const { source, errors } = generateModsSource(path.join(root, 'mods'), { root });
  
  if (errors.length > 0) {
    console.error('❌ generate-mods 扫描错误:');
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  
  if (!source.includes('"id": "demo_code"')) {
    console.error('❌ 生成物中未找到 demo_code id');
    process.exit(1);
  }
  
  if (!source.includes('compileCodeMod(m, modEntry0)')) {
    console.error('❌ 生成物中未找到 compileCodeMod(m, modEntry0)');
    process.exit(1);
  }
  
  console.log('✓ generate-mods 扫描成功，demo_code 已生成');
} catch (e) {
  console.error('❌ generate-mods 执行失败:', e.message);
  process.exit(1);
}

// 5. 运行 validateMods 并检查 demo_code
try {
  const errors = validateMods(path.join(root, 'mods'), { root });
  const demoErrors = errors.filter((e) => e.includes('demo_code'));
  
  if (demoErrors.length > 0) {
    console.error('❌ validateMods 发现 demo_code 错误:');
    for (const e of demoErrors) console.error(`  - ${e}`);
    process.exit(1);
  }
  
  console.log('✓ validateMods 通过，demo_code 的 entry import 边界检查通过');
} catch (e) {
  console.error('❌ validateMods 执行失败:', e.message);
  process.exit(1);
}

console.log('\n所有验证通过！');
