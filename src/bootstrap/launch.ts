/**
 * 启动决策层：URL 参数解析 → 存档加载 → 种子 / 模式 / 世界类型确定 → 设置归一化。
 *
 * 这一层必须在 Engine 之后、World 之前完成：它决定渲染器参数、生成器参数、
 * 初始渲染距离，而这三者都是后续模块的构造输入。所有失败路径（WebGL 不可用、
 * 存档损坏 / 过旧 / 读失败）都在此收敛成显式字段，不再散落在装配流程里。
 */

import { isPostFxPreset, loadOptions, normalizeOptions, type Options, type PostFxPreset } from '../core/options';
import type { GameMode } from '../core/types';
import {
  createDefaultSaveProvider,
  type ISaveProvider,
  loadSaveResult,
  normalizeSave,
  type SaveData,
} from '../save/save';
import { type GeneratorVersionId, generatorVersionLabel, resolveGeneratorVersion } from '../world/generatorVersion';
import type { WorldDescriptor } from '../world/planet';
import { normalizeWorldDescriptor } from '../world/planet';
import type { TerrainMode, WorldType } from '../world/worldTypes';

export interface LaunchState {
  provider: ISaveProvider;
  /** 载入的存档；新世界 / 基准模式下为 null */
  saved: SaveData | null;
  /** H01：加载期瞬时故障时旧档状态未知，禁止一切写入 */
  saveBlocked: boolean;
  /** H01：加载告警延迟到 HUD 就绪后以 toast 展示 */
  loadWarning: string | null;
  /** 创建世界页写 autostart 后 reload：启动时直接进入，不回标题 */
  pendingAutoStart: boolean;
  seed: number;
  gameMode: GameMode;
  worldType: WorldType;
  terrainMode: TerrainMode;
  generatorVersion: ReturnType<typeof resolveGeneratorVersion>;
  generatorVersionText: string;
  worldDescriptor: WorldDescriptor;
  settings: Options;
  /** ?water=legacy 强制旧水面（对照用） */
  legacyWater: boolean;
  /**
   * 高度场光线追踪太阳阴影：`auto` = 桌面且非软件光栅器时开启、移动端关闭；
   * `?rt=off` / `?rt=on` 双向强制（对照与截图用）。
   */
  sunShadows: 'auto' | 'on' | 'off';
  /** ?lighting=float2 关闭打包光照 */
  packedLighting: boolean;
  /** ?deepstone=1 深岩之脉实验轨道（地下带方块 / 遗物 / 感知层共用唯一真源） */
  deepstone: boolean;
  /** ?atmos=legacy 强制旧大气模式（不启用现代雾/光效） */
  legacyAtmosphere: boolean;
  /** ?rt=off 关闭 ray tracing / 渲染后处理暖色门控 */
  rayTracingOff: boolean;
  /** ?post=off|vanilla|vivid 覆盖画质预设（不写入 localStorage） */
  urlPostFxOverride: PostFxPreset | null;
  /** 存档里的原始快捷栏（尚未按完整注册表解析，插件启用后需复解析） */
  rawHotbar: (unknown[] | null)[] | null;
  rawHotbarSlot: number;
  benchMode: boolean;
  perfProfile: 'on' | 'off';
  /** 移动端默认值闭包：首次进入与「重置全部设置」共用，防默认值漂移 */
  mobileDefaults: () => Pick<Options, 'renderDistance' | 'autoJump' | 'landscapeMode'>;
}

const randomSeed = () => (Math.random() * 0x7fffffff) | 0;

export interface LaunchInput {
  isMobile: boolean;
  perfProfile: 'on' | 'off';
  benchMode: boolean;
  query: URLSearchParams;
}

