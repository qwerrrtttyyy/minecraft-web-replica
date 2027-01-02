/**
 * state_output v0：把 headless 世界状态序列化成可自由消费的快照。
 *
 * 设计口径（P0）：
 * - **逻辑档**：只输出逻辑态（方块差分 / 实体 / 玩家 / 历法 / 天气 / 生态统计），
 *   任何前端都能消费；渲染网格不在本期范围（前端可自建或用后续 L2 档）。
 * - **全量快照**：每 N 拍输出一次（P0 用 JSON）；增量帧（EDITS / ENTITY / STATE）
 *   与二进制协议留给 P1——编码层已就绪（replay/protocol、entitySync、editLog）。
 * - **确定性**：快照字段全部来自模拟态，不含时间戳 / 随机数，可直接做 A/B 对照。
 */

import type { RoomMember } from '../services/replay/protocol';
import type { GameHost } from './host';

export interface ServerSnapshot {
  version: 1;
  tick: number;
  seed: number;
  mode: string;
  time: {
    /** 世界时钟（秒，暂停也推进） */
    world: number;
    /** 游玩时间（秒，暂停不流失） */
    play: number;
    /** 0=午夜 0.25=日出 0.5=正午 0.75=日落 */
    dayTime: number;
    dayCount: number;
    daylight: number;
    season: { spring: number; summer: number; autumn: number; winter: number };
  };
  player: {
    x: number;
    y: number;
    z: number;
    yaw: number;
    pitch: number;
    fly: boolean;
    health: number;
    hunger: number;
    dead: boolean;
  };
  entities: {
    id: number;
    type: string;
    x: number;
    y: number;
    z: number;
    yaw: number;
    hp: number;
    maxHp: number;
  }[];
  weather: { form: string; kind: string; intensity: number; flash: number };
  world: {
    edits: number;
    generatedChunks: number;
    pendingDirty: number;
    radius: number;
  };
  botany: {
    tracked: number;
    charged: number;
    avgEnergy: number;
    soilAvg: number;
  };
}

/**
 * join 时的全量状态（CLI 服务端 FULL_SNAPSHOT 帧）：在逻辑档快照之上补
 * 存档级差分（palette + edits，供前端重建世界）与在线成员。
 */
export interface FullSnapshotPayload {
  version: 1;
  kind: 'full';
  seed: number;
  worldType: string;
  terrainMode: string;
  palette: string[];
  /** `[坐标, palette 索引]`，与存档差分同构 */
  edits: [string, number][];
  player: ServerSnapshot['player'];
  time: ServerSnapshot['time'];
  entities: { netId: string; kind: 'mob' | 'drop'; typeId: string; x: number; y: number; z: number; yaw: number }[];
  weather: ServerSnapshot['weather'];
  /**
   * v10：成员表带在线态与禁言标记（`connected` 缺省按在线处理，与浏览器宿主同口径）。
   */
  members: RoomMember[];
}

export function collectFullSnapshot(host: GameHost, members: readonly RoomMember[]): FullSnapshotPayload {
  const base = collectSnapshot(host, 0);
  const { palette, entries } = host.world.serializeEdits();
  return {
    version: 1,
    kind: 'full',
    seed: host.seed,
    worldType: host.worldType,
    terrainMode: host.terrainMode,
    palette,
    edits: entries,
    player: base.player,
    time: base.time,
    entities: host.entities.entities.map((e) => ({
      netId: e.netId,
      kind: 'mob' as const,
      typeId: e.type.id,
      x: round3(e.pos.x),
      y: round3(e.pos.y),
      z: round3(e.pos.z),
      yaw: round3(e.yaw),
    })),
    weather: base.weather,
    members: members.map((m) => ({ ...m })),
  };
}

export function collectSnapshot(host: GameHost, tick: number): ServerSnapshot {
  const { calendar, world, player, survival, entities, systems, chunks, session } = host;
  const atmo = systems.atmosphere.current;
  return {
    version: 1,
    tick,
    seed: host.seed,
    mode: session.mode,
    time: {
      world: round3(world.time),
      play: round3(world.playTime),
      dayTime: round4(calendar.dayTime),
      dayCount: calendar.dayCount,
      daylight: round3(calendar.daylight),
      season: {
        spring: round3(atmo.seasonMix.spring),
        summer: round3(atmo.seasonMix.summer),
        autumn: round3(atmo.seasonMix.autumn),
        winter: round3(atmo.seasonMix.winter),
      },
    },
    player: {
      x: round3(player.pos.x),
      y: round3(player.pos.y),
      z: round3(player.pos.z),
      yaw: round3(player.yaw),
      pitch: round3(player.pitch),
      fly: player.fly,
      health: survival.health,
      hunger: survival.hunger,
      dead: survival.dead,
    },
    entities: entities.entities.map((e) => ({
      id: e.id,
      type: e.type.id,
      x: round3(e.pos.x),
      y: round3(e.pos.y),
      z: round3(e.pos.z),
      yaw: round3(e.yaw),
      hp: e.hp,
      maxHp: e.maxHp,
    })),
    weather: {
      form: systems.weather.current.form,
      kind: systems.weather.current.kind,
      intensity: round3(systems.weather.current.intensity),
      flash: round3(systems.weather.current.flash),
    },
    world: {
      edits: world.edits.size,
      generatedChunks: world.chunks.size,
      pendingDirty: world.dirty.size,
      radius: chunks.radius,
    },
    botany: (() => {
      const s = systems.botany.stats(player.pos.x, player.pos.z);
      return {
        tracked: s.tracked,
        charged: s.charged,
        avgEnergy: round3(s.avgEnergy),
        soilAvg: round3(s.soilAvg),
      };
    })(),
  };
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}
