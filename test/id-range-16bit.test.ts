/**
 * 16 位方块 id 端到端回归（Vitest，直吃 src TS）。
 * 运行：npx vitest run test/id-range-16bit.test.ts
 *
 * 背景：`Chunk.data` 换成 `Uint16Array` 后 id 上限是 65535，但联机编辑日志、
 * 会话提交、植物生态存档、整档校验四处仍按 8 位（≤255）过滤，id ≥ 256 的方块会被
 * **静默丢弃**。本文件守住这条链路的每一环：
 *   编辑日志回放 → 联机协议往返 → 存档 palette 往返 → 植物生态存档 / 整档校验
 *
 * 关键样本是注册表实际分配出来的 id=300（mod 分配器从 230 起，第 71 个正好跨过 255），
 * 不是硬编码的假 id——它同时证明分配器本身越过了 8 位边界。
 */
import { describe, expect, it } from 'vitest';
import { validateSave } from '../src/save/save';
import { EventService } from '../src/services/events/EventService';
import { EditLog, type NetEdit } from '../src/services/replay/editLog';
import { decodeEditsMessage, decodeMessage, encodeEditsMessage, MESSAGE_TYPE } from '../src/services/replay/protocol';
import { BlockRegistry, MAX_BLOCK_ID, registerBuiltinBlocks } from '../src/world/blocks';
import { Botany } from '../src/world/botany';
import { World } from '../src/world/world';

/** 目标 id：跨过 8 位边界，且落在 mod 分配器区间内 */
const HIGH_ID = 300;

function modBlock(name: string) {
  return {
    name,
    label: name,
    shape: 'cross' as const,
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 0,
    hardness: 0.2,
    sound: 'plant' as const,
    tiles: { top: 'short_grass', bottom: 'short_grass', side: 'short_grass' },
  };
}

/** 注册表：内置方块 + 足够多的 mod 方块，让分配器跨过 255 落到 300 */
function makeRegistry(): { reg: BlockRegistry; highName: string } {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  let high = 0;
  let highName = '';
  for (let i = 0; i < 200 && high !== HIGH_ID; i++) {
    const name = `my_mod:p${i}`;
    high = reg.register(modBlock(name)).id;
    highName = name;
  }
  if (high !== HIGH_ID) throw new Error(`分配器未落在 ${HIGH_ID}，实得 ${high}`);
  return { reg, highName };
}

function makeWorld(registry: BlockRegistry): World {
  const generator = {
    generateChunk() {},
    surfaceHeight() {
      return 32;
    },
  };
  return new World(registry, generator, new EventService());
}

describe('16 位 id：编辑日志 / 联机同步', () => {
  it('分配器分配出的 id=300 经 EditLog 回放后落到世界里（旧 8 位校验会丢弃）', () => {
    const { reg } = makeRegistry();
    const world = makeWorld(reg);
    const log = new EditLog();
    const edit: NetEdit = { seq: 1, k: '3,40,3', id: HIGH_ID, source: 'persist' };

    expect(log.applyRemote(world, [edit])).toBe(1);
    expect(world.getBlock(3, 40, 3)).toBe(HIGH_ID);
    expect(world.edits.get('3,40,3')).toBe(HIGH_ID);
  });

  it('上限外的 id 仍被丢弃（MAX_BLOCK_ID + 1 不落库）', () => {
    const { reg } = makeRegistry();
    const world = makeWorld(reg);
    const log = new EditLog();
    const edit = { seq: 1, k: '3,40,3', id: MAX_BLOCK_ID + 1, source: 'persist' } as NetEdit;

    expect(log.applyRemote(world, [edit])).toBe(0);
    expect(world.getBlock(3, 40, 3)).toBe(0);
  });

  it('联机帧往返保留 id=300 / 65535 与 system 标志（bit16 不与高 id 重叠）', () => {
    const edits: NetEdit[] = [
      { seq: 1, k: '1,2,3', id: HIGH_ID, source: 'persist' },
      { seq: 2, k: '4,5,6', id: MAX_BLOCK_ID, source: 'system' },
    ];
    const msg = encodeEditsMessage(MESSAGE_TYPE.EDIT, edits);
    const decoded = decodeEditsMessage(decodeMessage(msg)!);
    expect(decoded).not.toBeNull();
    expect(decoded!.map((e) => [e.id, e.source])).toEqual([
      [HIGH_ID, 'persist'],
      [MAX_BLOCK_ID, 'system'],
    ]);
  });
});

