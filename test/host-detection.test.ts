import { describe, expect, it } from 'vitest';
import { type AndroidShellBridge, detectHost } from '../src/platform/host';

const desktopNavigator = {
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
} as Navigator;

const androidNavigator = {
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36',
} as Navigator;

function windowWithBridge(bridge?: Partial<AndroidShellBridge>): Window {
  return { AndroidShell: bridge as AndroidShellBridge | undefined } as Window;
}

describe('host detection', () => {
  it('treats an ordinary desktop browser as a browser host', () => {
    const host = detectHost(windowWithBridge(), desktopNavigator);

    expect(host.platform).toBe('browser');
    expect(host.isAndroid).toBe(false);
    expect(host.source).toBe('browser');
    expect(host.appVersion).toBeNull();
    expect(host.appVersionCode).toBeNull();
    expect(host.deviceModel).toBeNull();
    expect(host.screenWidth).toBeNull();
    expect(host.screenHeight).toBeNull();
  });

  it('detects Android from the browser UA', () => {
    const host = detectHost(windowWithBridge(), androidNavigator);

    expect(host.platform).toBe('android');
    expect(host.isAndroid).toBe(true);
    expect(host.source).toBe('user-agent');
  });

  it('reads the native shell bridge metadata when available', () => {
    const bridge: AndroidShellBridge = {
      getPlatform: () => 'android',
      getAppVersion: () => '1.0.0',
      getAppVersionCode: () => 3,
      getDeviceModel: () => 'Pixel 7',
      getScreenWidth: () => 1080,
      getScreenHeight: () => 2400,
    };

    const host = detectHost(windowWithBridge(bridge), desktopNavigator);

    expect(host.platform).toBe('android');
    expect(host.isAndroid).toBe(true);
    expect(host.source).toBe('shell-bridge');
    expect(host.appVersion).toBe('1.0.0');
    expect(host.appVersionCode).toBe(3);
    expect(host.deviceModel).toBe('Pixel 7');
    expect(host.screenWidth).toBe(1080);
    expect(host.screenHeight).toBe(2400);
  });

  it('ignores malformed bridge metadata', () => {
    const bridge = {
      getPlatform: () => 'android',
      getAppVersion: () => '',
      getAppVersionCode: () => Number.NaN,
      getDeviceModel: () => 42,
      getScreenWidth: () => Number.POSITIVE_INFINITY,
      getScreenHeight: () => 'bad',
    } as unknown as AndroidShellBridge;

    const host = detectHost(windowWithBridge(bridge), desktopNavigator);

    expect(host.isAndroid).toBe(true);
    expect(host.appVersion).toBeNull();
    expect(host.appVersionCode).toBeNull();
    expect(host.deviceModel).toBeNull();
    expect(host.screenWidth).toBeNull();
    expect(host.screenHeight).toBeNull();
  });
});
