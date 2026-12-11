/**
 * 联机会话状态机（v1.6.0-beta.3 M2，纯逻辑 + 可注入传输）。
 *
 * 角色：
 *  - **宿主**：唯一编辑权威。本机改动经 `publish()` 分配 seq 并广播；guest 的 `HELLO`
 *    换来 `WELCOME`（当前 seq 水位）。
 *  - **访客**：发送 `HELLO`，收到 `EDIT` 后交给 `EditLog.applyRemote()` 回放；
 *    每 500ms（由 MultiplayerLink 驱动）发 `PROGRESS` 上报自己应用到第几条。
 *
 * **丢包自愈**：宿主只在 `seq > 访客上报值` 时补发缺口，追平后零额外流量。
 * 早期「加入即全量 SNAPSHOT」的做法已移除——历史编辑现在按同样的增量通道补齐。
 * 为了防止内存随游戏时长无界增长，宿主把编辑史压成两层（见 `HISTORY_WINDOW`）：
 * 最近一段保留原始顺序（小缺口直接补），更早的只留「每格最后一次写入」（重同步用）。
 * 因为不同格的编辑可交换、同格只需最后一次，压缩后的重同步仍然收敛到同一世界。
 *
 * 明确不做（留待后续里程碑）：断线重连续传、玩家位置与实体同步、冲突解决。
 */
import { type BlockId, type EditSource, parseBlockKey } from '../../core/types';
import { MAX_BLOCK_ID } from '../../world/blocks';
import { isPlanetSize, type WorldDescriptor } from '../../world/planet';
import { EditLog, type NetEdit } from './editLog';
import {
  decodeControl,
  decodeEditsMessage,
  decodeMessage,
  encodeControl,
  encodeEditsMessage,
  encodeMessage,
  encodePendingEditsMessage,
  HELLO_BODY,
  MESSAGE_TYPE,
  PROGRESS_BODY,
  WELCOME_BODY,
  type WorldIdentity,
} from './protocol';
import type { NetTransport } from './transport';

/** 握手所需的最小世界身份面；宿主可只提供这一部分。 */
export interface SessionWorldIdentity {
  generator?: { readonly seed?: number } | undefined;
  planet?: { readonly descriptor: WorldDescriptor } | undefined;
}

/** 会话需要的世界写入面（`World` 天然满足）；generator / planet 仅用于握手身份。 */
export interface SessionWorld extends SessionWorldIdentity {
  applyRemoteEdit(k: string, id: BlockId, opts?: { persist?: boolean }): boolean;
}

/** 从世界运行时提取身份；缺少 seed 的旧测试存根不发送，缺少 planet 时按 infinite 处理。 */
function identityOf(world: SessionWorldIdentity | undefined): WorldIdentity | undefined {
  const seed = world?.generator?.seed;
  if (typeof seed !== 'number' || !Number.isFinite(seed)) return undefined;
  const descriptor = world?.planet?.descriptor ?? { type: 'infinite' as const };
  if (descriptor.type === 'infinite') return { seed, type: 'infinite' };
  if (descriptor.type === 'planet' && isPlanetSize(descriptor.size)) {
    return { seed, type: 'planet', size: descriptor.size };
  }
  return undefined;
}

/** 远端字段存在时严格解析；undefined 表示旧对端未提供，null 表示字段损坏。 */
function parseRemoteIdentity(value: unknown): WorldIdentity | undefined | null {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const w = value as Record<string, unknown>;
  if (typeof w.seed !== 'number' || !Number.isFinite(w.seed)) return null;
  if (w.type === 'infinite') return { seed: w.seed, type: 'infinite' };
  if (w.type === 'planet' && typeof w.size === 'number' && isPlanetSize(w.size)) {
    return { seed: w.seed, type: 'planet', size: w.size };
  }
  return null;
}

function sameWorldIdentity(a: WorldIdentity, b: WorldIdentity): boolean {
  return a.seed === b.seed && a.type === b.type && (a.type === 'infinite' || a.size === b.size);
}

