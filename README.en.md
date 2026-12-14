<div align="center">

# 北冥引擎 · Beiming Engine

[简体中文](README.md) · English

**Code is the film.**

Three deterministic render routes that run in this repository (a fourth route keeps its manual and template only), a multi-view texture painting and DCC sync toolchain, a deterministic audio stack, 131 watchable films, and a unified MCP command hub.

Geometry, lighting, ink lines, cameras, typography and mixing are written as code, and every frame is determined solely by its frame number: re-renderable, traceable and restylable.<br>
Hand-painted plates, pitch artwork, AI-generated imagery or public-domain footage are used only as source assets, with provenance recorded per case in the archive.

<a href="https://cuiyucheng0104-afk.github.io/beiming-engine/"><img src="media/preview.gif" width="100%" alt="Three shots from the Beiming sample: a dusk river city and ferry, a side profile of a sailor wearing glasses, and a seagrass-covered kun swimming overhead. Click to open the showcase site"></a>

<sub>*Beiming* concept sample · 10 s · full version with audio: <a href="https://github.com/cuiyucheng0104-afk/beiming-engine/releases/tag/v1.0">1080p and native 4K</a></sub>

<br>

![three.js](https://img.shields.io/badge/three.js-r170-1d2140?style=flat-square)
![WebGPU / TSL](https://img.shields.io/badge/WebGPU-TSL-1d2140?style=flat-square)
![Rust / WASM](https://img.shields.io/badge/Rust-WASM-1d2140?style=flat-square)
![FFmpeg](https://img.shields.io/badge/FFmpeg-H.264-1d2140?style=flat-square)
![License](https://img.shields.io/badge/code-MIT-1d2140?style=flat-square)

Watch films → [**Showcase site**](https://cuiyucheng0104-afk.github.io/beiming-engine/) · Browse cases & rights → [Casebook](cases/INDEX.md) · Pick a route → [Four routes](routes/README.md) · Guide for agents → [AGENTS.md](AGENTS.md) · [Downloads](https://github.com/cuiyucheng0104-afk/beiming-engine/releases/tag/casebook-2026.11) · [Docs map](docs/README.md)

</div>

---

## Latest Pure-Native 3D Sample: *PROVOKE: 9,000 RPM* (60 s · Native 4K)

<a href="https://github.com/cuiyucheng0104-afk/beiming-engine/releases/tag/gt3rs-v6-2026.12"><img src="site/data/posters/gt3rs-provoke-v6.jpg" width="100%" alt="Finale frame of the PROVOKE: 9,000 RPM v6 pure-native 3D sample: heavy braking on a rain-slick overpass under a natively rendered BEIMING-ENGINE steel gantry. Click to watch and download on GitHub Release"></a>

- **100% Pure-Native WebGL2 3D (1,440/1,440 frames, zero generated video clips)**: Built on Beiming Style · WebGL Cel-Shading with 4-layer `MaterialID (0-9)` decoupling, Darkroom 2.0 Fresnel clearcoat and wet dual-roughness shaders, Blender 5.2.3 camera-arm and A-pillar pass-through rigs, global `>= 4x` to `24x` offline physical subframe motion blur, and a 48 kHz real-car exhaust mix.
- **Watch and download**: [Watch on showcase site](https://cuiyucheng0104-afk.github.io/beiming-engine/#works-webgl-3d) · [GitHub Release (1080p preview & native 4K 10-bit master)](https://github.com/cuiyucheng0104-afk/beiming-engine/releases/tag/gt3rs-v6-2026.12) · [Case study & specs](docs/cases/gt3rs-provoke-v6/README.md) · [0 to 1 workflow guide](docs/cases/gt3rs-provoke-v6/WORKFLOW.md)

## Repository Overview: 5 Core Pillars & How They Connect

| Pillar | What Ships Today | Key Paths & Entrypoints |
|---|---|---|
| **1. Deterministic Code-Animation & Four Routes** | Routes A, C and D render in this repository. The manual and template for route B (Beiming Native Edition, BNE) stay as content, while its native runtime and render entry have moved out of this repository and are maintained with the new kernel. Also nine picture-engine layers and a Node and Dawn offscreen WebGPU/TSL host (D12) | [routes/](routes/README.md), [engine/](engine/render/README.md), [docs/offscreen/](docs/offscreen/README.md) |
| **2. Mesh Conditioning** | `engine/form/` mesh repair, retopo, BVH, SDF/AO, UV, physics audit and transactional edits. The procedural 3D modeling kernel `beiming-forma-3d` (`packages/forma`) has moved out of this repository and is maintained with the new kernel | [`engine/form/`](engine/form) |
| **3. Multi-View Texture Painting, PBR/KTX2 & DCC Sync** | Resumable local multi-view projection painting (procedural fallback or loopback-only ComfyUI at `127.0.0.1:8188`), outputting `atlas.png`, `provenance.json` and `projection.json` QA records; experimental dry-run-first DCC sync packages exporting Blender and Unreal import scripts | [`tools/paint/cli.mjs`](tools/paint/cli.mjs), [tools/dcc/](tools/dcc/README.md), `npm run paint`, `npm run dcc:sync` |
| **4. Deterministic Audio, Foley, Voice & SFX Routing** | Unified `resolve_sfx.py` sound router with `audio.lock.json` hash locking (local BYO, parametric `.bne`, CC0 and procedural fallback), 96-band ERB synthesis, local GPU sound foundry, voice/subtitles/lipsync (`dialogue.json`), loudness QA and frame-accurate cuecheck | [`engine/audio/resolve_sfx.py`](engine/audio/resolve_sfx.py), [voice & subtitles](engine/audio/voice/README.md), `npm run audio:qa` |
| **5. Automated QA Gates, Baselines & Agent Control Plane** | Unified film orchestration and delivery QA (`tools/film/`, `tools/qa/`), golden pixel baselines, 131 showcase films and 96 restorable archives; the 254 content cards in `beiming/cards/` (the contract-driven production system and the technique cards have moved out of this repository and are maintained with the new kernel) | [`beiming/cards/`](beiming/cards/README.md), [QA gates](docs/quality/QA-GATE.md) |

**How they connect end to end**: prepare a watertight `.glb` prop → run `npm run film -- paint-plan` / `paint-approve` / `paint-act` (or `npm run paint`) to project multi-view textures and check `npm run qa -- projection` → optionally export to Blender/Unreal via `npm run dcc:sync`, or place the asset in `films/<name>/` to render and mix with `npm run film -- build` and `engine/audio/`.

## Capability Boundaries & Prerequisites

| Area | Available Today | Explicit Boundaries & Prerequisites |
|---|---|---|
| **Runtime & Hosting** | Everything runs deterministically on your own workstation or self-hosted CI; local loopback preview via `npm run serve` | No hosted cloud service, and not an interactive 60fps desktop NLE or drag-and-drop 3D sculpting GUI |
| **Routes & Contract Production** | Routes A, C and D (`routes/` + `engine/` + `tools/film/`) render in this repository | The route B runtime and render entry are not in this repository: `npm run new -- b` and `npm run film` on a route B film stop with an explanation and exit code 3. The contract-driven production system and procedural 3D modeling are likewise maintained with the new kernel |
| **Render Backends & Hardware** | Routes A and C need only Node 22+, FFmpeg 7+ and the pinned headless browser (optional Node + Dawn offscreen WebGPU) | The route B native runtime is not in this repository; route D requires an external MIT runtime via `BEIMING_PT_BIN` (ThreeRT); the Blender frame source and `dcc:sync --live blender` require pinned Blender 5.2.3 (D15) |
| **AI Painting, Audio & Review** | `tools/paint` supports procedural mode or loopback-only local ComfyUI at `127.0.0.1:8188` (prompts never leave loopback) | Paid cloud painting requires human verbatim approval via `film paint-approve` (deliberately excluded from agent MCP tools); `audio:foundry` needs at least 18 GiB free VRAM; L5 visual review honestly reports `not-run` when no vision model is configured |
| **Creative Gates & Rights** | Enforces three separate statuses (rendered / QA passed / user accepted) and automated machine QA | D08 creative review gates (look, animatic, final) require human approval; archived internal-clearance assets must not be reused in new works or external materials; AI-generated assets require [docs/rights/aigc.md](docs/rights/aigc.md) disclosure |

## The Four Render Routes

| Route | Role | Manual |
|---|---|---|
| **A · Beiming Style · WebGL Cel-Shading** | Deterministic Beiming cel-shading: procedural geometry, three-band toon lighting, screen-space ink outlines, Kuwahara brushwork and plate parallax (optional `--renderer offscreen` WebGPU) | [routes/a-webgl](routes/a-webgl/README.md) |
| **B · Beiming Native Edition (BNE)** | General native rendering ("render anything") that can reuse Beiming assets without requiring the Beiming look; written as a TSX composition and rendered frame by frame by a native GPU runtime. The runtime and render entry are not in this repository; the manual and template stay here | [routes/b-native](routes/b-native/README.md) |
| **C · Beiming Code-Animation Styles · 86 Styles** | Method library for page-based code animation plus the C template (including 119 executable craft-style cards); shares the page or offscreen renderer with A rather than adding another GPU backend | [routes/c-style](routes/c-style/README.md) |
| **D · Beiming Ray Tracing · Physical Path Tracing** | Deterministic physically based 3D rendering: global illumination, area-light soft shadows, brushed metal and volumetric effects via an external MIT path-tracing runtime (`BEIMING_PT_BIN`) | [routes/d-pathtrace](routes/d-pathtrace/README.md) |

The single source of truth for route selection is [routes/README.md](routes/README.md), and execution-surface coverage is tracked in [docs/TRACKS.md](docs/TRACKS.md). Each route is verified independently and evidence is never mixed across routes.

## How Reproducibility Is Enforced

- **Frame-number only**: film code never reads wall-clock time and seeds all randomness so any frame can be re-rendered in isolation or across parallel workers; check multi-worker seams with `npm run determinism -- films/my-film --seams --workers 4`.
- **Single film description**: `film.json` is the sole time source, with shots and events in integer frames ([engine/production](engine/production/README.md)).
- **Automated QA**: the build chain verifies frame count, resolution, audio loudness, decode integrity and on-screen text ([criteria](docs/quality/QA-GATE.md)).
- **Pixel baselines**: shared visual changes are diffed pixel-by-pixel against registered references, and intentional shifts require human sign-off ([policy](docs/style-baselines/POLICY.md)).
- **Three creative gates**: under review mode, look keyframes and animatics require approval or valid waiver, and "delivered" is recorded only after the user accepts the final render ([creative review](docs/creative-review/README.md)).

## The Nine Picture-Engine Layers

The shared visual engine for routes A and C is structured into nine layers:

| Layer | Responsibility | Code |
|---|---|---|
| **Form** | Profile lofting, airfoil fins, spine waves, seeded scattering, plus mesh repair, retopo, BVH, SDF/AO, UVs, physics audit and transactional ops | [`engine/form`](engine/form) |
| **Shade** | Three-band cel shading, quantized shadows, rim and under-fill lighting, with optional weathered surface layers | [`engine/shade`](engine/shade) |
| **Stage** | Painted plates placed as 3D planes and domes for natural camera parallax, plus multi-view planning | [`engine/stage`](engine/stage) |
| **Look** | Screen-space ink lines, atmospheric perspective, bloom, grading, Kuwahara brushwork, paper grain and projection QA | [`engine/look`](engine/look) |
| **Paint** | Stroke-by-stroke Canvas 2D characters (paths, variable-width ink, wash) and multi-view atlas projection/consolidation | [`engine/paint`](engine/paint) |
| **Overlay** | Display layer and brush-stroke titles, composited last and always crisp | [`engine/overlay`](engine/overlay) |
| **Core** | Layered animation clocks, deterministic math and seeded RNG utilities | [`engine/core`](engine/core) |
| **Audio** | Deterministic sound routing, ERB and `.bne` synthesis, mixing, loudness/cuecheck QA, voice and subtitles | [`engine/audio`](engine/audio) |
| **Render** | Headless browser frame capture, multi-worker parallelism and FFmpeg muxing | [`engine/render`](engine/render) |

Beyond the nine layers, `engine/` also holds [`production`](engine/production/README.md) (film specs and review gates), [`offscreen`](docs/offscreen/README.md) (WebGPU/TSL offscreen host) and [`pathtrace`](routes/d-pathtrace/README.md) (route D render entry).

## Quick Start

Requires Node.js >= 22 (24 recommended, see `.nvmrc`), FFmpeg >= 7 (with libx264) and Python 3.12. Run all commands from the repository root; full platform instructions and environment variables are in [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md).

### 1. First-Time Setup & Make a New Film

```sh
npm ci
npm run setup                                    # install dependencies, pinned headless browser and local Python 3.12 .venv
npm run capabilities                             # instant offline report of local capabilities, boundaries and MCP entrypoints (add -- --json for machine output)
npm run env:doctor -- --route a                  # read-only environment check; exits 3 with exact fix commands if missing deps
npm run new -- a my-film --title 晨渡            # scaffold films/my-film/ from a route template (same for c, d; route B is covered below)
npm run fonts:fetch                              # route A first time only: fetch pinned OFL fonts (not committed to git)
npm run fonts:subset -- films/my-film            # route A only: subset fonts for the exact text in film.json
npm run film -- build films/my-film              # working render into films/my-film/out/<run-id>/
```

Pass `--final` for a full-quality render with automated QA; see [tools/film/README.md](tools/film/README.md) for every subcommand. The route B runtime is not in this repository, so `npm run new -- b` and `npm run film` on a route B film stop with an explanation and exit code 3. Any page satisfying these 4 minimal hooks can be rendered frame by frame (full spec in [engine/render/README.md](engine/render/README.md)):

```js
window.DUR = 10;                 // duration in seconds
window.render = t => { … };      // draw frame at time t deterministically
window.READY = true;             // textures, fonts and shaders are ready
window.TEXTS = t => [ … ];       // optional: on-screen text at time t for QA
```

### 2. Multi-View Painting & DCC Sync

```sh
npm run paint -- --help                          # inspect local multi-view projection painting options
npm run film -- paint-plan --help                # inspect film paint planning, approval and background run commands
npm run dcc:sync -- --help                       # inspect Blender / Unreal sync-package export options
```

### 3. Agent Integration: Unified MCP Hub

MCP clients should connect to the unified command hub `node tools/mcp/hub.mjs` (local-only, zero cloud hosting):

| MCP Server | Launch Command | Scope & Safety Boundary |
|---|---|---|
| **`beiming`** (unified hub) | `node tools/mcp/hub.mjs` | Exposes 6 tools: `beiming_capabilities` plus 5 `film_*` (strictly excluding `paint-approve`) |
| **`beiming-film`** | `node tools/mcp/server.mjs` | 5 film/paint background job tools (`film_job_status`, `film_job_cancel`, `film_paint_plan`, `film_paint_act`, `film_paint_status`); deliberately excludes `paint-approve` so only humans approve spend |

The contract-driven film API (23 verbs) and the procedural 3D modeling tools (`forma-mcp`) have moved out of this repository and are maintained with the new kernel. Example startup:

```sh
node tools/mcp/hub.mjs --help                    # inspect unified MCP hub options (spawns no child processes)
node tools/mcp/hub.mjs                           # start the unified stdio MCP hub (6 tools)
node tools/mcp/server.mjs --help                 # inspect the beiming-film 5-tool stdio MCP server
```

### 4. Rebuild *Beiming*, Preview Locally & Restore Archived Cases

```sh
npm run beiming:build                                      # build the 10 s 1920x1040 sample out/beiming.mp4
npm run beiming:build -- --4k                              # build the 3840x2080 working render out/beiming_4k.mp4
npm run serve                                              # http://127.0.0.1:8080/ preview for Beiming and ?test= lab pages
npm run site:build                                         # build the showcase site into out/site/
npm run site:serve                                         # http://127.0.0.1:8090/ browse the showcase site locally
npm run cases:list                                         # list all 96 archive records and rights statuses
npm run cases:check                                        # verify archive source hashes, asset refs and catalog
npm run cases:restore -- style-02-watercolor --source-only # restore source only into out/casebook/; add --download for assets
```

The *Beiming* sample lives in [films/beiming-10s](films/beiming-10s/README.md), and offline showcase playback is covered in [site/CONTRACT.md](site/CONTRACT.md). Check out the repo with LF line endings (enforced by `.gitattributes`); Windows notes are in [THIRD-PARTY.md section 5](THIRD-PARTY.md#5-windows-注意).

## Films & Archive

| What | Count | Notes |
|---|---:|---|
| On the showcase site | 131 films | 1 Beiming Style WebGL 3D short (*PROVOKE: 9,000 RPM*, 60 s native 4K), 99 Beiming code-animation style films (including 33 executable craft-style cards and 10 s pure-code films hosted in [styles-33-2026.12](https://github.com/cuiyucheng0104-afk/beiming-engine/releases/tag/styles-33-2026.12)), 7 PowerPoint-based story films, and 24 launch-event animations (WONDER project cases, finished films only), all with previews |
| In the repository archive | 96 records | 95 creative and experimental projects plus 1 shared resource pack; includes look experiments and technical previews, not 96 formal works. All 73 films in the first two site groups are in the archive |

The *Beiming* sample registers only 13 image plates (12 loaded in the film, AI-generated then cleaned by hand; provenance in [assets/plates/plates.json](assets/plates/plates.json); paper grain marked undocumented) and a code-arranged CC0 sample score ([audio/CREDITS](audio/CREDITS)); all 3D forms, ink lines, lighting, display overlays and sound effects are generated by code. 4K measurements and upscaling notes are in [docs/渲染与4K.md](docs/渲染与4K.md).

## Repository Map

```text
routes/     the four routes: overview, routes.json registry, four manuals and templates, directing craft
films/      film workspaces generated by npm run new (films/<name>/out/ is not committed)
engine/     nine picture-engine layers + production / offscreen / pathtrace / audio
beiming/    content cards: cards/ (254 cards) and the few files they need; the contract-driven production system has moved out of this repository
tools/      capability report capabilities.mjs, unified MCP hub mcp/hub.mjs, orchestration film/, multi-view painting paint/, DCC sync dcc/, QA qa/, repo-check/, compliance/, eval/, env and casebook tools
site/       showcase site source, built into out/site/
cases/      96 archive records: entries/ previews/ source/ vendor/ catalog.json
tests/      contract, governance, rendering and tooling tests
evals/      agent evaluation tasks and results
skills/     bundled agent skills (others live in .claude/skills/)
docs/       documentation hub in docs/README.md and full command list in docs/CLI.md
lab/        module self-test pages (?test=<name>)
src/        compatibility forwarding for legacy Beiming sample module URLs
assets/ audio/ fonts/ media/   painted plates and paper grain, Beiming audio, font subsets and licences, promo media
```

## Maintainer Checks, CI & Releases

All npm scripts are cataloged in [docs/CLI.md](docs/CLI.md), and local CI reproduction plus release steps live in [tests/ci/README.md](tests/ci/README.md). Standard pre-PR checks:

```sh
npm test                                         # run all Node and Python tests (missing prerequisites skip with reason)
npm run check                                    # run full checks (conventions, compliance, casebook, changelog fragments)
npm run check:repo                               # run the repository convention rules only
npm run comp:scan                                # scan for secrets, local paths and licence boundaries
npm run changelog:check                          # validate changelog.d/ fragments (do not edit CHANGELOG.md directly)
```

Every PR runs `.github/workflows/ci.yml` (unit/render tests, repo conventions, GPU-free software smoke renders, Linux/macOS/Windows env self-checks, PowerShell and CJK path checks); pushing a `v*` tag triggers `.github/workflows/release.yml` to draft a GitHub Release.

## Rights & Licences

- The repository's own code is released under [MIT](LICENSE). Third-party code, fonts and audio sample licences are listed item by item in [THIRD-PARTY.md](THIRD-PARTY.md).
- The Beiming Native Edition (BNE) native runtime source and the procedural 3D modeling kernel have moved out of this repository and are maintained with the new kernel; their licence boundaries are recorded historically in [D21](docs/decisions/2026-12-07-b-route-own-runtime.md) and [docs/rights/fsl-boundary.md](docs/rights/fsl-boundary.md).
- Beiming Ray Tracing · Physical Path Tracing calls the third-party open-source path-tracing runtime ThreeRT (meshy-dev/ThreeRT, MIT), whose runtime package is not distributed with this repository.
- Each archived case tracks technical status, user acceptance and rights independently. Internal client and IP assets are not restored by default and must not be reused in new works or external materials ([rights register](docs/rights/register.md)).

## Star History

<a href="https://www.star-history.com/?repos=cuiyucheng0104-afk%2Fbeiming-engine&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=cuiyucheng0104-afk/beiming-engine&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=cuiyucheng0104-afk/beiming-engine&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=cuiyucheng0104-afk/beiming-engine&type=date&legend=top-left" />
 </picture>
</a>
