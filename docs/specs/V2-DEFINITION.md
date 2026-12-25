# 正式里程碑 v2 定义（Definition of Done）

> 本文件是推进 `RELEASE` 从 `v1` 到 `v2` 的**唯一验收真源**；配套执行流程见
> `.agents/skills/loop-me/workflows/milestone-readiness.md`（本地）。
> 版本号唯一真源为 `src/core/version.ts`，双轨约定见 `README.md`「版本轨道」与
> [DATA-004](../agent/rules/data-integrity.md#data-004--版本双轨单一来源)。

## 验收口径

正式里程碑 `v2` 达标需同时满足：

1. **版本真源推进**：`RELEASE === 'v2'`，`VERSION` 为正式迭代版（无 `alpha`/`beta`/`rc` 后缀）。
2. **发布沿革完整**：`CHANGELOG.md` 有 `v2` 里程碑条目，本地 `v2` tag 存在且与远端一致。
3. **P3 插件总线与代码 mod 接线收口**：服务容器、帧调度槽、权限与裁剪视图、测试清单全部落地。
4. **机械门禁全绿**：文档/任务/规则/mod/CI 一致性、静态检查、类型检查与依赖审计。
5. **全量验证通过**：由维护者手工执行 `npm run verify`（或 `verify:node` 并注明差异）。

历史计划中未勾选的复选框**不是**进度真源；由只读审计脚本输出漂移审计表，是否回写另行确认。

## 机械判据（脚本唯一可解析源）

下方 JSON 块由 `scripts/milestone-audit.mjs` 读取并逐条核对；新增判据只改这里，不改脚本。

```json
{
  "milestone": "v2",
  "gates": [
    {
      "id": "D1",
      "title": "版本真源推进到正式里程碑",
      "checks": [
        { "type": "version", "field": "RELEASE", "equals": "v2" },
        { "type": "version", "field": "VERSION", "noPrerelease": true }
      ]
    },
    {
      "id": "D2",
      "title": "CHANGELOG 与 v2 标签",
      "checks": [
        { "type": "file-contains", "path": "CHANGELOG.md", "pattern": "## \\[2\\.0\\.0\\]" },
        { "type": "git-tag-matches-remote", "tag": "v2" }
      ]
    },
    {
      "id": "D3",
      "title": "P3 插件总线接线与权限收口",
      "checks": [
        { "type": "file-contains", "path": "src/services/index.ts", "pattern": "TOKENS\\.PluginBus" },
        { "type": "file-contains", "path": "src/bootstrap/frame.ts", "pattern": "plugin-bus" },
        { "type": "file-contains", "path": "src/services/plugins/PluginContext.ts", "pattern": "bus:message" },
        { "type": "file-contains", "path": "scripts/mod-schema.mjs", "pattern": "bus:message" },
        { "type": "file-contains", "path": "src/services/plugins/PluginService.ts", "pattern": "busView|ctx\\.bus" },
        { "type": "file-contains", "path": "scripts/test-suites.mjs", "pattern": "id: 'plugin-bus'" }
      ]
    },
    {
      "id": "D4",
      "title": "机械门禁与依赖审计",
      "checks": [
        { "type": "command", "cmd": "npm run check:version" },
        { "type": "command", "cmd": "npm run check:tasks" },
        { "type": "command", "cmd": "npm run check:docs" },
        { "type": "command", "cmd": "npm run check:rules" },
        { "type": "command", "cmd": "npm run check:mods" },
        { "type": "command", "cmd": "npm run test:ci-suites" },
        { "type": "command", "cmd": "npm run lint" },
        { "type": "command", "cmd": "npm run check" },
        { "type": "command", "cmd": "npm run typecheck" },
        { "type": "command", "cmd": "npm audit" }
      ]
    }
  ],
  "manualGates": [
    "npm run verify",
    "git add -- <核对后的具体路径> && git commit -m \"release(v2): <写清修了什么 / 为什么>\"",
    "git tag -a v2 -m \"正式里程碑 v2\"",
    "git push origin <当前分支> && git push origin v2"
  ]
}
```

## 人工检查点

仅当 D1~D4 全 PASS 且 `npm run verify`（或 `verify:node`）全绿时，维护者确认一次是否发版；
脚本只打印待执行命令块，不执行任何写操作，也不使用 AI。
