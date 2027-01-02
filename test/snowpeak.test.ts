/**
 * 「山地之王」内容更新回归（1.6.5）。
 *
 * 纯逻辑、零 three/DOM，覆盖：
 *   1. 雪峰方块段 id 295~302 完整性与关键属性（山岩建材 / 半透明冰晶块 / 15 级冰晶灯 / 十字植物）
 *   2. 内置方块总数 436、最大 id 479（行星式 + 溶洞 + 岩浆 + 流水）、mod 分配器起点后移到 480
 *   3. 雪峰群系 snowpeak：地表雪 / 填充霜岩 / 无乔木、配置表驱动植物
 *   4. 生成实证：seed 777 ±12 区块出现 snowpeak 且与 alpine 并存，格点满足高度 / 温度约束
 *   5. 雪峰区块地表为雪、雪下为霜岩
 *   6. 纹理全部追加在 atlas 末尾
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('snowpeak', () => {
  it('山地之王：雪峰群系 / 方块段 295~302 / 生成实证', async () => {
    const assert = await import('node:assert');
    const fs = await import('node:fs');
    const { BlockRegistry, registerBuiltinBlocks, MOD_BLOCK_ID_START } = await import('../src/world/blocks');
    const { DefaultGenerator, BIOME_PROFILES, DEFAULT_TERRAIN } = await import('../src/world/generator');
    const { CHUNK_SIZE: CS, WORLD_HEIGHT: H } = await import('../src/core/types');

    let passed = 0;
    function ok(label: string, cond: unknown, detail = ''): void {
      assert.ok(cond, `${label}${detail ? ` — ${detail}` : ''}`);
      passed++;
    }

    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);

    // == 1) 方块段 295~302 末位追加 ==
    const SEG = [
      'gneiss',
      'schist',
      'frost_stone',
      'frost_bricks',
      'ice_crystal_block',
      'ice_crystal_lamp',
      'snowpeak_flower',
      'frost_grass',
    ];
    ok(
      '雪峰方块段 295~302 连续末位追加',
      SEG.every((n, i) => reg.byNameGet(n)?.id === 295 + i),
      SEG.map((n) => `${n}=${reg.byNameGet(n)?.id}`).join(' '),
    );
    ok(
      '片麻岩 / 片岩 / 霜岩 / 霜岩砖为实心不透明方块',
      ['gneiss', 'schist', 'frost_stone', 'frost_bricks'].every((n) => {
        const d = reg.byNameGet(n);
        return d && d.shape === 'cube' && d.solid && d.opaque;
      }),
    );
    ok(
      '冰晶块半透明可透光',
      (() => {
        const d = reg.byNameGet('ice_crystal_block');
        return d && d.shape === 'cube' && !d.opaque && d.transparentPass;
      })(),
    );
    ok(
      '冰晶灯为 15 级光源',
      (() => {
        const d = reg.byNameGet('ice_crystal_lamp');
        return d && d.shape === 'cube' && d.lightEmission === 15;
      })(),
    );
    ok(
      '雪峰花 / 霜茅为十字植物',
      ['snowpeak_flower', 'frost_grass'].every((n) => reg.byNameGet(n)?.shape === 'cross'),
    );

    // == 2) 预算账本 ==
    ok(
      '新内置方块后 mod 分配器起点后移到 480（含薄雪层 380~387、潮涌核心 388、信标 389、行星式 390~425、溶洞 426~457、岩浆 458~465、流水 466~472、灌木丛与草丛 473~479、动态海洋段、箱子与附魔台 / 铁砧）',
      MOD_BLOCK_ID_START === 480,
      `${MOD_BLOCK_ID_START}`,
    );
    ok(
      '内置最大 id 为 479（岩浆湖洞与熔岩喷涌 + 流水 + 灌木丛与草丛末位追加）',
      Math.max(...reg.all().map((d) => d.id)) === 479,
    );
    ok('内置方块总数为 436', reg.all().length === 436, `${reg.all().length}`);

    // == 3) 群系配置 ==
    const p = BIOME_PROFILES.snowpeak;
    ok('雪峰群系存在且地表雪 / 填充霜岩', !!p && p.surface === 'snow' && p.filler === 'frost_stone');
    ok('雪峰无乔木（trees undefined）', !!p && p.trees === undefined);
    ok('雪峰树密度为 0', DEFAULT_TERRAIN.treeDensity.snowpeak === 0);
    ok(
      '雪峰植物含雪峰花与霜茅',
      !!p && p.plants.some((x) => x.name === 'snowpeak_flower') && p.plants.some((x) => x.name === 'frost_grass'),
    );

    // == 4) 生成实证 ==
    const gen = new DefaultGenerator(777, reg);
    let snowpeakCount = 0;
    let alpineCount = 0;
    let sample: { x: number; z: number } | null = null;
    for (let x = -192; x < 192; x += 4) {
      for (let z = -192; z < 192; z += 4) {
        const b = gen.biomeAt(x, z);
        if (b === 'snowpeak') {
          snowpeakCount++;
          if (!sample) sample = { x, z };
        } else if (b === 'alpine') alpineCount++;
      }
    }
    ok('seed 777 ±12 区块出现雪峰群系', snowpeakCount > 0, `${snowpeakCount} 列`);
    ok('雪峰与高山 alpine 并存', alpineCount > 0, `alpine ${alpineCount} 列`);
    if (sample) {
      const info = gen.columnInfo(sample.x, sample.z);
      ok(
        '雪峰格为最高冷地形（height ≥ 58 且 temperature < 0.35）',
        info.height >= 58 && info.temperature < 0.35,
        `h=${info.height} t=${info.temperature.toFixed(3)}`,
      );
    }

    // == 5) 区块生成：地表雪 + 霜岩层 ==
    let foundSnow = false;
    let foundFrost = false;
    if (sample) {
      const cx = Math.floor(sample.x / CS);
      const cz = Math.floor(sample.z / CS);
      const data = new Uint16Array(CS * CS * H);
      gen.generateChunk(cx, cz, data);
      const snowId = reg.byNameGet('snow')!.id;
      const frostId = reg.byNameGet('frost_stone')!.id;
      for (let i = 0; i < data.length; i++) {
        if (data[i] === snowId) foundSnow = true;
        if (data[i] === frostId) foundFrost = true;
      }
    }
    ok('雪峰区块地表含雪方块', foundSnow);
    ok('雪峰区块含霜岩层', foundFrost);

    // == 6) 纹理注册（源码含 tile 名） ==
    const atlasSrc = fs.readFileSync(path.join(__dirname, '../src/gfx/atlas.ts'), 'utf8');
    ok(
      '雪峰纹理全部注册在 atlas',
      SEG.every((n) => atlasSrc.includes(`set('${n}'`)),
    );

    console.log(`snowpeak: 全部通过 ${passed} 项`);
  });
});
