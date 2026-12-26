/**
 * 构建轨道标志（WebGPU 技术更新 · 默认构建可运行性修复）。
 *
 * `vite.config.ts` 用 `define` 注入 `__WEBGPU_BUILD__`：
 * - 默认构建（含 `build:web` 多文件产物）→ false：产物里没有 WebGPURenderer / TSL 节点图；
 * - `WEBGPU=1` 实验构建 → true：三个虚拟 id 解析到真实现。
 *
 * 用途：默认构建的能力快照不应报告 `navigator.gpu`，否则 `resolveRenderer('auto')`
 * 会在支持 WebGPU 的浏览器上选中 WebGPU，进而调用 stub 的安装函数抛错、页面直接挂掉。
 * 让决策层"看不见" WebGPU 能力，默认构建就能与改造前一样恒走同步 WebGL 路径。
 *
 * Node / Vitest 下没有 vite define，`__WEBGPU_BUILD__` 未定义时按 true 处理：
 * 决策纯函数测试需要覆盖「能力齐备 → auto 选 WebGPU」的组合。
 */
declare const __WEBGPU_BUILD__: boolean;

export const WEBGPU_BUILD: boolean = typeof __WEBGPU_BUILD__ === 'boolean' ? __WEBGPU_BUILD__ : true;
