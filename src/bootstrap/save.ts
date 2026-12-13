/**
 * 存档层：构建 collectSave / saveNow / applySaveData / markDirty（dirtyVersion + saveSeq 竞态保护）、
 * PluginSaveBag，以及合成宿主的真实背包转换。
 *
 * provider / saved / seed / 游戏模式 / 设置 的读取与确定保留在 main.ts（与原逻辑一致），此处只负责
 * 把它们组合成可被 main / wire 使用的存档逻辑对象。
 */

import { inventoryKeyToMaterial, materialToStack } from '../player/crafting';
import type { ISaveProvider } from '../save/save';
import { normalizeSave, type SaveData, sanitizeFurnaceSlots, sanitizePotSlots } from '../save/save';
import { TOKENS } from '../services';
import { PluginSaveBag } from '../services/plugins/saveBag';
import type { GeneratorVersionId } from '../world/generatorVersion';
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
  /** 合成宿主的真实背包转换，供 ui 层覆盖占位 */
  craftingHost: {
    getMaterials(): { material: string; count: number }[];
    take(material: string): boolean;
    giveBack(material: string): void;
    produce(material: string, count: number): boolean;
  };
}

export interface SaveBuildInput {
  provider: ISaveProvider;
  seed: number;
  worldType: WorldType;
  terrainMode: TerrainMode;
  /** 地形生成器版本（显示与存档元数据；由组装根按创建选项 + 存档显式 id 解析） */
  generatorVersionId: GeneratorVersionId;
  settings: any;
  // 以下几项必须按「保存那一刻」取值，故一律传读取器：传快照会让存档永远停在启动时的时刻 / 环游进度
  skyDayTime: () => number;
  skyDayCount: () => number;
  worldDescriptor: WorldDescriptor;
  journeySerialized: () => PlanetJourneySave | undefined;
  photoActive: () => boolean;
  photoSavedDayTime: () => number | null;
  photoSavedDayCount: () => number | null;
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
  const { survival, hotbar, smelting, cooking } = survivalParts;
  const { player } = entityParts;
  const { botany } = systemParts;
  const { provider, seed, worldType, terrainMode, generatorVersionId, settings, worldDescriptor } = input;

  const pluginBag = new PluginSaveBag(ctx.services.extensions);
  ctx.services.container.provide(TOKENS.PluginSaveBag, pluginBag);

  const collectPluginData = (): Record<string, unknown> | undefined => {
    const data = pluginBag.collect();
    return Object.keys(data).length > 0 ? data : undefined;
  };

  const collectSave = (): SaveData => {
    const { palette, entries } = world.serializeEdits();
    // 摄影预览期间时间只走本地预览时钟，存档必须取进入摄影前冻结的快照（按保存那一刻读取）
    const photoActive = input.photoActive();
    const photoSavedDayTime = input.photoSavedDayTime();
    const photoSavedDayCount = input.photoSavedDayCount();
    return {
      version: 3,
      seed,
      mode: survival.mode,
      worldType,
      terrainMode,
      generatorVersion: generatorVersionId,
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
      dayTime: photoActive && photoSavedDayTime !== null ? photoSavedDayTime : input.skyDayTime(),
      dayCount: photoActive && photoSavedDayCount !== null ? photoSavedDayCount : input.skyDayCount(),
      playTime: world.playTime,
      hotbar: [...hotbar.slots],
      slot: hotbar.index,
      settings: { ...settings },
      world: worldDescriptor,
      journey: input.journeySerialized(),
      botany: botany.serializeEcology(),
      furnaces: { v: 1, cells: smelting.serialize() },
      cookingPots: { v: 1, cells: cooking.serialize() },
      plugins: collectPluginData(),
      savedAt: Date.now(),
    };
  };

  const dirtyVersion = { value: 0 };
  const saveSeq = { value: 0 };
  const lastSaveOkAtRef = { value: 0 };
  const lastSaveFailToastAtRef = { value: 0 };
  const saveAccRef = { value: 0 };
  const suppressUnloadSave = { value: false };

  const markDirty = (): void => {
    dirtyVersion.value++;
  };

  const saveNow = (): void => {
    const data = collectSave();
    const seq = ++saveSeq.value;
    provider
      .save(data)
      .then((bytes) => {
        if (seq !== saveSeq.value) return;
        // dirtySave 标记由 main.ts 维护；此处仅记录本次保存成功时间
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
    if (normalized.cookingPots) {
      const warnings: string[] = [];
      sanitizePotSlots(normalized.cookingPots, warnings);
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
