/**
 * P6 装饰实体（画 / 展示框 / 盔甲架）运行时冒烟（无头 Chromium + 软件 WebGL）。
 *
 * 只验证「摆放 → 渲染产物 → 存档快照」链路，不做像素级断言：
 * 1. 在玩家前方搭浮空石台 + 石墙，用 debugHooks 直接摆放三件套；
 * 2. 断言两个批量渲染器（画 / 展示框）真的产出几何（visible + drawRange），
 *    盔甲架渲染器场景内 Group 数与仓库一致；
 * 3. 展示框放入物品后四边形数增加（背板 + 物品各一）；
 * 4. collectSave 快照包含三者且条数一致；
 * 5. 全程无 pageerror / console.error。
 *
 * 用法：npm run test:decor-entities（需先 npm run build）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const URL_UNDER_TEST = process.env.MC_URL ?? `file://${path.join(ROOT, 'dist', 'index.html')}`;
const CHROME =
  process.env.CHROME_PATH ??
  ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/local/bin/chromium', '/usr/bin/google-chrome'].find((p) =>
    fs.existsSync(p),
  ) ??
  '/usr/local/bin/chromium';

const HEADLESS = process.env.MC_HEADLESS !== '0';
const GL_ARGS =
  (process.env.MC_GL ?? 'swiftshader') === 'desktop'
    ? ['--enable-unsafe-swiftshader', '--disable-gpu-sandbox', '--use-gl=desktop']
    : ['--enable-unsafe-swiftshader', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=swiftshader'];

const results = [];
let failures = 0;
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond, detail });
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: HEADLESS,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    ...GL_ARGS,
    '--allow-file-access-from-files',
    '--window-size=1280,760',
    '--mute-audio',
  ],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });

  await page.goto(URL_UNDER_TEST, { waitUntil: 'load' });
  await page.waitForFunction('window.__mc !== undefined', { timeout: 60000 });
  await page.evaluate(() => {
    sessionStorage.setItem('mc-ts-new-seed', '2026');
    sessionStorage.setItem('mc-ts-new-mode', 'creative');
  });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction('window.__mc !== undefined', { timeout: 60000 });
  await page.evaluate(() => window.__mc.startGame(false));
  await page.waitForFunction(() => window.__mc?.mode === 'playing', { timeout: 60000 });
  await page.evaluate(() => window.__mc.chunks.setRenderDistance(4));
  await sleep(800);

  // 浮空石台 + 北侧石墙（远离地形起伏 / 水面），墙朝向 -z
  await page.evaluate(() => {
    const mc = window.__mc;
    const p = mc.player.pos;
    const px = Math.floor(p.x);
    const pz = Math.floor(p.z);
    const y0 = Math.floor(p.y) + 6;
    const stone = mc.registry.byNameGet('stone').id;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 3; dz++) mc.world.setBlock(px + dx, y0, pz + dz, stone);
    }
    // 墙：z = pz+2，画与框挂它南面（face=3 → 法线 -z，支撑在 z+1）
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = 1; dy <= 3; dy++) mc.world.setBlock(px + dx, y0 + dy, pz + 2, stone);
    }
    // 画：南墙挂一幅；展示框：同墙另一格挂一个
    const painting = mc.paintings.create();
    mc.paintings.place(painting.id, px - 1, y0 + 1, pz + 1, 3);
    mc.itemFrames.place(px + 1, y0 + 1, pz + 1, 3);
    // 盔甲架：立在台面上
    mc.armorStands.place(px, y0 + 1, pz);
  });

  await page
    .waitForFunction(
      () => {
        const mc = window.__mc;
        return mc.paintingRenderer.mesh.visible && mc.itemFrameRenderer.mesh.visible && mc.armorStandRenderer.count > 0;
      },
      { timeout: 15000 },
    )
    .catch(() => {});

  const probe1 = await page.evaluate(() => {
    const mc = window.__mc;
    const quads = (mesh) => {
      const dr = mesh.geometry?.drawRange;
      return dr && dr.count ? dr.count / 6 : 0;
    };
    return {
      paintingVisible: mc.paintingRenderer.mesh.visible,
      paintingQuads: quads(mc.paintingRenderer.mesh),
      frameVisible: mc.itemFrameRenderer.mesh.visible,
      frameQuads: quads(mc.itemFrameRenderer.mesh),
      standCount: mc.armorStandRenderer.count,
      storeSizes: {
        paintings: mc.paintings.placed().length,
        frames: mc.itemFrames.size,
        stands: mc.armorStands.size,
      },
    };
  });

  console.log(
    `  画 quads=${probe1.paintingQuads} 框 quads=${probe1.frameQuads} 架 count=${probe1.standCount}，仓库 ${JSON.stringify(probe1.storeSizes)}`,
  );

  ok(
    '画已挂墙并渲染（visible + ≥1 quad）',
    probe1.paintingVisible && probe1.paintingQuads >= 1,
    `${probe1.paintingQuads}`,
  );
  ok('展示框已挂墙并渲染背板', probe1.frameVisible && probe1.frameQuads >= 1, `${probe1.frameQuads}`);
  ok('盔甲架已落地并进入场景', probe1.standCount === 1 && probe1.storeSizes.stands === 1, `count=${probe1.standCount}`);
  ok(
    '仓库条数与场景一致（画 / 框 / 架）',
    probe1.storeSizes.paintings === 1 && probe1.storeSizes.frames === 1,
    JSON.stringify(probe1.storeSizes),
  );

  // 展示框放入物品 → 四边形数 +1（背板之外多一片物品）
  await page.evaluate(() => {
    const mc = window.__mc;
    const key = [...mc.itemFrames.all()][0]?.key;
    if (key) mc.itemFrames.setItem(key, 'i:stick');
  });
  await page
    .waitForFunction(
      () => {
        const dr = window.__mc.itemFrameRenderer.mesh.geometry?.drawRange;
        return dr && dr.count >= 12;
      },
      { timeout: 10000 },
    )
    .catch(() => {});
  const probe2 = await page.evaluate(() => {
    const dr = window.__mc.itemFrameRenderer.mesh.geometry?.drawRange;
    return { quads: dr && dr.count ? dr.count / 6 : 0 };
  });
  ok('框内放入物品后渲染 quad 数 +1', probe2.quads >= 2, `${probe2.quads}`);

  // 存档快照：三个可选字段都在，且条数与仓库一致
  const probe3 = await page.evaluate(() => {
    const snap = window.__mc.saveSnapshot();
    return {
      hasPaintings: Array.isArray(snap.paintings?.list),
      hasFrames: Array.isArray(snap.itemFrames?.list),
      hasStands: Array.isArray(snap.armorStands?.list),
      counts: {
        paintings: snap.paintings?.list.length ?? -1,
        frames: snap.itemFrames?.list.length ?? -1,
        stands: snap.armorStands?.list.length ?? -1,
      },
      stores: {
        paintings: window.__mc.paintings.placed().length,
        frames: window.__mc.itemFrames.size,
        stands: window.__mc.armorStands.size,
      },
      placed: (snap.paintings?.list ?? []).some((p) => Array.isArray(p.at)),
    };
  });
  ok(
    '存档快照含画 / 框 / 架三字段',
    probe3.hasPaintings && probe3.hasFrames && probe3.hasStands,
    JSON.stringify(probe3.counts),
  );
  ok(
    '快照条数与仓库一致（画含已挂标记）',
    probe3.counts.paintings === probe3.stores.paintings &&
      probe3.counts.frames === probe3.stores.frames &&
      probe3.counts.stands === probe3.stores.stands &&
      probe3.placed,
    JSON.stringify(probe3.counts),
  );

  // P8-A 信标：高空浮台搭 3×3 铜块金字塔 + 顶端信标（避开地形遮挡），激活后出现光柱
  await page.evaluate(() => {
    const mc = window.__mc;
    const p = mc.player.pos;
    const px = Math.floor(p.x);
    const pz = Math.floor(p.z);
    const y = 150; // 远高于地表与树冠，保证头顶无遮挡
    const copper = mc.registry.byNameGet('copper_block').id;
    const beaconId = mc.registry.byNameGet('beacon').id;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) mc.world.setBlock(px + 8 + dx, y, pz + dz, copper);
    }
    mc.world.setBlock(px + 8, y + 1, pz, beaconId);
    // 调试直写不产生事件：显式补发放置事件（与玩家摆放同路径），避免依赖节流轮询的区块顺序
    mc.events.emit('block:place', { x: px + 8, y: y + 1, z: pz, block: beaconId });
  });
  await page
    .waitForFunction(() => window.__mc.beacons.size >= 1 && window.__mc.beaconBeamRenderer.count >= 1, {
      timeout: 15000,
    })
    .catch(() => {});
  const probe4 = await page.evaluate(() => {
    const mc = window.__mc;
    const [first] = mc.beacons.all();
    return {
      size: mc.beacons.size,
      beams: mc.beaconBeamRenderer.count,
      level: first?.level ?? -1,
      active: first?.active ?? false,
    };
  });
  ok(
    '信标被扫描发现且激活（1 层铜块金字塔）',
    probe4.size === 1 && probe4.active && probe4.level === 1,
    JSON.stringify(probe4),
  );
  ok('激活信标渲染出光柱', probe4.beams >= 1, `beams=${probe4.beams}`);

  // P8-B 效果选择：脚边另建一座地面信标（半径内）→ 事件打开面板 → 点击「迅捷 I」→ Esc 关闭后增益真实生效
  const groundPos = await page.evaluate(() => {
    const mc = window.__mc;
    const p = mc.player.pos;
    const cx = Math.floor(p.x) + 6;
    const cz = Math.floor(p.z);
    const y = Math.floor(p.y) - 1;
    const copper = mc.registry.byNameGet('copper_block').id;
    const beaconId = mc.registry.byNameGet('beacon').id;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) mc.world.setBlock(cx + dx, y, cz + dz, copper);
    }
    mc.world.setBlock(cx, y + 1, cz, beaconId);
    mc.events.emit('block:place', { x: cx, y: y + 1, z: cz, block: beaconId });
    return { x: cx, y: y + 1, z: cz };
  });
  await page.waitForFunction(() => window.__mc.beacons.size >= 2, { timeout: 15000 }).catch(() => {});
  await page.evaluate((pos) => {
    const mc = window.__mc;
    mc.events.emit('beacon:open', { x: pos.x, y: pos.y, z: pos.z });
  }, groundPos);
  await page
    .waitForFunction(() => document.querySelector('.beacon-overlay')?.style.display !== 'none', { timeout: 5000 })
    .catch(() => {});
  const panelProbe = await page.evaluate(() => ({
    open: document.querySelector('.beacon-overlay')?.style.display !== 'none',
    sub: document.querySelector('.beacon-sub')?.textContent ?? '',
    effects: [...document.querySelectorAll('.beacon-effect')].map((b) => b.textContent),
    locked: !!document.querySelector('.beacon-locked'),
    note: document.querySelector('.beacon-note')?.textContent ?? '',
  }));
  ok(
    '信标面板打开并显示金字塔 / 半径状态',
    panelProbe.open && panelProbe.sub.includes('金字塔 1/4') && panelProbe.sub.includes('半径 20 格'),
    JSON.stringify(panelProbe),
  );
  ok(
    '第一效果五选一；未满级第二效果锁定并提示',
    panelProbe.effects.slice(0, 5).join(',') === '急迫 I,迅捷 I,抗性 I,跳跃提升 I,力量 I' &&
      panelProbe.locked &&
      panelProbe.note.includes('随存档保存'),
    panelProbe.effects.join(','),
  );

  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.beacon-effect')].find((b) => b.textContent === '迅捷 I');
    btn.click();
  });
  const appliedProbe = await page.evaluate((pos) => {
    const mc = window.__mc;
    const sel = mc.beacons.selectionAt(pos.x, pos.y, pos.z);
    const snap = mc.saveSnapshot();
    return {
      primary: sel.primary,
      secondary: sel.secondary,
      savedCells: snap.beacons?.cells?.length ?? -1,
    };
  }, groundPos);
  ok(
    '点击「迅捷 I」立即写入选择并进入存档快照',
    appliedProbe.primary === 'speed' && appliedProbe.secondary === null && appliedProbe.savedCells >= 1,
    JSON.stringify(appliedProbe),
  );

  await page.keyboard.press('Escape');
  await sleep(600);
  const closedProbe = await page.evaluate(() => ({
    hidden: document.querySelector('.beacon-overlay')?.style.display === 'none',
    hasSpeed: !!window.__mc.player.buffs?.has('speed'),
  }));
  ok(
    'Esc 关闭面板并恢复游戏；范围内玩家获得迅捷',
    closedProbe.hidden && closedProbe.hasSpeed,
    JSON.stringify(closedProbe),
  );

  ok('装饰实体 / 信标链路无 pageerror / console.error', errors.length === 0, errors.slice(0, 3).join(' | '));
} finally {
  await browser.close();
}

console.log(`\n${failures === 0 ? '全部通过' : `${failures} 项失败`}（${results.length} 项断言）`);
process.exit(failures === 0 ? 0 : 1);
