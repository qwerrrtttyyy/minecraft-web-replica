/**
 * 玩家位置帧（v1.7.1-alpha.1「独乐不如众乐」PR-2）。
 *
 * 定位是**高频、低价值**数据：15Hz 一人一条，丢了下一帧就补上，因此
 *  - 独立成帧，不进编辑史、不做重传、不参与 seq 编号；
 *  - 二进制紧凑布局（不走控制面 JSON）：一人约 13~35B，8 人房间一帧 < 300B；
 *  - 坐标定点量化：x/z 以 1/16 格为单位的 i16，y 为格数 u8，角度各 1 字节。
 *
 * 布局（body，无前导 count 之外的对齐填充）：
 * ```
 * count:u8
 * 每条: idLen:u8 | id:utf8 | x:i16 | z:i16 | y:u8 | yaw:u8 | pitch:u8 | flags:u8
 * ```
 * flags bit0 = moving。id 是对端稳定标识（peerId / 默认通道键），**不用运行期
 * entity.id**——那是宿主侧对象主键，网络层不可见也不稳定（确定性红线）。
 *
 * 精度取舍：x/z 量化到 6.25cm、y 整数格、偏航约 1.4°。配合渲染侧插值，
 * 走路观感足够；若日后做精细动作同步（跳跃时序、命中点）再扩字段。
 */
import { type DecodedMessage, encodeMessage } from './protocol';

/** 位置量化参数：x/z 每格 16 份，覆盖 ±32767/16 ≈ ±524k 格（超出按边界饱和） */
const POS_SCALE = 16;

/** 小端读回有符号 i16（编码侧写的是补码低/高字节） */
const readI16 = (buf: Uint8Array, at: number): number => {
  const raw = buf[at] | (buf[at + 1] << 8);
  return raw >= 0x8000 ? raw - 0x10000 : raw;
};
const HALF_TURN = Math.PI * 2;

export interface NetPosition {
  /** 对端标识（peerId）；默认通道为 'guest' / 'host' */
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** 水平朝向，弧度 [0, 2π) */
  readonly yaw: number;
  /** 俯仰，弧度 [-π/2, π/2] */
  readonly pitch: number;
  readonly moving: boolean;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

const quantizeAxis = (v: number): number => clamp(Math.round(v * POS_SCALE), -0x8000, 0x7fff);

const dequantizeAxis = (q: number): number => q / POS_SCALE;

/** y 量化：格数 u8（世界高 80 格，边界饱和） */
export const quantizeY = (v: number): number => clamp(Math.round(v), 0, 255);

/** 实体帧复用同一套量化与边界，避免两处各自近似「看得见但走不齐」 */
export { decodeYaw, dequantizeAxis, encodeYaw, quantizeAxis };

/** yaw → [0,255]：0 表示朝 -Z（three.js 习惯），随数值增大逆时针 */
const encodeYaw = (yaw: number): number => {
  const t = ((yaw % HALF_TURN) + HALF_TURN) % HALF_TURN;
  return clamp(Math.round((t / HALF_TURN) * 255), 0, 255);
};

const decodeYaw = (v: number): number => (v / 255) * HALF_TURN;

/** pitch → [0,255]，中点为水平 */
const encodePitch = (pitch: number): number =>
  clamp(Math.round(((clamp(pitch, -Math.PI / 2, Math.PI / 2) + Math.PI / 2) / Math.PI) * 255), 0, 255);

const decodePitch = (v: number): number => (v / 255) * Math.PI - Math.PI / 2;

/** 编码一条位置广播帧（POSITION）；空集直接返回 null（调用方跳过发送） */
export function encodePositionsMessage(type: number, positions: readonly NetPosition[]): Uint8Array | null {
  if (positions.length === 0) return null;
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [new Uint8Array([positions.length])];
  for (const p of positions) {
    const idBytes = encoder.encode(p.id);
    if (idBytes.length > 255) continue; // 极端情况丢弃，不截断（id 是主键，截断会串台）
    const qx = quantizeAxis(p.x);
    const qz = quantizeAxis(p.z);
    const rec = new Uint8Array(9 + idBytes.length);
    rec[0] = idBytes.length;
    rec.set(idBytes, 1);
    rec[1 + idBytes.length] = qx & 0xff;
    rec[2 + idBytes.length] = (qx >> 8) & 0xff;
    rec[3 + idBytes.length] = qz & 0xff;
    rec[4 + idBytes.length] = (qz >> 8) & 0xff;
    rec[5 + idBytes.length] = quantizeY(p.y);
    rec[6 + idBytes.length] = encodeYaw(p.yaw);
    rec[7 + idBytes.length] = encodePitch(p.pitch);
    rec[8 + idBytes.length] = p.moving ? 1 : 0;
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
  return encodeMessage(type, body);
}

/** 解开位置帧；任何一条记录越界 / 截断都整帧拒绝（宁可不显示，也不要错位渲染） */
export function decodePositionsMessage(msg: DecodedMessage): NetPosition[] | null {
  const body = msg.body;
  if (body.length < 1) return null;
  const count = body[0];
  const decoder = new TextDecoder();
  const out: NetPosition[] = [];
  let o = 1;
  for (let i = 0; i < count; i++) {
    // 一条记录 = 1(idLen) + id + 8（x/z/y/yaw/pitch/flags）
    if (o + 1 + 8 > body.length) return null;
    const idLen = body[o];
    if (idLen === 0 || o + 1 + idLen + 8 > body.length) return null;
    let id: string;
    try {
      id = decoder.decode(body.subarray(o + 1, o + 1 + idLen));
    } catch {
      return null;
    }
    const r = o + 1 + idLen;
    const x = dequantizeAxis(readI16(body, r));
    const z = dequantizeAxis(readI16(body, r + 2));
    out.push({
      id,
      x,
      y: body[r + 4],
      z,
      yaw: decodeYaw(body[r + 5]),
      pitch: decodePitch(body[r + 6]),
      moving: body[r + 7] !== 0,
    });
    o = r + 8;
  }
  if (o !== body.length) return null;
  return out;
}
