# 硬规则：插件与存档

> 索引：[PROJECT-EXPERIENCE.md](../PROJECT-EXPERIENCE.md) · 基线命令单表：[AGENTS.md](../../AGENTS.md#1-常用命令)

## 输入状态机

暂停 / 死亡 / 返回标题时调用 `input.reset()`；keyup 必须无条件处理，否则禁用期间的松键会
永久留在 `keys` 里。

## 插件生命周期

`PluginService` 用 `pending` Promise 复用并发 enable，用 epoch 识别「setup 期间被 disable」；
`EventChannel.waitFor` 也必须走通道作用域，dispose 时一起清理；`disable` 会级联停用下游依赖
（依赖方先 teardown）。

## 权限是护栏不是沙箱

写入口集中登记在 `PluginService.ts` 的 `WRITE_CAPABILITIES` 表
（world/player/save/api/blocks/time/settings/plugins），新增能力必须同步加拦截；
`api:emit` 要同时盖住 `ctx.events.emit` 与 `api.events.scope` 子通道；manifest 存 / 取都要
防御性拷贝。`ctx.services` / `ctx.api.engine` 仍是受信内部对象；不要把不可信代码当作沙箱。

## 存档竞态

保存是异步的；用 `dirtyVersion + saveSeq` 保证旧保存回调不会清掉新编辑。

## 内容注册时机：mod 必须早于熔炉降级

组装根 `src/main.ts` 的启动顺序是：`plugins.registerBuiltin` + `plugins.enable`
→ `world.commitStagedEdits()` → `smelting.restore()` → `smelting.degradeUnknownSlots()`。
**只有 builtin 插件在这条链上、且在降级之前完成 `setup`**；运行期经
`CraftAPI.plugins.enable` 启用的 mod 必然晚于 `degradeUnknownSlots`，它的配方 / 熔炼材料
会被判成未知并清空槽位，再被自动保存固化（丢档）。

因此：**mod 的内容注册（配方 / 熔炼 / 燃料 / 食物 / 可燃表）必须发生在
`degradeUnknownSlots` 之前**。构建期合入的 mod 要走 builtin 的同一条启动注册路径
（`registerBuiltin` + 在 `commitStagedEdits` 之前 `enable`），不能依赖运行期 enable；
若将来需要运行期加载 mod，必须把降级整体后移到「所有 mod 注册完成」之后，
而不是给降级加白名单。回归见 `test/content-registries.test.ts` 的降级三例。