function identityText(w: WorldIdentity | undefined | null): string {
  if (!w) return '未知';
  return w.type === 'planet' ? `planet:${w.size}@${w.seed}` : `infinite@${w.seed}`;
}

const GUEST_NAME = 'guest';

/**
 * 宿主编辑史的「近窗」大小：窗内保留原始顺序，供小缺口直接补发；
 * 溢出部分压成逐格最新值。取 2000 是帧长与补发频率的折中（约几 KB/帧）。
 */
const HISTORY_WINDOW = 2000;
/** 逐格压缩表上限：防住“超大地图 + 超长时间”下的内存长尾 */
const COMPACT_CELL_LIMIT = 200_000;
/** 补发帧可能丢失：连续多少个心跳未收到进度推进就重发同一批 */
const RESYNC_RETRY_HEARTBEATS = 2;

export interface HostSessionOptions {
  readonly transport: NetTransport;
  /** 宿主世界身份：可选；提供 generator.seed / planet.descriptor 时参与握手校验。 */
  readonly world?: SessionWorldIdentity;
  /**
   * 把（访客提交的）新编辑写进宿主自己的世界。
   * 实现必须不触发外发钩子——广播由 `commitRemote()` 显式做，否则会二次回环。
   */
  readonly applyLocal?: (k: string, id: BlockId, source: EditSource) => void;
}

export class HostSession {
  private readonly log = new EditLog();
  /** 近窗：保留原始顺序，供小缺口补发 */
  private readonly windowEdits: NetEdit[] = [];
  /** 压缩表：更早的编辑只留「每格最后一次写入」，供落后很多的访客重建状态 */
  private readonly compacted = new Map<string, NetEdit>();
  /** 访客上报的已应用水位：只有 `seq > reported` 的编辑才需要补发 */
  private reported = 0;
  private rejectedFrames = 0;
  private warnedAboutRejection = false;
  private readonly transport: NetTransport;
  private readonly applyLocal: HostSessionOptions['applyLocal'];
  private readonly worldIdentity: WorldIdentity | undefined;
  /** 因世界身份不符被拒绝的访客：忽略其后续消息，但不能影响其他正常访客。 */
  private readonly rejectedGuests = new Set<string>();
  /** 补发冷却：防止每个心跳都重发同一批，又保证丢帧后能重试 */
  private resyncCooldown = 0;
  private closed = false;

  constructor(opts: HostSessionOptions) {
    this.transport = opts.transport;
    this.applyLocal = opts.applyLocal;
    this.worldIdentity = identityOf(opts.world);
    opts.transport.onMessage((from, data) => this.onMessage(from, data));
  }

  /** 本机主动改动出口：分配 seq → 记录 → 广播（对应 World.editHook） */
  publish(k: string, id: BlockId, source: EditSource): void {
    if (this.closed) return;
    const edit = this.remember(this.log.pushLocal(k, id, source));
    this.transport.send(encodeEditsMessage(MESSAGE_TYPE.EDIT, [edit]));
  }

  /** 入窗 + 溢出压缩；返回的编辑本身仍用于广播 */
  private remember(edit: NetEdit): NetEdit {
    this.windowEdits.push(edit);
    while (this.windowEdits.length > HISTORY_WINDOW) {
      const old = this.windowEdits.shift();
      if (!old) break;
      // 后压入的覆盖先压入的：Map 里留下的就是这一格的最终态
      if (this.compacted.size < COMPACT_CELL_LIMIT) this.compacted.set(old.k, old);
    }
    return edit;
  }

  /** 当前 seq 水位，给 UI / 测试看 */
  get head(): number {
    return this.log.head;
  }

  /** 内存占用量级（近窗 + 压缩表条目数），给 UI / 测试看 */
  get bufferedEdits(): number {
    return this.windowEdits.length + this.compacted.size;
  }

  /** 被丢弃的坏帧计数（含协议版本不符） */
  get rejected(): number {
    return this.rejectedFrames;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.transport.send(encodeMessage(MESSAGE_TYPE.BYE));
    this.transport.close();
  }

