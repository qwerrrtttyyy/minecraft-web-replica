/**
 * 文档一致性门禁（评估报告 P2「文档与代码系统性漂移，且没有门禁」）。
 *
 * 只检查「能从唯一真源推导、且文档必须写对」的硬事实：
 * 版本号、方块 / 群系 / 植物数量、id 分配、测试清单与 CHANGELOG 落款。
 * 语气、篇幅、排版不在检查范围内——那是人的判断，不是机器该管的。
 *
 * 运行：npm run check:docs（verify 的 gate 阶段）
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { GROUPS, SUITES } from './test-suites.mjs';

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
/** 验收链口径：package.json 的入口（可为执行器调用） + 清单登记的可执行套件（本地与 CI 同源）。 */
const BROWSER_GROUPS = new Set(GROUPS.filter((g) => g.browser).map((g) => g.id));
const verifyChain = [pkg.scripts.verify, ...SUITES.map((s) => s.cmd)].join('\n');
const nodeVerifyChain = [
  pkg.scripts['verify:node'],
  ...SUITES.filter((s) => !BROWSER_GROUPS.has(s.group)).map((s) => s.cmd),
].join('\n');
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
 * 1.6.12「行星式内容更新」再把群系从 39 提到 43（极光冻原 / 星辉草甸 / 陨星荒原 / 星辉礁）；
 * 1.6.13「溶洞更新」再提到 45（峰林石山 / 溶洞泉谷）。
 */
