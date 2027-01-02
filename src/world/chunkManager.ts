import * as THREE from 'three';
import { OCEAN } from '../core/oceanTuning';
import type { GenThreads } from '../core/options';
import {
  CHUNK_SIZE,
  chunkKey,
  clamp,
  parseSectionKey,
  parseSectionKeyInto,
  SECTION_HEIGHT,
  SECTIONS,
  type System,
  sectionKey,
} from '../core/types';
import type { TextureAtlas } from '../gfx/atlas';
import { SKY_BRIDGE_SYNC_INTERVAL, type SkyColumnBridgeHandle } from '../gfx/computeBackend';
import { getMaterialFactories } from '../gfx/materialBackend';
import type { EventService } from '../services/events';
import { GRASS_OVERLAY_TILE } from './adjacency';
import { installBorderAdjacency } from './borderAdjacency';
import { inChunkGenRadius, resolveResidencyPolicy, selectEvictions } from './chunkRetention';
import { foliageTintGlsl } from './foliageColormap';
import type { IWorldGenerator, TerrainOptions } from './generator';
import { installGrassOverlay } from './grassOverlay';
import { buildLightTables } from './lightColumn';
import { packVertexLights, unpackVertexLights, type VertexLightMode } from './lightPacking';
import MeshWorker from './mesh.worker?worker&inline';
import { MeshApplyQueue } from './meshApplyQueue';
import { meshChunk } from './mesher';
import { buildMeshConfig, buildMeshSnapshot, WorldMeshSource } from './meshSource';
import {
  type GenConfig,
  type GenResult,
  isStaleConfigRevision,
  MESH_CHANNELS,
  type MeshConfig,
  type MeshStats,
  type PackedGeo,
  type PackedMesh,
  packMesh,
  type SnapshotBuffers,
  type WorkerResponse,
} from './meshTypes';
import {
  SHADOW_DARKEN,
  SHADOW_MARCH_STEPS,
  SHADOW_SOFTNESS,
  SHADOW_START_DIST,
  SHADOW_STEP_GROWTH,
  SunShadowField,
  type SunShadowUniforms,
} from './sunShadows';
import { tideAt } from './tide';
import { installTiledAtlas } from './tiledAtlas';
import { createWorkerPool } from './workerPool';
import type { World } from './world';

/**
 * world.generator 可被 Worker 逐位复刻时的结构标记。
 * 自定义生成器（CraftAPI.setGenerator / 插件）没有这个标记，仍走主线程同步生成。
 */
interface WorkerGeneratable {
  readonly supportsWorkerGeneration: true;
  readonly workerConfig: { seed: number; ids: Record<string, number>; options: TerrainOptions };
}

/** 生成通道回传：结果或错误 */
type GenResponse = GenResult | Extract<WorkerResponse, { type: 'error' }>;

/** 结构识别「可被 Worker 复刻」的生成器；自定义生成器返回 null，保持主线程同步 */
function asWorkerGeneratable(gen: IWorldGenerator): WorkerGeneratable | null {
  const g = gen as Partial<WorkerGeneratable>;
  return g.supportsWorkerGeneration === true && g.workerConfig ? (g as WorkerGeneratable) : null;
}

interface ChunkMeshes {
  /** 该段当前几何的 quad 数：驻留统计在替换 / 卸载时做加减，避免累计值冒充当前开销 */
  quads: number;
  opaque?: THREE.Mesh;
  /** 仅对照路径（?emerge=0）下存在 */
  emissive?: THREE.Mesh;
  transparent?: THREE.Mesh;
  water?: THREE.Mesh;
}

interface InFlight {
  generation: number;
  /** M06：派发时的配置版本，用于丢弃 configRevision 之后到达的旧结果 */
  configRevision: number;
  /** 只有等待完成的调用方（预载）才需要 Promise；流式调度路径为 null，避免每帧白建 Promise */
  promise: Promise<void> | null;
  resolve: () => void;
}

/** 在途生成任务：key -> 代次与 Promise（异步生成路径） */
interface PendingGen {
  generation: number;
  promise: Promise<void>;
  resolve: () => void;
}

/** 每帧数据生成的时间预算（ms）：仅主线程同步回退路径适用 */
const GEN_BUDGET_MS = 4;
/** 每帧向生成池派发的区块数（Worker 路径开销极小，限流只为控制 pending 规模） */
const MAX_GEN_DISPATCH_PER_FRAME = 3;
/**
 * 每帧「生成结果落地」的时间预算（ms）。落地一块要跑光照初始化 + 脏标记，实测 ~1.8ms；
 * 一帧连落 4~5 块就是 7~9ms 长帧。超预算的剩余消息原样留到下一帧再落，顺序不变。
 */
const GEN_LAND_BUDGET_MS = 4;
/** 在途生成任务上限：超过后暂停派发新生成，优先让已有结果落地 */
const MAX_PENDING_GEN = 24;
/** 每帧最多派发多少个网格任务（section 粒度：18 段 ≈ 3.6 列；Worker 化后主线程只做快照与通信） */
const MAX_DISPATCH_PER_FRAME = 18;
/** 每帧允许派发的「视野外」刷新任务上限：玩家背对的方向给首次网格化让路 */
const MAX_OFFVIEW_DISPATCH_PER_FRAME = 6;
/**
 * 每帧「边界刷新」类派发总上限（不分视野）。
 * 生成一个新区块会回脏最多 8 个已网格化的邻居（边界面 AO / 角点光要重算），
 * 实测移动时这类刷新占了派发量的 ~71%，把首次网格化挤到排队 —— 限流保新鲜内容优先。
 */
const MAX_REFRESH_DISPATCH_PER_FRAME = 8;
/** 视野判定：区块中心相对相机的方向与视线点积高于此值视为视野内 */
const VIEW_DOT_THRESHOLD = 0.2;
/** dirty + 在途任务积压上限：超过后暂停生成，优先消化网格队列 */
export const BACKLOG_LIMIT = 80;
/** initialLoad 等待 Worker 的兜底超时（ms），超时自动降级主线程 */
const LOAD_TIMEOUT_MS = 15000;
/** 卸载扫描节流（秒）：驻留决策 O(存活区块)，不需要每帧重算 */
const EVICT_SCAN_INTERVAL_SEC = 0.25;
/** 每帧网格落地预算：单次 applyPacked 不可抢占，预算只阻止「连续 apply」 */
const APPLY_BUDGET_MOBILE_MS = 3;
const APPLY_BUDGET_DESKTOP_MS = 6;
/** 即使单次 apply 很便宜，也限制一帧最多落地多少 section，避免低预算下无限循环 */
const MAX_APPLY_PER_FRAME = 12;

export interface ChunkManagerOptions {
  /** 强制主线程同步网格化（对照基准 / 调试 / file:// 回退） */
  forceMainThread?: boolean;
  /** 关闭 Greedy Meshing（对照基准） */
  greedy?: boolean;
  /** 自发光并入不透明通道（默认 true）；false = 保留独立 emissive 通道，仅作实验对照 */
  mergeEmissive?: boolean;
  /** 网格化 Worker 池大小覆盖（默认按 navigator.hardwareConcurrency 推断，?workers=N 传入） */
  workers?: number;
  /** 地形生成 Worker 池大小覆盖（默认取 min(2, 网格池-1)，?genWorkers=N 传入；0 = 不启用） */
  genWorkers?: number;
  /** 8 位打包顶点光照（默认 true；false 仅用于 float2 对照） */
  packedLighting?: boolean;
  /** 移动端：收紧默认 Worker 池（URL 显式覆盖仍优先） */
  mobile?: boolean;
  /** 相机：用于透明通道按几何距离排序（不传则退化为固定 renderOrder） */
  camera?: THREE.Camera;
  /** 驻留区块总上限（视距内优先保留），默认 512；URL ?maxChunks=N */
  maxChunks?: number;
  /** 缓冲区硬外沿相对视距的额外圈数，默认 8 */
  retentionMargin?: number;
  /** 区块最短驻留秒数（缓冲区 LRU 淘汰前置条件），默认 10 */
  minResidencySec?: number;
  /**
   * 每帧网格落地预算（ms）。默认移动端 3 / 桌面 6；0 或 Infinity = 不限制
   * （?perf=off 对照与加载页使用）。
   */
  applyBudgetMs?: number;
  /** 透明排序节流（秒），默认 0.25；?perf=off 用 0.1 恢复旧行为 */
  transparentSortIntervalSec?: number;
  /**
   * 高度场光线追踪太阳阴影（默认开）。关闭时为 null：shader 不注入任何阴影指令，
   * 与 v1.6.10 的亮度逐像素一致（?rt=off 对照 / 移动端与软件光栅器默认关闭）。
   */
  sunShadows?: boolean;
}

/**
 * 区块网格的解析包围球半径：所有顶点都在本地 16×H×16 盒内，
 * 取盒的外接球（中心 8,H/2,8）比 computeBoundingSphere 逐顶点扫描更快，且对剔除而言足够紧。
 */
const SECTION_BOUND_RADIUS = Math.hypot(CHUNK_SIZE / 2, SECTION_HEIGHT / 2, CHUNK_SIZE / 2);

const buildGeo = (p: PackedGeo, packedLighting: boolean): THREE.BufferGeometry => {
  const g = new THREE.BufferGeometry();
  // WebGPU 后端的 itemSize=1 顶点格式只认 Int32 / Uint32 / Float32（见 WebGPUAttributeUtils），
  // 不认 packVertexLights 的 Uint8Array / aAdj 的 Uint8Array。节点轨道把这两项提升为
  // Float32Array（数值逐位不变，解包公式 floor(lp/16) / mod(lp,16) 仍成立）；
  // 默认 WebGL 轨道注册处为 null，保持原来的紧凑 8 位格式，逐位不变。
  const gpuAttrs = !!getMaterialFactories()?.createChunkLightMaterial;
  g.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(p.uvs, 2));
  // 每顶点明暗（面定向 × AO）：RGB 三通道同值，单分量即可
  g.setAttribute('aShade', new THREE.BufferAttribute(p.shade, 1));
  // 每顶点天空光 / 方块光，shader 与昼夜系数、太阳色一起决定最终亮度
  const lightAttr = packedLighting ? packVertexLights(p.lights) : p.lights;
  g.setAttribute(
    'aLight',
    new THREE.BufferAttribute(
      gpuAttrs && packedLighting ? Float32Array.from(lightAttr) : lightAttr,
      packedLighting ? 1 : 2,
    ),
  );
  // 每个顶点的图集 tile 起点，shader 用 fract(局部UV) × uTileSize 平铺
  g.setAttribute('aTileOrigin', new THREE.BufferAttribute(p.tile, 2));
  // 每个顶点的开关：0 普通 / 1 群系染色 / 2 自发光（不受光照与染色影响）
  g.setAttribute('aTint', new THREE.BufferAttribute(p.tints, 1));
  // 每顶点群系气候打包值（8 位温度 << 8 | 8 位湿度）：仅染色顶点被 shader 读取
  g.setAttribute('aClimate', new THREE.BufferAttribute(p.climate, 1));
  // 每个顶点的风摆权重（0~1）：底部 0 / 顶部随植物高度，只对十字面植物生效
  g.setAttribute('aSway', new THREE.BufferAttribute(p.sways, 1));
  // 每顶点 1 字节邻接掩码：长度必须与顶点数一致（packMesh 已逐顶点展开），
  // 老几何 / 缺通道时跳过声明，shader 侧按默认属性值 0 处理。
  if (p.adj.length === p.positions.length / 3) {
    g.setAttribute('aAdj', new THREE.BufferAttribute(gpuAttrs ? Float32Array.from(p.adj) : p.adj, 1));
  }
  g.setIndex(new THREE.BufferAttribute(p.indices, 1));
  // 解析包围球（局部坐标）：替代逐顶点 computeBoundingSphere，移动场景每次重网格都省一次 O(顶点数) 扫描
  g.boundingSphere = new THREE.Sphere(
    new THREE.Vector3(CHUNK_SIZE / 2, SECTION_HEIGHT / 2, CHUNK_SIZE / 2),
    SECTION_BOUND_RADIUS,
  );
  return g;
};

/** 把天空光/方块光注入 MeshBasicMaterial：天空光随昼夜变化，方块光恒定 */
interface ChunkShader {
  uniforms: Record<string, THREE.IUniform>;
  vertexShader: string;
  fragmentShader: string;
}

/**
 * 群系植被染色（草 / 叶 / 藤蔓）：灰度纹理 × 群系气候色图（foliage colormap）。
 *
 * 纹理在图集里画成灰度（atlas.ts 的 gray()），mesher 把所在列的温度 / 湿度打包进
 * aClimate 顶点通道，shader 解码后交给 foliageTint() 做温度 × 湿度双线性插值——
 * 冷 → 深绿、干热 → 黄褐、湿热 → 浓绿，锚点表在 src/world/foliageColormap.ts，
 * GLSL 由同一张表生成，TS 采样与 shader 不会漂移。aTint 顶点属性做门控
 * （只有 tint 方块参与），草方块侧面的泥土保留彩色，用饱和度掩膜只染灰度条带。
 *
 * aTint 同时兼作「自发光」开关（=2）：萤石 / 南瓜灯 / 火把不再单独开通道，
 * 而是复用不透明材质，shader 见到 2 就跳过光照与染色。
 */
const FOLIAGE_GLSL = `
float foliageHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float foliageNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(foliageHash(i), foliageHash(i + vec2(1.0, 0.0)), f.x),
    mix(foliageHash(i + vec2(0.0, 1.0)), foliageHash(i + vec2(1.0, 1.0)), f.x),
    f.y);
}
${foliageTintGlsl()}`;

/**
 * 高度场光线追踪太阳阴影（GLSL 侧）。
 *
 * 与 `src/world/sunShadows.ts` 的 `sunShadowOccupancy` 逐行对应：沿太阳方向
 * 几何步进（近密远疏），用 8 位高度图（1 texel = 1 格的地表顶面）判断遮挡，
 * 命中即返回 0~1 的遮蔽量。数值常量从 TS 侧注入，避免两处各写一份。
 */
