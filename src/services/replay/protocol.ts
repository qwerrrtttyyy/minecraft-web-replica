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
import type { WorldDescriptor } from '../../world/planet';
import type { DamageKind } from '../plugins/extensions';
import type { NetEdit } from './editLog';

/**
 * 信封版本。v3：方块 id 从 8 位扩到 16 位，system 标志位从 bit8 上移到 bit16
 * （见 `editsToRecords` / `decodeEditsMessage`），旧版帧不再兼容。
 * v4：多访客「独乐不如众乐」——新增 MEMBERS / ROOM_CLOSED 控制帧，
 * POSITION / CLIENT_POSITION 位置帧（布局见 position.ts），
 * 以及 ENTITY_SPAWN / ENTITY_DESPAWN / ENTITY_MOVE 实体帧（布局见 entitySync.ts）。
 * v5：玩家级联机——新增 PLAYER_STATE 帧（生命 / 饥饿 / 护甲值，宿主持有各 peer 的权威表）。
 * v6：战斗与实体交互——新增 ATTACK_INTENT / DAMAGE / ENTITY_HURT / PLAYER_DEATH，
 * 近战结算统一由宿主仲裁后广播。
 * v7：延迟测量——PING / PONG 带 nonce 对时，宿主据此得到每个 peer 的 RTT。
 * v8：实体生成 / 移除批量帧——把一个刷新窗口内的事件合成一帧，省帧头与调用次数。
 * v9：房间权限——KICK 帧（宿主 → 目标访客），被踢方自行退出并给出原因。
 * v10：联机体系升级——会话续传（RESUME / RESUME_OK）、房间聊天（CHAT）与成员在线态
 * （MEMBERS 成员项可带 connected），宿主保留断线座位一个宽限期并支持按水位续传。
 * 两端须同版本（旧版帧照旧被丢弃并计数）。
 */
export const PROTOCOL_VERSION = 10;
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
  /**
   * 攻击意图（v6）：访客 → 宿主。宿主据此在本地执行一次权威近战结算
   * （找目标实体 / 算伤害），结果经 ENTITY_HURT / DAMAGE 广播。
   */
  ATTACK_INTENT: 16,
  /** 伤害结算（v6）：宿主 → 全员。target 为玩家标识（'host' 或访客信标） */
  DAMAGE: 17,
  /** 实体受伤（v6）：宿主 → 全员。netId + 实际伤害 + 来源 + 是否致死 */
  ENTITY_HURT: 18,
  /** 玩家死亡（v6）：宿主 → 全员。携带位置与 keepInventory，两端共用本地重生流程 */
  PLAYER_DEATH: 19,
  /**
   * 拾取意图（v6）：访客 → 宿主（dropNetId）。宿主复核距离与存在性后移除并广播
   * PICKUP_GRANTED；拾取者收到后把物品加进自己的背包。
   */
  PICKUP_INTENT: 20,
  /** 拾取结算（v6）：宿主 → 全员。by 为拾取者标识，只有本人入包 */
  PICKUP_GRANTED: 21,
  /**
   * 死亡宣告（v6）：访客 → 宿主（无 body）。访客的死亡是本地发生的（饥饿 / 远端伤害就地落账），
   * 但「谁死了」必须由宿主权威广播，其他端才看得到；宿主回播时携带位置与 keepInventory。
   */
  PLAYER_DEATH_NOTICE: 22,
  /**
   * 时延探测（v7）：双向皆可发起，body 为 JSON `{ nonce }`；收到方用 PONG 原样回 nonce。
   */
  PING: 23,
  /** 时延应答（v7）：原样带回请求方的 nonce */
  PONG: 24,
  /** 批量生成（v8）：若干 EntitySpawnEvent 记录；配合即时性较弱的刷怪 / 掉落潮 */
  ENTITY_SPAWN_BATCH: 25,
  /** 批量移除（v8）：若干 {kind, netId} 记录 */
  ENTITY_DESPAWN_BATCH: 26,
  /** 踢出房间（v9）：宿主 → 单个访客；body 为 JSON `{reason}`，被踢方自退 */
  KICK: 27,
  /**
   * CLI 服务端（v9 类型表扩展，headless）：前端 → 服务端的命令帧。
   * body 为 JSON `CommandBody`（输入注入 / 管理），见下方定义。
   */
  COMMAND: 28,
  /**
   * CLI 服务端：全量状态快照（join 时单播）。body 为 JSON（seed / palette+edits / 实体表 /
   * 玩家 / 历法 / 天气…）。不复用 SNAPSHOT(4)——该号历史上是「编辑集」语义（见 encodeEditsMessage）。
   */
  FULL_SNAPSHOT: 29,
  /** CLI 服务端：低频运行状态（历法 / 天气 / 玩家 / 生态统计），body 为 JSON，节流广播 */
  STATE: 30,
  /**
   * 房间聊天（v10）：双向。访客 → 宿主提交文本，宿主按权威身份（成员表 id / name）
   * 重写并广播全房间；宿主自己的消息直接广播。body 为 JSON `ChatBody`。
   */
  CHAT: 31,
  /**
   * 会话续传请求（v10）：访客 → 宿主。断线重连后携带稳定 clientId 与已应用水位 `have`，
   * 宿主保留座位时直接续上并补发缺口；座位已过期则按新成员接入但仍从 have 补发。
   */
  RESUME: 32,
  /** 会话续传应答（v10）：宿主 → 访客。body 为 JSON `ResumeOkBody` */
  RESUME_OK: 33,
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