const DOC_BIOME_COUNT = 45;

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
  ['README 写明内置方块 436 种', /\*\*436\*\*|436 种|共 436/.test(readme), 'README 应写明内置方块 436 种'],
  ['README 写明最大方块 id 479', /最大 id 479/.test(readme), 'README 应写明最大 id 479'],
  ['README 已登记 test:wind', readme.includes('test:wind'), 'README 测试表应包含 test:wind'],
  ['README 已登记 test:bee', readme.includes('test:bee'), 'README 测试表应包含 test:bee'],
  ['README 已登记 test:ocean', readme.includes('test:ocean'), 'README 测试表应包含 test:ocean'],
  ['README 已登记 test:wasteland', readme.includes('test:wasteland'), 'README 测试表应包含 test:wasteland'],
  ['README 已登记 test:desert', readme.includes('test:desert'), 'README 测试表应包含 test:desert'],
  ['README 已登记 test:desert-perf', readme.includes('test:desert-perf'), 'README 测试表应包含 test:desert-perf'],
  ['AGENTS 写明 28 种植物', /28 种/.test(agents), 'AGENTS 应写明 28 种植物'],
  ['AGENTS 写明新花卉 id 190~197', /190~197/.test(agents), 'AGENTS 应写明新花卉 id 190~197'],
  ['AGENTS 写明深邃之海段 id 201~229', /201~229/.test(agents), 'AGENTS 应写明深邃之海 id 段'],
  ['AGENTS 写明下一个内置 id 从 480 起', /从 480 起|从 \*\*480\*\* 起/.test(agents), 'AGENTS 应写明新内置从 480 起'],
  [
    'AGENTS 写明灌木丛与草丛段 id 473~479',
    /473~479/.test(agents) && /灌木丛与草丛/.test(agents),
    'AGENTS 应写明灌木丛与草丛段 473~479',
  ],
  ['AGENTS 写明内置插件段 id 307~314', /307~314/.test(agents), 'AGENTS 应写明飘摇的植物 id 段 307~314'],
  ['AGENTS 写明荒芜的大陆段 id 256~280', /256~280/.test(agents), 'AGENTS 应写明荒芜的大陆 id 段'],
  ['AGENTS 写明沙漠与绿洲段 id 281~290', /281~290/.test(agents), 'AGENTS 应写明沙漠与绿洲 id 段'],
  ['AGENTS 写明草原生态段 id 291~294', /291~294/.test(agents), 'AGENTS 应写明草原生态 id 段'],
  ['AGENTS 写明山地之王 / 遥远的地平线段 id 295~306', /295~306/.test(agents), 'AGENTS 应写明 295~306 id 段'],
  ['AGENTS 写明铜矿工艺与青铜时代段 id 315~332', /315~332/.test(agents), 'AGENTS 应写明 315~332 id 段'],
  ['AGENTS 写明村民职业与工作站段 id 359~364', /359~364/.test(agents), 'AGENTS 应写明村民职业与工作站 id 段 359~364'],
  ['AGENTS 写明动态海洋段 id 365~376', /365~376/.test(agents), 'AGENTS 应写明动态海洋 id 段 365~376'],
  ['AGENTS 写明基础体验箱子 id 377', /377/.test(agents), 'AGENTS 应写明箱子 id 377'],
  ['AGENTS 写明雪面薄层 id 380', /380/.test(agents) && /snow_layer/.test(agents), 'AGENTS 应写明 snow_layer id 380'],
  [
    'AGENTS 写明薄雪层家族变体 id 381~387',
    /381~387/.test(agents) && /snow_layer_2/.test(agents),
    'AGENTS 应写明雪层变体段 381~387',
  ],
  ['AGENTS 写明 mod 起点顺延到 480', /MOD_BLOCK_ID_START = 480/.test(agents), 'AGENTS 应写明 mod 起点顺延到 480'],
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
    verifyChain.includes('test:farmers-delight') && nodeVerifyChain.includes('test:farmers-delight'),
    'package.json verify 与 verify:node 均应包含 test:farmers-delight',
  ],
  ['README 已登记 test:painting', readme.includes('test:painting'), 'README 测试表应包含 test:painting'],
  ['README 已登记 test:profession', readme.includes('test:profession'), 'README 测试表应包含 test:profession'],
  ['TESTING 已登记 test:profession', testing.includes('test:profession'), 'docs/TESTING.md 应包含 test:profession'],
  ['CHANGELOG 已记录村民职业与工作站', changelog.includes('村民职业与工作站'), 'CHANGELOG 应记录「村民职业与工作站」'],
  [
    'verify 与 verify:node 均包含 profession',
    verifyChain.includes('test:profession') && nodeVerifyChain.includes('test:profession'),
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
    verifyChain.includes('test:experience') &&
      verifyChain.includes('test:chest') &&
      verifyChain.includes('test:fishing') &&
      nodeVerifyChain.includes('test:experience') &&
      nodeVerifyChain.includes('test:chest') &&
      nodeVerifyChain.includes('test:fishing'),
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
    verifyChain.includes('test:painting') && nodeVerifyChain.includes('test:painting'),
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
  ['verify 链包含 test:wind', verifyChain.includes('test:wind'), 'package.json verify 应包含 test:wind'],
  ['verify 链包含 test:bee', verifyChain.includes('test:bee'), 'package.json verify 应包含 test:bee'],
  ['verify 链包含 test:ids', verifyChain.includes('test:ids'), 'package.json verify 应包含 test:ids'],
  ['verify 链包含 test:ocean', verifyChain.includes('test:ocean'), 'package.json verify 应包含 test:ocean'],
  ['verify 链包含 test:wasteland', verifyChain.includes('test:wasteland'), 'package.json verify 应包含 test:wasteland'],
  ['verify 链包含 test:prairie', verifyChain.includes('test:prairie'), 'package.json verify 应包含 test:prairie'],
  ['verify 链包含 test:geology', verifyChain.includes('test:geology'), 'package.json verify 应包含 test:geology'],
  ['verify 链包含 test:snowpeak', verifyChain.includes('test:snowpeak'), 'package.json verify 应包含 test:snowpeak'],
  [
    'verify 链包含 test:distant-horizon',
    verifyChain.includes('test:distant-horizon'),
    'package.json verify 应包含 test:distant-horizon',
  ],
  [
    'verify 链包含 test:desert 与 test:desert-perf',
    verifyChain.includes('test:desert-perf') && /test:desert(?!-perf)/.test(verifyChain),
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
    verifyChain.includes('test:prairie') && nodeVerifyChain.includes('test:prairie'),
    '两条 verify 链均应包含 test:prairie',
  ],
  // 「动态海洋与更真实的岛屿」新增三套纯逻辑测试：三处登记缺一即红（契约第 5 节）。
  [
    'verify 与 verify:node 均包含 test:tide / test:current / test:islands',
    ['test:tide', 'test:current', 'test:islands'].every((s) => verifyChain.includes(s) && nodeVerifyChain.includes(s)),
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
  // P5-3「附魔台与铁砧」：测试四处登记缺一即红。
  [
    'verify 与 verify:node 均包含 test:enchanting',
    verifyChain.includes('test:enchanting') && nodeVerifyChain.includes('test:enchanting'),
    '两条 verify 链均应包含 test:enchanting',
  ],
  ['测试清单包含 enchanting', /id:\s*'enchanting'/.test(suites), 'scripts/test-suites.mjs 应登记 enchanting'],
  [
    'README / TESTING 已登记 test:enchanting',
    readme.includes('test:enchanting') && testing.includes('test:enchanting'),
    'README.md 与 docs/TESTING.md 测试表均应包含 test:enchanting',
  ],
  ['CHANGELOG 已记录附魔台与铁砧', changelog.includes('附魔台与铁砧'), 'CHANGELOG 应记录「附魔台与铁砧」'],
  // 「行星式内容更新」（1.6.12）：测试四处登记缺一即红。
  [
    'verify 与 verify:node 均包含 test:planet-update',
    verifyChain.includes('test:planet-update') && nodeVerifyChain.includes('test:planet-update'),
    '两条 verify 链均应包含 test:planet-update',
  ],
  ['测试清单包含 planet-update', /id:\s*'planet-update'/.test(suites), 'scripts/test-suites.mjs 应登记 planet-update'],
  [
    'README / TESTING 已登记 test:planet-update',
    readme.includes('test:planet-update') && testing.includes('test:planet-update'),
    'README.md 与 docs/TESTING.md 测试表均应包含 test:planet-update',
  ],
  ['CHANGELOG 已记录行星式内容更新', changelog.includes('行星式内容更新'), 'CHANGELOG 应记录「行星式内容更新」'],
  ['AGENTS 写明行星式段 id 390~425', /390~425/.test(agents), 'AGENTS 应写明行星式内容更新 id 段 390~425'],
  // 「溶洞更新」（1.6.13）：测试四处登记缺一即红。
  [
    'verify 与 verify:node 均包含 test:karst-update',
    verifyChain.includes('test:karst-update') && nodeVerifyChain.includes('test:karst-update'),
    '两条 verify 链均应包含 test:karst-update',
  ],
  ['测试清单包含 karst-update', /id:\s*'karst-update'/.test(suites), 'scripts/test-suites.mjs 应登记 karst-update'],
  [
    'README / TESTING 已登记 test:karst-update',
    readme.includes('test:karst-update') && testing.includes('test:karst-update'),
    'README.md 与 docs/TESTING.md 测试表均应包含 test:karst-update',
  ],
  ['CHANGELOG 已记录溶洞更新', changelog.includes('溶洞更新'), 'CHANGELOG 应记录「溶洞更新」'],
  ['AGENTS 写明岩浆段 id 458~465', /458~465/.test(agents), 'AGENTS 应写明岩浆湖洞与熔岩喷涌 id 段 458~465'],
  ['AGENTS 写明溶洞段 id 426~457', /426~457/.test(agents), 'AGENTS 应写明溶洞更新 id 段 426~457'],
  [
    'verify 与 verify:node 均包含 test:lava-update',
    verifyChain.includes('test:lava-update') && nodeVerifyChain.includes('test:lava-update'),
    '两条 verify 链均应包含 test:lava-update',
  ],
  ['测试清单包含 lava-update', /id:\s*'lava-update'/.test(suites), 'scripts/test-suites.mjs 应登记 lava-update'],
  [
    'README / TESTING 已登记 test:lava-update',
    readme.includes('test:lava-update') && testing.includes('test:lava-update'),
    'README.md 与 docs/TESTING.md 测试表均应包含 test:lava-update',
  ],
  [
    'CHANGELOG 已记录岩浆湖洞与熔岩喷涌',
    changelog.includes('岩浆湖洞与熔岩喷涌'),
    'CHANGELOG 应记录「岩浆湖洞与熔岩喷涌」',
  ],
];

/* ===== 文档体系守卫（2026-12 文档重构新增） ===== */

/** 递归列出目录下的 .md 文件（相对仓库根） */
function listMd(dir, acc) {
  const out = acc || [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = dir + '/' + entry.name;
    if (entry.isDirectory()) listMd(full, out);
    else if (entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

const repoRoot = process.cwd();
const docsReadme = read('docs/README.md');

/** 1) 活文档索引完备性：docs/ 下（归档区除外）每篇文档都必须被登记 */
const liveDocs = listMd('docs').filter((f) => !f.startsWith('docs/archive/'));
for (const f of liveDocs) {
  if (f === 'docs/README.md') continue;
  const rel = f.replace(/^docs\//, '');
  const base = f.slice(f.lastIndexOf('/') + 1);
  const dirIndex = f.slice(0, f.lastIndexOf('/')) + '/README.md';
  const dirRel = f.slice(0, f.lastIndexOf('/') + 1).replace(/^docs\//, '');
  const inRootIndex =
    docsReadme.includes(rel) ||
    docsReadme.includes('./' + rel) ||
    (f.endsWith('/README.md') && docsReadme.includes(dirRel));
  const inDirIndex = dirIndex !== 'docs/README.md' && existsSync(dirIndex) && read(dirIndex).includes(base);
  checks.push([
    '活文档已登记索引：' + rel,
    inRootIndex || inDirIndex,
    rel + ' 既不在 docs/README.md，也不在所属目录的索引页里登记——新增文档必须在同一 commit 登记索引',
  ]);
}

/** 2) 入口文档体量预算：入口只做导航，细节进分册 */
const BUDGET = [
  ['README.md', 260, 26000],
  ['AGENTS.md', 280, 30000],
  ['README_EN.md', 240, 26000],
];
for (const [file, maxLines, maxBytes] of BUDGET) {
  const text = read(file);
  const lines = text.split('\n').length;
  const bytes = Buffer.byteLength(text, 'utf8');
  checks.push([
    file + ' 体量在预算内（≤ ' + maxLines + ' 行 / ' + maxBytes + ' 字节）',
    lines <= maxLines && bytes <= maxBytes,
    file + ' 当前 ' + lines + ' 行 / ' + bytes + ' 字节，超出预算——细节请下沉到 docs/ 分册',
  ]);
}

/** 3) 根目录卫生：根目录只留社区标准文件与入口文档 */
const ROOT_ALLOWED = [
  'AGENTS.md',
  'CHANGELOG.md',
  'CODE_OF_CONDUCT.md',
  'CONTRIBUTING.md',
  'README.md',
  'README_EN.md',
  'SECURITY.md',
];
const strayRoot = readdirSync('.').filter((f) => f.endsWith('.md') && !ROOT_ALLOWED.includes(f) && !f.startsWith('.'));
checks.push([
  '根目录无散落文档',
  strayRoot.length === 0,
  '根目录出现未登记的文档：' + strayRoot.join(', ') + '——请归位到 docs/ 并登记索引',
]);

/** 4) 文档链接可达：仓库内的相对链接必须指向存在的文件 */
const LINK_SCOPE = listMd('docs').concat(['README.md', 'README_EN.md', 'AGENTS.md', 'CONTRIBUTING.md', 'CHANGELOG.md']);
const brokenLinks = [];
for (const f of LINK_SCOPE) {
  const text = read(f);
  for (const m of text.matchAll(/\]\(([^)]+)\)/g)) {
    const href = m[1].split('#')[0].trim();
    if (!href) continue;
    if (/^(https?:|mailto:|data:)/.test(href)) continue;
    const target = resolve(dirname(f), href);
    if (!target.startsWith(repoRoot)) continue;
    if (!existsSync(target)) brokenLinks.push(f + ' → ' + m[1]);
  }
}
checks.push([
  '文档相对链接全部可达',
  brokenLinks.length === 0,
  '以下链接指向不存在的文件：' +
    brokenLinks.slice(0, 12).join('；') +
    (brokenLinks.length > 12 ? ' 等 ' + brokenLinks.length + ' 处' : ''),
]);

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
