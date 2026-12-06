/**
 * 自动生成：Rust 插件 V2 的 base64 内联与编译层服务清单（CI 不需要 Rust 工具链）。
 * 源：native/rust-plugin-v2/{calc,host} + native/rust-plugin-v2/services/manifest.json
 * 由 scripts/build-rust-plugin-v2.mjs 生成，请勿手工编辑。
 */
export const RUST_CALC_BASE64 =
  'AGFzbQEAAAABFANgA39/fwF/YAR/f39/AX9gAAF/AwUEAAABAgUDAQABB0gFBm1lbW9yeQIACG1jX2hhc2gyAAAMbWNfb3JlX2RlcHRoAAELbWNfb3JlX3ZlaW4AAhNtY19ydXN0X2ZpbmdlcnByaW50AAMKegQ7ACABQa3W074CbCAAQZ++/PgBbHMgAkG5893xeWxzIgBBD3YgAHNB65Svr3hsIgBBDXYgAHNB//8BcQshACAAQdq0AXMgAUGlywJzIAIQgICAgABBBHZBB3FBAWoLEQAgACABIAIQgICAgAAgA0gLCABB1KbVkgUL';
export const RUST_HOST_BASE64 =
  'AGFzbQEAAAABOQpgAn9/AGACf38Bf2AEf39/fwF/YAR/f39/AGAAAXxgA39/fwF/YAAAYAV/fHx8fABgAX8AYAABfwJaBQNlbnYGbWNfbG9nAAADZW52D21jX2V4dF9yZWdpc3RlcgABA2VudgxtY193b3JsZF9zZXQAAgNlbnYObWNfc3RvcmFnZV9zZXQAAwNlbnYHbWNfcmFuZAAEAwsKBQYGBwgACQkJBgUDAQACBggBfwFBgIAECwdbBwZtZW1vcnkCAAhfZGlzcG9zZQAGBl9zdGFydAAHB21jX2hvb2sACA1tY19wbHVnaW5fYWJpAAsObWNfc2NyYXRjaF9wdHIADA9tY19zY3JhdGNoX3NpemUADQq1Bgo7ACABQa3W074CbCAAQZ++/PgBbHMgAkG5893xeWxzIgBBD3YgAHNB65Svr3hsIgBBDXYgAHNB//8BcQsYAEEAQX82AqiAhIAAQQBBADYCrKCEgAALJwBBj4CEgABBERCAgICAAEEAQYCAhIAAQQ8QgYCAgAA2AqiAhIAAC4kFAQd/I4CAgIAAQRBrIgUkgICAgAACQCAAQQAoAqiAhIAAIgZHDQAgBkF/TA0AIAH8AiIGIAL8AiIHQeoPEIWAgIAAQb8+Sw0AIAYgB0H7LRCFgICAACEAIAYgB0HIywAQhYCAgAAhCCAGQdq0AXMgB0GlywJzQeoPEIWAgIAAIQlBswFBtAEgBkG0JHMgB0H4rAFzQeoPEIWAgIAAQQNxIgpBAUYbQbIBIAobIQogAEEPcSAGQQR0ciELIAhBD3EgB0EEdHIhCCAJQQR2QQdxQQFqIQAgBiAHQdb3ABCFgICAAEEHcUEYciEGAkADQCAARQ0BIAsgBiAIIAoQgoCAgAAaIABBf2ohACAGQX9qIQYMAAsLQQAhBkEBIQpBAEEAKAKsoISAAEEBaiIANgKsoISAACAFQgA3AwggBUIANwMAAkACQCAARQ0AA0ACQCAADQAgBkEBdiEKIAUgBmohCUEAIQADQAJAIAAgCkcNAAJAIAZBEU8NACAGIQoMBgsgBhCJgICAAAALIABBf3MhCwJAIApFDQAgBSAAaiIILQAAIQcgCCAJIAtqIgstAAA6AAAgCyAHOgAAIABBAWohAAwBCwsgC0EAEIqAgIAAAAsCQCAGQRBGDQAgBSAGaiAAIABBCm4iCkEKbGtBMHI6AAAgBkEBaiEGIAohAAwBCwtBEEEQEIqAgIAAAAsgBUEwOgAAC0EAIQACQANAIAogAEYNASAAQeyfhIAAaiAFIABqLQAAOgAAIABBAWohAAwACwtBoICEgABBBUHsn4SAACAKEIOAgIAACwJAEISAgIAARAAAAAAAAAAAY0UNAEGPgISAAEEREICAgIAACyAFQRBqJICAgIAACwkAEI6AgIAAAAsJABCOgICAAAALBABBAQsIAEGsgISAAAsFAEGAIAsDAAALCzgCAEGAgAQLJXdvcmxkZ2VuOmNvbHVtbnJ1c3QtdjItaG9zdDppbml0dmVpbnMAQaiABAsE/////w==';

/** 编译层服务注册清单：WASM 提供的服务集合在构建期固定，运行时只消费不增改 */
// biome-ignore format: 内联清单保持 JSON 双引号格式，供 --check 用 JSON.parse 与源清单做结构比对
export const RUST_V2_SERVICES = [
  {
    "id": "rust-v2:ore-field",
    "provider": "mc-rust-v2-calc",
    "moduleId": "rust-v2:calc",
    "carrier": "wasm:module",
    "description": "确定性矿脉场计算（Rust → wasm:module，零 import）",
    "methods": [
      {
        "name": "hash2",
        "export": "mc_hash2",
        "args": 3
      },
      {
        "name": "oreVein",
        "export": "mc_ore_vein",
        "args": 4
      },
      {
        "name": "oreDepth",
        "export": "mc_ore_depth",
        "args": 3
      },
      {
        "name": "fingerprint",
        "export": "mc_rust_fingerprint",
        "args": 0
      }
    ]
  }
] as const;

export type RustV2ServiceMethod = (typeof RUST_V2_SERVICES)[number]['methods'][number];
export type RustV2ServiceDecl = (typeof RUST_V2_SERVICES)[number];
