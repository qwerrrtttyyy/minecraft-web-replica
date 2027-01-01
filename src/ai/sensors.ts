/**
 * 感知层共享类型（1.6.10-alpha.1「心智觉醒」）。
 *
 * 纯数据模块：不 import three / World / DOM，可脱离浏览器单测。
 */

/** 三维坐标。 */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** 邻近实体快照条目。 */
export interface NearbyEntity {
  id: number;
  typeId: string;
  pos: Vec3;
  /** 与感知者的距离（格） */
  distance: number;
  /** 是否幼体（繁殖系统产生）；缺省视为成体，兼容未注入该字段的旧 provider */
  baby?: boolean;
}

/** 声源：玩家行为产生，生物听觉查询。 */
export interface SoundCue {
  x: number;
  y: number;
  z: number;
  /** 传播半径（格）：超过此距离听不见 */
  loudness: number;
}

/**
 * 声源总线。
 *
 * 声源是「短时事件」而非状态：每帧由上层清理（clear），
 * 避免生物听见几秒前的旧脚步。总线本身与实体无关，可全局共用一个。
 */
export class SoundBus {
  private readonly cues: SoundCue[] = [];
  /** 最多保留的声源数，超出丢弃最旧的。 */
  private readonly capacity = 32;

  emit(cue: SoundCue): void {
    this.cues.push({ x: cue.x, y: cue.y, z: cue.z, loudness: cue.loudness });
    if (this.cues.length > this.capacity) this.cues.shift();
  }

  list(): readonly SoundCue[] {
    return this.cues;
  }

  clear(): void {
    this.cues.length = 0;
  }

  /** 距离给定位置最近、且在其听觉半径内的声源；听不见返回 null。 */
  nearest(pos: Vec3, range: number): SoundCue | null {
    let best: SoundCue | null = null;
    let bestDistance = Infinity;
    for (const cue of this.cues) {
      const d = Math.hypot(cue.x - pos.x, cue.y - pos.y, cue.z - pos.z);
      if (d > Math.max(range, cue.loudness)) continue;
      if (d < bestDistance) {
        bestDistance = d;
        best = cue;
      }
    }
    return best;
  }
}

/** 感知快照：一次感知周期的结果，就地复用不重新分配。 */
export interface SensorSnapshot {
  vision: {
    /** 综合视线结果：视野内 + 无遮挡 */
    visible: boolean;
    /** 是否落在视野扇形内（即使被遮挡） */
    inFov: boolean;
    /** 是否被方块遮挡 */
    blocked: boolean;
    distance: number;
  };
  hearing: {
    heard: boolean;
    loudness: number;
    distance: number;
  };
  nearby: NearbyEntity[];
  hazard: {
    inWater: boolean;
    underSky: boolean;
    /** 0（正午）~1（深夜） */
    darkness: number;
    /** 附近是否有危险方块（岩浆 / 火） */
    hazardNear: boolean;
    /** 0~1：脚下方块悬空深度带来的坠落风险 */
    fallRisk: number;
  };
}

/** 新建一份零值感知快照。 */
export function createSensorSnapshot(): SensorSnapshot {
  return {
    vision: { visible: false, inFov: false, blocked: false, distance: Infinity },
    hearing: { heard: false, loudness: 0, distance: Infinity },
    nearby: [],
    hazard: { inWater: false, underSky: true, darkness: 0, hazardNear: false, fallRisk: 0 },
  };
}

/** 就地复位快照字段，供每 tick 复用同一对象（零分配）。 */
export function resetSensorSnapshot(s: SensorSnapshot): void {
  s.vision.visible = false;
  s.vision.inFov = false;
  s.vision.blocked = false;
  s.vision.distance = Infinity;
  s.hearing.heard = false;
  s.hearing.loudness = 0;
  s.hearing.distance = Infinity;
  s.nearby.length = 0;
  s.hazard.inWater = false;
  s.hazard.underSky = true;
  s.hazard.darkness = 0;
  s.hazard.hazardNear = false;
  s.hazard.fallRisk = 0;
}
