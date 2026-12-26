// biome-ignore-all lint/suspicious/noExplicitAny: TSL 节点表达式无上游类型，由图构建器运行期校验
/**
 * TSL 节点材质（WebGPU 技术更新 · 阶段 1）。
 *
 * 把 WebGL 侧 5 类 GLSL 字符串注入逐项重写成节点图：
 *   1. 图集平铺（aTileOrigin + fract(uv) × uTileSize）
 *   2. 烘焙光照 / 昼夜天空光 / 群系染色（aLight / aTint / aShade）
 *   3. 植物风摆（aSway + 风向 / 强度 / 阵风）
 *   4. 水面：顶点微波 + 灵动视效 fresnel / 天空反射 / 日月 glint
 *   5. 渐变天穹（太阳光晕 / 地平线霞光 / 蓝噪声抖动）
 *
 * 设计约束：
 * - 只依赖 `three/webgpu` 的 TSL，默认构建由 vite 别名换成本文件的 stub，
 *   不把 WebGPU 代码内联进单文件产物。
 * - uniform 用访问器链接到调用方原有的 `{ value }` holder，业务层照旧每帧写值，
 *   不需要知道后端。
 * - 材质对外仍是 `THREE.Material` 形状，ChunkManager / Sky 的装配代码不改逻辑。
 */

