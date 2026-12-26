/**
 * 存储访问器守卫（P0 · mod 系统地基）。
 *
 * `Chunk.data` 已从 `Uint8Array` 换成 `Uint16Array`（方块 id 0..65535），光照仍是
 * `Uint8Array`（等级 0..15）。换存储只改了 `Chunk` 内部与已枚举的逃逸口，调用方不动 ——
 * 前提是**没有任何调用方**绕过访问器直接摸 `chunk.data` / `chunk.sky` / `chunk.block`。
 *
 * 检测方式：用 TypeScript 编译器 API 建 src 的程序，再对每个 `.data` / `.sky` /
 * `.block` 属性访问与元素访问做**类型判定**——接收者类型是 `Chunk` 才算违规。
 * 因为判定的是「对这个表达式的类型」而不是源码文本，以下写法全部自然覆盖：
 *
 *   chunk.data[i] = 1            // 直接下标
 *   chunk!.data[i] = 1           // 非空断言
 *   chunk['data'][i] = 1         // 中括号访问
 *   const d = chunk.data; d[i]=1 // 别名赋值（在 `.data` 处就已违规）
 *   chunk.data.at(i)             // 方法形式
 *   chunk.data.subarray(0, 1)    // 方法形式
 *   (chunk as any).data[i] = 1   // as any 洗掉类型（单独判据）
 *
 * 没有「文件内容不含 chunk 就跳过」这类豁免：src 下每个文件都进程序扫描；
 * `this.data` 也没有全局豁免——图集 / 存档袋的 `this.data` 不是 `Chunk` 类型，
 * 类型判定天然放过；`world.ts` 里只放行**位于 `Chunk` 类内部**的那几处。
 *
 * ---------------------------------------------------------------------------
 * 逃逸口清单（唯一允许碰裸缓冲的地方，行号以本提交为准；改存储时按「怎么改」一栏处理）
 *
 * 1. src/world/world.ts:64-108 —— `Chunk` 自身实现（6 个访问器 + `loadBlocks` + `rawData`）。
 *    为什么：这就是存储层本体。换存储时：在这里改成 palette + 位压缩，访问器签名不变。
 *
 * 2. src/world/world.ts:309 `this.generator.generateChunk(cx, cz, chunk.rawData())`
 *    为什么：`IWorldGenerator.generateChunk(cx, cz, data: Uint8Array)` 就地写地形，
 *    签名与 Worker 侧 transfer 列表绑定，本次不动。
 *    换存储时：把生成器契约改成「返回列数据」或「按格写入 Chunk」，同步改
 *    `mesh.worker.ts` 的 transfer 列表，然后删掉 `rawData()`。
 *
 * 3. src/world/world.ts:358 `data: chunk.rawData()`（worldgen 扩展点 payload）
 *    为什么：插件就地改写列内容，给副本会静默丢掉写入。
 *    换存储时：改成写回式 API（插件产出编辑列表 → 宿主按访问器落盘）。
 *
 * 4. src/world/meshSource.ts:212-214 `(c) => c.data / c.sky / c.block`
 *    为什么：网格源把整列三张缓冲拷进快照，Worker 侧只认裸 `Uint8Array`。
 *    换存储时：改成按 section 从访问器取值（或 Chunk 提供 `snapshotSection()`）。
 *
 * 5. src/world/snapshotSource.ts:50/88/99 —— 快照对象自身的 `snapshot.data/sky/block`。
 *    为什么：快照已经是脱离 Chunk 的纯数据（`MeshSnapshot`），不属于 Chunk 存储。
 *    换存储时：无需改（快照布局与 Chunk 存储解耦）。
 *
 * 6. src/world/mesh.worker.ts:36-40/70-72 —— 快照三缓冲进 transfer 列表。
 *    为什么：Worker 传输必须是裸 `ArrayBuffer`。换存储时：随第 4 条一起改。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

/** 允许碰裸缓冲的文件；`world.ts` 额外要求访问点位于 `Chunk` 类内部 */
const ALLOWED: Record<string, (node: ts.Node) => boolean> = {
  'src/world/world.ts': (node) => enclosingClass(node) === 'Chunk',
  'src/world/generator.ts': () => true,
  'src/world/meshSource.ts': () => true,
  'src/world/snapshotSource.ts': () => true,
  'src/world/mesh.worker.ts': () => true,
};

