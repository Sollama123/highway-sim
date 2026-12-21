import * as THREE from 'three';
import { buildCarGeometry } from './carShape.js';
import { buildTrafficWheelGeometry } from './wheel.js';
import { LANES_FWD, LANES_ONC } from './world.js';
import { rand, clamp } from './util.js';

export const TRAFFIC_COUNT = 72;
const FORWARD_COUNT = 40;

const PAINT_COLORS = [
  0xdcdde0, 0x0b0c0f, 0x8e939a, 0x3b4048, 0x1b2c4f, 0x5c1722, 0x123f31,
  0xd8cfbc, 0x26282c, 0x8a3417, 0xaab0b8, 0x132242, 0xbfc3c7, 0x4b2a5e,
];

const LANE_X = [...LANES_FWD, ...LANES_ONC];
const laneDir = (i) => (i < 4 ? -1 : 1);
const laneMin = (i) => (i < 4 ? 0 : 4);
const laneMax = (i) => (i < 4 ? 3 : 7);

const COLD = () => ({
  lane: 0, x: 0, z: 0, dir: -1, speed: 30, cruise: 30, spin: 0, scale: 1, color: 0,
  braking: false, signalDir: 0, signalTimer: 0, lanePrep: 0, cooldown: 4, nearMissed: false, hitCooldown: 0,
  prevZ: 0,
});

