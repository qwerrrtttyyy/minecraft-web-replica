/**
 * 生物音效回归：音色表覆盖、距离衰减、叫声 / 受伤 / 死亡事件带坐标、无音频上下文时静默。
 *
 * 实体层只发事件（不带音频依赖），播放与距离衰减在组装根订阅；
 * 这里钉住「哪些生物会发声」「事件带坐标」「超出可闻距离静音」三条契约。
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { MOB_SOUND_RANGE, type MobSoundKind, type MobVoice, mobSoundVolume } from '../src/audio/mobVoice';
import { SoundEngine } from '../src/audio/sound';
import { EntityManager } from '../src/entity/entity';

const stubWorld = () => ({
  isSolidAt: () => false,
  getBlock: () => 0,
  surfaceHeight: () => 40,
  getSkyLight: () => 15,
  getBlockLight: () => 0,
  registry: { get: () => ({ name: 'air', liquid: false, solid: false }) },
});

function makeEvents() {
  const log: { type: string; payload: Record<string, unknown> }[] = [];
  return {
    log,
    events: {
      emit: (type: string, payload: unknown) => {
        log.push({ type, payload: payload as Record<string, unknown> });
      },
      on: () => () => {},
    },
  };
}

const ctx = (playerDead = true) => ({
  playerPos: { x: 0, y: 40, z: 0 },
  daylight: 1,
  playerDead,
  hurtPlayer: () => false,
});

const HOSTILE_IDS = ['zombie', 'skeleton', 'creeper', 'spider', 'scorpion', 'snow_leopard', 'golden_eagle'] as const;

describe('mobSoundVolume（距离衰减）', () => {
  it('0 格满音量，线性衰减，可闻距离处与超出为 0', () => {
    expect(mobSoundVolume(0)).toBe(1);
    expect(mobSoundVolume(MOB_SOUND_RANGE / 2)).toBeCloseTo(0.5);
    expect(mobSoundVolume(MOB_SOUND_RANGE)).toBe(0);
    expect(mobSoundVolume(MOB_SOUND_RANGE + 10)).toBe(0);
  });

  it('负距离按 0 处理，非法值为 0', () => {
    expect(mobSoundVolume(-5)).toBe(1);
    expect(mobSoundVolume(Number.NaN)).toBe(0);
    expect(mobSoundVolume(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe('音色表', () => {
  it('全部敌对生物都声明了音色；被动动物不发声', () => {
    const mobs = new EntityManager(stubWorld() as never, new THREE.Scene(), makeEvents().events as never, 1);
    for (const id of HOSTILE_IDS) {
      expect(mobs.getType(id)?.voice, `${id} 缺 voice`).toBeDefined();
    }
    expect(mobs.getType('pig')?.voice).toBeUndefined();
  });
});

describe('实体事件', () => {
  it('叫声：声明了音色的生物按计时发 entity:ambient，带坐标', () => {
    const { log, events } = makeEvents();
    const mobs = new EntityManager(stubWorld() as never, new THREE.Scene(), events as never, 1);
    const zombie = mobs.spawn('zombie', 1.5, 40, 2.5);
    expect(zombie).not.toBeNull();
    mobs.update(30, ctx() as never);
    const ambient = log.filter((e) => e.type === 'entity:ambient');
    expect(ambient.length).toBeGreaterThanOrEqual(1);
    expect(ambient[0].payload).toMatchObject({ type: 'zombie', x: 1.5, y: 40, z: 2.5 });
  });

  it('叫声：未声明音色的生物不发事件', () => {
    const { log, events } = makeEvents();
    const mobs = new EntityManager(stubWorld() as never, new THREE.Scene(), events as never, 1);
    mobs.spawn('pig', 1.5, 40, 2.5);
    mobs.update(30, ctx() as never);
    expect(log.filter((e) => e.type === 'entity:ambient')).toHaveLength(0);
  });

  it('受伤：entity:hurt 带坐标', () => {
    const { log, events } = makeEvents();
    const mobs = new EntityManager(stubWorld() as never, new THREE.Scene(), events as never, 1);
    const zombie = mobs.spawn('zombie', 1.5, 40, 2.5);
    zombie?.hurt(3, 0, 0);
    const hurt = log.find((e) => e.type === 'entity:hurt');
    expect(hurt?.payload).toMatchObject({ type: 'zombie', x: 1.5, y: 40, z: 2.5 });
    expect(hurt?.payload.hp).toBe((zombie?.maxHp ?? 0) - 3);
  });

  it('死亡：entity:dead 带坐标，实体离场', () => {
    const { log, events } = makeEvents();
    const mobs = new EntityManager(stubWorld() as never, new THREE.Scene(), events as never, 1);
    const zombie = mobs.spawn('zombie', 1.5, 40, 2.5);
    expect(zombie).not.toBeNull();
    if (zombie) zombie.hp = 0;
    mobs.update(1 / 60, ctx() as never);
    const dead = log.find((e) => e.type === 'entity:dead');
    // 死亡事件在实体 update 之后发出：y 受一帧重力影响，用近似断言
    expect(dead?.payload).toMatchObject({ type: 'zombie', x: 1.5, z: 2.5 });
    expect(dead?.payload.y).toBeCloseTo(40, 1);
    expect(mobs.entities).toHaveLength(0);
  });
});

describe('SoundEngine.mob', () => {
  it('未解锁音频时全部音色 / 时机静默 no-op，不抛错', () => {
    const sound = new SoundEngine();
    const voices: MobVoice[] = ['zombie', 'skeleton', 'creeper', 'spider', 'scorpion', 'beast', 'bird', 'generic'];
    const kinds: MobSoundKind[] = ['ambient', 'hurt', 'death'];
    for (const voice of voices) {
      for (const kind of kinds) {
        expect(() => sound.mob(kind, voice, 1)).not.toThrow();
        expect(() => sound.mob(kind, voice, 0)).not.toThrow();
      }
    }
  });
});
