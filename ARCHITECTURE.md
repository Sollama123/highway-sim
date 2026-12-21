# HIGHWAY // DUSK — Architecture

A browser-based, photorealistic dusk highway traffic simulator: 8-lane divided highway
(4 lanes each way), a raycast-suspension player car with permanent crash deformation,
72 instanced AI vehicles, procedural Web Audio, and a glassmorphism HUD.

**Stack:** Vite 7 + three.js r188 (WebGL2). No physics library, no audio files, no UI framework.

> Note: this file was authored together with the implementation — there was no prior
> `highway-sim/ARCHITECTURE.md` or downloaded asset pack in the workspace when work started,
> so the HDRI and asphalt PBR maps were fetched from Poly Haven (CC0) and integrated here.

---

## 1. Coordinate system & road layout

The player drives toward **−Z**. Right-hand traffic.

| Constant | Value | Meaning |
|---|---|---|
| `LANES_FWD` | `2.4, 6.0, 9.6, 13.2` (x) | lanes travelling −Z (player direction) |
| `LANES_ONC` | `-2.4, -6.0, -9.6, -13.2` (x) | oncoming lanes (+Z) |
| `LANE_W` | 3.6 m | lane width |
| centre median barrier | x ∈ [−0.6, 0.6] | double Jersey profile, 0.95 m tall |
| outer barrier | centre x = ±15.55 | single Jersey profile |
| `CAR_LIMIT_X` | 14.30 | max \|x\| of a car centre before the outer barrier |
| median collision limit | \|x\| = 1.55 | car centre cannot cross the median |
| `TILE_LEN` | 120 m | road tile length |
| `TILE_COUNT` | 8 | pooled tiles → ±480 m visible corridor |

Car body frame (and physics frame): origin at the centre of mass (0.62 m above ground),
**forward = −Z, up = +Y, right = +X**. Wheel order is `[FL, FR, RL, RR]`.

---

## 2. Module map

```
index.html          HUD + start-overlay markup (all element ids)
src/main.js         boot, input, game loop, collisions, cameras, HUD/audio wiring, debug hooks
src/env.js          HDRI → PMREM environment, sun + shadows, fog, hemisphere/fill lights
src/world.js        pooled highway tiles: asphalt, markings, barriers, lamps, gantries, terrain
src/carShape.js     sculpted lattice car body geometry (paint / glass / trim material groups)
src/wheel.js        tyre lathe, rim barrel/spokes, merged instanced wheel geometry
src/playerCar.js    player car meshes, materials, lights, wheels, deformation
src/vehicle.js      rigid-body vehicle physics: raycast suspension, tyres, gearbox, nitro
src/traffic.js      InstancedMesh traffic pool (72 cars), AI, lane changes, indicators
src/effects.js      GPU particle pools: impact sparks, tyre smoke
src/audio.js        procedural Web Audio engine / tyres / turbo / crash synth
src/hud.js          Hud controller (DOM writes only on change; bars via transform)
src/style.css       glassmorphism HUD + overlay styling
src/util.js         math helpers, smooth profile interpolation, GeoBucket merge helper, canvas textures
public/assets/hdri/evening_road_01_puresky_2k.hdr        Poly Haven HDRI (CC0)
public/assets/asphalt/asphalt_{diff,normal,rough,arm}_1k.jpg  Poly Haven "asphalt_02" (CC0)
```

---

## 3. Rendering pipeline

1. **HDRI environment** — `env.js` loads the 2k equirectangular HDRI with `HDRLoader`
   (`THREE.FloatType`). The raw puresky has a ~50 000-nit sun disc that would nuke ACES and
   bloom, so pixel values are `gain × value` clamped to **3.0** before use.
   `PMREMGenerator.fromEquirectangular()` produces the prefiltered environment used for
   metallic clearcoat paint, glass and rims. `scene.background = hdr` with
   `backgroundRotation.y = −(π − 0.628)` turns the sunset behind-left and puts open blue
   sky + clouds over the road ahead. `scene.environmentRotation` matches.
2. **Tone mapping** — `ACESFilmicToneMapping`, exposure 1.02. When rendering through
   `EffectComposer` the materials write linear HDR; `OutputPass` performs tone mapping and
   sRGB conversion at the end of the chain.
