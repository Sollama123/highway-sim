# HIGHWAY // DUSK — Architecture & Research Report

A browser highway-traffic driving game that aims at the *look* of a Forza
photo-mode shot and the *feel* of a BeamNG/No-Hesi traffic run, at 60 FPS in
WebGL2. This document is the research record behind the current build: what
was downloaded, how it was verified, what the measurements said, and which
rendering/physics decisions were made (and rejected) and why.

**Stack:** Vite 7 + three.js r188 (WebGL2) + three-stdlib geometry utilities.
Custom 120 Hz raycast-suspension vehicle physics (no physics engine — see §6
for the Rapier evaluation). Procedural Web Audio. Zero runtime CDN assets:
every model/texture is downloaded, verified and served from `public/`.

> **Layout note.** The original brief asked for `./assets/models`,
> `./assets/hdri`, `./assets/textures`, `./src`. In a Vite project the
> served static root is `public/`, so the paths are
> `public/assets/models`, `public/assets/hdri`, `public/assets/asphalt`
> and `src/` — same contents, correct URLs (`/assets/models/...`).

---

## 1. Research: how a “Forza-like” game runs in a browser

The realistic target is not “photorealism” in the abstract — it is a short
list of concrete techniques. Digital Foundry’s breakdown of Forza Horizon 5
is the clearest public description: the environment reflections players see
in-game are **real-time cube-map captures from cameras mounted on the car**;
hardware ray tracing is used only for *self*-reflections (the car reflecting
in itself, mostly visible in Forza Vista/photo mode), and even there it
costs ~1.7 ms (RTX 3080) to ~2.9 ms (RX 6800 XT) at 4K on top of a 16.7 ms
frame budget [1]. Playground’s later Ultra/Extreme presets extend RT
self-reflections to free roam, still car-only [2].

Translated to a single-tab WebGL2 game, the feasible equivalents are:

| Forza technique | Browser equivalent used here |
|---|---|
| Real-time cubemap reflections on the car | Static PMREM-filtered HDRI (`scene.environment`) — the 90% solution: correct sky/sun reflections on clearcoat paint, glass and rims for zero per-frame capture cost |
| RT self-reflections (player car only) | *Not feasible* in three.js WebGL2 at 60 FPS. Roadmap: planar/cube-camera capture of the player car only (§11) |
| Photogrammetry environments + layered PBR (albedo/normal/roughness/AO) | Poly Haven CC0 HDRI + asphalt PBR set (§9); procedural canvas noise for concrete/dirt bump |
| MSAA / DLSS / FSR upscaling tiers | Half-float composer target with 4× MSAA + DPR capped at 1.5 (adaptive DPR is the roadmap [3]) |
| 60 fps performance mode with reduced asset density | Object pooling everywhere: 8 recycled road tiles, 72 pooled traffic cars in 14 instanced pools, merged static geometry per tile/material |
| Motion/camera feel (speed FOV, shake, slow-mo impacts) | Dynamic chase FOV 57→71+, speed-sensitive steering, impact slow-motion pulse |

Two performance findings from the literature shaped the traffic design:

* **Instancing is the whole game.** One reported city-scale three.js scene
  went from ~5,700 car draw calls (81 cars × ~70 parts) to **6 instanced
  meshes**, cutting total draw calls 5,917 → 1,070 and lifting a weak laptop
  from 9.3 → 24.8 FPS (208 FPS on a capable machine) [4]. Independent
  engine benchmarks (three.js / PlayCanvas / Babylon.js, Chrome/Firefox/
  Safari) find instanced paths at 1.1–2.3 ms CPU per 50k meshes in every
  browser — instance anything you repeat and engine choice nearly stops
  mattering [5].
* **Uploads cost as much as draws; cut effects that fight the platform.**
  A WebGPU browser racer documents dropping SSR for a cheaper roughness-
  driven planar reflection, CPU-culling occluded instances, and measuring
  per device class with adaptive pixel ratio [3]. We apply the same
  discipline: no SSR/transmission passes in the shipping path (see glass
  note in §5), effects are two pooled `Points` systems.