const SUN_SHADOW_GLSL = /* glsl */ `
uniform sampler2D uShadowTex;
uniform vec2 uShadowOrigin;
uniform float uShadowSpan;
uniform vec3 uShadowSunDir;
uniform float uShadowStrength;
float sunShadowAt(vec3 wp) {
  if (uShadowStrength < 0.002) return 0.0;
  vec2 uv = (wp.xz - uShadowOrigin) / uShadowSpan;
  // 场外无遮挡：边界 6% 内淡出，避免地图边缘出现方形硬边
  float edge = smoothstep(0.0, 0.06, min(min(uv.x, uv.y), min(1.0 - uv.x, 1.0 - uv.y)));
  float t = ${SHADOW_START_DIST.toFixed(1)};
  float occ = 0.0;
  for (int i = 0; i < ${SHADOW_MARCH_STEPS}; i++) {
    vec3 sp = wp + uShadowSunDir * t;
    float h = texture2D(uShadowTex, clamp((sp.xz - uShadowOrigin) / uShadowSpan, 0.0, 1.0)).r * 255.0;
    occ = max(occ, smoothstep(0.0, ${SHADOW_SOFTNESS.toFixed(1)}, h - sp.y));
    if (occ > 0.99) break;
    t *= ${SHADOW_STEP_GROWTH.toFixed(1)};
  }
  return occ * edge * uShadowStrength;
}
`;

/**
 * 对照路径（?emerge=0）专用的旧 emissive 材质注入：只乘面定向 × AO，不参与光照。
 * 与 v1.5.1 的独立 emissive 通道行为一致，用于 E3 的 A/B 对照。
 */
function injectLegacyEmissive(shader: ChunkShader) {
  shader.vertexShader =
    'attribute float aShade;\nvarying float vShade;\n' +
    shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvShade = aShade;');
  shader.fragmentShader =
    'varying float vShade;\n' +
    shader.fragmentShader.replace(
      '#include <color_fragment>',
      '#include <color_fragment>\n\tdiffuseColor.rgb *= vShade;',
    );
}

function injectLight(
  shader: ChunkShader,
  daylight: { value: number },
  sunTint: { value: THREE.Color },
  packed: boolean,
  shadows: SunShadowUniforms | null = null,
  season?: { value: THREE.Vector4 } | null,
) {
  shader.uniforms.uDaylight = daylight;
  shader.uniforms.uSunTint = sunTint;
  if (season) shader.uniforms.uSeasonMix = season;
  // 高度场光线追踪太阳阴影：关闭时不注入任何指令（?rt=off 逐像素回到旧路径）
  if (shadows) Object.assign(shader.uniforms, shadows);
  // 阴影里不只是变暗，还要褪掉太阳染色（日落时受光偏暖、背光偏冷），
  // 只靠压暗会显得像「脏」，加上色相分离才有真正的受光 / 背光对比。
  const shadowOcc = shadows ? 'float shadowOcc = sunShadowAt(vFolPos);\n    ' : '';
  const skyLightExpr = shadows ? 'mix(skyTint * uSunTint, skyTint, shadowOcc)' : 'skyTint * uSunTint';
  const shadowLit = shadows
    ? `    // 光线追踪太阳阴影：只压暗天空光分量，方块光（火把）在阴影里照常发亮
    lit = max(skyPart * (1.0 - ${SHADOW_DARKEN.toFixed(2)} * shadowOcc), vLight.y);`
    : '';
  const decl = packed ? 'attribute float aLight;' : 'attribute vec2 aLight;';
  const assign = packed
    ? 'float lp = floor(aLight + 0.5);\n\tvLight = vec2(floor(lp / 16.0), mod(lp, 16.0)) / 15.0;'
    : 'vLight = aLight;';
  shader.vertexShader =
    `${decl}\nattribute float aTint;\nattribute float aClimate;\nattribute float aShade;\nvarying vec2 vLight;\nvarying float vTint;\nvarying float vClimate;\nvarying float vShade;\nvarying float vSway;\nvarying vec3 vFolPos;\n` +
    shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>\n\t${assign}\n\tvTint = aTint;\n\tvClimate = aClimate;\n\tvShade = aShade;\n\tvSway = 0.0;\n\tvFolPos = (modelMatrix * vec4(position, 1.0)).xyz;`,
    );
  shader.fragmentShader =
    `varying vec2 vLight;\nvarying float vTint;\nvarying float vClimate;\nvarying float vShade;\nvarying float vSway;\nvarying vec3 vFolPos;\nuniform float uDaylight;\nuniform vec3 uSunTint;\nuniform vec4 uSeasonMix;\n` +
    FOLIAGE_GLSL +
    (shadows ? SUN_SHADOW_GLSL : '') +
    shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
    // 花朵逐株色相抖动：同一片花海里每株的蓝紫 / 粉橙略有差异，
    // 只对非染色的十字面植物生效（vTint=0），草丛 / 树叶仍走群系染色。
    float flowerMask = step(0.01, vSway) * (1.0 - step(0.5, vTint));
    if (flowerMask > 0.5) {
      float fh = fract(sin(dot(floor(vFolPos.xz * 3.0), vec2(41.7, 289.3))) * 43758.5453);
      diffuseColor.rgb *= vec3(0.94 + 0.12 * fh, 0.96 + 0.06 * fh, 1.02 - 0.06 * fh);
    }
    // 顶点开关：1 = 群系染色，2 = 自发光（等价于旧的独立 emissive 材质）
    float unlit = step(1.5, vTint);
    // 植被掩膜：必须在光照染色之前采样饱和度，否则天空/太阳色会把灰度误判成彩色
    float folMx = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b));
    float folMn = min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b));
    float folMask = (1.0 - unlit) * step(0.5, vTint)
      * (1.0 - smoothstep(0.10, 0.22, folMx > 0.0 ? (folMx - folMn) / folMx : 0.0));
    float skyPart = vLight.x * uDaylight;
    float lit = max(skyPart, vLight.y);
    float blockLit = smoothstep(0.0, 0.08, vLight.y - skyPart);
    vec3 skyTint = mix(vec3(0.56, 0.65, 0.94), vec3(1.0), clamp(uDaylight * 1.35, 0.0, 1.0));
    // 方块光（火把 / 岩浆）夜里偏暖、白天回到中性，与冷色月光形成色相对比
    vec3 blockTint = mix(vec3(1.10, 0.97, 0.82), vec3(1.0), clamp(uDaylight * 1.1, 0.0, 1.0));
    ${shadowOcc}vec3 lightTint = mix(${skyLightExpr}, blockTint, blockLit);
${shadowLit}    // 自发光不参与光照，但保留面定向 × AO 的明暗（与旧 emissive 通道的观感一致）
    diffuseColor.rgb *= mix(vShade * (0.07 + 0.93 * lit) * lightTint, vec3(vShade), unlit);
    // 群系染色只对极少数据量的植被像素生效：石头 / 泥土 / 木头等像素整块跳过。
    // aClimate 打包值随顶点插值（同一 quad 内恒定），解码回 (温度, 湿度) 后查色图。
    if (folMask > 0.001) {
      float ck = floor(vClimate + 0.5);
      vec3 folTint = foliageTint(vec2(floor(ck / 256.0), mod(ck, 256.0)) / 255.0);
      // 季相（感官沉浸层）：只在非夏季激活；夏相（uSeasonMix = (0,1,0,0)）严格跳过，逐像素不变。
      // 季相落叶树（vTint ≈ 1.25）吃满季相色；其余染色矮植被（vTint ≈ 1）只轻微偏移（0.26 权重）。
      float seasonalLeaf = step(1.1, vTint);
      float seasonW = uSeasonMix.x + uSeasonMix.z + uSeasonMix.w;
      if (seasonW > 0.001) {
        vec3 seasonTint = folTint;
        if (uSeasonMix.x > 0.001) {
          vec3 springTint = vec3(0.80, 1.46, 0.46);
          seasonTint = mix(seasonTint, springTint, uSeasonMix.x);
        }
        if (uSeasonMix.z > 0.001) {
          float goldN = foliageNoise(vFolPos.xz * 0.09 + 5.1);
          vec3 autumnOrange = vec3(1.55, 0.70, 0.24);
          vec3 autumnGold = vec3(1.62, 1.26, 0.38);
          vec3 autumnTint = mix(autumnOrange, autumnGold, smoothstep(0.35, 0.68, goldN));
          seasonTint = mix(seasonTint, autumnTint, uSeasonMix.z);
        }
        if (uSeasonMix.w > 0.001) {
          vec3 winterTint = vec3(0.94, 1.00, 0.90);
          seasonTint = mix(seasonTint, winterTint, uSeasonMix.w);
        }
        float seasonBlend = clamp(seasonW * mix(0.26, 1.0, seasonalLeaf), 0.0, 1.0);
        folTint = mix(folTint, seasonTint, seasonBlend);
      }
      diffuseColor.rgb *= mix(vec3(1.0), folTint, folMask);
      // 冬雪顶：仅朝上的露天染色面（树冠顶 / 草顶 / 针叶林）积雪；建材 aTint=0 天然豁免
      if (uSeasonMix.w > 0.001) {
        vec3 nSnow = normalize(cross(dFdx(vFolPos), dFdy(vFolPos)));
        float upFace = smoothstep(0.45, 0.82, nSnow.y);
        float openSky = smoothstep(0.04, 0.4, vLight.x);
        float snowNoise = 0.78 + 0.22 * foliageNoise(vFolPos.xz * 0.21 + 3.7);
        float snowAmt = clamp(uSeasonMix.w * upFace * openSky * snowNoise * 0.92, 0.0, 0.92);
        if (snowAmt > 0.001) {
          vec3 snowLit = vec3(0.85, 0.90, 0.95) * vShade * (0.07 + 0.93 * lit) * lightTint;
          diffuseColor.rgb = mix(diffuseColor.rgb, snowLit, snowAmt);
        }
      }
    }`,
    );
}

/**
 * 水面波浪顶点注入（动态海洋 A1/A2）：
 * - 顶点：OCEAN.WAVE_BANDS（默认 5）频多向浪叠加（主方向跟随风场）+ 潮汐位移，硬夹 [-0.12,+0.5]；
 *   开阔度权重来自 mesher 写入的 aSway（近岸 / 内陆水保持静态，杜绝 N4 共面闪烁）。
 * 画面只有唯一质量：恒定走完整多频浪形，无低档回退分支。
 * 原「流光」后处理联动的片元升级（fresnel 反射 / 波光 / 泡沫 / 焦散）已随 P1 整体移除，
 * 水面只保留这一套顶点波形。
 */
/** injectWaterWave 的每帧 uniform 集合（全部区块共享同一份对象，逐帧写入不重建 program） */
interface WaterWaveUniforms {
  time: { value: number };
  tide: { value: number };
  waveAmp: { value: number };
  windDir: { value: THREE.Vector2 };
}

function injectWaterWave(shader: ChunkShader, u: WaterWaveUniforms) {
  shader.uniforms.uTime = u.time;
  shader.uniforms.uTide = u.tide;
  shader.uniforms.uWaveAmp = u.waveAmp;
  shader.uniforms.uWindDir = u.windDir;
  shader.vertexShader =
    'attribute float aSway;\nuniform float uTime;\nuniform float uTide;\nuniform float uWaveAmp;\n' +
    'uniform vec2 uWindDir;\n' +
    'varying vec3 vWaterPos;\nvarying float vWaterOpen;\n' +
    shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
        vWaterPos = (modelMatrix * vec4(position, 1.0)).xyz;
        vWaterOpen = aSway;
        vec3 wPos = vWaterPos;
        float disp;
        float open = clamp(aSway, 0.0, 1.0);
        float amp = uWaveAmp * open;
        vec2 wd = normalize(uWindDir + vec2(1e-5, 0.0));
        float h = 0.0;
        // ${OCEAN.WAVE_BANDS} 频叠加：主方向跟随风场，黄金角逐层错开方向 / 波长
        for (int i = 0; i < ${OCEAN.WAVE_BANDS}; i++) {
          float fi = float(i);
          float ang = fi * 2.39996;
          vec2 dir = vec2(wd.x * cos(ang) - wd.y * sin(ang), wd.x * sin(ang) + wd.y * cos(ang));
          float k = 0.55 + fi * 0.73;
          float ph = dot(wPos.xz, dir) * (k * 0.45) + uTime * (1.1 + fi * 0.27);
          float falloff = 1.0 / (1.0 + fi * 0.65);
          h += sin(ph) * falloff + 0.35 * cos(ph * 1.37 + fi) * falloff;
        }
        // 归一振幅后乘开阔度 / 天气倍率；潮位只对开阔海面生效
        disp = clamp(h * 0.085 * amp + uTide * open, -0.12, 0.5);
        transformed.y += disp;`,
    );
}

/**
 * 植物风摆：aSway 为每顶点权重（底部 0 → 顶部 = 植物高度）。
 *
 * 「愿春风永续」把原来单一的各向 sin 升级为「风向 + 持续强度 + 阵风」三轴模型：
 * - 位移沿风向弯曲（uWindDir），风越大弯得越低；
 * - 阵风包络（uWindGust）让整片花海一阵一阵低头，而不是机械匀速摆动；
 * - 世界坐标哈希给每株不同的相位 / 幅度，花海不会像一块布同步抖动；
 * - 保留少量原各向摆动，无风时仍有极轻的呼吸感。
 *
 * 位移完全由世界坐标 + 时间驱动，因此相邻区块的接缝处相位连续；
 * 普通方块 aSway=0，水面与地形不受影响。
 */
function injectSway(
  shader: ChunkShader,
  time: { value: number },
  dir: { value: THREE.Vector2 },
  strength: { value: number },
  gust: { value: number },
) {
  shader.uniforms.uSwayTime = time;
  shader.uniforms.uWindDir = dir;
  shader.uniforms.uWindStrength = strength;
  shader.uniforms.uWindGust = gust;
  shader.vertexShader =
    'attribute float aSway;\nuniform float uSwayTime;\nuniform vec2 uWindDir;\nuniform float uWindStrength;\nuniform float uWindGust;\n' +
    shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
    vSway = aSway;
    if (aSway > 0.0) {
      vec3 swayPos = (modelMatrix * vec4(position, 1.0)).xyz;
      float phase = swayPos.x * 0.63 + swayPos.z * 0.71;
      // 每株相位 / 幅度差异：世界坐标整数哈希，花海不会整片同步
      float plantHash = fract(sin(dot(floor(swayPos.xz), vec2(127.1, 311.7))) * 43758.5453);
      float amp = aSway * (0.58 + 0.42 * plantHash);
      // 阵风沿世界坐标缓慢扫过，形成可见的「风浪」
      float gustWave = uWindGust * (0.62 + 0.38 * sin(uSwayTime * 0.37 - phase * 0.08));
      float wind = uWindStrength * (0.55 + 0.45 * gustWave);
      // 沿风向的持续弯曲
      float bend = (0.030 + 0.050 * wind) * amp;
      // 花穗高频抖动（阵风越强越明显）
      float flutter = sin(uSwayTime * (3.1 + plantHash * 1.9) + phase * 3.3) * 0.011 * amp * (0.35 + wind);
      transformed.x += uWindDir.x * bend + flutter * 0.85;
      transformed.z += uWindDir.y * bend + flutter * 0.65;
      // 无风时的极轻呼吸，避免完全僵死
      transformed.x += sin(uSwayTime * 1.35 + phase) * amp * 0.018 * (1.0 - wind * 0.55);
      transformed.z += cos(uSwayTime * 1.12 + phase * 1.27) * amp * 0.014 * (1.0 - wind * 0.55);
    }`,
    );
}