3. **Lights** — warm directional sun (`0xff9d5c`, intensity 3.4) from the west/left-behind,
   `PCFSoftShadowMap` 2048², ortho frustum ±46 m following the player
   (`updateProjectionMatrix()` is called after resizing the shadow camera), cool fill light
   from the opposite side, hemisphere fill.
4. **Fog** — `FogExp2(0x565370, 0.0045)` hides the recycle seam at ±480 m and gives dusk haze.
5. **Composer** — `EffectComposer` with a **4× MSAA half-float `WebGLRenderTarget`** →
   `RenderPass` → `UnrealBloomPass(res, 0.4, 0.55, 0.82)` → `OutputPass`.
   Emissive parts (streetlight lenses, LED headlights, tail-light bars, turn signals,
   nitro flames) are unlit `MeshBasicMaterial`s or instance colours with HDR values > 1,
   so only they bloom.
6. **Renderer** — antialias, `powerPreference: 'high-performance'`, DPR capped at 1.5,
   `outputColorSpace = SRGBColorSpace`, far plane 1500 m.

---

## 4. World streaming & object pooling (`world.js`)

Eight identical 120 m tiles are cycled around the player: when `tile.z − 60 > playerZ + 480`
the tile is moved back by `TILE_COUNT × TILE_LEN` (960 m). Gantry presence depends on
`round(z / TILE_LEN) % 2`, re-applied on every recycle (each tile carries both variants,
toggled by visibility).

Each tile is a group of merged geometry buckets (`GeoBucket` → `mergeGeometries`):

| Bucket | Content | Material |
|---|---|---|
| road | `PlaneGeometry(32.4, 120)` with UVs repeated 7 m | PBR asphalt: diffuse + normal + roughness maps, env 0.55 |
| lineWhite / lineYellow | 60 lane dashes, solid edge & centre lines | standard, polygon-offset |
| concrete | centre double Jersey + 2 outer Jersey extrusions | matte concrete, cast+receive shadow |
| metal | 4 double-arm median lamp posts, 6 outer single-arm lamps, gantry truss | dark metal, cast shadow |
| emissive | 14 lamp lenses per tile | HDR `MeshBasicMaterial` → bloom |
| glow | 14 additive radial-gradient quads on the asphalt (lamp light pools) | additive, depthWrite off |
| dirt | 3 distant low mesas per tile (deterministic RNG) | flat-shaded dirt |
| bush | 46 icosahedron scrub blobs per tile | flat-shaded |
| sign (variant) | 4 green guide panels with canvas text texture (`CITY CENTER`, `NORTH 101`) | standard + emissiveMap |

A 1400 m dirt ground plane follows the player. Total world draw calls ≈ 80–90.

---

## 5. Player car (`carShape.js`, `wheel.js`, `playerCar.js`)

**Body shell** — a lattice loft: 210 stations along z × 46 ring points
(≈ 9 700 shared vertices, indexed). For each station, cosine-interpolated key profiles give
roof/hood height (`P_TOP`), body width (`P_MAXW`), top width / tumblehome (`P_TOPW`) and
underbody height (`P_BOT`). The cross-section is a superellipse (exponent 4.0) in x/y with
width varying by height (wide at the shoulder, narrow at roof & rocker). Nose and tail are
tapered/rounded over the last 0.2 m. **Wheel-well pockets** are carved smoothly into the
side: vertices within 0.47 m of a wheel centre (in y/z) are pushed inboard to x = 0.57.

**Material groups** (indexed triangles sorted by material so 3 groups stay contiguous):
- `classify(cx, cy, cz)` labels each triangle centroid: **glass** = windshield / rear window
  / side windows (with B-pillar gap and C-pillar boundary), **trim** = rocker, front grille
  mouth, rear diffuser, wheel wells, **paint** = everything else. End caps use a height rule.
- Paint: `MeshPhysicalMaterial` metallic blue, clearcoat 1.0 / clearcoatRoughness 0.05.
- Glass: opaque glossy black-blue physical material (metalness 0.92, roughness 0.03,
  clearcoat, envMapIntensity 2.1) — reads as tinted glass reflecting the HDRI without
  transparency sorting cost.
