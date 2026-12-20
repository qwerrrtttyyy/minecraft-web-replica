# 特性 · 生态扩展点

> CraftAPI.botany 是插件专用的生态扩展面，写操作需要 botany:register 权限。

## 生态扩展点与插件

`CraftAPI.botany` 是插件专用的生态扩展面，写操作需要 `botany:register` 权限
（读操作 `listRules()` / `stats()` 始终可用）：

```js
// 注册一株插件植物：先注册纹理 / 方块，再登记特性与规则
CraftAPI.registerTile('my_flower', (set) => {
  /* 逐像素绘制 */
});
CraftAPI.registerBlock({ name: 'my_flower' /* ... */ });
CraftAPI.botany.registerPlant('my_flower', {
  metabolism: 'solar',
  bloom: 80,
  growthCost: 18,
  shareRadius: 2,
  sharePower: 12,
});
CraftAPI.botany.registerRule({
  id: 'me:my-pack:rule',
  owner: 'me:my-pack',
  plants: ['my_flower'],
  priority: 0, // 可选：按 (priority, id) 双键稳定排序，越小越先执行
  tick: (ctx) => {
    // 读环境：ctx.day() / season() / weather() / soil(x,y,z)
    // 写土壤：ctx.enrichSoil(x,y,z,delta)；生长仍走 ctx.grow / boost / write
    return false;
  },
});
CraftAPI.botany.unregisterRules('me:my-pack'); // 停用插件时整体注销
```

`Botany` 只在内置规则全部未命中时按方块 id 兜底分派插件规则，因此扩展不会
改变任何既有生态行为。内置插件 `core:botany-expansion` 就是用这套接口注册了
22 种植物（id 159~164 / 181~184 / 185~188 / 190~197）与 16 条规则（含雨天补能、风传粉、蜜蜂花园演示），并订阅 `chunk:generated` 按群系补种。
控制台可用 `CraftAPI.plugins.disable('core:botany-expansion')` 验证停用后规则立即失效。
