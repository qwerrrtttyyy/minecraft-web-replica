/**
 * 宿主环境识别。
 *
 * 游戏本体仍是 Web 构建；这里只读取 Android WebView 壳注入的只读桥，以及浏览器 UA，
 * 供引擎选择移动端预算（渲染距离、粒子、像素比、Worker 数量等）。模块不调用任何原生写能力。
 */

export type HostPlatform = 'android' | 'browser';
export type HostSource = 'shell-bridge' | 'user-agent' | 'browser';

/** Android 壳注入到 `window.AndroidShell` 的只读接口（与原生 MainActivity 保持同名）。 */
export interface AndroidShellBridge {
  getPlatform(): string;
  getAppVersion?(): string;
  getAppVersionCode?(): number;
  getDeviceModel?(): string;
  getScreenWidth?(): number;
  getScreenHeight?(): number;
}

declare global {
  interface Window {
    AndroidShell?: AndroidShellBridge;
  }
}

export interface HostInfo {
  readonly platform: HostPlatform;
  readonly isAndroid: boolean;
  readonly source: HostSource;
  readonly appVersion: string | null;
  readonly appVersionCode: number | null;
  readonly deviceModel: string | null;
  readonly screenWidth: number | null;
  readonly screenHeight: number | null;
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function safeRead<T>(read: (() => T) | undefined): T | undefined {
  if (typeof read !== 'function') return undefined;
  try {
    return read();
  } catch {
    return undefined;
  }
}

function bridgeString(bridge: AndroidShellBridge | undefined, key: 'getAppVersion' | 'getDeviceModel'): string | null {
  return optionalString(safeRead(bridge?.[key]));
}

function bridgeNumber(
  bridge: AndroidShellBridge | undefined,
  key: 'getAppVersionCode' | 'getScreenWidth' | 'getScreenHeight',
): number | null {
  return optionalNumber(safeRead(bridge?.[key]));
}

/** 识别当前宿主；参数可注入以便在 Node / jsdom 测试中构造浏览器与壳桥环境。 */
export function detectHost(window?: Window, navigator?: Navigator): HostInfo {
  const bridge = window?.AndroidShell;
  const bridgePlatform = safeRead(bridge?.getPlatform);
  const userAgent = navigator?.userAgent ?? '';
  const bridgeAndroid = bridgePlatform === 'android';
  const agentAndroid = /Android/i.test(userAgent);
  const isAndroid = bridgeAndroid || agentAndroid;
  const source: HostSource = bridgeAndroid ? 'shell-bridge' : agentAndroid ? 'user-agent' : 'browser';

  return {
    platform: isAndroid ? 'android' : 'browser',
    isAndroid,
    source,
    appVersion: bridgeString(bridge, 'getAppVersion'),
    appVersionCode: bridgeNumber(bridge, 'getAppVersionCode'),
    deviceModel: bridgeString(bridge, 'getDeviceModel'),
    screenWidth: bridgeNumber(bridge, 'getScreenWidth'),
    screenHeight: bridgeNumber(bridge, 'getScreenHeight'),
  };
}
