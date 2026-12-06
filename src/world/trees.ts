/**
 * 树种形状构建器（纯逻辑，无 World / DOM 依赖）。
 *
 * 地形阶段与生态引擎共用同一份形状：
 * - 生成器按世界坐标随机出树种与高度，再把相对方块裁剪进当前区块；
 * - 树苗随机刻后直接用同一份形状写入世界。
 * 两条路径因此不会出现「自然树」和「树苗长出的树」两种树形。
 */
export type TreeSpecies =
  | 'oak'
  | 'birch'
  | 'spruce'
  | 'acacia'
  | 'cherry'
  | 'palm'
  | 'mangrove'
  | 'dead'
  | 'oasis_palm';

export interface TreeBlock {
  dx: number;
  dy: number;
  dz: number;
  kind: 'log' | 'leaves';
}

/** 树种对应的树干高度范围（含端点，单位：格） */
export const TREE_TRUNK: Readonly<Record<TreeSpecies, readonly [number, number]>> = {
  oak: [4, 6],
  // 白桦比橡树更高：树干 6~9，配合窄冠形成细高剪影
  birch: [6, 9],
  spruce: [6, 9],
  acacia: [5, 7],
  cherry: [6, 8],
  // 棕榈：细高裸干，树冠只占顶部两层
  palm: [5, 7],
  // 红树：矮主干 + 支柱根，树冠低矮宽平
  mangrove: [4, 6],
  // 枯木（荒芜的大陆）：短扭曲主干，仅枝端挂稀疏枯叶
  dead: [3, 5],
  // 绿洲棕榈（沙漠与绿洲）：比棕榈更矮壮，冠层密一档（临水绿洲的标志性树）
  oasis_palm: [5, 8],
};

export function treeTrunkHeight(species: TreeSpecies, rng: () => number): number {
  const [min, max] = TREE_TRUNK[species];
  return min + Math.floor(rng() * (max - min + 1));
}

/**
 * 构建一棵树：dy 以树干基部为 0，返回相对坐标列表。
 * 先输出树干再输出树叶，写入方按 kind 处理覆盖规则即可。
 */