And the material rules that keep PBR honest in three.js: sRGB only for
albedo/emissive maps, linear (`NoColorSpace`) for normal/roughness data,
PMREM pre-filtering mandatory for HDR environments, and clearcoat as the
car-paint model (rough coloured base + smooth lacquer) [6][7]. The three.js
docs list the exact `MeshPhysicalMaterial` knobs used for the hero car
(clearcoat, clearcoatRoughness, iridescence, transmission…) [8].

---

## 2. Stack & dependency decisions

| Dependency | Decision | Why |
|---|---|---|
| `three` ^0.188 | **used** | Renderer, `GLTFLoader` (supports `KHR_materials_clearcoat`, `…_emissive_strength`, `…_transmission`, `…_variants`, `KHR_texture_basisu` in this build), `EffectComposer`/`UnrealBloomPass`/`OutputPass`, `InstancedMesh` |
| `three-stdlib` ^2.36 | **used** (geometry merge) | Battle-tested `mergeBufferGeometries` for baking/merging GLB primitives (`src/glbCars.js`). The rest of the needed surface (loaders, post) is taken from `three/addons` to avoid two divergent implementations of the same module |
| `@types/three` (dev) | **used** | Editor/tooling types for the JS codebase |
| `@dimforge/rapier3d-compat` | **evaluated, not adopted** | See §6. In short: Rapier’s `DynamicRayCastVehicleController` is a real option [9][10], but for *one* hero car on a flat plane our custom controller is faster to tune, deterministic, zero-allocation and needs no WASM init; Rapier (~1–2 MB WASM, async init, persistent-force gotchas [9][11]) only pays off with multi-body crashes/stacking/ramps, which this game does not simulate |
| Vite 7 | **used** | Dev server + production build; `public/` assets served verbatim |

---

## 3. Rendering pipeline

1. **HDRI environment** — Poly Haven `evening_road_01_puresky_2k.hdr`
   (CC0) via `HDRLoader` (FloatType) → pixel soft-clamp (gain 0.55, hot
   clamp 1.15 — the raw puresky sun disc is ~50k nits and would nuke ACES
   and bloom) → `PMREMGenerator.fromEquirectangular()`.
   `scene.environmentIntensity = 0.55`, `backgroundIntensity = 0.6`,
   sky rotated so the sunset sits behind-left of the driving direction.
2. **Tone mapping** — `ACESFilmicToneMapping`, exposure 0.97, applied by
   `OutputPass` at the end of an HDR chain.
3. **Composer** — half-float MSAA (4×) render target → `RenderPass` →
   `UnrealBloomPass(strength 0.22, radius 0.4, threshold 1.0)` →
   **film pass** (`src/filmPass.js`: saturation 1.07, warm shadow tint,
   animated grain, vignette — in linear HDR, before output) →
   `OutputPass`. Only HDR emissive sources (LEDs, brake lights at HDR
   values, lamp lenses, the clamped sun) pass the 1.0 threshold.
4. **Lights** — one warm directional sun (0xffa057, 2.35) with a
   player-following 2048² shadow camera (±46 m), `PCFShadowMap`
   (r188 removed `PCFSoftShadowMap`), plus whispers of fill (0.18) and
   hemisphere (0.12). *Budget note:* the previous rev stacked env 0.95 +
   hemi 0.38 + fill 0.5 + sun 3.4 and washed out; the environment now does
   the ambient work once, at reduced intensity.
5. **Fog** — `FogExp2(0x655a68, 0.0032)` hides tile recycling at ±480 m.
6. **Renderer** — `powerPreference: 'high-performance'`, DPR ≤ 1.5,
   sRGB output (via OutputPass), far plane 1500 m.

Screenshot-iteration bug log (headless Chromium, §10) included: sky/bloom
haze on the left (fixed by clamp 1.6→1.15 + threshold 0.85→1.0 +
backgroundIntensity 0.92→0.6), mirror-white windshield (glass
metalness/env rebalance), sun-specular bloom blob on the nose (bloom
0.35→0.22), blown headlight road pools (SpotLight 260→110 cd).

---