/** 每帧脏队列条目；对象由 ChunkManager.dirtyPool 复用，勿跨帧持有引用 */
interface DirtyEntry {
  x: number;
  sy: number;
  z: number;
  d2: number;
  refresh: boolean;
  out: boolean;
}

/**
 * 区块流式加载：按玩家位置生成 / 网格化 / 卸载。
 *
 * v1.3.0：网格化默认在 Worker 中执行（?worker&inline 的 Blob Worker，
 * 兼容单文件 file:// 产物）。主线程每帧只做：生成区块数据、构建 halo 快照、
 * 派发任务、收割结果、建 GPU 几何。若 Worker 无法创建或报错，自动回退
 * 主线程同步路径，保证 dist/index.html 双击仍可玩。
 *
 * v1.3.0：网格化 Worker 升级为**池**（默认 min(hardwareConcurrency-1, 4)，
 * ?workers=N 可覆盖），用 least-busy 把任务摊到多个 Worker，解除单 Worker 吞吐上限；
 * 任一 Worker 失败即整体回退主线程。结果按 wid 回显计数，保证计数与派发一致。
 */

export class ChunkManager implements System {
  readonly name = 'chunks';
  renderDistance: number;
  /** 驻留区块总上限（视距内区块不因上限被淘汰） */
  readonly maxResident: number;
  private readonly retentionMargin: number;
  private readonly minResidencySec: number;
  /** 已释放资源标记：dispose() 幂等，update() 在释放后不再调度 */
  private disposed = false;
  readonly materials: {
    opaque: THREE.MeshBasicMaterial;
    /** 仅 ?emerge=0 对照路径使用 */
    emissive: THREE.MeshBasicMaterial;
    transparent: THREE.MeshBasicMaterial;
    water: THREE.MeshBasicMaterial;
  };
  /** 昼夜强度（0~1），由 Sky 每帧写入 shader */
  readonly lightUniform = { value: 1 };
  /** 太阳颜色，日出/日落时给天空光染色 */
  readonly sunTint = { value: new THREE.Color(1, 1, 1) };
  /** 季相权重（春, 夏, 秋, 冬）：默认纯夏 = 中性，季相着色分支完全跳过 */
  readonly seasonMix = { value: new THREE.Vector4(0, 1, 0, 0) };
  /** 高度场太阳阴影；null = 未启用（shader 不含阴影分支） */
  readonly sunShadows: SunShadowField | null;
  readonly sunShadowUniforms: SunShadowUniforms | null;
  /** 阳光遮挡判定：液体与十字面植物不投影（见 sunShadows.ts） */
  private readonly shadowOccluder: (id: number) => boolean;
  private waterTime = { value: 0 };
  /**
   * 动态海洋水面 uniforms：uTide=tideAt().visualOffset（夹 [-0.12,+0.5]）、
   * uWaveAmp=天气×阵风倍率。
   * 这些值由本类 refreshOceanUniforms() 每帧驱动；S1 可用 setOceanState() 注入真实 day/weather 时钟。
   * 原太阳方向 / 反射色 / 洋流方向 uniforms 与细腻着色开关已随 P1/P3 移除，此处不再保留死字段。
   */
  readonly waterUniforms = {
    uTide: { value: 0 },
    uWaveAmp: { value: 1 },
  };
  /** 世界 seed：潮汐确定性派生用（读自生成器，不新增存档字段） */
  private readonly worldSeed: number;
  /** S1 注入的权威时钟（day/dayTime/weather）；未注入时用 waterTime 派生的视觉时钟兜底 */
  private oceanClock: { day: number; dayTime: number; weather: number } | null = null;
  /** 天气驱动的浪高倍率（1 + k×intensity），由 setOceanState 写入 */
  private waveWeatherScale = 1;
  /** 潮位直接覆盖值（优先于 tideAt 派生），供 S1 注入权威快照 */
  private tideOverride: number | null = null;
  /** 风场 uniforms：由组装根每帧用 WindSystem.current 写入，区块间共享同一份方向 */
  private windDir = { value: new THREE.Vector2(1, 0) };
  private windStrength = { value: 0.3 };
  private windGust = { value: 0 };
  private meshes = new Map<string, ChunkMeshes>();
  private centerX = 0;
  private centerZ = 0;
  private genSpiral: [number, number][] = [];
  private spiralRadius = -1;
  /** initialLoad() 期间为 true：主循环不得并发消费 dirty */
  private loading = false;

  // ---- Worker 调度状态 ----
  private workers: Worker[] = [];
  /** 每个 Worker 当前在途任务数，用于 least-busy 派发 */
  private busy: number[] = [];
  /** 每个 Worker 已确认的配置 revision（-1 表示尚未收到 config） */
  private workerConfig: number[] = [];
  private mode: 'worker' | 'main' = 'worker';
  private greedyOption: boolean;
  private mergeEmissiveOption: boolean;
  private packedLightingOption: boolean;
  private readonly mobileMode: boolean;
  private config: MeshConfig | null = null;
  private configRevision = 0;
  private generation = 0;
  private inFlight = new Map<string, InFlight>();
  /**
   * section 最近一次派发的代次。排队中的旧结果落地时须与此核对：
   * 区块卸载→同坐标重建会换代次，旧几何即使熬过 inFlight 检查也不得上屏。
   * 卸载时按列删除，规模与驻留 section 同量级。
   */
  private latestMeshGeneration = new Map<string, number>();
  /** 视距外的脏标记暂存区：驻留网格可能在 R+2..R+8，配置失效后仍需靠近时重网格化 */
  private deferredDirty = new Set<string>();
  /**
   * 脏队列构建池（性能）：派发前把 world.dirty 全量转 DirtyEntry[]，快速移动时
   * dirty 常驻数十条 —— 每帧等量新建 entry 与解析数组会给 GC 叠加稳定压力。
   * entry 与列表按下标复用（仅本函数内消费，无跨帧引用）。
   */
  private dirtyPool: DirtyEntry[] = [];
  private dirtyListBuf: DirtyEntry[] = [];
  private dirtyKeyTmp: [number, number, number] = [0, 0, 0];

  // ---- 地形生成 Worker 池（与网格化池相互独立，避免互相抢活）----
  private genWorkers: Worker[] = [];
  /** 每个生成 Worker 当前在途任务数，用于 least-busy 派发 */
  private genBusy: number[] = [];
  /** main = 同步回退（自定义生成器 / 池构造失败 / 运行期错误） */
  private genMode: 'worker' | 'main' = 'main';
  /** 复刻生成器所需配置（构造期一次性取自 world.generator） */
  private genConfig: GenConfig | null = null;
  /** world.generator 是否可被 Worker 复刻（自定义生成器为 false，永远走主线程） */
  private genSupported = false;
  private pendingGen = new Map<string, PendingGen>();
  /** 走 Worker 预计算光照落地的列数（诊断） */
  private preLightColumns = 0;
  private pendingResults: WorkerResponse[] = [];
  private totals: MeshStats & { chunks: number } = { quads: 0, vertices: 0, merged: 0, ms: 0, chunks: 0 };
  /** 每帧网格落地预算（ms）：0 / Infinity = 不限制 */
  readonly applyBudgetMs: number;
  /** Worker 结果先进队列，再由 flushApply() 按预算落地 */
  private readonly applyQueue = new MeshApplyQueue();
  private readonly applyStats = { applied: 0, peak: 0, budgetMisses: 0 };

  // ---- 透明通道按几何距离排序（解决玻璃/水叠加穿帮） ----
  private camera: THREE.Camera | null = null;
  private sortTmp = new THREE.Vector3();
  private camWorld = new THREE.Vector3();
  private lastSortCam = new THREE.Vector3(Infinity, Infinity, Infinity);
  private sortAcc = 0;
  /** 透明排序检查间隔（秒）：0.25s 足够，相机位移 > 0.25 格仍会立即重排 */
  private readonly sortIntervalSec: number;
  private backpressureAcc = 0;
  private sortDirty = true;
  /** 列级「是否已有任意 section 网格」：meshCount / 诊断统计用，避免每次遍历全部 section */
  private readonly meshedColumns = new Set<string>();
  /** 自愈扫描节流：每 0.25s 一次，不必每帧翻 512 列 × 16 段 */
  private healAcc = 0;
  /** 卸载扫描节流：与自愈同频，驻留策略不必每帧重算 */
  private evictAcc = 0;
  /**
   * 快照缓冲池：Worker 用完把 data/sky/block 原路 transfer 回来，
   * 下一帧派发直接复用。池上限 = 同时在途任务的合理峰值，避免无限增长。
   */
  private readonly snapshotPool: SnapshotBuffers[] = [];
  /** 当前驻留几何的 quad / 顶点数：替换与卸载时加减，供诊断使用 */
  private residentQuads = 0;
  private residentVertices = 0;
  /**
   * 生产化 L1 · GPU 天空光列同步桥（仅实验轨道；默认 WebGL 恒 null）。
   * 由注册处工厂给出纯形状句柄，本文件不 import 任何 three/webgpu 代码。
   */
  private skyBridge: SkyColumnBridgeHandle | null = null;
  private skySyncAcc = 0;
  /** 实验性玩法「透明排序」：false 时不做距离排序，透明网格用固定 renderOrder=2 */
  transparentSortEnabled = true;
  private sortWasEnabled = true;
  private transparentOrderCache: { key: string; pass: 'transparent' | 'water'; dist: number; order: number }[] = [];

