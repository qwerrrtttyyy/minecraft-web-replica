import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('distant-horizon', () => {
  it('遥远的地平线：远山/礁屿群系 + 方块 303~306 + 超视距 LOD 采样', async () => {
    const assert = await import('node:assert');
    const fs = await import('node:fs');
    const { BlockRegistry, registerBuiltinBlocks, MOD_BLOCK_ID_START } = await import('../src/world/blocks');
    const { DefaultGenerator, BIOME_PROFILES, DEFAULT_TERRAIN } = await import('../src/world/generator');
    const { sampleDistantProfile, DISTANT_LOD_PRESETS } = await import('../src/world/distantLod');
    const { WORLD_HEIGHT: H } = await import('../src/core/types');

    let passed = 0;
    function ok(label: string, cond: unknown, detail = ''): void {
      assert.ok(cond, `${label}${detail ? ` — ${detail}` : ''}`);
      passed++;
    }

    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);

    // == 1) 方块段 303~306 末位追加 ==
    const SEG = ['ridge_stone', 'ridge_heather', 'skerry_sand', 'skerry_coral'];
    ok(
      '地平线方块段 303~306 连续末位追加',
      SEG.every((n, i) => reg.byNameGet(n)?.id === 303 + i),
      SEG.map((n) => `${n}=${reg.byNameGet(n)?.id}`).join(' '),
    );
    ok(
      '脊岩 / 礁珊瑚为立方块',
      ['ridge_stone', 'skerry_coral'].every((n) => reg.byNameGet(n)?.shape === 'cube'),
    );
    ok('脊石南为十字植物', reg.byNameGet('ridge_heather')?.shape === 'cross');
    ok('礁砂受重力下落', reg.byNameGet('skerry_sand')?.falling === true);

    // == 2) 预算账本 ==
    ok(
      'mod 分配器起点后移到 480（含薄雪层 380~387、潮涌核心 388、信标 389、行星式 390~425、溶洞 426~457、岩浆湖洞与熔岩喷涌 458~465、流水 466~472、灌木丛与草丛 473~479、原版还原 / 绘画台 / 村民职业与工作站 / 动态海洋 365~376 / 箱子 377 / 附魔台与铁砧 378~379）',
      MOD_BLOCK_ID_START === 480,
      `${MOD_BLOCK_ID_START}`,
    );
    ok(
      '内置最大 id 为 479（岩浆湖洞与熔岩喷涌 + 流水 + 灌木丛与草丛末位追加）',
      Math.max(...reg.all().map((d) => d.id)) === 479,
    );
    ok('内置方块总数为 436', reg.all().length === 436, `${reg.all().length}`);

    // == 3) 群系配置 ==
    const dr = BIOME_PROFILES.distant_ridge;
    ok(
      '远山脊群系：地表脊岩 / 云杉 / 石南',
      !!dr &&
        dr.surface === 'ridge_stone' &&
        dr.trees?.some((t) => t.species === 'spruce') === true &&
        dr.plants.some((p) => p.name === 'ridge_heather'),
    );
    ok('远山脊树密度 > 0', DEFAULT_TERRAIN.treeDensity.distant_ridge > 0);
    const sk = BIOME_PROFILES.skerry;
    ok(
      '礁屿群岛：地表礁砂 / 珊瑚礁盘 / 水生植物',
      !!sk &&
        sk.surface === 'skerry_sand' &&
        (sk.coralPatch?.blocks?.length ?? 0) >= 5 &&
        (sk.waterPlants?.length ?? 0) > 0,
    );
    ok('礁屿无乔木', DEFAULT_TERRAIN.treeDensity.skerry === 0);

    // == 4) seed 777 生成实证 ==
    const gen = new DefaultGenerator(777, reg);
    const seen = new Set<string>();
    for (let x = -192; x < 192; x += 4) {
      for (let z = -192; z < 192; z += 4) seen.add(gen.biomeAt(x, z));
    }
    ok('seed 777 出现远山脊', seen.has('distant_ridge'));
    ok('seed 777 出现礁屿群岛', seen.has('skerry'));
    ok(
      '既有 alpine / coral_reef / snowpeak 仍在',
      seen.has('alpine') && seen.has('coral_reef') && seen.has('snowpeak'),
    );

    // == 5) 超视距 LOD 采样 ==
    const prof = sampleDistantProfile(gen, 8, 8, DISTANT_LOD_PRESETS.medium);
    ok(
      'LOD 采样段数 = 预设 segments',
      prof.samples.length === DISTANT_LOD_PRESETS.medium.segments,
      `${prof.samples.length}`,
    );
    ok(
      '每个脊高度落在 [4, H-2]',
      prof.samples.every((s) => s.ridge >= 4 && s.ridge <= H - 2),
    );
    ok(
      '方位角覆盖 [0, 2π)',
      prof.samples.every((s) => s.angle >= 0 && s.angle < Math.PI * 2) && prof.samples[0].angle === 0,
    );
    const maxR = Math.max(...prof.samples.map((s) => s.ridge));
    ok('maxRidge 等于各方位脊高度最大值', prof.maxRidge === maxR, `${prof.maxRidge}`);
    ok('biomes 为去重群系集合（均合法）', prof.biomes.length > 0 && prof.biomes.every((b) => !!BIOME_PROFILES[b]));
    const prof2 = sampleDistantProfile(gen, 8, 8, DISTANT_LOD_PRESETS.medium);
    ok('LOD 采样确定性（两次一致）', JSON.stringify(prof) === JSON.stringify(prof2));
    const low = sampleDistantProfile(gen, 8, 8, DISTANT_LOD_PRESETS.low);
    const high = sampleDistantProfile(gen, 8, 8, DISTANT_LOD_PRESETS.high);
    ok(
      'LOD 低档采样比高档更稀',
      low.samples.length < high.samples.length,
      `${low.samples.length} < ${high.samples.length}`,
    );

    // == 6) 纹理登记（源码含 tile 名） ==
    const atlasSrc = fs.readFileSync(path.join(__dirname, '../src/gfx/atlas.ts'), 'utf8');
    ok(
      '地平线纹理全部注册在 atlas',
      SEG.every((n) => atlasSrc.includes(`set('${n}'`)),
    );

    console.log(`distant-horizon: 全部通过 ${passed} 项`);
  });
});
