import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loadGLB, bakedGeometry, normalizeGeometry, extractSingleWheel, physicalize } from './glbCars.js';
import { LANES_FWD, LANES_ONC } from './world.js';
import { rand, clamp } from './util.js';

/**
 * Traffic — 72 AI vehicles rendered from downloaded GLB models as instanced
 * meshes: one InstancedMesh per body type and one per wheel type (7 types,
 * 14 draw calls total for all bodies+wheels, plus 4 shared light-bar pools).
 *
 * Types are Kenney Car Kit GLBs (CC0, ~2k tris, separate wheel meshes) plus
 * the Cesium Milk Truck (CC BY 4.0, textured, wheels extracted from its
 * baked axle-pair mesh). Each type is normalised to real-world target
 * dimensions with a per-axis scale (Kenney models are delivered stubby:
 * e.g. sedan 1.5 x 1.3 x 2.55 m); wheelbase/track/radius come from the
 * measured wheel-node positions. See ARCHITECTURE.md §7.
 */

export const TRAFFIC_COUNT = 72;

const TYPES = [
  { id: 'sedan', file: '/assets/models/kenney-sedan.glb', count: 18, target: { w: 1.86, h: 1.42, l: 4.7 }, wheelR: 0.34 },
  { id: 'suv', file: '/assets/models/kenney-suv.glb', count: 14, target: { w: 1.92, h: 1.66, l: 4.85 }, wheelR: 0.36 },
  { id: 'taxi', file: '/assets/models/kenney-taxi.glb', count: 8, target: { w: 1.86, h: 1.46, l: 4.75 }, wheelR: 0.34 },
  { id: 'van', file: '/assets/models/kenney-van.glb', count: 10, target: { w: 1.98, h: 1.88, l: 5.05 }, wheelR: 0.36 },
  { id: 'hatch', file: '/assets/models/kenney-hatchback-sports.glb', count: 10, target: { w: 1.82, h: 1.36, l: 4.45 }, wheelR: 0.33 },
  { id: 'delivery', file: '/assets/models/kenney-delivery.glb', count: 6, target: { w: 2.02, h: 2.18, l: 5.65 }, wheelR: 0.38 },
  { id: 'milk', file: '/assets/models/cesium-milk-truck.glb', count: 6, target: { w: 2.5, h: 2.39, l: 4.38 }, wheelR: 0.44 },
];

// instanceColour tints multiply the baked colormap/photo texture, so keep
// them near-white (the taxi must stay yellow-ish, hence warm tints only)
const TINTS = [0xffffff, 0xf2f2f2, 0xdfe3e8, 0xc9ced6, 0xffffff, 0xe8e2d4, 0xd4d8dc, 0xbfc7d1];
const TINTS_TAXI = [0xffffff, 0xfff3d9, 0xf5e6bd, 0xffffff];
const TINTS_MILK = [0xffffff, 0xe9e9e9, 0xdcdcdc, 0xffffff];

const LANE_X = [...LANES_FWD, ...LANES_ONC];
const laneDir = (i) => (i < 4 ? -1 : 1);
const laneMin = (i) => (i < 4 ? 0 : 4);
const laneMax = (i) => (i < 4 ? 3 : 7);

const COLD = () => ({
  lane: 0, x: 0, z: 0, dir: -1, speed: 30, cruise: 30, spin: 0, scale: 1, color: 0,
  braking: false, signalDir: 0, signalTimer: 0, lanePrep: 0, cooldown: 4, nearMissed: false, hitCooldown: 0,
  prevZ: 0, typeIdx: 0, slot: 0, halfW: 0.93, halfL: 2.35, wheelR: 0.34,
});

/** Merge small centred boxes into a unit light-bar geometry. */
function lightBarGeo(boxes) {
  const geos = boxes.map(([w, h, d, x, y, z]) => {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.translate(x, y, z);
    g.deleteAttribute('uv');
    return g;
  });
  return mergeGeometries(geos, false);
}

