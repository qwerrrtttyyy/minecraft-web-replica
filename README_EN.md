# Minecraft TS — A TypeScript Voxel Engine Replica

<p align="center">
  <img src="docs/assets/showcase.webp" width="720" alt="Gameplay: morning forest → mining → dusk TNT → starry sky">
</p>

<p align="center">
  <b><a href="https://qwerrrtttyyy.github.io/minecraft-web-replica/">▶ Play online</a></b>
  &nbsp;·&nbsp; <a href="#quick-start">Run locally</a>
  &nbsp;·&nbsp; <a href="docs/features/">Feature overview</a>
  &nbsp;·&nbsp; <a href="docs/ARCHITECTURE.md">Architecture</a>
  &nbsp;·&nbsp; <a href="docs/TESTING.md">Testing</a>
  &nbsp;·&nbsp; <a href="docs/README.md">Docs index</a>
  &nbsp;·&nbsp; <a href="README.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/qwerrrtttyyy/minecraft-web-replica/actions/workflows/verify.yml"><img alt="verify CI" src="https://github.com/qwerrrtttyyy/minecraft-web-replica/actions/workflows/verify.yml/badge.svg"></a>
  <a href="https://github.com/qwerrrtttyyy/minecraft-web-replica/tags"><img alt="version" src="https://img.shields.io/github/v/tag/qwerrrtttyyy/minecraft-web-replica?label=version"></a>
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white">
  <img alt="three.js 0.170" src="https://img.shields.io/badge/three.js-0.170-049ef4?logo=threedotjs&logoColor=white">
  <img alt="runtime deps: three.js + qr-creator" src="https://img.shields.io/badge/runtime%20deps-three.js%20%2B%20qr--creator-2ea44f">
  <a href="LICENSE"><img alt="license MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

> 🤖 **Entirely AI-generated** — all source code, tests and docs were produced by AI coding
> agents; humans only set the direction.
> ⚠️ **WARNING: aggressive development in progress** — APIs, save formats and gameplay may
> change at any time. Not production-ready.
> 📖 Honest disclosure (generation method & quality boundaries) in the Chinese README
> § 关于本项目（诚实说明）.

[简体中文](README.md) | **English**

A lightweight, cleanly-architected Minecraft foundation replica for the web. Runtime dependencies are **three.js** (rendering, inlined) and **qr-creator** (dynamic import for room-code QR). Everything else is hand-written: voxel world, chunk
streaming, mesh generation with ambient occlusion, procedural pixel textures, day/night sky,
physics & collision, entity AI, touch support, save system and an extension API.

> Current release: **v1** ｜ Current pre-release: **1.6.14**
> (dual-track versioning — see § Versioning).

> Unofficial learning project, not affiliated with Mojang / Microsoft. Every texture is drawn
> pixel-by-pixel in code — **no original game assets are included**.

## Current capabilities

| Area                | Status                                                                                                                                                                                                                                                      | Details                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| World & terrain     | 45 biomes, underground lava chambers under volcano / wasteland, default / flat worlds, heightfield / 3D density generation, 5-stage pipeline                                                                                                                | [terrain](docs/features/terrain-and-biomes.md)                    |
| Blocks & art        | 436 built-in blocks (max id 479), including lava, magma building blocks, vents and crystals, buckets, tiered water flow, sponge and books, plus bushes and grasses; every texture is procedural                                                             | [blocks](docs/features/blocks-and-art.md)                         |
| Survival & crafting | health / hunger / breath / mining / drops / inventory, enchanting & anvil (incl. enchanted books), shield & blocking, buckets & tiered water flow (sponge, decor wash, entity drift), death gear drops, lava hazards and eruptions, 3×3 crafting + smelting | [survival](docs/features/survival-and-crafting.md)                |
| Lighting            | dual-channel sky + block light (0–15), baked into vertex colour, no extra draw calls                                                                                                                                                                        | [lighting](docs/features/lighting-and-sky.md)                     |
| Ecology             | 28 built-in plants (ids 92~119) + 28 flowers (ids 120~147); 22 plugin plants and 16 rules                                                                                                                                                                   | [ecology](docs/features/ecosystem-and-content.md)                 |
| Entity AI           | perception v2 / memory / A* pathfinding / goal utility / combat, four difficulty tiers                                                                                                                                                                      | [extension API](docs/features/extension-api.md)                   |
| Multiplayer         | multi-guest rooms, host-authoritative sync of edits, positions, entities, player state                                                                                                                                                                      | [multiplayer](docs/features/multiplayer.md)                       |
| Extension           | CraftAPI facade, plugin & event services, WASM carriers                                                                                                                                                                                                     | [extension API](docs/features/extension-api.md)                   |
| Mobile              | frame-budget scheduling, touch controls, on-device benchmark                                                                                                                                                                                                | [experimental & mobile](docs/features/experimental-and-mobile.md) |

> The linked feature chapters are written in Chinese; the README pair is kept in sync.
> Version history lives in [CHANGELOG.md](CHANGELOG.md).

## Quick start

```bash
npm install
npm run dev      # dev server with hot reload
npm run build    # typecheck + build single-file dist/index.html
npm run lint     # Biome quality gate (precedes build / CI)
```

