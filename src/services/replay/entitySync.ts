/**
 * 实体帧编解码（v1.7.1-alpha.1「独乐不如众乐」PR-3）。
 *
 * 宿主是唯一权威：生成 / AI / 受伤 / 死亡掉落全在宿主结算，这里只负责把结果
 * 编成紧凑二进制帧；访客侧按帧镜像（渲染 + 插值），不本地推进任何 AI。
 *
 * 与位置帧共用同一套量化（`position.ts` 的 quantizeAxis/dequantizeAxis/encodeYaw/quantizeY）：
 * 生物和掉落物的坐标走同一坐标系，避免「看得见但走不齐」。
 *
 * 布局（body）：
 * ```
 * ENTITY_SPAWN:   kind:u8 | netIdLen:u8 | netId | typeLen:u8 | typeId | x:i16 | z:i16 | y:u8 | yaw:u8 | flags:u8
 * ENTITY_DESPAWN: kind:u8 | netIdLen:u8 | netId
 * ENTITY_MOVE:    count:u8 | 每条: netIdLen:u8 | netId | x:i16 | z:i16 | y:u8 | yaw:u8
 * ```
 * kind：0=生物、1=掉落物（typeId 对掉落物是 item/方块名）。flags bit0 = baby（仅生物）。
 * 稳定句柄 `netId` 由宿主分配，运行期 entity.id 不入网（确定性红线）。
 */

import { decodeYaw, dequantizeAxis, encodeYaw, quantizeAxis, quantizeY } from './position';
import { type DecodedMessage, encodeMessage, MESSAGE_TYPE } from './protocol';

export const ENTITY_KIND = {
  MOB: 0,
  DROP: 1,
} as const;

