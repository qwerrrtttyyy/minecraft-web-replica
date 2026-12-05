/**
 * 流浪商人刷新纯逻辑（1.6.3-alpha.1「村民与村庄」）。
 *
 * 与村民一样，刷新判定**全部走确定性哈希**：同一 (seed, 游戏内时刻) 必须永远
 * 得到同一个到访窗口与同一个落点。不用 Math.random，也不用 Date.now——
 * 时间基准是 `world.playTime`（累计游玩秒数，暂停 / 菜单 / loading 不流失），这样重进世界 / 联机两端看到同一位商人，
 * 报价 key（见 villageOfferKey）也不会因为会话重建而漂移。
 *
 * 本模块是纯函数模块：不 import three / World / DOM，可直接进 Vitest。
 */
import { TRADER } from './tuning';
import { villageHash } from './village';

/** 到访窗口序号：每 cooldown 秒一个候选窗口 */
export function traderSlot(now: number): number {
  return Math.max(0, Math.floor(Math.max(0, now) / TRADER.cooldown));
}

export interface TraderWindow {
  /** 窗口序号（也是该次到访的 stable serial，报价按它派生） */
  slot: number;
  /** 窗口开始的游戏时刻 */
  start: number;
  /** 本次到访是否出现（同一 seed + slot 恒等） */
  appears: boolean;
  /** 到访结束时刻（start + lifetime），到点自行离开 */
  end: number;
  /** 生成方位角 [0, 2π)，供落点确定性选取 */
  angle: number;
}

/** 某个游戏时刻所属的到访窗口状态 */
export function traderWindow(seed: number, now: number): TraderWindow {
  const slot = traderSlot(now);
  const start = slot * TRADER.cooldown;
  return {
    slot,
    start,
    appears: villageHash(seed, slot, 0x7e21) < TRADER.chance,
    end: start + TRADER.lifetime,
    angle: villageHash(seed, slot, 0x7e22) * Math.PI * 2,
  };
}

/**
 * 到访商人的确定性落点：以玩家为圆心、在 [spawnMin, spawnMax] 环形带内取一点。
 * 只负责坐标，落地校验（地面高度 / 上方无方块 / 非水）由实体层做。
 */
export function traderSpawnPoint(seed: number, slot: number, px: number, pz: number): { x: number; z: number } {
  const win = traderWindow(seed, slot * TRADER.cooldown);
  const dist = TRADER.spawnMin + villageHash(seed, slot, 0x7e23) * (TRADER.spawnMax - TRADER.spawnMin);
  return {
    x: px + Math.cos(win.angle) * dist,
    z: pz + Math.sin(win.angle) * dist,
  };
}
