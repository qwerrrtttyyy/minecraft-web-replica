/**
 * CLI 服务端入口（P0）。
 *
 * 用法：
 *   node dist-server/cli.js --seed 12345 --ticks 900 --dt 0.0333 --out state.jsonl
 *   node dist-server/cli.js --seed 12345 --ticks 0          # 只预载并输出首份快照
 *
 * 输出：JSON Lines（每份快照一行，字段见 ServerSnapshot），写 `--out` 文件或 stdout；
 * 摘要走 stderr，便于管道消费。所有运行期参数都有确定性默认值（无 Math.random / 墙钟）。
 */

import { writeFileSync } from 'node:fs';
import type { GameMode } from '../core/types';
import { createHost, resolveSeed } from './host';
import { ServerSession } from './net/serverSession';
import { collectSnapshot, type ServerSnapshot } from './state';

interface CliOptions {
  seed: number;
  ticks: number;
  dt: number;
  radius: number;
  gameMode: GameMode;
  /** 每多少拍输出一份快照 */
  every: number;
  out: string | null;
  quiet: boolean;
  /** 服务模式开关：持续监听 WebSocket 并广播 state_output（与本地批处理互斥） */
  serve: boolean;
  /** 服务端口；0 = 系统分配（启动日志回显真实端口） */
  port: number;
  /** 服务模式的逻辑拍频率（Hz），默认 30 */
  tickRate: number;
  /** 诊断日志（连接 / 命令事件） */
  verbose: boolean;
}

const USAGE = `用法: minecraft-server [选项]
  --seed <n>        世界种子（默认 20261228）
  --ticks <n>       推进的逻辑拍数（默认 900）
  --dt <秒>         固定步长（默认 1/30）
  --radius <n>      预载区块半径（默认 6）
  --game-mode <m>   creative | survival（默认 creative）
  --every <n>       每多少拍输出一份快照（默认 30）
  --out <path>      快照 JSONL 输出文件（缺省写 stdout）
  --serve           服务模式：持续监听 WebSocket 并广播状态流
  --port <n>        服务端口（默认 8080；0 = 系统分配，启动日志回显）
  --tick-rate <hz>  服务模式逻辑拍频率（默认 30）
  --verbose         打印连接 / 命令等诊断事件
  --quiet           只在 stderr 输出摘要`;

function parseArgs(argv: string[]): CliOptions {
  const opt: CliOptions = {
    seed: resolveSeed(undefined),
    ticks: 900,
    dt: 1 / 30,
    radius: 6,
    gameMode: 'creative',
    every: 30,
    out: null,
    quiet: false,
    serve: false,
    port: 8080,
    tickRate: 30,
    verbose: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`选项 ${a} 缺少取值`);
      return v;
    };
    switch (a) {
      case '--seed':
        opt.seed = Number(next()) | 0;
        break;
      case '--ticks':
        opt.ticks = Math.max(0, Math.floor(Number(next())));
        break;
      case '--dt':
        opt.dt = Number(next());
        break;
      case '--radius':
        opt.radius = Math.max(1, Math.floor(Number(next())));
        break;
      case '--game-mode': {
        const m = next();
        if (m !== 'creative' && m !== 'survival') throw new Error(`--game-mode 只支持 creative | survival，收到 ${m}`);
        opt.gameMode = m;
        break;
      }
      case '--every':
        opt.every = Math.max(1, Math.floor(Number(next())));
        break;
      case '--out':
        opt.out = next();
        break;
      case '--port':
        opt.port = Math.max(0, Math.floor(Number(next())));
        break;
      case '--serve':
        opt.serve = true;
        break;
      case '--tick-rate':
        opt.tickRate = Math.max(1, Number(next()));
        break;
      case '--quiet':
        opt.quiet = true;
        break;
      case '--verbose':
        opt.verbose = true;
        break;
      case '--help':
      case '-h':
        process.stderr.write(`${USAGE}\n`);
        process.exit(0);
        break;
      default:
        throw new Error(`未知选项 ${a}`);
    }
  }
  if (!(opt.dt > 0)) throw new Error('--dt 必须为正数');
  return opt;
}

/**
 * 服务模式：持续以固定步长推进世界，把增量（EDIT / ENTITY_* / STATE / MEMBERS）广播给已连接前端。
 * 退出信号（Ctrl+C / SIGTERM）下先关闭会话再退出，避免对端看到异常断开。
 */
async function serve(opt: CliOptions): Promise<void> {
  const host = createHost({ seed: opt.seed, gameMode: opt.gameMode, radius: opt.radius });
  host.preload();
  const session = new ServerSession({
    host,
    port: opt.port,
    log: opt.verbose ? (line) => process.stderr.write(`[srv] ${line}\n`) : undefined,
  });
  await session.start();
  const dt = 1 / opt.tickRate;
  // port 传 0 时由系统分配：回显真实端口，便于脚本 / 前端自动发现
  const actualPort = session.port ?? opt.port;
  process.stderr.write(
    `[minecraft-server] 监听 ws://127.0.0.1:${actualPort}（seed=${opt.seed} mode=${opt.gameMode} ${opt.tickRate}Hz）\n`,
  );
  const timer = setInterval(() => {
    host.step(dt);
    session.flush(dt);
  }, 1000 / opt.tickRate);
  const shutdown = (): void => {
    clearInterval(timer);
    void session.dispose().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

function main(): void {
  const opt = parseArgs(process.argv.slice(2));
  if (opt.serve) {
    void serve(opt).catch((err) => {
      process.stderr.write(`服务启动失败：${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
      process.exit(1);
    });
    return;
  }
  const host = createHost({ seed: opt.seed, gameMode: opt.gameMode, radius: opt.radius });

  const started = Date.now();
  host.preload();
  const preloadChunks = host.world.chunks.size;

  const lines: string[] = [];
  let tick = 0;
  const emit = (snap: ServerSnapshot): void => {
    const line = JSON.stringify(snap);
    if (opt.out) lines.push(line);
    else process.stdout.write(`${line}\n`);
  };

  emit(collectSnapshot(host, 0));
  while (tick < opt.ticks) {
    host.step(opt.dt);
    tick++;
    if (tick % opt.every === 0 || tick === opt.ticks) emit(collectSnapshot(host, tick));
  }

  if (opt.out) writeFileSync(opt.out, `${lines.join('\n')}\n`);

  const last = collectSnapshot(host, tick);
  if (!opt.quiet) {
    process.stderr.write(
      [
        `[minecraft-server] seed=${opt.seed} mode=${opt.gameMode} ticks=${tick} dt=${opt.dt.toFixed(5)}s`,
        `  预载区块=${preloadChunks} 生成区块=${last.world.generatedChunks} 脏队列=${last.world.pendingDirty} 编辑数=${last.world.edits}`,
        `  历法 dayTime=${last.time.dayTime} day=${last.time.dayCount} daylight=${last.time.daylight} 季节=` +
          `春${last.time.season.spring} 夏${last.time.season.summer} 秋${last.time.season.autumn} 冬${last.time.season.winter}`,
        `  玩家 (${last.player.x}, ${last.player.y}, ${last.player.z}) 实体=${last.entities.length} 天气=${last.weather.kind}/${last.weather.form}`,
        `  耗时 ${Date.now() - started}ms`,
      ].join('\n') + '\n',
    );
  }
}

try {
  main();
} catch (err) {
  const detail = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
  process.stderr.write(`启动失败：${detail}\n\n${USAGE}\n`);
  process.exit(1);
}