## 4. World streaming (`src/world.js`)

Unchanged in structure from the previous rev, with material/scenery fixes:

* 8 pooled 120 m tiles recycled around the player; merged `GeoBucket`
  geometry per material (asphalt, markings, concrete, metal, emissive
  lamps, glow pools, dirt, bush, signs). ~80–90 world draw calls.
* Asphalt: Poly Haven `asphalt_02` 1K diffuse (sRGB) + GL normal +
  roughness (linear), repeat /6 m, colour tint now near-white
  (0xf4f4f4) instead of the grey multiply that reddened it, env 0.22.
* Lane markings darkened/desaturated (they bloomed white before).
* Concrete barriers: darker (0x847f76), roughness 0.96, env 0.28, plus a
  procedural canvas value-noise bump map (`util.noiseTexture`).
* Mesas: vertex-jittered cones (continuous trig hash — shared verts stay
  welded) pushed out to 260–430 m and lowered; scrub blobs smaller,
  flatter, farther. The previous perfect purple cones/rock-bushes were a
  major “fake” tell in screenshots.
* Gantries now carry **two different signs** (CITY CENTER inner / NORTH
  101 outer, mirrored for oncoming) instead of duplicating one texture.
* A following 1400 m dirt plane with noise bump (no more flat colour field).

Road layout constants are unchanged (§1 of previous rev): lanes at
x = ±2.4/6.0/9.6/13.2, median barrier |x|≤0.6, outer barriers ±15.55.

---

## 5. Player car — Khronos “Car Concept” GLB (`src/playerCar.js`, `src/glbCars.js`)

**Source:** `KhronosGroup/glTF-Sample-Assets`, `Models/CarConcept/glTF-Binary/CarConcept.glb`,
**CC BY 4.0** (© 2024 Darmstadt Graphics Group GmbH; model/textures by
Eric Chadwick) [12]. The PNG-textured binary build was chosen over the
KTX2 build (10.3 MB on disk, ~14.9 MB VRAM vs ~48.8 MB for PNG per the
upstream README [12]) because it needs no Basis transcoder plumbing;
KTX2 is a documented upgrade path (§11).

### Verified measurements (`scripts/inspect_gltf.py` + runtime Box3)

| Property | Value |
|---|---|
| File | `public/assets/models/car-concept.glb`, 11,778,688 B, sha256 `c2720980…968966b` |
| Triangles / meshes / nodes / materials | 213,347 / 97 / 101 / 29 |
| Accessor bounds (glTF, Y-up) | 2.716 × 1.308 × 4.357 m, front = **+Z** (headlight centroid z +2.18, taillights −1.57) |
| Wheel groups | `WheelFrontL/R`, `WheelRearL/R` with separate rim (12,176 tris ea.), tyre (504 tris ea.) and brake-disc meshes; brake *pads* are children of the wheel groups |
| Actual vertex bounds after normalisation | 1.87 W × 3.61 L m, roof 1.03 m above ground, lowest body point 7.5 cm above ground |
| Scaled wheel centres (physics frame) | FL(−0.78, 0.307, −1.12) FR(+0.78, …) RL(−0.79, 0.307, +1.12) RR(+0.79, …) — track 1.57 m, wheelbase 2.24 m, tyre Ø 0.61 m |
| Steering wheel centre (scaled) | (0, ~0.61, −0.68) ground-based — the concept car’s wheel is centred |

### Normalisation pipeline (runtime, `glbCars.js`)

1. Bake every mesh to car space (`matrixWorld`), delete non
   position/normal/uv attributes, `toNonIndexed()` — merging always works.
2. Rotate π about Y (front +Z → −Z), uniform scale ×0.8, shift wheelbase
   midpoint to z=0.
3. **Ground lift from actual tyre vertex bottoms, not accessor bounds.**
   This file’s accessor `min/max` are loose by ~9 cm (RapidPipeline
   variant export): the first integration lifted by the accessor minimum
   (−0.159) and the wheels sat 12.7 cm below their arch centres, visibly
   hanging out of the wells (screenshot-verified). Runtime Box3 of the
   baked tyres gives the true contact plane; after the fix all four tyre
   boxes report `minY = 0.000` at rest.
