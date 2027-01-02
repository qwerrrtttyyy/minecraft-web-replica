/**
 * 生存模式更新（v1.6.14）铁桶三件套与流体体系运行时冒烟（无头 Chromium + 软件 WebGL）。
 *
 * 验证内容（全部走真实游戏实例 window.__mc）：
 * 1. 真实帧调度器 fluids 自动推进：world.setBlock 放水源后无需手动 enqueue 即扩散出 L1..L7 流水、
 *    第 8 格保持空气；移除水源后流水自动干涸；
 * 2. 生存模式下铁桶舀孤立水源 → 手持槽原地变水桶、水源变空气；舀 2×2 无限水源一角 → 原地水源回填保留；
 * 3. 水桶对实心面倒水 → 落点写入水源方块、手持变回铁桶；
 * 4. 铁桶对成年活牛挤奶 → 变奶桶并写入 30 秒冷却（冷却中用第二只空桶挤奶被拦截、不重复产奶）；
 * 5. 满饥饿状态下喝奶奶桶仍可饮用：回复生命 MILK_HEAL、增加暖度、铁桶回到原快捷栏槽位；
 * 6. 全程无 pageerror / console.error。
 *
 * 用法：先 npm run build，再 npm run test:fluid-buckets（浏览器组在 xvfb-run 下整组执行）。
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
    sessionStorage.setItem('mc-ts-new-seed', '1612');
    sessionStorage.setItem('mc-ts-new-mode', 'survival');
  });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction('window.__mc !== undefined', { timeout: 60000 });
  await page.evaluate(() => window.__mc.startGame(false));
  await page.waitForFunction(() => window.__mc?.mode === 'playing', { timeout: 60000 });
  await page.evaluate(() => {
    const mc = window.__mc;
    mc.chunks.setRenderDistance(4);
    mc.survival.mode = 'survival';
  });
  await sleep(1000);

  // 搭一片远离自然水面的高空石台（y0 顶面 y0+1 为可操作层）
  const base = await page.evaluate(() => {
    const mc = window.__mc;
    const stone = mc.registry.byNameGet('stone').id;
    const px = Math.floor(mc.player.pos.x) + 24;
    const pz = Math.floor(mc.player.pos.z) + 24;
    const y0 = 150;
    for (let dx = -16; dx <= 24; dx++) {
      for (let dz = -16; dz <= 24; dz++) {
        mc.world.setBlock(px + dx, y0, pz + dz, stone, false);
      }
    }
    // 把玩家挪到石台中央站稳，避免自由落体干扰瞄准
    mc.player.pos.set(px + 0.5, y0 + 1.01, pz + 0.5);
    mc.player.vel.set(0, 0, 0);
    mc.player.fly = false;
    return { px, pz, y0, waterId: mc.registry.byNameGet('water').id };
  });
  // 流水显式 id = flowWaterId(l)（388 + l - 1），由世界内方块名查找避免硬编码
  const ids = await page.evaluate(() => {
    const mc = window.__mc;
    return {
      water: mc.registry.byNameGet('water').id,
      flows: [1, 2, 3, 4, 5, 6, 7].map((l) => mc.registry.byNameGet(`water_flow_${l}`).id),
    };
  });

  // 1. 流体模拟：放一个孤立水源在石台 (base.px+6, y0+1, base.pz) 上
  await page.evaluate(
    (b, wid) => {
      window.__mc.world.setBlock(b.px + 6, b.y0 + 1, b.pz, wid);
    },
    base,
    ids.water,
  );

  const spreadOk = await page
    .waitForFunction(
      (b, flowIds) => {
        const mc = window.__mc;
        const y = b.y0 + 1;
        for (let l = 1; l <= 7; l++) {
          if (mc.world.getBlock(b.px + 6 + l, y, b.pz) !== flowIds[l - 1]) return false;
        }
        const reg = mc.registry;
        const x8 = mc.world.getBlock(b.px + 6 + 8, y, b.pz);
        return reg.get(x8).liquid === false;
      },
      { timeout: 15000, polling: 150 },
      base,
      ids.flows,
    )
    .then(() => true)
    .catch(() => false);
  ok('真实调度器驱动流水水平扩散至 L1..L7 且第 8 格停止', spreadOk);

  // 舀干 / 挖掉水源后，失去供水的流水应全部干涸
  await page.evaluate((b) => {
    window.__mc.world.setBlock(b.px + 6, b.y0 + 1, b.pz, 0);
  }, base);
  const dryOk = await page
    .waitForFunction(
      (b, flowIds) => {
        const mc = window.__mc;
        const y = b.y0 + 1;
        const waterId = mc.registry.byNameGet('water').id;
        for (let dx = -7; dx <= 14; dx++) {
          for (let dz = -7; dz <= 7; dz++) {
            const id = mc.world.getBlock(b.px + 6 + dx, y, b.pz + dz);
            if (id === waterId || flowIds.includes(id)) return false;
          }
        }
        return true;
      },
      { timeout: 15000, polling: 150 },
      base,
      ids.flows,
    )
    .then(() => true)
    .catch(() => false);
  ok('移除供水后流水全部干涸且队列收敛', dryOk);

  // 2. 铁桶取水（孤立水源变空气）与 2×2 无限水源回填：每次先站近到 2 格内再瞄准，保证在 REACH 内
  const scoopRes = await page.evaluate((b) => {
    const mc = window.__mc;
    const p = mc.player;
    const s = mc.survival;
    const waterId = mc.registry.byNameGet('water').id;
    s.mode = 'survival';
    const selectSlot = (i) => {
      p.hotbar.index = i;
      mc.events.emit('hotbar:select', { index: i, block: 0 });
    };
    const findSlot = (id) => p.hotbar.slots.findIndex((st) => st && st.kind === 'item' && st.id === id);
    const aimBlock = (x, y, z) => {
      p.sneaking = false;
      const ex = p.pos.x,
        ey = p.pos.y + 1.62,
        ez = p.pos.z;
      const vx = x + 0.5 - ex,
        vy = y + 0.5 - ey,
        vz = z + 0.5 - ez;
      p.yaw = Math.atan2(-vx, -vz);
      p.pitch = Math.atan2(vy, Math.hypot(vx, vz));
    };
    const useBucket = () => p.tryBucketUse();
    const y = b.y0 + 1;

    // 孤立水源放在 (b.px+6, y, b.pz+4)
    const iso = [b.px + 6, y, b.pz + 4];
    mc.world.setBlock(iso[0], iso[1], iso[2], waterId);
    s.addItem('bucket', 1);
    const slot0 = findSlot('bucket');
    selectSlot(slot0);
    p.pos.set(iso[0] + 0.5, b.y0 + 1.02, iso[2] + 1.5);
    p.vel.set(0, 0, 0);
    aimBlock(...iso);
    const isoHandled = useBucket();
    const heldAfterIso = p.hotbar.slots[slot0];
    const isoLeftAir = mc.world.getBlock(iso[0], iso[1], iso[2]) === 0;

    // 2×2 无限水源放在远处 (b.px-8..b.px-7, y, b.pz+8..b.pz+9)
    const wx = b.px - 8,
      wz = b.pz + 8;
    for (let dx = 0; dx < 2; dx++) {
      for (let dz = 0; dz < 2; dz++) mc.world.setBlock(wx + dx, y, wz + dz, waterId);
    }
    s.addItem('bucket', 1);
    const slot1 = findSlot('bucket');
    selectSlot(slot1);
    p.pos.set(wx + 0.5, b.y0 + 1.02, wz - 0.6);
    p.vel.set(0, 0, 0);
    aimBlock(wx, y, wz);
    const infHandled = useBucket();
    const heldAfterInf = p.hotbar.slots[slot1];
    const wellKept = mc.world.getBlock(wx, y, wz) === waterId;
    const otherWellKept = mc.world.getBlock(wx + 1, y, wz) === waterId;

    return { slot0, isoHandled, heldAfterIso, isoLeftAir, slot1, infHandled, heldAfterInf, wellKept, otherWellKept };
  }, base);

  ok(
    '生存模式铁桶舀孤立水源：原地变空气、手持槽原地变水桶',
    scoopRes.isoHandled && scoopRes.isoLeftAir && scoopRes.heldAfterIso?.id === 'water_bucket',
    JSON.stringify(scoopRes),
  );
  ok(
    '2×2 无限水源取水：原地水源与相邻水源均保留、铁桶变水桶',
    scoopRes.infHandled && scoopRes.wellKept && scoopRes.otherWellKept && scoopRes.heldAfterInf?.id === 'water_bucket',
  );

  // 3. 水桶倒水到石台顶面外侧空格
  const pourRes = await page.evaluate((b) => {
    const mc = window.__mc;
    const p = mc.player;
    const floorY = b.y0;
    const stone = mc.registry.byNameGet('stone').id;
    const sx = b.px - 12,
      sz = b.pz - 10;
    mc.world.setBlock(sx, floorY, sz, stone, false);
    mc.world.setBlock(sx, floorY + 1, sz, 0);
    mc.world.setBlock(sx, floorY + 2, sz, 0);

    const slot = p.hotbar.slots.findIndex((st) => st && st.kind === 'item' && st.id === 'water_bucket');
    p.hotbar.index = slot;
    mc.events.emit('hotbar:select', { index: slot, block: 0 });
    const beforeWater = mc.survival.countKey('i:water_bucket');
    const beforeEmpty = mc.survival.countKey('i:bucket');
    p.pos.set(sx + 0.5, b.y0 + 1.02, sz + 1.6);
    p.vel.set(0, 0, 0);
    p.sneaking = false;
    const ex = p.pos.x,
      ey = p.pos.y + 1.62,
      ez = p.pos.z;
    const vx = sx + 0.5 - ex,
      vy = floorY + 1 - ey,
      vz = sz + 0.5 - ez;
    p.yaw = Math.atan2(-vx, -vz);
    p.pitch = Math.atan2(vy, Math.hypot(vx, vz));
    const handled = p.tryBucketUse();
    const targetNow = mc.world.getBlock(sx, floorY + 1, sz);
    return {
      handled,
      isWater: targetNow === mc.registry.byNameGet('water').id,
      deltaWater: beforeWater - mc.survival.countKey('i:water_bucket'),
      deltaEmpty: mc.survival.countKey('i:bucket') - beforeEmpty,
    };
  }, base);
  ok(
    '水桶对实心顶面倒水：落点写入水源、消耗 1 水桶返还 1 铁桶',
    pourRes.handled && pourRes.isWater && pourRes.deltaWater === 1 && pourRes.deltaEmpty === 1,
    JSON.stringify(pourRes),
  );

  // 4 + 5. 挤奶、30 秒冷却拦截与喝奶（满饥饿可喝 + 回血暖身 + 返还铁桶）
  const milkRes = await page.evaluate((b) => {
    const mc = window.__mc;
    const p = mc.player;
    const s = mc.survival;
    // 在玩家附近生成一头成年活牛并显式指定准星实体目标（同步执行避免帧循环覆盖）
    const cow = mc.entities.spawn('cow', p.pos.x + 1.8, b.y0 + 1.05, p.pos.z + 0.2);
    const ensureSlot = (itemId) => {
      s.addItem(itemId, 1);
      const i = p.hotbar.slots.findIndex((st) => st && st.kind === 'item' && st.id === itemId);
      p.hotbar.index = i;
      mc.events.emit('hotbar:select', { index: i, block: 0 });
      return i;
    };
    const slot = ensureSlot('bucket');
    p.entityTarget = cow ? { entity: cow, dist: 2 } : null;
    const milked = p.tryBucketUse();
    const afterMilkHeld = p.hotbar.slots[slot]?.id;
    const milkCount1 = s.countKey('i:milk_bucket');

    // 冷却中用另一只空桶再挤同一头牛：应被拦截且不增加奶桶
    s.addItem('bucket', 1);
    const slot2 = p.hotbar.slots.findIndex((st, i) => i !== slot && st && st.kind === 'item' && st.id === 'bucket');
    p.hotbar.index = slot2;
    p.entityTarget = cow ? { entity: cow, dist: 2 } : null;
    const secondTry = p.tryBucketUse();
    const milkCountAfterSecond = s.countKey('i:milk_bucket');

    // 满饥饿喝第一只奶桶：回血 2、暖身 +12
    s.health = 12;
    s.hunger = 20;
    s.warmth = 30;
    p.hotbar.index = slot;
    mc.events.emit('hotbar:select', { index: slot, block: 0 });
    const drank = p.tryBucketUse();
    return {
      spawnedCow: !!cow,
      milked,
      afterMilkHeld,
      secondTry,
      milkCount1,
      milkCountAfterSecond,
      drank,
      healthAfter: s.health,
      warmthAfter: s.warmth,
      hungerAfter: s.hunger,
      slotBucketBack: p.hotbar.slots[slot]?.id,
    };
  }, base);
  ok(
    '对成年牛挤奶得到奶桶并写入冷却',
    milkRes.spawnedCow && milkRes.milked && milkRes.afterMilkHeld === 'milk_bucket' && milkRes.milkCount1 === 1,
    JSON.stringify(milkRes),
  );
  ok('30 秒冷却内重复挤同一头牛被拦截不重复产奶', milkRes.secondTry && milkRes.milkCountAfterSecond === 1);
  ok(
    '满饥饿喝奶奶桶：回血 +2、暖身 +12、手持槽变回铁桶',
    milkRes.drank &&
      milkRes.healthAfter === 14 &&
      milkRes.warmthAfter === 42 &&
      milkRes.hungerAfter === 20 &&
      milkRes.slotBucketBack === 'bucket',
    JSON.stringify(milkRes),
  );

  // 6. 水流推动实体：掉落物在流水中顺流下漂且不出水渠；陆地牛水平速度均值近 0，流水中的牛被持续推向下游
  const river = await page.evaluate((b) => {
    const mc = window.__mc;
    const stone = mc.registry.byNameGet('stone').id;
    const rx = b.px - 4,
      rz = b.pz + 22;
    const y = b.y0 + 1;
    for (let dx = -2; dx <= 16; dx++) {
      mc.world.setBlock(rx + dx, b.y0, rz, stone, false);
      mc.world.setBlock(rx + dx, b.y0, rz - 1, stone, false);
      mc.world.setBlock(rx + dx, b.y0, rz + 1, stone, false);
    }
    mc.world.setBlock(rx, y, rz, mc.registry.byNameGet('water').id);
    return { rx, rz, y };
  }, base);

  const riverReady = await page
    .waitForFunction(
      (r) => {
        const mc = window.__mc;
        const y = r.y;
        const f1 = mc.registry.byNameGet('water_flow_1').id;
        return mc.world.getBlock(r.rx + 1, y, r.rz) === f1;
      },
      { timeout: 15000, polling: 150 },
      river,
    )
    .then(() => true)
    .catch(() => false);
  ok('测试水渠流水建立（L1 就位）', riverReady);

  const dropDrift = await page.evaluate(async (r) => {
    const mc = window.__mc;
    const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
    mc.drops.spawn('stone', 1, r.rx + 1.5, r.y + 0.5, r.rz + 0.5, 't:drift');
    const item = mc.drops.items[mc.drops.items.length - 1];
    const startX = item.pos.x;
    const startZ = item.pos.z;
    const track = [];
    for (let i = 0; i < 8; i++) {
      await sleep(400);
      if (!mc.drops.items.includes(item)) break;
      track.push({
        x: Number(item.pos.x.toFixed(3)),
        y: Number(item.pos.y.toFixed(3)),
        vx: Number(item.vel.x.toFixed(3)),
        onGround: item.onGround,
      });
    }
    const meanVx = track.reduce((sum, t) => sum + t.vx, 0) / Math.max(1, track.length);
    return {
      dx: item.pos.x - startX,
      dz: item.pos.z - startZ,
      meanVx,
      stillExists: mc.drops.items.includes(item),
      n: mc.drops.items.length,
      track,
    };
  }, river);
  // 无头渲染帧率低，模拟时钟慢于墙钟；位移阈值按慢动作折算，水平速度本身即为顺流推动的直接证据
  ok(
    '流水中掉落物被推向下游且未冲出 1 格宽水渠',
    dropDrift.stillExists && dropDrift.dx > 0.15 && dropDrift.meanVx > 0.1 && Math.abs(dropDrift.dz) < 0.6,
    JSON.stringify(dropDrift),
  );

  const cowVel = await page.evaluate(
    async (r, b) => {
      const mc = window.__mc;
      const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
      const inRiver = mc.entities.spawn('cow', r.rx + 2.5, r.y + 0.2, r.rz + 0.5);
      const onLand = mc.entities.spawn('cow', b.px + 8.5, b.y0 + 1.05, b.pz + 0.5);
      if (!inRiver || !onLand) return { ok: false };
      const riverTrack = [];
      let sumRiver = 0,
        sumLand = 0,
        n = 0;
      for (let i = 0; i < 24; i++) {
        await sleep(150);
        if (!mc.entities.entities.includes(inRiver)) break;
        if (!mc.entities.entities.includes(onLand)) break;
        sumRiver += inRiver.vel.x;
        sumLand += onLand.vel.x;
        riverTrack.push(Number(inRiver.vel.x.toFixed(3)));
        n++;
      }
      return { ok: true, riverMean: sumRiver / n, landMean: sumLand / n, samples: n, riverTrack };
    },
    river,
    base,
  );
  ok(
    '流水中的牛平均水平速度显著大于陆地牛（顺流推动生效）',
    cowVel.ok && cowVel.samples >= 12 && cowVel.riverMean > 0.08 && Math.abs(cowVel.landMean) < 0.08,
    JSON.stringify(cowVel),
  );

  ok('全程无 pageerror / console.error', errors.length === 0, errors.slice(0, 5).join(' | '));
} catch (err) {
  failures++;
  console.error('冒烟脚本异常：', err);
} finally {
  await browser.close();
}

console.log(`\n铁桶三件套与流体冒烟：${results.length - failures} / ${results.length} 通过`);
process.exit(failures > 0 ? 1 : 0);