/** Chunk 的三张存储缓冲 */
const STORAGE_PROPS = new Set(['data', 'sky', 'block']);

interface Hit {
  rel: string;
  line: number;
  text: string;
}

function enclosingClass(node: ts.Node): string | undefined {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) return n.name?.text;
  }
  return undefined;
}

function typeIsChunk(t: ts.Type | undefined): boolean {
  if (!t) return false;
  if (t.isUnion() || t.isIntersection()) return t.types.some(typeIsChunk);
  const sym = t.aliasSymbol ?? t.getSymbol();
  return sym?.getName() === 'Chunk';
}

/**
 * 接收者是不是 `Chunk` 的存储缓冲 —— 判的是**类型**，不是源码文本。
 * 括号、非空断言 `chunk!`、`as any` 都不改变内层表达式的类型，逐层剥掉再判，
 * 所以这几种绕过写法与直接访问等价。
 */
function isChunkStorage(expr: ts.Expression, checker: ts.TypeChecker): boolean {
  if (
    ts.isAsExpression(expr) ||
    ts.isTypeAssertionExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isNonNullExpression(expr) ||
    ts.isParenthesizedExpression(expr)
  ) {
    return isChunkStorage(expr.expression, checker);
  }
  return typeIsChunk(checker.getTypeAtLocation(expr));
}

/** 在一个已建好的 program 里扫出所有绕过访问器的 Chunk 存储访问 */
function findViolations(
  program: ts.Program,
  opts: { allowed?: Record<string, (n: ts.Node) => boolean>; root?: string } = {},
): Hit[] {
  const allowed = opts.allowed ?? ALLOWED;
  const root = opts.root ?? SRC;
  const checker = program.getTypeChecker();
  const hits: Hit[] = [];
  const record = (sf: ts.SourceFile, node: ts.Node) => {
    const rel = path.relative(ROOT, sf.fileName).split(path.sep).join('/');
    const guard = allowed[rel];
    if (guard && guard(node)) return;
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    hits.push({ rel, line: line + 1, text: node.getText(sf).split('\n')[0].trim() });
  };

  for (const sf of program.getSourceFiles()) {
    if (!isUnder(root, sf.fileName)) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node) && STORAGE_PROPS.has(node.name.text)) {
        if (isChunkStorage(node.expression, checker)) record(sf, node);
      } else if (
        ts.isElementAccessExpression(node) &&
        node.argumentExpression &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        STORAGE_PROPS.has(node.argumentExpression.text)
      ) {
        if (isChunkStorage(node.expression, checker)) record(sf, node);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return hits;
}

/** 与 findViolations 内部一致的相对路径键（虚拟工程也用它做白名单键） */
const relKey = (f: string): string => path.relative(ROOT, f).split(path.sep).join('/');

/**
 * file 是否位于 dir 之内（含多级）。
 * TypeScript 返回的 `SourceFile.fileName` 一律用正斜杠，而 `path.join` / `path.sep`
 * 在 Windows 下是反斜杠，直接 startsWith 会全部漏判 —— 这里改用 path.relative 归一化比较。
 */