4. Re-pivot each wheel group on its rim-bbox centre (geometry baked at
   origin → group origin = axle centre); **detach brake pads** into the
   static body bucket (calipers must not spin with the wheel).
5. Cull `BodyWindshieldWipers` (24,336 tris = 11% of the car for an
   invisible detail; the wiper base stays). Merge static meshes per
   material (97 meshes → ~20 draws). Interior meshes merge into one group
   shown only in cockpit mode; exterior glass becomes one opaque tinted
   `MeshPhysicalMaterial` (the stock glass uses `KHR_materials_transmission`,
   whose extra pass we deliberately avoid at 60 FPS — from outside, tinted
   opaque glass reads correctly; in cockpit mode it is hidden so the real
   interior shows).
6. Paint: stock Carmine metallic-flake materials kept (clearcoat +
   flake normal map), `Paint 2` (dark panels) env intensity 0.5/roughness
   0.45 so the roof stops mirroring the sky white. Brakelight/Headlight/
   Signallight materials get explicit HDR emissive values for bloom.
7. Steering-wheel meshes re-pivoted on their bbox centre and turned with
   input (axis ≈ column direction (0, 0.42, 0.91)).
8. Details: 2× headlight SpotLights (110 cd), nitro flame sprites at the
   measured rear, soft contact blob. (Reverse-light slabs were added,
   screenshot-judged as blank plates, and removed — the GLB taillight
   panels already carry pale lenses.)

### Crash deformation

Permanent dents on the painted-panel buckets only (Paint 1/2, Panel
Sides), in ground-based model coords: quadratic falloff, depth capped at
0.15 m, displacement clamped to 0.30 m from the original vertex.
**Jitter is a continuous low-frequency trig function of position** —
coincident seam vertices move identically, and the wavelength stays smooth
on this dense mesh. (The previous high-frequency per-index jitter, tuned
for the old loft’s coarse lattice, turned the GLB nose into spikes in
screenshot testing — fixed and re-verified.) Glass/interior do not dent;
at glancing impacts this is imperceptible, at hard side hits the paint
crumple carries the read. `R` repairs.

### Fallback

If the GLB fails to load, a condensed procedural car (previous loft body
in `carShape.js` + lathe wheels in `wheel.js`, scaled to the new physics)
is built so the game still runs offline. `carShape.js`/`wheel.js` are
retained for this path only.

---

## 6. Vehicle physics (`src/vehicle.js`) — custom raycast vs Rapier

The brief asked for `@dimforge/rapier3d-compat` *or* a researched
recommendation. **Recommendation: keep the custom controller.**

| Criterion | Custom (current) | Rapier `DynamicRayCastVehicleController` |
|---|---|---|
| Feel/tuning | Already tuned (120 Hz substeps, spring/damper/ARB, saturating tyre, drift handbrake, 6-speed auto, nitro) | Built-in controller exists and is used in production demos [10], but its tire/engine model must be re-tuned to match; feel regressions are the known risk [11] |
| Cost | 4 analytic raycasts to the y=0 plane per substep, zero allocation (mostly), no init | ~1–2 MB WASM, async init before first step [11]; persistent forces must be reset every step (`resetForces`/`resetTorques`) or torques accumulate [9] |
| Needs | Flat road (true here: one plane, pooled tiles are cosmetic) | Pays off with ramps, stacking bodies, car-vs-car rigid-body crashes, ragdoll debris [11] |
| Fit | Kinematic traffic + impulse player collisions already work | Would only be exercised by the single road plane |

The controller math itself (ray straight down per wheel, force at a point,
velocity at a point) is engine-agnostic — the same code ports to
Unity/Godot/Unreal/Rapier with only the query/force calls swapped [9]. If
the design ever adds ramps/jumps or full rigid-body traffic, the migration
path is: keep `Vehicle`’s input/gearbox/state surface, replace the
integrator with a Rapier rigid body + `DynamicRayCastVehicleController`
or the documented manual raycast loop [9][10], and re-tune `SPRING_K` etc.
against the same telemetry (wheel loads, slip, centerY).

