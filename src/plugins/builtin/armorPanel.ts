import type { EquipSlot } from '../../player/equipment';
import { equipmentDef } from '../../player/equipment';
import type { EquipmentState } from '../../player/equipmentState';

/**
 * 护甲面板与 HUD 护甲条（A2-6 的 UI 件，经 PanelHost 挂载，不触碰 src/ui/**）。
 *
 * 与 multiplayerPanel 同一纪律：本文件只做展示层，甲槽状态全部来自
 * EquipmentState，穿戴 / 卸下 / 背包回退 / 耐久写回一律由 armor.ts 的插件完成。
 * Node 环境（无 document）不会构造本模块的任何实例：插件侧以
 * `typeof document` 判定后才创建，纯逻辑因此在 Node 下可单测。
 */

const h = (tag: string, cls?: string, text?: string): HTMLElement => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};

const SLOTS: { slot: EquipSlot; label: string }[] = [
  { slot: 'head', label: '头盔' },
  { slot: 'chest', label: '胸甲' },
  { slot: 'legs', label: '护腿' },
  { slot: 'feet', label: '靴子' },
];

/** 胸甲轮廓：原版护甲图标的纯色几何近似（24×24），不引入任何外部资产 */
const ARMOR_ICON_PATH = 'M6 5 L10 3 H14 L18 5 L21 8 L19 12 L17 11 V20 H7 V11 L5 12 L3 8 Z';

export interface ArmorPanelOptions {
  readonly equipment: EquipmentState;
  /** 点击某行卸下该槽（旧甲带耐久退回背包，由 armor.ts 处理） */
  readonly onUnequip: (slot: EquipSlot) => void;
}

export interface ArmorPanelHandle {
  readonly root: HTMLElement;
  refresh(): void;
}

export function createArmorPanel(opts: ArmorPanelOptions): ArmorPanelHandle {
  const rows = new Map<EquipSlot, { label: HTMLElement; meta: HTMLElement }>();
  const root = h('div', 'plugin-panel armor-panel');
  root.appendChild(h('div', 'mp-label', '甲槽（点击一行卸下，旧甲带当前耐久退回背包）'));

  for (const { slot, label } of SLOTS) {
    const row = h('div', 'opt-row armor-row');
    row.style.cursor = 'pointer';
    const name = h('span', 'armor-slot-name', label);
    const item = h('span', 'armor-slot-item', '（空）');
    const meta = h('span', 'armor-slot-meta', '');
    row.append(name, item, meta);
    row.addEventListener('click', () => opts.onUnequip(slot));
    root.appendChild(row);
    rows.set(slot, { label: item, meta });
  }

  root.appendChild(
    h(
      'div',
      'cooking-note',
      '护甲只减免攻击 / 爆炸伤害：每点护甲减伤 4%，20 点封顶 80%；受击按伤害口扣每个甲槽的耐久。',
    ),
  );

  const refresh = () => {
    for (const { slot } of SLOTS) {
      const ui = rows.get(slot);
      if (!ui) continue;
      const eq = opts.equipment.slots[slot];
      if (!eq) {
        ui.label.textContent = '（空）';
        ui.meta.textContent = '';
        continue;
      }
      const def = equipmentDef(eq.id);
      ui.label.textContent = def?.label ?? eq.id;
      ui.meta.textContent = `护甲 ${def?.armor ?? 0} 点 · 耐久 ${eq.durability}/${def?.durability ?? eq.durability}`;
    }
  };
  refresh();
  return { root, refresh };
}

/** HUD 护甲条句柄 */
export interface ArmorBarHandle {
  /** 当前护甲点（0~20）；0 点时整条隐藏，未穿甲不占 HUD 位 */
  update(points: number): void;
  /** 插件卸载时从锚点摘除本条 */
  dispose(): void;
}

/**
 * 在 HUD 锚点（above-hotbar-left）内画护甲指示：
 * - 现代主题：0~20 点细条（现状不变）；
 * - 原版主题（.vanilla-ui）：hearts 上方的 10 格胸甲图标，每格 2 点，支持半格。
 * 两种表现共用同一 update(points) 语义，主题切换由 CSS 完成，不改本文件逻辑。
 */
export function createArmorBar(anchor: HTMLElement): ArmorBarHandle {
  const wrap = document.createElement('div');
  wrap.className = 'armor-bar';
  // 尺寸/边距走 CSS 变量：现代主题用内联默认值，.vanilla-ui 主题在样式表里改写，避免 !important
  wrap.style.cssText =
    'display:none;align-items:center;justify-content:center;margin:var(--armor-m,0 0 4px);' +
    'height:var(--armor-h,8px);width:var(--armor-w,100%);';
  const track = document.createElement('div');
  track.className = 'armor-track';
  track.style.cssText =
    'flex:0 0 182px;height:6px;background:rgba(0,0,0,.45);border:2px solid #1a1a1a;' +
    'box-shadow:inset 0 0 0 1px rgba(255,255,255,.15);';
  const trackFill = document.createElement('div');
  trackFill.style.cssText = 'height:100%;background:#dfe6ee;width:0%;transition:width .1s linear;';
  track.appendChild(trackFill);

  const icons = document.createElement('div');
  icons.className = 'armor-icons';
  // 现代主题靠 hidden 收起；.vanilla-ui .armor-icons{display:flex} 覆盖 UA 样式后显示
  icons.hidden = true;
  const iconFills: HTMLElement[] = [];
  for (let i = 0; i < 10; i++) {
    const icon = document.createElement('span');
    icon.className = 'armor-icon';
    icon.innerHTML =
      `<svg class="armor-empty" viewBox="0 0 24 24"><path d="${ARMOR_ICON_PATH}"/></svg>` +
      `<span class="armor-fill"><svg viewBox="0 0 24 24"><path d="${ARMOR_ICON_PATH}"/></svg></span>`;
    icons.appendChild(icon);
    iconFills.push(icon.querySelector('.armor-fill') as HTMLElement);
  }
  wrap.append(track, icons);
  anchor.appendChild(wrap);

  const update = (points: number) => {
    const p = Math.max(0, Math.min(20, points));
    wrap.style.display = p > 0 ? 'flex' : 'none';
    trackFill.style.width = `${(p / 20) * 100}%`;
    for (let i = 0; i < iconFills.length; i++) {
      const ratio = Math.max(0, Math.min(1, (p - 2 * i) / 2));
      iconFills[i].style.width = `${ratio * 100}%`;
    }
  };
  return {
    update,
    dispose() {
      update(0);
      wrap.remove();
    },
  };
}
