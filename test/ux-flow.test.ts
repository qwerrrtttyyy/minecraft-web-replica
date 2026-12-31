import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { describe, it, vi } from 'vitest';

/**
 * UX 流程与动效回归
 * ----------------------------------------------------------------------------
 * 覆盖三件事：
 * 1. ScreenDirector 的转场契约（显隐时机、竞态、减少动效降级）；
 * 2. HUD 的屏幕流转（标题 → 创建世界 → 返回）；
 * 3. 新增的流程信息（创建页摘要、加载里程碑、标题屏档案卡）。
 *
 * 纯逻辑优先（TST-002）：全部在 jsdom 内跑，不依赖浏览器实景。
 */

const DOM_KEYS = [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
  'matchMedia',
] as const;

/** 把一个最小 jsdom 挂到 globalThis 上，让 HUD / transitions 能直接用 document */
const withDom = async <T>(fn: (dom: JSDOM) => Promise<T> | T): Promise<T> => {
  const dom = new JSDOM('<!doctype html><html><body><div id="ui"></div></body></html>');
  const previous = Object.fromEntries(DOM_KEYS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const define = (key: string, value: unknown) =>
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  define('window', dom.window);
  define('document', dom.window.document);
  define('navigator', dom.window.navigator);
  define('HTMLElement', dom.window.HTMLElement);
  define('HTMLButtonElement', dom.window.HTMLButtonElement);
  define('HTMLInputElement', dom.window.HTMLInputElement);
  define('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  try {
    return await fn(dom);
  } finally {
    for (const key of DOM_KEYS) {
      const descriptor = previous[key];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    await dom.window.close();
  }
};

/** 伪 WAAPI：记录每次 animate 调用，并让调用方手动决定动画何时「结束」 */
const installFakeAnimate = (dom: JSDOM) => {
  const calls: { keyframes: Keyframe[]; options: KeyframeAnimationOptions | undefined }[] = [];
  const pending: { resolve: () => void }[] = [];
  let cancels = 0;
  const proto = dom.window.HTMLElement.prototype as unknown as { animate?: unknown };
  proto.animate = function animate(this: HTMLElement, keyframes: Keyframe[], options?: KeyframeAnimationOptions) {
    calls.push({ keyframes, options });
    let resolve!: () => void;
    const finished = new Promise<void>((res) => {
      resolve = res;
    });
    pending.push({ resolve });
    return {
      finished,
      cancel() {
        cancels += 1;
      },
      play() {},
      pause() {},
      finish() {},
    };
  };
  return { calls, pending, cancels: () => cancels };
};

/** 结束所有在飞的伪动画并冲刷微任务队列（不是时间断言，只是让 then 链跑完） */
const settle = async (fake: { pending: { resolve: () => void }[] }) => {
  for (const p of fake.pending) p.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('转场编排 · ScreenDirector', () => {
  it('没有 WAAPI 时退化为同步显隐（jsdom / 老浏览器）', async () => {
    await withDom(async (dom) => {
      const { ScreenDirector } = await import('../src/ui/transitions');
      const root = dom.window.document.createElement('div');
      const layer = dom.window.document.createElement('div');
      root.appendChild(layer);
      const director = new ScreenDirector(root as unknown as HTMLElement);

      director.show(layer as unknown as HTMLElement);
      assert.equal(layer.style.display, '');
      director.hide(layer as unknown as HTMLElement);
      assert.equal(layer.style.display, 'none');
    });
  });

  it('退场动画结束前元素仍然可见，退场结束后才真正隐藏', async () => {
    await withDom(async (dom) => {
      const fake = installFakeAnimate(dom);
      const { ScreenDirector } = await import('../src/ui/transitions');
      const root = dom.window.document.createElement('div');
      const layer = dom.window.document.createElement('div');
      root.appendChild(layer);
      const director = new ScreenDirector(root as unknown as HTMLElement);

      director.hide(layer as unknown as HTMLElement);
      // 动画进行中：元素仍占位，与另一层的入场构成交叉转场
      assert.equal(layer.style.display, '');
      await settle(fake);
      assert.equal(layer.style.display, 'none');
    });
  });

  it('快速连点时后到的显示请求不会被先到的退场收尾覆盖', async () => {
    await withDom(async (dom) => {
      const fake = installFakeAnimate(dom);
      const { ScreenDirector } = await import('../src/ui/transitions');
      const root = dom.window.document.createElement('div');
      const layer = dom.window.document.createElement('div');
      root.appendChild(layer);
      const director = new ScreenDirector(root as unknown as HTMLElement);

      director.hide(layer as unknown as HTMLElement);
      director.show(layer as unknown as HTMLElement);
      await settle(fake);
      // 先发起的那次退场收尾不能把后发起的显示状态抹掉
      assert.equal(layer.style.display, '');
    });
  });

  it('动画不结束时靠兜底定时器收尾（后台标签页 / 极低帧率）', async () => {
    vi.useFakeTimers();
    try {
      await withDom(async (dom) => {
        // 伪动画永不 resolve：模拟标签页切到后台、rAF 停摆
        installFakeAnimate(dom);
        const { ScreenDirector } = await import('../src/ui/transitions');
        const root = dom.window.document.createElement('div');
        const layer = dom.window.document.createElement('div');
        root.appendChild(layer);
        const director = new ScreenDirector(root as unknown as HTMLElement);

        director.hide(layer as unknown as HTMLElement);
        assert.equal(layer.style.display, '', '动画未结束时元素仍可见');
        vi.advanceTimersByTime(1500);
        await Promise.resolve();
        assert.equal(layer.style.display, 'none', '兜底定时器必须把层收掉');
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('入场动画时间线停摆时，兜底定时器把层收成可见（不能停在 opacity 0）', async () => {
    vi.useFakeTimers();
    try {
      await withDom(async (dom) => {
        // 伪动画永不 resolve：模拟时间线停摆（后台标签页 / 极低帧率）
        const fake = installFakeAnimate(dom);
        const { ScreenDirector } = await import('../src/ui/transitions');
        const root = dom.window.document.createElement('div');
        const layer = dom.window.document.createElement('div');
        root.appendChild(layer);
        const director = new ScreenDirector(root as unknown as HTMLElement);

        director.show(layer as unknown as HTMLElement);
        assert.equal(fake.cancels(), 0, '动画进行中不该被取消');
        vi.advanceTimersByTime(1500);
        await Promise.resolve();
        // 停在第一帧意味着 opacity 0：面板看不见，却照样挡住点击。
        // 兜底定时器必须把动画收掉，元素回到基础样式（完全可见）。
        assert.equal(fake.cancels(), 1, '时间线停摆时兜底定时器必须收掉入场动画');
        assert.equal(layer.style.display, '', '层必须仍然可见');
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('交叉切换同时退掉旧层、亮起新层', async () => {
    await withDom(async (dom) => {
      const fake = installFakeAnimate(dom);
      const { ScreenDirector } = await import('../src/ui/transitions');
      const root = dom.window.document.createElement('div');
      const from = dom.window.document.createElement('div');
      const to = dom.window.document.createElement('div');
      root.append(from, to);
      const director = new ScreenDirector(root as unknown as HTMLElement);

      director.swap(from as unknown as HTMLElement, to as unknown as HTMLElement);
      assert.equal(to.style.display, '');
      assert.equal(from.style.display, '');
      await settle(fake);
      assert.equal(from.style.display, 'none');
      assert.equal(to.style.display, '');
    });
  });
});

/** 造一个能跑的 HUD：只补 HUD 真正用到的回调，其余按契约占位 */
const buildHud = async (dom: JSDOM, extra: Record<string, unknown> = {}) => {
  const { HUD } = await import('../src/ui/hud');
  const { DEFAULT_OPTIONS } = await import('../src/core/options');
  const noop = () => {};
  const atlas = {
    dataURL: () => 'data:image/png;base64,',
    icon: () => ({ toDataURL: () => '' }),
    itemIcon: () => ({ toDataURL: () => '' }),
  };
  const options = {
    uiRoot: dom.window.document.getElementById('ui')!,
    atlas,
    registry: { get: () => ({}), all: () => [], byNameGet: () => undefined },
    hotbar: { slots: Array(9).fill(null), index: 0 },
    isMobile: false,
    onStart: noop,
    onNewWorld: noop,
    onResume: noop,
    onQuitToTitle: noop,
    onSlot: noop,
    onAssign: noop,
    onSoundToggle: noop,
    onCamera: noop,
    onFly: noop,
    onMenu: noop,
    onRenderDistance: noop,
    onSensitivity: noop,
    onFov: noop,
    onVolume: noop,
    onInvertY: noop,
    onResetOptions: noop,
    onOptionsOpen: noop,
    onOptionsClose: noop,
    getOptions: () => ({ ...DEFAULT_OPTIONS }),
    onQuality: noop,
    onPostFx: noop,
    onDynamicResolution: noop,
    onFrameTarget: noop,
    onGenThreads: noop,
    onParticles: noop,
    onViewBob: noop,
    onAutoJump: noop,
    onTouchSensitivity: noop,
    onDebugOverlay: noop,
    onGreedy: noop,
    onMesherThreads: noop,
    onAutosaveInterval: noop,
    onExperimental: noop,
    onLandscapeMode: noop,
    onRandomTickSpeed: noop,
    onDaylightCycle: noop,
    onKeepInventory: noop,
    onMobSpawning: noop,
    onShowClouds: noop,
    onBlockGravity: noop,
    onFireSpread: noop,
    onWeather: noop,
    onColdWave: noop,
    onVillageContent: noop,
    onHeatWave: noop,
    onDustStorm: noop,
    onSortTransparent: noop,
    onJei: noop,
    onVanillaUI: noop,
    onDensityTerrain: noop,
    onTexturePackImport: noop,
    onExportOptions: () => '{}',
    onCopyOptions: noop,
    onImportOptions: noop,
    onPaletteOpen: noop,
    onPaletteClose: noop,
    craftingHost: {
      size: 3,
      grid: Array(9).fill(null),
      result: null,
      inventory: [],
      craft: noop,
      close: noop,
      onCellClick: noop,
      getMaterials: () => [],
      take: () => false,
      giveBack: noop,
      produce: () => false,
      onCrafted: noop,
    },
    onCraftOpen: noop,
    onCampfireClose: noop,
    onRespawn: noop,
    onModeToggle: noop,
    onExportSave: noop,
    onImportSave: noop,
    getBindings: () => [],
    onRebind: noop,
    onResetBindings: noop,
    isSurvival: () => true,
    getCount: () => 0,
    ...extra,
  };
  return new HUD(options as never);
};

describe('HUD · 屏幕流转', () => {
  it('标题 → 创建世界 → 返回：两层互斥且来源可回溯', async () => {
    await withDom(async (dom) => {
      const hud = await buildHud(dom);
      const doc = dom.window.document;
      const title = doc.querySelector('.title-screen') as HTMLElement;
      const create = doc.querySelector('.create-screen') as HTMLElement;

      hud.showCreateWorld();
      assert.notEqual(create.style.display, 'none', '创建页应可见');
      assert.equal(title.style.display, 'none', '标题层应已退场');
      assert.equal(hud.createOpen, true, '创建页应报告为打开态（Esc 优先级链依赖它）');

      hud.hideCreateWorld();
      assert.equal(create.style.display, 'none', '创建页应已隐藏');
      assert.notEqual(title.style.display, 'none', '返回后标题层应恢复');
      assert.equal(hud.createOpen, false, '关闭后不应再报告为打开态');
    });
  });

  it('暂停菜单进入创建世界：返回时回到游戏而不是标题', async () => {
    await withDom(async (dom) => {
      const hud = await buildHud(dom);
      const doc = dom.window.document;
      const title = doc.querySelector('.title-screen') as HTMLElement;
      const create = doc.querySelector('.create-screen') as HTMLElement;

      // 模拟已进入游戏：标题层收起、游戏 HUD 亮起
      hud.showTitle(false);
      hud.setPlaying(true);
      hud.showCreateWorld();
      assert.notEqual(create.style.display, 'none');

      hud.hideCreateWorld();
      assert.equal(create.style.display, 'none');
      assert.equal(title.style.display, 'none', '游戏内返回不应把标题层亮回来');
    });
  });
});

describe('HUD · 流程信息', () => {
  it('创建页摘要随选择实时更新', async () => {
    await withDom(async (dom) => {
      const hud = await buildHud(dom);
      const doc = dom.window.document;
      hud.showCreateWorld();

      const read = (key: string) =>
        [...doc.querySelectorAll('.create-summary-item')]
          .find((item) => item.querySelector('.create-summary-label')?.textContent === key)
          ?.querySelector('.create-summary-value')?.textContent;

      assert.equal(read('模式'), '生存');
      assert.equal(read('种子'), '随机', '留空种子应显示为随机');

      // 切到超平坦：地形摘要随之变化
      (doc.querySelector('[data-type="flat"]') as HTMLButtonElement).click();
      assert.equal(read('地形'), '平整地皮（固定）');
      assert.equal(read('世界类型'), '超平坦');

      // 填种子：摘要同步
      const seed = doc.querySelector('.create-seed') as HTMLInputElement;
      seed.value = '2026';
      seed.dispatchEvent(new dom.window.Event('input'));
      assert.equal(read('种子'), '2026');
    });
  });

  it('加载页里程碑随进度点亮，小贴士始终有内容', async () => {
    await withDom(async (dom) => {
      const hud = await buildHud(dom);
      const doc = dom.window.document;
      hud.setLoading(0.1, '生成地形…');

      const steps = () => [...doc.querySelectorAll('.loading-step')];
      assert.ok(steps().length >= 4, '里程碑清单应存在');
      assert.equal(steps()[0].classList.contains('done'), true, '越过阈值的第一项应点亮');
      assert.equal(steps()[steps().length - 1].classList.contains('done'), false, '未越过的项不应点亮');

      hud.setLoading(1, '就绪');
      assert.equal(
        steps().every((s) => s.classList.contains('done')),
        true,
        '进度满时应全部点亮',
      );

      const tip = doc.querySelector('.loading-tip') as HTMLElement;
      assert.ok(tip.textContent && tip.textContent.length > 4, '小贴士应有内容');
    });
  });

  it('标题屏档案卡展示存档上下文，无存档时隐藏', async () => {
    await withDom(async (dom) => {
      const doc = dom.window.document;
      let summary: unknown = null;
      const hud = await buildHud(dom, {
        getSaveSummary: () => summary,
      });

      hud.refreshTitleButtons(false);
      const card = doc.querySelector('.save-card') as HTMLElement;
      assert.equal(card.style.display, 'none', '无存档时档案卡应隐藏');

      summary = { mode: 'creative', seed: 2026, playTime: 3 * 3600 + 13 * 60, worldLabel: '经典无限' };
      hud.refreshTitleButtons(true, 'creative');
      assert.notEqual(card.style.display, 'none');
      const text = card.textContent ?? '';
      assert.match(text, /创造/, '档案卡应显示模式');
      assert.match(text, /2026/, '档案卡应显示种子');
      assert.match(text, /3 小时 13 分/, '档案卡应显示游玩时长');
    });
  });
});

describe('覆盖层面板 · 状态与显隐解耦', () => {
  it('逻辑开合状态立即翻转，DOM 显隐等退场动画结束', async () => {
    await withDom(async (dom) => {
      const fake = installFakeAnimate(dom);
      const hud = await buildHud(dom);
      const doc = dom.window.document;
      const menu = doc.querySelector('.menu-overlay') as HTMLElement;

      hud.showMenu(true);
      assert.equal(hud.menuOpen, true);
      assert.notEqual(menu.style.display, 'none');

      hud.showMenu(false);
      assert.equal(hud.menuOpen, false, '关闭后逻辑状态必须立即翻转');
      assert.notEqual(menu.style.display, 'none', '退场动画期间元素仍在屏幕上');

      await settle(fake);
      assert.equal(menu.style.display, 'none', '退场结束后才真正隐藏');
    });
  });

  it('退场期间遮罩让开指针：关掉面板后的第一次点击不会被吃掉', async () => {
    await withDom(async (dom) => {
      const fake = installFakeAnimate(dom);
      const hud = await buildHud(dom);
      const menu = dom.window.document.querySelector('.menu-overlay') as HTMLElement;

      hud.showMenu(true);
      assert.equal(menu.style.pointerEvents, '', '打开时必须能命中指针');

      hud.showMenu(false);
      assert.equal(menu.style.pointerEvents, 'none', '退场中必须让开指针');

      await settle(fake);
      hud.showMenu(true);
      assert.equal(menu.style.pointerEvents, '', '再次打开必须恢复命中');
    });
  });

  it('重复关闭不会打断正在进行的退场（不重播一遍动画）', async () => {
    await withDom(async (dom) => {
      const fake = installFakeAnimate(dom);
      const hud = await buildHud(dom);
      const menu = dom.window.document.querySelector('.menu-overlay') as HTMLElement;

      hud.showMenu(true);
      hud.showMenu(false);
      const calls = fake.calls.length;
      hud.showMenu(false);
      assert.equal(fake.calls.length, calls, '已经在退场中就不该重播');

      await settle(fake);
      assert.equal(menu.style.display, 'none', '退场仍要正常收尾');
    });
  });

  it('设置页关闭时级联收掉导入导出子面板', async () => {
    await withDom(async (dom) => {
      const fake = installFakeAnimate(dom);
      const hud = await buildHud(dom);
      hud.showOptions(true);
      hud.showOptionsIO('export');
      assert.equal(hud.optionsIOOpen, true);

      hud.showOptions(false);
      assert.equal(hud.optionsIOOpen, false, '子面板必须一起收掉，否则会留下关不掉的遮罩');

      await settle(fake);
      const io = dom.window.document.querySelector('.options-io-overlay') as HTMLElement;
      assert.equal(io.style.display, 'none');
    });
  });

  it('合成面板的开关状态同样与 DOM 显隐解耦', async () => {
    await withDom(async (dom) => {
      const fake = installFakeAnimate(dom);
      const hud = await buildHud(dom);
      const root = dom.window.document.querySelector('.crafting-overlay') as HTMLElement;

      hud.showCrafting('工作台');
      assert.equal(hud.craftingOpen, true);

      hud.hideCrafting();
      assert.equal(hud.craftingOpen, false, '关闭后逻辑状态必须立即翻转');
      assert.notEqual(root.style.display, 'none', '退场动画期间元素仍在屏幕上');

      await settle(fake);
      assert.equal(root.style.display, 'none');
    });
  });
});

describe('转场档位 · 全屏层不露边', () => {
  it('全屏层放大入场：缩到 1 以下会在边缘露出下层画面', async () => {
    const { MOTION } = await import('../src/ui/transitions');
    assert.equal(MOTION.screen.scale > 1, true, '全屏层必须从略大处落回原位');
    assert.equal(MOTION.screen.shift, 0, '全屏层做位移同样会在边缘露出下层画面');
  });

  it('覆盖层只做透明度变化：遮罩跟着缩放也会露边', async () => {
    const { MOTION } = await import('../src/ui/transitions');
    assert.equal(MOTION.panel.scale, 1);
    assert.equal(MOTION.panel.shift, 0);
  });
});