/** 握手时交换的世界身份；旧版本对端会省略整个字段。 */
export interface WorldIdentity {
  seed: number;
  type: WorldDescriptor['type'];
  size?: number;
}

export const HELLO_BODY = (
  name: string,
  world?: WorldIdentity,
  clientId?: string,
): { name: string; world?: WorldIdentity; clientId?: string } => ({
  name,
  ...(world ? { world } : {}),
  ...(clientId ? { clientId } : {}),
});
export const WELCOME_BODY = (hostSeq: number, world?: WorldIdentity): { hostSeq: number; world?: WorldIdentity } =>
  world ? { hostSeq, world } : { hostSeq };

/** 进度上报：`have` 是访客已回放到的最大 seq */
export const PROGRESS_BODY = (have: number): { have: number } => ({ have });

/** 房间成员（多访客）。id 为稳定对端标识（用于补发归属），name 仅用于展示。 */
export interface RoomMember {
  readonly id: string;
  readonly name: string;
  /**
   * v10：座位是否在线。断线保留座位的宽限期内为 false（重连中）；
   * 旧对端不发送该字段，解码后缺省（按在线处理）。
   */
  readonly connected?: boolean;
  /** v10：房主禁言标记；缺省（未禁言）时不发送 */
  readonly muted?: boolean;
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
      const connected = (item as RoomMember).connected;
      const muted = (item as RoomMember).muted;
      members.push({
        id: (item as RoomMember).id,
        name: (item as RoomMember).name,
        ...(typeof connected === 'boolean' ? { connected } : {}),
        ...(typeof muted === 'boolean' ? { muted } : {}),
      });
    }
    return members;
  } catch {
    return null;
  }
}

// ---------- v6 战斗帧 ----------

/**
 * 攻击意图（ATTACK_INTENT）：访客上报「我对准谁挥了一次手」。
 * 宿主只信 target 与 charge/tool，距离与冷却由宿主复核（防止远距挂死）。
 */
export interface AttackIntentBody {
  readonly targetKind: 'player' | 'mob';
  /** 玩家 peerId 或实体 netId */
  readonly targetId: string;
  readonly yaw: number;
  readonly pitch: number;
  /** 蓄力完成度 0..1（决定伤害缩放与暴击判定输入） */
  readonly charge: number;
  readonly toolId: string | null;
}

/** 伤害结算（DAMAGE）：一切玩家受到的伤害都由宿主算出后经此帧广播 */
export interface DamageBody {
  /** 受害者：'host' 或访客信标 */
  readonly target: string;
  readonly amount: number;
  readonly kind: DamageKind;
  readonly source: string;
}

/** 实体受伤（ENTITY_HURT）：生物 / 掉落物等实体的受击表现与死亡判定 */
export interface EntityHurtBody {
  readonly netId: string;
  readonly amount: number;
  readonly kind: DamageKind;
  readonly source: string;
  readonly fatal: boolean;
}

/** 玩家死亡（PLAYER_DEATH）：位置用于死亡播报与观战落点，keepInventory 两端一致 */
export interface PlayerDeathBody {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly keepInventory: boolean;
}