  constructor(
    private world: World,
    private scene: THREE.Scene,
    private atlas: TextureAtlas,
    private events: EventService,
    renderDistance: number,
    options: ChunkManagerOptions = {},
  ) {
    // 动态海洋的确定性 seed 直接取自生成器（与 S1 tideAt/currentAt 同源），不落存档。
    const seedSrc = this.world.generator as unknown as { workerConfig?: { seed: number }; seed?: number };
    this.worldSeed = seedSrc.workerConfig?.seed ?? seedSrc.seed ?? 2026;
    this.renderDistance = renderDistance;
    this.mobileMode = options.mobile ?? false;
    const policy = resolveResidencyPolicy(this.mobileMode, {
      maxResident: options.maxChunks,
      retentionMargin: options.retentionMargin,
      minResidencySec: options.minResidencySec,
    });
    this.maxResident = policy.maxResident;
    this.retentionMargin = policy.retentionMargin;
    this.minResidencySec = policy.minResidencySec;
    this.greedyOption = options.greedy ?? true;
    this.mergeEmissiveOption = options.mergeEmissive ?? true;
    this.packedLightingOption = options.packedLighting ?? true;
    this.applyBudgetMs = options.applyBudgetMs ?? (this.mobileMode ? APPLY_BUDGET_MOBILE_MS : APPLY_BUDGET_DESKTOP_MS);
    this.sortIntervalSec = options.transparentSortIntervalSec ?? 0.25;
    this.camera = options.camera ?? null;
    this.sunShadows = options.sunShadows === false ? null : new SunShadowField();
    this.sunShadowUniforms = this.sunShadows?.uniforms ?? null;
    // 水 / 岩浆不投影（否则水下与熔岩上方会整体压暗），十字面植物同理
    const noShadow = new Set<number>();
    for (const b of world.registry.all()) if (b.liquid || b.shape === 'cross') noShadow.add(b.id);
    this.shadowOccluder = (id) => id !== 0 && !noShadow.has(id);
    this.materials = {
      // 明暗走 aShade 单分量，不再需要 vertexColors
      opaque: new THREE.MeshBasicMaterial({ map: atlas.texture, alphaTest: 0.5 }),
      // 仅在对照路径（?emerge=0）下被使用；默认路径不自发光几何，不会编译出 program
      emissive: new THREE.MeshBasicMaterial({ map: atlas.texture, alphaTest: 0.5 }),
      transparent: new THREE.MeshBasicMaterial({
        map: atlas.texture,
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      water: new THREE.MeshBasicMaterial({
        map: atlas.texture,
        transparent: true,
        opacity: 0.78,
        // N4：显式声明深度测试；保持 depthWrite:false / DoubleSide 以维持水下可读性
        depthTest: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    };
    // ---- 生产化 L1：实验轨道把四个通道整体切到 TSL 节点材质 ----
    // GLSL onBeforeCompile 注入在 WebGPURenderer 下被忽略（区块只剩贴图、没有烘焙光照）；
    // 注册处提供 TSL 核心光照链后，实验轨道改走节点材质并跳过整段 GLSL 注入链。
    // 默认轨道注册处为 null，下面原逻辑逐位不变。
    const factories = getMaterialFactories();
    const nodeTrack = !!factories?.createChunkLightMaterial && this.packedLightingOption;
    if (factories?.createChunkLightMaterial) {
      const gwlight = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('gwlight') : null;
      const storageOverlay = gwlight === 'storage'; // 兼容旧诊断档
      // 生产化 L1 最后一项：compute 结果默认接入主渲染链（坐标 / 派发时机 / 默认开启
      // + 失败回退 CPU aLight）；?gwlight=cpu 走全 CPU 对照。
      // 活跃实例由 WebGPU 后端创建时登记，设备丢失重建后本桥每次 sync 重读注册处。
      this.skyBridge = factories.createSkyColumnBridge?.({ enabled: gwlight !== 'cpu' }) ?? null;
      // 与 GLSL 注入的每帧 uniform 集合同一份对象：节点 uniform 靠 onFrameUpdate 回读，
      // 主链 refresh / update 照旧写这一处，不需要为节点轨道另开同步路径
      const motionUniforms = {
        waterTime: this.waterTime,
        windDir: this.windDir,
        windStrength: this.windStrength,
        windGust: this.windGust,
        tide: this.waterUniforms.uTide,
        waveAmp: this.waterUniforms.uWaveAmp,
      };
      const baseOpts = {
        map: atlas.texture,
        daylight: this.lightUniform,
        sunTint: this.sunTint,
        storageOverlay,
        storageNode: this.skyBridge?.storageNode() ?? null,
        storageEnabled: this.skyBridge?.enabledNode() ?? null,
        // 与 GLSL 通道 installTiledAtlas(this.atlas.tileUvSize) 同源，图集扩容自动跟随
        tileUvSize: this.atlas.tileUvSize,
        motionUniforms,
        // 与 injectLight 的 uSeasonMix / shadows 同源：季相 / 雪顶 / 太阳阴影节点化
        seasonMix: this.seasonMix,
        sunShadowUniforms: this.sunShadowUniforms,
      };
      // 草侧 overlay 与 GLSL 通道同条件、同源 UV（图集换档自动跟随）
      const grassUv = this.atlas.hasTile?.(GRASS_OVERLAY_TILE) ? this.atlas.uv(GRASS_OVERLAY_TILE) : null;
      const grassOverlayUv: readonly [number, number, number, number] | undefined = grassUv
        ? [grassUv[0], grassUv[1], grassUv[2] - grassUv[0], grassUv[3] - grassUv[1]]
        : undefined;
      this.materials.opaque = factories.createChunkLightMaterial({
        ...baseOpts,
        alphaTest: 0.5,
        grassOverlayUv,
        motion: 'sway',
      }) as THREE.MeshBasicMaterial;
      this.materials.emissive = factories.createChunkLightMaterial({
        ...baseOpts,
        alphaTest: 0.5,
      }) as THREE.MeshBasicMaterial;
      this.materials.transparent = factories.createChunkLightMaterial({
        ...baseOpts,
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
        side: THREE.DoubleSide,
        borderAdjacency: true,
        motion: 'sway',
      }) as THREE.MeshBasicMaterial;
      this.materials.water = factories.createChunkLightMaterial({
        ...baseOpts,
        transparent: true,
        opacity: 0.78,
        depthTest: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        motion: 'wave',
      }) as THREE.MeshBasicMaterial;
    }
    // 不透明 / 半透明通道：烘焙光照 + 昼夜天空光
    if (!nodeTrack) {
      for (const mat of [this.materials.opaque, this.materials.transparent]) {
        mat.onBeforeCompile = (shader) =>
          injectLight(
            shader,
            this.lightUniform,
            this.sunTint,
            this.packedLightingOption,
            this.sunShadowUniforms,
            this.seasonMix,
          );
        mat.customProgramCacheKey = () =>
          `light-${this.packedLightingOption ? 'packed8' : 'float2'}${this.sunShadowUniforms ? '-sunshadow' : ''}`;
      }
      // 水面：先注入光照；多频浪 / 潮汐由 injectWaterWave 顶点注入（见下方串联）
      this.materials.water.customProgramCacheKey = () =>
        `light-${this.packedLightingOption ? 'packed8' : 'float2'}-wave${this.sunShadowUniforms ? '-sunshadow' : ''}`;
      this.materials.water.onBeforeCompile = (shader) => {
        injectLight(
          shader,
          this.lightUniform,
          this.sunTint,
          this.packedLightingOption,
          this.sunShadowUniforms,
          this.seasonMix,
        );
      };
      // 对照路径的旧 emissive 通道：只乘面明暗，不参与光照
      if (!this.mergeEmissiveOption) {
        this.materials.emissive.onBeforeCompile = (shader) => injectLegacyEmissive(shader);
      }
      // 植物风摆：不透明 / 半透明通道（v1.5.1 起自发光已并入不透明，无需单独注入）；
      // 水面另有波动，不叠加
      for (const ch of ['opaque', 'transparent'] as const) {
        const prev = this.materials[ch].onBeforeCompile;
        this.materials[ch].onBeforeCompile = (shader, renderer) => {
          prev?.call(this.materials[ch], shader, renderer);
          injectSway(shader, this.waterTime, this.windDir, this.windStrength, this.windGust);
        };
      }
      // 各通道统一安装图集平铺（会串联 water 已有的 onBeforeCompile）
      // tile UV 尺寸取自本张图集实例：GRID 换档后 shader 必须跟着换，不能写死常量
      for (const ch of MESH_CHANNELS) installTiledAtlas(this.materials[ch], this.atlas.tileUvSize);
      // 草侧 overlay（P4-F）：只装不透明通道。tile UV 走 uniform，顶点布局不扩；
      // 缺 tile 时 shader 的族 1 分支永不触发（mesher 也不写该族）。
      if (this.atlas.hasTile?.(GRASS_OVERLAY_TILE)) {
        const [u0, v0, u1, v1] = this.atlas.uv(GRASS_OVERLAY_TILE);
        installGrassOverlay(this.materials.opaque, [u0, v0, u1 - u0, v1 - v0]);
      }
      // 玻璃边框条：只装在透明通道。aAdj 在所有几何里都有（非玻璃为 0），
      // 草侧 overlay 接入时在对应通道另装族语义，不复用这里的像素规则。
      installBorderAdjacency(this.materials.transparent);
      // 水面波浪顶点注入：在图集注入之后再串一层
      {
        const prev = this.materials.water.onBeforeCompile;
        this.materials.water.onBeforeCompile = (shader, renderer) => {
          prev?.call(this.materials.water, shader, renderer);
          injectWaterWave(shader, {
            time: this.waterTime,
            tide: this.waterUniforms.uTide,
            waveAmp: this.waterUniforms.uWaveAmp,
            windDir: this.windDir,
          });
        };
      }
    }

    if (options.forceMainThread) {
      this.mode = 'main';
    } else {
      this.spawnWorkers(ChunkManager.decidePoolSize(options.workers, this.mobileMode));
    }
    this.getConfig(); // 建立低频配置并向所有 Worker 下发
    // 地形生成池：仅当 world.generator 可被 Worker 逐位复刻且未强制主线程时启用；
    // 自定义生成器（插件替换）没有标记，保持主线程同步生成，行为完全不变。
    const generatable = asWorkerGeneratable(this.world.generator);
    this.genSupported = !!generatable;
    if (!options.forceMainThread && generatable) {
      // ids 必须给全量表：构造器除 30 个规范名外，群系 profile 还会按名查 surface /
      // filler / plants / strata 等，只带 this.ids 会让这些查询在 Worker 里退化成 0
      const cfg = generatable.workerConfig;
      this.genConfig = {
        seed: cfg.seed,
        ids: this.collectBlockIds(),
        options: cfg.options,
        light: this.buildLightTables(),
      };
      this.spawnGenWorkers(ChunkManager.decideGenPoolSize(options.genWorkers, this.workers.length, this.mobileMode));
    }
  }

  /** 方块名 → id 全量表（生成 Worker 与主线程共用同一份来源） */
  private collectBlockIds(): Record<string, number> {
    const ids: Record<string, number> = {};
    for (const b of this.world.registry.all()) ids[b.name] = b.id;
    return ids;
  }

  /** 光照列扫描的按 id 属性表（与 LightEngine 内部那张表同一构建函数） */
  private buildLightTables() {
    return buildLightTables(this.world.registry.all());
  }

  /** 建立 Worker 池；构造不完整时整体回退主线程，不留「部分 Worker」残池 */
  private spawnWorkers(want: number): void {
    // 构造期失败统一由 createWorkerPool 回滚：不再留下「部分 Worker + worker 模式」的残池
    const pool = createWorkerPool(MeshWorker, want);
    if (pool.partial) {
      console.warn('[mesher] Worker 池构造不完整，整体回退主线程同步网格化');
      this.fallbackToMain();
      return;
    }
    this.mode = 'worker';
    for (const w of pool.workers) {
      w.onmessage = (e: MessageEvent<WorkerResponse>) => {
        this.pendingResults.push(e.data);
      };
      w.onerror = (e) => {
        console.warn('[mesher] Worker 运行失败，回退主线程同步网格化：', e.message);
        this.fallbackToMain();
      };
      w.onmessageerror = () => {
        console.warn('[mesher] Worker 回传反序列化失败，回退主线程同步网格化');
        this.fallbackToMain();
      };
      this.workers.push(w);
      this.busy.push(0);
      this.workerConfig.push(-1);
    }
  }

  /** 推断生成 Worker 池规模：默认从网格池里匀出 1~2 个，避免小核机开太多线程 */
  private static decideGenPoolSize(override: number | undefined, meshWorkers: number, mobile: boolean): number {
    if (override !== undefined) return Math.max(0, Math.min(4, Math.floor(override)));
    return Math.max(1, Math.min(mobile ? 1 : 2, Math.max(1, meshWorkers - 1)));
  }

  /** 建立生成 Worker 池；构造不完整时整体回退主线程同步生成（不影响网格化池） */
  private spawnGenWorkers(want: number): void {
    if (want <= 0) return;
    const pool = createWorkerPool(MeshWorker, want);
    if (pool.partial) {
      console.warn('[worldgen] 生成 Worker 池构造不完整，回退主线程同步生成');
      return;
    }
    this.genMode = 'worker';
    const cfg = this.genConfig as GenConfig;
    for (const w of pool.workers) {
      // 两个池共用 pendingResults 缓冲，靠消息上的 channel 分流
      w.onmessage = (e: MessageEvent<WorkerResponse>) => {
        this.pendingResults.push(e.data);
      };
      w.onerror = (e) => {
        console.warn('[worldgen] 生成 Worker 运行失败，回退主线程同步生成：', e.message);
        this.fallbackGenToMain();
      };
      w.onmessageerror = () => {
        console.warn('[worldgen] 生成 Worker 回传反序列化失败，回退主线程同步生成');
        this.fallbackGenToMain();
      };
      this.genWorkers.push(w);
      this.genBusy.push(0);
    }
    for (let i = 0; i < this.genWorkers.length; i++) {
      this.genWorkers[i].postMessage({ type: 'genConfig', config: cfg, wid: i });
    }
  }

  /**
   * 运行期调整地形生成线程（设置页）：
   * auto 按当前网格池规模推断，0 = 主线程同步。切换会先结算在途任务再重建池。
   */
  setGenThreads(spec: GenThreads): void {
    this.teardownGenWorkers();
    this.genMode = 'main';
    if (!this.genSupported || !this.genConfig) return;
    const want =
      spec === 'auto'
        ? ChunkManager.decideGenPoolSize(undefined, Math.max(1, this.workers.length), this.mobileMode)
        : spec;
    if (want <= 0) return;
    this.spawnGenWorkers(want);
  }

  /** 销毁生成池；在途生成任务立即结算，区块由同步路径重新认领 */
  private teardownGenWorkers(): void {
    for (const w of this.genWorkers) {
      try {
        w.terminate();
      } catch {
        /* 已销毁 */
      }
    }
    this.genWorkers = [];
    this.genBusy = [];
    // 只丢弃生成通道的回传，网格池的消息必须保留
    this.pendingResults = this.pendingResults.filter((m) => {
      if (m.type === 'genResult') return false;
      if (m.type === 'error' && m.channel === 'gen') return false;
      return true;
    });
    for (const rec of this.pendingGen.values()) rec.resolve();
    this.pendingGen.clear();
  }

  /** 生成池整体失效：后续区块改由主线程同步生成 */
  private fallbackGenToMain(): void {
    if (this.genMode === 'main') return;
    this.genMode = 'main';
    this.teardownGenWorkers();
  }

  /** 销毁当前 Worker 池；在途任务立即改由主线程补算，避免 Promise 永挂 */
  private teardownWorkers(): void {
    for (const w of this.workers) {
      try {
        w.terminate();
      } catch {
        /* 已销毁 */
      }
    }
    this.workers = [];
    this.busy = [];
    this.workerConfig = [];
    // 旧网格池的回传不能再计入新池 busy；生成通道共用 pendingResults 且由独立 gen 池负责，
    // 必须保留，否则对应 pendingGen 永不被删除，区块永远停在未生成态、脏标记也随之钉死。
    this.pendingResults = this.pendingResults.filter((m) => 'channel' in m && m.channel === 'gen');
    const pending = [...this.inFlight.entries()];
    this.inFlight.clear();
    for (const [key, rec] of pending) {
      const [cx, sy, cz] = parseSectionKey(key);
      try {
        this.applySync(cx, sy, cz);
      } catch (e) {
        console.error(`[mesher] 池重建补算失败 (${cx},${sy},${cz})，跳过该分段：`, e);
      }
      rec.resolve();
    }
    // 重建池后必须让 getConfig() 重新下发配置：新 Worker 的 config 初始为 null，
    // 只有收到 config 才会排空 mesh.worker.ts 的 queued。若这里不置空，
    // getConfig() 会直接返回旧对象、不触发 postConfig()，新池将永远收不到配置。
    this.config = null;
  }

  /**
   * 开发者设置：运行期调整网格化线程数。
   * 0 = 主线程同步网格化；1~8 = 重建对应规模的 Worker 池。
   * 重建期间在途任务由主线程补算，已有网格保留，不会丢区块。
   */
  setWorkerPoolSize(want: number): void {
    const n = Math.max(0, Math.min(8, Math.floor(want)));
    if (n === 0) {
      if (this.mode !== 'main') this.fallbackToMain();
      return;
    }
    if (this.mode === 'worker' && this.workers.length === n) return;
    this.teardownWorkers();
    this.spawnWorkers(n);
    this.getConfig();
  }

  /** 自动档推荐的 Worker 池规模（设置页展示用） */
  recommendedPoolSize(): number {
    return ChunkManager.decidePoolSize(undefined, this.mobileMode);
  }

  // ---- 可观测状态（调试面板 / 自动化测试 / 性能基准） ----
  get meshCount() {
    return this.meshedColumns.size;
  }
  /** 已网格化的 section 数（诊断用：一列最多 SECTIONS 个，当前为 16） */
  get sectionMeshCount() {
    return this.meshes.size;
  }
  get lightingMode(): VertexLightMode {
    return this.packedLightingOption ? 'packed8' : 'float2';
  }
  get vertexLightBytes(): number {
    return this.packedLightingOption ? 1 : 8;
  }

  setPackedLighting(v: boolean): void {
    // 节点轨道的 aLight 解包固定 packed8（默认档）；float2 切换只在 GLSL 轨道支持
    if (getMaterialFactories()?.createChunkLightMaterial) return;
    if (this.packedLightingOption === v) return;
    this.packedLightingOption = v;
    for (const entry of this.meshes.values()) {
      for (const mesh of [entry.opaque, entry.emissive, entry.transparent, entry.water]) {
        if (!mesh) continue;
        const attr = mesh.geometry.getAttribute('aLight') as THREE.BufferAttribute | undefined;
        if (!attr) continue;
        if (v && attr.itemSize === 2) {
          const lights = attr.array as ArrayLike<number>;
          mesh.geometry.setAttribute('aLight', new THREE.BufferAttribute(packVertexLights(lights), 1));
        } else if (!v && attr.itemSize === 1) {
          const packed = attr.array as ArrayLike<number>;
          mesh.geometry.setAttribute('aLight', new THREE.BufferAttribute(unpackVertexLights(packed), 2));
        }
      }
    }
    for (const mat of [this.materials.opaque, this.materials.transparent, this.materials.water]) {
      mat.needsUpdate = true;
    }
  }
  /** 当前驻留区块总数（诊断 / 基准用） */
  get residentCount() {
    return this.world.chunks.size;
  }
  get isLoading() {
    return this.loading;
  }
  get mesherMode(): 'worker' | 'main' {
    return this.mode;
  }
  get workerCount(): number {
    return this.workers.length;
  }
  get inFlightCount() {
    return this.inFlight.size;
  }
  /** 在途地形生成任务数（诊断 / 基准用） */
  get genPendingCount() {
    return this.pendingGen.size;
  }
  /**
   * 走「生成 Worker 预计算光照」落地的列数（诊断用）。
   * 与 generatedCount 的差值就是退回主线程补算的列（有编辑差分 / 扩展点改写 / 出错回退）。
   */
  get preLightColumnCount() {
    return this.preLightColumns;
  }
  /** 生成 Worker 池规模（诊断用；0 = 未启用 / 已回退） */
  get genWorkerCount() {
    return this.genWorkers.length;
  }
  /** 地形生成通道：worker = 异步，main = 主线程同步回退 */
  get generationMode(): 'worker' | 'main' {
    return this.genMode;
  }
  get meshStats() {
    // quads / vertices / chunks 反映「当前驻留几何」，用于诊断每区块 quad 预算；
    // merged / ms 是累计工作量，排查合并收益与耗时用。
    return {
      ...this.totals,
      quads: this.residentQuads,
      vertices: this.residentVertices,
      chunks: this.meshedColumns.size,
    };
  }
  /** 运行时诊断 / 基准：网格落地队列的积压、峰值与预算命中情况 */
  get meshApplyStats() {
    return { queued: this.applyQueue.size, ...this.applyStats };
  }
  /** 运行时诊断：所有 Worker 是否都已确认当前配置 */
  get configReady(): boolean {
    if (this.config === null) return false;
    if (this.mode === 'main') return true;
    return this.workers.length > 0 && this.workers.every((_, i) => this.workerConfig[i] === this.configRevision);
  }
  get configRevisionValue(): number {
    return this.configRevision;
  }
  /** 运行时诊断：该区块是否已有网格 / 是否在途 */
  hasMesh(cx: number, cz: number): boolean {
    return this.meshedColumns.has(chunkKey(this.wrapChunkX(cx), this.wrapChunkZ(cz)));
  }
  hasInFlight(cx: number, cz: number): boolean {
    cx = this.wrapChunkX(cx);
    cz = this.wrapChunkZ(cz);
    for (let sy = 0; sy < SECTIONS; sy++) {
      if (this.inFlight.has(sectionKey(cx, sy, cz))) return true;
    }
    return false;
  }

  /** 冒烟 / 诊断现场：world.dirty 残留键按阻塞原因分类，避免只剩一个 size 数字猜根因 */
  dirtyDiagnostics(): {
    total: number;
    ungenerated: number;
    inFlight: number;
    queued: number;
    outOfGenRadius: number;
    sample: string[];
  } {
    const R = this.renderDistance;
    let ungenerated = 0;
    let inFlight = 0;
    let queued = 0;
    let outOfGenRadius = 0;
    const sample: string[] = [];
    for (const key of this.world.dirty) {
      const [x, , z] = parseSectionKey(key);
      if (!this.world.getChunk(x, z)?.generated) ungenerated++;
      if (this.inFlight.has(key)) inFlight++;
      if (this.applyQueue.has(key)) queued++;
      const d = this.chunkDist(x, z);
      if (!inChunkGenRadius(d.dx, d.dz, R)) outOfGenRadius++;
      if (sample.length < 8) sample.push(key);
    }
    return { total: this.world.dirty.size, ungenerated, inFlight, queued, outOfGenRadius, sample };
  }
  /** 透明/水通道的当前排序结果（按几何中心到相机距离远→近），用于调试与自动化断言 */
  get transparentOrder() {
    return this.transparentOrderCache.map((e) => ({ ...e }));
  }
  /** 排序条目数：调试面板只读长度，不必为拿长度复制整张表 */
  get transparentOrderCount() {
    return this.transparentOrderCache.length;
  }
  /** 每个 Worker 当前在途任务数（诊断用） */
  get workerBusy(): number[] {
    return [...this.busy];
  }
  get greedy() {
    return this.getConfig().greedy;
  }
  set greedy(v: boolean) {
    if (this.greedyOption === v) return;
    this.greedyOption = v;
    this.invalidateConfig();
  }

  /**
   * 方块/纹理注册变化后必须调用，否则 Worker 仍用旧元数据。
   *
   * v1.3.2 修复：旧实现只把 config 置 null 后调用 postConfig()，而 postConfig
   * 在 config 为 null 时会直接返回 —— Worker 永远收不到新配置；Worker 派发路径
   * 又不会调用 getConfig()。现在立即重建并下发，同时把所有已有网格重新入队。
   */
  invalidateConfig(): void {
    this.config = null;
    this.configRevision++;
    this.getConfig(); // 重建 + postConfig 下发给所有 Worker
    for (const key of this.meshes.keys()) this.world.dirty.add(key);
  }

  private getConfig(): MeshConfig {
    if (!this.config) {
      this.config = buildMeshConfig(
        this.world.registry,
        this.atlas,
        this.greedyOption,
        this.configRevision,
        this.mergeEmissiveOption,
      );
      this.postConfig();
    }
    return this.config;
  }

  private postConfig(): void {
    if (this.workers.length && this.config) {
      for (let i = 0; i < this.workers.length; i++) {
        this.workers[i].postMessage({ type: 'config', config: this.config, wid: i });
      }
    }
  }

  /**
   * 推断 Worker 池大小：默认按 CPU 核数留 1 给主线程、上限 4（避免小核机反而更慢）；
   * 传 override（?workers=N）时直接取 1..8 的夹紧值，便于基准对照。
   */
  private static decidePoolSize(override?: number, mobile = false): number {
    if (override && override >= 1) return Math.min(Math.max(1, Math.floor(override)), 8);
    const hc = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
    return Math.max(1, Math.min(hc - 1, mobile ? 2 : 4));
  }

  private takeSnapshots(): SnapshotBuffers | undefined {
    return this.snapshotPool.pop();
  }

  private recycleSnapshots(buffers: ArrayBuffer[] | undefined): void {
    if (!buffers || buffers.length < 3 || this.snapshotPool.length >= 12) return;
    const expected = (CHUNK_SIZE + 2) * (SECTION_HEIGHT + 2) * (CHUNK_SIZE + 2);
    // 尺寸不符（配置变更 / 旧版本 8 位回传）就不回收，宁可丢给 GC。
    // 先按字节数挡一道：data 是 16 位（2 字节/格），光照是 8 位（1 字节/格），
    // 这样也避免奇数字节长度喂给 Uint16Array 直接抛 RangeError。
    if (buffers[0].byteLength !== expected * 2) return;
    if (buffers[1].byteLength !== expected || buffers[2].byteLength !== expected) return;
    // 第 4 个是气候（W×W 列 × 2 字节），第 5 个才是 known；尺寸不符就不回收
    const climateLen = (CHUNK_SIZE + 2) * (CHUNK_SIZE + 2) * 2;
    const climate = buffers.length > 3 && buffers[3].byteLength === climateLen ? new Uint8Array(buffers[3]) : undefined;
    const data = new Uint16Array(buffers[0]);
    const sky = new Uint8Array(buffers[1]);
    const block = new Uint8Array(buffers[2]);
    this.snapshotPool.push(climate ? { data, sky, block, climate } : { data, sky, block });
  }

  /** 选最空闲的 Worker（在途任务数最少），并记一笔在途 */
  private pickWorker(): number {
    let best = 0;
    for (let i = 1; i < this.busy.length; i++) if (this.busy[i] < this.busy[best]) best = i;
    this.busy[best]++;
    return best;
  }

  private fallbackToMain(): void {
    if (this.mode === 'main') return;
    this.mode = 'main';
    this.teardownWorkers();
  }

  setCenter(x: number, z: number) {
    const nextX = Math.floor(x / CHUNK_SIZE);
    const nextZ = Math.floor(z / CHUNK_SIZE);
    const changed = nextX !== this.centerX || nextZ !== this.centerZ;
    this.centerX = nextX;
    this.centerZ = nextZ;
    // 行星上的 centerX/Z 是连续坐标；跨规范区块接缝时，已有网格要换到离玩家最近的副本。
    if (changed && this.world.planet?.enabled) this.repositionMeshes();
  }

  /** 规范区块坐标 -> 当前连续中心附近的渲染副本区块坐标。 */
  private nearestChunkCopy(cx: number, center: number): number {
    return this.world.planet?.enabled ? this.world.planet.nearestChunkCopy(cx, center) : cx;
  }

  /** 规范区块坐标 -> 当前中心附近的渲染原点（格）。 */
  private renderChunkX(cx: number): number {
    return this.nearestChunkCopy(cx, this.centerX) * CHUNK_SIZE;
  }

  private renderChunkZ(cz: number): number {
    return this.nearestChunkCopy(cz, this.centerZ) * CHUNK_SIZE;
  }

  /** 连续中心到规范区块的拓扑距离；经典无限世界等价于逐轴绝对差。 */
  private chunkDist(cx: number, cz: number): { dx: number; dz: number; d2: number } {
    if (this.world.planet?.enabled) {
      const dx = Math.abs(this.world.planet.chunkDelta(this.centerX, cx));
      const dz = Math.abs(this.world.planet.chunkDelta(this.centerZ, cz));
      return { dx, dz, d2: dx * dx + dz * dz };
    }
    const dx = Math.abs(cx - this.centerX);
    const dz = Math.abs(cz - this.centerZ);
    return { dx, dz, d2: dx * dx + dz * dz };
  }

  private wrapChunkX(cx: number): number {
    return this.world.planet?.enabled ? this.world.planet.wrapChunk(cx) : cx;
  }

  private wrapChunkZ(cz: number): number {
    return this.world.planet?.enabled ? this.world.planet.wrapChunk(cz) : cz;
  }

  /** 中心区块变化后，把所有 section 网格平移到最近的周期副本。 */
  private repositionMeshes(): void {
    for (const [key, entry] of this.meshes) {
      const [cx, , cz] = parseSectionKey(key);
      const x = this.renderChunkX(cx);
      const z = this.renderChunkZ(cz);
      for (const mesh of [entry.opaque, entry.emissive, entry.transparent, entry.water]) {
        if (!mesh) continue;
        mesh.position.x = x;
        mesh.position.z = z;
        mesh.updateMatrix();
      }
    }
    this.sortDirty = true;
  }

  /** 生成螺旋顺序（由近及远） */
  private spiral(radius: number): [number, number][] {
    if (this.spiralRadius === radius) return this.genSpiral;
    const list: [number, number][] = [];
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        if (inChunkGenRadius(dx, dz, radius)) list.push([dx, dz]);
      }
    }
    list.sort((a, b) => a[0] * a[0] + a[1] * a[1] - (b[0] * b[0] + b[1] * b[1]));
    this.genSpiral = list;
    this.spiralRadius = radius;
    return list;
  }

  /** 首次网格化前判断 section 自身是否全空；全空段不可能产生属于本段的面。 */
  private isEmptySection(cx: number, cz: number, sy: number): boolean {
    const chunk = this.world.getChunk(cx, cz);
    if (!chunk?.generated) return false;
    return chunk.isSectionEmpty(sy);
  }

  /**
   * 空 section 预清理：高度 256 下地表以上大部分段全空，邻列生成 / 光照 flush 却会把整列标脏。
   * 这些段不可能产生几何，直接记为空网格并清出队列，不能挤占 BACKLOG_LIMIT 与每帧派发预算。
   * 在途 / 已排队结果先让它们落地，避免旧几何覆盖空段记账。
   */
  private clearEmptyDirty(): void {
    if (this.world.dirty.size === 0) return;
    for (const key of this.world.dirty) {
      // 小优化：解析到复用数组，避免每个脏标记都分配一个 [x, sy, z] 数组
      parseSectionKeyInto(key, this.dirtyKeyTmp);
      const cx = this.dirtyKeyTmp[0];
      const sy = this.dirtyKeyTmp[1];
      const cz = this.dirtyKeyTmp[2];
      const chunk = this.world.getChunk(cx, cz);
      if (!chunk?.generated || !chunk.isSectionEmpty(sy)) continue;
      if (this.inFlight.has(key) || this.applyQueue.has(key)) continue;
      this.world.dirty.delete(key);
      this.rememberEmptySection(key, this.wrapChunkX(cx), this.wrapChunkZ(cz));
    }
  }

  /** 记录一个无几何空段，保持自愈扫描 / 卸载 / 诊断的既有记账语义。 */
  private rememberEmptySection(key: string, cx: number, cz: number): void {
    const old = this.meshes.get(key);
    if (old) {
      this.residentQuads -= old.quads;
      this.residentVertices -= old.quads * 4;
      this.disposeMeshes(old);
    }
    this.meshes.set(key, { quads: 0 });
    const firstOfColumn = !this.meshedColumns.has(chunkKey(cx, cz));
    this.meshedColumns.add(chunkKey(cx, cz));
    if (firstOfColumn) this.events.emit('chunk:meshed', { cx, cz });
  }

  /**
   * 请求一个区块的网格；同一 key 在途时复用记录（代次去重）。
   * wantPromise=false（流式调度的常态）时不分配 Promise，只有预载等待才要。
   */
  private requestMesh(cx: number, cz: number, sy: number, wantPromise = false): Promise<void> | null {
    // 连续副本坐标先归一到规范区块，保证 inFlight / dirty / meshes 使用同一把 key。
    cx = this.wrapChunkX(cx);
    cz = this.wrapChunkZ(cz);
    const key = sectionKey(cx, sy, cz);
    const existing = this.inFlight.get(key);
    if (existing) return wantPromise ? (existing.promise ?? this.adoptInFlight(existing)) : null;
    // 高度扩到 256 后，地表以上绝大多数 section 全是空气。邻列生成 / 光照传播
    // 会反复把这些段标脏；只要本段仍无方块，就不可能产生属于本段的面，
    // 直接清掉可能存在的旧空记录并记账，不再发送快照或空 Worker 任务。
    if (this.isEmptySection(cx, cz, sy)) {
      this.rememberEmptySection(key, cx, cz);
      return wantPromise ? Promise.resolve() : null;
    }
    const generation = ++this.generation;
    this.latestMeshGeneration.set(key, generation);
    const configRevision = this.configRevision;
    let resolve: () => void = () => {};
    const promise = wantPromise
      ? new Promise<void>((r) => {
          resolve = r;
        })
      : null;
    this.inFlight.set(key, { generation, configRevision, promise, resolve });
    // 网格调度是"有意义访问"：刷新 LRU 时钟，让缓冲区保留玩家真正看过的区块
    this.world.touchChunk(cx, cz);

    if (this.mode === 'main') {
      // H05：主线程路径必须兜住异常——applySync 抛错时若不释放 inFlight，
      // 该 key 永久卡在途，backlog 涨满后整条生成流停摆（initialLoad 则永挂黑屏）
      try {
        this.applySync(cx, sy, cz);
      } catch (e) {
        console.error(`[mesher] 主线程网格化失败 (${cx},${sy},${cz})，跳过该分段：`, e);
      }
      this.inFlight.delete(key);
      resolve();
    } else {
      // 防御性保证：任何 Worker 任务发出前，配置已构建并下发。
      // （invalidateConfig 现在会立即重建，但这里兜住未来新增的调用路径）
      this.getConfig();
      const wid = this.pickWorker();
      const snapshot = buildMeshSnapshot(this.world, cx, cz, sy, this.takeSnapshots());
      // known 为 null（9 格全已知）时不转移，Worker 侧按全已知处理
      const transfer = [snapshot.data.buffer, snapshot.sky.buffer, snapshot.block.buffer];
      // 气候缓冲随快照转移，回传顺序与 recycleSnapshots 的解析一致（climate 在 known 前）
      if (snapshot.climate) transfer.push(snapshot.climate.buffer);
      if (snapshot.known) transfer.push(snapshot.known.buffer);
      this.workers[wid].postMessage(
        { type: 'mesh', cx, cz, sy, generation, configRevision, snapshot, wid },
        // N4：known 位图与 data 同步转移，避免 Worker 侧收到丢失/复制的来源信息
        transfer,
      );
    }
    return promise;
  }

  /** 给已在途但没有 Promise 的记录补一个等待者（预载与流式派发撞车时） */
  private adoptInFlight(rec: InFlight): Promise<void> {
    let done!: () => void;
    const promise = new Promise<void>((r) => {
      done = r;
    });
    const prev = rec.resolve;
    rec.resolve = () => {
      prev();
      done();
    };
    rec.promise = promise;
    return promise;
  }

  /**
   * 尝试派发一个脏区块（三段优先级循环共用）。
   * 未生成 / 已在途的保留脏标记等下一帧；返回是否真正发出。
   */
  private tryDispatch(cx: number, sy: number, cz: number): boolean {
    cx = this.wrapChunkX(cx);
    cz = this.wrapChunkZ(cz);
    const key = sectionKey(cx, sy, cz);
    // 未生成的区块保留脏标记等下一帧
    if (!this.world.getChunk(cx, cz)?.generated) return false;
    if (this.inFlight.has(key)) return false;
    this.world.dirty.delete(key);
    this.requestMesh(cx, cz, sy);
    return true;
  }

  /**
   * 请求一个区块的地形数据。Worker 模式异步入队；同步回退直接 ensureChunk。
   * 同一 key 在途时复用 Promise（代次去重）。
   */
  private requestGenerate(cx: number, cz: number): Promise<void> {
    cx = this.wrapChunkX(cx);
    cz = this.wrapChunkZ(cz);
    const key = chunkKey(cx, cz);
    const existing = this.pendingGen.get(key);
    if (existing) return existing.promise;
    if (this.genMode !== 'worker') {
      try {
        this.world.ensureChunk(cx, cz);
      } catch (e) {
        console.error(`[worldgen] 主线程同步生成失败 (${cx}, ${cz})：`, e);
      }
      return Promise.resolve();
    }
    const generation = ++this.generation;
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    this.pendingGen.set(key, { generation, promise, resolve });
    const wid = this.pickGenWorker();
    this.genWorkers[wid].postMessage({ type: 'gen', cx, cz, generation, wid });
    return promise;
  }

  /** 选最空闲的生成 Worker（在途任务数最少），并记一笔在途 */
  private pickGenWorker(): number {
    let best = 0;
    for (let i = 1; i < this.genBusy.length; i++) if (this.genBusy[i] < this.genBusy[best]) best = i;
    this.genBusy[best]++;
    return best;
  }

  /**
   * 处理生成通道回传：落地 data / 丢弃过期与已卸载区块 / 失败回退主线程补算。
   * 结果与请求跨帧配对，因此过期代次直接丢，不能沿用网格通道的“重排 dirty”策略。
   */
  private drainGen(msg: GenResponse): void {
    if (msg.wid != null && this.genBusy[msg.wid] > 0) this.genBusy[msg.wid]--;
    const cx = this.wrapChunkX(msg.cx);
    const cz = this.wrapChunkZ(msg.cz);
    const key = chunkKey(cx, cz);
    const rec = this.pendingGen.get(key);
    if (!rec || rec.generation !== msg.generation) {
      // genConfig 初始化失败的广播错误（合成坐标 0,0）：整体回退主线程生成
      if (msg.type === 'error' && msg.cx === 0 && msg.cz === 0) this.fallbackGenToMain();
      return;
    }
    this.pendingGen.delete(key);
    if (msg.type === 'genResult') {
      // 已被同步路径抢先生成（回退窗口）：丢弃 Worker 结果，避免重复初始化
      if (this.world.chunks.has(key)) {
        rec.resolve();
        return;
      }
      try {
        if (this.world.acceptGeneratedChunk(cx, cz, msg.data, msg.light) && msg.light) this.preLightColumns++;
      } catch (e) {
        console.error(`[worldgen] 生成结果落地失败 (${cx}, ${cz})，主线程补算：`, e);
        try {
          this.world.ensureChunk(cx, cz);
        } catch {
          /* 已记录，跳过该区块 */
        }
      }
    } else {
      console.error('[worldgen] 区块生成失败，主线程补算：', msg.message);
      try {
        this.world.ensureChunk(cx, cz);
      } catch {
        /* 已记录，跳过该区块 */
      }
    }
    rec.resolve();
  }

  /** 收割 Worker 回传：丢弃过期代次与已卸载区块 */
  private drainResults(): void {
    if (this.pendingResults.length === 0) return;
    // 交换空数组替代 splice(0)：省掉每帧一次 O(n) 元素拷贝与临时数组分配
    const batch = this.pendingResults;
    this.pendingResults = [];
    const landStart = performance.now();
    for (let bi = 0; bi < batch.length; bi++) {
      const msg = batch[bi];
      // 配置回执不占派发计数，先处理并跳过
      if (msg.type === 'config-ack') {
        if (this.workerConfig[msg.wid] !== undefined) this.workerConfig[msg.wid] = msg.revision;
        continue;
      }
      // 生成通道：独立队列与在途表，先行分流
      if (msg.channel === 'gen') {
        // 生成落地是单次不可抢占的主线程重活（光照初始化 + 脏标记 ~1.8ms/块）。
        // 本帧预算用尽就把这条和后面的消息原样塞回队列：派发顺序与代次配对都不变，
        // 只是晚一帧落地，换来的是不再出现「一帧连落 5 块」的 9ms 长帧。
        if (bi > 0 && performance.now() - landStart >= GEN_LAND_BUDGET_MS) {
          // 同任务内不会有新的 onmessage 插入，直接 push 回空队列即可保序
          for (let k = bi; k < batch.length; k++) this.pendingResults.push(batch[k]);
          break;
        }
        this.drainGen(msg);
        continue;
      }
      // 先回收快照内存，再做任何可能 continue 的判定
      this.recycleSnapshots(msg.snapshotBuffers);
      // 每条回传消息都对应一次派发计数：无论结果是否过期都要回退，
      // 否则「区块卸载后旧结果晚到」会让 busy 计数永久偏高（v1.3.2 修复）。
      if (msg.wid != null && this.busy[msg.wid] > 0) this.busy[msg.wid]--;
      const cx = this.wrapChunkX(msg.cx);
      const cz = this.wrapChunkZ(msg.cz);
      const sy = msg.sy ?? 0;
      const key = sectionKey(cx, sy, cz);
      const rec = this.inFlight.get(key);
      if (!rec || rec.generation !== msg.generation) continue;
      this.inFlight.delete(key);
      // M06：派发后 invalidateConfig() 使配置失效 → 这份结果用的是旧方块元数据，
      // 必须丢弃并重新入队（这些 key 已从 dirty 移除，invalidateConfig 只重排已有网格）
      if (isStaleConfigRevision(msg.configRevision, this.configRevision)) {
        this.world.dirty.add(key);
        rec.resolve();
        continue;
      }
      if (msg.type === 'result') {
        // D1：结果先入最近优先队列，由 flushApply() 按每帧预算落地，
        // 避免一次收割把几十个 section 的 GPU 几何创建全压进同一帧。
        if (this.world.getChunk(msg.cx, msg.cz)?.generated) {
          this.applyQueue.enqueue({
            key,
            cx: msg.cx,
            sy: msg.sy ?? 0,
            cz: msg.cz,
            mesh: msg.mesh,
            stats: msg.stats,
            configRevision: msg.configRevision,
            generation: msg.generation,
          });
          if (this.applyQueue.size > this.applyStats.peak) this.applyStats.peak = this.applyQueue.size;
        } else {
          // 区块已卸载：这份结果作废，不占队列（累计工作量仍然记）
          this.accumulate(msg.stats);
        }
      } else {
        console.error('[mesher] 区块网格化失败，主线程补算：', msg.message);
        try {
          this.applySync(cx, sy, cz);
        } catch (e) {
          console.error(`[mesher] 主线程补算失败 (${msg.cx}, ${msg.cz})，跳过该区块：`, e);
        }
      }
      rec.resolve();
    }
  }

  /** 累计网格统计；chunks 按「列」计数（诊断用它算每区块 quad 均值，按段算会偏小 5 倍） */
  private accumulate(s: MeshStats, countColumn = false): void {
    this.totals.quads += s.quads;
    this.totals.vertices += s.vertices;
    this.totals.merged += s.merged;
    this.totals.ms += s.ms;
    if (countColumn) this.totals.chunks++;
  }

  /** 主线程同步网格化（降级路径 / Worker 单区块失败兜底 / 基准对照） */
  private applySync(cx: number, sy: number, cz: number): void {
    cx = this.wrapChunkX(cx);
    cz = this.wrapChunkZ(cz);
    const src = new WorldMeshSource(this.world, cx * CHUNK_SIZE, cz * CHUNK_SIZE, this.getConfig());
    const out = meshChunk(src, sy * SECTION_HEIGHT, SECTION_HEIGHT);
    const { mesh } = packMesh(out);
    const firstOfColumn = !this.meshedColumns.has(chunkKey(cx, cz));
    this.applyPacked(sectionKey(cx, sy, cz), cx, sy, cz, mesh);
    this.accumulate(out.stats, firstOfColumn);
  }

  private applyPacked(key: string, cx: number, sy: number, cz: number, data: PackedMesh): void {
    const old = this.meshes.get(key);
    if (old) {
      this.residentQuads -= old.quads;
      this.residentVertices -= old.quads * 4;
      this.disposeMeshes(old);
    }
    const make = (geo: PackedGeo | null, mat: THREE.Material, order: number): THREE.Mesh | undefined => {
      if (!geo || geo.indices.length === 0) return undefined;
      const mesh = new THREE.Mesh(buildGeo(geo, this.packedLightingOption), mat);
      // 顶点 y 已归一到 section 内 0..16；XZ 放到当前中心最近的周期副本。
      mesh.position.set(this.renderChunkX(cx), sy * SECTION_HEIGHT, this.renderChunkZ(cz));
      mesh.renderOrder = order;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.scene.add(mesh);
      return mesh;
    };
    const firstOfColumn = !this.meshedColumns.has(chunkKey(cx, cz));
    const quads =
      (data.opaque?.indices.length ?? 0) / 6 +
      (data.emissive?.indices.length ?? 0) / 6 +
      (data.transparent?.indices.length ?? 0) / 6 +
      (data.water?.indices.length ?? 0) / 6;
    const entry: ChunkMeshes = {
      quads,
      opaque: make(data.opaque, this.materials.opaque, 0),
      // 对照路径的独立 emissive 通道；默认路径 data.emissive 恒为 null
      emissive: this.mergeEmissiveOption ? undefined : make(data.emissive, this.materials.emissive, 1),
      transparent: make(data.transparent, this.materials.transparent, 2),
      water: make(data.water, this.materials.water, 2),
    };
    this.meshes.set(key, entry);
    this.residentQuads += quads;
    this.residentVertices += quads * 4;
    this.meshedColumns.add(chunkKey(cx, cz));
    this.sortDirty = true;
    // 事件保持「每列一次」的旧语义：插件监听它做区块级刷新，各 section 各发一次会放大通知量
    if (firstOfColumn) this.events.emit('chunk:meshed', { cx, cz });
  }

  /**
   * D1：按每帧预算落地排队中的网格结果。
   *
   * 最近优先：相机附近的 section 先上屏，移动时的视觉收敛更快；
   * 单次 applyPacked 不可抢占，预算只阻止「连续 apply」，所以最坏帧仍是
   * 一次 apply 的成本。budget 非有限值（预载 / ?perf=off）时一次清空。
   */
  private flushApply(budgetMs = this.applyBudgetMs): void {
    if (this.applyQueue.size === 0) return;
    const unlimited = !Number.isFinite(budgetMs) || budgetMs <= 0;
    let x: number;
    let z: number;
    if (this.camera) {
      const cam = this.camera.getWorldPosition(this.camWorld);
      x = cam.x;
      z = cam.z;
    } else {
      x = this.centerX * CHUNK_SIZE + CHUNK_SIZE / 2;
      z = this.centerZ * CHUNK_SIZE + CHUNK_SIZE / 2;
    }
    const start = performance.now();
    const maxItems = unlimited ? Number.POSITIVE_INFINITY : MAX_APPLY_PER_FRAME;
    let applied = 0;
    // 每 N 个已应用项才读一次时钟，降低热路径上的 performance.now() 调用频率。
    let appliedSinceTimeCheck = 0;
    const TIME_CHECK_INTERVAL = 4;
    while (applied < maxItems) {
      const item = this.applyQueue.takeNearest(x, z);
      if (!item) break;
      if (isStaleConfigRevision(item.configRevision, this.configRevision)) {
        // 入队后配置又变了：这份几何基于旧方块元数据，重新入队更稳妥
        this.world.dirty.add(item.key);
        continue;
      }
      // 代次核对：排队期间区块若被卸载又在同坐标重建，latestMeshGeneration 会换值，
      // 旧代次的几何即使熬过 inFlight 检查也丢弃，避免旧网格回到屏幕。
      if (this.latestMeshGeneration.get(item.key) !== item.generation) continue;
      // 区块可能在排队期间被卸载：此时落地会留下无人释放的场景网格
      if (!this.world.getChunk(item.cx, item.cz)?.generated) continue;
      const firstOfColumn = !this.meshedColumns.has(chunkKey(item.cx, item.cz));
      this.applyPacked(item.key, item.cx, item.sy, item.cz, item.mesh);
      this.accumulate(item.stats, firstOfColumn);
      applied++;
      if (!unlimited && ++appliedSinceTimeCheck >= TIME_CHECK_INTERVAL) {
        appliedSinceTimeCheck = 0;
        if (performance.now() - start >= budgetMs) {
          if (this.applyQueue.size > 0) this.applyStats.budgetMisses++;
          break;
        }
      }
    }
    this.applyStats.applied += applied;
  }

  /**
   * 透明通道（玻璃/水）按几何包围球中心 + mesh 位置到相机距离远→近排序，
   * 递增写入 renderOrder，解决「透明原点是区块坐标而非真实几何中心」导致的叠加穿帮。
   * 相机位移超 0.25 格或网格变化（sortDirty）时才重算，平时按 sortIntervalSec 节流
   * （默认 0.25s；转动视角不改变距离排序，不需要每帧检查）。
   */
  private sortTransparent(): void {
    if (!this.camera) return;
    const cam = this.camera.getWorldPosition(this.camWorld);
    if (!this.sortDirty && cam.distanceToSquared(this.lastSortCam) < 0.25 * 0.25) return;
    this.lastSortCam.copy(cam);
    this.sortDirty = false;

    const items: { key: string; pass: 'transparent' | 'water'; mesh: THREE.Mesh; dist: number }[] = [];
    for (const [key, entry] of this.meshes) {
      for (const pass of ['transparent', 'water'] as const) {
        const mesh = entry[pass];
        if (!mesh) continue;
        this.sortTmp.copy(mesh.position);
        const bs = mesh.geometry.boundingSphere;
        if (bs) this.sortTmp.add(bs.center);
        items.push({ key, pass, mesh, dist: this.sortTmp.distanceTo(cam) });
      }
    }
    items.sort((a, b) => b.dist - a.dist || a.key.localeCompare(b.key) || a.pass.localeCompare(b.pass));
    this.transparentOrderCache = items.map((it, i) => {
      const order = 10 + i;
      it.mesh.renderOrder = order;
      return { key: it.key, pass: it.pass, dist: it.dist, order };
    });
  }

  /** 写入当前风场采样：方向归一化后交给所有区块共享的 sway uniforms */
  setWind(sample: { dx: number; dz: number; strength: number; gust: number }): void {
    const len = Math.hypot(sample.dx, sample.dz) || 1;
    this.windDir.value.set(sample.dx / len, sample.dz / len);
    this.windStrength.value = Math.max(0, Math.min(1, sample.strength));
    this.windGust.value = Math.max(0, Math.min(1, sample.gust));
  }

  /** 写入季相权重（春, 夏, 秋, 冬）：只改共享 uniform，不重建任何区块网格 / 不通知 Worker */
  setSeason(mix: { spring: number; summer: number; autumn: number; winter: number }): void {
    this.seasonMix.value.set(
      Math.max(0, Math.min(1, mix.spring)),
      Math.max(0, Math.min(1, mix.summer)),
      Math.max(0, Math.min(1, mix.autumn)),
      Math.max(0, Math.min(1, mix.winter)),
    );
  }

  /**
   * S1 每帧注入的权威视觉状态（可选）：day/dayTime/weather 来自 Sky + WeatherSystem；
   * 也可直接给定 tideOffset / waveAmp 覆盖内部派生。
   * 未调用时本类用 waterTime 派生视觉时钟兜底，保证单独运行也看得到潮汐 / 浪高变化。
   */
  setOceanState(s: { day?: number; dayTime?: number; weather?: number; tideOffset?: number; waveAmp?: number }): void {
    if (s.day !== undefined || s.dayTime !== undefined || s.weather !== undefined) {
      this.oceanClock = {
        day: s.day ?? this.oceanClock?.day ?? 0,
        dayTime: s.dayTime ?? this.oceanClock?.dayTime ?? 0,
        weather: clamp(s.weather ?? this.oceanClock?.weather ?? 0, 0, 1),
      };
    }
    // A6：浪高倍率 = 1 + 0.6×天气强度，再在 refresh 里叠加阵风；风暴潮由 tideAt(weather) 负责
    this.waveWeatherScale = s.waveAmp !== undefined ? s.waveAmp : 1 + 0.6 * (this.oceanClock?.weather ?? 0);
    if (s.tideOffset !== undefined) this.tideOverride = clamp(s.tideOffset, -0.12, 0.5);
  }

  /** 每帧从 S1 逻辑快照刷新水面 uniform：纯读取，不进存档 */
  private refreshOceanUniforms(): void {
    const u = this.waterUniforms;
    const t = this.waterTime.value;
    const dayLength = 600; // 与 Sky.dayLength 默认值一致；S1 注入 day/dayTime 后仅作兜底
    const day = this.oceanClock?.day ?? Math.floor(t / dayLength);
    const dayTime = this.oceanClock?.dayTime ?? t / dayLength - Math.floor(t / dayLength);
    const weather = this.oceanClock?.weather ?? 0;
    // tideAt 的 visualOffset 已在 S1 侧夹在 [-0.12,+0.5]，这里再夹一次做双保险
    u.uTide.value = this.tideOverride ?? clamp(tideAt(this.worldSeed, day, dayTime, weather).visualOffset, -0.12, 0.5);
    // A6：天气倍率（setOceanState 写入）+ 阵风，风暴天浪显著变高
    u.uWaveAmp.value = clamp(this.waveWeatherScale + 0.35 * this.windGust.value, 0.5, 2.2);
  }

  /** 是否推进「游玩时间」：由主循环在 playing 帧置真，暂停 / 菜单不推进 */
  timeAdvances = true;

  /**
   * 重建太阳阴影高度场（以玩家为中心）。
   *
   * 只把驻留区块的「顶面高度」写进 8 位纹理，改的是 uniform 内容，
   * 不产生任何重网格化 —— 因此可以按 1 秒 / 移动 8 格的低频重建。
   * 场外（未驻留 / 超出 160 格）保持 0，shader 视为无遮挡。
   */
  updateSunShadows(px: number, pz: number): void {
    const field = this.sunShadows;
    if (!field) return;
    field.begin(px, pz);
    const ox = field.origin.x;
    const oz = field.origin.z;
    const span = field.texels;
    for (const chunk of this.world.chunks.values()) {
      if (!chunk.generated) continue;
      // 渲染空间坐标（行星式世界里会有环绕副本偏移，必须用与网格一致的口径）
      const rx = this.renderChunkX(chunk.cx);
      const rz = this.renderChunkZ(chunk.cz);
      if (rx + CHUNK_SIZE <= ox || rx >= ox + span || rz + CHUNK_SIZE <= oz || rz >= oz + span) continue;
      field.fillChunk(chunk, rx, rz, this.shadowOccluder);
    }
    field.end();
  }

  update(dt: number) {
    if (this.disposed) return;
    this.waterTime.value += dt;
    this.refreshOceanUniforms();
    this.world.time += dt;
    // 限时刷新增生按「游玩时间」计：暂停（面板 / 菜单）与 loading 期间不推进，
    // 否则开着交易面板商人寿命照样流失、首访序号随挂机漂移
    if (this.timeAdvances && !this.loading) this.world.playTime += dt;
    this.drainResults();
    if (this.loading) return;
    this.flushApply();
    // GPU 天空光列：与 CPU initColumnLight 同源的中心区块列数据，节流派发（免读回）；
    // dispatch 失败时桥把门控置 0，节点材质自动退回 CPU aLight 的天空光分量。
    // 默认 WebGL 轨道 skyBridge 恒 null，本段为无副作用的加法。
    this.skySyncAcc += dt;
    if (this.skySyncAcc >= SKY_BRIDGE_SYNC_INTERVAL) {
      this.skySyncAcc = 0;
      this.skyBridge?.sync(this.world, this.centerX, this.centerZ);
    }
    // 透明排序开关：关闭瞬间把透明/水网格复位到默认 renderOrder（对照未排序效果），
    // 只复位一次；重新开启后由 sortTransparent() 恢复按距离排序。
    if (!this.transparentSortEnabled && this.sortWasEnabled) {
      this.sortWasEnabled = false;
      for (const entry of this.meshes.values()) {
        if (entry.transparent) entry.transparent.renderOrder = 2;
        if (entry.water) entry.water.renderOrder = 2;
      }
      this.transparentOrderCache = [];
    } else if (this.transparentSortEnabled) {
      // 从关闭切回开启时强制重排：否则相机未移动 0.25 格时 sortTransparent 会早退，
      // 透明网格一直停在关闭时写入的固定 renderOrder=2。
      if (!this.sortWasEnabled) this.sortDirty = true;
      this.sortWasEnabled = true;
      this.sortAcc += dt;
      if (this.sortAcc >= this.sortIntervalSec) {
        this.sortAcc = 0;
        this.sortTransparent();
      }
    }

    const R = this.renderDistance;
    const cx = this.centerX;
    const cz = this.centerZ;
    const margin = R + 1;

    // 0) 远处脏标记回队：之前 discard 会让驻留网格永久保留旧配置 / 旧方块数据
    for (const rawKey of this.deferredDirty) {
      const [rawX, sy, rawZ] = parseSectionKey(rawKey);
      const x = this.wrapChunkX(rawX);
      const z = this.wrapChunkZ(rawZ);
      const key = sectionKey(x, sy, z);
      const d = this.chunkDist(x, z);
      const generated = this.world.getChunk(x, z)?.generated;
      if (generated ? d.dx <= margin && d.dz <= margin : inChunkGenRadius(d.dx, d.dz, R)) {
        this.deferredDirty.delete(rawKey);
        this.world.dirty.add(key);
      }
    }

    // 0a) 兜底自愈：视距内「已生成但无网格、且没有在途任务」的 section 重新入队。
    // 扫描成本是 5×驻留区块，降到每 0.25s 一次；玩家移动一帧看不出一帧的差别。
    this.healAcc += dt;
    if (this.healAcc >= 0.25) {
      this.healAcc = 0;
      const genKey = (x: number, z: number) => chunkKey(x, z);
      for (const chunk of this.world.chunks.values()) {
        if (!chunk.generated) continue;
        const d = this.chunkDist(chunk.cx, chunk.cz);
        if (d.dx > margin || d.dz > margin) continue;
        // 生成在途时结果落地会自己标脏，不必在这里重复入队
        if (this.pendingGen.has(genKey(chunk.cx, chunk.cz))) continue;
        // 等待预算落地的结果尚未建立网格，但已在队列里：不必重复生成
        for (let sy = 0; sy < SECTIONS; sy++) {
          const key = sectionKey(chunk.cx, sy, chunk.cz);
          if (
            !this.meshes.has(key) &&
            !this.inFlight.has(key) &&
            !this.applyQueue.has(key) &&
            !this.world.dirty.has(key)
          ) {
            this.world.dirty.add(key);
          }
        }
      }
    }

    // 1) 数据生成（背压：dirty + 在途网格任务积压时停止继续生成）
    this.clearEmptyDirty();
    const backlog = this.world.dirty.size + this.inFlight.size;
    if (backlog >= BACKLOG_LIMIT) {
      // M02：背压事件加 0.5s 节流，不再每帧重发
      this.backpressureAcc += dt;
      if (this.backpressureAcc >= 0.5) {
        this.backpressureAcc = 0;
        this.events.emit('stream:backpressure', { dirty: backlog });
      }
    } else {
      const genStart = performance.now();
      let genDispatched = 0;
      for (const [dx, dz] of this.spiral(R)) {
        // spiral 始终以连续玩家区块为中心；存取 / 去重则统一使用规范区块坐标。
        const targetX = this.wrapChunkX(cx + dx);
        const targetZ = this.wrapChunkZ(cz + dz);
        const key = chunkKey(targetX, targetZ);
        const chunk = this.world.getChunk(targetX, targetZ);
        if (chunk?.generated) continue;
        if (this.pendingGen.has(key)) continue; // 异步在途，等回传
        if (genDispatched >= MAX_GEN_DISPATCH_PER_FRAME) break;
        if (this.pendingGen.size >= MAX_PENDING_GEN) break;
        this.requestGenerate(targetX, targetZ);
        genDispatched++;
        // Worker 路径只发消息不吃主线程预算；同步回退仍守时间预算
        if (this.genMode !== 'worker' && performance.now() - genStart > GEN_BUDGET_MS) break;
        if (this.world.dirty.size + this.inFlight.size >= BACKLOG_LIMIT) break;
      }
    }

    // 2) 派发网格任务：三段优先级 + 每帧限量，避免消息风暴。
    //    实测（SwiftShader 浏览器探针）：移动时 71% 的派发是「已网格化的边界刷新」
    //    （ensureChunk 生成新块后会回脏 8 个邻居重算边界面 AO/角点光），
    //    其中 62% 还在视锥外 —— 它们挤占了真正的新区块，造成近处 pop-in。
    //    因此顺序固定为：① 首次网格化（视野内外皆可，按距离）
    //                    ② 视野内的边界刷新
    //                    ③ 视野外的边界刷新（每帧至多 MAX_OFFVIEW 个）
    // 刚生成 / 刚被光照 flush 的整列脏标记里仍夹着空段，派发前再清一次。
    this.clearEmptyDirty();
    if (this.world.dirty.size > 0) {
      // 视线水平分量（缺相机时退化为全视野）
      let fwdX = 0;
      let fwdZ = -1;
      if (this.camera) {
        const dir = this.camera.getWorldDirection(this.sortTmp);
        const len = Math.hypot(dir.x, dir.z);
        if (len > 1e-6) {
          fwdX = dir.x / len;
          fwdZ = dir.z / len;
        }
      }
      const camX = this.camera ? this.camera.position.x : 0;
      const camZ = this.camera ? this.camera.position.z : 0;

      // 池化构建：list 与 entry 全部按下标复用（见 dirtyPool 注释），逐键解析写入暂存数组
      const list = this.dirtyListBuf;
      list.length = 0;
      let slot = 0;
      for (const key of this.world.dirty) {
        parseSectionKeyInto(key, this.dirtyKeyTmp);
        const x = this.dirtyKeyTmp[0];
        const sy = this.dirtyKeyTmp[1];
        const z = this.dirtyKeyTmp[2];
        const cd = this.chunkDist(x, z);
        const generated = this.world.getChunk(x, z)?.generated;
        const outOfRange = generated ? cd.dx > margin || cd.dz > margin : !inChunkGenRadius(cd.dx, cd.dz, R);
        if (outOfRange) {
          // 远处脏标记暂存而非丢弃：invalidateConfig / 光照 flush 会标记缓冲区里的驻留
          // 网格，直接丢弃会让它们一直用旧几何，走近也不会修复（已有网格不触发自愈）。
          this.world.dirty.delete(key);
          this.deferredDirty.add(key);
          continue;
        }
        // 视野判定：当前中心最近的渲染副本中心（+8 为块中心）与视线方向的点积。
        const dx = this.renderChunkX(x) + 8 - camX;
        const dz = this.renderChunkZ(z) + 8 - camZ;
        const dist = Math.hypot(dx, dz);
        const dot = dist > 1e-6 ? (dx * fwdX + dz * fwdZ) / dist : 1;
        let it = this.dirtyPool[slot];
        if (!it) it = this.dirtyPool[slot] = { x: 0, sy: 0, z: 0, d2: 0, refresh: false, out: false };
        it.x = x;
        it.sy = sy;
        it.z = z;
        it.d2 = (x - cx) ** 2 + (z - cz) ** 2;
        it.refresh = this.meshes.has(key);
        it.out = dot < VIEW_DOT_THRESHOLD;
        list.push(it);
        slot++;
      }
      list.sort(
        (a, b) => (a.refresh ? 1 : 0) - (b.refresh ? 1 : 0) || (a.out ? 1 : 0) - (b.out ? 1 : 0) || a.d2 - b.d2,
      );

      let dispatched = 0;
      let refresh = 0;
      let offview = 0;
      // ① 首次网格化最优先（不区分视野，保证流式加载不断档）
      for (const it of list) {
        if (dispatched >= MAX_DISPATCH_PER_FRAME) break;
        if (it.refresh) continue;
        if (!this.tryDispatch(it.x, it.sy, it.z)) continue;
        dispatched++;
      }
      // ② 视野内的边界刷新
      for (const it of list) {
        if (dispatched >= MAX_DISPATCH_PER_FRAME || refresh >= MAX_REFRESH_DISPATCH_PER_FRAME) break;
        if (!it.refresh || it.out) continue;
        if (!this.tryDispatch(it.x, it.sy, it.z)) continue;
        dispatched++;
        refresh++;
      }
      // ③ 视野外的边界刷新：双重限流，玩家回头前还有第 0 步兜底重排
      for (const it of list) {
        if (
          dispatched >= MAX_DISPATCH_PER_FRAME ||
          refresh >= MAX_REFRESH_DISPATCH_PER_FRAME ||
          offview >= MAX_OFFVIEW_DISPATCH_PER_FRAME
        )
          break;
        if (!it.refresh || !it.out) continue;
        if (!this.tryDispatch(it.x, it.sy, it.z)) continue;
        dispatched++;
        refresh++;
        offview++;
      }
    }

    // 3) 卸载：三层驻留策略（视距必留 / 缓冲区 LRU / 硬外沿必卸）
    // 扫描是 O(驻留区块)，节流到 0.25s 一次；硬外沿有 retentionMargin 圈缓冲，
    // 玩家移动不会因为这 0.25s 看到缺口。M02：Map 迭代中删除条目是安全的。
    this.evictAcc += dt;
    if (this.evictAcc >= EVICT_SCAN_INTERVAL_SEC) {
      this.evictAcc = 0;
      this.evictSurplus(cx, cz);
    }
  }

  /** 三层驻留策略的实际卸载；只由 update() 的节流扫描调用 */
  private evictSurplus(cx: number, cz: number): void {
    const R = this.renderDistance;
    const keepRadius = R + 2;
    const keys = selectEvictions(this.world.chunks, {
      centerX: cx,
      centerZ: cz,
      keepRadius,
      hardRadius: R + this.retentionMargin,
      maxResident: this.maxResident,
      minResidencySec: this.minResidencySec,
      now: this.world.time,
      distance: (x, z) => {
        const d = this.chunkDist(x, z);
        return Math.max(d.dx, d.dz);
      },
    });
    for (const key of keys) {
      const chunk = this.world.chunks.get(key);
      if (!chunk) continue;
      for (let sy = 0; sy < SECTIONS; sy++) {
        const sk = sectionKey(chunk.cx, sy, chunk.cz);
        const rec = this.inFlight.get(sk);
        if (rec) {
          this.inFlight.delete(sk);
          rec.resolve();
        }
        this.latestMeshGeneration.delete(sk);
      }
      // 排队中但尚未落地的网格随区块一起作废：否则卸载→同坐标重建后，
      // 旧几何会在 flushApply 里通过「区块已生成」检查被错误上屏。
      this.applyQueue.removeChunk(chunk.cx, chunk.cz);
      // 生成在途的区块被卸载：结算 Promise，Worker 晚到的结果由 drainGen 丢弃
      const grec = this.pendingGen.get(key);
      if (grec) {
        this.pendingGen.delete(key);
        grec.resolve();
      }
      for (let sy = 0; sy < SECTIONS; sy++) {
        const sk = sectionKey(chunk.cx, sy, chunk.cz);
        const m = this.meshes.get(sk);
        if (!m) continue;
        this.residentQuads -= m.quads;
        this.residentVertices -= m.quads * 4;
        this.disposeMeshes(m);
        this.meshes.delete(sk);
        this.sortDirty = true;
      }
      this.meshedColumns.delete(key);
      // 先让光照引擎的区块缓存失效，再删除数据：否则重建后 BFS 可能写入旧对象。
      this.world.light.invalidate(chunk.cx, chunk.cz);
      this.world.unloadChunk(key);
      for (let sy = 0; sy < SECTIONS; sy++) this.world.dirty.delete(sectionKey(chunk.cx, sy, chunk.cz));
      // deferredDirty 存的是 section key，卸载时要整列全部 section 都清掉
      for (let sy = 0; sy < SECTIONS; sy++) this.deferredDirty.delete(sectionKey(chunk.cx, sy, chunk.cz));
      this.events.emit('chunk:unloaded', { cx: chunk.cx, cz: chunk.cz });
    }
  }

  private disposeMeshes(m: ChunkMeshes) {
    for (const mesh of [m.opaque, m.emissive, m.transparent, m.water]) {
      if (!mesh) continue;
      this.scene.remove(mesh);
      mesh.geometry.dispose();
    }
  }

  /**
   * M05：顶层资源释放。Worker 终止、在途 Promise 结算、网格几何 / 材质释放；
   * 幂等，调用后 update() 直接返回。供页面卸载与调试钩子使用。
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.skyBridge?.disable();
    for (const rec of this.inFlight.values()) rec.resolve();
    this.inFlight.clear();
    this.deferredDirty.clear();
    this.applyQueue.clear();
    this.teardownGenWorkers();
    this.pendingResults.length = 0;
    for (const [key, m] of this.meshes) {
      this.disposeMeshes(m);
      this.meshes.delete(key);
    }
    this.meshes.clear();
    this.meshedColumns.clear();
    this.transparentOrderCache.length = 0;
    // inFlight 已清空，teardownWorkers 不会触发主线程补算
    this.teardownWorkers();
    for (const mat of Object.values(this.materials)) mat.dispose();
    this.sunShadows?.texture.dispose();
  }

  /**
   * 启动时预载出生点周围：先生成全部数据，再把所有网格任务派发出去并等待回传。
   * Worker 化后必须等待，否则进度条走完但屏幕是空的。
   */
  async initialLoad(x: number, z: number, radius: number, onProgress?: (p: number) => void) {
    this.loading = true;
    try {
      this.setCenter(x, z);
      const cx = this.centerX;
      const cz = this.centerZ;
      const list = this.spiral(radius);
      // 生成阶段：Worker 模式一次把整圈请求发出去（等回传）；同步回退逐块 ensureChunk
      const genPromises: Promise<void>[] = [];
      for (let i = 0; i < list.length; i++) {
        const [dx, dz] = list[i];
        const targetX = this.wrapChunkX(cx + dx);
        const targetZ = this.wrapChunkZ(cz + dz);
        genPromises.push(this.requestGenerate(targetX, targetZ));
        if (i % 3 === 2) {
          onProgress?.(((i + 1) / list.length) * 0.5);
          await new Promise((r) => setTimeout(r, 0));
        }
      }
      const genDeadline = performance.now() + LOAD_TIMEOUT_MS;
      while (this.pendingGen.size > 0 && performance.now() < genDeadline) {
        this.drainResults();
        await new Promise((r) => setTimeout(r, 0));
      }
      if (this.pendingGen.size > 0) {
        console.warn('[worldgen] 预载生成等待超时，回退主线程同步生成');
        this.fallbackGenToMain();
      }
      await Promise.all(genPromises);

      const promises: Promise<void>[] = [];
      for (const [dx, dz] of list) {
        const colX = this.wrapChunkX(cx + dx);
        const colZ = this.wrapChunkZ(cz + dz);
        for (let sy = 0; sy < SECTIONS; sy++) this.world.dirty.delete(sectionKey(colX, sy, colZ));
        // 一列全部 section 都完成才算这一列预载完成，进度按列走
        const parts: Promise<void>[] = [];
        for (let sy = 0; sy < SECTIONS; sy++) {
          parts.push(this.requestMesh(colX, colZ, sy, true) as Promise<void>);
        }
        promises.push(Promise.all(parts).then(() => undefined));
      }
      let done = 0;
      for (const p of promises) {
        void p.then(() => {
          done++;
          onProgress?.(0.5 + (done / promises.length) * 0.5);
        });
      }

      const deadline = performance.now() + LOAD_TIMEOUT_MS;
      while (this.inFlight.size > 0 && performance.now() < deadline) {
        this.drainResults();
        this.flushApply(Number.POSITIVE_INFINITY);
        await new Promise((r) => setTimeout(r, 0));
      }
      if (this.inFlight.size > 0) {
        console.warn('[mesher] 预载等待超时，回退主线程同步网格化');
        this.fallbackToMain();
      }
      this.drainResults();
      // 预载不设预算：loading 页没有帧率压力，一次落地完才能保证首屏完整
      this.flushApply(Number.POSITIVE_INFINITY);
      onProgress?.(1);
    } finally {
      this.loading = false;
    }
  }

  /** 切换渲染距离时清理多余网格 */
  setRenderDistance(r: number) {
    this.renderDistance = r;
    this.spiralRadius = -1;
  }
}
