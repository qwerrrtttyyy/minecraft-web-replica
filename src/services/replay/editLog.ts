/**
 * 联机编辑日志（v1.6.0-beta.3「基础协作」M1，纯逻辑，不含任何网络代码）。
 *
 * 设计目标与边界：
 *  - **序号定序**：同一格里后发生的写入覆盖先发生的。宿主为每条本机改动分配单调递增的
 *    `seq`，客户端按 `seq` 升序回放，因此不需要冲突解决（第一版明确不做）。
 *  - **可重放**：批次可能因重连被重复投递，也可能乱序到达。日志用 `seq` 去重，
 *    并用「世界当前值」做最终幂等——同格同值的重复投递由 `World.applyRemoteEdit()`
 *    返回 false 自然吸收，不会反复标脏。
 *  - **存档口径分离**：编辑带 `persist` 语义（玩家 / 持久编辑入库，火焰等系统瞬时写入不入库），
 *    回放时按同一口径调用世界写入，避免客户端把系统写入误记进自己的存档差分。
 *  - **零三方依赖**：只依赖 `BlockId` 类型与世界写入接口，Vitest 可直接消费。
 *
 * 尚未包含（后续里程碑）：WebRTC 传输、二进制帧编码（C/WASM codec）、断线续传、房间与快照。
 */
import type { BlockId, EditSource } from '../../core/types';
import { MAX_BLOCK_ID } from '../../world/blocks';

/** 一条联网编辑。字段顺序即概念顺序，M2 的二进制帧会沿用同一布局。 */
export interface NetEdit {
  /** 宿主侧单调序号，从 1 开始；0 为非法值 */
  readonly seq: number;
  /** `blockKey(x, y, z)` 形态的坐标串，与存档差分同构 */
  readonly k: string;
  readonly id: BlockId;
  /** `persist` 入存档差分；`system` 不入（火焰等瞬时系统写入） */
  readonly source: EditSource;
}

/** 回放目标的最小接口（`World` 天然满足；测试可用存根）。 */
export interface RemoteWorld {
  applyRemoteEdit(k: string, id: BlockId, opts?: { persist?: boolean }): boolean;
}

// 16 位方块 id：上限与区块存储（Uint16Array）同源，不再写死 255
const isBlockId = (id: unknown): id is BlockId =>
  typeof id === 'number' && Number.isInteger(id) && id >= 0 && id <= MAX_BLOCK_ID;

/** 已见 seq 集合的保留窗口：超出后裁掉远低于当前水位的旧值，避免长会话无界增长。 */
const SEEN_WINDOW = 4096;

export class EditLog {
  private seq = 0;
  /** 回放侧已应用到的最大 seq：小于等于它的都是过期条目 */
  private appliedThrough = 0;
  private readonly seen = new Set<number>();
  /** 已知但尚未收到的 seq 缺口；PROGRESS 上报最低缺口，让宿主补发 */
  private readonly gaps = new Set<number>();

  /** 回放侧已应用到的水位：小于等于它的 seq 都被视为过期条目 */
  get watermark(): number {
    return this.appliedThrough;
  }

  /**
   * 上报给宿主的「已连续应用水位」：存在缺口时报缺口前一条，而不是报最大 seq。
   * 这样即使 N+1 先到，宿主仍会从 N 开始补发，避免 N 永久缺失。
   */
  get have(): number {
    let lowest = Infinity;
    for (const seq of this.gaps) if (seq < lowest) lowest = seq;
    return Number.isFinite(lowest) ? lowest - 1 : this.appliedThrough;
  }

  /** 为本机主动改动分配序号（宿主侧调用；远端回放不走这里）。 */
  pushLocal(k: string, id: BlockId, source: EditSource): NetEdit {
    this.seq += 1;
    return { seq: this.seq, k, id, source };
  }

  /** 已分配的最大序号；0 表示还没有任何本机编辑（断线续传的起点）。 */
  get head(): number {
    return this.seq;
  }

  /**
   * v10：断线续传时把回放水位预置到 `have`（宿主已确认本端应用到的位置）。
   * 新建的回放会话据此只把 seq > have 的补发帧当作新编辑，而不会把缺口误登记成丢包。
   */
  seedAppliedThrough(have: number): void {
    if (!Number.isInteger(have) || have <= this.appliedThrough) return;
    this.appliedThrough = have;
    for (const s of [...this.gaps]) if (s <= have) this.gaps.delete(s);
  }

  /**
   * 回放一个远端批次。保证：
   *  1. 按 `seq` 升序应用（同格后者覆盖前者）；
   *  2. 重复的 `seq` 只应用一次（跨批次与批次内都生效）；
   *  3. 迟到的旧 seq（≤ 已应用水位）直接丢弃：否则网络乱序会让旧值覆盖新值，
   *     甚至在被 prune 遗忘后「复活」。
   *  4. 非法条目（seq 非正整数 / id 越界 / 坐标串为空）直接丢弃，不抛异常。
   *
   * @returns 真正改变了世界的条数（同值幂等命中不计入）
   */
  applyRemote(world: RemoteWorld, edits: readonly NetEdit[]): number {
    let applied = 0;
    const batch: NetEdit[] = [];
    for (const e of edits) {
      if (!e || !Number.isInteger(e.seq) || e.seq <= 0) continue;
      if (!isBlockId(e.id) || typeof e.k !== 'string' || e.k.length === 0) continue;
      // 水位过滤：过期条目既不重复应用，也不进 seen，避免 prune 之后死而复生；
      // 但它可能正是先前上报的缺口，必须清掉让 have 追平。
      if (e.seq <= this.appliedThrough) {
        this.gaps.delete(e.seq);
        continue;
      }
      if (this.seen.has(e.seq)) continue;
      batch.push(e);
    }
    batch.sort((a, b) => a.seq - b.seq);

    for (const e of batch) {
      // 迟到的缺口条目即使被水位过滤，也要把缺口清掉，让 have 追平
      this.gaps.delete(e.seq);
      if (e.seq <= this.appliedThrough) continue;
      if (this.seen.has(e.seq)) continue;
      this.seen.add(e.seq);
      this.gaps.delete(e.seq);
      const ok = world.applyRemoteEdit(e.k, e.id, { persist: e.source === 'persist' });
      if (ok) applied++;
      if (e.seq > this.appliedThrough + 1) {
        // 跳跃式 seq 说明前面丢包；最多登记 4096 个缺口，避免畸形帧撑爆内存
        for (let missing = this.appliedThrough + 1; missing < e.seq && this.gaps.size < 4096; missing++) {
          this.gaps.add(missing);
        }
      }
      this.appliedThrough = e.seq;
    }
    this.prune();
    return applied;
  }

  /** 长会话防护：只保留最近一段 seq，旧的重复投递不可能再出现。 */
  private prune(): void {
    if (this.seen.size <= SEEN_WINDOW) return;
    let max = 0;
    for (const s of this.seen) if (s > max) max = s;
    const floor = max - SEEN_WINDOW;
    for (const s of this.seen) if (s < floor) this.seen.delete(s);
  }
}
