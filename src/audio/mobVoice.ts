/**
 * 生物音效的纯逻辑：音色分类与距离衰减。
 *
 * 播放实现在 `SoundEngine.mob`（WebAudio 合成）；这里不依赖 WebAudio，便于单测。
 * 实体类型表用 `EntityType.voice` 引用音色，未声明的生物不发声。
 */

/** 音色分类：按发声方式归类，同类生物共用一套合成参数 */
export type MobVoice = 'zombie' | 'skeleton' | 'creeper' | 'spider' | 'scorpion' | 'beast' | 'bird' | 'generic';

/** 触发时机：叫声 / 受伤 / 死亡 */
export type MobSoundKind = 'ambient' | 'hurt' | 'death';

/** 可闻距离（格）：超出即静音 */
export const MOB_SOUND_RANGE = 24;

/** 距离 → 音量系数：0 格为 1，线性衰减到可闻距离处为 0，超出 / 非法值为 0 */
export function mobSoundVolume(dist: number): number {
  if (!Number.isFinite(dist)) return 0;
  const d = Math.max(0, dist);
  return d >= MOB_SOUND_RANGE ? 0 : 1 - d / MOB_SOUND_RANGE;
}