function encodeJson<T>(type: number, value: T): Uint8Array {
  return encodeMessage(type, new TextEncoder().encode(JSON.stringify(value)));
}

function decodeJson<T>(msg: DecodedMessage): Partial<T> | null {
  try {
    return JSON.parse(decoder.decode(msg.body)) as Partial<T>;
  } catch {
    return null;
  }
}

const isFiniteNumber = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

export const encodeAttackIntentMessage = (type: number, body: AttackIntentBody): Uint8Array => encodeJson(type, body);

export function decodeAttackIntent(msg: DecodedMessage): AttackIntentBody | null {
  const b = decodeJson<AttackIntentBody>(msg);
  if (!b || (b.targetKind !== 'player' && b.targetKind !== 'mob')) return null;
  if (typeof b.targetId !== 'string' || !isFiniteNumber(b.yaw) || !isFiniteNumber(b.pitch)) return null;
  if (!isFiniteNumber(b.charge) || (b.toolId !== null && typeof b.toolId !== 'string')) return null;
  return {
    targetKind: b.targetKind,
    targetId: b.targetId as string,
    yaw: b.yaw,
    pitch: b.pitch,
    charge: b.charge,
    toolId: b.toolId ?? null,
  };
}

export const encodeDamageMessage = (type: number, body: DamageBody): Uint8Array => encodeJson(type, body);

export function decodeDamage(msg: DecodedMessage): DamageBody | null {
  const b = decodeJson<DamageBody>(msg);
  if (!b || typeof b.target !== 'string' || !isFiniteNumber(b.amount)) return null;
  return { target: b.target, amount: b.amount, kind: b.kind ?? 'other', source: b.source ?? '未知' };
}

export const encodeEntityHurtMessage = (type: number, body: EntityHurtBody): Uint8Array => encodeJson(type, body);

export function decodeEntityHurt(msg: DecodedMessage): EntityHurtBody | null {
  const b = decodeJson<EntityHurtBody>(msg);
  if (!b || typeof b.netId !== 'string' || !isFiniteNumber(b.amount)) return null;
  return {
    netId: b.netId,
    amount: b.amount,
    kind: b.kind ?? 'other',
    source: b.source ?? '未知',
    fatal: !!b.fatal,
  };
}

export const encodePlayerDeathMessage = (type: number, body: PlayerDeathBody): Uint8Array => encodeJson(type, body);

export function decodePlayerDeath(msg: DecodedMessage): PlayerDeathBody | null {
  const b = decodeJson<PlayerDeathBody>(msg);
  if (!b || typeof b.id !== 'string') return null;
  if (![b.x, b.y, b.z].every(isFiniteNumber) || typeof b.keepInventory !== 'boolean') return null;
  return {
    id: b.id,
    x: b.x as number,
    y: b.y as number,
    z: b.z as number,
    keepInventory: b.keepInventory,
  };
}

/** 拾取意图（PICKUP_INTENT）：只带稳定句柄，距离与归属由宿主复核 */
export interface PickupIntentBody {
  readonly dropNetId: string;
}

/** 拾取结算（PICKUP_GRANTED）：name / count 让拾取者直接入包，无需查表 */
export interface PickupGrantedBody {
  readonly dropNetId: string;
  readonly name: string;
  readonly count: number;
  readonly by: string;
}

export const encodePickupIntentMessage = (type: number, body: PickupIntentBody): Uint8Array => encodeJson(type, body);

export function decodePickupIntent(msg: DecodedMessage): PickupIntentBody | null {
  const b = decodeJson<PickupIntentBody>(msg);
  return b && typeof b.dropNetId === 'string' ? { dropNetId: b.dropNetId } : null;
}

export const encodePickupGrantedMessage = (type: number, body: PickupGrantedBody): Uint8Array => encodeJson(type, body);

export function decodePickupGranted(msg: DecodedMessage): PickupGrantedBody | null {
  const b = decodeJson<PickupGrantedBody>(msg);
  if (!b || typeof b.dropNetId !== 'string' || typeof b.name !== 'string' || typeof b.by !== 'string') {
    return null;
  }
  if (typeof b.count !== 'number' || !Number.isInteger(b.count) || b.count <= 0) return null;
  return { dropNetId: b.dropNetId, name: b.name, count: b.count, by: b.by };
}