- Trim: dark matte plastic.

**Details** (separate meshes in an offset group, ground-based coordinates): LED headlight
bars + DRL strips, grille, splitter, tail-light bar + corner blocks, reverse lights, plate,
chrome exhausts, diffuser, side skirts, mirrors (paint cap + chrome face + stalk), wheel-arch
lips, interior (dash, seats, headrests, steering wheel that turns with steering input).
Two `SpotLight` headlight beams (intensity 320 cd, no shadows) are parented to the car.
Nitro exhaust flames are two additive sprites flickering while nitro is active.

**Inner shell for cockpit view** — a second mesh sharing the body geometry with material
array `[innerDark(BackSide), invisible, innerDark(BackSide)]`: only paint/trim render from
the inside, so the glass groups become open window holes. Toggled by `setCockpit(on)`.

**Wheels** — lathe tyre (radius 0.365 m) + dark barrel/brake disc + bright rim lip, 5 spokes
and hub. Player wheels are groups rotated with `rotation.order = 'YXZ'`
(`rotation.y = steer`, `rotation.x = −spin`) and positioned every frame at the suspension's
computed wheel-centre height `centerY`.

**Crash deformation** — `PlayerCar.deform(worldPoint, worldDir, strength)`:
1. `body.worldToLocal(point)` converts the exact world impact point to sculpt coordinates;
   the direction is rotated into car space by the inverse root quaternion.
2. Radius `R = min(1.8, 0.55 + strength·0.2)`; each vertex inside gets
   `push = min(0.30, strength·0.07) · (1 − d/R)² · jitter(vertex index)` along the impact
   direction. Displacement is clamped to 0.5 m from the original vertex, y ≥ 0.14.
3. Positions are marked dirty, `computeVertexNormals()` and `computeBoundingSphere()` re-run.
   Deformation is permanent (original positions kept in `origPositions` for `resetDamage()`).

---

## 6. Vehicle physics (`vehicle.js`)

Custom rigid body integrated at a fixed **120 Hz** substep (accumulator, max 10 substeps):

- **State**: position, velocity, quaternion, angular velocity. Mass 1400 kg. Local inertia
  (2580, 2780, 640) kg·m²; world inverse inertia = `R · I⁻¹ · Rᵀ` computed by rotating the
  torque into local space, scaling, rotating back.
- **Raycast suspension** (per wheel, 4): ray from the attach point along body-down to the
  ground plane → `tGround = attach.y / max(0.25, −down.y)`; compression
  `x = restLength − (tGround − wheelRadius)` (`restLength = 0.34`). Spring
  `k = 45 kN/m`, asymmetric dampers (bump 4200, rebound 5600 N·s/m), bump stop above
  0.26 m, forces applied along body-up at the attach point (producing pitch under braking,
  squat under acceleration and roll from lateral tire forces). Wheels with `x ≤ 0` are
  airborne. Anti-roll bars (`ARB_K = 21 kN/m`) transfer load between left/right wheels.
- **Tire model** (per grounded wheel): steer angle on front wheels only
  (`steerMax = 0.5 / (1 + 0.065·|v|)`); contact velocity from `v + ω × r`;
  longitudinal force = drive (RWD, `MAX_DRIVE = 12.2 kN` tapered with speed, shift cut 0.35)
  + reverse (6 kN) + nitro (9 kN) − brakes (15 kN split 62/38, handbrake 9 kN per rear wheel,
  clamped so a step cannot reverse velocity) − rolling drag, clamped to `μ_long·N`
  (μ_long = 1.5). Lateral force `−μN·tanh(4.2·v_lat)`, μ = 1.25 normally, 0.30 on the
  rear axle with handbrake (drift), 1.02 on driven rear axle at full throttle below 18 m/s.
  Forces are applied at the contact patch → roll torque emerges naturally.
- **Aero**: drag `−0.42·|v|·v`, downforce `−0.5·v²` along body-up.
- **Drivetrain**: 6-speed automatic (`GEAR_RATIOS`, final 3.55), upshift at 6700 rpm,
  downshift below 2250 rpm with 0.24–0.32 s torque cut; RPM = wheel rpm × ratio, damped,
  idle 900, redline 7400; reverse and neutral states. Nitro tank drains at 0.26/s and
  refills at 0.055/s. Boost value feeds the audio.
