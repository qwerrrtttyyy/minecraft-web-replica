/**
 * 迁移自 test/light-check.cjs（#54）：断言语义不变，直吃 src TS，无 CJS 快照依赖。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
void __dirname;

describe('light', () => {
  it('全部断言', async () => {
    /**
     * 光照纯逻辑回归（不需要 WebGL / three 运行时）。
     * 运行：npm run test:light
     *
     * 用最小 World/Chunk 替身驱动 LightEngine，验证天空光列、方块光衰减、
     * 跨区块传播以及放置/破坏后的增量回收。
     */
    const assert = await import('node:assert');
    const { LightEngine } = await import('../src/world/light');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');

    const CS = 16;
    // 替身缓冲必须与生产世界同高；旧硬编码 80 会在 WORLD_HEIGHT=256 时越界写入。
    const H = (await import('../src/core/types')).WORLD_HEIGHT;
    const SURFACE = 32;

    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const stone = reg.byNameGet('stone').id;
    const torch = reg.byNameGet('torch').id;
    const lantern = reg.byNameGet('jack_o_lantern').id;

    const chunks = new Map();
    const key = (cx, cz) => `${cx},${cz}`;
    function makeChunk(cx, cz) {
      const data = new Uint8Array(CS * CS * H);
      for (let lz = 0; lz < CS; lz++) {
        for (let lx = 0; lx < CS; lx++) {
          for (let y = 0; y <= SURFACE; y++) data[(y * CS + lz) * CS + lx] = stone;
        }
      }
      const chunk = {
        cx,
        cz,
        data,
        sky: new Uint8Array(CS * CS * H),
        block: new Uint8Array(CS * CS * H),
        generated: true,
        lit: false,
        idx(x, y, z) {
          return (y * CS + z) * CS + x;
        },
        // 与真实 Chunk 同形的存储访问器（LightEngine 只走这层）
        getBlockId(x, y, z) {
          return data[(y * CS + z) * CS + x];
        },
        setBlockId(x, y, z, id) {
          data[(y * CS + z) * CS + x] = id;
        },
        getSkyLight(x, y, z) {
          return this.sky[(y * CS + z) * CS + x];
        },
        setSkyLight(x, y, z, level) {
          this.sky[(y * CS + z) * CS + x] = level;
        },
        getBlockLight(x, y, z) {
          return this.block[(y * CS + z) * CS + x];
        },
        setBlockLight(x, y, z, level) {
          this.block[(y * CS + z) * CS + x] = level;
        },
        // 线性下标热路径（生产 Chunk 同形：索引换算由调用方步进）
        blockIdAt(i) {
          return data[i];
        },
        setSkyLightAt(i, level) {
          this.sky[i] = level;
        },
        setBlockLightAt(i, level) {
          this.block[i] = level;
        },
        get blockCellCount() {
          return data.length;
        },
        // 列内光照计算 / 装载（生产 Chunk 的同一组接口）
        blockColumn() {
          return data;
        },
        loadLight(sky, block, preserve = false) {
          if (!preserve) {
            this.sky.set(sky);
            this.block.set(block);
            return;
          }
          for (let i = 0; i < this.sky.length; i++) {
            if (sky[i] !== 0) this.sky[i] = sky[i];
            if (block[i] !== 0) this.block[i] = block[i];
          }
        },
      };
      chunks.set(key(cx, cz), chunk);
      return chunk;
    }
    const world = {
      registry: reg,
      dirty: new Set(),
      getChunk(cx, cz) {
        return chunks.get(key(cx, cz));
      },
    };
    const light = new LightEngine(world);
    /** initChunk 只跑一个预算；测试里显式把剩余 BFS 排空，再断言最终光照值 */
    const settleLight = () => {
      while (!light.step(2)) {}
      light.flush();
    };

    let passed = 0;
    const ok = (name, cond, extra = '') => {
      assert.ok(cond, `${name} ${extra}`);
      passed++;
      console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    };

    const center = makeChunk(0, 0);
    for (const [cx, cz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ])
      makeChunk(cx, cz);
    for (const chunk of chunks.values()) light.initChunk(chunk);
    settleLight();

    ok('露天列天空光为 15', center.sky[center.idx(8, SURFACE + 1, 8)] === 15);
    ok('地下天空光为 0', center.sky[center.idx(8, 2, 8)] === 0);
    ok('不透明方块自身无天空光', center.sky[center.idx(8, SURFACE, 8)] === 0);

    // 火把：自身 14，向外每格 -1
    const ty = SURFACE + 2;
    center.data[center.idx(8, ty, 8)] = torch;
    light.updateBlock(8, ty, 8, 0, torch);
    ok('火把自身方块光 14', center.block[center.idx(8, ty, 8)] === 14);
    ok('距离 1 衰减为 13', center.block[center.idx(9, ty, 8)] === 13);
    ok('距离 5 衰减为 9', center.block[center.idx(13, ty, 8)] === 9);

    center.data[center.idx(8, ty, 8)] = 0;
    light.updateBlock(8, ty, 8, torch, 0);
    ok('移除火把后光照归零', center.block[center.idx(8, ty, 8)] === 0 && center.block[center.idx(13, ty, 8)] === 0);

    // 跨区块传播
    center.data[center.idx(15, ty, 8)] = torch;
    light.updateBlock(15, ty, 8, 0, torch);
    ok(
      '火光跨区块传播',
      chunks.get(key(1, 0)).block[chunks.get(key(1, 0)).idx(0, ty, 8)] === 13,
      `x16=${chunks.get(key(1, 0)).block[chunks.get(key(1, 0)).idx(0, ty, 8)]}`,
    );
    center.data[center.idx(15, ty, 8)] = 0;
    light.updateBlock(15, ty, 8, torch, 0);
    ok('跨区块移除后归零', chunks.get(key(1, 0)).block[chunks.get(key(1, 0)).idx(0, ty, 8)] === 0);

    // 南瓜灯（不透明光源）：自身 15，邻居 14
    center.data[center.idx(4, ty, 4)] = lantern;
    light.updateBlock(4, ty, 4, 0, lantern);
    ok('南瓜灯自身方块光 15', center.block[center.idx(4, ty, 4)] === 15);
    ok('南瓜灯向邻居发光', center.block[center.idx(5, ty, 4)] === 14);

    // 遮挡：在露天列放一块石头会清掉该格天空光，移除后恢复
    const roofY = SURFACE + 4;
    const before = center.sky[center.idx(2, roofY, 2)];
    center.data[center.idx(2, roofY, 2)] = stone;
    light.updateBlock(2, roofY, 2, 0, stone);
    const covered = center.sky[center.idx(2, roofY, 2)];
    center.data[center.idx(2, roofY, 2)] = 0;
    light.updateBlock(2, roofY, 2, stone, 0);
    const restored = center.sky[center.idx(2, roofY, 2)];
    ok('放石头清掉自身天空光', before === 15 && covered === 0, `${before}→${covered}`);
    ok('移除石头后天空光恢复', restored === 15, `restored=${restored}`);
    ok('光照变化会标记区块脏', world.dirty.size > 0);

    // ---- 遮挡回收：封住天窗后，房间内的天空光必须整体退掉（含跨区块） ----
    // 回归 v1.3.1：旧实现只清「本列」，水平扩散出去的格子保留旧亮度，
    // 表现为封死天窗后房间依旧亮堂；同时列内等亮度梯度（都是 15）也收不掉。
    const roofY2 = SURFACE + 5;
    for (const [cx, cz] of [
      [2, 2],
      [3, 2],
    ])
      makeChunk(cx, cz);
    const at = (gx, gz) => chunks.get(key(gx >> 4, gz >> 4));
    const gsky = (gx, y, gz) => {
      const c = at(gx, gz);
      return c.sky[c.idx(gx & 15, y, gz & 15)];
    };
    /** 模拟 world.setBlock：先落 data，再走增量光照 */
    function gedit(gx, y, gz, v) {
      const c = at(gx, gz);
      const old = c.data[c.idx(gx & 15, y, gz & 15)];
      c.data[c.idx(gx & 15, y, gz & 15)] = v;
      light.updateBlock(gx, y, gz, old, v);
    }
    // 房间：x 44~52（跨 48 处的区块边界）、z 36~38、y SURFACE+1~+4，外壳石，天窗开在 (52,·,37)
    for (let gx = 43; gx <= 53; gx++) {
      for (let gz = 35; gz <= 39; gz++) {
        for (let y = SURFACE; y <= roofY2; y++) {
          const inner = gx >= 44 && gx <= 52 && gz >= 36 && gz <= 38 && y > SURFACE && y < roofY2;
          at(gx, gz).data[at(gx, gz).idx(gx & 15, y, gz & 15)] = inner ? 0 : stone;
        }
      }
    }
    for (let y = roofY2; y < H; y++) at(52, 37).data[at(52, 37).idx(52 & 15, y, 37 & 15)] = 0;
    light.initChunk(chunks.get(key(2, 2)));
    light.initChunk(chunks.get(key(3, 2)));
    settleLight();

    const shaftFloor = gsky(52, SURFACE + 1, 37);
    const roomNear = gsky(48, SURFACE + 1, 37);
    const roomFar = gsky(44, SURFACE + 1, 37);
    ok('天窗井底为露天亮度', shaftFloor === 15, `got=${shaftFloor}`);
    ok('密封房间由天窗点亮（跨区块）', roomNear > 0 && roomFar < roomNear, `near=${roomNear} far=${roomFar}`);

    gedit(52, roofY2, 37, stone);
    let residual = 0;
    for (let gx = 44; gx <= 52; gx++) {
      for (let gz = 36; gz <= 38; gz++) {
        for (let y = SURFACE + 1; y < roofY2; y++) if (gsky(gx, y, gz) > 0) residual++;
      }
    }
    ok('封住天窗后房间内无残留天空光', residual === 0, `残留 ${residual} 格`);
    ok('封住天窗后井底天空光归零', gsky(52, SURFACE + 1, 37) === 0);

    gedit(52, roofY2, 37, 0);
    ok(
      '重新挖开后天窗亮度可恢复（幂等）',
      gsky(52, SURFACE + 1, 37) === shaftFloor &&
        gsky(48, SURFACE + 1, 37) === roomNear &&
        gsky(44, SURFACE + 1, 37) === roomFar,
      `${gsky(52, SURFACE + 1, 37)}/${gsky(48, SURFACE + 1, 37)}/${gsky(44, SURFACE + 1, 37)}`,
    );

    // 半透明介质落进光井：衰减判据要用「列衰减」，空气→树叶 opacity 相同但列衰减 +1
    gedit(52, roofY2 + 1, 37, reg.byNameGet('oak_leaves').id);
    ok('树叶落进光井使井底变暗', gsky(52, SURFACE + 1, 37) === 14, `got=${gsky(52, SURFACE + 1, 37)}`);
    gedit(52, roofY2 + 1, 37, 0);
    ok('取走树叶后井底回到 15', gsky(52, SURFACE + 1, 37) === 15);

    // ---- 分帧预算：initChunk 不得同步排空队列 ----
    // 预算设为 0 时 initChunk 仍会处理一个种子（循环末尾才检查时间），
    // 但必须把剩余工作留给后续 step；这正好回归旧实现 while(!step) 的无界阻塞。
    const slowChunk = makeChunk(4, 2);
    slowChunk.data[slowChunk.idx(4, SURFACE + 2, 4)] = torch;
    const slow = new LightEngine(world, 0);
    slow.initChunk(slowChunk);
    ok('initChunk 后仍有未处理光照队列（未同步排空）', slow.hasPendingWork() === true);
    while (!slow.step(2)) {}
    slow.flush();
    ok('后续 step 可续接并完成光照', slow.hasPendingWork() === false);

    // ---- 新鲜区块的种子扫描上界：高处悬空屋顶下的暗区必须从侧面接光 ----
    // 屋顶 y=60 只覆盖 x>=8，x<8 露天。若种子上界只按「竖向衰减起点」计算，
    // y=50 的明暗交界不会入队，屋顶下会永久保持 0（BFS 没有种子可扩散）。
    const overhang = makeChunk(20, 20);
    for (let ox = 8; ox < CS; ox++) {
      for (let oz = 0; oz < CS; oz++) overhang.data[overhang.idx(ox, 60, oz)] = stone;
    }
    overhang.lit = false;
    overhang.sky.fill(0);
    overhang.block.fill(0);
    light.initChunk(overhang);
    settleLight();
    const overSky = (x, y, z) => overhang.sky[overhang.idx(x, y, z)];
    ok('悬空屋顶上方仍是露天亮度', overSky(8, 61, 8) === 15, `got=${overSky(8, 61, 8)}`);
    ok('屋顶下第一格从侧面接光', overSky(8, 50, 8) === 14, `got=${overSky(8, 50, 8)}`);
    ok('屋顶下最深处按距离衰减', overSky(15, 50, 8) === 7, `got=${overSky(15, 50, 8)}`);

    // ---- 新鲜区块的种子扫描上界：高层边界种子要能照进邻块侧面暗区 ----
    // 先点亮「高崖」：地表在 y=60，x=0..3 / y=50 有一条封闭横洞（只在朝西的区块边界开口）。
    // 后生成「平地」：地表仅 y=32。平地在 y=50 的边界格远高于自身 roof，
    // 仍必须作为边界种子把光送进高崖洞口，否则洞口永久为 0。
    const cliff = makeChunk(21, 21);
    for (let ly = SURFACE + 1; ly <= 60; ly++) {
      for (let lx = 0; lx < CS; lx++) {
        for (let lz = 0; lz < CS; lz++) cliff.data[cliff.idx(lx, ly, lz)] = stone;
      }
    }
    for (let lx = 0; lx < 4; lx++) cliff.data[cliff.idx(lx, 50, 8)] = 0;
    light.initChunk(cliff);
    settleLight();
    ok('高崖封闭横洞初始化后仍是暗的', cliff.sky[cliff.idx(0, 50, 8)] === 0, `got=${cliff.sky[cliff.idx(0, 50, 8)]}`);
    const flat = makeChunk(20, 21);
    light.initChunk(flat);
    settleLight();
    ok('后生成的平地把光送进高崖洞口', cliff.sky[cliff.idx(0, 50, 8)] === 14, `got=${cliff.sky[cliff.idx(0, 50, 8)]}`);
    ok('洞口向内按距离衰减', cliff.sky[cliff.idx(3, 50, 8)] === 11, `got=${cliff.sky[cliff.idx(3, 50, 8)]}`);

    // ---- Worker 预计算路径与主线程路径逐格等价 ----
    // 生成 Worker 把「天空光列 / 列内种子 / 方块光种子」算好后随 genResult 回传，
    // 主线程只做跨块种子与 BFS。这里用同一份地形在远处再建一片区域，中心区块走
    // pre 路径，与上面主线程算完的 center 逐格比对。
    {
      const { initColumnLight, buildLightTables } = await import('../src/world/lightColumn');
      const tables = buildLightTables(reg.all());
      // 纯函数自检：平地没有影子边界；带「开了天窗的屋顶」才会产生列内天空光种子
      const roof = makeChunk(60, 60);
      for (let lx = 0; lx < CS; lx++) {
        for (let lz = 0; lz < CS; lz++) {
          if (lx === 8 && lz === 8) continue; // 天窗
          roof.data[roof.idx(lx, SURFACE + 6, lz)] = stone;
        }
      }
      const probe = initColumnLight(roof.blockColumn(), 60, 60, tables, true);
      ok('屋顶下方产生列内天空光种子', probe.skySeeds.length > 0, `seeds=${probe.skySeeds.length / 4}`);
      ok('屋顶上方仍是露天 15', probe.sky[roof.idx(8, SURFACE + 7, 8)] === 15);
      roof.data[roof.idx(8, SURFACE + 2, 8)] = lantern;
      ok('方块光种子随光源方块产出', initColumnLight(roof.blockColumn(), 60, 60, tables, true).blockSeeds.length > 0);
      // 两块互不接触的原始地形：一片走主线程补算，一片中心区块走 Worker 预计算路径
      const regionMain = [];
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) regionMain.push(makeChunk(80 + dx, 80 + dz));
      const region = [];
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) region.push(makeChunk(40 + dx, 40 + dz));
      const mainCenter = chunks.get(key(80, 80));
      const preCenter = chunks.get(key(40, 40));
      const pre = initColumnLight(preCenter.blockColumn(), 40, 40, tables, true);
      for (const chunk of regionMain) light.initChunk(chunk);
      for (const chunk of region) light.initChunk(chunk, chunk === preCenter ? pre : undefined);
      settleLight();
      let diff = 0;
      for (let i = 0; i < preCenter.sky.length; i++) {
        if (preCenter.sky[i] !== mainCenter.sky[i] || preCenter.block[i] !== mainCenter.block[i]) diff++;
      }
      ok('预计算路径与主线程路径逐格等价', diff === 0, `差异格=${diff}`);
    }

    // 机制守卫（源码级）：区块光与实体光必须乘同一个天气因子。
    // 两侧各取一份天气快照会差一帧（天气切换那一帧「地块暗、实体亮」），
    // 运行时诊断 weather.channels 正是盯这条不变量——这里把它钉在源码上，
    // 避免以后有人把区块光改回 weather.darknessFactor()。
    const sessionSrc = (await import('node:fs')).readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/bootstrap/session.ts'),
      'utf8',
    );
    ok(
      '区块光与实体光乘同一个天气因子',
      sessionSrc.includes('sky.lightBase * sky.weatherFactorUsed'),
      '区块光应乘 sky.weatherFactorUsed，而不是各自取一份天气快照',
    );

    console.log(`PASS 光照回归：${passed} 组断言全部通过`);

    if (typeof failures !== 'undefined' && failures > 0) throw new Error(`${failures} assertions failed`);
  }, 120000);
});
