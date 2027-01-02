/**
 * 世界历法：昼夜时刻、累计游戏日与光照强度的**唯一纯逻辑真源**。
 *
 * 从 `gfx/sky.ts` 抽出（P0 headless 服务端）：渲染层（Sky）与全部玩法系统
 * （天气 / 生态 / 氛围 / AI 刷怪）必须共用同一条时间线，否则服务端与浏览器
 * 会在同一 seed 下跑出不同的季节与昼夜。本模块**不依赖 three.js / DOM**。
 */
import { clamp, smoothstep } from '../core/types';
import { sunHeightFactor } from '../gfx/atmosphere';

/** 太阳方向（单位向量）：x/z 为水平分量，y 为高度分量（模块内部每帧复用，不对外暴露可变别名） */
export interface SunDir {
  x: number;
  y: number;
  z: number;
}

export class WorldCalendar {
  /** 0=午夜 0.25=日出 0.5=正午 0.75=日落 */
  dayTime = 0.32;
  dayLength = 600;
  daylight = 1;
  /** 实验性玩法「昼夜循环」：false 时 dayTime 定格，太阳 / 光照停在当前时刻 */
  advanceTime = true;
  /**
   * 光影模型版本：true = 关键帧大气模型（默认），false = 改造前曲线。
   * 只影响太阳高度光强（sunHeight）的计算，进而影响云 / 雾的观感对照实验。
   */
  refined = true;
  /** 太阳高度光强 0~1（正午 1、地平线 0） */
  sunHeight = 1;
  /** 太阳仰角（-1..1）：调色 / 雾 / 云与日月朝向共用 */
  sunElev = 0;

  /** 本地累计时间：暂停期间 update 不被调用，恢复后云与星空不会跳变 */
  private elapsedTime = 0;
  /** 每帧复用的太阳方向，避免 update 内分配 */
  private readonly sunDir: SunDir = { x: 0, y: 1, z: 0.28 };

  /** 累计游戏日（从 0 开始）；季节 / 天气历法由此推导 */
  get dayCount(): number {
    return Math.floor(this.elapsedTime / this.dayLength);
  }

  /** 本地累计时间（秒）：月相 / 星闪等连续相位使用 */
  get elapsed(): number {
    return this.elapsedTime;
  }

  /** 读档回填时刻与累计天数，保证季节 / 月相与存档一致 */
  setTime(dayTime: number, dayCount: number): void {
    this.dayTime = clamp(dayTime, 0, 1);
    this.elapsedTime = Math.max(0, dayCount) * this.dayLength + this.dayTime * this.dayLength;
  }

  /** 太阳方向（单位向量，指向太阳） */
  get sunDirection(): SunDir {
    return this.sunDir;
  }

  /** 推进历法：只做纯数学计算，任何渲染副作用都由调用方（Sky.update）接管 */
  update(dt: number): void {
    this.elapsedTime += dt;
    // 昼夜冻结只停时间推进；连续相位（月相 / 星闪）用 elapsedTime，不受影响
    if (this.advanceTime) this.dayTime = (this.dayTime + dt / this.dayLength) % 1;
    const theta = (this.dayTime - 0.25) * Math.PI * 2;
    const dir = this.sunDir;
    dir.x = Math.cos(theta);
    dir.y = Math.sin(theta);
    dir.z = 0.28;
    const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
    dir.x /= len;
    dir.y /= len;
    dir.z /= len;
    this.sunElev = dir.y;
    this.daylight = smoothstep(-0.14, 0.16, this.sunElev);
    // 太阳高度光强：dusk / dawn 时天已变色，但地面必须一起暗下来，否则像贴滤镜
    this.sunHeight = this.refined ? sunHeightFactor(this.sunElev) : this.daylight;
  }
}