export interface EntityPos {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface EntitySpawnEvent {
  readonly kind: number;
  readonly netId: string;
  readonly typeId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly baby: boolean;
}

export interface EntityDespawnEvent {
  readonly kind: number;
  readonly netId: string;
}

export interface EntityMoveRecord {
  readonly netId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** 通用字符串字段：长度前缀 + utf8；超长返回 null（id 是主键，截断会串台） */
const writeString = (buf: Uint8Array, at: number, s: string): number | null => {
  const bytes = textEncoder.encode(s);
  if (bytes.length > 255) return null;
  buf[at] = bytes.length;
  buf.set(bytes, at + 1);
  return at + 1 + bytes.length;
};

const readString = (buf: Uint8Array, at: number): { s: string; next: number } | null => {
  if (at + 1 > buf.length) return null;
  const len = buf[at];
  if (len === 0 || at + 1 + len > buf.length) return null;
  try {
    return { s: textDecoder.decode(buf.subarray(at + 1, at + 1 + len)), next: at + 1 + len };
  } catch {
    return null;
  }
};

const writeI16 = (buf: Uint8Array, at: number, q: number): void => {
  buf[at] = q & 0xff;
  buf[at + 1] = (q >> 8) & 0xff;
};

const readI16 = (buf: Uint8Array, at: number): number => {
  const raw = buf[at] | (buf[at + 1] << 8);
  return raw >= 0x8000 ? raw - 0x10000 : raw;
};

/** 生成帧；netId / typeId 超长（>255B）时返回 null，调用方跳过 */
export function encodeEntitySpawn(
  kind: number,
  netId: string,
  typeId: string,
  pos: EntityPos,
  yaw: number,
  opts: { baby?: boolean } = {},
): Uint8Array | null {
  const idBytes = textEncoder.encode(netId);
  const typeBytes = textEncoder.encode(typeId);
  if (idBytes.length > 255 || typeBytes.length > 255) return null;
  const body = new Uint8Array(1 + 1 + idBytes.length + 1 + typeBytes.length + 2 + 2 + 1 + 1 + 1);
  let o = 0;
  body[o] = kind;
  o = writeString(body, o + 1, netId) ?? -1;
  if (o < 0) return null;
  o = writeString(body, o, typeId) ?? -1;
  if (o < 0) return null;
  writeI16(body, o, quantizeAxis(pos.x));
  writeI16(body, o + 2, quantizeAxis(pos.z));
  body[o + 4] = quantizeY(pos.y);
  body[o + 5] = encodeYaw(yaw);
  body[o + 6] = opts.baby ? 1 : 0;
  return encodeMessage(MESSAGE_TYPE.ENTITY_SPAWN, body);
}

export function decodeEntitySpawn(msg: DecodedMessage): EntitySpawnEvent | null {
  const body = msg.body;
  if (body.length < 4) return null;
  const kind = body[0];
  if (kind !== ENTITY_KIND.MOB && kind !== ENTITY_KIND.DROP) return null;
  let o = 1;
  const id = readString(body, o);
  if (!id) return null;
  o = id.next;
  const type = readString(body, o);
  if (!type) return null;
  o = type.next;
  // 数值部分固定 7 字节：不足或尾部多余都整帧拒绝（防错位渲染）
  if (o + 7 !== body.length) return null;
  return {
    kind,
    netId: id.s,
    typeId: type.s,
    x: dequantizeAxis(readI16(body, o)),
    z: dequantizeAxis(readI16(body, o + 2)),
    y: body[o + 4],
    yaw: decodeYaw(body[o + 5]),
    baby: body[o + 6] !== 0,
  };
}

export function encodeEntityDespawn(kind: number, netId: string): Uint8Array | null {
  // 长度前缀按 UTF-8 字节算：非 ASCII netId 的码元数小于字节数，用 netId.length
  // 分配会写越界并被 writeString 静默丢弃，整帧丢失败（审查 F5）
  const idBytes = textEncoder.encode(netId);
  if (idBytes.length === 0 || idBytes.length > 255) return null;
  const body = new Uint8Array(2 + idBytes.length);
  body[0] = kind;
  const next = writeString(body, 1, netId);
  if (next === null || next !== body.length) return null;
  return encodeMessage(MESSAGE_TYPE.ENTITY_DESPAWN, body);
}

export function decodeEntityDespawn(msg: DecodedMessage): EntityDespawnEvent | null {
  const body = msg.body;
  if (body.length < 2) return null;
  const kind = body[0];
  if (kind !== ENTITY_KIND.MOB && kind !== ENTITY_KIND.DROP) return null;
  const id = readString(body, 1);
  if (!id || id.next !== body.length) return null;
  return { kind, netId: id.s };
}

/** 批量位移帧；无记录返回 null */
export function encodeEntityMove(records: readonly EntityMoveRecord[]): Uint8Array | null {
  if (records.length === 0 || records.length > 255) return null;
  const parts: Uint8Array[] = [new Uint8Array([records.length])];
  for (const r of records) {
    const bytes = textEncoder.encode(r.netId);
    if (bytes.length === 0 || bytes.length > 255) continue;
    const rec = new Uint8Array(1 + bytes.length + 6);
    rec[0] = bytes.length;
    rec.set(bytes, 1);
    writeI16(rec, 1 + bytes.length, quantizeAxis(r.x));
    writeI16(rec, 3 + bytes.length, quantizeAxis(r.z));
    rec[5 + bytes.length] = quantizeY(r.y);
    rec[6 + bytes.length] = encodeYaw(r.yaw);
    parts.push(rec);
  }
  if (parts.length === 1) return null;
  let total = 0;
  for (const part of parts) total += part.length;
  const body = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    body.set(part, offset);
    offset += part.length;
  }
  return encodeMessage(MESSAGE_TYPE.ENTITY_MOVE, body);
}

export function decodeEntityMove(msg: DecodedMessage): EntityMoveRecord[] | null {
  const body = msg.body;
  if (body.length < 1) return null;
  const count = body[0];
  const out: EntityMoveRecord[] = [];
  let o = 1;
  for (let i = 0; i < count; i++) {
    const id = readString(body, o);
    if (!id) return null;
    o = id.next;
    if (o + 6 > body.length) return null;
    out.push({
      netId: id.s,
      x: dequantizeAxis(readI16(body, o)),
      z: dequantizeAxis(readI16(body, o + 2)),
      y: body[o + 4],
      yaw: decodeYaw(body[o + 5]),
    });
    o += 6;
  }
  if (o !== body.length) return null;
  return out;
}

/* ---------------------------------------------------------------------------- */

/** 会话层往渲染面转发的实体事件（三类同通道，按 kind 分派） */
export type EntityNetEvent =
  | { readonly kind: 'spawn'; readonly event: EntitySpawnEvent }
  | { readonly kind: 'despawn'; readonly event: EntityDespawnEvent }
  | { readonly kind: 'move'; readonly records: readonly EntityMoveRecord[] };

/** 生物侧只读投影：宿主 `Entity` 天然满足（多余字段不影响） */
export interface MobLike {
  readonly netId: string;
  readonly typeId: string;
  readonly pos: EntityPos;
  readonly yaw: number;
  readonly baby?: boolean;
}

/** 掉落物侧只读投影：宿主 `DroppedItem` 天然满足 */
export interface DropLike {
  readonly netId: string;
  readonly name: string;
  readonly pos: EntityPos;
}

interface Snapshot {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

const angleDelta = (a: number, b: number): number => {
  const twoPi = Math.PI * 2;
  return Math.abs(((((a - b) % twoPi) + twoPi * 1.5) % twoPi) - Math.PI);
};

/** 位移门限：低于它不发（实体走路本身平滑，宁可丢几帧也不刷屏） */
const MOVE_EPS_SQ = (1 / 32) ** 2;
const MOVE_ANGLE_EPS = 0.05;

/**
 * 宿主导出器：周期性把「变化的」生物与掉落物位置编成 ENTITY_MOVE 广播。
 * 生成 / 移除由装配处直接在既有钩子（onEntitySpawned / onEntityDespawned /
 * onItemSpawned / onItemRemoved）里调 encode* 发送，本类只管增量。
 */
export class HostEntityBroadcaster {
  private readonly send: (data: Uint8Array) => void;
  private readonly mobs: () => readonly MobLike[];
  private readonly drops: () => readonly DropLike[];
  private readonly snapshots = new Map<string, Snapshot>();
  private timer = 0;
  private intervalMs: number;

