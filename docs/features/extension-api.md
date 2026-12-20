# 特性 · 扩展 API

> 所有接口挂在 window.CraftAPI，控制台即可试玩；旧 22 项能力签名完全不变。

## 扩展 API（为未来预留的接口）

所有接口挂在 `window.CraftAPI`，控制台即可试玩：

```js
// 1. 监听事件
CraftAPI.on('block:break', e => console.log('破坏了', e));

// 2. 注册自定义纹理 + 方块
CraftAPI.registerTile('ruby_ore', (set, rng) => {
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const v = 120 + rng() * 20;
    set(x, y, (v << 16) | (v << 8) | v);           // 石头底
  }
  for (let i = 0; i < 6; i++) set(2 + (rng()*12|0), 2 + (rng()*12|0), 0xe0356a); // 红宝石
});
CraftAPI.registerBlock({
  name: 'ruby_ore', label: '红宝石矿', shape: 'cube',
  solid: true, opaque: true, liquid: false, transparentPass: false,
  lightEmission: 0, hardness: 3, sound: 'stone',
  tiles: { top: 'ruby_ore', bottom: 'ruby_ore', side: 'ruby_ore' },
});
// 新方块立即出现在方块库（E）中

// 3. 注册新实体
CraftAPI.registerEntity({
  id: 'cow', label: '牛', width: 0.9, height: 1.3, speed: 0.9,
  build() { /* 返回 { group: THREE.Group, animate(phase, moving) } */ },
});
CraftAPI.entities.spawn('pig', 5, 40, 5);

// 4. 替换地形生成器（只影响未生成区块）
CraftAPI.setGenerator({ seed: 1, generateChunk(cx, cz, data) {...}, surfaceHeight(x, z) {...} });

// 5. 世界 / 玩家 / 时间脚本
CraftAPI.world.biomeAt(120, -40);    // 群系 id，共 38 个，见 BIOME_PROFILES（含 1.7.0 大陆 3 高地群系）
CraftAPI.world.terrain(120, -40);    // { x, z, height, biome, temperature, humidity, slope }
CraftAPI.world.setBlock(0, 45, 0, CraftAPI.blocks.byNameGet('glowstone').id);
CraftAPI.player.teleport(0, 50, 0);
CraftAPI.player.setFly(true);
CraftAPI.time.set(0.75);            // 日落
CraftAPI.time.setDayLength(120);    // 2 分钟一天
CraftAPI.tnt.ignite(2, 40, 2);

// 6. 替换存档后端（云存档 / IndexedDB）
CraftAPI.save.setProvider({ async load(){...}, async save(d){...}, async clear(){...} });
const data = CraftAPI.save.export();

// 7. 生存模式
CraftAPI.survival.mode();                   // 'survival' | 'creative'（函数）
CraftAPI.survival.setMode('survival');      // 切换模式
CraftAPI.survival.damage(4, '测试');         // 扣血，带无敌帧
CraftAPI.survival.heal(4);
CraftAPI.survival.give('apple', 3);         // 给物品（'apple' / 'porkchop' / 'cobblestone' ...）
CraftAPI.survival.count('apple');
CraftAPI.survival.inventory();              // [{ key, count }]
CraftAPI.survival.respawn();
CraftAPI.player.breakBlock();               // 直接破坏准星方块（走掉落与背包）

// 8. 挂入自定义更新系统
CraftAPI.engine.addSystem({ update(dt, t) { /* 每帧调用 */ } });
```

事件契约位于 `src/services/events/GameEvents.ts`（`src/core/events.ts` 保留兼容再导出）。
除原有玩法事件外，还有 `chunk:unloaded` / `stream:backpressure` / `service:ready` /
`plugin:registered` / `plugin:enabled` / `plugin:disabled` / `plugin:error`，
并支持用 TypeScript 声明合并追加自定义事件类型。

### 插件与事件服务

`CraftAPI` 之上新增两组服务入口（旧 22 项能力签名完全不变）：