  private onMessage(from: string, data: Uint8Array): void {
    if (this.closed || this.rejectedGuests.has(from)) return;
    const msg = decodeMessage(data);
    if (!msg) {
      this.rejectFrame('无法解析的信令帧');
      return;
    }
    if (msg.type === MESSAGE_TYPE.HELLO) {
      const body = decodeControl<{ world?: unknown }>(msg);
      const remoteWorld = parseRemoteIdentity(body?.world);
      if (remoteWorld === null) {
        this.rejectGuest(from, '拒绝世界信息无效的访客');
        return;
      }
      // 任一端缺少身份字段都按旧版本兼容；两端都提供时必须完全一致。
      if (this.worldIdentity && remoteWorld && !sameWorldIdentity(this.worldIdentity, remoteWorld)) {
        this.rejectGuest(
          from,
          `拒绝世界身份不一致的访客：host=${identityText(this.worldIdentity)} guest=${identityText(remoteWorld)}`,
        );
        return;
      }
      // 新加入者默认什么都没拿到：reported 归零，等它的 PROGRESS 心跳把缺口报上来
      this.reported = 0;
      this.transport.send(encodeControl(MESSAGE_TYPE.WELCOME, WELCOME_BODY(this.log.head, this.worldIdentity)));
    } else if (msg.type === MESSAGE_TYPE.PROGRESS) {
      const body = decodeControl<{ have: number }>(msg);
      const have = body && Number.isInteger(body.have) ? body.have : 0;
      if (have > this.reported) this.reported = have;
      if (this.resyncCooldown > 0) this.resyncCooldown -= 1;
      this.resync();
    } else if (msg.type === MESSAGE_TYPE.CLIENT_EDIT) {
      let edits: ReturnType<typeof decodeEditsMessage> = null;
      try {
        edits = decodeEditsMessage(msg);
      } catch {
        edits = null;
      }
      if (edits) for (const e of edits) this.commitRemote(e.k, e.id, e.source);
    }
  }

  /** 只拒绝来源访客；广播 BYE 会误伤同一宿主上的其他正常连接。 */
  private rejectGuest(from: string, reason: string): void {
    this.rejectedGuests.add(from);
    this.onNotice?.(reason);
    this.transport.sendTo?.(from, encodeMessage(MESSAGE_TYPE.BYE));
  }

  /** 访客提交一条编辑：分配 seq → 写进宿主世界 → 广播给所有人（含提交者） */
  private commitRemote(k: string, id: BlockId, source: EditSource): void {
    // 宿主权威：访客只能提交「玩家持久编辑」，且坐标 / 方块 id 必须合法。
    // 系统事件（火焰 / 生长 / TNT）只能由宿主侧模拟产生，不接受远端注入。
    if (source !== 'persist') return;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 0 || id > MAX_BLOCK_ID) return;
    const xyz = typeof k === 'string' ? parseBlockKey(k) : null;
    if (!xyz || Math.abs(xyz[0]) > 1_000_000 || Math.abs(xyz[2]) > 1_000_000) return;
    // y=0 是基岩层：协议把非法坐标串编码成 (0,0,0)，这里一并拒绝
    if (xyz[1] < 1 || xyz[1] > 79) return;
    const edit = this.remember(this.log.pushLocal(k, id, source));
    // 写入失败不抛给对端：本地存档照常处理，广播仍要发出去让访客拿到同一份序号
    try {
      this.applyLocal?.(k, id, source);
    } catch {
      /* 忽略：见上 */
    }
    this.transport.send(encodeEditsMessage(MESSAGE_TYPE.EDIT, [edit]));
  }

  /**
   * 丢包修复：把访客还没拿到的编辑补发过去。
   * 不乐观推进 `reported`——只有访客 PROGRESS 真正前移才更新水位；
   * 补发帧若丢失，几个心跳后冷却归零会重发同一批。
   */
  private resync(): void {
    if (this.reported >= this.log.head) return;
    if (this.resyncCooldown > 0) return;
    const missing = this.collectMissing(this.reported);
    if (missing.length === 0) return;
    this.transport.send(encodeEditsMessage(MESSAGE_TYPE.EDIT, missing));
    this.resyncCooldown = RESYNC_RETRY_HEARTBEATS;
  }

  /**
   * 合并「近窗 + 压缩表」得出补发集合：
   *  - 窗内保留完整顺序（小缺口只补几条）；
   *  - 窗外的格子只带上最后一次写入，因此同步代价取决于**改过多少格**，而不是**改了多少次**。
   * 两者同格时以窗内为准（它更新）。
   */
  private collectMissing(have: number): NetEdit[] {
    const latest = new Map<string, NetEdit>();
    for (const e of this.windowEdits) latest.set(e.k, e);
    for (const [k, e] of this.compacted) if (!latest.has(k)) latest.set(k, e);
    const out: NetEdit[] = [];
    for (const e of latest.values()) if (e.seq > have) out.push(e);
    out.sort((a, b) => a.seq - b.seq);
    return out;
  }

  private rejectFrame(reason: string): void {
    this.rejectedFrames++;
    if (!this.warnedAboutRejection) {
      this.warnedAboutRejection = true;
      // 最常见原因是两端协议版本不一致；只记一次，避免刷屏
      this.onNotice?.(`${reason}（若持续出现，检查两端协议版本）`);
    }
  }

  /** 可选的诊断出口（linkup 接到面板日志） */
  onNotice?: (line: string) => void;
}

