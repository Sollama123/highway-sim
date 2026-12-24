# HIGHWAY // DUSK

A photorealistic, browser-based dusk highway traffic simulator — soft-body-style crash
deformation, raycast-suspension driving physics, 72 instanced AI vehicles, procedural Web
Audio and a glassmorphism HUD. Built with Vite + three.js, zero external engine/audio/UI
libraries.

![chase view](docs/screenshots/chase.jpg)
![hero car, front three-quarter](docs/screenshots/hero-front34.jpg)
![traffic close-up](docs/screenshots/traffic-close.jpg)
![cockpit view](docs/screenshots/cockpit.jpg)

## Assets & architecture

The player drives a real GLB hero car (Khronos **CarConcept**, CC BY 4.0 —
Eric Chadwick / Darmstadt Graphics Group) with separate spinning wheels and
permanent crash dents; the 72 traffic cars are instanced GLB models (Kenney
Car Kit, CC0, plus the Cesium Milk Truck, CC BY 4.0). Environment: Poly Haven
CC0 HDRI + asphalt PBR maps. Full sourcing, verified measurements, rendering
and physics decisions (including the custom-raycast vs Rapier evaluation) are
documented in [`ARCHITECTURE.md`](ARCHITECTURE.md); licence texts ship in
`public/assets/models/licenses/`.

## Run it

```bash
npm install
npm run dev        # → http://127.0.0.1:5173/
```

Production build: `npm run build` (output in `dist/`), preview with `npm run preview`.

The [Sammy import](public/sammy/) includes the Top Frame gallery and all 16
original source archives. The Pages build serves the gallery at
`sammy/top-frame-gallery.html` relative to the simulator.

## Controls

| Key | Action |
|---|---|
| **W** / ↑ | throttle |
| **S** / ↓ | brake, then reverse |
| **A D** / ← → | steer (speed sensitive) |
| **Space** | handbrake — drift |
| **Shift** | nitro boost |
| **C** | camera: chase → hood → cockpit |
| **T** | slow-motion toggle |
| **R** | reset / repair car |
| **M** | mute |

## Features

- **Rendering** — Poly Haven HDRI via `PMREMGenerator` for clearcoat paint, glass and rim
  reflections; `ACESFilmicToneMapping`; 2048² `PCFSoftShadowMap` sun following the player;
  exponential fog; `EffectComposer` with 4× MSAA half-float target → `RenderPass` →
  subtle `UnrealBloomPass` → `OutputPass` (glowing LED headlights, brake lights, amber
  indicators, streetlamps, nitro flames).
- **World** — object-pooled 8-tile × 120 m highway corridor: 4 lanes each way, PBR asphalt
  with normal + roughness maps, concrete Jersey barriers, overhead sign gantries (canvas-drawn
  guide signs), double-arm streetlights with light pools, distant mesas, scrub, sky rotation
  to put the sunset behind-left.
- **Player car** — sculpted lattice body (≈ 9 700 vertices) with real wheel-well pockets,
  paint/glass/trim material groups, LED light bars, steering wheel, mirrors, exhausts;
  front wheels steer and all wheels spin with velocity; dynamic brake / reverse lights.
- **Physics** — custom rigid body at 120 Hz with 4-wheel raycast spring/damper suspension,
  anti-roll bars, saturating tyre model, RWD 6-speed automatic, speed-sensitive steering,
  handbrake drift, nitro, pitch/roll/squat from real force application points.
- **Crash deformation** — world→local impact point dents and crumples body vertices
  permanently (falls off quadratically, clamped, re-normalised), with velocity-scaled camera
  shake, metallic spark bursts, crash audio and an automatic slow-motion pulse on hard hits
  (plus a manual `T` toggle).
- **Traffic** — 72 cars in 6 `InstancedMesh`es, object-pooled ahead/behind the player:
  lane-keeping at varied speeds, collision-avoidance braking, randomized lane changes with
  amber blinkers 0.55 s before moving, braking tail lights, per-instance paint colours.
- **Audio** — all synthesized: RPM-driven engine, turbo spool + blow-off, tyre screech on
  slip, wind, crash thud, reverse whine.
- **HUD** — KM/H + MPH, RPM + nitro bars, gear, FPS chip, traffic count, near-miss combo
  multiplier with score and toasts.

## Assets & license

- `public/assets/hdri/evening_road_01_puresky_2k.hdr` — Poly Haven, CC0.
- `public/assets/asphalt/asphalt_02_*_1k.jpg` — Poly Haven "asphalt_02", CC0.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full technical breakdown, performance
budget and known limits.

## Screenshots

| | |
|---|---|
| ![drift](docs/screenshots/drift.png) | ![hood](docs/screenshots/hood.png) |
| ![cockpit](docs/screenshots/cockpit.png) | ![crash](docs/screenshots/crash.png) |