Constants retuned for the GLB car (measured, §5): `WHEEL_RADIUS` 0.365 →
**0.31**, track ±0.78, axles z ∓1.12, `REST_LENGTH` 0.32, `COM_HEIGHT`
0.55. Rest height is now exact by construction:
`POS_Y_REST = 0.31 + 0.32 − 0.076 = 0.554` (vehicle settles at 0.554).

---

## 7. Traffic (`src/traffic.js`) — instanced GLB fleet

72 cars, 7 GLB types, **14 instanced draws for bodies+wheels** (+4 shared
light-bar pools). AI logic (leader-following, lane changes with 0.55 s
blinker prep, recycling) is unchanged in behaviour; rendering and
dimensions are new.

### Type registry (delivered → normalised)

Kenney models are delivered stubby (e.g. sedan 1.5 × 1.3 × 2.55 m); each
type is per-axis scaled to a real-world target (arch alignment is preserved
because wheel positions scale with the body), wheels are extracted
(recentred, scaled to target radius, slimmed ×0.72 — Kenney tyres are
0.35 m wide vs 0.6 m diameter) and placed flush with the body sides.
Front direction is auto-detected (named `front` wheels, or glass centroid)
and flipped to −Z. The Milk Truck’s wheels ship as baked axle-pair meshes;
one wheel is extracted by quadrant clustering (`glbCars.extractSingleWheel`).

| Type | File | Tris (body+wheel) | Delivered size | Target W×H×L (m) | Wheel r | Axles F/R (m) | Count |
|---|---|---|---|---|---|---|---|
| sedan | `kenney-sedan.glb` | 704+332 | 1.50×1.30×2.55 | 1.86×1.42×4.70 | 0.34 | −1.26/+1.17 | 18 |
| suv | `kenney-suv.glb` | 814+332 | 1.50×1.30×2.70 | 1.92×1.66×4.85 | 0.36 | −1.30/+1.21 | 14 |
| taxi | `kenney-taxi.glb` | 744+332 | 1.50×1.50×2.75 | 1.86×1.46×4.75 | 0.34 | −1.36/+1.27 | 8 |
| van | `kenney-van.glb` | 754+332 | 1.50×1.35×2.75 | 1.98×1.88×5.05 | 0.36 | −1.44/+1.35 | 10 |
| hatchback-sports | `kenney-hatchback-sports.glb` | 760+332 | 1.30×1.10×2.85 | 1.82×1.36×4.45 | 0.33 | −1.30/+1.23 | 12† |
| delivery | `kenney-delivery.glb` | 764+428 | 1.50×1.65×3.25 | 2.02×2.18×5.65 | 0.38 | −1.80/+1.02 | 6 |
| Cesium Milk Truck | `cesium-milk-truck.glb` | 2088+384 | 2.79×2.65×4.87 | 2.50×2.39×4.38 | 0.44 | −1.29/+1.22 | 6 |

Counts (shipped `TYPES`): 18+14+8+10+10+6+6 = 72. SUV has a fifth
`wheel-back` node (spare) which the picker ignores.

Materials: the Kenney colormap / Milk Truck photo textures are kept but
rebuilt as `MeshPhysicalMaterial` (clearcoat 0.75, roughness 0.42) with a
0xb4b4b4 multiply to deepen the pastel atlas — glossy scale-model paint
under dusk light. Per-instance tints (near-white palette; warm-only for
taxis) multiply the texture. Light bars are instanced unit boxes scaled
per type: HDR tail (braking brightens), headlights, blinkers (3.4 Hz,
0.55 s prep before lane changes) — same readable-lighting design as before.

**Honest limit:** Kenney traffic is stylised (painted windows, flat
colours). It is dimensionally correct, glossy and grounded now, and reads
well at highway following distances in dusk light, but up close it is
visibly lower-fidelity than the hero car. §11 lists the upgrade path
(realistic traffic GLBs were sourced and rejected on triangle budget /
availability — §9).

---

## 8. Effects, audio, cameras, HUD (unchanged systems)