export class Traffic {
  constructor(scene) {
    this.scene = scene;
    this.built = false;
    this.types = []; // filled by build(): {bodyGeo, materials, wheelGeo, wheelMat, dims..., bodyIM, wheelIM}
    this.cars = [];

    // ---- state pool (fixed type assignment per slot) ----
    let slot = 0;
    TYPES.forEach((t, typeIdx) => {
      for (let i = 0; i < t.count; i++) {
        const c = COLD();
        c.typeIdx = typeIdx;
        c.slot = slot++;
        const dir = typeIdx === 0 && i < 4 ? -1 : Math.random() < 0.62 ? -1 : 1;
        this._pickDims(c, t);
        this._initCar(c, dir, -1);
        this.cars.push(c);
      }
    });
    // keep the historical 40/32 forward/oncoming split stable at launch
    this.cars.forEach((c, i) => { c.dir = i < 40 ? -1 : 1; this._initCar(c, c.dir, -1); });

    // scratch
    this._m = new THREE.Matrix4();
    this._m2 = new THREE.Matrix4();
    this._lm = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._q2 = new THREE.Quaternion();
    this._qSpin = new THREE.Quaternion();
    this._qFlip = new THREE.Quaternion();
    this._v = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._c = new THREE.Color();
    this._xAxis = new THREE.Vector3(1, 0, 0);
    this._yAxis = new THREE.Vector3(0, 1, 0);
    this._one = new THREE.Vector3(1, 1, 1);
    this._idQ = new THREE.Quaternion();
    this._lastPlayerZ = -20;
  }

  _pickDims(c, t) {
    c.scale = rand(0.97, 1.03);
    c.halfW = (t.target.w / 2) * c.scale;
    c.halfL = (t.target.l / 2) * c.scale;
    c.wheelR = t.wheelR * c.scale;
  }

  _tintFor(c) {
    const t = TYPES[c.typeIdx];
    const pal = t.id === 'taxi' ? TINTS_TAXI : t.id === 'milk' ? TINTS_MILK : TINTS;
    return pal[Math.floor(rand(0, pal.length))];
  }

  _initCar(c, dir, playerZ) {
    const t = TYPES[c.typeIdx];
    c.dir = dir;
    c.lane = dir === -1 ? Math.floor(rand(0, 4)) : 4 + Math.floor(rand(0, 4));
    c.x = LANE_X[c.lane];
    c.z = dir === -1 && c.lane === 2 ? playerZ - rand(95, 330) : playerZ - rand(45, 330);
    c.cruise = (dir === -1 ? rand(21, 33) : rand(22, 31)) * (t.id === 'delivery' || t.id === 'milk' ? 0.88 : 1);
    const inner = dir === -1 ? 3 - c.lane : c.lane - 4;
    c.cruise += (3 - inner) * 1.2;
    c.speed = c.cruise;
    c.spin = rand(0, 6.28);
    c.signalDir = 0;
    c.signalTimer = 0;
    c.lanePrep = 0;
    c.cooldown = rand(2, 9);
    c.braking = false;
    c.nearMissed = false;
    c.hitCooldown = 0;
    c.prevZ = c.z;
    c.tint = this._tintFor(c);
    c.colorDirty = true;
  }

  _tryLaneChange(car, playerPos) {
    const lo = laneMin(car.lane);
    const hi = laneMax(car.lane);
    const opts = [];
    if (car.lane - 1 >= lo) opts.push(car.lane - 1);
    if (car.lane + 1 <= hi) opts.push(car.lane + 1);
    if (!opts.length) return;
    if (Math.random() < 0.5) opts.reverse();
    for (const cand of opts) {
      const lx = LANE_X[cand];
      let ok = true;
      if (Math.abs(playerPos.x - lx) < 2.6 && Math.abs(playerPos.z - car.z) < 30) continue;
      for (const o of this.cars) {
        if (o === car || o.dir !== car.dir) continue;
        if (Math.abs(o.x - lx) > 2.0) continue;
        const dz = (o.z - car.z) * car.dir;
        if (dz > -14 && dz < 26) { ok = false; break; }
      }
      if (!ok) continue;
      car.lane = cand;
      car.signalDir = Math.sign(lx - car.x) || 1;
      car.signalTimer = 3.4;
      car.lanePrep = 0.55;
      car.cooldown = rand(5, 12);
      break;
    }
  }