describe('16 位 id：存档往返', () => {
  it('id=300 的方块经 palette 序列化 → 两阶段解析后原样读回', () => {
    const { reg, highName } = makeRegistry();
    const src = makeWorld(reg);
    src.setBlock(7, 40, 7, HIGH_ID, true);

    const { palette, entries } = src.serializeEdits();
    // 存档只记名字（数字 id 可跨版本重排），名字必须解析回同一个 id
    expect(palette).toContain(highName);
    expect(entries).toEqual([['7,40,7', palette.indexOf(highName)]]);

    const dst = makeWorld(reg);
    dst.stageEdits(palette, entries);
    expect(dst.commitStagedEdits()).toEqual({ resolved: 1, unresolved: 0 });
    // 差分是在区块生成时落到 chunk.data 的，必须先生成再读
    dst.ensureChunk(0, 0);
    expect(dst.getBlock(7, 40, 7)).toBe(HIGH_ID);
  });

  it('含 id=300 植物的整档通过 validateSave（旧 1..255 校验会判坏档）', () => {
    const { reg, highName } = makeRegistry();
    const world = makeWorld(reg);
    world.setBlock(5, 21, 5, HIGH_ID, true);
    const botany = new Botany(world, reg, 20261205, new EventService());
    botany.registerTrait(highName, { metabolism: 'solar', bloom: 60, growthCost: 20, shareRadius: 0, sharePower: 0 });
    botany.setEnergy(5, 21, 5, 77);

    const ecology = botany.serializeEcology();
    expect(ecology.plants).toEqual([[5, 21, 5, HIGH_ID, 77, 0]]);

    const save = {
      version: 3,
      palette: [],
      seed: 20261205,
      mode: 'survival',
      edits: [],
      player: { x: 8, y: 21, z: 8, yaw: 0, pitch: 0, fly: false },
      survival: { health: 20, hunger: 20, breath: 15, inventory: [], spawn: { x: 8, y: 21, z: 8 } },
      dayTime: 0.32,
      hotbar: Array.from({ length: 9 }, () => null),
      slot: 0,
      settings: { sound: true, renderDistance: 5, sensitivity: 1, fov: 72 },
      botany: ecology,
      savedAt: 1700000000000,
    };
    expect(validateSave(save)).toBe(true);
  });

  it('植物生态存档：id=300 的能量在 restoreEcology 后保留（旧 8 位过滤会跳过该条）', () => {
    const { reg, highName } = makeRegistry();
    const src = makeWorld(reg);
    src.setBlock(5, 21, 5, HIGH_ID, true);
    const b1 = new Botany(src, reg, 20261205, new EventService());
    b1.registerTrait(highName, { metabolism: 'solar', bloom: 60, growthCost: 20, shareRadius: 0, sharePower: 0 });
    b1.setEnergy(5, 21, 5, 77);
    const saved = b1.serializeEcology();
    expect(saved.plants[0]?.[3]).toBe(HIGH_ID);

    const dst = makeWorld(reg);
    dst.setBlock(5, 21, 5, HIGH_ID, true);
    const b2 = new Botany(dst, reg, 20261205, new EventService());
    b2.registerTrait(highName, { metabolism: 'solar', bloom: 60, growthCost: 20, shareRadius: 0, sharePower: 0 });

    expect(b2.restoreEcology(saved)).toBe(1);
    expect(b2.energyAt(5, 21, 5)).toBe(77);
    // 再序列化一次：恢复后的状态仍能完整写出（不是「恢复即丢」）
    expect(b2.serializeEcology().plants).toEqual([[5, 21, 5, HIGH_ID, 77, 0]]);
  });
});
