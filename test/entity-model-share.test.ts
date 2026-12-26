import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { clearModelResourceCache, modelResourceStats } from '../src/entity/modelResources';
import {
  buildBee,
  buildChicken,
  buildCod,
  buildCow,
  buildCrab,
  buildCreeper,
  buildParrot,
  buildPig,
  buildPufferfish,
  buildRabbit,
  buildSalmon,
  buildSheep,
  buildSkeleton,
  buildSpider,
  buildSquid,
  buildTrader,
  buildTropicalFish,
  buildVillager,
  buildZombie,
  PlayerModel,
} from '../src/entity/models';

// Vitest node 环境无 DOM：modelResources.sharedCanvasTexture 仅在构造带贴图的模型
//（玩家史蒂夫头、篮球）时触及 document。此处提供最小 stub，供测试用；
// 真实浏览器环境使用原生 document，此 stub 不会被启用。
if (typeof document === 'undefined') {
  (
    globalThis as unknown as {
      document: { createElement: () => HTMLCanvasElement };
    }
  ).document = {
    createElement: () =>
      ({
        width: 8,
        height: 8,
        getContext: () =>
          ({
            fillStyle: '',
            fillRect: () => {},
          }) as unknown as CanvasRenderingContext2D,
      }) as unknown as HTMLCanvasElement,
  };
}

// 热带鱼按随机调色板取色，固定 Math.random 使两轮建造选同一配色，
// 否则材质统计会随抽样而增长（非共享问题）。
Math.random = () => 0;

const mobBuilders = [
  buildPig,
  buildSheep,
  buildZombie,
  buildSkeleton,
  buildCow,
  buildChicken,
  buildRabbit,
  buildCreeper,
  buildSpider,
  buildSquid,
  buildBee,
  buildCod,
  buildSalmon,
  buildTropicalFish,
  buildPufferfish,
  buildCrab,
  buildParrot,
  buildVillager,
  buildTrader,
];

const meshesOf = (group: THREE.Group): THREE.Mesh[] => {
  const out: THREE.Mesh[] = [];
  group.traverse((o) => {
    const m = o as unknown as THREE.Mesh & { isMesh?: boolean };
    if (m.isMesh) out.push(m as THREE.Mesh);
  });
  return out;
};

const materialsOf = (group: THREE.Group): THREE.Material[] => {
  const out: THREE.Material[] = [];
  for (const m of meshesOf(group)) {
    const mat = m.material;
    if (Array.isArray(mat)) out.push(...mat);
    else if (mat) out.push(mat);
  }
  return out;
};

const blackLambert = (group: THREE.Group): THREE.MeshLambertMaterial | undefined => {
  for (const m of materialsOf(group)) {
    if (m instanceof THREE.MeshLambertMaterial && m.color.getHex() === 0x1a1a1a) return m;
  }
  return undefined;
};

describe('entity-model-share', () => {
  it('同一模型多次 build 共享 geometry 与 material（逐个 mesh 严格相等）', () => {
    const a = buildPig();
    const b = buildPig();
    const ma = meshesOf(a.group);
    const mb = meshesOf(b.group);
    expect(ma.length).toBe(mb.length);
    for (let i = 0; i < ma.length; i++) {
      expect(ma[i].geometry).toBe(mb[i].geometry);
      expect(ma[i].material).toBe(mb[i].material);
    }
  });

  it('猪与羊的黑色眼睛 Lambert 材质为同一实例', () => {
    const eyePig = blackLambert(buildPig().group);
    const eyeSheep = blackLambert(buildSheep().group);
    expect(eyePig).toBeDefined();
    expect(eyeSheep).toBeDefined();
    expect(eyePig).toBe(eyeSheep);
  });

  it('全部内置模型两轮建造，第二轮资源统计不再增长', () => {
    const once = () => {
      for (const build of mobBuilders) build();
      new PlayerModel();
    };
    once();
    const afterFirst = modelResourceStats();
    once();
    const afterSecond = modelResourceStats();
    expect(afterSecond.geometries).toBe(afterFirst.geometries);
    expect(afterSecond.materials).toBe(afterFirst.materials);
    expect(afterSecond.textures).toBe(afterFirst.textures);
    // 至少缓存了一些资源，确保断言有意义
    expect(afterFirst.geometries).toBeGreaterThan(0);
    expect(afterFirst.materials).toBeGreaterThan(0);
  });

  it('clearModelResourceCache 后统计归零，再次 build 产出新引用', () => {
    const pig1 = buildPig();
    const body1 = meshesOf(pig1.group)[0];
    clearModelResourceCache();
    expect(modelResourceStats()).toEqual({ geometries: 0, materials: 0, textures: 0 });
    const pig2 = buildPig();
    const body2 = meshesOf(pig2.group)[0];
    expect(body2.geometry).not.toBe(body1.geometry);
    expect(modelResourceStats().geometries).toBeGreaterThan(0);
  });

  it('热带鱼随机调色板不破坏缓存并能返回模型', () => {
    const statsBefore = modelResourceStats();
    const fish = buildTropicalFish();
    expect(fish.group).toBeInstanceOf(THREE.Group);
    expect(fish.group.children.length).toBeGreaterThan(0);
    const statsAfter = modelResourceStats();
    expect(statsAfter.geometries).toBeGreaterThanOrEqual(statsBefore.geometries);
    expect(statsAfter.materials).toBeGreaterThanOrEqual(statsBefore.materials);
  });
});