* **Effects** — two pooled `Points` systems (sparks, tyre smoke), one draw
  call each.
* **Audio** — fully procedural Web Audio (engine/turbo/tyres/wind/crash);
  unchanged.
* **Cameras** — chase (speed pull-back + FOV kick), hood and cockpit
  re-aimed at the measured GLB points (§5): hood (0, 0.34, −1.28),
  cockpit eye (0, 0.30, −0.16) looking over the centred steering wheel.
* **HUD** — DOM glassmorphism cluster, writes only on change; unchanged
  except the asset credits line on the start overlay.

---

## 9. Asset registry (all fetched, verified, and shipped)

Verification: `python3 scripts/inspect_gltf.py public/assets/models/*.glb`
parses the GLB binary chunk, walks nodes/materials, and reports tris +
bounds (exit ≠ 0 on any invalid file — safe as a CI gate). Full output was
reviewed for every file below; sha256 prefixes let anyone re-verify the
exact bytes in the repo.

| File (repo path) | Source | License | Bytes | Tris | Notes |
|---|---|---|---|---|---|
| `public/assets/models/car-concept.glb` | KhronosGroup/glTF-Sample-Assets `Models/CarConcept/glTF-Binary/CarConcept.glb` [12] | CC BY 4.0 | 11,778,688 | 213,347 | Player car. Front +Z delivered; wheels separate (below) |
| `public/assets/models/kenney-sedan.glb` | Kenney Car Kit 3.1 via GitHub mirror `Arslan12216775/kenney_car-kit`, `Models/GLB format/` | CC0 | 184,504 | 2,032 | body + 4 wheel meshes, colormap |
| `public/assets/models/kenney-suv.glb` | ″ | CC0 | 219,840 | 2,474 | ″ (has extra `wheel-back` mesh — picker must choose a single front wheel) |
| `public/assets/models/kenney-taxi.glb` | ″ | CC0 | 187,896 | 2,072 | ″ |
| `public/assets/models/kenney-van.glb` | ″ | CC0 | 187,952 | 2,082 | ″ |
| `public/assets/models/kenney-hatchback-sports.glb` | ″ | CC0 | 210,092 | 2,088 | ″ |
| `public/assets/models/kenney-delivery.glb` | ″ | CC0 | 252,504 | 2,476 | box truck; body+door meshes merged |
| `public/assets/models/cesium-milk-truck.glb` | KhronosGroupArchives/glTF-Sample-Models `2.0/CesiumMilkTruck/glTF-Binary/` | CC BY 4.0 | 447,200 | 2,856 | textured truck; wheels = axle-pair mesh (extract 1) |
| `public/assets/hdri/evening_road_01_puresky_2k.hdr` | Poly Haven | CC0 | 5,037,664* | — | 2K equirect sky for PMREM/background |
| `public/assets/asphalt/asphalt_diff_1k.jpg` | Poly Haven `asphalt_02` | CC0 | 733,472* | — | albedo (sRGB) |
| `public/assets/asphalt/asphalt_normal_1k.jpg` | ″ | CC0 | 1,245,696* | — | GL normal map (linear) |
| `public/assets/asphalt/asphalt_rough_1k.jpg` | ″ | CC0 | 544,768* | — | roughness (linear) |
| `public/assets/asphalt/asphalt_arm_1k.jpg` | ″ | CC0 | 296,960* | — | bundled, currently unused (roughness map used directly) |

\* sizes from the previous rev’s verified download; hashes:
HDRI `c120097c…`, asphalt diff `1aa5ce99…`, normal `42a1c381…`,
rough `70ba3edc…`, ARM `56bd8e59…`. License texts are shipped verbatim in
`public/assets/models/licenses/` (CarConcept CC BY 4.0, Kenney CC0,
Cesium Milk Truck README/CC BY 4.0). Attribution also appears in the
start-overlay credits line and README.

### Evaluated and rejected