- **Stability**: angular velocity clamp 9 rad/s, damping, ground floor at y ≥ 0.22.
- **Collisions** (in `main.js`): outer & median Jersey barriers and traffic OBBs tested in the
  player's local frame. Penetration is separated, an impulse (restitution 0.26–0.3) is applied
  via `applyImpulse(impulse, worldPoint)` (linear + torque), the AI car is shoved and slowed.
  Impact strength (m/s) drives deformation, sparks, camera shake, crash audio, HUD hit flash
  and an automatic 0.85 s slow-motion pulse above 10 m/s.

---

## 7. Traffic (`traffic.js`)

- **72 vehicles** (40 forward, 32 oncoming) rendered with 6 `InstancedMesh`es, frustum culling
  off, `DynamicDrawUsage`:
  - `body` — 46×18 lattice car geometry with 3 material groups (paint / glass / trim),
    per-instance paint colours via `instanceColor` (14-colour palette);
  - `tail` (3 boxes), `head` (2 boxes), `sigL`, `sigR` (front + rear amber boxes) with
    per-instance colours: tail HDR red `(1.25, .045, .025)` or braking `(5.6, .24, .1)`;
    signals amber `(5.2, 2.1, .16)` blinking at 3.4 Hz when `signalDir ≠ 0`;
  - `wheels` — 288 instances (4 per car) of merged tyre+rim geometry, 2 material groups,
    spinning with `speed / R`, positioned via `carMatrix × localWheelMatrix`.
- **Pool/recycle**: forward cars that fall > 115 m behind respawn 230–320 m ahead; forward
  cars > 360 m ahead respawn 50–110 m behind (so density is stable at any player speed);
  oncoming cars respawn ahead when they pass more than 120 m behind. Spawns check for a free
  slot (16 m) and the player's lane is kept clear at launch.
- **AI per car per frame** (O(N²) leader search, ~5 k iterations):
  - leader = nearest same-direction car in the same lane (|Δx| < 2.1) ahead in its travel
    direction; `safeGap = 9 + 1.15·v`; `desired = min(cruise, leaderSpeed + 0.75·(gap − safeGap))`,
    hard zero below 9 m; also eases to a stop behind the player when within 55 m in the
    same lane. `accel = clamp(1.7·(desired − v), −10, 2.6)`; braking flag drives tail-light HDR.
  - lane changes: random cooldown (5–12 s), pick a neighbouring lane in the same carriageway
    (inner lanes cruise ~3.6 km/h faster), require no car within −14 m..+26 m in that lane
    and the player not alongside; set signal 0.55 s before moving (`lanePrep`), blink for
    3.4 s total, slide laterally at 2.3 m/s.
- **Near miss** (main.js): passing a car within |Δx| < 4.05 m and |Δz| < 3.4 m at relative
  speed > 9 m/s without contact → combo ×2/x3… (4.5 s window), +25·combo points, HUD toast.
  Reset when the car is 16 m away; AI lane changes never cut across the player's nose.

---

## 8. Effects (`effects.js`)

Two `THREE.Points` pools with vertex colours (one draw call each):
- **Sparks** — 520 particles, additive, gravity −9.8, drag 1.1, size 0.072. Bursts at barrier
  and traffic impact points, biased along the collision normal, plus single sparks while
  scraping a barrier.
- **Tyre smoke** — 220 particles, additive soft sprite, size 1.5, emitted from the rear
  contact patches when lateral slip > 0.22.

---

## 9. Audio (`audio.js`)

`GameAudio` is fully procedural (no files), lazily created on the first user gesture:
- engine: square at 0.5f + saws at f, 2f, 3f (f = rpm/60·2) → tanh waveshaper → lowpass
  (500–2600 Hz, rises with throttle/rpm) → gain → master 0.5 → compressor → destination;
- tyre screech: looping noise → bandpass ~1700 Hz Q 5 → gain gated by `slip`;
- turbo: noise → bandpass ~900 Hz → gain by `boost`, plus faint whistle; speed wind noise;
  reverse whine;