```js
// 1) 插件：有 id / 版本 / 依赖 / 权限 / 生命周期，可热插拔
CraftAPI.plugins.register({
  manifest: {
    id: 'demo:mining-log',
    version: '1.0.0',
    permissions: ['api:emit'],
    dependencies: [],
  },
  setup(ctx) {
    // ctx.events 是命名空间通道，停用插件时订阅自动撤销
    ctx.events.on('block:break', (e) => ctx.log('破坏方块', e.block));
    ctx.onDispose(() => ctx.log('已停用'));
    return () => ctx.log('teardown'); // 也可直接返回清理函数
  },
});
await CraftAPI.plugins.enable('demo:mining-log');
CraftAPI.plugins.list(); // [{ manifest, state: 'enabled' }]
CraftAPI.plugins.disable('demo:mining-log');
CraftAPI.plugins.unload('demo:mining-log');

// 2) 事件服务：异步等待 / 全局观测 / 派发统计 / 作用域订阅
await CraftAPI.events.waitFor('chunk:meshed', 3000);
const off = CraftAPI.events.onAny((type, payload) => console.log(type, payload));
CraftAPI.events.stats(); // { emitted, subscribers, channels }
CraftAPI.events.scope('demo:ns'); // 返回 EventChannel，dispose() 一键清理
```

权限白名单 `world:write` / `player:write` / `save:write` / `api:emit` / `blocks:register` /
`recipes:register` / `tuning:register` / `time:write` / `settings:write` / `plugins:manage` /
`ui:panel` / `ui:hud` / `loop:frame`（经 `ctx.services.require(TOKENS.UiCapabilities)`
取用宿主面板 / HUD / 逐帧能力）、`net:transport` / `net:message`（经
`ctx.services.require(TOKENS.NetCapabilities)` 注册传输工厂、注册自定义消息类型并收发）：
未声明的写能力在插件上下文里会被拦截并抛错，读能力默认开放。
`api:emit` 同时约束 `ctx.events.emit` 与 `api.events.scope(...).emit`；
`api.on / off` 与 `api.events.waitFor / onAny` 都归属插件通道，停用时一并清理。
`disable(A)` 会级联停用依赖 A 的下游插件。
内置插件 `core:autosave`、`core:hud-feedback` 就是用同一套契约实现的，见
`src/plugins/builtin/`。完整契约与迁移路径见 [docs/ARCHITECTURE.md](../ARCHITECTURE.md)。

### 已预留的未来方向

- **光照**：天空光 / 方块光已落地（`src/world/light.ts`），平滑光照（逐角点取空气侧 4 格均值）已落地；后续可扩展彩色光源。
- 合成 / 工具耐久 / 护甲 / 更多怪物：生存循环已跑通，可在 `src/player/survival.ts` 与
  `src/world/blocks.ts` 的 `drops` 字段上继续叠加（见 `CraftAPI.survival`）。
- 更多生物群系 / 结构：实现 `IWorldGenerator` 即可整体替换。
- 多人联机：世界读写集中在 `World`，编辑差分天然是同步消息格式（1.7.1-alpha.1
  已落地手工信令联机，见上文「多人联机」）。
- 纹理包：`registerTile` 可运行时重绘图集，注册后自动刷新 Worker 配置。
- **Worker 网格化已落地**（Worker 池 + Greedy）；后续可做跨区块网格缓存或 GPU 侧合并。


## 10. 代码 mod

代码 mod 允许在构建期执行任意 JS 逻辑，注册口见 `scripts/generate-mods.mjs` 与 `src/plugins/generated.ts`。

```js
// mods/demo_code/index.ts
import type { ModCode } from '../../src/plugins/modApi';

export default {
  setup(ctx) {
    ctx.events.on('block:break', (e) => {
      const current = ctx.storage.read('breakCount') ?? 0;
      ctx.storage.write('breakCount', current + 1);
      ctx.log(`block:break #${current + 1}`);
    });

    return () => {
      ctx.off('block:break');
    };
  },
} satisfies ModCode;
```

模块清单 `mods/demo_code/mod.json`：
```json
{
  "id": "demo_code",
  "name": "Demo Code",
  "version": "1.0.0",
  "apiVersion": "^2.1.0",
  "entry": "index.ts",
  "permissions": []
}
```

代码 mod 通过 `npm run generate:mods` 在构建期扫描并生成 `src/plugins/generated.ts`，验证入口见 `test:code-mod` 契约。
``

