import { describe, expect, it } from 'vitest';
import { QualityGovernor, type QualityGovernorConfig } from '../src/gfx/qualityGovernor';

const base = (overrides: Partial<QualityGovernorConfig> = {}): QualityGovernorConfig => ({
  targetFps: 120,
  minScale: 0.4,
  maxScale: 1,
  maxTargetFps: 60,
  displayHzOverride: 60,
  ...overrides,
});

/** 喂 n 帧，返回最终倍率 */
const feed = (gov: QualityGovernor, frames: number, dtMs: number): number => {
  let scale = gov.scale;
  for (let i = 0; i < frames; i++) scale = gov.update(dtMs);
  return scale;
};

describe('QualityGovernor', () => {
  it('粗档：预热后连续超预算 300ms 降一档', () => {
    const gov = new QualityGovernor(base());
    // 7 帧预热（第 8 帧 p75 才就绪），之后 11 帧 × 25ms = 275ms，还差一点
    feed(gov, 7 + 11, 25);
    expect(gov.scale).toBe(1);
    // 第 12 个有效帧累计到 300ms：恰好降一档
    feed(gov, 1, 25);
    expect(gov.scale).toBe(0.85);
  });

  it('粗档：持续 40ms 帧最终停在 minScale，不越界', () => {
    const gov = new QualityGovernor(base());
    feed(gov, 400, 40);
    expect(gov.scale).toBe(0.4);
    expect(gov.scale).toBeGreaterThanOrEqual(0.4);
  });

  it('粗档：升档需要 3000ms 稳定，早 10ms 不升', () => {
    const gov = new QualityGovernor(base());
    feed(gov, 7 + 12, 25); // 降到 0.85
    expect(gov.scale).toBe(0.85);
    // 10ms 帧：7 帧预热 + 299 帧稳定 = 306 帧，累计 2990ms
    feed(gov, 7 + 299, 10);
    expect(gov.scale).toBe(0.85);
    feed(gov, 1, 10); // 累计 3000ms
    expect(gov.scale).toBe(1);
  });

  it('fine 模式保留旧语义：30ms 帧 450ms 后降 0.05', () => {
    const gov = new QualityGovernor(base({ stepMode: 'fine' }));
    // 7 帧预热 + 14 帧 × 30ms = 420ms
    feed(gov, 7 + 14, 30);
    expect(gov.scale).toBe(1);
    feed(gov, 1, 30); // 450ms
    expect(gov.scale).toBeCloseTo(0.95, 5);
  });

  it('移动端 60 帧上限：高刷屏也按 60 预算', () => {
    const gov = new QualityGovernor(base({ displayHzOverride: 120, targetFps: 120, maxTargetFps: 60 }));
    expect(gov.stats().effectiveTargetFps).toBe(60);
    expect(gov.stats().stepMode).toBe('coarse');
  });

  it('configure 钳到新档位，reset 回到上限', () => {
    const gov = new QualityGovernor(base());
    feed(gov, 400, 40); // 降到 0.4
    expect(gov.scale).toBe(0.4);
    gov.configure({ minScale: 0.7 });
    expect(gov.scale).toBe(0.7);
    gov.configure({ maxScale: 0.85 });
    expect(gov.scale).toBe(0.7); // 0.7 已是新档位表里的最近档，不强制升档
    gov.reset();
    expect(gov.scale).toBe(0.85);
    gov.configure({ maxScale: 1 });
    gov.reset();
    expect(gov.scale).toBe(1);
  });
});