import * as THREE from 'three';
import {
  abs,
  attribute,
  cameraPosition,
  clamp,
  cos,
  dFdx,
  dFdy,
  dot,
  exp,
  Fn,
  float,
  floor,
  fract,
  length,
  MeshBasicNodeMaterial,
  max,
  min,
  mix,
  modelWorldMatrix,
  normalize,
  positionLocal,
  positionWorld,
  pow,
  reflect,
  screenCoordinate,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/webgpu';
import type {
  ChunkChannel,
  ChunkMaterialDeps,
  MaterialFactories,
  SkyMaterialDeps,
  UniformHolder,
} from '../materialBackend';
import { setMaterialFactories } from '../materialBackend';

/** 节点图里没有强类型，用别名标明「这里是 TSL 节点表达式」 */
type N = any;

/**
 * 把 TSL uniform 节点链接到业务层原有的 holder。
 * three 的 UniformNode 直接把 value 存成实例属性，覆盖成访问器后，
 * 每帧 builder 读到的都是 holder 的当前值（number 与 Color/Vector 均适用）。
 */
function link<T>(holder: UniformHolder<T>, nodeType: string): N {
  const node: N = uniform(holder.value, nodeType);
  Object.defineProperty(node, 'value', {
    get: () => holder.value,
    set: (v: T) => {
      holder.value = v;
    },
    configurable: true,
    enumerable: true,
  });
  return node;
}

/** 顶点阶段的世界坐标：与 GLSL 的 `(modelMatrix * vec4(position,1.0)).xyz` 同义 */
const worldPos = (): N => modelWorldMatrix.mul(vec4(positionLocal, 1.0)).xyz;

/** GLSL foliageHash：普通 TS 函数返回节点表达式，避免 Fn.setLayout 的运行期约束 */
function foliageHash(p: N): N {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  p3.addAssign(dot(p3, p3.yzx.add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
}

function foliageNoise(p: N): N {
  const i = floor(p);
  const f = fract(p).toVar();
  f.assign(f.mul(f).mul(float(3.0).sub(f.mul(2.0))));
  return mix(
    mix(foliageHash(i), foliageHash(i.add(vec2(1.0, 0.0))), f.x),
    mix(foliageHash(i.add(vec2(0.0, 1.0))), foliageHash(i.add(vec2(1.0, 1.0))), f.x),
    f.y,
  );
}

function foliageTint(wxz: N): N {
  const band = foliageNoise(wxz.mul(0.012));
  const patchN = foliageNoise(wxz.mul(0.055).add(17.3));
  const cool = vec3(0.72, 1.06, 0.7);
  const base = vec3(0.92, 1.18, 0.58);
  const warm = vec3(1.12, 1.14, 0.5);
  const t = mix(cool, base, smoothstep(0.25, 0.62, band));
  return mix(t, warm, smoothstep(0.58, 0.88, band)).mul(float(1.0).sub(patchN.mul(0.1)));
}

/** 图集平铺采样：对应 tiledAtlas.ts 的 TILED_MAP_FRAGMENT */
function tiledSample(deps: ChunkMaterialDeps, tileSize: N): N {
  const origin = attribute('aTileOrigin', 'vec2');
  const tiledUv = origin.add(uv().fract().mul(tileSize));
  return texture(deps.texture, tiledUv);
}

/** 通道公共属性；GLSL 侧的 opacity 直接折进 colorNode.a，material.opacity 保持 1 */
function makeMaterial(opts: {
  transparent: boolean;
  opacityInAlpha: number;
  alphaTest: number;
  depthWrite: boolean;
  side: THREE.Side;
}): { mat: MeshBasicNodeMaterial; opacity: N } {
  const mat = new MeshBasicNodeMaterial();
  mat.lights = false; // 对应 MeshBasicMaterial：不参与灯光
  mat.fog = true;
  mat.transparent = opts.transparent;
  mat.opacity = 1;
  mat.alphaTest = opts.alphaTest;
  mat.depthWrite = opts.depthWrite;
  mat.depthTest = true;
  mat.side = opts.side;
  return { mat, opacity: float(opts.opacityInAlpha) };
}

/** 注入光照 / 染色：对应 injectLight 的 fragment 注入（vSway 按通道决定） */
function applyLightTint(rgb: N, u: ChunkUniforms, withSway: boolean): N {
  const vTint = attribute('aTint', 'float');
  const vShade = attribute('aShade', 'float');
  const wp = positionWorld;
  const vSway = withSway ? attribute('aSway', 'float') : float(0);

  // 花朵逐株色相抖动（GLSL 的 if (flowerMask > 0.5) 用 0/1 掩码等价表达）
  const flowerMask = step(0.01, vSway).mul(float(1.0).sub(step(0.5, vTint)));
  const fh = fract(sin(wp.xz.mul(3.0).floor().dot(vec2(41.7, 289.3))).mul(43758.5453));
  const flowerTint = vec3(fh.mul(0.12).add(0.94), fh.mul(0.06).add(0.96), float(1.02).sub(fh.mul(0.06)));
  let out = rgb.mul(mix(vec3(1.0), flowerTint, flowerMask));

  const unlit = step(1.5, vTint);
  const folMx = max(out.r, max(out.g, out.b));
  const folMn = min(out.r, min(out.g, out.b));
  const sat = folMx.sub(folMn).div(max(folMx, 0.00001));
  const folMask = float(1.0)
    .sub(unlit)
    .mul(step(0.5, vTint))
    .mul(float(1.0).sub(smoothstep(0.1, 0.22, sat)));

  const skyPart = u.light.x.mul(u.daylight);
  const lit = max(skyPart, u.light.y);
  const blockLit = smoothstep(0.0, 0.08, u.light.y.sub(skyPart));
  const skyTint = mix(vec3(0.56, 0.65, 0.94), vec3(1.0), clamp(u.daylight.mul(1.35), 0.0, 1.0));
  const lightTint = mix(skyTint.mul(u.sunTint), vec3(1.0), blockLit);
  const shaded = vShade.mul(float(0.07).add(lit.mul(0.93))).mul(lightTint);
  out = out.mul(mix(shaded, vec3(vShade), unlit));
  return out.mul(mix(vec3(1.0), foliageTint(wp.xz), folMask));
}

interface ChunkUniforms {
  light: N;
  daylight: N;
  sunTint: N;
  waterTime: N;
  windDir: N;
  windStrength: N;
  windGust: N;
  vivid: N;
  sunDir: N;
  sunColor: N;
  skyColor: N;
  tileSize: N;
}

function makeUniforms(deps: ChunkMaterialDeps): ChunkUniforms {
  // 解包只做一次：四个通道共享同一个 u 对象，若在 buildChannel 里回写 u.light，
  // 第二个通道会把「上一次的 vec2 结果」当输入，生成 vec2(vec2,vec2) 的非法 WGSL。
  const rawLight = attribute('aLight', deps.packedLighting ? 'float' : 'vec2');
  return {
    light: unpackLight(rawLight, deps.packedLighting),
    daylight: link(deps.light, 'float'),
    sunTint: link(deps.sunTint, 'color'),
    waterTime: link(deps.waterTime, 'float'),
    windDir: link(deps.windDir, 'vec2'),
    windStrength: link(deps.windStrength, 'float'),
    windGust: link(deps.windGust, 'float'),
    vivid: link(deps.vivid, 'float'),
    sunDir: link(deps.sunDir, 'vec3'),
    sunColor: link(deps.sunColor, 'color'),
    skyColor: link(deps.skyColor, 'color'),
    tileSize: uniform(new THREE.Vector2(deps.tileUvSize[0], deps.tileUvSize[1]), 'vec2'),
  };
}

/** aLight 解包：packed8 与 float2 两种顶点格式 */
function unpackLight(raw: N, packed: boolean): N {
  if (!packed) return raw;
  const lp = floor(raw.add(0.5));
  return vec2(floor(lp.div(16.0)), lp.mod(16.0)).div(15.0);
}

/** 风摆顶点位移：对应 injectSway（GLSL 的 if (aSway>0) 由 amp 中的 aSway 等价保证） */
function swayPosition(u: ChunkUniforms): N {
  const aSway = attribute('aSway', 'float');
  const wp = worldPos();
  const phase = wp.x.mul(0.63).add(wp.z.mul(0.71));
  const plantHash = fract(sin(wp.xz.floor().dot(vec2(127.1, 311.7))).mul(43758.5453));
  const amp = aSway.mul(float(0.58).add(plantHash.mul(0.42)));
  const gustWave = u.windGust.mul(float(0.62).add(sin(u.waterTime.mul(0.37).sub(phase.mul(0.08))).mul(0.38)));
  const wind = u.windStrength.mul(float(0.55).add(gustWave.mul(0.45)));
  const bend = float(0.03).add(wind.mul(0.05)).mul(amp);
  const flutter = sin(u.waterTime.mul(float(3.1).add(plantHash.mul(1.9))).add(phase.mul(3.3)))
    .mul(0.011)
    .mul(amp)
    .mul(float(0.35).add(wind));
  const breathX = sin(u.waterTime.mul(1.35).add(phase)).mul(amp).mul(0.018);
  const breathZ = cos(u.waterTime.mul(1.12).add(phase.mul(1.27)))
    .mul(amp)
    .mul(0.014);
  const relax = float(1.0).sub(wind.mul(0.55));
  const dx = u.windDir.x.mul(bend).add(flutter.mul(0.85)).add(breathX.mul(relax));
  const dz = u.windDir.y.mul(bend).add(flutter.mul(0.65)).add(breathZ.mul(relax));
  return positionLocal.add(vec3(dx, 0.0, dz));
}

/** 水面顶点微波：对应 chunkManager 的 water.onBeforeCompile */
function waterPosition(u: ChunkUniforms): N {
  const wp = worldPos();
  const wave = sin(wp.x.mul(0.9).add(u.waterTime.mul(1.7)))
    .mul(0.028)
    .add(cos(wp.z.mul(1.1).add(u.waterTime.mul(1.3))).mul(0.028));
  return positionLocal.add(vec3(0.0, clamp(wave, -0.02, 0.02), 0.0));
}

/** 灵动视效水面：对应 WATER_VIVID_FRAG，用 mix(..., uVivid) 收口保证 vivid=0 等价 */
function waterVivid(rgb: N, alpha: N, u: ChunkUniforms): { rgb: N; alpha: N } {
  const wp = positionWorld;
  const V = normalize(cameraPosition.sub(wp));
  const N = normalize(dFdx(wp).cross(dFdy(wp)));
  const w1 = sin(wp.x.mul(1.7).add(u.waterTime.mul(1.9))).add(sin(wp.z.mul(2.3).sub(u.waterTime.mul(1.4))));
  const w2 = sin(wp.x.add(wp.z).mul(3.1).add(u.waterTime.mul(2.6)));
  const Np = normalize(N.add(vec3(w1, 0.0, w2).mul(0.1)));
  const R = reflect(V.negate(), Np);
  const fres = float(0.06).add(pow(float(1.0).sub(max(dot(V, Np), 0.0)), 4.0).mul(0.94));
  const skyRefl = u.skyColor.mul(float(0.55).add(max(R.y, 0.0).mul(0.45)));
  const Ld = mix(u.sunDir.negate(), u.sunDir, step(0.0, u.sunDir.y));
  const Lc = mix(vec3(0.62, 0.7, 0.88), u.sunColor, smoothstep(-0.12, 0.25, u.sunDir.y));
  const Hv = Ld.add(V);
  const Hl = length(Hv);
  const H = Hv.div(max(Hl, 0.0001));
  const glint = pow(max(dot(Np, H), 0.0), 140.0).mul(float(0.45).add(fres.mul(0.6)));
  const waterCol = rgb
    .mul(0.72)
    .add(skyRefl.mul(float(0.25).add(fres.mul(0.45))))
    .add(Lc.mul(glint));
  const waterA = clamp(alpha.add(0.06).add(fres.mul(0.1)), 0.0, 1.0);
  return { rgb: mix(rgb, waterCol, u.vivid), alpha: mix(alpha, waterA, u.vivid) };
}

function buildChannel(channel: ChunkChannel, deps: ChunkMaterialDeps, u: ChunkUniforms): THREE.Material {
  const transparent = channel === 'transparent' || channel === 'water';
  const { mat, opacity } = makeMaterial({
    transparent,
    opacityInAlpha: channel === 'transparent' ? 0.8 : channel === 'water' ? 0.78 : 1,
    alphaTest: channel === 'opaque' || channel === 'emissive' ? 0.5 : 0,
    depthWrite: channel === 'opaque' || channel === 'emissive',
    side: transparent ? THREE.DoubleSide : THREE.FrontSide,
  });

  mat.colorNode = Fn(() => {
    const tex = tiledSample(deps, u.tileSize);
    let rgb: N = tex.rgb;
    let alpha: N = tex.a.mul(opacity);

    if (channel === 'emissive') {
      // 对照路径（?emerge=0）：只乘面定向 × AO
      rgb = rgb.mul(attribute('aShade', 'float'));
    } else {
      rgb = applyLightTint(rgb, u, channel === 'opaque' || channel === 'transparent');
    }
    if (channel === 'water') {
      const v = waterVivid(rgb, alpha, u);
      rgb = v.rgb;
      alpha = v.alpha;
    }
    return vec4(rgb, alpha);
  })();

  if (channel === 'opaque' || channel === 'transparent') {
    mat.positionNode = Fn(() => swayPosition(u))();
  } else if (channel === 'water') {
    mat.positionNode = Fn(() => waterPosition(u))();
  }
  return mat as unknown as THREE.Material;
}

/** 渐变天穹：对应 sky.ts 的 domeMat ShaderMaterial */
function buildSky(deps: SkyMaterialDeps): THREE.Material {
  const u = {
    top: link(deps.uTop, 'color'),
    horizon: link(deps.uHorizon, 'color'),
    sunDir: link(deps.uSunDir, 'vec3'),
    sunColor: link(deps.uSunColor, 'color'),
    daylight: link(deps.uDaylight, 'float'),
    water: link(deps.uWater, 'color'),
    sub: link(deps.uSub, 'float'),
  };
  const mat = new MeshBasicNodeMaterial();
  mat.lights = false;
  mat.fog = false;
  mat.side = THREE.BackSide;
  mat.depthWrite = false;
  mat.transparent = false;
  mat.opacity = 1;

  mat.colorNode = Fn(() => {
    const dir = normalize(varying(normalize(positionLocal)));
    const h = clamp(dir.y, 0.0, 1.0);
    const t = h
      .mul(h)
      .mul(h)
      .mul(h.mul(h.mul(6.0).sub(15.0)).add(10.0));
    const col = mix(u.horizon, u.top, t.mul(0.92).add(h.mul(0.08))).toVar();
    const sd = normalize(u.sunDir);
    const d = max(dot(dir, sd), 0.0);
    const vis = smoothstep(-0.12, 0.05, sd.y);
    col.addAssign(u.sunColor.mul(pow(d, 90.0)).mul(0.5).mul(vis));
    col.addAssign(u.sunColor.mul(pow(d, 8.0)).mul(0.14).mul(vis));

    // 地平线霞光带（GLSL 的 if (hl > 1e-4) 用 step 掩码 + 安全分母等价表达）
    const hz = dir.xz;
    const sh = sd.xz;
    const hl = length(hz).mul(length(sh));
    const az = max(dot(hz, sh).div(max(hl, 0.0001)), 0.0);
    const band = exp(abs(dir.y).mul(-7.0));
    const glow = u.sunColor
      .mul(pow(az, 4.0))
      .mul(band)
      .mul(0.11)
      .mul(vis)
      .mul(float(1.0).sub(u.daylight.mul(0.55)))
      .mul(step(0.0001, hl));
    col.addAssign(glow);

    const md = max(dot(dir, sd.negate()), 0.0);
    col.addAssign(vec3(0.7, 0.8, 1.0).mul(pow(md, 120.0)).mul(0.22).mul(float(1.0).sub(u.daylight)));
    col.assign(mix(col, u.water, u.sub));

    // 8bit 输出下的蓝噪声式抖动
    const n = fract(sin(screenCoordinate.xy.dot(vec2(12.9898, 78.233))).mul(43758.5453));
    return vec4(col.add(n.sub(0.5).div(255.0)), 1.0);
  })();
  return mat as unknown as THREE.Material;
}

export function createChunkMaterials(deps: ChunkMaterialDeps): Record<ChunkChannel, THREE.Material> {
  const u = makeUniforms(deps);
  return {
    opaque: buildChannel('opaque', deps, u),
    emissive: buildChannel('emissive', deps, u),
    transparent: buildChannel('transparent', deps, u),
    water: buildChannel('water', deps, u),
  };
}

export function createSkyMaterial(deps: SkyMaterialDeps): THREE.Material {
  return buildSky(deps);
}

/** 由 rendererFactory 在选中 WebGPU 后端后调用 */
export function installWebGPUMaterialFactories(): void {
  setMaterialFactories({
    chunkMaterials: createChunkMaterials,
    skyMaterial: createSkyMaterial,
  } satisfies MaterialFactories);
}

export const TSL_MATERIAL_FACTORIES: MaterialFactories = {
  chunkMaterials: createChunkMaterials,
  skyMaterial: createSkyMaterial,
};
