/**
 * 存储访问器守卫（P0 · mod 系统地基）。
 *
 * 方块与光照数据最终要换成「chunk 局部 palette + 位压缩」以解除 id 上限。
 * 届时只需要改 `Chunk` 的存储实现，调用方不动 —— 前提是**没有任何调用方**
 * 绕过访问器直接对 `chunk.data` / `chunk.sky` / `chunk.block` 做下标读写。
 *
 * 本测试扫描 `src/` 下所有 TS 源文件，白名单之外出现裸下标访问即失败，
 * 报错里给出 `path:line`。新增白名单条目必须同时说明理由。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

/**
 * 允许直接下标读写 Chunk 数组的文件。
 * - `src/world/world.ts`：`Chunk` 自身的存储实现，访问器就在这里。
 * - 其余四个是**尚未收口**的裸 `Uint8Array` 契约：`generator.ts` 往 `chunk.data`
 *   里生成地形，`meshSource.ts` / `snapshotSource.ts` / `mesh.worker.ts` 走的是
 *   Worker 快照的三张裸缓冲。它们与 Worker transfer 列表绑定，留到真正换存储时
 *   与 palette 一起改，不在本次范围内。
 */
const ALLOWED = new Set([
  'src/world/world.ts',
  'src/world/generator.ts',
  'src/world/meshSource.ts',
  'src/world/snapshotSource.ts',
  'src/world/mesh.worker.ts',
]);

/**
 * 同名 `.data[...]` 但不是区块存储的接收者，直接豁免：
 * - `this`：`TextureAtlas` / 插件存档袋自己的像素 / 数据数组；
 * - `p`：`atlas.ts` 里的像素局部变量。
 * 出现新的豁免项时必须说明它是什么对象。
 */
const NON_CHUNK_RECEIVERS = new Set(['this', 'p']);

/** `xxx.data[...]` / `xxx.sky[...]` / `xxx.block[...]` */
const ARRAY_INDEX = /\b([A-Za-z_$][\w$]*)\.(?:data|sky|block)\s*\[/g;

/** 去掉注释，避免文档里写 `chunk.data[0]` 被误判 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/** 返回该文件里所有绕过访问器的下标访问（`path:line` + 片段） */
function findRawStorageAccess(rel: string, raw: string): string[] {
  if (ALLOWED.has(rel)) return [];
  // 只扫描与区块沾边的文件：`.data[...]` 在无关模块（如图集）里是另一回事
  if (!/chunk/i.test(raw)) return [];
  const code = stripComments(raw);
  const hits: string[] = [];
  for (const m of code.matchAll(ARRAY_INDEX)) {
    if (NON_CHUNK_RECEIVERS.has(m[1])) continue;
    const line = code.slice(0, m.index).split('\n').length;
    hits.push(`${rel}:${line}  ${m[0].trim()}`);
  }
  return hits;
}

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsFiles(full));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

describe('存储访问器守卫', () => {
  it('src/ 下除白名单外不得直接下标读写 chunk.data / sky / block', () => {
    const violations: string[] = [];
    let scanned = 0;

    for (const file of listTsFiles(SRC)) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/');
      if (ALLOWED.has(rel)) continue;
      const raw = fs.readFileSync(file, 'utf8');
      if (!/chunk/i.test(raw)) continue;
      scanned++;
      violations.push(...findRawStorageAccess(rel, raw));
    }

    // 扫描面自检：覆盖到光照 / 网格 / 主组装等所有 Chunk 相关文件
    expect(scanned).toBeGreaterThan(15);
    expect(violations, `绕过访问器的直接下标访问：\n${violations.join('\n')}`).toEqual([]);
  });

  it('白名单文件必须真实存在（防止白名单腐化成空放行）', () => {
    const missing = [...ALLOWED].filter((rel) => !fs.existsSync(path.join(ROOT, rel)));
    expect(missing).toEqual([]);
  });

  it('检测器本身有效：合成用例必须被报出，且带 path:line', () => {
    const bad = [
      'const chunk = world.getChunk(0, 0);',
      'const id = chunk.data[chunk.idx(1, 2, 3)];',
      'nc.sky[nidx] = 15;',
      'chunk.block[idx] = 4;',
    ].join('\n');
    const hits = findRawStorageAccess('src/world/fake.ts', bad);
    expect(hits).toEqual([
      'src/world/fake.ts:2  chunk.data[',
      'src/world/fake.ts:3  nc.sky[',
      'src/world/fake.ts:4  chunk.block[',
    ]);

    // 注释里的写法不算，访问器写法不算，白名单文件不算
    expect(findRawStorageAccess('src/world/fake.ts', '// chunk.data[0]\nchunk.getBlockId(1,2,3);')).toEqual([]);
    expect(findRawStorageAccess('src/world/world.ts', 'chunk.data[0];')).toEqual([]);
  });

  it('Chunk 访问器读写同一存储，且索引公式与旧实现一致', async () => {
    const { Chunk } = await import('../src/world/world');
    const chunk = new Chunk(0, 0);
    const CS = 16;

    // 索引契约：idx(x,y,z) = (y*CS + z)*CS + x —— y 最外、z 次之、x 最快变化
    expect(chunk.idx(3, 5, 7)).toBe((5 * CS + 7) * CS + 3);
    expect(chunk.idx(1, 0, 0) - chunk.idx(0, 0, 0)).toBe(1);
    expect(chunk.idx(0, 0, 1) - chunk.idx(0, 0, 0)).toBe(CS);

    // 方块 id
    chunk.setBlockId(15, 79, 15, 200);
    expect(chunk.getBlockId(15, 79, 15)).toBe(200);
    expect(chunk.getBlockId(0, 0, 0)).toBe(0);

    // 天空光 / 方块光互不串扰
    chunk.setSkyLight(2, 3, 4, 15);
    chunk.setBlockLight(2, 3, 4, 7);
    expect(chunk.getSkyLight(2, 3, 4)).toBe(15);
    expect(chunk.getBlockLight(2, 3, 4)).toBe(7);
  });
});
