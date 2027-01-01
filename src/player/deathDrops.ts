/**
 * 死亡掉落的装备耐久暂存（v1.6.14「生存模式更新」S5）。
 *
 * 背景：掉落物载荷只带 `name` / `count`（联机协议帧与既有实现均如此），
 * 死亡时把甲槽装备变成可见掉落物后，原版口径的「耐久跟随物品」需要一条旁路把
 * 当前耐久带回拾取路径。这里用一个按物品 id 分队的先进先出队列做确定性暂存：
 *
 * - 生成死亡掉落物**之前**把每件装备的当前耐久 `stash`（此时装备状态还在）；
 * - 玩家拾取该 id 的掉落物时 `takeStashedDurability` 取回一条并写回装备耐久表；
 * - 同一 id 有多件（如两把同名剑）时按生成先后消费，不依赖随机与时序；
 * - 换世界 / 读档时 `clearDeathDrops` 全清，避免跨世界脏数据。
 *
 * 纯逻辑、无 three.js / DOM 依赖，便于单测。
 */

/** 单个 id 的待取回耐久上限：超出即丢弃最旧一条，防止异常路径下无界增长 */
const MAX_PER_ID = 8;
/** 暂存条目总数上限（按最旧插入顺序丢弃） */
const MAX_TOTAL = 256;

const pendingById = new Map<string, number[]>();
let total = 0;

/** 记录一件即将掉落的装备的当前耐久（id 为物品名，不含 `item:` 前缀） */
export function stashGearDurability(id: string, durability: number): void {
  if (!Number.isFinite(durability) || durability <= 0) return;
  const list = pendingById.get(id);
  const value = Math.floor(durability);
  if (!list) {
    pendingById.set(id, [value]);
    total += 1;
  } else {
    list.push(value);
    total += 1;
    while (list.length > MAX_PER_ID) {
      list.shift();
      total -= 1;
    }
  }
  while (total > MAX_TOTAL) {
    const oldest = pendingById.keys().next();
    if (oldest.done) break;
    const list = pendingById.get(oldest.value);
    if (!list || list.length === 0) {
      pendingById.delete(oldest.value);
      continue;
    }
    list.shift();
    total -= 1;
    if (list.length === 0) pendingById.delete(oldest.value);
  }
}

/** 拾取时取回一条暂存耐久；没有记录返回 undefined（普通掉落物走原路径） */
export function takeStashedDurability(id: string): number | undefined {
  const list = pendingById.get(id);
  if (!list || list.length === 0) return undefined;
  const value = list.shift();
  if (list.length === 0) pendingById.delete(id);
  total -= 1;
  return value;
}

/** 清空全部暂存（读档 / 新建世界 / 测试隔离用） */
export function clearDeathDrops(): void {
  pendingById.clear();
  total = 0;
}
