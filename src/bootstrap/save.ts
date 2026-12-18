/**
 * 存档层：provider、saved 状态、collectSave / saveNow / applySaveData /
 * markDirty（dirtyVersion + saveSeq 竞态保护）、PluginSaveBag，以及合成宿主
 * 的真实背包转换（inventoryKeyToMaterial / materialToStack），供 ui 层注入。
 */

import { inventoryKeyToMaterial, materialToStack } from '../player/crafting';
import {
  createDefaultSaveProvider,
  type ISaveProvider,
  loadSaveResult,
  normalizeSave,
  type SaveData,
  sanitizeFurnaceSlots,
} from '../save/save';
import { TOKENS } from '../services';
import { PluginSaveBag } from '../services/plugins/saveBag';
import type { TerrainMode, WorldType } from '../world/worldTypes';
import type { BaseParts } from './base';
import type { BootstrapCtx } from './ctx';
import type { EntityParts } from './entities';
import type { SurvivalParts } from './survival';
import type { SystemParts } from './systems';
import type { UIParts } from './ui';
import type { WorldParts } from './world';

export interface SaveParts {
  provider: ISaveProvider;
  saved: SaveData | null;
  loadWarning: string | null;
  collectSave: () => SaveData;
  saveNow: () => void;
  applySaveData: (data: SaveData) => Promise<void>;
  markDirty: () => void;
  pluginBag: PluginSaveBag;
  /** 脏标记版本：保存期间产生的编辑不能被旧保存的回调清掉 */
  dirtyVersion: { value: number };
  /** 保存序号：只允许最新一次保存清脏标记 */
  saveSeq: { value: number };
  lastSaveOkAt: { value: number };
  lastSaveFailToastAt: { value: number };
  suppressUnloadSave: { value: boolean };
  saveAcc: { value: number };
  /** 合成宿主的真实背包转换，供 ui 层覆盖占位 */
  craftingHost: {
    getMaterials(): { material: string; count: number }[];
    take(material: string): boolean;
    giveBack(material: string): void;
    produce(material: string, count: number): boolean;
  };
}

export interface SaveBuildInput {
  seed: number;
  worldType: WorldType;
  terrainMode: TerrainMode;
  /** 由组装根传入：世界描述符 */
  worldDescriptor: unknown;
}

