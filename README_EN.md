# Minecraft TS — A TypeScript Voxel Engine Replica

> 🤖 **Entirely AI-generated** — all source code, tests and docs were produced by AI coding
> agents; humans only set the direction.
> ⚠️ **WARNING: aggressive development in progress** — APIs, save formats and gameplay may
> change at any time. Not production-ready.
> 📖 Honest disclosure (generation method & quality boundaries) in the Chinese README § 关于本项目.

**[▶ Play online (GitHub Pages)](https://qwerrrtttyyy.github.io/minecraft-web-replica/)** — no install, open and play

[![verify CI](https://github.com/qwerrrtttyyy/minecraft-web-replica/actions/workflows/verify.yml/badge.svg)](https://github.com/qwerrrtttyyy/minecraft-web-replica/actions/workflows/verify.yml)
[![latest tag](https://img.shields.io/github/v/tag/qwerrrtttyyy/minecraft-web-replica?label=version)](https://github.com/qwerrrtttyyy/minecraft-web-replica/tags)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![three.js 0.170](https://img.shields.io/badge/three.js-0.170-049ef4?logo=threedotjs&logoColor=white)](https://threejs.org/)
[![Play Demo](https://img.shields.io/badge/%E2%96%B6%20play-demo%20online-2ea44f)](https://qwerrrtttyyy.github.io/minecraft-web-replica/)

[简体中文](README.md) | **English**

A lightweight, cleanly-architected Minecraft foundation replica for the web. The only runtime
dependency is **three.js** (rendering) — everything else is hand-written: voxel world, chunk
streaming, mesh generation with ambient occlusion, procedural pixel textures, day/night sky,
physics & collision, entity AI, touch support, save system and an extension API.

> Unofficial learning project, not affiliated with Mojang / Microsoft. Every texture is drawn
> pixel-by-pixel in code — **no original game assets are included**.

**▶ Play online (GitHub Pages)**: <https://qwerrrtttyyy.github.io/minecraft-web-replica/>

**v1.6.0-beta.5 “May the Spring Breeze Last” content update** — wind is now a deterministic
environment axis (season/day direction + strength + gust) driving every cross-plane plant;
8 new flowers (primrose / iris / pansy / campanula / cosmos / rapeseed / aster / bee balm,
plugin ids 190–197) with unique pixel textures, traits and ecology rules; a new bee entity
(flying, diurnal, forages and pollinates flowers, drops honeycomb → honey); pollen and petal
particles; per-plant hue variation in the flower shader; bee attraction scores (rare nectar flowers win over nearer ones), flower-field cluster planting in flower forests, a bee–flower feedback loop (pollinated blooms spread to neighbours), wind-slanted rain and snow, and a wind line in the F3 debug panel. Engineering debt from the evaluation
report: atlas expanded to 32×32, incremental tile repaint, docs-consistency and block-id
budget gates, pinned native-preview compiler, removed the second TypeScript 5.6.3 compiler.
See the `1.6.0-beta.5` entry in [CHANGELOG.md](CHANGELOG.md).

**v1.5.1 rendering cleanup (round 2 of the 3D optimisation pass)** — three changes, each run as a
**controlled experiment** (hypothesis / control / flip / verdict, raw data and reproduction steps in
[docs/EXPERIMENTS.md](docs/EXPERIMENTS.md)):

- **Packed vertex layout** — 60 B → **44 B** per vertex (`colors`(3) + `aTileRect`(4) → `aShade`(1) + `aTileOrigin`(2)). Less VRAM and bandwidth, pixel-identical output.
- **Anti-aliasing tiers** — `?aa=off|msaa|ssaa`. MSAA is enabled when the GL context is created; SSAA renders at 1.5× pixel ratio. Off by default.
- **Emissive blocks merged into the opaque channel** — glowstone / jack o'lantern / torches reuse the opaque material with `aTint=2`, and the shader skips lighting and foliage tint for them. Draw calls 64 → 47 and emissive meshes 49 → 0 with **byte-identical geometry buffers and zero pixel difference** across 15,552 samples. `?emerge=0` restores the pre-merge separate emissive channel as a control.

**v1.5.1-alpha.1 integration** — this pre-release also lands the audit fixes and new terrain: four new biomes (badlands / swamp / savanna / cherry grove), 12 new blocks (id 98–109), jump input buffering and hit feedback, plus seven gamerule-style experimental gameplay switches in Settings (random tick speed / daylight cycle / keep inventory / mob spawning / voxel clouds / block gravity / transparent sorting). See the `1.5.1-alpha.1` entry in [CHANGELOG.md](CHANGELOG.md).

## Highlights

- **Voxel engine** — chunk streaming with back-pressure & self-healing, three-channel mesh
  (data / sky light / block light) with Greedy Meshing on a Web Worker pool (~40% fewer quads)
- **Lighting** — sky light + block light, dual-channel BFS propagation (0–15 levels),
  incremental updates, baked into vertex attributes (no extra draw calls).
  Since v1.5.1 light is **per-vertex**: each corner averages the 4 air-side neighbours
  (same model as vanilla), so walls and floors shade continuously instead of staying flat
- **Terrain** — explicit 4-stage pipeline (`columns → ores → trees → decorate`) with
  biome config tables, domain warping, ridge mountains, fading caves, layered ore veins,
  cross-chunk trees
- **Survival & creative modes** — health / hunger / breath / mining hardness / drops /
  inventory / hostile mobs / death & respawn; TNT with fuse & explosion
- **Botany ecosystem** — random-tick plant engine with an intrinsic energy system
  (solar / hydro / fungal metabolism, root sharing, flowering & harvesting)
- **91+ blocks** — all textures procedurally drawn in code (8×8 pixel-art atlas, 256 slots)
- **Mobile friendly** — virtual joystick, dynamic resolution scaling, haptic feedback,
  safe-area adaptation
- **Plugin & event architecture** — service container, hot-pluggable plugins, event error
  isolation, `window.CraftAPI` extension facade
- **Single-file build** — `npm run build` produces one self-contained `dist/index.html`
  (three.js inlined) that runs offline, even from `file://`

## Quick Start

```bash
npm install
npm run dev      # dev server with hot reload
npm run build    # typecheck + build single-file dist/index.html
```

Requires Node.js 20+. The build output is fully self-contained — no network needed at runtime.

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
| Esc               | Pause menu                                      |
| Mobile            | Virtual joystick + buttons                      |

## Testing & Quality

```bash
npm run verify          # full gate, driven by scripts/test-suites.mjs (single source of truth)
npm run verify:list     # print the current 7 groups and their commands
npm run verify:check    # validate the manifest against package.json and test files
npm run verify:node     # skip the browser group
```

CI's 7 stages call `node scripts/run-verify.mjs --group <id>` against the same manifest, so
local and CI always run the identical chain. Results and timings are written to
`test/artifacts/verify-results.json`.

Test suites cover: logic, terrain, lighting, mesher, services, runtime diagnostics,
worker pool, world edits, terrain system, botany, plant energy, survival smoke and
**pixel-level visual regression** (headless Chromium under Xvfb in CI). Runtime
invariants are enforced by a diagnostics group (`CraftAPI.diagnostics.run()`), surfaced on the F3
panel. Rendering changes that are hard to judge by eye are additionally measured as controlled
experiments — see [docs/EXPERIMENTS.md](docs/EXPERIMENTS.md).

## Architecture

```
main.ts → services (ServiceContainer / EventService / PluginService)
        → api (CraftAPI thin facade)
        → world / gfx / player / entity / input / ui / audio / save / diagnostics
```

Strict one-way dependencies; plugins only touch the service container and their plugin
context. Worker side is limited to pure data (`MeshSource` / `MeshSnapshot`) — no `three`
imports across the thread boundary. See `docs/ARCHITECTURE.md` for details.

## Versioning

Dual-track versioning, single source of truth in `src/core/version.ts`:

- **Release** `vN` — milestone releases (git tag `vN`, F3 panel)
- **Version** `X.Y.Z` — rolling iteration (`package.json`, CraftAPI)

Details in the Chinese README § 版本规范. Full history in [CHANGELOG.md](CHANGELOG.md).

## Known Limitations

- Transparent blocks are not distance-sorted yet (fix in review)
- Lighting is quantised per corner (1/15 steps remain between corners); true per-pixel
  interpolation would need a lighting texture instead of vertex attributes
- AABB unstuck has pure-logic regression coverage, but not all edge cases are covered
- ~10 FPS under software rendering (llvmpipe); real GPUs run much faster

## Contributing

Contributions welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) first — it lists the
hard rules (block ids are append-only, never bump version numbers in PRs, worker-side data
purity, …) derived from `docs/PROJECT-EXPERIENCE.md`. This project is a pure-AI experiment
(everything is AI-generated, humans only set direction); fully AI-written contributions are
welcome as long as they follow the hard rules and are clearly labeled (e.g. `Co-authored-by`)
in the commit message or PR description.

- 🐛 [Bug report](../../issues/new?template=bug_report.yml) · [Feature request](../../issues/new?template=feature_request.yml)
- 🔒 Security issues: see [SECURITY.md](SECURITY.md) — do **not** file public issues
- 📜 [Code of Conduct](CODE_OF_CONDUCT.md)

## License

[MIT](LICENSE)

---

_Content generated with AI assistance._