  _respawn(car, playerZ, why) {
    const dir = car.dir;
    for (let attempt = 0; attempt < 5; attempt++) {
      const lane = dir === -1 ? Math.floor(rand(0, 4)) : 4 + Math.floor(rand(0, 4));
      const lx = LANE_X[lane];
      const z = why === 'behind' ? playerZ - rand(230, 320) : playerZ + rand(50, 110);
      let free = true;
      for (const o of this.cars) {
        if (o === car) continue;
        if (Math.abs(o.x - lx) < 2.2 && Math.abs(o.z - z) < 16) { free = false; break; }
      }
      if (!free) continue;
      car.lane = lane;
      car.x = lx;
      car.z = z;
      car.prevZ = z;
      const t = TYPES[car.typeIdx];
      car.cruise = (dir === -1 ? rand(21, 33) : rand(22, 31)) * (t.id === 'delivery' || t.id === 'milk' ? 0.88 : 1)
        + (3 - (dir === -1 ? 3 - lane : lane - 4)) * 1.2;
      car.speed = car.cruise * rand(0.85, 1);
      this._pickDims(car, t);
      car.tint = this._tintFor(car);
      car.signalDir = 0;
      car.signalTimer = 0;
      car.lanePrep = 0;
      car.cooldown = rand(2, 8);
      car.braking = false;
      car.nearMissed = false;
      car.hitCooldown = 0;
      car.colorDirty = true;
      return;
    }
  }

  // ---------------------------------------------------------- GLB extraction
  async build() {
    for (const t of TYPES) {
      this.types.push(await this._buildType(t));
    }
    this._buildLightPools();
    this.built = true;
    // apply initial tints
    for (const c of this.cars) {
      const ty = this.types[c.typeIdx];
      if (ty) ty.bodyIM.setColorAt(c.slot % ty.count, this._c.setHex(c.tint));
      c.colorDirty = false;
    }
    for (const ty of this.types) if (ty.bodyIM.instanceColor) ty.bodyIM.instanceColor.needsUpdate = true;
  }

