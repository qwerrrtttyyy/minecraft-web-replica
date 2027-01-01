import type { SoundMaterial } from '../../world/blocks';

/**
 * 音效引擎的结构端口：只暴露表现层真正会调用的成员。
 *
 * 为什么抽接口：真实 SoundEngine 用 WebAudio（AudioContext / GainNode）合成音效，
 * Node CLI 没有音频设备；把消费方类型从具体类放宽到本接口后，headless 侧注入
 * NullSound 空实现即可。浏览器路径仍传 SoundEngine，运行时行为完全不变。
 *
 * 成员按调用面收敛（player 全套动作音 + droppedItem 入水 / 拾取音），
 * 不收录 mob / explosion / 声景等本批未接线的方法。
 */
export interface SoundLike {
  /** UI / 通用提示音，freq 为 Hz */
  click(freq?: number): void;
  /** 挖掘：mat 决定基频，hardness 供未来差异化（当前引擎忽略） */
  dig(mat: SoundMaterial, hardness?: number): void;
  /** 熔炉烤熟 / 格挡命中的高频「叮」 */
  ding(): void;
  /** 进食两段咀嚼 */
  eat(): void;
  /** TNT 引信 */
  fuse(): void;
  /** 近战命中 */
  hit(): void;
  /** 放置方块 */
  place(mat: SoundMaterial): void;
  /** 入水水花 */
  splash(): void;
  /** 脚步，gain 为响度系数 */
  step(mat: SoundMaterial, gain?: number): void;
  /** 投掷篮球 */
  throwBall(): void;
}

/** headless 空音效：全部 no-op，不做任何音频资源申请 */
export class NullSound implements SoundLike {
  click(): void {}

  dig(): void {}

  ding(): void {}

  eat(): void {}

  fuse(): void {}

  hit(): void {}

  place(): void {}

  splash(): void {}

  step(): void {}

  throwBall(): void {}
}