| Candidate | Verdict |
|---|---|
| Khronos **Toy Car** (CC0) | Rejected: 108,936 tris, delivered at 7 cm toy scale, stylised flame-liveried toy — wrong look for traffic/hero |
| Khronos **Buggy** | Rejected: dune-buggy silhouette, wrong for highway traffic |
| BabylonJS **car.glb** (CC BY repo) | Rejected: 474 tris at 0.5 m toy scale, disc wheels with side textures |
| three.js examples **ferrari.glb** | Inspected (358,788 tris, Draco, FBX2glTF): too dense for the budget, and the model’s own license/attribution is not stated in the three.js repo — not shippable responsibly |
| Mint.gg CC0 realistic cars (19–20k tris, baked single-material) | Attractive on paper [13], but the host is unreachable from this sandbox’s network and single-mesh baked wheels can’t spin/steer; revisit if direct GLB mirrors appear |
| Vinish.dev realistic cars (CC BY, 115–176k tris ea.) [14] | Too dense for a 72-car fleet, host unreachable here |
| Poly Pizza / Sketchfab CC downloads | Poly Pizza hosts are unreachable here; Sketchfab downloads require an account — no anonymous direct GLB path. Documented for future sourcing |
| KTX2/Draco CarConcept builds | Valid and smaller in VRAM, deferred: needs Basis transcoder assets plumbed through Vite (§11) |

---

## 10. Performance budget & verification

**Measured in headless Chromium** (Chromium via the `@sparticuz/chromium`
npm binary + SwiftShader software WebGL2 — a *correctness* renderer, not a
speed proxy): steady render with `renderer.info.autoReset=false` over
sampled frames gave **≈178 draw calls and ≈540k triangles per frame
including the shadow pass and all post passes**. Budget allocation:

| Pass | Draw calls | Triangles |
|---|---|---|
| Main: world tiles (~8×11 merged buckets) | ~85 | ~60k |
| Main: player (merged buckets + 4 wheel groups + interior hidden) | ~45 | ~200k |
| Main: traffic (7 body + 7 wheel + 4 light pools) | 18 | ~180k (72×~2.5k) |
| Main: particles + blob | 3 | trivial |
| Shadow pass (casters only) | ~70 | ~270k |
| Post (bloom mip chain + quads) | ~10 | fullscreen |

Total ≈ 178 calls / 540k tris — well inside a 16.7 ms frame for any
discrete GPU and most integrated GPUs at 1080p; the dominant costs are the
hero car’s 213k tris (fixed, one car) and the 2048² shadow map. SwiftShader
itself renders at ~20–38 FPS in these captures purely on CPU; that number
says nothing about GPU performance and is not reported as one.

**Verification method (screenshot iteration):** headless Chromium loaded
the Vite dev server, waited for `window.__game.ready`, drove with
synthetic keys, used the debug `photo()` orbit camera for hero angles,
and pinned traffic cars beside the player for close-ups. Bugs found this
way and fixed: wheel/arch mismatch from loose accessor bounds (§5),
traffic rim faces inward (instance flip inverted), fat Kenney tyres,
duplicate gantry signs, blown sky/bloom, mirror-white glass/roof,
deformation spikes on dense meshes, floating wheels (2.4 cm, then exact).
Runtime Box3 measurement (not screenshots alone) is what *proved* the
wheel-ground contact (`minY = 0.000` for all four tyres at rest).

**Zero console/page errors** in the final runs (only the r188
`PCFSoftShadowMap` deprecation warning, since fixed by using
`PCFShadowMap`).

---

## 11. Known limits & roadmap

1. **KTX2 hero car.** Ship the `glTF/GLB` KTX2-BasisU build (10.3 MB,
   ~14.9 MB VRAM vs 48.8 MB PNG [12]) with `KTX2Loader` + transcoder
   files served from `public/` — biggest memory win available.
2. **Meshopt/Draco compression** for traffic GLBs (three.js loaders
   support both) if download size matters more than decode simplicity.
3. **Player-car self-reflections.** Forza’s RT cubemap trick [1][2] has a
   browser analogue: a low-res cube camera attached to the car rendering
   surroundings (and optionally the car itself) into a PMREM, updated at
   10–15 Hz. Static HDRI is the current 90% version.
