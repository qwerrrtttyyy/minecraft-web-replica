/**
 * 面板装配层：熔炉 / 交易 / JEI / 营火 / 摄影 / 触控 / 插件面板宿主 / 裂纹与高亮。
 *
 * 这些面板本身不推进业务状态，但各自持有「当前目标」之类的短期状态（熔炉坐标、
 * 交易实体 id、营火坐标），因此与开关流程一起放在本模块。开关流程需要暂停 /
 * 恢复游戏，通过 `PanelHooks` 回调注入 `session`，避免反向依赖状态机。
 */

import type { SoundEngine } from '../audio/sound';
import type { Engine } from '../core/engine';
import type { Options } from '../core/options';
import { type ResolvedOffer, traderOfferKey, traderOffers, villagerOfferKey, villagerOffers } from '../core/village';
import type { DropManager } from '../entity/droppedItem';
import type { EntityManager } from '../entity/entity';
import type { ArmorStandRenderer } from '../gfx/armorStandRenderer';
import type { TextureAtlas } from '../gfx/atlas';
import { CrackOverlay } from '../gfx/crackOverlay';
import { BlockHighlight } from '../gfx/highlight';
import type { ItemFrameRenderer } from '../gfx/itemFrameRenderer';
import type { PaintingRenderer } from '../gfx/paintingRenderer';
import type { Sky } from '../gfx/sky';
import type { Input } from '../input/input';
import type { TouchControls } from '../input/touch';
import { PhotoMode } from '../photo/PhotoMode';
import { CHEST_SLOTS, type ChestSlot, type ChestStore } from '../player/chest';
import { type CookingPots, type KitchenHost, useCookingPot, useCuttingBoard } from '../player/cooking';
import {
  type AnvilPlan,
  anvilPlan,
  EnchantState,
  enchantedBookName,
  enchantmentDef,
  enchantOptions,
  isEnchantedBookItem,
  isRepairMaterial,
} from '../player/enchanting';
import { equipmentDef } from '../player/equipment';
import type { EquipmentState } from '../player/equipmentState';
import type { Player } from '../player/player';
import type { Smelting } from '../player/smelting';
import { itemDef, type Stack, type SurvivalState } from '../player/survival';
import type { EventService } from '../services/events';
import { PanelHost } from '../services/ui/PanelHost';
import { AnvilPanel } from '../ui/anvil';
import { BeaconPanel } from '../ui/beacon';
import { ChestPanel } from '../ui/chest';
import type { CraftingHost } from '../ui/crafting';
import { EnchantingPanel, type PanelItem } from '../ui/enchanting';
import { FurnacePanel } from '../ui/furnace';
import type { HUD } from '../ui/hud';
import { JeiPanel } from '../ui/jei';
import { PaintingTablePanel } from '../ui/paintingTable';
import { TradePanel } from '../ui/trade';
import { type ArmorStandStore, parseArmorStandItem } from '../world/armorStands';
import { type BeaconStore, defaultBeaconSelection } from '../world/beacon';
import type { BlockRegistry } from '../world/blocks';
import type { ChunkManager } from '../world/chunkManager';
import { type ItemFrameStore, parseFrameItem } from '../world/itemFrames';
import { type PaintingStore, paintingIdOf, paintingItemName } from '../world/paintings';
import type { WeatherSystem } from '../world/weatherSystem';
import type { World } from '../world/world';
import { type StructureChestSeedSource, seedStructureChestAt, seedStructureChestsInChunk } from './structureChests';

export interface PanelHooks {
  /** 只在 playing 时切到暂停态；返回是否真的切换 */
  pauseForPanel: () => boolean;
  resume: () => void;
  showMenu: (v: boolean) => void;
  markDirty: () => void;
  toast: (msg: string) => void;
  canEnterPhoto: () => boolean;
  isSurvival: () => boolean;
  /** 当前是否处于 playing（营火关闭后决定是否恢复输入与指针锁） */
  isPlaying: () => boolean;
}

export interface PanelDeps {
  uiRoot: HTMLDivElement;
  engine: Engine;
  input: Input;
  atlas: TextureAtlas;
  registry: BlockRegistry;
  world: World;
  chunks: ChunkManager;
  sky: Sky;
  weather: WeatherSystem;
  player: Player;
  survival: SurvivalState;
  smelting: Smelting;
  /** 农夫乐事：汤锅方块实体 */
  cooking: CookingPots;
  /** 基础体验还原工程 第二轮：箱子方块实体 */
  chests: ChestStore;
  /** P5-3：附魔 / 铁砧共用的附魔状态与两套装备耐久实例 */
  enchanting: EnchantState;
  toolEquipment: EquipmentState;
  armorEquipment: EquipmentState;
  drops: DropManager;
  entities: EntityManager;
  paintings: PaintingStore;
  paintingRenderer: PaintingRenderer;
  itemFrames: ItemFrameStore;
  itemFrameRenderer: ItemFrameRenderer;
  armorStands: ArmorStandStore;
  armorStandRenderer: ArmorStandRenderer;
  /** P8-B 信标仓库：面板读取层数 / 激活状态与选择，写入选择 */
  beacons: BeaconStore;
  sound: SoundEngine;
  events: EventService;
  hud: HUD;
  craftingHost: CraftingHost;
  settings: Options;
  isMobile: boolean;
  seed: number;
  touch: TouchControls | null;
  hooks: PanelHooks;
}