Requires Node.js 22+ (`engines.node >= 22`). The build output is fully self-contained —
three.js is inlined, no network or external asset is needed at runtime, and the single
`dist/index.html` runs straight from `file://`.

## Controls

| Input             | Action                                          |
| ----------------- | ----------------------------------------------- |
| WASD / Arrow keys | Move                                            |
| Space             | Jump / swim up / fly up                         |
| Double-SPACE or F | Toggle flight (Shift to descend, creative only) |
| Shift             | Sneak                                           |
| Ctrl / double-W   | Sprint                                          |
| Left mouse (hold) | Break block (timed by hardness)                 |
| Right mouse       | Place block / eat / harvest flowering plant     |
| Middle mouse      | Pick block                                      |
| Scroll / 1-9      | Switch hotbar slot                              |
| E                 | Block library                                   |
| F5                | Toggle camera view                              |
| F3                | Debug panel (version, diagnostics)              |
| F1                | Hide HUD                                        |
| Esc               | Pause menu                                      |
| Mobile            | Virtual joystick + buttons                      |

Settings (sound, FOV, render distance, sensitivity, particle and view-bob options,
auto-save interval, import/export) live in the pause menu. Rendering is a single fixed
quality: native device DPR (platform-capped) direct output, with no quality tiers,
dynamic resolution or supersampling.

## Testing & quality gates

```bash
npm run verify          # full gate, driven by scripts/test-suites.mjs (single source of truth)
npm run verify:node     # skip the browser group (no-GPU environments)
npm run verify:list     # print the current manifest
npm run verify:check    # validate the manifest against package.json and test files
npm run check:docs      # documentation consistency gate
npm run check:rules     # agent rule-set gate
```

CI's 7 stages call `node scripts/run-verify.mjs --group <id>` against the same manifest, so
local and CI always run the identical chain and require 100% PASS. Test suites cover logic,
terrain, lighting, mesher, services, runtime diagnostics, worker pool, world edits, terrain
system, botany, plant energy, survival smoke, **pixel-level visual regression** (headless
Chromium under Xvfb) and 100+ more groups. Full matrix: [docs/TESTING.md](docs/TESTING.md).

Rendering changes that are hard to judge by eye are additionally measured as controlled
experiments — see [docs/EXPERIMENTS.md](docs/EXPERIMENTS.md).

## Architecture

```
main.ts → services (ServiceContainer / EventService / PluginService)
        → api (CraftAPI thin facade)
        → world / gfx / player / entity / ai / input / ui / audio / save / diagnostics
```

Strict one-way dependencies; plugins only touch the service container and their plugin
context. Worker side is limited to pure data (`MeshSource` / `MeshSnapshot`) — no `three`
imports across the thread boundary. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for details
and [AGENTS.md](AGENTS.md) for the agent-facing rule set (81 rules with stable IDs).

## Optional WebGPU track

The default build always uses WebGL. Only the `WEBGPU=1` experimental build
(`npm run build:webgpu`) inlines `three/webgpu` and the TSL compute kernel;
it is enabled only by an explicit `?renderer=webgpu` with the experiment flag on.
The stage-3 compute-storage direct-render A/B lives in `npm run test:compute:render`
and [BENCHMARKS.md](docs/BENCHMARKS.md). It is a single-chunk lab panel, not the
main render path, and does not replace the generation worker.

## Versioning

Dual-track versioning, single source of truth in `src/core/version.ts`:

- **Release** `vN` — milestone releases (git tag `vN`, F3 panel)
- **Version** `X.Y.Z` — rolling iteration and pre-releases (`package.json`, `CraftAPI`)

`npm run check:version` mechanically verifies that both tracks and the README agree.
Full history in [CHANGELOG.md](CHANGELOG.md).

## Known limitations

- Block ids are 16-bit (`Uint16Array`, max 65535); the real ceiling is the texture atlas
  (64×64 = 4096 tiles, roughly 1365 block types at 3 faces each).
- JS plugins are capability-gated but not sandboxed — true isolation only exists in the WASM
  carriers.
- Lighting is quantised per corner (1/15 steps remain between corners); true per-pixel
  interpolation would need a lighting texture instead of vertex attributes.
- Frame rate under software rendering (llvmpipe) is limited; real GPUs are not profiled.
- Part of the subsystems are covered only by AI-written tests.

## Contributing

Contributions welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) first — it points at the
agent rule set ([docs/agent/rules/](docs/agent/rules/README.md)): block ids are append-only,
PRs never bump version numbers, worker-side data purity, and so on. This project is a pure-AI
experiment (everything is AI-generated, humans only set direction); fully AI-written
contributions are welcome as long as they follow the rules and are clearly labeled
(e.g. `Co-authored-by`) in the commit message or PR description.

- 🐛 [Bug report](../../issues/new?template=bug_report.yml) · [Feature request](../../issues/new?template=feature_request.yml)
- 🔒 Security issues: see [SECURITY.md](SECURITY.md) — do **not** file public issues
- 📜 [Code of Conduct](CODE_OF_CONDUCT.md)

## License

[MIT](LICENSE)

---

_Content generated with AI assistance._