export interface GuestSessionOptions {
  readonly transport: NetTransport;
  /** 回放目标世界（`applyRemoteEdit` 必需，身份字段可选） */
  readonly world: SessionWorld;
  /** 加入时的自我介绍，默认 'guest' */
  readonly name?: string;
  /** 世界不一致 / 被宿主拒绝时的诊断出口 */
  readonly onNotice?: (line: string) => void;
}

export class GuestSession {
  private readonly log = new EditLog();
  private applied = 0;
  private hostSeq = 0;
  private closed = false;
  /** 待提交给宿主的本地编辑（microtask 合批） */
  private outgoing: { k: string; id: BlockId; source: EditSource }[] = [];
  private flushScheduled = false;
  private rejectedFrames = 0;
  private worldMismatch = false;
  private mismatchDetail: string | null = null;
  private welcomed = false;

  private readonly transport: NetTransport;
  private readonly world: SessionWorld;
  private readonly name: string;
  private readonly worldIdentity: WorldIdentity | undefined;

  constructor(opts: GuestSessionOptions) {
    this.transport = opts.transport;
    this.world = opts.world;
    this.name = opts.name ?? GUEST_NAME;
    this.worldIdentity = identityOf(opts.world);
    this.onNotice = opts.onNotice;
    opts.transport.onMessage((_from, data) => this.onMessage(data));
  }

  /** 发起加入：仅一条 HELLO，其余等宿主回应 */
  start(): void {
    this.transport.send(encodeControl(MESSAGE_TYPE.HELLO, HELLO_BODY(this.name, this.worldIdentity)));
  }