export interface PanelParts {
  furnacePanel: FurnacePanel;
  tradePanel: TradePanel;
  jeiPanel: JeiPanel | null;
  /** 懒建：首次 openJei 时创建并挂到 body */
  ensureJei: () => JeiPanel;
  photo: PhotoMode;
  touch: TouchControls | null;
  panelHost: PanelHost;
  highlight: BlockHighlight;
  crack: CrackOverlay;
  /** 熔炉 / 交易 / 营火 / 箱子的开合（由 session 与 edges 调用） */
  openFurnace: (p: { x: number; y: number; z: number }) => void;
  closeFurnace: () => void;
  openChest: (p: { x: number; y: number; z: number }) => void;
  closeChest: () => void;
  isChestOpen: () => boolean;
  openTrade: (p: { entityId: number; kind: 'villager' | 'trader' }) => void;
  closeTrade: () => void;
  openCampfire: (x: number, y: number, z: number) => void;
  closeCampfire: () => void;
  isCampfireOpen: () => boolean;
  openEnchanting: (p: { x: number; y: number; z: number }) => void;
  closeEnchanting: () => void;
  isEnchantingOpen: () => boolean;
  openAnvil: (p: { x: number; y: number; z: number }) => void;
  closeAnvil: () => void;
  isAnvilOpen: () => boolean;
  openBeacon: (p: { x: number; y: number; z: number }) => void;
  closeBeacon: () => void;
  isBeaconOpen: () => boolean;
  openJei: () => void;
  closeJei: () => void;
  toggleJei: () => void;
  isJeiOpen: () => boolean;
  rebuildJeiIndex: () => void;
  buzz: (ms: number) => void;
}