- one-shots: `blowOff(strength)` (bandpass-swept noise burst), `crash(strength)` (55→35 Hz
  sine thump + low-passed noise). Nodes are stopped and disconnected on `ended`.
- `update(state, dt)` is called every frame with `{rpm, throttle, speed, boost, slip, nitro,
  reversing}`; all methods are safe no-ops before `resume()`.

---

## 10. Cameras & controls (`main.js`)

| Key | Action |
|---|---|
| W / ↑ | throttle (RWD) |
| S / ↓ | brake, then reverse when nearly stopped |
| A/D or ←/→ | speed-sensitive steering |
| Space | handbrake (rear μ 0.30 → drift) |
| Shift | nitro boost (+9 kN, flames, FOV kick) |
| C | cycle camera: chase → hood → cockpit |
| T | toggle slow motion (0.25× time scale, smoothed) |
| R | reset car upright (also repairs the body) |
| M | mute |

- **Chase**: pulls back with speed (`5.65 + 0.04·v`), height `2.02 + 0.007·v`, blends the
  look direction between car forward and velocity (0.42) so drifts swing the camera, lerps
  position/look with exponential damping, FOV `57 → 71` with speed/boost, subtle roll and
  shake. Shake decays exponentially; strength scaled by impact velocity.
- **Hood**: local (0, 0.42, −1.05) in car space, FOV 68–78.
- **Cockpit**: driver's eye local (−0.36, 0.50, 0.30), inner shell visible, glass hidden,
  FOV 64–74.

---

## 11. HUD (`hud.js`, `style.css`)

Glassmorphism panels (`backdrop-filter: blur(18px) saturate(150%)`, 1 px white border, 22 px
radius): bottom-left cluster with large KM/H readout, MPH, gear badge, RPM bar (amber→orange,
turns red on redline) and nitro bar; top-right FPS chip, traffic counter, slow-mo chip;
top-centre near-miss combo pill (`NEAR MISS ×N`, score); centre toast animations
(`+ NEAR MISS ×3`, `CRASH −62%`) and a red screen-edge hit flash. `hud.update(state)` runs
every frame but only writes text when rounded values change and animates bars with
`transform: scaleX()` — no layout reads. Start overlay with title, controls grid and
START ENGINE button fades out on start (also resumes audio).

---

## 12. Performance budget & verification

- Draw calls: ~85 world + 6 traffic instanced meshes + ~25 player car parts + 2 particle
  pools + shadow pass ⇒ ≈ 120–150 total; triangles ≈ 250–350 k (car 19 k, traffic 72 × ~1.7 k,
  world ~60 k).
- Memory: textures ~30 MB (2k HDRI + 1k asphalt maps), merged tile geometries minimal.
- Physics: 120 Hz substeps × 4 wheels, zero-allocation goals, O(N²) AI ≈ 5 000 cheap iterations/frame.
- Verified headless Chromium (Playwright 1.65, `channel: chromium`, ANGLE Metal on Apple M5,
  1440×900): **0 console errors, 0 page errors, 0 shader errors**, steady **60 FPS** idle and
  driving (rAF-capped), audio context `running` at 48 kHz.
- Assets: Poly Haven CC0 — HDRI `evening_road_01_puresky` (2k), texture `asphalt_02`
  (diffuse / GL normal / roughness / ARM, 1k). The ARM map is bundled but unused (roughness
  map is used directly).

### Known limits / shortcuts

- `shortcut: flat infinite ground plane at y=0 for suspension raycasts — no jumps, curbs or
  terrain height` (upgrade: heightfield/raycast against tile geometry).
- `shortcut: AI cars are kinematic (no per-car rigid bodies); collisions are resolved with
  impulses on the player only` (upgrade: soft constraints / shared solver).
- `shortcut: deformation is per-vertex push (no mass-spring soft body)` — BeamNG-style
  lattice would need a spring solver; this is a visually similar dent model.
- `shortcut: traffic cars share one body shape with uniform scale variation` (upgrade:
  2–3 silhouettes, e.g. SUV/van).
- `shortcut: no interior rear-view mirror reflections, no dynamic reflections (SSR)`
  (upgrade: planar reflection or SSR pass).
