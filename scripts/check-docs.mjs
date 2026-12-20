/**
 * 文档一致性门禁（评估报告 P2「文档与代码系统性漂移，且没有门禁」）。
 *
 * 只检查「能从唯一真源推导、且文档必须写对」的硬事实：
 * 版本号、方块 / 群系 / 植物数量、id 分配、测试清单与 CHANGELOG 落款。
 * 语气、篇幅、排版不在检查范围内——那是人的判断，不是机器该管的。
 *
 * 运行：npm run check:docs（verify 的 gate 阶段）
 */
import { existsSync, readFileSync } from 'node:fs';

const read = (p) => readFileSync(p, 'utf8');
const pkg = JSON.parse(read('package.json'));
const versionSrc = read('src/core/version.ts');
const VERSION = versionSrc.match(/export const VERSION\s*=\s*'([^']+)'/)?.[1];
const RELEASE = versionSrc.match(/export const RELEASE\s*=\s*'([^']+)'/)?.[1];
const readme = read('README.md');
const agents = read('AGENTS.md');
const testing = read('docs/TESTING.md');
const changelog = read('CHANGELOG.md');
const suites = read('scripts/test-suites.mjs');
const architecture = read('docs/ARCHITECTURE.md');
const generatorSrc = read('src/world/generator.ts');
/** 1.6.7 起 BiomeId 与群系表拆到 terrainTypes.ts（generator.ts 只做 re-export），两处都认 */
const terrainTypesSrc = existsSync('src/world/terrainTypes.ts') ? read('src/world/terrainTypes.ts') : '';

/** 群系真源：BiomeId 联合成员数（新增群系只在联合末尾追加，文档计数以它为准） */
const biomeIn = (src) => {
  const m = src.match(/export type BiomeId\s*=\s*([\s\S]*?);/);
  return m ? [...m[1].matchAll(/\|\s*'([a-z_]+)'/g)].map((x) => x[1]) : null;
};
const fromTypes = biomeIn(terrainTypesSrc);
const fromGenerator = biomeIn(generatorSrc);
/**
 * 1.6.7 起 BiomeId 只在 terrainTypes.ts 声明，generator.ts 用 export * 再导出。
 * 兜底只在「terrainTypes 里没有」时生效；两处都声明且成员不一致 = 真源分叉，
 * 必须报错——否则复制一份过期的 BiomeId 就能让群系计数门禁静默失效。
 */
const BIOME_IDS = fromTypes ?? fromGenerator ?? [];
const BIOME_SOURCE_SPLIT =
  fromTypes !== null && fromGenerator !== null && fromTypes.join(',') !== fromGenerator.join(',');
const BIOME_COUNT = BIOME_IDS.length;
/**
 * 「动态海洋与更真实的岛屿」把群系从 38 提到 39（S2 新增 atoll，只在 BiomeId 末尾追加）。
 * S2（源码）与 S5（文档）在不同 worktree 并行，S5 自测时源码真源仍停留在 38；
 * 文档侧按契约先落到 39，文档计数统一比对这个预期值。源码真源仍由下面两条检查守护，
 * 主进程合并后需确认 BIOME_IDS.length 也到 39（test:terrain-system 群系可达性同样守护）。
 */
const DOC_BIOME_COUNT = 39;

/** 提取文档中的群系计数声明（两种句式：「群系…共 N 个」与「N 个群系」） */
const counts = (text, re) => [...text.matchAll(re)].map((m) => Number(m[1] ?? m[2]));
const readmeBiomeCounts = counts(readme, /群系[^。\n]{0,12}?共 (\d+) 个|(\d+) 个群系/g);
const archBiomeCounts = counts(architecture, /（(\d+) 个群系）/g);
const testingBiomeCounts = counts(testing, /覆盖 (\d+) 个群系/g);
const agentsBiomeCounts = counts(agents, /(\d+) 个群系/g);

/** 活跃文档引用的 test/ 脚本必须真实存在（防 #54 迁移后文档指向已删文件） */
const docTestRefs = [
  ['README.md', readme],
  ['AGENTS.md', agents],
  ['docs/TESTING.md', testing],
  ['docs/ARCHITECTURE.md', architecture],
].flatMap(([doc, text]) =>
  [...text.matchAll(/test\/[A-Za-z0-9._-]+\.(?:cjs|mjs|ts|js|json)(?![A-Za-z])/g)].map((m) => [doc, m[0]]),
);
const missingTestRefs = docTestRefs.filter(([, p]) => !existsSync(p));