function isUnder(dir: string, file: string): boolean {
  const rel = path.relative(dir, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function format(hits: Hit[]): string {
  return hits.map((h) => `${h.rel}:${h.line}  ${h.text}`).join('\n');
}

/** 用项目 tsconfig 建一次 program（约 10s，本文件内共用一份） */
let cachedProgram: ts.Program | undefined;
function projectProgram(): ts.Program {
  if (!cachedProgram) {
    const cfg = ts.readConfigFile(path.join(ROOT, 'tsconfig.json'), ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, ROOT);
    cachedProgram = ts.createProgram({ rootNames: parsed.fileNames, options: { ...parsed.options, noEmit: true } });
  }
  return cachedProgram;
}

/** 合成工程：不落盘，用来验证检测器本身（含各种绕过写法） */
function programOfVirtualFiles(files: Record<string, string>): ts.Program {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noLib: true,
    types: [],
  };
  const host = ts.createCompilerHost(options, true);
  const read = (f: string) => files[path.posix.normalize(f)];
  host.getSourceFile = (fileName, lang) => {
    const text = read(fileName);
    return text === undefined ? undefined : ts.createSourceFile(fileName, text, lang, true);
  };
  host.fileExists = (f) => read(f) !== undefined;
  host.readFile = (f) => read(f);
  host.writeFile = () => {};
  return ts.createProgram({ rootNames: Object.keys(files), options, host });
}

const VIRTUAL_WORLD = `/v/world.ts`;
const VIRTUAL_BAD = `/v/bad.ts`;

/** 每个违规写法各占一行，便于精确断言 path:line */
const BAD_SOURCE = [
  `import { Chunk } from './world';`, //                       1
  `export function bad(chunk: Chunk, i: number): void {`, //   2
  `  chunk.data[i] = 1;`, //                                   3 直接下标
  `  chunk!.data[i] = 1;`, //                                  4 非空断言
  `  chunk['data'][i] = 1;`, //                                5 中括号访问
  `  const d = chunk.data;`, //                                6 别名赋值（在 .data 处违规）
  `  d[i] = 1;`, //                                            7
  `  chunk.data.at(i);`, //                                    8 方法形式
  `  chunk.data.subarray(0, 1);`, //                           9 方法形式
  `  (chunk as any).data[i] = 1;`, //                         10 as any 洗类型
  `  chunk.getBlockId(i, 0, 0);`, //                          11 访问器：合法
  `  // chunk.data[i] = 1;`, //                                12 注释：不算
  `}`, //                                                     13
].join('\n');

describe('存储访问器守卫', () => {
  it('src/ 下不得绕过访问器直接读写 Chunk 的 data / sky / block', () => {
    const program = projectProgram();
    const hits = findViolations(program);
    expect(hits, `绕过访问器的裸缓冲访问：\n${format(hits)}`).toEqual([]);

    // 扫描面自检：程序必须真的覆盖到全部 src 文件
    const scanned = program.getSourceFiles().filter((sf) => isUnder(SRC, sf.fileName));
    const onDisk = listTsFiles(SRC).length;
    expect(scanned.length).toBe(onDisk);
    expect(scanned.length).toBeGreaterThan(100);
    // 全量 ts.Program 要解析整个 src（含 lib/类型声明），慢磁盘 / CI 负载下可能超过 2 分钟；
    // 断言强度不变，只给足环境预算，避免把「分析慢」误报成「代码违规」
  }, 240_000);

  it('检测器本身有效：六种绕过写法逐个报出，访问器 / 注释 / 非 Chunk 不误报', () => {
    const program = programOfVirtualFiles({
      [VIRTUAL_WORLD]: [
        `export class Chunk {`,
        `  data = new Uint8Array(1);`,
        `  sky = new Uint8Array(1);`,
        `  block = new Uint8Array(1);`,
        `  getBlockId(x: number): number { return this.data[x]; }`, // Chunk 内部：放行
        `}`,
        `export class Atlas { data = new Uint8Array(1); }`,
        `export function atlas(atlas: Atlas, i: number) { atlas.data[i] = 1; }`,
      ].join('\n'),
      [VIRTUAL_BAD]: BAD_SOURCE,
    });
    // world.ts 的放行条件换成「位于 Chunk 类内部」
    const hits = findViolations(program, {
      allowed: { [relKey(VIRTUAL_WORLD)]: (n) => enclosingClass(n) === 'Chunk' },
      root: '/v',
    });

    expect(hits.map((h) => `${path.basename(h.rel)}:${h.line}`)).toEqual([
      'bad.ts:3',
      'bad.ts:4',
      'bad.ts:5',
      'bad.ts:6',
      'bad.ts:8',
      'bad.ts:9',
      'bad.ts:10',
    ]);
    // 访问器调用、注释、非 Chunk 类的同名属性都不该出现
    expect(format(hits)).not.toContain('getBlockId');
  });

  it('world.ts 的白名单只覆盖 Chunk 类内部，同文件里的外部访问照样报错', () => {
    const program = programOfVirtualFiles({
      [VIRTUAL_WORLD]: [
        `export class Chunk {`,
        `  data = new Uint8Array(1);`,
        `  get(x: number) { return this.data[x]; }`, // 3 Chunk 内部：放行
        `}`,
        `export function peek(chunk: Chunk) {`,
        `  return chunk.data[0];`, // 6 Chunk 类型但在类外：必须报
        `}`,
        `export class Sneaky {`,
        `  data = new Uint8Array(1);`,
        `  poke(x: number) { this.data[x] = 1; }`, // 10 不是 Chunk 类型：不报
        `}`,
      ].join('\n'),
    });
    const hits = findViolations(program, {
      allowed: { [relKey(VIRTUAL_WORLD)]: (n) => enclosingClass(n) === 'Chunk' },
      root: '/v',
    });
    expect(hits.map((h) => `${path.basename(h.rel)}:${h.line}`)).toEqual(['world.ts:6']);
  });

  it('裸缓冲逃逸口只有已枚举的那几个（新增逃逸必须改这份清单）', () => {
    const program = projectProgram();
    const checker = program.getTypeChecker();
    const escapes: string[] = [];
    for (const sf of program.getSourceFiles()) {
      if (!isUnder(SRC, sf.fileName)) continue;
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
          const name = node.expression.name.text;
          if (name === 'rawData' || name === 'loadBlocks') {
            const rel = path.relative(ROOT, sf.fileName).split(path.sep).join('/');
            const recv = node.expression.expression;
            const isChunk = typeIsChunk(checker.getTypeAtLocation(recv));
            if (isChunk) escapes.push(`${rel}  ${recv.getText(sf)}.${name}()`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(escapes.sort()).toEqual([
      'src/world/world.ts  chunk.loadBlocks()',
      'src/world/world.ts  chunk.rawData()',
      'src/world/world.ts  chunk.rawData()',
    ]);
  });

  it('白名单文件必须真实存在（防止白名单腐化成空放行）', () => {
    const missing = Object.keys(ALLOWED).filter((rel) => !fs.existsSync(path.join(ROOT, rel)));
    expect(missing).toEqual([]);
  });

  it('Chunk 访问器读写同一存储，且索引公式与旧实现一致', async () => {
    const { Chunk } = await import('../src/world/world');
    const chunk = new Chunk(0, 0);
    const CS = 16;

    // 索引契约：idx(x,y,z) = (y*CS + z)*CS + x —— y 最外、z 次之、x 最快变化
    expect(chunk.idx(3, 5, 7)).toBe((5 * CS + 7) * CS + 3);
    expect(chunk.idx(1, 0, 0) - chunk.idx(0, 0, 0)).toBe(1);
    expect(chunk.idx(0, 0, 1) - chunk.idx(0, 0, 0)).toBe(CS);

    // 方块 id：16 位范围内的高位值必须原样存取（>255 不再截断）
    chunk.setBlockId(15, 79, 15, 200);
    expect(chunk.getBlockId(15, 79, 15)).toBe(200);
    chunk.setBlockId(0, 0, 0, 60000);
    expect(chunk.getBlockId(0, 0, 0)).toBe(60000);
    chunk.setBlockId(0, 0, 0, 0);
    expect(chunk.getBlockId(0, 0, 0)).toBe(0);

    // 元素宽度契约：方块 16 位、光照 8 位。改回 Uint8Array 会让 id > 255 被静默截断，
    // 这条断言就是防止「悄悄改窄」的回归守卫。
    expect(chunk.data.BYTES_PER_ELEMENT).toBe(2);
    expect(chunk.sky.BYTES_PER_ELEMENT).toBe(1);
    expect(chunk.block.BYTES_PER_ELEMENT).toBe(1);

    // 批量装载走 loadBlocks，且不与活缓冲共享引用
    const buf = new Uint16Array(CS * CS * 80);
    buf[0] = 42;
    chunk.loadBlocks(buf);
    expect(chunk.getBlockId(0, 0, 0)).toBe(42);
    buf[0] = 7;
    expect(chunk.getBlockId(0, 0, 0)).toBe(42);

    // 天空光 / 方块光互不串扰
    chunk.setSkyLight(2, 3, 4, 15);
    chunk.setBlockLight(2, 3, 4, 7);
    expect(chunk.getSkyLight(2, 3, 4)).toBe(15);
    expect(chunk.getBlockLight(2, 3, 4)).toBe(7);
  });
});

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsFiles(full));
    // src 下现在同时有 .ts 与行为配置 .json（resolveJsonModule 会把它们带进程序），
    // 扫描面自检要按「程序里实际包含的文件」口径统计，否则两端口径不一致会误报。
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.json')) out.push(full);
  }
  return out;
}