  constructor(
    send: (data: Uint8Array) => void,
    mobs: () => readonly MobLike[],
    drops: () => readonly DropLike[],
    intervalMs = 200,
  ) {
    this.send = send;
    this.mobs = mobs;
    this.drops = drops;
    this.intervalMs = intervalMs;
  }

  start(): void {
    if (this.timer !== 0 || this.intervalMs <= 0) return;
    this.timer = setInterval(() => this.tick(), this.intervalMs) as unknown as number;
  }

  stop(): void {
    if (this.timer === 0) return;
    clearInterval(this.timer as unknown as Parameters<typeof clearInterval>[0]);
    this.timer = 0;
  }

  /** 单次扫描（定时器驱动；测试可直接调） */
  tick(): void {
    const changed: EntityMoveRecord[] = [];
    const seen = new Set<string>();
    const consider = (netId: string, pos: EntityPos, yaw: number): void => {
      seen.add(netId);
      const prev = this.snapshots.get(netId);
      if (prev) {
        const dx = pos.x - prev.x;
        const dy = pos.y - prev.y;
        const dz = pos.z - prev.z;
        if (dx * dx + dy * dy + dz * dz <= MOVE_EPS_SQ && angleDelta(prev.yaw, yaw) <= MOVE_ANGLE_EPS) {
          return;
        }
      }
      this.snapshots.set(netId, { x: pos.x, y: pos.y, z: pos.z, yaw });
      changed.push({ netId, x: pos.x, y: pos.y, z: pos.z, yaw });
    };
    for (const m of this.mobs()) consider(m.netId, m.pos, m.yaw);
    for (const d of this.drops()) consider(d.netId, d.pos, 0);

    // 已消失的快照不再发（despawn 事件由钩子负责），顺手清掉防内存长尾
    for (const id of [...this.snapshots.keys()]) {
      if (!seen.has(id)) this.snapshots.delete(id);
    }

    const frame = encodeEntityMove(changed);
    if (frame) this.send(frame);
  }
}
