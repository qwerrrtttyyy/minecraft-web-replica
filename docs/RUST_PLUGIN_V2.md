# Rust 插件 V2（v1.6.3 实验性）

一句定位：**不重写宿主运行时**，在既有插件体系 V2 下用 Rust 产出两种标准 WASM 载体，
验证「多语言通用载体 + 编译层服务注册 + 世界生成扩展」的端到端链路。宿主 TypeScript
运行时、载体适配器、ABI 白名单、实验开关全部复用，改动面收敛在新增文件与组装根接线。

## 1. 设计边界（B 路线）

| 维度         | 决定                                                                                                                                                                              |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 内核归属     | 宿主 TS 运行时不动；Rust 只做插件，不做内核                                                                                                                                       |
| 服务注册     | **限定在编译层**：服务集合由 `native/rust-plugin-v2/services/manifest.json` 静态声明，组装根按清单 provide；运行时不开放动态注册 ABI                                              |
| 工具链       | `rustc --target wasm32-unknown-unknown` + `#[no_mangle] extern "C"`，**不用 wasm-bindgen**（其 `__wbindgen_*` 胶水 import 会破坏 hostABI 白名单，且是 Rust 专有，违背多语言目标） |
| 通用语言 ABI | C ABI 是 Rust / C / Zig / AssemblyScript 的最大公约数，统一走 `hostABI.ts` 白名单                                                                                                 |
| 实验开关     | 复用 `settings.experimental`，不新增选项字段                                                                                                                                      |

## 2. 两个 crate

```
native/rust-plugin-v2/
├── Cargo.toml                  # workspace（calc + host）
├── .cargo/config.toml          # wasm 链接参数：--import-undefined / --export-memory / -zstack-size
├── calc/                       # wasm:module：零 import 纯计算
│   └── src/lib.rs              # mc_hash2 / mc_ore_vein / mc_ore_depth / mc_rust_fingerprint
├── host/                       # wasm:host：白名单宿主导入
│   └── src/lib.rs              # _start / mc_hook / mc_plugin_abi / _dispose
└── services/manifest.json      # 编译层服务注册清单
```

- **calc**（`wasm:module`）：237 字节、0 import、1 页内存。确定性整数哈希与矿脉判定/厚度，
  指纹 `0x52555354`（ASCII "RUST"）。任何能编译到 WASM 的语言按同一组 C ABI 导出即可平替。
- **host**（`wasm:host`）：1105 字节、5 个 `env.*` 导入（全在白名单）、2 页内存。
  `_start` 注册 `worldgen:column` 扩展点；`mc_hook(kind, a, b, c, d)` 的载荷是 **f64**
  （`a=cx, b=cz`），Rust 侧显式转 i32 后按确定性矿脉场写矿石方块（银 178 / 锡 179 / 紫水晶 180）。

### 宿主导入白名单（hostABI.ts）

| 导入                                                        | 权限要求                         |
| ----------------------------------------------------------- | -------------------------------- |
| `mc_log` / `mc_rand` / `mc_ext_register` / `mc_storage_set` | 无（免权限）                     |
| `mc_world_set`                                              | `world:write`（host 插件已声明） |

## 3. 编译层服务注册

`services/manifest.json` 声明服务 `rust-v2:ore-field`（provider `mc-rust-v2-calc`），
四个方法 `hash2` / `oreVein` / `oreDepth` / `fingerprint` 映射到 calc 模块的真实导出。
构建脚本 `scripts/build-rust-plugin-v2.mjs` 校验「清单声明 = 实际导出」，并把清单一并
base64/JSON 内联进 `src/plugins/rustV2/rustV2Binary.ts`（CI 不需要 Rust 工具链）。

组装根 `main.ts` 经 `createRustV2Services(callModule)` 把清单物化为只读服务门面
（方法参数个数/类型运行时校验），按 `TOKENS.RustV2Services` provide 进 `ServiceContainer`；
**运行时无法增改服务集合**。

## 4. 实验开关接线

`settings.experimental`（复用既有选项）经 `syncRustV2(on)` 统一控制整组：

- 开启：`provide` 服务（仅一次，容器禁止重复注册）→ `registerBuiltin` 两个插件 → `enable`；
- 关闭：`unload` 两个插件（扩展点归属随之清理，模块注销）；
- 挂接点：启动内置插件之后（首个区块生成前，保证扩展点及时挂载）、
  `setExperimental`（设置页）、导入/重置。
- 失败容错：启用异常只告警 + 回滚注册，不阻断主程序、不产生 unhandled rejection。

## 5. 已知语义差异（B 路线约束）

生成期 `worldgen:column` emit 窗口内的 `mc_world_set` 会被路由到 `WorldgenColumnPayload.set`（直改列缓冲），**不记存档差分、不标脏、不触发光照增量更新**，与 JS 侧 `payload.set` 语义等价；窗口外的写入仍走普通 `setBlock`（记差分）。`hostABI.ts` 白名单与签名不变。

深度契约已对齐：`calc.mc_ore_depth` 与 `host.ore_depth` 均返回 1..=8。

## 6. 构建与验证

```sh
npm run build:rust-plugin-v2   # cargo 编译 → ABI 校验 → base64 内联（需 Rust 工具链）
npm run rust-v2:check          # 只校验已内联产物（CI 用，无需 Rust）
npm run test:plugin-rust-v2    # 6 项回归：结构 / 计算 / 端到端 / 服务门面 / 门控 / 白名单
```

产物随源码提交，CI 的 `wasm:check` / `rust-v2:check` 做二进制一致性守卫。
测试已登记进 `scripts/test-suites.mjs`（kernel 组）、`package.json` verify 链、
`.github/workflows/verify.yml` 阶段 4，受清单一致性门禁保护。