export async function buildSave(
  ctx: BootstrapCtx,
  base: BaseParts,
  worldParts: WorldParts,
  survivalParts: SurvivalParts,
  entityParts: EntityParts,
  systemParts: SystemParts,
  uiParts: UIParts,
  input: SaveBuildInput,
): Promise<SaveParts> {
  const { settings } = ctx;
  void base;
  void uiParts;
  const { events } = ctx.services;
  const { world, sky } = worldParts;
  const { survival, hotbar, smelting } = survivalParts;
  const { player } = entityParts;
  const { botany } = systemParts;

  const provider: ISaveProvider = await createDefaultSaveProvider();
  let saved: SaveData | null = null;
  let saveBlocked = false;
  let loadWarning: string | null = null;

  const loadRes = await loadSaveResult(provider);
  if (loadRes.status === 'ok') {
    saved = loadRes.data;
  } else if (loadRes.status === 'legacy') {
    const kept = (await provider.quarantine?.('legacy')) ?? false;
    if (!kept) saveBlocked = true;
    loadWarning = kept
      ? '存档版本过旧，已备份为旧版存档并新建世界'
      : '存档版本过旧，本次将新建世界（旧档未被删除，自动保存已暂停）';
  } else if (loadRes.status === 'corrupt') {
    const kept = (await provider.quarantine?.('corrupt')) ?? false;
    if (!kept) saveBlocked = true;
    loadWarning = kept
      ? '检测到损坏的存档，已隔离保留为备份，本次将生成新世界'
      : '检测到损坏的存档且隔离失败，本次将生成新世界（旧档未被删除）';
  } else if (loadRes.status === 'transient-error') {
    saveBlocked = true;
    loadWarning = '存档读取失败，自动保存已暂停以保护旧档（可稍后刷新重试）';
  }

  const pendingSeed = sessionStorage.getItem('mc-ts-new-seed');
  sessionStorage.removeItem('mc-ts-new-autostart');

  // H02：卸载镜像可能比主后端最后一次自动保存更新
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
  if (pendingSeed !== null) {
    const parsedSeed = Number(pendingSeed);
    seed = Number.isFinite(parsedSeed) ? parsedSeed : (Math.random() * 0x7fffffff) | 0;
    saved = null;
  } else {
    seed = saved?.seed ?? (Math.random() * 0x7fffffff) | 0;
  }

  const dirtyVersion = { value: 0 };
  const saveSeq = { value: 0 };
  const lastSaveOkAtRef = { value: 0 };
  const lastSaveFailToastAtRef = { value: 0 };
  const saveAccRef = { value: 0 };
  const suppressUnloadSave = { value: false };

  const markDirty = (): void => {
    dirtyVersion.value++;
  };

  const pluginBag = new PluginSaveBag(ctx.services.extensions);
  ctx.services.container.provide(TOKENS.PluginSaveBag, pluginBag);

  const collectPluginData = (): Record<string, unknown> | undefined => {
    const data = pluginBag.collect();
    return Object.keys(data).length > 0 ? data : undefined;
  };

  const collectSave = (): SaveData => {
    const { palette, entries } = world.serializeEdits();
    return {
      version: 3,
      seed,
      mode: survival.mode,
      worldType: input.worldType,
      terrainMode: input.terrainMode,
      palette,
      edits: entries,
      player: {
        x: player.pos.x,
        y: player.pos.y,
        z: player.pos.z,
        yaw: player.yaw,
        pitch: player.pitch,
        fly: player.fly,
      },
      survival: survival.serialize(),
      dayTime: sky.dayTime,
      dayCount: sky.dayCount,
      playTime: world.playTime,
      hotbar: [...hotbar.slots],
      slot: hotbar.index,
      settings: { ...settings },
      botany: botany.serializeEcology(),
      furnaces: { v: 1, cells: smelting.serialize() },
      plugins: collectPluginData(),
      savedAt: Date.now(),
    };
  };

  const saveNow = (): void => {
    if (saveBlocked) return;
    const data = collectSave();
    const seq = ++saveSeq.value;
    provider
      .save(data)
      .then((bytes) => {
        if (seq !== saveSeq.value) return;
        lastSaveOkAtRef.value = Date.now();
        events.emit('save:done', { bytes: typeof bytes === 'number' ? bytes : 0 });
      })
      .catch((e) => {
        console.warn('存档失败', e);
        if (Date.now() - lastSaveFailToastAtRef.value > 30000) {
          lastSaveFailToastAtRef.value = Date.now();
          // hud.toast 由 wire 注入；此处仅记录
        }
      });
    saveAccRef.value = 0;
  };

  const applySaveData = async (data: SaveData): Promise<void> => {
    const normalized = normalizeSave(data);
    if (!normalized) throw new Error('存档格式校验失败：缺少必要字段或字段类型错误');
    if (normalized.furnaces) {
      const warnings: string[] = [];
      sanitizeFurnaceSlots(normalized.furnaces, warnings);
      if (warnings.length > 0) {
        console.warn('[save] 导入降级：', warnings);
        sessionStorage.setItem('mc-ts-save-warnings', JSON.stringify(warnings));
      }
    }
    await provider.save(normalized);
    suppressUnloadSave.value = true;
    location.reload();
  };

  // 合成宿主的真实背包转换（替换 ui 层占位）
  const craftingHost: SaveParts['craftingHost'] = {
    getMaterials(): { material: string; count: number }[] {
      const out: { material: string; count: number }[] = [];
      for (const [key, count] of survival.inventory) {
        if (count <= 0) continue;
        const material = inventoryKeyToMaterial(key, worldParts.registry);
        if (!material) continue;
        out.push({ material, count });
      }
      return out;
    },
    take(material: string): boolean {
      const stack = materialToStack(material, worldParts.registry);
      if (!stack) return false;
      const key = stack.kind === 'block' ? `b:${stack.id}` : `i:${stack.id}`;
      if (survival.countKey(key) <= 0) return false;
      survival.consume(stack, 1);
      return true;
    },
    giveBack(material: string): void {
      const stack = materialToStack(material, worldParts.registry);
      if (!stack) return;
      if (stack.kind === 'block') survival.addBlock(stack.id, 1);
      else survival.addItem(stack.id, 1);
    },
    produce(material: string, count: number): boolean {
      const stack = materialToStack(material, worldParts.registry);
      if (!stack) return false;
      const key = stack.kind === 'block' ? `b:${stack.id}` : `i:${stack.id}`;
      if (survival.countKey(key) + count > 999) return false;
      if (stack.kind === 'block') survival.addBlock(stack.id, count);
      else survival.addItem(stack.id, count);
      return true;
    },
  };

  return {
    provider,
    saved,
    loadWarning,
    collectSave,
    saveNow,
    applySaveData,
    markDirty,
    pluginBag,
    dirtyVersion,
    saveSeq,
    lastSaveOkAt: lastSaveOkAtRef,
    lastSaveFailToastAt: lastSaveFailToastAtRef,
    suppressUnloadSave,
    saveAcc: saveAccRef,
    craftingHost,
  };
}
