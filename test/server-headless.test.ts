/**
 * Headless 服务端回归（P0）。
 *
 * 钉住三件事：
 * 1. **确定性**：同一 seed + 同一拍数 → 快照逐字段一致（随机一律走确定性哈希）；
 * 2. **完整模拟**：历法 / 游玩时间 / 区块生成 / 生态追踪随拍推进，且不泄漏脏标记；
 * 3. **输入通道**：命令通道经 SyntheticInput 注入后能驱动玩家（移动 / 视角）。
 */
import { describe, expect, it } from 'vitest';
import { createHost, type GameHost } from '../src/server/host';
import { collectSnapshot } from '../src/server/state';

const DT = 1 / 30;

function run(seed: number, ticks: number, opts: { radius?: number; gameMode?: 'creative' | 'survival' } = {}) {
  const host = createHost({ seed, gameMode: opts.gameMode ?? 'creative', radius: opts.radius ?? 4 });
  host.preload();
  for (let i = 0; i < ticks; i++) host.step(DT);
  return { host, snap: collectSnapshot(host, ticks) };
}

describe('headless server', () => {
  it('同一 seed 的模拟逐位可复现（快照相等）', () => {
    const a = run(1234, 240);
    const b = run(1234, 240);
    expect(b.snap).toEqual(a.snap);
    // 世界态也一致（编辑数 / 区块数）
    expect(b.host.world.edits.size).toBe(a.host.world.edits.size);
    expect(b.host.world.chunks.size).toBe(a.host.world.chunks.size);
  });

  it('不同 seed 生成不同地形', () => {
    const a = run(1, 60);
    const b = run(2, 60);
    // 出生点下方地表高度来自生成器：种子不同则高度分布不同
    const heights = (h: GameHost) => Array.from({ length: 24 }, (_, i) => h.world.surfaceHeight(i - 12, 0)).join(',');
    expect(heights(b.host)).not.toBe(heights(a.host));
  });

  it('世界随拍推进：历法 / 游玩时间 / 生态追踪', () => {
    const { snap } = run(7, 300);
    expect(snap.time.play).toBeGreaterThan(0);
    expect(snap.time.dayTime).not.toBe(0.32);
    expect(snap.time.dayCount).toBeGreaterThanOrEqual(0);
    expect(snap.world.generatedChunks).toBeGreaterThan(0);
    expect(snap.botany.tracked).toBeGreaterThanOrEqual(0);
  });

  it('脏队列不会随时间单调堆积（headless 无网格消费者）', () => {
    const { snap } = run(9, 600);
    expect(snap.world.pendingDirty).toBeLessThanOrEqual(50);
  });

  it('合成输入驱动玩家移动与视角', () => {
    const host = createHost({ seed: 5, radius: 4 });
    host.preload();
    const before = { x: host.player.pos.x, z: host.player.pos.z, yaw: host.player.yaw };
    host.input.enabled = true;
    const forwardCode = host.input.getBinding('forward');
    host.input.setKey(forwardCode, true);
    host.input.addLook(120, 0);
    for (let i = 0; i < 60; i++) host.step(DT);
    host.input.setKey(forwardCode, false);
    expect(Math.hypot(host.player.pos.x - before.x, host.player.pos.z - before.z)).toBeGreaterThan(0.5);
    expect(host.player.yaw).not.toBe(before.yaw);
  });

  it('爆炸结算产出事件并标脏（无渲染依赖）', () => {
    const host = createHost({ seed: 11, radius: 4, gameMode: 'survival' });
    host.preload();
    let explosions = 0;
    host.services.events.on('explosion', () => {
      explosions++;
    });
    const y = Math.floor(host.player.pos.y) - 1;
    host.session.explode(Math.floor(host.player.pos.x), y, Math.floor(host.player.pos.z), 2);
    expect(explosions).toBe(1);
    expect(host.dirty.value).toBe(true);
  });

  it('快照可 JSON 序列化（无 NaN / undefined 字段）', () => {
    const { snap } = run(21, 120);
    const text = JSON.stringify(snap);
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('undefined');
    expect(JSON.parse(text).seed).toBe(21);
  });
});
