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

// ---------- v8 批量生成 / 移除（把 50ms 窗口内的事件合成一帧，省帧头与调用次数） ----------

const encodeOneSpawn = (body: Uint8Array, o: number, event: EntitySpawnEvent): number | null => {
  const idBytes = textEncoder.encode(event.netId);
  const typeBytes = textEncoder.encode(event.typeId);
  if (idBytes.length > 255 || typeBytes.length > 255) return null;
  body[o] = event.kind;
  o = writeString(body, o + 1, event.netId) ?? -1;
  if (o < 0) return null;
  o = writeString(body, o, event.typeId) ?? -1;
  if (o < 0) return null;
  writeI16(body, o, quantizeAxis(event.x));
  writeI16(body, o + 2, quantizeAxis(event.z));
  body[o + 4] = quantizeY(event.y);
  body[o + 5] = encodeYaw(event.yaw);
  body[o + 6] = event.baby ? 1 : 0;
  return o + 7;
};

export function encodeEntitySpawnBatch(events: readonly EntitySpawnEvent[]): Uint8Array | null {
  if (events.length === 0 || events.length > 255) return null;
  let need = 1;
  for (const e of events) need += 8 + Math.max(1, e.netId.length * 3) + Math.max(1, e.typeId.length * 3);
  const body = new Uint8Array(need);
  body[0] = events.length;
  let o = 1;
  for (const e of events) {
    const next = encodeOneSpawn(body, o, e);
    if (next === null) return null;
    o = next;
  }
  return encodeMessage(MESSAGE_TYPE.ENTITY_SPAWN_BATCH, o === 1 ? body.subarray(0, 0) : body.subarray(0, o));
}

export function decodeEntitySpawnBatch(msg: DecodedMessage): EntitySpawnEvent[] | null {
  const body = msg.body;
  if (body.length < 1) return null;
  const count = body[0];
  if (count === 0) return [];
  const out: EntitySpawnEvent[] = [];
  let o = 1;
  for (let i = 0; i < count; i++) {
    const kind = body[o];
    if (kind !== ENTITY_KIND.MOB && kind !== ENTITY_KIND.DROP) return null;
    o += 1;
    const id = readString(body, o);
    if (!id) return null;
    o = id.next;
    const type = readString(body, o);
    if (!type) return null;
    o = type.next;
    if (o + 7 > body.length) return null;
    out.push({
      kind,
      netId: id.s,
      typeId: type.s,
      x: dequantizeAxis(readI16(body, o)),
      z: dequantizeAxis(readI16(body, o + 2)),
      y: body[o + 4],
      yaw: decodeYaw(body[o + 5]),
      baby: body[o + 6] !== 0,
    });
    o += 7;
  }
  if (o !== body.length) return null;
  return out;
}

export function encodeEntityDespawnBatch(events: readonly EntityDespawnEvent[]): Uint8Array | null {
  if (events.length === 0 || events.length > 255) return null;
  let need = 1;
  for (const e of events) need += 1 + 1 + Math.max(1, e.netId.length * 3);
  const body = new Uint8Array(need);
  body[0] = events.length;
  let o = 1;
  for (const e of events) {
    body[o] = e.kind;
    const next = writeString(body, o + 1, e.netId);
    if (next === null) return null;
    o = next;
  }
  return encodeMessage(MESSAGE_TYPE.ENTITY_DESPAWN_BATCH, body.subarray(0, o));
}