export function buildTree(species: TreeSpecies, rng: () => number, trunk = treeTrunkHeight(species, rng)): TreeBlock[] {
  const out: TreeBlock[] = [];
  for (let dy = 0; dy < trunk; dy++) out.push({ dx: 0, dy, dz: 0, kind: 'log' });

  if (species === 'spruce') {
    // 云杉：典型针叶树圆锥。自下而上逐层收窄（半径 2→1），四角随机镂空避免方块感，
    // 顶部补一片顶叶形成尖顶；整体细长挺拔，是五种树里最高的轮廓。
    for (let dy = 2; dy <= trunk; dy++) {
      const fromTop = trunk - dy;
      const rad = fromTop <= 1 ? 1 : 2;
      const inner = fromTop <= 2;
      for (let dx = -rad; dx <= rad; dx++) {
        for (let dz = -rad; dz <= rad; dz++) {
          const corner = Math.abs(dx) === rad && Math.abs(dz) === rad;
          if (corner && rng() < 0.6) continue;
          if (inner && Math.abs(dx) === rad && Math.abs(dz) === rad) continue;
          out.push({ dx, dy, dz, kind: 'leaves' });
        }
      }
    }
    out.push({ dx: 0, dy: trunk + 1, dz: 0, kind: 'leaves' });
    return out;
  }

  if (species === 'acacia') {
    // 金合欢：稀树草原的平顶伞盖。树冠集中在树干顶端两层，半径 3→2 且四角全空，
    // 层缘再随机镂空，形成「一根干撑一片扁伞」的独特造型，不与任何圆冠混淆。
    for (const [dy, rad] of [
      [trunk, 3],
      [trunk + 1, 2],
    ] as const) {
      for (let dx = -rad; dx <= rad; dx++) {
        for (let dz = -rad; dz <= rad; dz++) {
          const edge = Math.abs(dx) === rad || Math.abs(dz) === rad;
          if (Math.abs(dx) === rad && Math.abs(dz) === rad) continue;
          if (edge && rng() < 0.25) continue;
          out.push({ dx, dy, dz, kind: 'leaves' });
        }
      }
    }
    return out;
  }

  if (species === 'cherry') {
    // 樱花：比橡树更高大的饱满圆冠。半径 3 连续三层、半径 2 两层，顶部再补一片顶叶；
    // 整体比橡树冠更高更厚，配合粉色树叶在远景上也能一眼区分。
    for (let dy = trunk - 2; dy <= trunk + 2; dy++) {
      const rad = dy >= trunk + 1 ? 2 : 3;
      for (let dx = -rad; dx <= rad; dx++) {
        for (let dz = -rad; dz <= rad; dz++) {
          if (Math.abs(dx) === rad && Math.abs(dz) === rad && (dy >= trunk || rng() < 0.5)) continue;
          out.push({ dx, dy, dz, kind: 'leaves' });
        }
      }
    }
    out.push({ dx: 0, dy: trunk + 3, dz: 0, kind: 'leaves' });
    return out;
  }

  if (species === 'birch') {
    // 白桦：细高主干 + 窄长渐尖冠。冠幅只有 1~2 格（橡树中段达 3 格），
    // 从 trunk-3 起逐层收紧、顶端收成单点，形成竖直尖塔剪影，不再与橡树共用圆冠。
    for (let dy = trunk - 3; dy <= trunk; dy++) {
      const rad = dy <= trunk - 2 ? 2 : 1;
      for (let dx = -rad; dx <= rad; dx++) {
        for (let dz = -rad; dz <= rad; dz++) {
          if (rad === 2 && Math.abs(dx) === 2 && Math.abs(dz) === 2 && rng() < 0.5) continue;
          out.push({ dx, dy, dz, kind: 'leaves' });
        }
      }
    }
    out.push({ dx: 0, dy: trunk + 1, dz: 0, kind: 'leaves' });
    return out;
  }

  if (species === 'palm') {
    // 棕榈：细高裸干 + 顶部散开的羽状叶冠。冠层不铺满圆冠：
    // 顶端 1 片 + 四条主臂（远端偶尔上翘）+ 随机二级臂，留出「伞骨」轮廓。
    out.push({ dx: 0, dy: trunk + 1, dz: 0, kind: 'leaves' });
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      out.push({ dx, dy: trunk, dz, kind: 'leaves' });
      out.push({ dx: dx * 2, dy: trunk, dz: dz * 2, kind: 'leaves' });
      if (rng() < 0.5) out.push({ dx: dx * 2, dy: trunk + 1, dz: dz * 2, kind: 'leaves' });
    }
    for (const [dx, dz] of [
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
    ] as const) {
      if (rng() < 0.5) out.push({ dx, dy: trunk, dz, kind: 'leaves' });
    }
    return out;
  }

  if (species === 'mangrove') {
    // 红树：基部交错支柱根 + 低矮宽冠。支柱根是斜向原木（只落空气位），
    // 树冠集中在 trunk-1~trunk+1 三层，半径 2→1，整体贴水低平。
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      if (rng() < 0.7) out.push({ dx, dy: 0, dz, kind: 'log' });
    }
    for (let dy = trunk - 1; dy <= trunk + 1; dy++) {
      const rad = dy <= trunk ? 2 : 1;
      for (let dx = -rad; dx <= rad; dx++) {
        for (let dz = -rad; dz <= rad; dz++) {
          if (Math.abs(dx) === rad && Math.abs(dz) === rad && rng() < 0.5) continue;
          out.push({ dx, dy, dz, kind: 'leaves' });
        }
      }
    }
    return out;
  }

  if (species === 'dead') {
    // 枯木（荒芜的大陆）：裸露的断木残株。主干由基座循环给出（直干），
    // 这里只补「斜出残枝 + 中段折位」：中段补一格错位原木让干身显出扭曲，
    // 顶部 2~3 根斜向残枝，枝端挂 1 格稀疏枯叶，偶有两层——
    // 远看是枯而不倒的残株，与任何圆冠 / 伞冠剪影都不混淆。
    const lean = rng() < 0.5 ? 1 : -1;
    // 中段折位：干身向一侧错一格（与残枝同侧，更像被风折断）
    out.push({ dx: lean, dy: Math.floor(trunk / 2), dz: 0, kind: 'log' });
    const branchCount = 2 + (rng() < 0.5 ? 1 : 0);
    for (let b = 0; b < branchCount; b++) {
      const dy = trunk - 1 - (b % 2);
      const dx = (b === 0 ? 1 : b === 1 ? -1 : lean) * (1 + (rng() < 0.5 ? 1 : 0));
      out.push({ dx, dy, dz: 0, kind: 'log' });
      // 枝端枯叶：单格小簇，偶有两层
      out.push({ dx, dy: dy + 1, dz: 0, kind: 'leaves' });
      if (rng() < 0.35) out.push({ dx, dy: dy + 2, dz: 0, kind: 'leaves' });
    }
    // 主干顶端的残叶
    if (rng() < 0.6) out.push({ dx: 0, dy: trunk, dz: 0, kind: 'leaves' });
    return out;
  }

  if (species === 'oasis_palm') {
    // 绿洲棕榈（沙漠与绿洲）：比棕榈更壮的主干 + 更密的羽状冠（临水绿洲标志树）。
    // 主干 5~8 格；顶端 1 片 + 四条主臂 + 二级臂 + 对角叶，冠层密一档，伞骨更饱满。
    out.push({ dx: 0, dy: trunk + 1, dz: 0, kind: 'leaves' });
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      out.push({ dx, dy: trunk, dz, kind: 'leaves' });
      out.push({ dx: dx * 2, dy: trunk, dz: dz * 2, kind: 'leaves' });
      out.push({ dx: dx * 2, dy: trunk + 1, dz: dz * 2, kind: 'leaves' });
    }
    for (const [dx, dz] of [
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
    ] as const) {
      out.push({ dx, dy: trunk, dz, kind: 'leaves' });
      if (rng() < 0.5) out.push({ dx: dx * 2, dy: trunk, dz: dz * 2, kind: 'leaves' });
    }
    return out;
  }

  // 橡树：粗短主干 + 宽圆阔冠。树冠从 trunk-3 就向外铺开，中段半径 3，
  // 层缘仅轻微镂空，整体低矮宽厚；与白桦的窄尖冠形成明确反差。
  const crownLayers = [
    [-3, 2],
    [-2, 3],
    [-1, 3],
    [0, 2],
    [1, 2],
    [2, 1],
  ] as const;
  for (const [dyOffset, rad] of crownLayers) {
    const dy = trunk + dyOffset;
    for (let dx = -rad; dx <= rad; dx++) {
      for (let dz = -rad; dz <= rad; dz++) {
        const corner = Math.abs(dx) === rad && Math.abs(dz) === rad;
        if (corner && (rad === 1 || rng() < 0.35)) continue;
        out.push({ dx, dy, dz, kind: 'leaves' });
      }
    }
  }
  return out;
}
