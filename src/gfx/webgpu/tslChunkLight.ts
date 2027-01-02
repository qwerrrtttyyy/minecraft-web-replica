// biome-ignore-all lint/suspicious/noExplicitAny: three 0.170 无 TSL 上游类型，节点图由图构建器运行期校验
/**
 * 区块光照主链的 TSL 节点材质切片（生产化 L1 · 核心光照公式节点化）。
 *
 * `chunkManager.injectLight` 的 GLSL 注入在 WebGPURenderer 下被完全忽略，导致实验轨道
 * 的区块只有贴图、没有烘焙光照。本文件把 **injectLight 的核心光照链** 逐式重写为 TSL：
 *
 *   aLight 解包 → vLight(sky, block)
 *   skyPart = vLight.x * uDaylight
 *   lit     = max(skyPart, vLight.y)
 *   blockLit= smoothstep(0, 0.08, vLight.y - skyPart)
 *   skyTint / blockTint / sunTint → lightTint
 *   diffuse = map.rgb * vShade * (0.07 + 0.93*lit) * lightTint
 *
 * **邻接族节点化（`installBorderAdjacency` / `installGrassOverlay` 的 TSL 等价）**：
 * `aAdj` 高 4 位是族选择子、低 4 位是四边邻接位。族 0（透明通道）在 tile 局部
 * 坐标 16×16 的 1px 边框把 alpha 清零，消除相连玻璃的分隔线；族 1（不透明通道）
 * 用 `uGrassOverlayUv` 采样固定 overlay tile 并按边缘 2px smoothstep 淡出叠到底面。
 * 两者都在 `color_fragment` 之后、光照之前消费 diffuseColor，与 GLSL 注入顺序一致。
 *
 * **图集平铺节点化（`installTiledAtlas` 的 TSL 等价）**：GLSL 的
 * `vTileOrigin + fract(vMapUv) * uTileSize` 决定区块贴图采哪一块 tile；
 * 不节点化时 `texture(map, uv())` 会让合并大 quad 采样到相邻 tile（贴图错乱）。
 * 这里用 `aTileOrigin` 顶点属性 + `fract(uv())` + `uniform(Vector2)` 逐式复刻，
 * 尺寸与 GLSL 安装的 `atlas.tileUvSize` 同源，图集扩容自动跟随。
 *
 * **storage 接入主链（诊断覆盖层，诚实边界）**：可由注册处传入 compute 的只读
 * `skyStorage()` 节点，开启 `?gwlight=storage` 时用 storage 的天空光列覆盖
 * `vLight.x`（按列 / 层索引查询），让 `getSkyColumnComputeFactory` 第一次进入
 * ChunkManager 的材质构造链。但 **storage 列与区块顶点 aLight 不是同一份数据**，
 * 因此默认关闭、只作诊断对照，绝不冒充生产光照真源；CPU 的 `initColumnLight`
 * 仍是唯一真源。
 *
 * **顶点位移节点化（injectSway / injectWaterWave 的 TSL 等价）**：由
 * `tslChunkMotion.ts` 提供 positionNode，不透明 / 半透明通道挂 'sway'、
 * 水面挂 'wave'，与 GLSL 注入分发一致；基于 `positionGeometry` 避免自引用。
 *
 * **片元细节全链节点化（tslChunkFoliage.ts）**：FOLIAGE_GLSL 的花抖动 /
 * 群系染色 / 季相 / 雪顶、SUN_SHADOW_GLSL 的 6 步几何步进阴影，至此
 * `injectLight` 的所有 GLSL 注入在实验轨道都有 TSL 等价。默认轨道仍走原
 * GLSL 链，逐位不变；本切片只承诺逐式等价 + 出画面，不宣称视觉等价。
 */