4. **Realistic traffic.** Replace/augment Kenney types with mid-poly
   realistic GLBs (10–25k tris, separate wheels, PBR sets) as sources
   become downloadable; the extraction/instancing pipeline in
   `glbCars.js`/`traffic.js` already handles arbitrary such models —
   drop files in `public/assets/models/`, add a `TYPES` row.
5. **Rapier migration** only if ramps/multi-body crashes enter the design
   (§6) — same controller math ports over [9].
6. **Adaptive resolution.** Cap DPR by measured frame time (the browser
   analogue of Forza’s resolution-scaling tiers [2]): drop pixelRatio
   toward 1.0 under sustained <50 FPS, raise when headroom returns.
7. **Deformation scope.** Paint panels only; glass/interior/underside are
   rigid. BeamNG-style lattice soft-body remains out of scope for the web
   budget (a spring solver over 213k verts is not a 60 FPS feature).
8. **Wiper cull** (24k tris) and interior-when-hidden are deliberate
   budget trades, documented in §5.

---

### Sources

[1] Digital Foundry, “Forza Horizon 5 PC modded to add ray tracing in-game”
(cubemap reflections; RT self-reflections ≈1.7–2.9 ms @4K):
https://www.digitalfoundry.net/articles/digitalfoundry-2021-forza-horizon-5-in-game-ray-tracing-mod
[2] Forza Support, “DLSS, FSR 2.2 and DirectX Ray Tracing Improvements in
Forza Horizon 5” (Ultra/Extreme RT self-reflections, resolution scaling):
https://support.forza.net/hc/en-us/articles/10944080013843
[3] Anderson Mancini, “Threejs-Punk: a free WebGPU racing game that runs
in the browser” (CPU occlusion culling, planar-vs-SSR tradeoff, adaptive
pixel ratio):
https://andersonmancini.dev/blog/threejs-punk-racing-game
[4] RoastWeb, “How I Ran a 1,920-Window WebGL Scene at 60fps”
(5,700 → 6 traffic draw calls via instancing):
https://roastweb.com/blog/building-the-pillar-webgl-performance-1920-windows-60fps
[5] uno-build, “WebGPU/WebGL benchmarks of three.js, PlayCanvas and
Babylon.js” (instanced-path results per browser):
https://github.com/uno-build/webgpu-webgl-benchmarks
[6] Rami James, “Physically-Based Rendering in Three.js” (metallic-roughness,
clearcoat car paint, PMREM):
https://www.ramijames.com/learn-threejs/building-blocks/physically-based-rendering
[7] aSkills, “Three.js PBR Physical Materials & Textures” (sRGB vs linear
map rules, PMREM disposal):
https://askills.dev/skills/threejs-pbr-materials-textures/tutorial
[8] three.js docs, `MeshPhysicalMaterial`:
https://threejs.org/docs/pages/MeshPhysicalMaterial.html
[9] Vehicle Fundamentals, “Port a Raycast Car Controller to Unity, Godot
or Unreal” (three.js+Rapier mapping, fixed-step loop, force-reset gotcha):
https://vehicle-fundamentals.prototypeeverything.com/together/porting/
[10] Techforcein/Car & kfarr/aframe-rapier-examples (Rapier
`DynamicRayCastVehicleController` in three.js/A-Frame demos):
https://github.com/Techforcein/Car ·
https://github.com/kfarr/aframe-rapier-examples
[11] OliverRomhagen/vrigstad-joyride #54, “Evaluate Rapier physics for
vehicles and crashes” (1–2 MB WASM, async init, arcade-feel re-tune cost):
https://github.com/OliverRomhagen/vrigstad-joyride/issues/54
[12] KhronosGroup/glTF-Sample-Assets, CarConcept (CC BY 4.0; PNG vs
KTX2-Draco sizes/VRAM table):
https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept
[13] Mint.gg free CC0 cars (e.g. Green Sedan, 19,856 tris):
https://mint.gg/free-3d-models/green-sedan-car
[14] Vinish.dev free realistic cars (CC BY 4.0, 115–176k tris):
https://vinish.dev/free-3d-models/realistic-cars