export function decodeEntityDespawnBatch(msg: DecodedMessage): EntityDespawnEvent[] | null {
  const body = msg.body;
  if (body.length < 1) return null;
  const count = body[0];
  if (count === 0) return [];
  const out: EntityDespawnEvent[] = [];
  let o = 1;
  for (let i = 0; i < count; i++) {
    const kind = body[o];
    if (kind !== ENTITY_KIND.MOB && kind !== ENTITY_KIND.DROP) return null;
    o += 1;
    const id = readString(body, o);
    if (!id) return null;
    o = id.next;
    out.push({ kind, netId: id.s });
  }
  if (o !== body.length) return null;
  return out;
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

/**
 * 移动帧编码的复用缓冲：每 tick 只增长一次，不再逐条造临时数组 / 拼接数组。
 * body 最终仍由 `encodeMessage` 拷进新帧（scratch 下一 tick 会被覆盖）。
 */
let moveScratch = new Uint8Array(128);

const ensureScratch = (need: number): void => {
  if (moveScratch.length >= need) return;
  let cap = moveScratch.length;
  while (cap < need) cap *= 2;
  moveScratch = new Uint8Array(cap);
};

/** 批量位移帧；无有效记录返回 null */
export function encodeEntityMove(records: readonly EntityMoveRecord[]): Uint8Array | null {
  if (records.length === 0 || records.length > 255) return null;
  let need = 1;
  for (const r of records) need += 1 + Math.max(1, r.netId.length * 3) + 6;
  ensureScratch(need);
  let pos = 1;
  let writtenCount = 0;
  for (const r of records) {
    const written = textEncoder.encodeInto(r.netId, moveScratch.subarray(pos + 1)).written ?? 0;
    if (written === 0 || written > 255) continue;
    moveScratch[pos] = written;
    writeI16(moveScratch, pos + 1 + written, quantizeAxis(r.x));
    writeI16(moveScratch, pos + 3 + written, quantizeAxis(r.z));
    moveScratch[pos + 5 + written] = quantizeY(r.y);
    moveScratch[pos + 6 + written] = encodeYaw(r.yaw);
    pos += 1 + written + 6;
    writtenCount++;
  }
  if (writtenCount === 0) return null;
  moveScratch[0] = writtenCount;
  return encodeMessage(MESSAGE_TYPE.ENTITY_MOVE, moveScratch.subarray(0, pos));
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
  /** 本 tick 处理标记（避免每 tick 造 Set） */
  epoch: number;
}

/**
 * 广播器数据源：位置参数回调式遍历——连条目对象都不造（每 200ms × 全体实体）。
 * baby / name 仅为兼容 spawn 钩子语义，移动帧用不到。
 */
export interface BroadcasterSources {
  eachMob: (cb: (netId: string, typeId: string, pos: EntityPos, yaw: number) => void) => void;
  eachDrop: (cb: (netId: string, name: string, pos: EntityPos) => void) => void;
}

const angleDelta = (a: number, b: number): number => {
  const twoPi = Math.PI * 2;
  return Math.abs(((((a - b) % twoPi) + twoPi * 1.5) % twoPi) - Math.PI);
};

/** 默认兴趣半径（格）：超出该距离的实体 / 位置不再向该收件人发送。 */
export const DEFAULT_AOI_RADIUS = 64;

/**
 * 收件人兴趣点：只关心水平面距离（垂直方向随区块加载，不作为主判据）。
 * `x` / `z` 为 null 表示该成员位置未知——按「不裁剪」处理，避免新加入者
 * 在首次位置到达前漏掉位移帧。
 */
export interface AudiencePoint {
  readonly id: string;
  readonly x: number | null;
  readonly z: number | null;
}

export function isWithinAoi(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  radius: number = DEFAULT_AOI_RADIUS,
): boolean {
  if (!(radius >= 0)) return true;
  const dx = ax - bx;
  const dz = az - bz;
  return dx * dx + dz * dz <= radius * radius;
}

/** 位移门限：低于它不发（实体走路本身平滑，宁可丢几帧也不刷屏） */
const MOVE_EPS_SQ = (1 / 32) ** 2;
const MOVE_ANGLE_EPS = 0.05;

/**
 * 宿主导出器：周期性把「变化的」生物与掉落物位置编成 ENTITY_MOVE 广播。
 * 生成 / 移除由装配处直接在既有钩子（onEntitySpawned / onEntityDespawned /
 * onItemSpawned / onItemRemoved）里调 encode* 发送，本类只管增量。
 */
export class HostEntityBroadcaster {
  private readonly send: ((data: Uint8Array) => void) | undefined;
  private readonly sources: BroadcasterSources;
  private readonly snapshots = new Map<string, Snapshot>();
  /** 复用的变更缓冲：只有真正移动的条目才会产生新记录对象 */
  private readonly changed: EntityMoveRecord[] = [];
  private epoch = 0;
  private timer = 0;
  private intervalMs: number;

  constructor(send: ((data: Uint8Array) => void) | undefined, sources: BroadcasterSources, intervalMs = 200) {
    this.send = send;
    this.sources = sources;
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

  /** 单次扫描（定时器驱动；测试可直接调）。 */
  tick(): void {
    const records = this.collectChanged();
    if (records.length === 0) return;
    const frame = encodeEntityMove(records);
    if (frame) this.send?.(frame);
  }

  /**
   * 扫描并返回本 tick 的位移记录；快照去重 / 消失清理与 `tick()` 共用。
   * 返回的是内部复用缓冲：只能即刻读取，不要跨 tick 持有引用
   * （记录对象本身每次新建、不复用，但数组会被下一次扫描清空）。
   */
  collectChanged(): EntityMoveRecord[] {
    this.epoch++;
    const changed = this.changed;
    changed.length = 0;
    const consider = (netId: string, pos: EntityPos, yaw: number): void => {
      const prev = this.snapshots.get(netId);
      if (prev) {
        if (prev.epoch === this.epoch) return; // 本 tick 已处理过同一句柄
        const dx = pos.x - prev.x;
        const dy = pos.y - prev.y;
        const dz = pos.z - prev.z;
        if (dx * dx + dy * dy + dz * dz <= MOVE_EPS_SQ && angleDelta(prev.yaw, yaw) <= MOVE_ANGLE_EPS) {
          prev.epoch = this.epoch; // 没动：只更新“本 tick 见过”，不进帧
          return;
        }
      }
      this.snapshots.set(netId, { x: pos.x, y: pos.y, z: pos.z, yaw, epoch: this.epoch });
      changed.push({ netId, x: pos.x, y: pos.y, z: pos.z, yaw });
    };
    this.sources.eachMob((netId, _typeId, pos, yaw) => consider(netId, pos, yaw));
    this.sources.eachDrop((netId, _name, pos) => consider(netId, pos, 0));

    // 已消失的快照不再发（despawn 事件由钩子负责），顺手清掉防内存长尾
    for (const [id, snap] of this.snapshots) {
      if (snap.epoch !== this.epoch) this.snapshots.delete(id);
    }
    return changed;
  }

  /**
   * AOI 分发：同一批位移记录按收件人裁剪后分别编码、定向发送。
   * 单收件人走无 Map 快路径，但**同样要过 AOI**——否则单人房间会退化成全量广播。
   */
  tickTo(audiences: readonly AudiencePoint[], sendTo: (audienceId: string, data: Uint8Array) => void): void {
    // 无收件人时连扫描都不做：既省一次全表遍历，也避免把「本 tick 见过」
    // 提前写进快照，导致下一次有收件人时漏发首帧。
    if (audiences.length === 0) return;
    const records = this.collectChanged();
    if (records.length === 0) return;
    if (audiences.length === 1) {
      const audience = audiences[0];
      const ax = audience.x;
      const az = audience.z;
      const picked = ax === null || az === null ? records : records.filter((r) => isWithinAoi(r.x, r.z, ax, az));
      if (picked.length === 0) return;
      const frame = encodeEntityMove(picked);
      if (frame) sendTo(audience.id, frame);
      return;
    }
    const grouped = new Map<string, EntityMoveRecord[]>();
    for (const rec of records) {
      for (const audience of audiences) {
        // 位置未知的成员一律保留：宁可多发一帧，也不让刚进来的访客看到实体僵住
        if (audience.x === null || audience.z === null) {
          // fallthrough 到入组
        } else if (!isWithinAoi(rec.x, rec.z, audience.x, audience.z)) {
          continue;
        }
        let list = grouped.get(audience.id);
        if (!list) {
          list = [];
          grouped.set(audience.id, list);
        }
        list.push(rec);
      }
    }
    for (const [id, list] of grouped) {
      const frame = encodeEntityMove(list);
      if (frame) sendTo(id, frame);
    }
  }
}
