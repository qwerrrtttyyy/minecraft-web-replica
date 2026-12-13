/**
 * 存档层：构建 collectSave / saveNow / applySaveData / markDirty（dirtyVersion + saveSeq 竞态保护）、
 * PluginSaveBag，以及合成宿主的真实背包转换。
 *
 * provider / saved / seed / 游戏模式 / 设置 的读取与确定保留在 main.ts（与原逻辑一致），此处只负责
 * 把它们组合成可被 main / wire 使用的存档逻辑对象。
 */

import { inventoryKeyToMaterial, materialToStack } from '../player/crafting';
import type { ISaveProvider } from '../save/save';
import { normalizeSave, type SaveData, sanitizeFurnaceSlots } from '../save/save';
import { TOKENS } from '../services';
import { PluginSaveBag } from '../services/plugins/saveBag';
import type { PlanetJourneySave, WorldDescriptor } from '../world/planet';
import type { TerrainMode, WorldType } from '../world/worldTypes';
import type { BootstrapCtx } from './ctx';
import type { EntityParts } from './entities';
import type { SurvivalParts } from './survival';
import type { SystemParts } from './systems';
import type { WorldParts } from './world';

export interface SaveParts {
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
  /** 距上次成功保存之后是否又产生过编辑（编辑 / 设置变更 / 交易结算等） */
  isDirty: () => boolean;
  /** 当前存档提供方（CraftAPI.save.setProvider 可在运行期替换） */
  getProvider: () => ISaveProvider;
  setProvider: (p: ISaveProvider) => void;
  /** 合成 / 交易 / 营火 / 熔炉共用的真实背包转换，供 ui 层覆盖占位 */
  craftingHost: {
    getMaterials(): { material: string; count: number }[];
    take(material: string): boolean;
    giveBack(material: string): void;
    produce(material: string, count: number): boolean;
    canProduce(material: string): boolean;
  };
}

export interface SaveBuildInput {
  provider: ISaveProvider;
  seed: number;
  worldType: WorldType;
  terrainMode: TerrainMode;
  settings: any;
  skyDayTime: number;
  skyDayCount: number;
  worldDescriptor: WorldDescriptor;
  journeySerialized: PlanetJourneySave | undefined;
  photoActive: boolean;
  photoSavedDayTime: number | null;
  photoSavedDayCount: number | null;
}

export async function buildSave(
  ctx: BootstrapCtx,
  worldParts: WorldParts,
  survivalParts: SurvivalParts,
  entityParts: EntityParts,
  systemParts: SystemParts,
  input: SaveBuildInput,
): Promise<SaveParts> {
  const { events } = ctx.services;
  const { world } = worldParts;
  const { survival, hotbar, smelting } = survivalParts;
  const { player } = entityParts;
  const { botany } = systemParts;
  const {
    provider,
    seed,
    worldType,
    terrainMode,
    settings,
    skyDayTime,
    skyDayCount,
    worldDescriptor,
    journeySerialized,
    photoActive,
    photoSavedDayTime,
    photoSavedDayCount,
  } = input;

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
      worldType,
      terrainMode,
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
      dayTime: photoActive && photoSavedDayTime !== null ? photoSavedDayTime : skyDayTime,
      dayCount: photoActive && photoSavedDayCount !== null ? photoSavedDayCount : skyDayCount,
      playTime: world.playTime,
      hotbar: [...hotbar.slots],
      slot: hotbar.index,
      settings: { ...settings },
      world: worldDescriptor,
      journey: journeySerialized,
      botany: botany.serializeEcology(),
      furnaces: { v: 1, cells: smelting.serialize() },
      plugins: collectPluginData(),
      savedAt: Date.now(),
    };
  };

  const dirtyVersion = { value: 0 };
  /** 最近一次成功保存所覆盖的 dirtyVersion（保存期间产生的新编辑不会被旧回调清掉） */
  const savedVersion = { value: 0 };
  const saveSeq = { value: 0 };
  const lastSaveOkAtRef = { value: 0 };
  const lastSaveFailToastAtRef = { value: 0 };
  const saveAccRef = { value: 0 };
  const suppressUnloadSave = { value: false };
  const providerRef = { value: provider };

  const markDirty = (): void => {
    dirtyVersion.value++;
  };

  const isDirty = (): boolean => dirtyVersion.value > savedVersion.value;

  const saveNow = (): void => {
    const data = collectSave();
    const seq = ++saveSeq.value;
    const versionAtStart = dirtyVersion.value;
    providerRef.value
      .save(data)
      .then((bytes) => {
        if (seq !== saveSeq.value) return;
        // 只认最新一次保存：被覆盖的旧保存回调不得推进 savedVersion
        savedVersion.value = versionAtStart;
        lastSaveOkAtRef.value = Date.now();
        events.emit('save:done', { bytes: typeof bytes === 'number' ? bytes : 0 });
      })
      .catch((e) => {
        console.warn('存档失败', e);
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
    await providerRef.value.save(normalized);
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
    canProduce(material: string): boolean {
      const stack = materialToStack(material, worldParts.registry);
      if (!stack) return false;
      const key = stack.kind === 'block' ? `b:${stack.id}` : `i:${stack.id}`;
      return survival.countKey(key) + 1 <= 999;
    },
  };

  return {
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
    isDirty,
    getProvider: () => providerRef.value,
    setProvider: (p: ISaveProvider) => {
      providerRef.value = p;
    },
    craftingHost,
  };
}