/** 踢出原因（KICK）：控制面文案，便于本地化与日志 */
export interface KickBody {
  readonly reason: string;
}

export const encodeKickMessage = (type: number, body: KickBody): Uint8Array => encodeJson(type, body);

export function decodeKick(msg: DecodedMessage): KickBody | null {
  const b = decodeJson<KickBody>(msg);
  if (!b || typeof b.reason !== 'string') return null;
  return { reason: b.reason };
}

/** 时延探测载荷（v7） */
export interface PingBody {
  readonly nonce: number;
}

export const encodePingMessage = (type: number, body: PingBody): Uint8Array => encodeJson(type, body);

export function decodePing(msg: DecodedMessage): PingBody | null {
  const b = decodeJson<PingBody>(msg);
  if (!b || typeof b.nonce !== 'number' || !Number.isInteger(b.nonce)) return null;
  return { nonce: b.nonce };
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

// ---------- v10 会话续传与房间聊天 ----------

/** 聊天文本上限（字符，按 UTF-16 码元计；超出截断而非拒绝） */
export const CHAT_MAX_LENGTH = 200;
/** 聊天昵称上限 */
export const CHAT_NAME_MAX = 32;
/** 聊天消息标识上限（用于本地乐观回显去重） */
export const CHAT_MID_MAX = 64;

/**
 * 清洗聊天文本：去掉控制字符（保留普通空格），折叠连续空白并裁剪到上限。
 * 不引入任何随机量；空白文本返回空串（调用方视为无效消息丢弃）。
 */
export function sanitizeChatText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // 去掉 C0 / DEL 控制字符（含换行，聊天保持单行）
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    out += code < 0x20 || code === 0x7f ? ' ' : raw[i];
  }
  out = out.replace(/\s+/g, ' ').trim();
  return out.length > CHAT_MAX_LENGTH ? out.slice(0, CHAT_MAX_LENGTH) : out;
}

/** 房间聊天消息（v10）：id / name 由宿主按成员表权威改写，mid 仅用于回显去重 */
export interface ChatBody {
  readonly id: string;
  readonly name: string;
  readonly text: string;
  readonly mid?: string;
}

export const encodeChatMessage = (type: number, body: ChatBody): Uint8Array => encodeJson(type, body);

export function decodeChat(msg: DecodedMessage): ChatBody | null {
  const b = decodeJson<Partial<ChatBody>>(msg);
  if (!b || typeof b.id !== 'string' || typeof b.name !== 'string') return null;
  const text = sanitizeChatText(b.text);
  if (!text) return null;
  const name = sanitizeChatText(b.name).slice(0, CHAT_NAME_MAX) || '未知';
  const mid = typeof b.mid === 'string' && b.mid.length > 0 && b.mid.length <= CHAT_MID_MAX ? b.mid : undefined;
  return { id: b.id, name, text, ...(mid ? { mid } : {}) };
}

/** 会话续传请求（v10）：clientId 稳定标识同一访客，have 为已应用水位 */
export interface ResumeBody {
  readonly clientId: string;
  readonly name: string;
  readonly have: number;
  readonly world?: unknown;
}

export const encodeResumeMessage = (type: number, body: ResumeBody): Uint8Array => encodeControl(type, body);

export function decodeResume(msg: DecodedMessage): ResumeBody | null {
  const b = decodeJson<Partial<ResumeBody>>(msg);
  if (!b || typeof b.clientId !== 'string' || b.clientId.length === 0 || b.clientId.length > 128) return null;
  if (typeof b.name !== 'string') return null;
  if (typeof b.have !== 'number' || !Number.isInteger(b.have) || b.have < 0) return null;
  return {
    clientId: b.clientId,
    name: b.name,
    have: b.have,
    ...(b.world !== undefined ? { world: b.world } : {}),
  };
}

/** 会话续传应答（v10）：resumed=true 表示沿用宽限期内的旧座位 */
export interface ResumeOkBody {
  readonly hostSeq: number;
  readonly resumed: boolean;
  readonly peerId: string;
  readonly world?: unknown;
}

export const encodeResumeOkMessage = (type: number, body: ResumeOkBody): Uint8Array => encodeControl(type, body);

