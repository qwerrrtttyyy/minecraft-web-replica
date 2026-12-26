import type { BiomeProfile } from '../../src/world/generator';

// 故意漏 caneChance：期望 tsc 报错 TS2741（负向守卫，不参与主 typecheck）
export const bad: BiomeProfile = {
  surface: 'stone',
  filler: 'stone',
  plants: [],
  clayChance: 0,
  cactusChance: 0,
};
