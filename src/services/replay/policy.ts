/**
 * 联机世界模拟策略（v1.6.0-beta.3）。
 *
 * 基础协作里**宿主是唯一权威**：火焰蔓延、作物生长、沙砾下落、TNT 引爆这些会改世界的
 * 确定性系统只在宿主侧推进，它们造成的方块改动经 `editHook` 正常广播给访客。
 *
 * 如果访客也本地跑同一套模拟，两端会各长出一条时间线：同一株作物两边都长、
 * 同一次塌陷两边各自结算，最后互相对不上。所以访客侧把 `simulateWorldSystems`
 * 置为 false——世界变化只从网络来。
 *
 * 该策略由 `MultiplayerLink` 在加入房间时改写、离开时归还；主循环每帧读取，
 * 单人游戏下恒为 true，行为与未安装本功能时一致。
 */
export interface WorldSimulationPolicy {
  /**
   * 本机是否推进确定性世界系统（火焰 / 植物 / 下落 / TNT）。
   * 联机访客必须为 false。
   */
  simulateWorldSystems: boolean;
}

/** 全局单例：默认 true（单机 / 宿主） */
export const worldSimulationPolicy: WorldSimulationPolicy = {
  simulateWorldSystems: true,
};

/** 原子式占用：记录原值，供归还时精确复原（避免踩掉别的占用者） */
export function acquireWorldSimulation(v: boolean): () => void {
  const previous = worldSimulationPolicy.simulateWorldSystems;
  worldSimulationPolicy.simulateWorldSystems = v;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    // 只有当前值仍是我们设的那个才归还（期间可能已被他人改掉）
    if (worldSimulationPolicy.simulateWorldSystems === v) {
      worldSimulationPolicy.simulateWorldSystems = previous;
    }
  };
}