export function decodeResumeOk(msg: DecodedMessage): ResumeOkBody | null {
  const b = decodeJson<Partial<ResumeOkBody>>(msg);
  if (!b || typeof b.hostSeq !== 'number' || !Number.isFinite(b.hostSeq)) return null;
  if (typeof b.resumed !== 'boolean' || typeof b.peerId !== 'string') return null;
  return {
    hostSeq: b.hostSeq,
    resumed: b.resumed,
    peerId: b.peerId,
    ...(b.world !== undefined ? { world: b.world } : {}),
  };
}

// ---------- CLI 服务端命令帧（v9 类型表扩展） ----------

/** 输入边沿的线格式（与 `input/input.ts` 的 InputEdge 同构，避免协议层反向依赖 DOM 输入模块） */
export interface CommandEdge {
  readonly type: string;
  readonly source?: string;
  readonly value?: number;
  readonly absolute?: boolean;
}

export interface CommandKeyBody {
  readonly kind: 'input.key';
  readonly code: string;
  readonly down: boolean;
}

export interface CommandLookBody {
  readonly kind: 'input.look';
  readonly dx: number;
  readonly dy: number;
}

export interface CommandEdgeBody {
  readonly kind: 'input.edge';
  readonly edge: CommandEdge;
}

export interface CommandTouchBody {
  readonly kind: 'input.touch';
  readonly opts: { jump?: boolean; sneak?: boolean; break?: boolean; place?: boolean; block?: boolean };
}

/** 连通性探测：服务端收到后回 PONG（复用 v7 的 PONG 语义，nonce 原样带回） */
export interface CommandPingBody {
  readonly kind: 'ping';
  readonly nonce: number;
}

export type CommandBody = CommandKeyBody | CommandLookBody | CommandEdgeBody | CommandTouchBody | CommandPingBody;

export const encodeCommandMessage = (type: number, body: CommandBody): Uint8Array => encodeJson(type, body);

export function decodeCommand(msg: DecodedMessage): CommandBody | null {
  const b = decodeJson<Record<string, unknown>>(msg);
  if (!b || typeof b.kind !== 'string') return null;
  switch (b.kind) {
    case 'input.key':
      if (typeof b.code !== 'string' || typeof b.down !== 'boolean') return null;
      return { kind: 'input.key', code: b.code, down: b.down };
    case 'input.look':
      if (![b.dx, b.dy].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
      return { kind: 'input.look', dx: b.dx as number, dy: b.dy as number };
    case 'input.edge': {
      const e = b.edge as Record<string, unknown> | undefined;
      if (!e || typeof e.type !== 'string') return null;
      if (e.source !== undefined && typeof e.source !== 'string') return null;
      if (e.value !== undefined && (typeof e.value !== 'number' || !Number.isFinite(e.value))) return null;
      if (e.absolute !== undefined && typeof e.absolute !== 'boolean') return null;
      const edge: CommandEdge = {
        type: e.type,
        ...(typeof e.source === 'string' ? { source: e.source } : {}),
        ...(typeof e.value === 'number' ? { value: e.value } : {}),
        ...(typeof e.absolute === 'boolean' ? { absolute: e.absolute } : {}),
      };
      return { kind: 'input.edge', edge };
    }
    case 'input.touch': {
      const o = b.opts as Record<string, unknown> | undefined;
      if (!o) return null;
      for (const key of ['jump', 'sneak', 'break', 'place', 'block'] as const) {
        if (o[key] !== undefined && typeof o[key] !== 'boolean') return null;
      }
      const opts: CommandTouchBody['opts'] = {};
      for (const key of ['jump', 'sneak', 'break', 'place', 'block'] as const) {
        if (typeof o[key] === 'boolean') opts[key] = o[key] as boolean;
      }
      return { kind: 'input.touch', opts };
    }
    case 'ping':
      if (typeof b.nonce !== 'number' || !Number.isInteger(b.nonce)) return null;
      return { kind: 'ping', nonce: b.nonce };
    default:
      return null;
  }
}

/** 仅供测试与自检：给定 id 列表构造持久编辑 */
export function persistEdits(entries: readonly (readonly [string, BlockId])[]): NetEdit[] {
  return entries.map(([k, id], i) => ({ seq: i + 1, k, id, source: 'persist' as EditSource }));
}
