/**
 * 联机消息协议（v1.6.0-beta.3 M2）。
 *
 * 分层：
 *  - **信封**（本文件）：`'M''P' | version:u8 | type:u8 | len:u32-le | body`。
 *    信封只负责分帧与版本识别，不含完整性校验——数据面（EDIT / SNAPSHOT）的 body
 *    本身是一帧 `netCodec` 编码，自带 CRC32；控制面帧极小且不重传也无所谓。
 *  - **数据面**（`src/wasm/netCodec.ts`）：编辑记录的 varint/zigzag/delta 压缩。
 *
 * 控制面 body 用 JSON（UTF-8）：这类消息一条会话只有个位数条，可读性与可调试性优先，
 * 不值得为它再设计一套二进制布局。等 M2b 接真实传输后若发现控制面成为热点再换。
 */

import type { BlockId, EditSource } from '../../core/types';
import { parseBlockKey } from '../../core/types';
import { decodeFrame, encodeFrame, frameMaxBytes } from '../../wasm/netCodec';
import type { NetEdit } from './editLog';

/**
 * 信封版本。v3：方块 id 从 8 位扩到 16 位，system 标志位从 bit8 上移到 bit16
 * （见 `editsToRecords` / `decodeEditsMessage`），旧版帧不再兼容。
 * v4：多访客「独乐不如众乐」——新增 MEMBERS / ROOM_CLOSED 控制帧，
 * POSITION / CLIENT_POSITION 位置帧（布局见 position.ts），
 * 以及 ENTITY_SPAWN / ENTITY_DESPAWN / ENTITY_MOVE 实体帧（布局见 entitySync.ts）。
 * v5：玩家级联机——新增 PLAYER_STATE 帧（生命 / 饥饿 / 护甲值，宿主持有各 peer 的权威表）。
 * 两端须同版本（旧版帧照旧被丢弃并计数）。
 */
export const PROTOCOL_VERSION = 5;
export const MESSAGE_TYPE = {
  HELLO: 1,
  WELCOME: 2,
  EDIT: 3,
  SNAPSHOT: 4,
  BYE: 5,
  /** 访客心跳：上报「我已应用到第几条」，宿主据此补发缺口（丢包修复） */
  PROGRESS: 6,
  /**
   * 访客提交的本地编辑：**不带 seq**（序号只能由宿主分配）。
   * 宿主收到后编序号、写进自己的世界并广播给所有人（含提交者）。
   */
  CLIENT_EDIT: 7,
  /** 房间成员快照（多访客；宿主广播当前在线名单） */
  MEMBERS: 8,
  /** 房间关闭（宿主主动关房，面向全房间，语义同 BYE） */
  ROOM_CLOSED: 9,
  /**
   * 位置广播（高频）：body 为 position.ts 的紧凑布局。
   * 宿主的本地采样与「转发访客上报」共用此帧型，id 字段区分来源。
   */
  POSITION: 10,
  /** 访客上报自己的位置（不带权威，宿主转译成 POSITION 广播） */
  CLIENT_POSITION: 11,
  /** 实体生成（宿主权威）：body 布局见 entitySync.ts；kind 区分生物 / 掉落物 */
  ENTITY_SPAWN: 12,
  /** 实体移除（宿主权威） */
  ENTITY_DESPAWN: 13,
  /** 实体批量位移增量（宿主权威，只发变化的） */
  ENTITY_MOVE: 14,
  /**
   * 玩家状态（v5）：body 为 JSON（布局见 `PlayerStateBody`）。
   * 双向：访客上报自己的生命 / 饥饿 / 护甲，宿主转发给其他端；
   * 宿主自己也以同一帧型广播本机状态。接收端按 `id` 归入 per-peer 状态表。
   */
  PLAYER_STATE: 15,
} as const;

const MAGIC_0 = 0x4d; /* 'M' */
const MAGIC_1 = 0x50; /* 'P' */
const HEADER_SIZE = 8;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface DecodedMessage {
  readonly type: number;
  readonly body: Uint8Array;
}

/** 组帧。`body` 为空时使用零长度 body。任何畸形输入由 `decodeMessage` 拒绝。 */
export function encodeMessage(type: number, body: Uint8Array = new Uint8Array(0)): Uint8Array {
  const out = new Uint8Array(HEADER_SIZE + body.length);
  out[0] = MAGIC_0;
  out[1] = MAGIC_1;
  out[2] = PROTOCOL_VERSION;
  out[3] = type & 0xff;
  out[4] = body.length & 0xff;
  out[5] = (body.length >>> 8) & 0xff;
  out[6] = (body.length >>> 16) & 0xff;
  out[7] = (body.length >>> 24) & 0xff;
  out.set(body, HEADER_SIZE);
  return out;
}

export function decodeMessage(data: Uint8Array): DecodedMessage | null {
  if (data.length < HEADER_SIZE) return null;
  if (data[0] !== MAGIC_0 || data[1] !== MAGIC_1) return null;
  if (data[2] !== PROTOCOL_VERSION) return null;
  const len = data[4] | (data[5] << 8) | (data[6] << 16) | (data[7] << 24);
  if (len < 0 || data.length !== HEADER_SIZE + len) return null;
  return { type: data[3], body: data.slice(HEADER_SIZE) };
}

/** 控制面 JSON 消息 */
export function encodeControl<T>(type: number, value: T): Uint8Array {
  return encodeMessage(type, encoder.encode(JSON.stringify(value)));
}

export function decodeControl<T>(msg: DecodedMessage): T | null {
  try {
    return JSON.parse(decoder.decode(msg.body)) as T;
  } catch {
    return null;
  }
}

