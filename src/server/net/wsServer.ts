/**
 * 零依赖 WebSocket 服务端（RFC 6455 子集，Node ≥ 22，headless CLI 服务端专用）。
 *
 * 设计意图：
 *  - 项目铁律是运行期零第三方依赖，Node 侧不能引入 `ws`，因此只用 node:http /
 *    node:crypto / node:buffer（外加 node:net / node:stream 的**类型**，运行期零占用）。
 *  - 传输语义严格对齐 `NetTransport`（src/services/replay/transport.ts）：`send` 送出的是
 *    **完整信封**（`encodeMessage` 的产物），`onMessage` 回调收到的同样是完整信封字节，
 *    由上层用 `decodeMessage` 拆封。本模块不做协议版本 / 类型校验，保持传输层中立。
 *
 * 有意不支持（报告里需写明，不是缺陷）：
 *  - permessage-deflate 及一切扩展：RSV 位非零按协议错误关闭，也不回扩展响应头。
 *  - 子协议协商：不回 `Sec-WebSocket-Protocol`。
 *  - 客户端不掩码的帧：RFC 要求服务端拒绝，这里从宽接受并计数（浏览器必然掩码，
 *    放宽只为方便裸 socket 调试脚本接入）。
 *
 * 粘包 / 分片策略（三层）：
 *  1. TCP 无消息边界：`data` 到达的字节先累积进缓冲区，再按 WebSocket 帧头
 *     （FIN / opcode / mask / 7·16·64 位长度）循环切帧，直到剩余字节凑不满下一帧。
 *  2. WebSocket 消息分片（opcode 0 continuation）：维护分片状态机拼装；控制帧
 *     （ping / pong / close）允许在分片序列中穿插，拼完的整体再上交。
 *  3. 信封流：一条二进制 WS 消息正常恰好装一条信封，但这里仍按 `'M''P'` 魔数 +
 *     u32-le 长度扫描，容忍「一条 WS 消息塞多条信封」；跨消息的半截信封进 carry
 *     缓冲等下一条消息补全（上层 send 语义仍是一次一条）。
 */