import type * as THREE from 'three';
import { Vector2, Vector4 } from 'three';
import * as TSLNodes from 'three/webgpu';
import {
  attribute,
  dFdx,
  dFdy,
  Fn,
  float,
  floor,
  fract,
  MeshBasicNodeMaterial,
  mix,
  modelWorldMatrix,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/webgpu';
import type { SunShadowUniforms } from '../../world/sunShadows';
import { getSkyColumnComputeFactory, SKY_COLUMN_COUNT, SKY_COLUMN_LAYERS } from '../computeBackend';
import { createChunkDetailNodes } from './tslChunkFoliage';
import { type ChunkMotionKind, type ChunkMotionUniforms, createChunkMotionPositionNode } from './tslChunkMotion';

// three 0.170 的 TSL 类型声明未覆盖 select（运行期导出），按 any 取用
const { select, positionGeometry } = TSLNodes as any;

export interface ChunkLightOptions {
  map: unknown;
  daylight: { value: number };
  sunTint: { value: THREE.Color };
  /** 通道配置：与 GLSL 版 MeshBasicMaterial 构造参数一致 */
  transparent?: boolean;
  opacity?: number;
  depthWrite?: boolean;
  side?: number;
  alphaTest?: number;
  /** 诊断覆盖：true 时用 compute storage 的天空光列覆盖 vLight.x（旧诊断档） */
  storageOverlay?: boolean;
  /** 主链同步桥提供的只读 storage 节点（生产级接入） */
  storageNode?: unknown;
  /** 门控 uniform 节点：1 = GPU 天空光生效，0 = 回退 CPU aLight */
  storageEnabled?: unknown;
  /** 批量区块档的层高，默认单区块 */
  chunks?: number;
  /** 图集 tile UV 尺寸，与 installTiledAtlas 的 tileUvSize 同源 */
  tileUvSize?: readonly [number, number];
  /** 透明通道：启用 installBorderAdjacency 的族 0 边框剔除 */
  borderAdjacency?: boolean;
  /** 不透明通道：草侧 overlay 的 [u0, v0, du, dv]，与 installGrassOverlay 同源 */
  grassOverlayUv?: readonly [number, number, number, number];
  /** 顶点位移类型：'sway'（不透明 / 半透明）| 'wave'（水面），与 GLSL 注入分发一致 */
  motion?: ChunkMotionKind;
  /** 与 chunkManager 每帧 uniform 集合同一份对象 */
  motionUniforms?: ChunkMotionUniforms;
  /** 季相权重，与 injectLight 的 uSeasonMix 同一份 Vector4 引用 */
  seasonMix?: { value: THREE.Vector4 };
  /** 太阳阴影 uniform 组，与 injectLight 的 shadows 同源；null = ?rt=off */
  sunShadowUniforms?: SunShadowUniforms | null;
}

/** 与 injectLight 的核心公式对照用的签名常量（契约自检用，不参与节点构建） */
export const CHUNK_LIGHT_TSL_SIGNATURE = [
  'attribute("aLight", "float")',
  'floor(lp / 16) / 15',
  'skyPart = vLight.x * uDaylight',
  'lit = max(skyPart, vLight.y)',
  'smoothstep(0, 0.08, vLight.y - skyPart)',
  '0.07 + 0.93 * lit',
  'lightTint',
  'vTileOrigin + fract(vMapUv) * uTileSize',
  'adjacency-family-0-border',
  'grass-overlay-family-1',
] as const;

/**
 * 只读 storage 覆盖源：从注册处拿到 compute 工厂，实例化后取 `skyStorage()`。
 * 这里不派发 compute（没有本帧输入），只把节点接入材质图，供 `test:chunk-light`
 * 与真机视觉回归确认「注册链确实进入了 ChunkManager」。
 */
export function resolveSkyStorageNode(renderer: unknown): any | null {
  const factory = getSkyColumnComputeFactory();
  if (!factory) return null;
  try {
    const compute = factory(renderer);
    return typeof compute?.skyStorage === 'function' ? compute.skyStorage() : null;
  } catch {
    return null;
  }
}

export function createChunkLightNodeMaterial(o: ChunkLightOptions): any {
  const material = new MeshBasicNodeMaterial();
  if (o.transparent) material.transparent = true;
  if (o.opacity !== undefined) material.opacity = o.opacity;
  if (o.depthWrite !== undefined) material.depthWrite = o.depthWrite;
  if (o.side !== undefined) material.side = o.side;

  // daylight 是 number（原始值不会随 chunkManager.lightUniform.value 变化），
  // 用 onFrameUpdate 每帧回读主链的同一份对象，避免「亮度和昼夜脱钩」
  const uDaylight = uniform(o.daylight.value).onFrameUpdate(() => o.daylight.value);
  // sunTint 是 THREE.Color 引用，session 每帧 .copy() 会自然生效
  const uSunTint = uniform(o.sunTint.value);
  // ---- 图集平铺：与 TILED_MAP_FRAGMENT 的 `vTileOrigin + fract(vMapUv) * uTileSize` 同式 ----
  // 区块无 uv transform，vMapUv ≡ uv()；uTileSize 用 Vector2 uniform 与 GLSL 同一口径。
  // 不传 tileUvSize 时退回直接 uv()（仅契约自检的裸构造用，生产链恒传）。
  const uTileSize = uniform(new Vector2(o.tileUvSize?.[0] ?? 0, o.tileUvSize?.[1] ?? 0));
  const tiledUv = o.tileUvSize ? attribute('aTileOrigin', 'vec2').add(fract(uv()).mul(uTileSize)) : uv();
  const map = texture(o.map as any, tiledUv);
  // aAdj：高 4 位族选择子 + 低 4 位四边邻接位；只在需要它的通道读
  const aAdj = o.borderAdjacency || o.grassOverlayUv ? attribute('aAdj', 'float') : null;
  const uGrassOverlayUv = o.grassOverlayUv ? uniform(new Vector4(...o.grassOverlayUv)) : null;
  const detail = o.seasonMix
    ? createChunkDetailNodes({ seasonMix: o.seasonMix, shadows: o.sunShadowUniforms ?? null, map: o.map })
    : null;

  const materialAny = material as any;
  materialAny.colorNode = Fn(() => {
    // ---- 顶点 attribute：与 injectLight 的 decl / assign 逐式对照 ----
    const lp = floor(attribute('aLight', 'float').add(0.5));
    const vLight = vec2(floor(lp.div(16.0)), lp.mod(16.0)).div(15.0);
    const vShade = attribute('aShade', 'float');

    // ---- GPU 天空光列：与 cpuSkyColumns / initColumnLight 第 1 步同一索引 ----
    // storage 平铺 [layer][col]，idx = y*SKY_COLUMN_COUNT + lz*16 + lx；
    // 几何局部坐标 positionGeometry 正是 (lx, y, lz)，无需屏幕 UV 近似。
    // 门控为 0（未接上 / dispatch 失败 / ?gwlight=cpu）时保持 CPU aLight 真源。
    const sky = vLight.x.toVar();
    const readOnly = o.storageNode ?? (o.storageOverlay ? resolveSkyStorageNode(null) : null);
    if (readOnly && o.storageEnabled) {
      const local = positionGeometry;
      const lx = local.x.floor().clamp(0.0, 15.0);
      const ly = local.y.floor().clamp(0.0, float(SKY_COLUMN_LAYERS - 1));
      const lz = local.z.floor().clamp(0.0, 15.0);
      const idx = ly.mul(float(SKY_COLUMN_COUNT)).add(lz.mul(16.0)).add(lx);
      const gpuSky = float((readOnly as any).element(idx)).div(15.0);
      sky.assign(mix(vLight.x, gpuSky, o.storageEnabled as any));
    }

    // 邻接族消费必须发生在光照 / 染色之前（GLSL 串联注入的实际顺序：后装者排在前面）
    const baseRgb = map.rgb.toVar();
    const alpha = map.a.toVar();
    // 局部 tile 坐标：fract(uv()) 对应 GLSL 的 fract(vMapUv)（平铺注入用同一套）
    const localUv = fract(uv());
    const tileLp = localUv.mul(16.0);
    if (aAdj) {
      const adj = floor(aAdj.add(0.5));
      const fam = floor(adj.div(16.0));
      const bits = adj.mod(16.0);
      // ---- 族 1：草侧 overlay（installGrassOverlay 的 GRASS_OVERLAY_FRAGMENT）----
      if (uGrassOverlayUv) {
        const ouv = uGrassOverlayUv.xy.add(localUv.mul(uGrassOverlayUv.zw));
        const ov = texture(o.map as any, ouv);
        const b0 = bits.mod(2.0);
        const b1 = floor(bits.mul(0.5)).mod(2.0);
        const f0 = mix(smoothstep(0.0, 2.0, tileLp.x), float(1.0), b0);
        const f1 = mix(smoothstep(0.0, 2.0, float(15.0).sub(tileLp.x)), float(1.0), b1);
        const fam1 = select(fam.greaterThan(0.5).and(fam.lessThan(1.5)), float(1.0), float(0.0));
        baseRgb.assign(mix(baseRgb, ov.rgb, ov.a.mul(f0).mul(f1).mul(fam1)));
      }
      // ---- 族 0：玻璃边框剔除（installBorderAdjacency 的 ADJACENCY_FRAGMENT）----
      if (o.borderAdjacency) {
        const b0 = bits.mod(2.0);
        const b1 = floor(bits.mul(0.5)).mod(2.0);
        const b2 = floor(bits.mul(0.25)).mod(2.0);
        const b3 = floor(bits.mul(0.125)).mod(2.0);
        const eU0 = float(1.0).sub(step(1.0, tileLp.x));
        const eU1 = step(15.0, tileLp.x);
        const eV0 = float(1.0).sub(step(1.0, tileLp.y));
        const eV1 = step(15.0, tileLp.y);
        const hideVal = eU0
          .mul(b0)
          .max(eU1.mul(b1))
          .max(eV0.mul(b2).max(eV1.mul(b3)));
        const hide = select(fam.lessThan(0.5), hideVal, float(0.0));
        alpha.assign(alpha.mul(float(1.0).sub(hide)));
      }
    }
    // ============ injectLight 的片元链（按 GLSL 注入块顺序） ============
    const vTint = attribute('aTint', 'float');
    const aSway = attribute('aSway', 'float');
    const vClimate = attribute('aClimate', 'float');
    const d = detail;
    const sel = d?.select;
    const vFolPos = d?.vFolPos ?? modelWorldMatrix.mul(vec4(positionGeometry, 1.0)).xyz;

    // 1) 花朵逐株色相抖动：vSway 由 injectSway 注入 = aSway，节点轨道同值
    const flowerMask = step(0.01, aSway).mul(float(1.0).sub(step(0.5, vTint)));
    if (d) {
      const fh = fract(sin(vFolPos.xz.mul(3.0).floor().dot(vec2(41.7, 289.3))).mul(43758.5453));
      const flowerTint = vec3(
        float(0.94).add(fh.mul(0.12)),
        float(0.96).add(fh.mul(0.06)),
        float(1.02).sub(fh.mul(0.06)),
      );
      const fg = sel(flowerMask.greaterThan(0.5), float(1.0), float(0.0));
      baseRgb.assign(mix(baseRgb, baseRgb.mul(flowerTint), fg));
    }

    // 2) 植被掩膜：必须在光照染色之前取饱和度，否则天空 / 太阳色会把灰度误判成彩色
    const unlit = step(1.5, vTint);
    const folMx = baseRgb.r.max(baseRgb.g.max(baseRgb.b));
    const folMn = baseRgb.r.min(baseRgb.g.min(baseRgb.b));
    const sat = d ? sel(folMx.greaterThan(0.0), folMx.sub(folMn).div(folMx), float(0.0)) : float(0.0);
    const folMask = float(1.0)
      .sub(unlit)
      .mul(step(0.5, vTint))
      .mul(float(1.0).sub(smoothstep(0.1, 0.22, sat)));

    // 3) 光照：skyPart / lit / blockLit / skyTint / blockTint / lightTint
    const skyPart = sky.mul(uDaylight);
    const lit = skyPart.max(vLight.y).toVar();
    const shadowOcc = d?.shadowOcc;
    if (shadowOcc) lit.assign(skyPart.mul(float(1.0).sub(float(d.shadowDarken).mul(shadowOcc))).max(vLight.y));
    const blockLit = smoothstep(0.0, 0.08, vLight.y.sub(skyPart));
    const skyTint = mix(vec3(0.56, 0.65, 0.94), vec3(1.0), uDaylight.mul(1.35).clamp(0.0, 1.0));
    const blockTint = mix(vec3(1.1, 0.97, 0.82), vec3(1.0), uDaylight.mul(1.1).clamp(0.0, 1.0));
    const lightTint = mix(skyTint.mul(uSunTint), blockTint, blockLit).toVar();
    // 阴影里不只是变暗，还要褪掉太阳染色（受光偏暖 / 背光偏冷）
    if (shadowOcc) lightTint.assign(mix(mix(skyTint.mul(uSunTint), skyTint, shadowOcc), blockTint, blockLit));
    const shade = vShade.mul(float(0.07).add(lit.mul(0.93)));
    // 自发光不参与光照，但保留面定向 × AO 的明暗
    const litRgb = baseRgb.mul(shade).mul(lightTint);
    baseRgb.assign(mix(litRgb, baseRgb.mul(vec3(vShade)), unlit));

    // 4) 群系染色 / 季相 / 雪顶（folMask > 0.001 门控）
    if (d) {
      const ck = floor(vClimate.add(0.5));
      const climate = vec2(floor(ck.div(256.0)), ck.mod(256.0)).div(255.0);
      let folTint = d.foliageTint(climate);
      const uSeasonMix = d.uSeasonMix;
      const seasonalLeaf = step(1.1, vTint);
      const seasonW = uSeasonMix.x.add(uSeasonMix.z).add(uSeasonMix.w);
      const seasonTint = folTint.toVar();
      const gx = sel(uSeasonMix.x.greaterThan(0.001), uSeasonMix.x, float(0.0));
      seasonTint.assign(mix(seasonTint, vec3(0.8, 1.46, 0.46), gx));
      const gz = sel(uSeasonMix.z.greaterThan(0.001), uSeasonMix.z, float(0.0));
      const goldN = d.foliageNoise(vFolPos.xz.mul(0.09).add(5.1));
      const autumnTint = mix(vec3(1.55, 0.7, 0.24), vec3(1.62, 1.26, 0.38), smoothstep(0.35, 0.68, goldN));
      seasonTint.assign(mix(seasonTint, autumnTint, gz));
      const gw = sel(uSeasonMix.w.greaterThan(0.001), uSeasonMix.w, float(0.0));
      seasonTint.assign(mix(seasonTint, vec3(0.94, 1.0, 0.9), gw));
      const seasonBlend = seasonW.mul(mix(float(0.26), float(1.0), seasonalLeaf)).clamp(0.0, 1.0);
      folTint = mix(folTint, seasonTint, seasonBlend);
      const folGate = sel(folMask.greaterThan(0.001), folMask, float(0.0));
      baseRgb.assign(baseRgb.mul(mix(vec3(1.0), folTint, folGate)));

      // 冬雪顶：仅朝上的露天染色面；建材 aTint=0 天然豁免
      const nSnow = dFdx(vFolPos).cross(dFdy(vFolPos)).normalize();
      const upFace = smoothstep(0.45, 0.82, nSnow.y);
      const openSky = smoothstep(0.04, 0.4, vLight.x);
      const snowNoise = float(0.78).add(d.foliageNoise(vFolPos.xz.mul(0.21).add(3.7)).mul(0.22));
      const snowAmt = uSeasonMix.w.mul(upFace).mul(openSky).mul(snowNoise).mul(0.92).clamp(0.0, 0.92);
      const snowGate = sel(uSeasonMix.w.greaterThan(0.001).and(snowAmt.greaterThan(0.001)), snowAmt, float(0.0));
      const snowLit = vec3(0.85, 0.9, 0.95)
        .mul(vShade)
        .mul(float(0.07).add(lit.mul(0.93)))
        .mul(lightTint);
      baseRgb.assign(mix(baseRgb, snowLit, snowGate));
    }
    return vec4(baseRgb, alpha);
  })();

  // 顶点位移：与 GLSL 的 begin_vertex 注入同一时机（写 positionLocal）
  if (o.motion && o.motionUniforms) {
    materialAny.positionNode = createChunkMotionPositionNode(o.motion, o.motionUniforms);
  }
  // alphaTest 与 GLSL 版一致：节点材质内建口径是 <=，与 GLSL 的 alphaTest 语义等价
  if (o.alphaTest) material.alphaTest = o.alphaTest;
  return material;
}