/** 把编辑集编码成一条数据面消息（EDIT / SNAPSHOT 共用同一帧格式） */
export function encodeEditsMessage(type: number, edits: readonly NetEdit[]): Uint8Array {
  const records = editsToRecords(edits);
  const dst = new Uint8Array(frameMaxBytes(edits.length));
  const n = encodeFrame(dst, records, edits.length);
  return encodeMessage(type, dst.slice(0, n));
}

/** 解开数据面消息，还原成编辑集；非法帧返回 null */
export function decodeEditsMessage(msg: DecodedMessage): NetEdit[] | null {
  const view = decodeFrame(msg.body);
  if (!view) return null;
  const out: NetEdit[] = [];
  for (let i = 0; i + 4 < view.length; i += 5) {
    const k = `${view[i + 1]},${view[i + 2]},${view[i + 3]}`;
    out.push({
      seq: view[i],
      k,
      id: view[i + 4] & 0xffff,
      source: (view[i + 4] & 0x10000) !== 0 ? 'system' : 'persist',
    });
  }
  return out;
}

/** 待提交的本地编辑（访客侧）：seq 留空，由宿主统一编号 */
export interface PendingEdit {
  readonly k: string;
  readonly id: BlockId;
  readonly source: EditSource;
}

/** 编码一条 CLIENT_EDIT 消息（记录里 seq 恒为 0，仅用于复用同一套帧格式） */
export function encodePendingEditsMessage(type: number, edits: readonly PendingEdit[]): Uint8Array {
  const records = new Int32Array(edits.length * 5);
  for (let i = 0; i < edits.length; i++) {
    const xyz = parseBlockKey(edits[i].k) ?? [0, 0, 0];
    const o = i * 5;
    records[o] = 0; // seq 由宿主分配
    records[o + 1] = xyz[0];
    records[o + 2] = xyz[1];
    records[o + 3] = xyz[2];
    records[o + 4] = edits[i].id | (edits[i].source === 'system' ? 0x10000 : 0);
  }
  const dst = new Uint8Array(frameMaxBytes(edits.length));
  const n = encodeFrame(dst, records, edits.length);
  return encodeMessage(type, dst.slice(0, n));
}

/** `NetEdit[]` → netCodec 记录视图（stride 5：seq,x,y,z,idFlags） */
export function editsToRecords(edits: readonly NetEdit[]): Int32Array {
  const out = new Int32Array(edits.length * 5);
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i];
    const xyz = parseBlockKey(e.k) ?? [0, 0, 0];
    const o = i * 5;
    out[o] = e.seq;
    out[o + 1] = xyz[0];
    out[o + 2] = xyz[1];
    out[o + 3] = xyz[2];
    out[o + 4] = e.id | (e.source === 'system' ? 0x10000 : 0);
  }
  return out;
}

export const HELLO_BODY = (name: string): { name: string } => ({ name });
export const WELCOME_BODY = (hostSeq: number): { hostSeq: number } => ({ hostSeq });

/** 进度上报：`have` 是访客已回放到的最大 seq */
export const PROGRESS_BODY = (have: number): { have: number } => ({ have });

/** 房间成员（多访客）。id 为稳定对端标识（用于补发归属），name 仅用于展示。 */
export interface RoomMember {
  readonly id: string;
  readonly name: string;
}

/** 编码成员快照控制帧（body 为 JSON 成员数组）。 */
export function encodeMembersMessage(type: number, members: readonly RoomMember[]): Uint8Array {
  return encodeMessage(type, encoder.encode(JSON.stringify(members)));
}

/** 解出成员快照（输入为已拆封的信封）；坏 body / 结构不符返回 null。 */
export function decodeMembersMessage(msg: DecodedMessage): RoomMember[] | null {
  try {
    const parsed: unknown = JSON.parse(decoder.decode(msg.body));
    if (!Array.isArray(parsed)) return null;
    const members: RoomMember[] = [];
    for (const item of parsed) {
      if (
        !item ||
        typeof item !== 'object' ||
        typeof (item as RoomMember).id !== 'string' ||
        typeof (item as RoomMember).name !== 'string'
      ) {
        return null;
      }
      members.push({ id: (item as RoomMember).id, name: (item as RoomMember).name });
    }
    return members;
  } catch {
    return null;
  }
}

/**
 * 玩家状态帧载荷（v5）。数值一律取整，避免浮点漂移导致「变化检测」误判；
 * `armor` 由 core:armor 经 player:state-snapshot 管道贡献（无护甲插件时为 0）。
 */
export interface PlayerStateBody {
  /** 来源标识：宿主为 'host'，访客为本端信标（HostSession 用 `from` 兼作兜底） */
  readonly id: string;
  readonly hp: number;
  readonly food: number;
  readonly armor: number;
}

/** 编码一条 PLAYER_STATE 帧（JSON 控制面，低频小消息） */
export function encodePlayerStateMessage(type: number, body: PlayerStateBody): Uint8Array {
  return encodeControl(type, body);
}

/** 解出 PLAYER_STATE 载荷；结构不符返回 null（调用方丢弃该帧） */
export function decodePlayerState(msg: DecodedMessage): PlayerStateBody | null {
  const body = decodeControl<Partial<PlayerStateBody>>(msg);
  if (!body || typeof body.id !== 'string') return null;
  if (![body.hp, body.food, body.armor].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  return { id: body.id, hp: body.hp as number, food: body.food as number, armor: body.armor as number };
}

/** 仅供测试与自检：给定 id 列表构造持久编辑 */
export function persistEdits(entries: readonly (readonly [string, BlockId])[]): NetEdit[] {
  return entries.map(([k, id], i) => ({ seq: i + 1, k, id, source: 'persist' as EditSource }));
}