export async function resolveLaunch(input: LaunchInput): Promise<LaunchState> {
  const { isMobile, perfProfile, benchMode, query: qs } = input;

  // 默认 IndexedDB（localStorage 5MB 上限是丢档隐患），不可用时自动降级；
  // localStorage 里的历史存档会一次性迁移（createDefaultSaveProvider）
  const provider = await createDefaultSaveProvider();
  let saved: SaveData | null = null;
  let saveBlocked = false;
  let loadWarning: string | null = null;

  const loadRes = await loadSaveResult(provider);
  if (loadRes.status === 'ok') {
    saved = loadRes.data;
  } else if (loadRes.status === 'legacy') {
    // 版本过旧 ≠ 损坏：档本身可能是好的，只是格式升级后不再兼容。
    // 单独用 legacy 后缀备份 + 单独文案，避免玩家以为存档坏了。
    const kept = (await provider.quarantine?.('legacy')) ?? false;
    // 隔离失败 = 旧档仍占着原 key：禁止自动保存，否则第一个 autosave 会覆盖唯一的旧档
    if (!kept) saveBlocked = true;
    loadWarning = kept
      ? '存档版本过旧，已备份为旧版存档并新建世界'
      : '存档版本过旧，本次将新建世界（旧档未被删除，自动保存已暂停）';
  } else if (loadRes.status === 'corrupt') {
    // 坏档先隔离保留，再当新世界开局；绝不静默丢弃旧档
    const kept = (await provider.quarantine?.('corrupt')) ?? false;
    if (!kept) saveBlocked = true;
    loadWarning = kept
      ? '检测到损坏的存档，已隔离保留为备份，本次将生成新世界'
      : '检测到损坏的存档且隔离失败，本次将生成新世界（旧档未被删除）';
  } else if (loadRes.status === 'transient-error') {
    saveBlocked = true;
    loadWarning = '存档读取失败，自动保存已暂停以保护旧档（可稍后刷新重试）';
  }

  // 导入存档路径的降级提示要跨 reload 交接：导入后立刻刷新页面，toast 来不及看
  const pendingSaveWarnings = sessionStorage.getItem('mc-ts-save-warnings');
  if (pendingSaveWarnings) {
    sessionStorage.removeItem('mc-ts-save-warnings');
    try {
      const list = JSON.parse(pendingSaveWarnings) as unknown;
      if (Array.isArray(list) && list.length > 0) {
        console.warn('[save] 导入时降级：', list);
        loadWarning = `导入的存档有 ${list.length} 处内容已降级（多为未安装的 mod 材料）`;
      }
    } catch {
      /* 交接受损则忽略 */
    }
  }

  const pendingSeed = sessionStorage.getItem('mc-ts-new-seed');
  const pendingModeRaw = sessionStorage.getItem('mc-ts-new-mode');
  /** 创建世界页写 autostart 后 reload；消费后必须直接进入，否则会回到标题再开创建页。
   *  与 pendingSeed 分开：测试会用 pendingSeed 固定世界种子，但不应跳过标题页。 */
  const pendingAutoStart = sessionStorage.getItem('mc-ts-new-autostart') === '1';
  sessionStorage.removeItem('mc-ts-new-autostart');
  const pendingWorldTypeRaw = sessionStorage.getItem('mc-ts-new-world-type');
  const pendingTerrainRaw = sessionStorage.getItem('mc-ts-new-terrain');
  const pendingGeneratorVersionRaw = sessionStorage.getItem('mc-ts-new-generator-version');
  const pendingWorldRaw = sessionStorage.getItem('mc-ts-new-world');

  // H02：卸载镜像（同步写 localStorage）可能比主后端最后一次自动保存更新
  if (saved && pendingSeed === null) {
    try {
      const mirrorRaw = localStorage.getItem('minecraft-ts-save-v1-unload');
      if (mirrorRaw) {
        const mirror = normalizeSave(JSON.parse(mirrorRaw));
        if (mirror && (!saved || mirror.savedAt > saved.savedAt)) {
          saved = mirror;
          void provider.save(mirror);
        }
      }
    } catch {
      /* 镜像损坏则忽略 */
    }
  }

  let seed: number;
  let gameMode: GameMode = saved?.mode ?? 'survival';
  let worldDescriptor: WorldDescriptor = normalizeWorldDescriptor(saved?.world);
  if (pendingSeed !== null) {
    // 允许种子 0：只有无法解析成有限数字时才回退随机种子
    const parsedSeed = Number(pendingSeed);
    seed = Number.isFinite(parsedSeed) ? parsedSeed : randomSeed();
    sessionStorage.removeItem('mc-ts-new-seed');
    sessionStorage.removeItem('mc-ts-new-mode');
    sessionStorage.removeItem('mc-ts-new-world-type');
    sessionStorage.removeItem('mc-ts-new-terrain');
    sessionStorage.removeItem('mc-ts-new-generator-version');
    sessionStorage.removeItem('mc-ts-new-world');
    saved = null;
    gameMode = pendingModeRaw === 'creative' ? 'creative' : 'survival';
    let pendingWorld: unknown;
    try {
      pendingWorld = pendingWorldRaw ? JSON.parse(pendingWorldRaw) : undefined;
    } catch {
      pendingWorld = undefined;
    }
    worldDescriptor = normalizeWorldDescriptor(pendingWorld);
  } else {
    seed = saved?.seed ?? randomSeed();
  }

  // D5 基准：固定种子、创造模式、禁止存档，避免干扰采样
  if (benchMode) {
    saved = null;
    saveBlocked = true;
    gameMode = 'creative';
    seed = Number(qs.get('seed')) || 2026;
  }

  // 设置以本地全局配置为准（设置页自动保存，换世界不丢）；
  // 旧存档里的 settings 仅作为「本机从未保存过设置」时的兜底。
  // 移动端默认值收敛一处：首次进入（loadOptions fallback）与重置选项共用，防默认值漂移
  const mobileDefaults = () => ({
    renderDistance: isMobile ? 3 : 5,
    autoJump: isMobile,
    // 移动端默认横屏：宽屏 HUD 布局 + 尝试锁定横向（桌面默认关，设置里可切换）。
    // landscapeMode 走本地设置持久化（loadOptions 内部读取），不从存档 settings 取。
    landscapeMode: isMobile,
  });
  const settings: Options = loadOptions({
    ...mobileDefaults(),
    sound: saved?.settings?.sound ?? true,
    renderDistance: saved?.settings?.renderDistance ?? mobileDefaults().renderDistance,
    sensitivity: saved?.settings?.sensitivity ?? 1,
    fov: saved?.settings?.fov ?? 72,
    volume: saved?.settings?.volume ?? 50,
    invertY: saved?.settings?.invertY ?? false,
  });
  if (qs.get('terrain') === 'density') settings.densityTerrain = true;

  // 画面效果预设：URL ?post=off|vanilla|vivid 覆盖（实验与截图用，不写入 localStorage）
  const postParam = qs.get('post');
  const urlPostFxOverride: PostFxPreset | null = isPostFxPreset(postParam) ? postParam : null;
  // 水面升级跟随灵动视效档；?water=legacy 强制旧水面（对照用）
  const legacyWater = qs.get('water') === 'legacy';
  const packedLighting = qs.get('lighting') !== 'float2';
  // ?atmos=legacy 强制旧大气模式（不启用现代雾/光效）
  const legacyAtmosphere = qs.get('atmos') === 'legacy';
  // 光线追踪太阳阴影：每像素 6 次高度图取样，移动端 / 软件光栅器默认关（fill-rate 敏感），
  // ?rt=on / ?rt=off 可双向强制（对照与截图用）；?rt=off 同时关闭夜间暖色 tint
  const rtParam = qs.get('rt');
  const sunShadows: 'auto' | 'on' | 'off' = rtParam === 'off' ? 'off' : rtParam === 'on' ? 'on' : 'auto';
  const rayTracingOff = sunShadows === 'off';

  // v1.7 地形生成更新：世界类型 / 地形生成方式随世界创建页选择，并写入存档；
  // 旧档缺省「默认世界 + 经典高度场」，实验性密度开关只作为未指定时的默认值。
  let worldType: WorldType;
  let terrainMode: TerrainMode;
  if (pendingSeed !== null) {
    worldType = pendingWorldTypeRaw === 'flat' ? 'flat' : 'default';
    terrainMode =
      pendingTerrainRaw === 'density'
        ? 'density'
        : pendingTerrainRaw === 'heightfield'
          ? 'heightfield'
          : settings.densityTerrain
            ? 'density'
            : 'heightfield';
  } else {
    worldType = saved?.worldType ?? 'default';
    terrainMode = saved?.terrainMode ?? (settings.densityTerrain ? 'density' : 'heightfield');
  }

  // 地形生成器版本：新世界按「创建选项 → 稳定版本」回推；继续游戏优先用存档显式 id，
  // 但 id 与创建选项不一致时以选项为准（resolve 内部校验），避免坏档显示错版本。
  let generatorVersion: ReturnType<typeof resolveGeneratorVersion>;
  if (pendingSeed !== null && pendingGeneratorVersionRaw !== null) {
    // 创建新世界：使用创建页选择的生成器版本
    generatorVersion = resolveGeneratorVersion(
      worldType,
      terrainMode,
      pendingGeneratorVersionRaw as GeneratorVersionId,
    );
  } else {
    // 继续游戏：优先用存档显式 id，否则按组合回推默认版本
    generatorVersion = resolveGeneratorVersion(
      worldType,
      terrainMode,
      saved?.generatorVersion as GeneratorVersionId | undefined,
    );
  }

  const rawHotbar =
    saved && Array.isArray(saved.hotbar) && saved.hotbar.length === 9
      ? (saved.hotbar as unknown as (unknown[] | null)[])
      : null;

  return {
    provider,
    saved,
    saveBlocked,
    loadWarning,
    pendingAutoStart,
    seed,
    gameMode,
    worldType,
    terrainMode,
    generatorVersion,
    generatorVersionText: generatorVersionLabel(generatorVersion),
    worldDescriptor,
    settings,
    legacyWater,
    packedLighting,
    deepstone: qs.get('deepstone') === '1',
    sunShadows,
    legacyAtmosphere,
    rayTracingOff,
    urlPostFxOverride,
    rawHotbar,
    rawHotbarSlot: saved?.slot ?? 0,
    benchMode,
    perfProfile,
    mobileDefaults,
  };
}

/** 供 UI / 测试使用：把设置恢复成「首次进入」的默认值（保持当前对象引用不变） */
export function resetOptionsInPlace(settings: Options, mobileDefaults: LaunchState['mobileDefaults']): void {
  Object.assign(settings, normalizeOptions({}, mobileDefaults()));
}