export class Traffic {
  constructor(scene) {
    this.scene = scene;
    this.cars = [];

    // ---------- shared geometry ----------
    const bodyGeo = buildCarGeometry({ stations: 46, ring: 18 });
    const wheelGeo = buildTrafficWheelGeometry();

    const tailGeo = mergeBoxes([
      [1.42, 0.06, 0.05, 0, 0.875, 2.243],
      [0.2, 0.14, 0.05, -0.64, 0.8, 2.222],
      [0.2, 0.14, 0.05, 0.64, 0.8, 2.222],
    ]);
    const headGeo = mergeBoxes([
      [0.4, 0.085, 0.07, -0.57, 0.75, -2.228],
      [0.4, 0.085, 0.07, 0.57, 0.75, -2.228],
    ]);
    const sigLGeo = mergeBoxes([
      [0.09, 0.06, 0.07, -0.79, 0.74, -2.19],
      [0.09, 0.06, 0.05, -0.76, 0.86, 2.225],
    ]);
    const sigRGeo = mergeBoxes([
      [0.09, 0.06, 0.07, 0.79, 0.74, -2.19],
      [0.09, 0.06, 0.05, 0.76, 0.86, 2.225],
    ]);

    // ---------- materials ----------
    const paint = new THREE.MeshPhysicalMaterial({
      color: 0xffffff, metalness: 0.72, roughness: 0.34, clearcoat: 0.85, clearcoatRoughness: 0.09, envMapIntensity: 1.15,
    });
    const glass = new THREE.MeshPhysicalMaterial({
      color: 0x05080f, metalness: 0.6, roughness: 0.04, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 1.9,
    });
    const trim = new THREE.MeshStandardMaterial({ color: 0x0a0b0d, roughness: 0.6, metalness: 0.2 });
    const tire = new THREE.MeshStandardMaterial({ color: 0x0a0a0c, roughness: 0.93 });
    const rim = new THREE.MeshStandardMaterial({ color: 0x9aa0a8, metalness: 1, roughness: 0.3 });
    const tailMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const headMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.9, 2.7, 2.25) });
    const sigMat = new THREE.MeshBasicMaterial({ color: 0xffffff });

    const inst = (geo, mat, count, { cast = false, receive = false } = {}) => {
      const m = new THREE.InstancedMesh(geo, mat, count);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.castShadow = cast;
      m.receiveShadow = receive;
      m.frustumCulled = false;
      scene.add(m);
      return m;
    };

    const N = TRAFFIC_COUNT;
    this.body = inst(bodyGeo, [paint, glass, trim], N, { cast: true });
    this.tail = inst(tailGeo, tailMat, N);
    this.head = inst(headGeo, headMat, N);
    this.sigL = inst(sigLGeo, sigMat, N);
    this.sigR = inst(sigRGeo, sigMat, N);
    this.wheels = new THREE.InstancedMesh(wheelGeo, [tire, rim], N * 4);
    this.wheels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.wheels.frustumCulled = false;
    this.wheels.castShadow = false;
    scene.add(this.wheels);

    // color buffers
    const col = new THREE.Color();
    for (let i = 0; i < N; i++) {
      this.body.setColorAt(i, col.setHex(PAINT_COLORS[i % PAINT_COLORS.length]));
      this.tail.setColorAt(i, col.setRGB(1.3, 0.05, 0.03));
      this.sigL.setColorAt(i, col.setRGB(0.05, 0.03, 0.02));
      this.sigR.setColorAt(i, col.setRGB(0.05, 0.03, 0.02));
    }
    this.tail.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.sigL.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.sigR.instanceColor.setUsage(THREE.DynamicDrawUsage);

    // ---------- car state pool ----------
    for (let i = 0; i < N; i++) {
      const c = COLD();
      this._initCar(c, i < FORWARD_COUNT ? -1 : 1, -1);
      this.cars.push(c);
    }

    // scratch
    this._m = new THREE.Matrix4();
    this._m2 = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._q2 = new THREE.Quaternion();
    this._v = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._c = new THREE.Color();
    this._xAxis = new THREE.Vector3(1, 0, 0);
    this._idQ = new THREE.Quaternion();
    this._one = new THREE.Vector3(1, 1, 1);
    this._lastPlayerZ = -20;
  }

  _initCar(c, dir, playerZ) {
    c.dir = dir;
    c.lane = dir === -1 ? Math.floor(rand(0, 4)) : 4 + Math.floor(rand(0, 4));
    c.x = LANE_X[c.lane];
    // keep the player's own lane clear for a good launch
    c.z = dir === -1 && c.lane === 2 ? playerZ - rand(95, 330) : playerZ - rand(45, 330);
    c.cruise = dir === -1 ? rand(21, 33) : rand(22, 31);
    // inner lanes flow a little faster
    const inner = dir === -1 ? 3 - c.lane : c.lane - 4;
    c.cruise += (3 - inner) * 1.2;
    c.speed = c.cruise;
    c.scale = rand(0.94, 1.1);
    c.color = Math.floor(rand(0, PAINT_COLORS.length));
    c.spin = rand(0, 6.28);
    c.signalDir = 0;
    c.signalTimer = 0;
    c.lanePrep = 0;
    c.cooldown = rand(2, 9);
    c.braking = false;
    c.nearMissed = false;
    c.hitCooldown = 0;
    c.prevZ = c.z;
    this._colorDirty = true;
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
      // check gaps manually so we can tune them
      const lx = LANE_X[cand];
      let ok = true;
      // never cut across the player's nose
      if (Math.abs(playerPos.x - lx) < 2.6 && Math.abs(playerPos.z - car.z) < 30) continue;
      for (const o of this.cars) {
        if (o === car || o.dir !== car.dir) continue;
        if (Math.abs(o.x - lx) > 2.0) continue;
        const dz = (o.z - car.z) * car.dir;
        if (dz > -14 && dz < 26) {
          ok = false;
          break;
        }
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
    // why: 'behind' (fell behind, send ahead) | 'ahead' (too far ahead, bring from behind)
    const dir = car.dir;
    for (let attempt = 0; attempt < 5; attempt++) {
      const lane = dir === -1 ? Math.floor(rand(0, 4)) : 4 + Math.floor(rand(0, 4));
      const lx = LANE_X[lane];
      const z = why === 'behind' ? playerZ - rand(230, 320) : playerZ + rand(50, 110);
      let free = true;
      for (const o of this.cars) {
        if (o === car) continue;
        if (Math.abs(o.x - lx) < 2.2 && Math.abs(o.z - z) < 16) {
          free = false;
          break;
        }
      }
      if (!free) continue;
      car.lane = lane;
      car.x = lx;
      car.z = z;
      car.prevZ = z;
      car.cruise = (dir === -1 ? rand(21, 33) : rand(22, 31)) + (3 - (dir === -1 ? 3 - lane : lane - 4)) * 1.2;
      car.speed = car.cruise * rand(0.85, 1);
      car.scale = rand(0.94, 1.1);
      car.color = Math.floor(rand(0, PAINT_COLORS.length));
      car.signalDir = 0;
      car.signalTimer = 0;
      car.lanePrep = 0;
      car.cooldown = rand(2, 8);
      car.braking = false;
      car.nearMissed = false;
      car.hitCooldown = 0;
      this._colorDirty = true;
      return;
    }
  }

  update(dt, playerPos, time) {
    const playerZ = playerPos.z;
    const cars = this.cars;
    const N = cars.length;

    // ----- recycle -----
    for (let i = 0; i < N; i++) {
      const c = cars[i];
      if (c.dir === -1) {
        if (c.z > playerZ + 115) this._respawn(c, playerZ, 'behind');
        else if (c.z < playerZ - 360) this._respawn(c, playerZ, 'ahead');
      } else {
        if (c.z > playerZ + 120) this._respawn(c, playerZ, 'behind'); // passed: send back ahead
        else if (c.z < playerZ - 360) this._respawn(c, playerZ, 'behind');
      }
    }

    // ----- AI -----
    for (let i = 0; i < N; i++) {
      const c = cars[i];
      c.hitCooldown = Math.max(0, c.hitCooldown - dt);
      c.prevZ = c.z;

      // leader in current lane (same direction)
      let leaderGap = 1e9;
      let leaderSpeed = c.cruise;
      for (let j = 0; j < N; j++) {
        const o = cars[j];
        if (o === c || o.dir !== c.dir) continue;
        if (Math.abs(o.x - c.x) > 2.1) continue;
        const gap = (o.z - c.z) * c.dir; // + when o is ahead of c in its travel direction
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
      // don't rear-end the player either (simple courtesy)
      const pdx = playerPos.x - c.x;
      const pgap = (playerPos.z - c.z) * c.dir;
      if (Math.abs(pdx) < 2.2 && pgap > 0 && pgap < 55) {
        // ease off and stop behind the player instead of rear-ending them
        desired = Math.min(desired, Math.max(0, (pgap - 8) * 1.15));
      }
      c.braking = desired < c.speed - 0.7 || (leaderGap < safeGap * 0.7 && leaderGap < 40);
      const accel = clamp((desired - c.speed) * 1.7, -10, 2.6);
      c.speed = Math.max(0, c.speed + accel * dt);

      // lane-change decisions
      c.cooldown -= dt;
      if (c.lanePrep > 0) {
        c.lanePrep -= dt;
      } else if (c.cooldown <= 0 && c.signalDir === 0) {
        this._tryLaneChange(c, playerPos);
      }
      // lateral motion toward the committed lane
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

      // advance
      c.z += c.dir * c.speed * dt;
      c.spin += (c.speed / 0.36) * dt;
    }

    // ----- matrices -----
    const body = this.body, tail = this.tail, head = this.head, sigL = this.sigL, sigR = this.sigR, wheels = this.wheels;
    const M = this._m, M2 = this._m2, q = this._q, q2 = this._q2;
    const V = this._v, S = this._s, C = this._c;

    if (this._colorDirty) {
      for (let i = 0; i < N; i++) body.setColorAt(i, C.setHex(PAINT_COLORS[cars[i].color]));
      body.instanceColor.needsUpdate = true;
      this._colorDirty = false;
    }

    const blinkPhase = Math.floor(time * 3.4) % 2 === 0;

    for (let i = 0; i < N; i++) {
      const c = cars[i];
      q.setFromAxisAngle(V.set(0, 1, 0), c.dir === -1 ? 0 : Math.PI);
      M.compose(V.set(c.x, 0, c.z), q, S.setScalar(c.scale));
      body.setMatrixAt(i, M);
      tail.setMatrixAt(i, M);
      head.setMatrixAt(i, M);
      sigL.setMatrixAt(i, M);
      sigR.setMatrixAt(i, M);

      // lights via instance colors
      if (c.braking) tail.setColorAt(i, C.setRGB(5.6, 0.24, 0.1));
      else tail.setColorAt(i, C.setRGB(1.25, 0.045, 0.025));
      const on = c.signalDir !== 0 && (c.signalTimer > 0) && blinkPhase;
      const amber = on ? C.setRGB(5.2, 2.1, 0.16) : C.setRGB(0.06, 0.035, 0.02);
      if (c.signalDir < 0) {
        sigL.setColorAt(i, amber);
        sigR.setColorAt(i, C.setRGB(0.06, 0.035, 0.02));
      } else if (c.signalDir > 0) {
        sigL.setColorAt(i, C.setRGB(0.06, 0.035, 0.02));
        sigR.setColorAt(i, amber);
      } else {
        sigL.setColorAt(i, amber);
        sigR.setColorAt(i, amber);
      }

      // wheels
      q2.setFromAxisAngle(this._xAxis, -c.spin);
      for (let wIdx = 0; wIdx < 4; wIdx++) {
        const wx = wIdx % 2 === 0 ? -0.79 : 0.79;
        const wz = wIdx < 2 ? -1.42 : 1.38;
        // local wheel matrix (scale applied through the parent M via matrix product order: M * L)
        M2.compose(V.set(wx, 0.365, wz), q2, this._one);
        M2.premultiply(M);
        wheels.setMatrixAt(i * 4 + wIdx, M2);
      }
    }
    body.instanceMatrix.needsUpdate = true;
    tail.instanceMatrix.needsUpdate = true;
    tail.instanceColor.needsUpdate = true;
    head.instanceMatrix.needsUpdate = true;
    sigL.instanceMatrix.needsUpdate = true;
    sigL.instanceColor.needsUpdate = true;
    sigR.instanceMatrix.needsUpdate = true;
    sigR.instanceColor.needsUpdate = true;
    wheels.instanceMatrix.needsUpdate = true;
  }
}

/** Merge axis-aligned boxes (centred at the given local positions) into one geometry with uv+normal. */
function mergeBoxes(defs) {
  const geos = [];
  for (const [w, h, d, x, y, z] of defs) {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    const ng = g.toNonIndexed();
    g.dispose();
    ng.deleteAttribute('uv');
    geos.push(ng);
  }
  // manual merge (position + normal only)
  let total = 0;
  for (const g of geos) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  let o = 0;
  for (const g of geos) {
    pos.set(g.attributes.position.array, o * 3);
    nor.set(g.attributes.normal.array, o * 3);
    o += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.computeBoundingSphere();
  return out;
}