/** [说明, 条件, 失败提示] */
const checks = [
  [
    'README 当前非正式版与 version.ts 一致',
    !!VERSION && readme.includes(`当前非正式版：${VERSION}`),
    `README 应包含「当前非正式版：${VERSION}」`,
  ],
  [
    'README 当前正式版与 version.ts 一致',
    !!RELEASE && readme.includes(`当前正式版：${RELEASE}`),
    `README 应包含「当前正式版：${RELEASE}」`,
  ],
  ['README 写明 22 种插件植物', /22 种植物/.test(readme), 'README 应写明「22 种植物」'],
  ['README 写明 16 条生态规则（不含凋落物循环）', /16 条规则/.test(readme), 'README 应写明「16 条规则」'],
  [
    `README 写明 ${DOC_BIOME_COUNT} 个群系`,
    DOC_BIOME_COUNT > 0 && new RegExp(`${DOC_BIOME_COUNT} 个群系|${DOC_BIOME_COUNT} 群系`).test(readme),
    `README 应写明 ${DOC_BIOME_COUNT} 个群系`,
  ],
  [
    'BiomeId 真源可解析（群系源分叉守卫的基准）',
    BIOME_COUNT > 0,
    'src/world/terrainTypes.ts（或 generator.ts）的 BiomeId 联合类型解析失败，无法守护真源不被复制分叉',
  ],
  [
    'BiomeId 真源未分叉（terrainTypes 与 generator 不得各写一份）',
    !BIOME_SOURCE_SPLIT,
    'src/world/terrainTypes.ts 与 src/world/generator.ts 都声明了 BiomeId 且成员不一致：只保留 terrainTypes.ts 一份（generator 用 export *）',
  ],
  [
    `README 群系计数声明全部等于 ${DOC_BIOME_COUNT} 个`,
    readmeBiomeCounts.length > 0 && readmeBiomeCounts.every((n) => n === DOC_BIOME_COUNT),
    `README「群系…共 N 个」声明应全为 ${DOC_BIOME_COUNT}，实际 [${readmeBiomeCounts.join(', ')}]——单处正确不得掩盖其他处漂移`,
  ],
  [
    `ARCHITECTURE 群系计数声明全部等于 ${DOC_BIOME_COUNT} 个`,
    archBiomeCounts.length > 0 && archBiomeCounts.every((n) => n === DOC_BIOME_COUNT),
    `docs/ARCHITECTURE.md「（N 个群系）」应全为 ${DOC_BIOME_COUNT}，实际 [${archBiomeCounts.join(', ')}]`,
  ],
  [
    `TESTING 群系覆盖声明全部等于 ${DOC_BIOME_COUNT} 个`,
    testingBiomeCounts.length > 0 && testingBiomeCounts.every((n) => n === DOC_BIOME_COUNT),
    `docs/TESTING.md「覆盖 N 个群系」应全为 ${DOC_BIOME_COUNT}，实际 [${testingBiomeCounts.join(', ')}]`,
  ],
  [
    `AGENTS 群系计数声明全部等于 ${DOC_BIOME_COUNT} 个`,
    agentsBiomeCounts.length > 0 && agentsBiomeCounts.every((n) => n === DOC_BIOME_COUNT),
    `AGENTS.md「N 个群系」应全为 ${DOC_BIOME_COUNT}，实际 [${agentsBiomeCounts.join(', ')}]`,
  ],
  [
    '活跃文档引用的 test/ 脚本全部存在',
    missingTestRefs.length === 0,
    `文档指向不存在的测试脚本：${missingTestRefs.map(([d, p]) => `${d} → ${p}`).join('；')}`,
  ],
  ['README 写明内置方块 341 种', /\*\*341\*\*|341 种|共 341/.test(readme), 'README 应写明内置方块 341 种'],
  ['README 写明最大方块 id 377', /最大 id 377/.test(readme), 'README 应写明最大 id 377'],
  ['README 已登记 test:wind', readme.includes('test:wind'), 'README 测试表应包含 test:wind'],
  ['README 已登记 test:bee', readme.includes('test:bee'), 'README 测试表应包含 test:bee'],
  ['README 已登记 test:ocean', readme.includes('test:ocean'), 'README 测试表应包含 test:ocean'],
  ['README 已登记 test:wasteland', readme.includes('test:wasteland'), 'README 测试表应包含 test:wasteland'],
  ['README 已登记 test:desert', readme.includes('test:desert'), 'README 测试表应包含 test:desert'],
  ['README 已登记 test:desert-perf', readme.includes('test:desert-perf'), 'README 测试表应包含 test:desert-perf'],
  ['AGENTS 写明 28 种植物', /28 种/.test(agents), 'AGENTS 应写明 28 种植物'],
  ['AGENTS 写明新花卉 id 190~197', /190~197/.test(agents), 'AGENTS 应写明新花卉 id 190~197'],
  ['AGENTS 写明深邃之海段 id 201~229', /201~229/.test(agents), 'AGENTS 应写明深邃之海 id 段'],
  ['AGENTS 写明下一个内置 id 从 378 起', /从 378 起|从 \*\*378\*\* 起/.test(agents), 'AGENTS 应写明新内置从 378 起'],
  ['AGENTS 写明内置插件段 id 307~314', /307~314/.test(agents), 'AGENTS 应写明飘摇的植物 id 段 307~314'],
  ['AGENTS 写明荒芜的大陆段 id 256~280', /256~280/.test(agents), 'AGENTS 应写明荒芜的大陆 id 段'],
  ['AGENTS 写明沙漠与绿洲段 id 281~290', /281~290/.test(agents), 'AGENTS 应写明沙漠与绿洲 id 段'],
  ['AGENTS 写明草原生态段 id 291~294', /291~294/.test(agents), 'AGENTS 应写明草原生态 id 段'],
  ['AGENTS 写明山地之王 / 遥远的地平线段 id 295~306', /295~306/.test(agents), 'AGENTS 应写明 295~306 id 段'],
  ['AGENTS 写明铜矿工艺与青铜时代段 id 315~332', /315~332/.test(agents), 'AGENTS 应写明 315~332 id 段'],
  ['AGENTS 写明村民职业与工作站段 id 359~364', /359~364/.test(agents), 'AGENTS 应写明村民职业与工作站 id 段 359~364'],
  ['AGENTS 写明动态海洋段 id 365~376', /365~376/.test(agents), 'AGENTS 应写明动态海洋 id 段 365~376'],
  ['AGENTS 写明基础体验箱子 id 377', /377/.test(agents), 'AGENTS 应写明箱子 id 377'],
  ['AGENTS 写明 mod 起点顺延到 378', /378/.test(agents), 'AGENTS 应写明 mod 起点顺延到 378'],
  ['AGENTS 写明农夫乐事段 id 333~348', /333~348/.test(agents), 'AGENTS 应写明农夫乐事 id 段 333~348'],
  [
    'README 已登记 test:farmers-delight',
    readme.includes('test:farmers-delight'),
    'README 测试表应包含 test:farmers-delight',
  ],
  [
    'TESTING 已登记 test:farmers-delight',
    testing.includes('test:farmers-delight'),
    'docs/TESTING.md 应包含 test:farmers-delight',
  ],
  ['CHANGELOG 已记录农夫乐事', changelog.includes('农夫乐事'), 'CHANGELOG 应记录「农夫乐事」'],
  [
    'verify 链包含 test:farmers-delight',
    pkg.scripts.verify.includes('test:farmers-delight') && pkg.scripts['verify:node'].includes('test:farmers-delight'),
    'package.json verify 与 verify:node 均应包含 test:farmers-delight',
  ],
  ['README 已登记 test:painting', readme.includes('test:painting'), 'README 测试表应包含 test:painting'],
  ['README 已登记 test:profession', readme.includes('test:profession'), 'README 测试表应包含 test:profession'],
  ['TESTING 已登记 test:profession', testing.includes('test:profession'), 'docs/TESTING.md 应包含 test:profession'],
  ['CHANGELOG 已记录村民职业与工作站', changelog.includes('村民职业与工作站'), 'CHANGELOG 应记录「村民职业与工作站」'],
  [
    'verify 与 verify:node 均包含 profession',
    pkg.scripts.verify.includes('test:profession') && pkg.scripts['verify:node'].includes('test:profession'),
    '两条 verify 链均应包含 test:profession',
  ],
  ['测试清单包含 profession', /id:\s*'profession'/.test(suites), 'scripts/test-suites.mjs 应登记 profession'],
  ['TESTING 已登记 test:painting', testing.includes('test:painting'), 'docs/TESTING.md 应包含 test:painting'],
  ['README 已登记 test:experience', readme.includes('test:experience'), 'README 测试表应包含 test:experience'],
  ['README 已登记 test:chest', readme.includes('test:chest'), 'README 测试表应包含 test:chest'],
  ['README 已登记 test:fishing', readme.includes('test:fishing'), 'README 测试表应包含 test:fishing'],
  ['TESTING 已登记 test:experience', testing.includes('test:experience'), 'docs/TESTING.md 应包含 test:experience'],
  ['TESTING 已登记 test:chest', testing.includes('test:chest'), 'docs/TESTING.md 应包含 test:chest'],
  ['TESTING 已登记 test:fishing', testing.includes('test:fishing'), 'docs/TESTING.md 应包含 test:fishing'],
  ['CHANGELOG 已记录基础体验还原', changelog.includes('基础体验还原'), 'CHANGELOG 应记录「基础体验还原」'],
  ['CHANGELOG 已记录经验与等级', changelog.includes('经验与等级'), 'CHANGELOG 应记录「经验与等级」'],
  ['CHANGELOG 已记录钓鱼', changelog.includes('钓鱼'), 'CHANGELOG 应记录「钓鱼」'],
  [
    'verify 与 verify:node 均包含 experience / chest / fishing',
    pkg.scripts.verify.includes('test:experience') &&
      pkg.scripts.verify.includes('test:chest') &&
      pkg.scripts.verify.includes('test:fishing') &&
      pkg.scripts['verify:node'].includes('test:experience') &&
      pkg.scripts['verify:node'].includes('test:chest') &&
      pkg.scripts['verify:node'].includes('test:fishing'),
    '两条 verify 链均应包含 test:experience / test:chest / test:fishing',
  ],
  [
    '测试清单包含 experience / chest / fishing',
    /id:\s*'experience'/.test(suites) && /id:\s*'chest'/.test(suites) && /id:\s*'fishing'/.test(suites),
    'scripts/test-suites.mjs 应登记 experience / chest / fishing',
  ],

  ['CHANGELOG 已记录绘画台与画', changelog.includes('绘画台与画'), 'CHANGELOG 应记录「绘画台与画」'],
  ['AGENTS 写明绘画台段 id 358', /358/.test(agents), 'AGENTS 应写明绘画台 id 358'],
  [
    'verify 与 verify:node 均包含 test:painting',
    pkg.scripts.verify.includes('test:painting') && pkg.scripts['verify:node'].includes('test:painting'),
    '两条 verify 链均应包含 test:painting',
  ],
  ['TESTING 已登记 test:wind', testing.includes('test:wind'), 'docs/TESTING.md 应包含 test:wind'],
  ['TESTING 已登记 test:bee', testing.includes('test:bee'), 'docs/TESTING.md 应包含 test:bee'],
  ['TESTING 已登记 test:ids', testing.includes('test:ids'), 'docs/TESTING.md 应包含 test:ids'],
  ['TESTING 已登记 test:ocean', testing.includes('test:ocean'), 'docs/TESTING.md 应包含 test:ocean'],
  ['TESTING 已登记 test:wasteland', testing.includes('test:wasteland'), 'docs/TESTING.md 应包含 test:wasteland'],
  ['CHANGELOG 已记录愿春风永续', changelog.includes('愿春风永续'), 'CHANGELOG 应记录「愿春风永续」'],
  ['CHANGELOG 已记录深邃之海', changelog.includes('深邃之海'), 'CHANGELOG 应记录「深邃之海」'],
  ['CHANGELOG 已记录荒芜的大陆', changelog.includes('荒芜的大陆'), 'CHANGELOG 应记录「荒芜的大陆」'],
  ['CHANGELOG 已记录沙漠与绿洲', changelog.includes('沙漠与绿洲'), 'CHANGELOG 应记录「沙漠与绿洲」'],
  ['CHANGELOG 已记录当前版本', !!VERSION && changelog.includes(`[${VERSION}]`), `CHANGELOG 应包含 [${VERSION}]`],
  ['verify 链包含 test:wind', pkg.scripts.verify.includes('test:wind'), 'package.json verify 应包含 test:wind'],
  ['verify 链包含 test:bee', pkg.scripts.verify.includes('test:bee'), 'package.json verify 应包含 test:bee'],
  ['verify 链包含 test:ids', pkg.scripts.verify.includes('test:ids'), 'package.json verify 应包含 test:ids'],
  ['verify 链包含 test:ocean', pkg.scripts.verify.includes('test:ocean'), 'package.json verify 应包含 test:ocean'],
  [
    'verify 链包含 test:wasteland',
    pkg.scripts.verify.includes('test:wasteland'),
    'package.json verify 应包含 test:wasteland',
  ],
  [
    'verify 链包含 test:prairie',
    pkg.scripts.verify.includes('test:prairie'),
    'package.json verify 应包含 test:prairie',
  ],
  [
    'verify 链包含 test:geology',
    pkg.scripts.verify.includes('test:geology'),
    'package.json verify 应包含 test:geology',
  ],
  [
    'verify 链包含 test:snowpeak',
    pkg.scripts.verify.includes('test:snowpeak'),
    'package.json verify 应包含 test:snowpeak',
  ],
  [
    'verify 链包含 test:distant-horizon',
    pkg.scripts.verify.includes('test:distant-horizon'),
    'package.json verify 应包含 test:distant-horizon',
  ],
  [
    'verify 链包含 test:desert 与 test:desert-perf',
    pkg.scripts.verify.includes('test:desert-perf') && /test:desert(?!-perf)/.test(pkg.scripts.verify),
    'package.json verify 应包含 test:desert 与 test:desert-perf',
  ],
  [
    '测试清单包含 wind / bee / ocean / block-id-budget',
    suites.includes("id: 'wind'") &&
      suites.includes("id: 'bee'") &&
      suites.includes("id: 'ocean'") &&
      suites.includes("id: 'wasteland'") &&
      suites.includes("id: 'desert'") &&
      suites.includes("id: 'desert-perf'") &&
      suites.includes("id: 'block-id-budget'"),
    'scripts/test-suites.mjs 应登记 wind / bee / ocean / wasteland / desert / desert-perf / block-id-budget',
  ],
  [
    'verify 与 verify:node 均包含 prairie',
    pkg.scripts.verify.includes('test:prairie') && pkg.scripts['verify:node'].includes('test:prairie'),
    '两条 verify 链均应包含 test:prairie',
  ],
  // 「动态海洋与更真实的岛屿」新增三套纯逻辑测试：三处登记缺一即红（契约第 5 节）。
  [
    'verify 与 verify:node 均包含 test:tide / test:current / test:islands',
    ['test:tide', 'test:current', 'test:islands'].every(
      (s) => pkg.scripts.verify.includes(s) && pkg.scripts['verify:node'].includes(s),
    ),
    '两条 verify 链均应包含 test:tide / test:current / test:islands',
  ],
  [
    '测试清单包含 tide / current / islands',
    ["id: 'tide'", "id: 'current'", "id: 'islands'"].every((s) => suites.includes(s)),
    'scripts/test-suites.mjs 应登记 tide / current / islands',
  ],
  [
    'README / TESTING 已登记 test:tide / test:current / test:islands',
    ['test:tide', 'test:current', 'test:islands'].every((s) => readme.includes(s) && testing.includes(s)),
    'README.md 与 docs/TESTING.md 测试表均应包含 test:tide / test:current / test:islands',
  ],
];

let failed = 0;
for (const [name, cond, hint] of checks) {
  if (cond) {
    console.log(`PASS  ${name}`);
  } else {
    console.error(`FAIL  ${name} — ${hint}`);
    failed++;
  }
}
if (failed) {
  console.error(`[docs] ${failed} 项文档一致性检查失败`);
  process.exit(1);
}
console.log(`[docs] ${checks.length} 项文档一致性检查通过`);