  async _buildType(t) {
    const gltf = await loadGLB(t.file);
    const bodyByMat = new Map(); // material -> {material, geos[]}
    const wheelMeshes = []; // {geo, name, centre}
    let wheelMat = null;
    const glassGeos = [];

    gltf.scene.traverse((obj) => {
      if (!obj.isMesh) return;
      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      const matName = mat.name || '';
      const lname = obj.name.toLowerCase();
      const geo = bakedGeometry(obj);
      if (lname.includes('wheel') || matName.toLowerCase() === 'wheels') {
        geo.computeBoundingBox();
        wheelMeshes.push({ geo, name: obj.name, centre: geo.boundingBox.getCenter(new THREE.Vector3()) });
        if (!wheelMat) wheelMat = mat;
        return;
      }
      if (!bodyByMat.has(mat)) bodyByMat.set(mat, { material: mat, geos: [] });
      bodyByMat.get(mat).geos.push(geo);
      if (matName.toLowerCase() === 'glass') glassGeos.push(geo);
    });

    // body bounding box (delivered space)
    const bodyBox = new THREE.Box3();
    for (const b of bodyByMat.values()) for (const g of b.geos) bodyBox.union(g.boundingBox);
    const bodyCentre = bodyBox.getCenter(new THREE.Vector3());

    // ---- figure out which end is the front (delivered space) ----
    let frontZ = 0;
    const frontWheels = wheelMeshes.filter((w) => w.name.toLowerCase().includes('front'));
    if (frontWheels.length) {
      frontZ = frontWheels.reduce((a, w) => a + w.centre.z, 0) / frontWheels.length;
    } else if (glassGeos.length) {
      const gb = new THREE.Box3();
      for (const g of glassGeos) gb.union(g.boundingBox);
      frontZ = gb.getCenter(new THREE.Vector3()).z;
    }
    const flip = frontZ > bodyCentre.z; // front is +Z in delivered space?
    const rotY = flip ? new THREE.Matrix4().makeRotationY(Math.PI) : new THREE.Matrix4();

    // ---- wheel geometry (single wheel, centred, target radius) ----
    let wheelGeo;
    if (wheelMeshes.length && wheelMeshes[0].geo.attributes.position.count > 0 && TYPES_FOUR_WHEELS(t)) {
      wheelGeo = wheelMeshes[0].geo.clone();
      wheelGeo.applyMatrix4(rotY);
      wheelGeo.computeBoundingBox();
      const c = wheelGeo.boundingBox.getCenter(new THREE.Vector3());
      wheelGeo.translate(-c.x, -c.y, -c.z);
    } else {
      const extracted = extractSingleWheel(wheelMeshes[0].geo.clone());
      wheelGeo = extracted.geometry;
      wheelGeo.applyMatrix4(rotY);
    }
    wheelGeo.computeBoundingBox();
    const wRadius0 = (wheelGeo.boundingBox.max.y - wheelGeo.boundingBox.min.y) / 2 || t.wheelR;
    const wScale = t.wheelR / wRadius0;
    wheelGeo.scale(wScale * 0.72, wScale, wScale); // Kenney tyres are fat (0.35 wide vs 0.6 dia) — slim them
    wheelGeo.computeBoundingBox();
    const wheelWidth = wheelGeo.boundingBox.max.x - wheelGeo.boundingBox.min.x;

    // ---- axle positions (delivered -> normalised, front = -Z) ----
    const size = bodyBox.getSize(new THREE.Vector3());
    const sx = t.target.w / size.x, sy = t.target.h / size.y, sz = t.target.l / size.z;
    const normPoint = (p) => new THREE.Vector3(
      (p.x - bodyCentre.x) * sx,
      0,
      (flip ? -(p.z - bodyCentre.z) : (p.z - bodyCentre.z)) * sz
    );
    let azF = -t.target.l * 0.3, azR = t.target.l * 0.3;
    if (wheelMeshes.length > 1) {
      const zs = wheelMeshes.map((w) => normPoint(w.centre).z);
      const sorted = [...zs].sort((a, b) => a - b);
      azF = sorted[0];
      azR = sorted[sorted.length - 1];
      if (Math.abs(azR - azF) < 0.4) { azF = -t.target.l * 0.3; azR = t.target.l * 0.3; }
    }

    // ---- body geometry: flip if needed, per-axis scale to target dims ----
    const perMatGeos = [];
    const materials = [];
    for (const b of bodyByMat.values()) {
      const mergedParts = [];
      for (const g of b.geos) {
        g.applyMatrix4(rotY);
        mergedParts.push(g);
      }
      const one = mergedParts.length === 1 ? mergedParts[0] : mergeGeometries(mergedParts.map(normalizeGeometry), false);
      one.scale(sx, sy, sz);
      // after flip, delivered centre is at z=-(centre) — recompute from geometry below
      perMatGeos.push(one);
      const pm = physicalize(b.material, { roughness: 0.42, clearcoat: 0.75, envMapIntensity: 0.75 });
      pm.color.setHex(0xb4b4b4); // deepen the pastel colormap/photo textures a touch
      materials.push(pm);
    }
    let bodyGeo;
    if (perMatGeos.length === 1) {
      bodyGeo = perMatGeos[0];
    } else {
      bodyGeo = mergeGeometries(perMatGeos, true);
      for (const g of perMatGeos) if (g !== bodyGeo) g.dispose();
    }
    bodyGeo.computeBoundingBox();
    const bc = bodyGeo.boundingBox.getCenter(new THREE.Vector3());
    bodyGeo.translate(-bc.x, -bodyGeo.boundingBox.min.y, -bc.z);
    bodyGeo.computeBoundingBox();
    bodyGeo.computeBoundingSphere();

    const wheelMaterial = wheelMat
      ? physicalize(wheelMat, { roughness: 0.72, metalness: 0.1, clearcoat: 0.15, envMapIntensity: 0.6 })
      : new THREE.MeshStandardMaterial({ color: 0x111114, roughness: 0.9 });

    const trackX = Math.max(0.4, t.target.w / 2 - wheelWidth / 2 + 0.03);

    const bodyIM = new THREE.InstancedMesh(bodyGeo, materials.length === 1 ? materials[0] : materials, t.count);
    bodyIM.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    bodyIM.castShadow = true;
    bodyIM.frustumCulled = false;
    this.scene.add(bodyIM);

    const wheelIM = new THREE.InstancedMesh(wheelGeo, wheelMaterial, t.count * 4);
    wheelIM.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    wheelIM.frustumCulled = false;
    this.scene.add(wheelIM);

    return {
      ...t, bodyGeo, materials, wheelGeo, wheelMaterial, bodyIM, wheelIM,
      frontAxleZ: azF, rearAxleZ: azR, trackX, wheelWidth,
    };
  }

