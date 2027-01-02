// biome-ignore-all lint/suspicious/noExplicitAny: three 0.170 无 TSL 上游类型，节点图由图构建器运行期校验
/**
 * TSL 节点材质（WebGPU 轨道生产化 · L1 首个视觉等价切片）。
 *
 * 现行 main 的区块材质靠 onBeforeCompile 注入 GLSL，WebGPURenderer 不认这套，
 * 并会对裸 ShaderMaterial 打印 `NodeMaterial: Material "ShaderMaterial" is not compatible.`
 * 本文件不试图一次重写整条注入链，而是先做**可逐条验证的最小切片**：
 *
 *   1. 雪迹贴花（`snowTracks.ts` 的裸 ShaderMaterial）→ `MeshBasicNodeMaterial` + TSL 节点图，
 *      顶点 `aAlpha` 自定义 attribute 与片元 discard 阈值严格同式；
 *   1b. 天穹 dome（`sky.ts` 的裸 ShaderMaterial）→ TSL 节点材质，逐式复刻大气模型，
 *      线性 / 显示域编码口径对齐输出 pass；
 *   1c. 区块核心光照链（`chunkManager.injectLight` 的主公式）→ TSL 节点材质，
 *      由 `tslChunkLight.ts` 实现；compute storage 只读镜像作为**诊断覆盖层**
 *      第一次进入 ChunkManager 材质构造链（默认关闭，不冒充光照真源）；
 *   2. `createComputePanel()` 实例化注册处里的 TSL compute 内核，并把只读 storage
 *      镜像接成节点材质，让 compute 注册链从「只有测试脚本消费」变成有真实消费者。
 *
 * 由虚拟 id `tsl-materials` 决定解析到本文件（实验构建）或 stub（默认构建），
 * 默认构建不内联任何 three/webgpu 节点材质代码。
 *
 * **边界**：injectLight 核心光照公式已节点化，但群系染色 / 季相 / 雪顶 / 光线追踪阴影 /
 * injectSway / installTiledAtlas / injectWaterWave / 草侧 overlay / 边框剔除仍未节点化；
 * 天穹 dome 与雪迹贴花均已节点化，WebGPU 后端不再有裸 ShaderMaterial 兼容提示，
 * 仍不宣称主场景逐像素视觉等价。
 */

import * as TSLNodes from 'three/webgpu';
import { attribute, Fn, float, MeshBasicNodeMaterial, texture, uv, vec4 } from 'three/webgpu';

// three 0.170 的 TSL 类型声明未覆盖 Discard（运行期导出存在），按 any 取用以保持节点图原样
const { Discard } = TSLNodes as any;

import { getSkyColumnComputeFactory } from '../computeBackend';
import { setMaterialFactories } from '../materialBackend';
import { createChunkLightNodeMaterial } from './tslChunkLight';
import { createSkyColumnCompute, createSkyColumnRenderMaterial } from './tslCompute';
import { createDomeNodeMaterial } from './tslDome';
import { createSkyColumnBridge } from './tslSkyBridge';

/** 注册到 `materialBackend`；由 rendererFactory 在选中 WebGPU 后与 compute 工厂一同安装 */
export function installWebGPUMaterialFactories(): void {
  setMaterialFactories({
    createSnowTrackMaterial: (map) => createSnowTrackNodeMaterial(map),
    createDomeMaterial: (uniforms) => createDomeNodeMaterial(uniforms as any),
    createChunkLightMaterial: (opts) => createChunkLightNodeMaterial(opts as any),
    createComputePanel: (renderer, opts) => createComputePanel(renderer, opts),
    createSkyColumnBridge: (opts) => createSkyColumnBridge(opts?.enabled ?? true),
  });
}

/** 供契约自检使用：实验构建恒为 true */
export function isTSLMaterialsBuild(): boolean {
  return true;
}

/**
 * 雪迹贴花的 TSL 等价重写：与 `snowTracks.ts` 的 GLSL 逐式对照
 *   vertex:  vUv = uv; vAlpha = aAlpha; gl_Position = P*MV*position
 *   fragment: tex = texture2D(map, vUv); a = tex.a * vAlpha;
 *             if (a < 0.003) discard; gl_FragColor = vec4(tex.rgb, a)
 *
 * `uv()` / `positionLocal` / 相机矩阵由节点材质内建顶点图提供，无需重复写 gl_Position；
 * 自定义 attribute 通过 `attribute('aAlpha', 'float')` 绑定到同名 geometry attribute。
 * discard 用 `Discard(a.lessThan(0.003))` 保持**严格小于**（节点材质内建 alphaTestNode
 * 是 <=，边界不等价，故不借用它）。
 */
export function createSnowTrackNodeMaterial(map: unknown): any {
  const material = new MeshBasicNodeMaterial();
  material.transparent = true;
  material.depthTest = true;
  material.depthWrite = false;
  const m = material as any;
  m.polygonOffset = true;
  m.polygonOffsetFactor = -2;
  m.polygonOffsetUnits = -2;
  m.colorNode = Fn(() => {
    const tex = texture(map as any, uv());
    const alpha = tex.a.mul(attribute('aAlpha', 'float'));
    Discard(alpha.lessThan(float(0.003)));
    return vec4(tex.rgb, alpha);
  })();
  return material;
}

/**
 * 主场景诊断层：把注册处的 compute 内核实例化，返回只读 storage 节点材质与句柄。
 * 尚未接入 ChunkManager 光照链，但已让 `getSkyColumnComputeFactory()` 有真实消费者，
 * 实验产物不再把整条内核链摇掉（见 `test:production-readiness` L1 产物级检查）。
 */
export function createComputePanel(renderer: any, opts: { chunks?: number } = {}): unknown {
  const factory = getSkyColumnComputeFactory();
  if (!factory) return null;
  const chunks = Math.max(1, Math.floor(opts.chunks ?? 1));
  // 工厂签名只接 renderer（内核默认单区块）；批量档另建同规模内核，避免 storage 尺寸不匹配
  const compute = chunks === 1 ? factory(renderer) : createSkyColumnCompute(renderer, { chunks });
  if (typeof (compute as { skyStorage?: unknown })?.skyStorage !== 'function') return null;
  const material = createSkyColumnRenderMaterial(compute, { chunks });
  return { material, compute };
}