  /**
   * 本机主动改动出口（访客侧）：不带 seq，交给宿主统一编号。
   * 用 microtask 合批——连点放置时一次发一批，避免每条一个消息。
   */
  publish(k: string, id: BlockId, source: EditSource): void {
    if (this.closed || this.worldMismatch) return;
    this.outgoing.push({ k, id, source });
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      this.flushOutgoing();
    });
  }

  private flushOutgoing(): void {
    if (this.outgoing.length === 0 || this.closed) return;
    const batch = this.outgoing;
    this.outgoing = [];
    this.transport.send(encodePendingEditsMessage(MESSAGE_TYPE.CLIENT_EDIT, batch));
  }

  /** 心跳：告诉宿主「我应用到第几条了」，宿主据此补发丢掉的帧 */
  tick(): void {
    if (this.closed || this.worldMismatch) return;
    this.transport.send(encodeControl(MESSAGE_TYPE.PROGRESS, PROGRESS_BODY(this.log.have)));
  }

  get appliedCount(): number {
    return this.applied;
  }

  /** 收到的最新 seq 水位（宿主在 WELCOME 里给的基线） */
  get watermark(): number {
    return this.hostSeq;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** 宿主明确拒绝，或 WELCOME 表明两端世界身份不一致；此后不再回放远端编辑。 */
  get mismatch(): boolean {
    return this.worldMismatch;
  }

  get mismatchReason(): string | null {
    return this.mismatchDetail;
  }

  /** 诊断出口（构造时也可经 options.onNotice 注入） */
  onNotice?: (line: string) => void;

  /** 被丢弃的坏帧计数（含协议版本不符） */
  get rejected(): number {
    return this.rejectedFrames;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.transport.close();
  }

  private markMismatch(detail: string, closeTransport = false): void {
    if (this.worldMismatch) return;
    this.worldMismatch = true;
    this.mismatchDetail = detail;
    this.outgoing.length = 0;
    this.onNotice?.(detail);
    if (closeTransport) {
      this.closed = true;
      this.transport.close();
    }
  }

  private onMessage(data: Uint8Array): void {
    if (this.closed) return;
    // 帧来自对端：解析/分配过程全部兜住异常，一条坏包不能把会话回调打断
    let msg: ReturnType<typeof decodeMessage>;
    try {
      msg = decodeMessage(data);
    } catch {
      this.rejectedFrames++;
      return;
    }
    if (!msg) {
      // 最常见原因是两端协议版本不一致（信封版本位不同）；只记数，不打断会话
      this.rejectedFrames++;
      return;
    }
    if (this.worldMismatch) {
      if (msg.type === MESSAGE_TYPE.BYE && !this.closed) {
        this.closed = true;
        this.transport.close();
      }
      return;
    }
    switch (msg.type) {
      case MESSAGE_TYPE.WELCOME: {
        const body = decodeControl<{ hostSeq: number; world?: unknown }>(msg);
        if (!body) break;
        this.welcomed = true;
        if (Number.isFinite(body.hostSeq)) this.hostSeq = body.hostSeq;
        const remoteWorld = parseRemoteIdentity(body.world);
        if (remoteWorld === null) {
          this.markMismatch('宿主返回的世界信息无效，已停止世界同步', true);
          break;
        }
        if (this.worldIdentity && remoteWorld && !sameWorldIdentity(this.worldIdentity, remoteWorld)) {
          this.markMismatch(
            `世界不一致，已停止同步：local=${identityText(this.worldIdentity)} host=${identityText(remoteWorld)}`,
          );
        }
        break;
      }
      case MESSAGE_TYPE.EDIT:
      case MESSAGE_TYPE.SNAPSHOT: {
        // 正常流程先收到 WELCOME；没有 WELCOME 的旧链路 / 丢包场景仍允许直接回放。
        // 一旦收到过携带不一致身份的 WELCOME，worldMismatch 会在上方拦截所有后续帧。
        if (this.welcomed && this.worldMismatch) return;
        let edits: ReturnType<typeof decodeEditsMessage> = null;
        try {
          edits = decodeEditsMessage(msg);
        } catch {
          edits = null;
        }
        if (edits) {
          this.applied += this.log.applyRemote(this.world, edits);
          // 水位取「实际回放到的最大 seq」——比 WELCOME 里的基线更能反映同步进度
          for (const e of edits) if (e.seq > this.hostSeq) this.hostSeq = e.seq;
        }
        break;
      }
      case MESSAGE_TYPE.BYE:
        // 身份不一致时宿主在 WELCOME 前直接 BYE；已完成握手后的 BYE 仍按正常关闭处理。
        if (!this.welcomed) {
          this.markMismatch('宿主在世界握手完成前拒绝加入（可能是世界信息不一致）', true);
        } else {
          this.closed = true;
          this.transport.close();
        }
        break;
      default:
        break;
    }
  }
}