export function buildPanels(deps: PanelDeps): PanelParts {
  const {
    uiRoot,
    engine,
    input,
    atlas,
    registry,
    world,
    chunks,
    sky,
    weather,
    player,
    survival,
    smelting,
    cooking,
    chests,
    enchanting,
    toolEquipment,
    armorEquipment,
    drops,
    entities,
    paintings,
    paintingRenderer,
    itemFrames,
    itemFrameRenderer,
    armorStands,
    armorStandRenderer,
    beacons,
    sound,
    events,
    hud,
    craftingHost,
    settings,
    isMobile,
    seed,
    hooks,
  } = deps;

  const highlight = new BlockHighlight(engine.scene);
  // N3：单 Mesh 裂痕覆盖层，跟随准星目标方块
  const crack = new CrackOverlay(engine.scene);

  const touch = deps.touch;
  touch?.setVisible(false);
  if (touch) touch.lookScale = settings.touchSensitivity;

  /** 关键操作的轻触感反馈（仅移动端、不支持时静默跳过） */
  const buzz = (ms: number) => {
    if (!isMobile) return;
    try {
      navigator.vibrate?.(ms);
    } catch {
      /* 忽略 */
    }
  };

  // ---- 熔炉烧炼界面：右键熔炉打开，暂停态与合成界面同款 ----
  let furnaceTarget: { x: number; y: number; z: number } | null = null;
  let furnaceReturn: 'game' | 'menu' = 'game';
  const furnacePanel = new FurnacePanel(
    {
      cell: () =>
        furnaceTarget
          ? smelting.cell(furnaceTarget.x, furnaceTarget.y, furnaceTarget.z)
          : { input: null, fuel: null, output: null, burn: 0, burnMax: 0, progress: 0 },
      getMaterials: () => {
        const out: { material: string; count: number }[] = [];
        for (const [key, count] of survival.inventory) {
          if (count <= 0) continue;
          if (key.startsWith('i:')) out.push({ material: `i:${key.slice(2)}`, count });
          else {
            const def = registry.get(Number(key.slice(2)));
            if (def && def.name) out.push({ material: def.name, count });
          }
        }
        return out;
      },
      put: (material) => {
        if (!furnaceTarget) return false;
        const { x, y, z } = furnaceTarget;
        if (material.startsWith('i:')) {
          const name = material.slice(2);
          const stack: Stack = { kind: 'item', id: name };
          return (
            smelting.putInput(survival, x, y, z, name, 1, stack) > 0 ||
            smelting.putFuelFrom(survival, x, y, z, name, 1, stack) > 0
          );
        }
        const def = registry.byNameGet(material);
        if (!def) return false;
        const stack: Stack = { kind: 'block', id: def.id };
        return (
          smelting.putInput(survival, x, y, z, material, 1, stack) > 0 ||
          smelting.putFuelFrom(survival, x, y, z, material, 1, stack) > 0
        );
      },
      returnSlot: (slot) => {
        if (!furnaceTarget) return;
        const cell = smelting.cell(furnaceTarget.x, furnaceTarget.y, furnaceTarget.z);
        const s = cell[slot];
        if (!s) return;
        if (s.material.startsWith('b:')) survival.addBlock(Number(s.material.slice(2)), s.count);
        else survival.addItem(s.material, s.count);
        cell[slot] = null;
      },
      collect: () => {
        if (furnaceTarget) smelting.takeOutput(survival, furnaceTarget.x, furnaceTarget.y, furnaceTarget.z);
      },
      onClose: () => closeFurnace(),
    },
    atlas,
    registry,
  );
  uiRoot.appendChild(furnacePanel.root);

  function openFurnace(p: { x: number; y: number; z: number }) {
    if (!survival.isSurvival) return;
    furnaceReturn = 'game';
    furnaceTarget = p;
    hooks.pauseForPanel();
    hud.showMenu(false);
    furnacePanel.show();
    hooks.markDirty();
  }

  function closeFurnace() {
    furnacePanel.hide();
    const target = furnaceTarget;
    furnaceTarget = null;
    if (target) hooks.markDirty(); // 关界面时槽位变动落盘
    if (furnaceReturn === 'menu') hud.showMenu(true);
    else hooks.resume();
  }

  // ---- 箱子储物界面：右键箱子打开，暂停态与熔炉同款 ----
  let chestTarget: { x: number; y: number; z: number } | null = null;
  const emptyChest = (): (ChestSlot | null)[] => Array.from({ length: CHEST_SLOTS }, () => null);
  const chestPanel = new ChestPanel(
    {
      cell: () =>
        chestTarget ? (chests.peek(chestTarget.x, chestTarget.y, chestTarget.z) ?? emptyChest()) : emptyChest(),
      getMaterials: () => {
        const out: { material: string; count: number }[] = [];
        for (const [key, count] of survival.inventory) {
          if (count <= 0) continue;
          if (key.startsWith('i:')) out.push({ material: key.slice(2), count });
          else {
            const def = registry.get(Number(key.slice(2)));
            if (def && def.name) out.push({ material: def.name, count });
          }
        }
        return out;
      },
      put: (material) => {
        if (!chestTarget) return false;
        const { x, y, z } = chestTarget;
        const item = itemDef(material);
        const stack: Stack | null = item
          ? { kind: 'item', id: material }
          : (() => {
              const def = registry.byNameGet(material);
              return def ? { kind: 'block' as const, id: def.id } : null;
            })();
        if (!stack) return false;
        const have = survival.countStack(stack);
        if (have <= 0) return false;
        const moved = chests.put(x, y, z, material, have);
        if (moved <= 0) return false;
        survival.consume(stack, moved);
        return true;
      },
      take: (index) => {
        if (!chestTarget) return;
        const slot = chests.takeSlot(chestTarget.x, chestTarget.y, chestTarget.z, index);
        if (!slot) return;
        survival.addDrop(itemDef(slot.material) ? `item:${slot.material}` : slot.material, slot.count);
      },
      onClose: () => closeChest(),
    },
    atlas,
    registry,
  );
  uiRoot.appendChild(chestPanel.root);

  /**
   * P5-4：结构箱播种的世界视图。
   * kindAt 走生成器的锚点查询（自定义生成器没实现即不播种），编辑差分用于拦住「挖了重放」。
   */
  const chestSeedSource: StructureChestSeedSource = {
    get seed() {
      return world.generator.seed;
    },
    blockIdAt: (x, y, z) => world.getBlock(x, y, z),
    hasEdit: (x, y, z) => world.edits.has(world.canonicalBlockKey(x, y, z)),
    kindAt: (x, y, z) => world.generator.structureChestKindAt?.(x, y, z) ?? null,
  };

  function openChest(p: { x: number; y: number; z: number }) {
    if (!survival.isSurvival) return;
    // P5-4：开箱兜底补种（常规路径是 chunk:generated 时已播过，幂等）
    seedStructureChestAt(chestSeedSource, chests, p.x, p.y, p.z, registry.byNameGet('chest')?.id);
    chestTarget = p;
    hooks.pauseForPanel();
    hud.showMenu(false);
    chestPanel.show('箱子');
    hooks.markDirty();
  }

  function closeChest() {
    chestPanel.hide();
    const target = chestTarget;
    chestTarget = null;
    if (target) {
      events.emit('chest:close', target);
      hooks.markDirty();
    }
    hooks.resume();
  }

  // ---- 交易面板：右键村民 / 流浪商人打开，暂停态与熔炉同款 ----
  let tradeTarget: { entityId: number; kind: 'villager' | 'trader' } | null = null;
  const tradePanel = new TradePanel(
    craftingHost,
    atlas,
    registry,
    () => closeTrade(),
    (payload) => {
      events.emit('trade:deal', payload);
      sound.click(880);
    },
  );
  uiRoot.appendChild(tradePanel.root);

  function openTrade(p: { entityId: number; kind: 'villager' | 'trader' }) {
    if (!survival.isSurvival) return;
    const entity = entities.entities.find((e) => e.id === p.entityId);
    if (!entity) return;
    // 报价 key 必须稳定：村民按村庄归属（格子 + 序号），商人按到访序号；
    // 都不能用运行期 entity.id（会随实体增删漂移，联机两端会看到不同价格）。
    // 没有稳定归属的实体（插件手动 spawn 等）直接拒绝开面板。
    let offers: ResolvedOffer[];
    if (p.kind === 'trader') {
      const serial = entity.trader?.serial;
      if (serial === undefined) return;
      offers = traderOffers(seed, traderOfferKey(seed, serial));
    } else {
      const v = entity.village;
      if (!v) return;
      // 职业：实体侧按村内序号绑定工作站，开面板时把职业带进报价池
      offers = villagerOffers(seed, villagerOfferKey(seed, v.gx, v.gz, v.index), entity.profession);
    }
    tradeTarget = p;
    hooks.pauseForPanel();
    hud.showMenu(false);
    tradePanel.show(p.entityId, p.kind, offers, p.kind === 'villager' ? entity.profession : undefined);
    hooks.markDirty();
  }

  function closeTrade() {
    if (!tradePanel.isOpen) return;
    const target = tradeTarget;
    tradeTarget = null;
    tradePanel.hide();
    if (target) {
      events.emit('trade:close', { entityId: target.entityId });
      hooks.markDirty(); // 成交后背包变动落盘
    }
    hooks.resume();
  }

  // ---- JEI 物品管理器（实验性玩法开关；只读索引，不参与合成） ----
  let jeiPanel: JeiPanel | null = null;
  const ensureJei = (): JeiPanel => {
    if (!jeiPanel) {
      jeiPanel = new JeiPanel({ onClose: () => closeJei() }, atlas, registry);
      document.body.appendChild(jeiPanel.root);
    }
    return jeiPanel;
  };

  function openJei() {
    if (!settings.jei) return;
    ensureJei();
    hooks.pauseForPanel();
    jeiPanel!.show();
  }

  function closeJei() {
    if (!jeiPanel?.isOpen) return;
    jeiPanel.hide();
    hooks.resume();
  }

  function toggleJei() {
    if (jeiPanel?.isOpen) closeJei();
    else openJei();
  }

  // ---- 营火「直接烤」：不暂停游戏，只禁用输入并退出指针锁 ----
  let campfireCtx: { x: number; y: number; z: number } | null = null;

  function openCampfire(x: number, y: number, z: number) {
    if (!survival.isSurvival) {
      hooks.toast('创造模式不需要烹饪');
      return;
    }
    if (campfireCtx) return;
    campfireCtx = { x, y, z };
    input.enabled = false;
    input.reset();
    input.exitLock();
    hud.showCampfire(x, y, z);
  }

  function closeCampfire() {
    if (!campfireCtx) return;
    campfireCtx = null;
    hud.hideCampfire();
    // 打开期间不暂停，因此只有在仍处于 playing 时才恢复输入与指针锁；
    // 死亡 / 退出标题等状态切换时由对应流程接管输入
    if (hooks.isPlaying()) {
      input.enabled = true;
      input.reset();
      input.requestLock();
    }
  }

  // ---- 绘画台：右键打开画板，暂停态与熔炉 / 交易面板同款 ----
  const paintingPanel = new PaintingTablePanel({
    commit: (id, pixels) => {
      if (!paintings.setPixels(id, pixels)) return false;
      paintingRenderer.sync();
      events.emit('painting:commit', { id });
      hooks.markDirty();
      return true;
    },
    onClose: () => closePaintingTable(),
  });
  uiRoot.appendChild(paintingPanel.root);

  /**
   * 打开画板：手持的画优先（改画）；否则消耗一张画布新建一幅空白画并直接入包。
   * 画在提交前一直留在仓库里（未挂墙），关闭界面 / 刷新都不会丢。
   */
  function openPaintingTable() {
    if (!survival.isSurvival) return;
    const stack = player.selectedStack();
    let id = stack && stack.kind === 'item' ? paintingIdOf(stack.id as string) : null;
    if (id !== null && !paintings.has(id)) id = null;
    if (id === null) {
      if (survival.countKey('i:canvas') <= 0) {
        hud.toast('需要画布（3 个白色羊毛 + 2 根木棍），或手持一幅画来修改');
        return;
      }
      if (!survival.consume({ kind: 'item', id: 'canvas' }, 1)) return;
      const created = paintings.create();
      if (!created) {
        survival.addItem('canvas', 1); // 画已满：画布还给玩家，不能白吃
        hud.toast('画的数量已达上限（255 幅）');
        return;
      }
      id = created.id;
      survival.addItem(paintingItemName(id), 1);
    }
    hooks.pauseForPanel();
    hud.showMenu(false);
    paintingPanel.show(id, paintings.get(id)!.pixels, `画 #${id}`);
    hooks.markDirty();
  }

  function closePaintingTable() {
    paintingPanel.hide();
    hud.updateHotbar();
    hooks.resume();
    hooks.markDirty();
  }

  // ---- P5-3：附魔台与铁砧（暂停态，与熔炉 / 箱子同款）----
  // 玩家 key 当前统一 'local'（无全局联机玩家 id）；维度保留在哈希里，将来接入
  // 链路 selfId 时只需替换这一处。台面本身无持久槽位：关闭 / 死亡时退回背包。
  const PLAYER_KEY = 'local';
  const itemOfKey = (key: string): PanelItem | null => {
    const id = key.startsWith('i:') ? key.slice(2) : '';
    // 非装备物品（附魔书编码键等）走动态物品定义：台面要显示名字与图标，
    // 且右侧材料位允许放附魔书（v1.6.14 纸书闭环）。
    const def = equipmentDef(id);
    if (!def) {
      const generic = itemDef(id);
      if (!generic) return null;
      return { key, id, label: generic.label, tile: generic.tile, durability: 0, maxDurability: 0, enchants: {} };
    }
    const durability = (def.slot ? armorEquipment : toolEquipment).durabilityOf(key) ?? def.durability;
    return {
      key,
      id,
      label: def.label,
      tile: def.tile,
      durability,
      maxDurability: def.durability,
      enchants: enchanting.enchantMap(key),
    };
  };
  const consumeOne = (key: string): boolean => {
    const id = key.startsWith('i:') ? key.slice(2) : '';
    if (!id) return false;
    return survival.consume({ kind: 'item', id }, 1);
  };

  // ---- 附魔台 ----
  let enchantTarget: { x: number; y: number; z: number } | null = null;
  let tableHeld: string | null = null;
  const enchantTableKey = () =>
    enchantTarget ? EnchantState.tableKey(enchantTarget.x, enchantTarget.y, enchantTarget.z) : '';
  const enchantingPanel = new EnchantingPanel(
    {
      options: () => {
        if (!enchantTarget || !tableHeld) return [null, null, null];
        return enchantOptions({
          seed,
          x: enchantTarget.x,
          y: enchantTarget.y,
          z: enchantTarget.z,
          itemId: tableHeld.slice(2),
          attempt: enchanting.attemptOf(enchantTableKey()),
          playerKey: PLAYER_KEY,
        });
      },
      item: () => (tableHeld ? itemOfKey(tableHeld) : null),
      lapis: () => survival.countKey('i:lapis'),
      level: () => survival.level,
      bag: () => {
        const out: { material: string; count: number }[] = [];
        for (const [key, count] of survival.inventory) {
          if (count <= 0 || !key.startsWith('i:')) continue;
          const id = key.slice(2);
          if (equipmentDef(id)) out.push({ material: id, count });
        }
        return out;
      },
      putItem: (key) => {
        if (!enchantTarget) return false;
        if (!equipmentDef(key.startsWith('i:') ? key.slice(2) : '')) return false;
        if (!tableHeld) {
          if (!consumeOne(key)) return false;
          tableHeld = key;
          return true;
        }
        if (tableHeld === key) return false;
        const previous = tableHeld;
        if (!consumeOne(key)) return false;
        survival.addItem(previous.slice(2), 1); // 旧件先退再收新件，不能吞物品
        tableHeld = key;
        return true;
      },
      takeItem: () => {
        if (!tableHeld) return;
        survival.addItem(tableHeld.slice(2), 1);
        tableHeld = null;
      },
      reroll: () => {
        if (enchantTarget && tableHeld) enchanting.bumpAttempt(enchantTableKey());
      },
      apply: (slot) => {
        if (!enchantTarget || !tableHeld) return 'empty';
        const opt = enchantOptions({
          seed,
          x: enchantTarget.x,
          y: enchantTarget.y,
          z: enchantTarget.z,
          itemId: tableHeld.slice(2),
          attempt: enchanting.attemptOf(enchantTableKey()),
          playerKey: PLAYER_KEY,
        })[slot];
        if (!opt) return 'empty';
        if (survival.countKey('i:lapis') < opt.lapis) {
          hooks.toast(`青金石不足（需要 ${opt.lapis} 个）`);
          return 'no-lapis';
        }
        if (survival.level < opt.costLevel) {
          hooks.toast(`等级不足（需要 ${opt.costLevel} 级）`);
          return 'no-level';
        }
        if (!survival.consume({ kind: 'item', id: 'lapis' }, opt.lapis)) return 'no-lapis';
        if (!survival.spendLevels(opt.costLevel)) {
          survival.addItem('lapis', opt.lapis); // 防御分支：经验不够时退还青金石
          return 'no-level';
        }
        enchanting.applyEnchant(tableHeld, opt.enchant, opt.level);
        // v1.6.14 纸书闭环：附魔台额外凝结一本同附魔 / 等级的附魔书，供铁砧转移到其他装备
        survival.addItem(enchantedBookName(opt.enchant, opt.level), 1);
        enchanting.bumpAttempt(enchantTableKey()); // 附魔后选项必变（计数递增）
        hooks.markDirty();
        sound.click(880);
        hooks.toast(`附魔完成：${enchantmentDef(opt.enchant)?.label ?? opt.enchant} ${opt.level}（凝结附魔书 ×1）`);
        return 'ok';
      },
      onClose: () => closeEnchanting(),
    },
    atlas,
  );
  uiRoot.appendChild(enchantingPanel.root);

  function openEnchanting(p: { x: number; y: number; z: number }) {
    if (!survival.isSurvival) return;
    enchantTarget = p;
    tableHeld = null;
    hooks.pauseForPanel();
    hud.showMenu(false);
    enchantingPanel.show();
    hooks.markDirty();
  }

  function closeEnchanting() {
    if (!enchantingPanel.isOpen) return;
    if (tableHeld) {
      survival.addItem(tableHeld.slice(2), 1);
      tableHeld = null;
    }
    enchantTarget = null;
    enchantingPanel.hide();
    hooks.resume();
    hooks.markDirty();
  }

  // ---- 铁砧 ----
  let anvilPos: { x: number; y: number; z: number } | null = null;
  let anvilTargetKey: string | null = null;
  let anvilSacKey: string | null = null;
  const anvilPlanNow = (): AnvilPlan | null => {
    if (!anvilTargetKey) return null;
    const target = itemOfKey(anvilTargetKey);
    if (!target) return null;
    const sacView = anvilSacKey
      ? { key: anvilSacKey, id: anvilSacKey.slice(2), durability: 0, enchants: enchanting.enchantMap(anvilSacKey) }
      : null;
    return anvilPlan({
      target: { key: target.key, id: target.id, durability: target.durability, enchants: target.enchants },
      sacrifice: sacView,
      targetUses: enchanting.usesOf(anvilTargetKey),
    });
  };
  const anvilPanel = new AnvilPanel(
    {
      target: () => (anvilTargetKey ? itemOfKey(anvilTargetKey) : null),
      sacrifice: () => (anvilSacKey ? itemOfKey(anvilSacKey) : null),
      plan: () => anvilPlanNow(),
      bag: () => {
        const out: { material: string; count: number }[] = [];
        for (const [key, count] of survival.inventory) {
          if (count <= 0 || !key.startsWith('i:')) continue;
          const id = key.slice(2);
          if (!itemDef(id)) continue;
          // 右侧材料位：同名装备 / 修理材料 / 附魔书编码键（v1.6.14 纸书闭环）
          if (equipmentDef(id) || isRepairMaterial(id) || isEnchantedBookItem(id)) {
            out.push({ material: id, count });
          }
        }
        return out;
      },
      put: (key) => {
        if (!anvilPos) return false;
        const id = key.startsWith('i:') ? key.slice(2) : '';
        if (!itemDef(id)) return false;
        if (!anvilTargetKey) {
          if (!consumeOne(key)) return false;
          anvilTargetKey = key;
          return true;
        }
        if (!anvilSacKey) {
          if (anvilTargetKey === key) return false;
          if (!consumeOne(key)) return false;
          anvilSacKey = key;
          return true;
        }
        return false;
      },
      takeTarget: () => {
        if (!anvilTargetKey) return;
        survival.addItem(anvilTargetKey.slice(2), 1);
        anvilTargetKey = null;
      },
      takeSacrifice: () => {
        if (!anvilSacKey) return;
        survival.addItem(anvilSacKey.slice(2), 1);
        anvilSacKey = null;
      },
      apply: () => {
        const plan = anvilPlanNow();
        if (!plan || plan.kind === 'none') {
          hooks.toast('材料不匹配：需要同名装备、修理材料或适用的附魔书');
          return 'none';
        }
        if (plan.tooExpensive) return 'too-expensive';
        if (!anvilTargetKey || !anvilSacKey) return 'none';
        if (survival.countKey(anvilSacKey) <= 0) return 'none';
        if (survival.level < plan.xpCost) {
          hooks.toast(`等级不足（需要 ${plan.xpCost} 级）`);
          return 'no-level';
        }
        if (!survival.spendLevels(plan.xpCost)) return 'no-level';
        if (!survival.consume({ kind: 'item', id: anvilSacKey.slice(2) }, 1)) return 'none';
        const def = equipmentDef(plan.outputId);
        if (def) {
          (def.slot ? armorEquipment : toolEquipment).setDurability(anvilTargetKey, plan.durability);
        }
        for (const [id, lvl] of Object.entries(plan.enchants)) {
          enchanting.applyEnchant(anvilTargetKey, id as Parameters<EnchantState['applyEnchant']>[1], lvl);
        }
        enchanting.removeKey(anvilSacKey); // 材料被消耗，记录精确删除（不能误删目标同名记录）
        enchanting.bumpUses(anvilTargetKey);
        anvilSacKey = null;
        hooks.markDirty();
        sound.click(660);
        hooks.toast(plan.kind === 'repair' ? '修理完成' : plan.kind === 'enchant' ? '附魔完成' : '合并完成');
        return 'ok';
      },
      onClose: () => closeAnvil(),
    },
    atlas,
  );
  uiRoot.appendChild(anvilPanel.root);

  function openAnvil(p: { x: number; y: number; z: number }) {
    if (!survival.isSurvival) return;
    anvilPos = p;
    anvilTargetKey = null;
    anvilSacKey = null;
    hooks.pauseForPanel();
    hud.showMenu(false);
    anvilPanel.show();
    hooks.markDirty();
  }

  function closeAnvil() {
    if (!anvilPanel.isOpen) return;
    for (const key of [anvilTargetKey, anvilSacKey]) {
      if (key) survival.addItem(key.slice(2), 1);
    }
    anvilTargetKey = null;
    anvilSacKey = null;
    anvilPos = null;
    anvilPanel.hide();
    hooks.resume();
    hooks.markDirty();
  }

  // ---- P8-B 信标：右键打开效果选择（暂停态与箱子 / 附魔台同款）----
  let beaconPos: { x: number; y: number; z: number } | null = null;
  const beaconPanel = new BeaconPanel({
    level: () => (beaconPos ? (beacons.at(beaconPos.x, beaconPos.y, beaconPos.z)?.level ?? 0) : 0),
    active: () => (beaconPos ? (beacons.at(beaconPos.x, beaconPos.y, beaconPos.z)?.active ?? false) : false),
    selection: () =>
      beaconPos ? beacons.selectionAt(beaconPos.x, beaconPos.y, beaconPos.z) : defaultBeaconSelection(0),
    apply: (sel) => {
      if (!beaconPos) return;
      beacons.setSelection(beaconPos.x, beaconPos.y, beaconPos.z, sel);
      sound.click(760);
      hooks.markDirty();
    },
    close: () => closeBeacon(),
  });
  uiRoot.appendChild(beaconPanel.root);

  function openBeacon(p: { x: number; y: number; z: number }) {
    if (beaconPanel.isOpen) return;
    // 尚未被仓库发现（区块刚加载等）时不开，避免面板读到空状态
    if (!beacons.at(p.x, p.y, p.z)) return;
    beaconPos = p;
    hooks.pauseForPanel();
    hud.showMenu(false);
    beaconPanel.show();
    hooks.markDirty();
  }

  function closeBeacon() {
    if (!beaconPanel.isOpen) return;
    beaconPos = null;
    beaconPanel.hide();
    hooks.resume();
    hooks.markDirty();
  }

  // ---- 摄影模式：接管相机 / 覆盖层 / 同帧导出；世界系统继续跑，玩家单独冻结 ----
  const photo = new PhotoMode({
    engine,
    input,
    player,
    sky,
    weather,
    hud,
    uiRoot,
    canEnter: () => hooks.canEnterPhoto(),
    biomeAt: (x, z) => world.generator.biomeAt?.(x, z) ?? 'unknown',
    getRenderDistance: () => chunks.renderDistance,
    events,
  });

  // 插件 UI 宿主：面板与合成 / 方块库同属暂停态，关闭后回到来源（菜单或游戏）
  const panelHost = new PanelHost({
    addMenuButton: (label, onClick) => hud.addMenuButton(label, onClick),
    showPanel: (title, root, onClose) => {
      hud.showMenu(false);
      hud.showPluginPanel(title, root, onClose);
    },
    hidePanel: () => hud.hidePluginPanel(),
    anchor: (name) => hud.anchor(name),
    addSlotDecorator: (fn) => hud.addSlotDecorator(fn),
    enter: () => {
      hooks.pauseForPanel();
    },
    leave: (from) => {
      if (from === 'menu') hud.showMenu(true);
      else hooks.resume();
    },
    isSurvival: () => survival.isSurvival,
    toast: (msg) => hud.toast(msg),
  });

  // ---- 事件 → 面板开合（方块 / 实体交互由世界层发事件，核心不直接弹 UI）----
  events.on('furnace:open', (p) => openFurnace(p as { x: number; y: number; z: number }));
  events.on('chest:open', (p) => openChest(p as { x: number; y: number; z: number }));
  // P5-4：结构箱初始战利品——新区块落地后扫描其中真正落地的箱子并播种（确定性、幂等）
  events.on('chunk:generated', ({ cx, cz }) => {
    const chunk = world.getChunk(cx, cz);
    if (!chunk) return;
    seedStructureChestsInChunk(chestSeedSource, chests, cx, cz, chunk, registry.byNameGet('chest')?.id);
  });
  // 钓鱼提示：咬钩 / 上钩 / 跑掉都由面板层的 toast 呈现（玩家层只发事件）
  events.on('fishing:bite', () => {
    hooks.toast('有鱼咬钩了！再点一次收竿');
    sound.click(1320);
  });
  events.on('fishing:catch', ({ item, count }) => {
    const label = itemDef(item)?.label ?? item;
    hooks.toast(`钓到了：${label} ×${count}`);
  });
  events.on('trade:open', (p) => openTrade(p as { entityId: number; kind: 'villager' | 'trader' }));
  events.on('campfire:open', ({ x, y, z }) => openCampfire(x, y, z));
  events.on('painting:open', () => openPaintingTable());
  // P5-3：附魔台 / 铁砧（暂停态与熔炉同款）
  events.on('enchanting:open', (p) => openEnchanting(p as { x: number; y: number; z: number }));
  events.on('anvil:open', (p) => openAnvil(p as { x: number; y: number; z: number }));
  events.on('beacon:open', (p) => openBeacon(p as { x: number; y: number; z: number }));

  // 画的支撑方块被破坏（挖掘 / 爆炸统一走 block:break）→ 画从墙上掉下来
  events.on('block:break', ({ x, y, z }) => {
    const hanging = paintings.onSupport(x, y, z);
    if (hanging.length === 0) return;
    for (const p of hanging) {
      const place = p.place;
      if (!place || !paintings.unplace(p.id)) continue;
      if (survival.isSurvival) {
        drops.spawn(
          `item:${paintingItemName(p.id)}`,
          1,
          place.x + 0.5,
          place.y + 0.2,
          place.z + 0.5,
          `painting:${p.id}`,
        );
      }
      events.emit('painting:remove', { id: p.id, x: place.x, y: place.y, z: place.z });
    }
    hooks.markDirty();
  });

  // P6 展示框的支撑方块被破坏 → 框与框内物品一起掉出（挖掘 / 爆炸统一走 block:break）
  events.on('block:break', ({ x, y, z }) => {
    const hanging = itemFrames.onSupport(x, y, z);
    if (hanging.length === 0) return;
    for (const f of hanging) {
      const at = f.at;
      if (!itemFrames.remove(f.key)) continue;
      if (survival.isSurvival) {
        // 框内物品先掉（保留旋转无意义，掉落物没有朝向），再掉空框本身
        if (f.item !== null) {
          const item = parseFrameItem(f.item);
          if (item) {
            const dropName = item.kind === 'block' ? registry.get(item.id as number).name : `item:${item.id}`;
            drops.spawn(dropName, 1, at.x + 0.5, at.y + 0.2, at.z + 0.5, 'item_frame');
          }
        }
        drops.spawn('item_frame', 1, at.x + 0.5, at.y + 0.4, at.z + 0.5, 'item_frame');
      }
      events.emit('itemFrame:remove', { x: at.x, y: at.y, z: at.z });
    }
    itemFrameRenderer.sync();
    hooks.markDirty();
  });

  // P6 盔甲架的支撑方块被破坏 → 架与架上物品一起掉出（挖掘 / 爆炸统一走 block:break）
  events.on('block:break', ({ x, y, z }) => {
    const standing = armorStands.onSupport(x, y, z);
    if (standing.length === 0) return;
    for (const s of standing) {
      const at = s.at;
      if (!armorStands.remove(s.key)) continue;
      if (survival.isSurvival) {
        // 架上物品先掉（保留朝向无意义，掉落物没有姿态），再掉空架本身
        if (s.item !== null) {
          const item = parseArmorStandItem(s.item);
          if (item) {
            const dropName = item.kind === 'block' ? registry.get(item.id as number).name : `item:${item.id}`;
            drops.spawn(dropName, 1, at.x + 0.5, at.y + 0.9, at.z + 0.5, 'armor_stand');
          }
        }
        drops.spawn('armor_stand', 1, at.x + 0.5, at.y + 1.1, at.z + 0.5, 'armor_stand');
      }
      events.emit('armorStand:remove', { x: at.x, y: at.y, z: at.z });
    }
    armorStandRenderer.sync();
    hooks.markDirty();
  });

  // 熔炉被挖掉（玩家破坏 / 爆炸统一走 block:break）→ 释放方块实体并把三槽内容掉出
  events.on('block:break', ({ x, y, z, block }) => {
    const name = registry.get(block).name;
    if (name === 'cooking_pot') {
      // 汤锅：材料与产出全部掉出（玩家炸了锅不能凭空吞掉一锅菜）
      const contents = cooking.take(x, y, z);
      for (const s of [...contents.ingredients, contents.output]) {
        if (!s) continue;
        drops.spawn(`item:${s.material}`, s.count, x + 0.5, y + 0.5, z + 0.5, 'cooking_pot');
      }
      return;
    }
    if (name === 'chest') {
      // 箱子：27 格内容全部掉出（玩家挖掉箱子不能凭空吞掉里面的东西）
      const slots = chests.takeAll(x, y, z);
      for (const slot of slots) {
        if (!slot) continue;
        const dropName = itemDef(slot.material) ? `item:${slot.material}` : slot.material;
        drops.spawn(dropName, slot.count, x + 0.5, y + 0.5, z + 0.5, 'chest');
      }
      return;
    }
    if (name !== 'furnace') return;
    const [inputStack, fuel, output] = smelting.take(x, y, z);
    for (const s of [inputStack, fuel, output]) {
      if (!s) continue;
      const dropName = s.material.startsWith('b:') ? s.material.slice(2) : `item:${s.material}`;
      drops.spawn(dropName, s.count, x + 0.5, y + 0.5, z + 0.5, 'furnace');
    }
  });

  // ---- 农夫乐事：砧板 / 汤锅宿主（toast + 音效 + 事件 + 脏标记）----
  const labelOf = (item: string) => itemDef(item)?.label ?? item;
  const kitchenHost: KitchenHost = {
    use(kind, x, y, z, stack) {
      if (kind === 'board') {
        const out = useCuttingBoard(survival, stack);
        if (out.result === 'empty') return false;
        if (out.result === 'cut') {
          events.emit('kitchen:cut', { x, y, z, input: out.input, output: out.output });
          sound.click(1320);
          hooks.toast(`切好了：${labelOf(out.output)}`);
          hooks.markDirty();
          return true;
        }
        if (out.result === 'full') {
          hooks.toast(`背包里的${labelOf(out.output)}已满`);
          return true;
        }
        hooks.toast('这个不能切');
        return true;
      }
      const out = useCookingPot(cooking, survival, x, y, z, stack);
      if (out.result === 'empty') return false;
      if (out.result === 'took-output') {
        sound.click(880);
        hooks.toast(`出锅：${labelOf(out.material)} ×${out.count}`);
        hooks.markDirty();
        return true;
      }
      if (out.result === 'added' || out.result === 'returned') {
        events.emit('kitchen:pot', { x, y, z, material: out.material, count: out.count });
        sound.click(out.result === 'returned' ? 660 : 990);
        hooks.toast(out.result === 'returned' ? `取回了：${labelOf(out.material)}` : `下锅：${labelOf(out.material)}`);
        hooks.markDirty();
        return true;
      }
      if (out.result === 'full') {
        hooks.toast('装不下了');
        return true;
      }
      hooks.toast('这个不能下锅');
      return true;
    },
  };
  player.kitchen = kitchenHost;

  return {
    furnacePanel,
    tradePanel,
    jeiPanel,
    ensureJei,
    photo,
    touch,
    panelHost,
    highlight,
    crack,
    openFurnace,
    closeFurnace,
    openChest,
    closeChest,
    isChestOpen: () => chestPanel.isOpen,
    openTrade,
    closeTrade,
    openCampfire,
    closeCampfire,
    isCampfireOpen: () => campfireCtx !== null,
    openEnchanting,
    closeEnchanting,
    isEnchantingOpen: () => enchantingPanel.isOpen,
    openAnvil,
    closeAnvil,
    isAnvilOpen: () => anvilPanel.isOpen,
    openBeacon,
    closeBeacon,
    isBeaconOpen: () => beaconPanel.isOpen,
    openJei,
    closeJei,
    toggleJei,
    isJeiOpen: () => jeiPanel?.isOpen ?? false,
    /** 数据表注册后重建倒排索引；未创建则不创建（保持懒建语义） */
    rebuildJeiIndex: () => jeiPanel?.rebuildIndex(),
    buzz,
  };
}