  _buildLightPools() {
    // unit-width light bars; per-car matrices scale/offset them by type dims
    const tailGeo = lightBarGeo([
      [1.3, 0.055, 0.05, 0, 0, 0],
      [0.18, 0.12, 0.05, -0.56, -0.03, 0],
      [0.18, 0.12, 0.05, 0.56, -0.03, 0],
    ]);
    const headGeo = lightBarGeo([
      [0.42, 0.09, 0.06, -0.5, 0, 0],
      [0.42, 0.09, 0.06, 0.5, 0, 0],
    ]);
    const sigGeo = lightBarGeo([[0.11, 0.07, 0.06, 0, 0, 0]]);

    const inst = (geo, mat) => {
      const m = new THREE.InstancedMesh(geo, mat, TRAFFIC_COUNT);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      this.scene.add(m);
      return m;
    };
    this.tailIM = inst(tailGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }));
    this.headIM = inst(headGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(2.9, 2.7, 2.25) }));
    this.sigLIM = inst(sigGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }));
    this.sigRIM = inst(sigGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }));
    const col = new THREE.Color();
    for (let i = 0; i < TRAFFIC_COUNT; i++) {
      this.tailIM.setColorAt(i, col.setRGB(1.3, 0.05, 0.03));
      this.sigLIM.setColorAt(i, col.setRGB(0.06, 0.035, 0.02));
      this.sigRIM.setColorAt(i, col.setRGB(0.06, 0.035, 0.02));
    }
    this.tailIM.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.sigLIM.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.sigRIM.instanceColor.setUsage(THREE.DynamicDrawUsage);
  }

  // ------------------------------------------------------------------- AI/sync
  update(dt, playerPos, time) {
    if (!this.built) return;
    const playerZ = playerPos.z;
    const cars = this.cars;
    const N = cars.length;

    for (let i = 0; i < N; i++) {
      const c = cars[i];
      if (c.dir === -1) {
        if (c.z > playerZ + 115) this._respawn(c, playerZ, 'behind');
        else if (c.z < playerZ - 360) this._respawn(c, playerZ, 'ahead');
      } else {
        if (c.z > playerZ + 120) this._respawn(c, playerZ, 'behind');
        else if (c.z < playerZ - 360) this._respawn(c, playerZ, 'behind');
      }
    }

    for (let i = 0; i < N; i++) {
      const c = cars[i];
      c.hitCooldown = Math.max(0, c.hitCooldown - dt);
      c.prevZ = c.z;

      let leaderGap = 1e9;
      let leaderSpeed = c.cruise;
      for (let j = 0; j < N; j++) {
        const o = cars[j];
        if (o === c || o.dir !== c.dir) continue;
        if (Math.abs(o.x - c.x) > 2.1) continue;
        const gap = (o.z - c.z) * c.dir;
        if (gap > 0 && gap < leaderGap) {
          leaderGap = gap;
          leaderSpeed = o.speed;
        }
      }

      const safeGap = 9 + c.speed * 1.15;
      let desired = c.cruise;
      if (leaderGap < 120) {
        const follow = leaderSpeed + (leaderGap - safeGap) * 0.75;
        desired = Math.min(desired, Math.max(0, follow));
        if (leaderGap < 9) desired = 0;
      }
      const pdx = playerPos.x - c.x;
      const pgap = (playerPos.z - c.z) * c.dir;
      if (Math.abs(pdx) < 2.2 && pgap > 0 && pgap < 55) {
        desired = Math.min(desired, Math.max(0, (pgap - 8) * 1.15));
      }
      c.braking = desired < c.speed - 0.7 || (leaderGap < safeGap * 0.7 && leaderGap < 40);
      const accel = clamp((desired - c.speed) * 1.7, -10, 2.6);
      c.speed = Math.max(0, c.speed + accel * dt);

      c.cooldown -= dt;
      if (c.lanePrep > 0) {
        c.lanePrep -= dt;
      } else if (c.cooldown <= 0 && c.signalDir === 0) {
        this._tryLaneChange(c, playerPos);
      }
      if (c.lanePrep <= 0) {
        const tx = LANE_X[c.lane];
        const dx = tx - c.x;
        const stepX = 2.3 * dt;
        c.x += Math.abs(dx) <= stepX ? dx : Math.sign(dx) * stepX;
      }
      if (c.signalTimer > 0) {
        c.signalTimer -= dt;
        if (c.signalTimer <= 0) c.signalDir = 0;
      }

      c.z += c.dir * c.speed * dt;
      c.spin += (c.speed / c.wheelR) * dt;
    }

    // ----- matrices -----
    const M = this._m, M2 = this._m2, LM = this._lm, q = this._q, q2 = this._q2;
    const V = this._v, S = this._s, C = this._c;
    const blinkPhase = Math.floor(time * 3.4) % 2 === 0;

    for (let i = 0; i < N; i++) {
      const c = cars[i];
      const ty = this.types[c.typeIdx];
      const slot = c.slot % ty.count;
      q.setFromAxisAngle(this._yAxis, c.dir === -1 ? 0 : Math.PI);
      M.compose(V.set(c.x, 0, c.z), q, S.setScalar(c.scale));
      ty.bodyIM.setMatrixAt(slot, M);
      if (c.colorDirty) {
        ty.bodyIM.setColorAt(slot, C.setHex(c.tint));
        if (ty.bodyIM.instanceColor) ty.bodyIM.instanceColor.needsUpdate = true;
        c.colorDirty = false;
      }

      // wheels (FL,FR,RL,RR local; right side flipped so the rim face points out)
      q2.setFromAxisAngle(this._xAxis, -c.spin);
      const wx = ty.trackX, wzF = ty.frontAxleZ, wzR = ty.rearAxleZ;
      const wr = ty.wheelR * 1.0; // geometry already at target radius; car scale is in M
      // flip the LEFT side (verified by close-up screenshot: rim faces were inward)
      const wheelLocal = [
        [-wx, wr, wzF, Math.PI], [wx, wr, wzF, 0],
        [-wx, wr, wzR, Math.PI], [wx, wr, wzR, 0],
      ];
      for (let wIdx = 0; wIdx < 4; wIdx++) {
        const [lx, ly, lz, flipY] = wheelLocal[wIdx];
        const qSpin = new THREE.Quaternion().setFromAxisAngle(this._xAxis, -c.spin);
        if (flipY) qSpin.premultiply(new THREE.Quaternion().setFromAxisAngle(this._yAxis, Math.PI));
        M2.compose(V.set(lx, ly, lz), qSpin, this._one);
        M2.premultiply(M);
        ty.wheelIM.setMatrixAt(slot * 4 + wIdx, M2);
      }

      // light bars (global pools indexed by car index)
      const t = TYPES[c.typeIdx];
      const sxL = (t.target.w / 1.86) * 0.92;
      const tailY = t.target.h * 0.58, headY = t.target.h * 0.54;
      LM.compose(V.set(0, tailY, t.target.l / 2 + 0.02), this._idQ, S.set(sxL, 1, 1)).premultiply(M);
      this.tailIM.setMatrixAt(i, LM);
      LM.compose(V.set(0, headY, -t.target.l / 2 - 0.02), this._idQ, S.set(sxL, 1, 1)).premultiply(M);
      this.headIM.setMatrixAt(i, LM);
      const on = c.signalDir !== 0 && c.signalTimer > 0 && blinkPhase;
      const amber = on ? C.setRGB(5.2, 2.1, 0.16) : C.setRGB(0.06, 0.035, 0.02);
      const sigSide = (side) => Math.sign(side) * (t.target.w / 2 - 0.24 * sxL);
      if (c.signalDir < 0) {
        this.sigLIM.setColorAt(i, amber); this.sigRIM.setColorAt(i, C.setRGB(0.06, 0.035, 0.02));
      } else if (c.signalDir > 0) {
        this.sigLIM.setColorAt(i, C.setRGB(0.06, 0.035, 0.02)); this.sigRIM.setColorAt(i, amber);
      } else {
        this.sigLIM.setColorAt(i, amber); this.sigRIM.setColorAt(i, amber);
      }
      LM.compose(V.set(sigSide(-1), headY, -t.target.l / 2 - 0.02), this._idQ, this._one).premultiply(M);
      this.sigLIM.setMatrixAt(i, LM);
      LM.compose(V.set(sigSide(1), headY, -t.target.l / 2 - 0.02), this._idQ, this._one).premultiply(M);
      this.sigRIM.setMatrixAt(i, LM);

      if (c.braking) this.tailIM.setColorAt(i, C.setRGB(5.6, 0.24, 0.1));
      else this.tailIM.setColorAt(i, C.setRGB(1.3, 0.05, 0.03));
    }

    for (const ty of this.types) {
      ty.bodyIM.instanceMatrix.needsUpdate = true;
      ty.wheelIM.instanceMatrix.needsUpdate = true;
    }
    this.tailIM.instanceMatrix.needsUpdate = true;
    this.tailIM.instanceColor.needsUpdate = true;
    this.headIM.instanceMatrix.needsUpdate = true;
    this.sigLIM.instanceMatrix.needsUpdate = true;
    this.sigLIM.instanceColor.needsUpdate = true;
    this.sigRIM.instanceMatrix.needsUpdate = true;
    this.sigRIM.instanceColor.needsUpdate = true;
  }
}

function TYPES_FOUR_WHEELS(t) {
  // Kenney GLBs ship one mesh per wheel; the MilkTruck ships axle-pair meshes.
  return t.id !== 'milk';
}