import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { createServer, type Server as HttpServer, type IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import type {
  MessageHandler,
  NetChannel,
  NetTransport,
  TransportState,
  TransportStats,
} from '../../services/replay/transport';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const OP_CONTINUATION = 0x0;
const OP_TEXT = 0x1;
const OP_BINARY = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;

const DEFAULT_MAX_CONNECTIONS = 8;
const DEFAULT_MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;
/** 发起 TCP 连接后仍未完成 HTTP 升级的最长等待时间 */
const HANDSHAKE_TIMEOUT_MS = 10_000;

const ENVELOPE_MAGIC_0 = 0x4d; /* 'M' */
const ENVELOPE_MAGIC_1 = 0x50; /* 'P' */
const ENVELOPE_HEADER_SIZE = 8;

const EMPTY_BUFFER = Buffer.alloc(0);

export interface WsServerOptions {
  /** 监听端口；0 表示由系统分配（配合 `server.port` 读取真实端口） */
  port: number;
  /** 监听地址，缺省全部网卡 */
  hostname?: string;
  /** 握手完成、连接可用时回调 */
  onOpen?: (conn: WsConnection) => void;
  /** 连接关闭时回调；`code` 为对端回传值，异常断开为 1006 */
  onClose?: (conn: WsConnection, code: number, reason: string) => void;
  /** 诊断日志（缺省静默） */
  log?: (line: string) => void;
  /** 同时在线连接上限，超限直接销毁 socket（缺省 8） */
  maxConnections?: number;
  /** 单条 WS 消息载荷上限，超长按协议错误关闭（缺省 16 MiB） */
  maxPayloadBytes?: number;
  /**
   * 升级到本服务的 `upgrade` 事件钩子：返回 `false` 可拒绝本次 WebSocket 握手
   * （例如按 URL 路径路由到别的协议），此时 socket 会被直接销毁。
   */
  onUpgrade?: (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean | void;
}

/** 连接级统计：形状与 `TransportStats` 一致，便于上层统一读取 */
export type WsConnectionStats = TransportStats;

export interface WsServerStats {
  /** 成功完成的握手次数 */
  readonly upgrades: number;
  /** 被拒绝的握手（缺 key / 超连接上限） */
  readonly rejectedHandshakes: number;
  /** 协议错误次数（畸形帧、超长发荷、坏魔数等） */
  readonly protocolErrors: number;
  /** 被忽略的文本帧数量 */
  readonly textFramesIgnored: number;
  /** 未掩码帧数量（从宽接受，仅计数） */
  readonly unmaskedFrames: number;
  /** 当前在线连接数 */
  readonly connections: number;
}

interface WsConnectionDeps {
  readonly log: (line: string) => void;
  readonly maxPayloadBytes: number;
  /** 连接终结（含原因），保证只通知一次 */
  readonly onClose: (code: number, reason: string) => void;
  /** 从服务端在线集合移除（幂等） */
  readonly onGone: () => void;
  readonly onProtocolError: () => void;
  readonly onTextFrame: () => void;
  readonly onUnmaskedFrame: () => void;
}

interface FragmentState {
  readonly opcode: number;
  parts: Buffer[];
  total: number;
}

function unmaskPayload(payload: Buffer, key: Buffer): Buffer {
  const out = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i++) out[i] = payload[i] ^ key[i & 3];
  return out;
}

function closePayload(code: number, reason: string): Buffer {
  const text = Buffer.from(reason, 'utf8');
  const out = Buffer.allocUnsafe(2 + text.length);
  out.writeUInt16BE(code, 0);
  text.copy(out, 2);
  return out;
}

/**
 * 单条 WebSocket 连接（服务端侧）。`selfId` 恒为 `'host'`，`peerId` 为服务端分配的
 * 访客标识（`guest-N`），回调里的 `from` 就是它。
 */
export class WsConnection implements NetTransport {
  readonly selfId: string = 'host';

  private handler: MessageHandler | null = null;
  private closed = false;
  private closeNotified = false;
  private buffer: Buffer = EMPTY_BUFFER;
  /** 跨 WS 消息的半截信封，等下一条消息补全 */
  private carry: Buffer | null = null;
  private frag: FragmentState | null = null;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private droppedFrames = 0;
  private droppedBytes = 0;
  private bytesSent = 0;

  constructor(
    private readonly socket: Socket,
    readonly peerId: string,
    private readonly deps: WsConnectionDeps,
  ) {
    socket.on('data', (chunk: Buffer) => this.feed(chunk));
    socket.on('close', () => {
      if (!this.closed) {
        this.closed = true;
        this.notifyClose(1006, '连接中断');
      }
      this.clearCleanupTimer();
      this.deps.onGone();
    });
    socket.on('error', (err: Error) => {
      deps.log(`[ws] ${peerId} socket 错误：${String(err)}`);
      if (!this.closed) {
        this.closed = true;
        this.notifyClose(1006, 'socket 错误');
      }
      this.deps.onGone();
    });
    socket.on('timeout', () => {
      deps.log(`[ws] ${peerId} 空闲超时`);
      try {
        socket.destroy();
      } catch {
        /* 忽略收尾竞争 */
      }
    });
  }

  send(data: Uint8Array): void {
    if (this.closed) {
      // 已关闭的发送计入丢弃，绝不抛异常（send 是即发即忘语义）
      this.droppedFrames++;
      this.droppedBytes += data.length;
      return;
    }
    this.writeFrame(OP_BINARY, Buffer.from(data));
  }

  /** WebSocket 只有有序可靠交付，所谓 live 通道直接落在同一条连接上 */
  sendOn(_channel: NetChannel, data: Uint8Array): void {
    this.send(data);
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }

  /** 主动关闭：先发 close 帧再半关 socket，对端回 close 后链路彻底结束 */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.notifyClose(1000, '本地关闭');
    try {
      this.writeFrame(OP_CLOSE, closePayload(1000, ''));
    } catch {
      /* 写入失败也要走完关连接流程 */
    }
    this.finishSocket();
  }

  state(): TransportState {
    return {
      signaling: 'stable',
      connection: this.closed ? 'closed' : 'connected',
      channel: this.closed ? 'closed' : 'open',
    };
  }

  stats(): WsConnectionStats {
    return {
      queuedFrames: 0,
      // Node 的 writableLength 即尚未 flush 的字节数，作为积压近似值
      queuedBytes: this.socket.writableLength,
      droppedFrames: this.droppedFrames,
      droppedBytes: this.droppedBytes,
    };
  }

  /** 已发送字节数（自检 / 诊断用） */
  get sentBytes(): number {
    return this.bytesSent;
  }

  /** 供服务端把 upgrade 事件里预读的 `head` 字节补进解析流（必须在 data 之前调用） */
  feed(chunk: Buffer): void {
    if (this.closed) return;
    try {
      this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);
      this.drainFrames();
    } catch (err) {
      this.deps.log(`[ws] ${this.peerId} 解析异常：${String(err)}`);
      this.fail(1002, '解析异常');
    }
  }

  /** 从累积缓冲区里循环切出完整的 WebSocket 帧，处理 TCP 分片与多帧粘包 */
  private drainFrames(): void {
    const buf = this.buffer;
    let offset = 0;
    for (;;) {
      if (this.closed) return;
      const rest = buf.length - offset;
      if (rest < 2) break;
      const b0 = buf[offset];
      const b1 = buf[offset + 1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let headerSize = 2;

      if (rsv !== 0) {
        this.fail(1002, '出现 RSV 位（未协商任何扩展）');
        return;
      }
      if (len === 126) {
        if (rest < 4) break;
        len = buf.readUInt16BE(offset + 2);
        headerSize = 4;
      } else if (len === 127) {
        if (rest < 10) break;
        const big = buf.readBigUInt64BE(offset + 2);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
          this.fail(1002, '帧长度超出安全整数范围');
          return;
        }
        len = Number(big);
        headerSize = 10;
      }
      if (len > this.deps.maxPayloadBytes) {
        this.fail(1003, `载荷 ${len} 字节超过上限 ${this.deps.maxPayloadBytes}`);
        return;
      }
      if (opcode >= 0x8 && (len > 125 || !fin)) {
        this.fail(1002, '非法控制帧（长度 >125 或被分片）');
        return;
      }

      const maskSize = masked ? 4 : 0;
      const frameSize = headerSize + maskSize + len;
      if (rest < frameSize) break; // 半截帧：等下一个 TCP 分片

      const maskKey = masked ? buf.subarray(offset + headerSize, offset + headerSize + 4) : null;
      const raw = buf.subarray(offset + headerSize + maskSize, offset + headerSize + maskSize + len);
      const payload = maskKey ? unmaskPayload(raw, maskKey) : Buffer.from(raw);
      if (!masked) this.deps.onUnmaskedFrame();
      offset += frameSize;
      this.handleFrame(fin, opcode, payload);
    }
    this.buffer = offset === 0 ? buf : buf.subarray(offset);
    if (this.buffer.length === 0) this.buffer = EMPTY_BUFFER;
  }

  private handleFrame(fin: boolean, opcode: number, payload: Buffer): void {
    if (opcode >= 0x8) {
      if (opcode === OP_CLOSE) {
        this.onCloseFrame(payload);
        return;
      }
      if (opcode === OP_PING) {
        // ping 必须回 pong 且原样带回载荷；控制帧天然可能穿插在分片序列中间
        this.writeFrame(OP_PONG, payload);
        return;
      }
      // pong：对时由应用层的 PING/PONG 帧负责，这里只忽略
      return;
    }
    if (opcode === OP_TEXT && fin) {
      // 文本帧不参与信封协议：记计数后丢弃，避免上层拿到无法解码的字节
      this.deps.onTextFrame();
      return;
    }
    if (opcode === OP_CONTINUATION) {
      const frag = this.frag;
      if (!frag) {
        this.fail(1002, '孤立的分片 continuation 帧');
        return;
      }
      frag.parts.push(payload);
      frag.total += payload.length;
      if (frag.total > this.deps.maxPayloadBytes) {
        this.fail(1003, '分片消息合计超过上限');
        return;
      }
      if (fin) {
        const full = Buffer.concat(frag.parts, frag.total);
        const kind = frag.opcode;
        this.frag = null;
        this.deliver(kind, full);
      }
      return;
    }
    // 新数据帧：只能是 binary 首帧（或 text 分片的首帧）；分片进行中再来新帧属协议错误
    if (this.frag) {
      this.fail(1002, '分片消息未完成即开始新消息');
      return;
    }
    if (fin) {
      this.deliver(opcode, payload);
      return;
    }
    this.frag = { opcode, parts: [payload], total: payload.length };
  }

  /** 二进制消息 → 按信封扫描 → 逐条完整帧回调给上层（上层用 decodeMessage 拆封） */
  private deliver(opcode: number, payload: Buffer): void {
    if (opcode === OP_TEXT) {
      this.deps.onTextFrame();
      return;
    }
    const data = this.carry && this.carry.length > 0 ? Buffer.concat([this.carry, payload]) : payload;
    this.carry = null;
    let offset = 0;
    for (;;) {
      const rest = data.length - offset;
      if (rest === 0) break;
      if (rest < ENVELOPE_HEADER_SIZE) {
        this.carry = Buffer.from(data.subarray(offset));
        break;
      }
      if (data[offset] !== ENVELOPE_MAGIC_0 || data[offset + 1] !== ENVELOPE_MAGIC_1) {
        this.fail(1002, '二进制流缺少 MP 魔数，帧流已错位');
        return;
      }
      const len = data.readUInt32LE(offset + 4);
      if (len > this.deps.maxPayloadBytes - ENVELOPE_HEADER_SIZE) {
        this.fail(1003, '信封声明长度超过上限');
        return;
      }
      const frameSize = ENVELOPE_HEADER_SIZE + len;
      if (rest < frameSize) {
        this.carry = Buffer.from(data.subarray(offset));
        break;
      }
      const frame = data.subarray(offset, offset + frameSize);
      try {
        this.handler?.(this.peerId, new Uint8Array(frame));
      } catch (err) {
        // 上层 handler 的异常不能拖垮连接，记录后继续
        this.deps.log(`[ws] ${this.peerId} handler 异常：${String(err)}`);
      }
      offset += frameSize;
    }
  }

  private onCloseFrame(payload: Buffer): void {
    let code = 1005;
    let reason = '';
    if (payload.length >= 2) {
      code = payload.readUInt16BE(0);
      reason = payload.subarray(2).toString('utf8');
    }
    if (this.closed) return;
    this.closed = true;
    this.notifyClose(code, reason);
    try {
      // 有码则原样回显，无码（1005 不可线上传输）则回 1000
      const reply = payload.length >= 2 ? payload.subarray(0, 2) : closePayload(1000, '');
      this.writeFrame(OP_CLOSE, reply);
    } catch {
      /* 回显失败也要结束 */
    }
    this.finishSocket();
  }

  /** 协议错误：回 close 帧（带错误码）后立即销毁，保证不泄漏半开连接 */
  private fail(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.deps.onProtocolError();
    this.deps.log(`[ws] ${this.peerId} 协议错误 ${code}：${reason}`);
    this.notifyClose(code, reason);
    try {
      this.socket.write(this.encodeFrame(OP_CLOSE, closePayload(code, reason)), () => {
        try {
          this.socket.destroy();
        } catch {
          /* 忽略收尾竞争 */
        }
      });
    } catch {
      try {
        this.socket.destroy();
      } catch {
        /* 忽略收尾竞争 */
      }
    }
  }

  private notifyClose(code: number, reason: string): void {
    if (this.closeNotified) return;
    this.closeNotified = true;
    this.deps.onClose(code, reason);
  }

  /** 正常关闭路径：写完 close 帧后 end()，再用定时器兜底 destroy() */
  private finishSocket(): void {
    try {
      this.socket.end();
    } catch {
      /* 忽略 */
    }
    this.clearCleanupTimer();
    this.cleanupTimer = setTimeout(() => {
      try {
        this.socket.destroy();
      } catch {
        /* 忽略 */
      }
    }, 2_000);
    this.cleanupTimer.unref();
  }

  private clearCleanupTimer(): void {
    if (this.cleanupTimer) {
      clearTimeout(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  /** 服务端 → 客户端：一律不掩码、不分片（单帧下发） */
  private encodeFrame(opcode: number, payload: Buffer): Buffer {
    const len = payload.length;
    let header: Buffer;
    if (len < 126) {
      header = Buffer.allocUnsafe(2);
      header[1] = len;
    } else if (len <= 0xffff) {
      header = Buffer.allocUnsafe(4);
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    header[0] = 0x80 | opcode; // FIN 恒置 1
    return len === 0 ? header : Buffer.concat([header, payload]);
  }

  private writeFrame(opcode: number, payload: Buffer): void {
    const frame = this.encodeFrame(opcode, payload);
    this.bytesSent += frame.length;
    this.socket.write(frame);
  }
}

/**
 * WebSocket 服务端：包装 `http.Server`，在 `upgrade` 事件上完成 RFC 6455 握手
 * （`Sec-WebSocket-Accept = base64(sha1(key + GUID))`，无扩展、无子协议）。
 */
export class WsServer {
  readonly httpServer: HttpServer;
  private readonly opts: WsServerOptions;
  private readonly live = new Set<WsConnection>();
  /** 已建 TCP 但尚未完成 upgrade 的 socket → 10s 计时器 */
  private readonly pendingHandshakes = new Map<Socket, NodeJS.Timeout>();
  private nextPeerSeq = 0;
  private counters = {
    upgrades: 0,
    rejected: 0,
    protocolErrors: 0,
    textFrames: 0,
    unmaskedFrames: 0,
  };

  private constructor(opts: WsServerOptions) {
    this.opts = opts;
    if (opts.maxConnections !== undefined && opts.maxConnections <= 0) {
      throw new RangeError('maxConnections 必须为正数');
    }
    this.httpServer = createServer((_req, res) => {
      // 非升级请求一律 426：本端口只讲 WebSocket
      res.writeHead(426, { Connection: 'close' });
      res.end('Upgrade Required');
    });
    // 慢速 / 半开握手兜底：10s 内没有完成 upgrade 就销毁
    this.httpServer.headersTimeout = HANDSHAKE_TIMEOUT_MS;
    this.httpServer.on('connection', (sock) => {
      const timer = setTimeout(() => {
        this.pendingHandshakes.delete(sock);
        try {
          sock.destroy();
        } catch {
          /* 忽略 */
        }
      }, HANDSHAKE_TIMEOUT_MS);
      this.pendingHandshakes.set(sock, timer);
    });
    this.httpServer.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });
  }

  static createServer(opts: WsServerOptions): WsServer {
    return new WsServer(opts);
  }

  /** 当前在线连接数 */
  get connections(): number {
    return this.live.size;
  }

  /** 实际监听端口（`listen()` 之后可用；传入 port 0 时用于读取系统分配值） */
  get port(): number | null {
    const addr = this.httpServer.address();
    return typeof addr === 'object' && addr !== null ? addr.port : null;
  }

  stats(): WsServerStats {
    return {
      upgrades: this.counters.upgrades,
      rejectedHandshakes: this.counters.rejected,
      protocolErrors: this.counters.protocolErrors,
      textFramesIgnored: this.counters.textFrames,
      unmaskedFrames: this.counters.unmaskedFrames,
      connections: this.live.size,
    };
  }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        this.httpServer.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        this.httpServer.removeListener('error', onError);
        resolve();
      };
      this.httpServer.once('error', onError);
      this.httpServer.once('listening', onListening);
      this.httpServer.listen(this.opts.port, this.opts.hostname);
    });
  }

  /** 关闭所有连接并停止监听；正在途中的关闭帧尽量发出 */
  async close(): Promise<void> {
    for (const conn of [...this.live]) conn.close();
    for (const timer of this.pendingHandshakes.values()) clearTimeout(timer);
    this.pendingHandshakes.clear();
    await new Promise<void>((resolve) => {
      if (!this.httpServer.listening) {
        resolve();
        return;
      }
      this.httpServer.close(() => resolve());
    });
  }

  private remove(conn: WsConnection): void {
    this.live.delete(conn);
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const opts = this.opts;
    const log = opts.log ?? (() => {});
    const sock = socket as unknown as Socket;
    const timer = this.pendingHandshakes.get(sock);
    if (timer) {
      clearTimeout(timer);
      this.pendingHandshakes.delete(sock);
    }

    if (opts.onUpgrade?.(req, socket, head) === false) {
      try {
        sock.destroy();
      } catch {
        /* 忽略 */
      }
      return;
    }
    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string' || key.length === 0) {
      this.counters.rejected++;
      log('[ws] 拒绝握手：缺少 sec-websocket-key');
      this.rejectHandshake(socket, 400, 'Bad Request');
      return;
    }
    if (this.live.size >= (opts.maxConnections ?? DEFAULT_MAX_CONNECTIONS)) {
      this.counters.rejected++;
      log(`[ws] 拒绝握手：连接数已达上限 ${opts.maxConnections ?? DEFAULT_MAX_CONNECTIONS}`);
      this.rejectHandshake(socket, 503, 'Service Unavailable');
      return;
    }

    const accept = createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
    const peerId = `guest-${++this.nextPeerSeq}`;
    const conn = new WsConnection(sock, peerId, {
      log,
      maxPayloadBytes: opts.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES,
      onClose: (code, reason) => {
        this.remove(conn);
        opts.onClose?.(conn, code, reason);
      },
      onGone: () => this.remove(conn),
      onProtocolError: () => {
        this.counters.protocolErrors++;
      },
      onTextFrame: () => {
        this.counters.textFrames++;
      },
      onUnmaskedFrame: () => {
        this.counters.unmaskedFrames++;
      },
    });

    const response = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n');
    try {
      sock.setNoDelay(true);
      sock.write(response);
    } catch (err) {
      this.counters.rejected++;
      log(`[ws] ${peerId} 握手写入失败：${String(err)}`);
      try {
        sock.destroy();
      } catch {
        /* 忽略 */
      }
      return;
    }

    this.live.add(conn);
    this.counters.upgrades++;
    log(`[ws] 连接建立 ${peerId}（当前 ${this.live.size}）`);
    // 先回调 onOpen 再喂 head：否则握手响应与首批数据同包到达时，head 里的帧会在
    // handler 注册之前被处理掉（静默丢消息）。head 是 upgrade 结束后预读的字节，
    // 必须赶在后续 data 事件之前喂进解析流。
    opts.onOpen?.(conn);
    if (head.length > 0) conn.feed(head);
  }

  private rejectHandshake(socket: Duplex, status: number, text: string): void {
    try {
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`);
    } catch {
      try {
        socket.destroy();
      } catch {
        /* 忽略 */
      }
    }
  }
}

/**
 * 便捷入口：创建并监听一个 WebSocket 服务端。
 * 返回真实端口（`port: 0` 时为系统分配值），失败（如端口被占用）时 reject。
 */
export async function startWebSocketServer(opts: WsServerOptions): Promise<{ server: WsServer; port: number }> {
  const server = WsServer.createServer(opts);
  await server.listen();
  const port = server.port;
  if (port === null) throw new Error('WebSocket 服务已监听但端口未知');
  return { server, port };
}
