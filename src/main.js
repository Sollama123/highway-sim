import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createFilmPass } from './filmPass.js';

import { createEnvironment } from './env.js';
import { createWorld, CAR_LIMIT_X, TILE_LEN } from './world.js';
import { PlayerCar, COM_HEIGHT, WHEEL_X } from './playerCar.js';
import { Vehicle } from './vehicle.js';
import { Traffic, TRAFFIC_COUNT } from './traffic.js';
import { Effects } from './effects.js';
import { GameAudio } from './audio.js';
import { Hud } from './hud.js';
import { clamp, damp, rand } from './util.js';

const CAM_NAMES = ['CHASE', 'HOOD', 'COCKPIT'];
const MAX_RPM = 7400;

// ---------------------------------------------------------------- renderer
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', stencil: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap; // r188: PCFSoft removed
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.97;
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(57, window.innerWidth / window.innerHeight, 0.12, 1500);
camera.position.set(9.6, 2.6, 6);

const hud = new Hud();
hud.setLoading('loading HDRI environment…');

// ---------------------------------------------------------------- state
let env, world, car, vehicle, traffic, effects, composer, bloomPass, filmPass;
let audio = new GameAudio();
let ready = false;
let started = false;

let camMode = 0;
let slowmo = false;
let slowTimer = 0;
let timeScale = 1;
let simTime = 0;
let shake = 0;
let whiteFlash = 0;

let combo = 0;
let comboTimer = 0;
let score = 0;

let fpsAvg = 60;
let fpsFrames = 0;
let fpsTime = 0;

let camFov = 57;
let camInit = false;
const camChasePos = new THREE.Vector3();
const camLookSmooth = new THREE.Vector3();
let prevThrottle = 0;

const keys = new Set();

// ---------------------------------------------------------------- boot
async function init() {
  env = await createEnvironment(renderer, scene, (p) => hud.setLoading(`loading HDRI environment… ${Math.round(p * 100)}%`));
  hud.setLoading('building highway…');
  world = createWorld(scene, renderer);
  vehicle = new Vehicle();
  hud.setLoading('loading player car (Car Concept GLB)…');
  car = new PlayerCar(scene);
  await car.build();
  hud.setLoading('loading traffic models…');
  traffic = new Traffic(scene);
  await traffic.build();
  effects = new Effects(scene);

  const composerTarget = new THREE.WebGLRenderTarget(window.innerWidth, window.innerHeight, {
    type: THREE.HalfFloatType,
    samples: 4,
  });
  composer = new EffectComposer(renderer, composerTarget);
  composer.setSize(window.innerWidth, window.innerHeight);
  composer.addPass(new RenderPass(scene, camera));
  bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.22, 0.4, 1.0);
  composer.addPass(bloomPass);
  filmPass = createFilmPass();
  composer.addPass(filmPass);
  composer.addPass(new OutputPass());

  // settle the suspension before the first frame
  for (let i = 0; i < 200; i++) vehicle._substep(1 / 120);
  syncCarVisual(0.016);
  env.update(vehicle.pos);
  world.update(vehicle.pos);
  traffic.update(1 / 60, vehicle.pos, 0);

  hud.setLoading('ready');
  const startBtn = document.getElementById('startBtn');
  if (startBtn) {
    startBtn.disabled = false;
    startBtn.textContent = 'START ENGINE';
  }
  ready = true;
}

function startGame() {
  if (!ready || started) return;
  started = true;
  audio.resume();
  hud.hideOverlay();
  hud.showHint(11);
}

document.getElementById('startBtn')?.addEventListener('click', startGame);
window.addEventListener('keydown', (e) => {
  if (!started && ready && e.code !== 'Tab') startGame();
  keys.add(e.code);
  if (e.repeat) return;
  if (e.code === 'KeyC') {
    camMode = (camMode + 1) % 3;
    car.setCockpit(camMode === 2);
    camInit = false;
  } else if (e.code === 'KeyT') {
    slowmo = !slowmo;
  } else if (e.code === 'KeyR') {
    resetCar();
  } else if (e.code === 'KeyM') {
    audio.setMuted(!audio.ready ? false : !audio._muted);
  }
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

function resetCar() {
  vehicle.reset(vehicle.pos.z);
  car.resetDamage();
  combo = 0;
  comboTimer = 0;
  camInit = false;
}

// ---------------------------------------------------------------- collisions
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _qInv = new THREE.Quaternion();

function damageAt(point, dir, strength) {
  car.deform(point, dir, strength);
  const n = Math.round(clamp(18 + strength * 4, 18, 90));
  effects.burst(point, dir, n, 6 + strength * 0.7);
  shake = Math.min(1.6, shake + strength * 0.07);
  audio.crash(clamp(strength / 16, 0.12, 1));
}

function handleCollisions(dt) {
  const p = vehicle.pos;

  // ---- jersey barriers (outer walls + centre median) ----
  const lim = CAR_LIMIT_X;
  let nx = 0;
  let pen = 0;
  if (p.x > lim) { nx = -1; pen = p.x - lim; }
  else if (p.x < -lim) { nx = 1; pen = -lim - p.x; }
  else if (p.x > 0 && p.x < 1.55) { nx = 1; pen = 1.55 - p.x; }
  else if (p.x < 0 && p.x > -1.55) { nx = -1; pen = p.x + 1.55; }
  if (pen > 0) {
    p.x += nx * pen;
    const vInto = -vehicle.vel.x * nx; // > 0 while still driving into the barrier
    // contact patch on the side of the body facing the barrier
    const cz = clamp(-vehicle.vel.z * 0.04, -1.5, 1.5);
    const contact = _v1.set(p.x - nx * 0.9, p.y - 0.15, p.z + cz);
    if (vInto > 0.4) {
      const imp = _v2.set(nx * vInto * 1.3 * vehicle.mass * 0.75, 0, -vehicle.vel.z * 0.05 * vehicle.mass * 0.2);
      vehicle.applyImpulse(imp, contact);
      damageAt(contact.clone(), _v3.set(nx, 0.15, 0).normalize(), vInto);
    } else {
      vehicle.vel.x = nx * Math.min(0.6, Math.abs(vehicle.vel.x));
    }
    // scraping sparks while grinding along the barrier
    if (Math.abs(vehicle.vel.z) > 5 && Math.random() < 0.55) {
      effects.burst(contact, _v3.set(nx, 0.4, -Math.sign(vehicle.vel.z) * 0.6).normalize(), 1, 4.5);
      shake = Math.min(1.2, shake + 0.012);
    }
  }

  // ---- traffic ----
  _qInv.copy(vehicle.quat).invert();
  const speedAbs = Math.abs(vehicle.speed);
  for (const c of traffic.cars) {
    const dx = c.x - p.x;
    const dz = c.z - p.z;
    if (Math.abs(dx) > 5 || Math.abs(dz) > 7) {
      if (c.nearMissed && Math.abs(dz) > 16) c.nearMissed = false;
      continue;
    }
    // near miss: close pass without touching
    if (!c.nearMissed && c.hitCooldown <= 0 && Math.abs(dx) < 0.92 + c.halfW + 0.85 && Math.abs(dz) < (1.78 + c.halfL) * 0.92) {
      const relVz = Math.abs(vehicle.vel.z - c.dir * c.speed);
      if (relVz > 9) {
        c.nearMissed = true;
        combo = comboTimer > 0 ? combo + 1 : 2;
        comboTimer = 4.5;
        const pts = 25 * combo;
        score += pts;
        hud.nearMiss(combo, score, '+' + pts);
      }
    }

    // OBB overlap in the player's local frame
    _v1.set(dx, 0, dz).applyQuaternion(_qInv);
    const px = 0.92 + c.halfW;
    const pz = 1.78 + c.halfL;
    const ox = px - Math.abs(_v1.x);
    const oz = pz - Math.abs(_v1.z);
    if (ox <= 0 || oz <= 0) continue;

    // separation normal (points from the traffic car toward the player)
    let pen, nWorld;
    if (ox < oz) {
      _v2.set(0, 0, 0);
      _v3.set(-Math.sign(_v1.x) || 1, 0, 0).applyQuaternion(vehicle.quat);
      pen = ox;
    } else {
      _v3.set(0, 0, -Math.sign(_v1.z) || 1).applyQuaternion(vehicle.quat);
      pen = oz;
    }
    nWorld = _v3;
    p.addScaledVector(nWorld, pen * 0.9);
    c.x -= nWorld.x * pen * 0.5;
    c.z -= nWorld.z * pen * 0.1;

    const carVel = _v2.set(0, 0, c.dir * c.speed);
    const rel = _v1.copy(vehicle.vel).sub(carVel);
    const vn = rel.dot(nWorld); // negative = approaching
    if (vn < -0.3) {
      const strength = -vn;
      const contact = new THREE.Vector3().copy(p).lerp(new THREE.Vector3(c.x, p.y, c.z), 0.45);
      contact.y = p.y - 0.04;
      const imp = new THREE.Vector3().copy(nWorld).multiplyScalar(-(1 + 0.26) * vn * vehicle.mass * 0.58);
      vehicle.applyImpulse(imp, contact);
      c.speed *= 0.86;
      if (c.hitCooldown <= 0) {
        c.hitCooldown = 0.7;
        damageAt(contact, nWorld, strength);
        hud.hit(clamp(strength / 15, 0, 1));
        if (strength > 10) slowTimer = Math.max(slowTimer, 0.85);
      }
    }
  }
}

// ---------------------------------------------------------------- visuals sync
function syncCarVisual(dt) {
  car.root.position.copy(vehicle.pos);
  car.root.quaternion.copy(vehicle.quat);
  car.update(dt, {
    wheels: vehicle.wheels,
    steer: vehicle.steer,
    braking: vehicle.braking,
    reversing: vehicle.reversing,
    nitroActive: vehicle.nitroActive,
  });
  // tyre smoke while drifting
  if (vehicle.slip > 0.22 && vehicle.groundedCount >= 3) {
    for (let i = 2; i < 4; i++) {
      const w = vehicle.wheels[i];
      if (!w.grounded) continue;
      _v1.set(w.attach.x, 0, w.attach.z).applyQuaternion(vehicle.quat).add(vehicle.pos);
      effects.tireSmoke(_v1, vehicle.vel, vehicle.slip * 2.2);
    }
  }
}

// ---------------------------------------------------------------- camera
let photo = null; // debug orbit camera: { az, dist, height }

function updateCamera(dt) {
  const q = vehicle.quat;
  const p = vehicle.pos;
  const speed = vehicle.speed;
  const speedAbs = Math.abs(speed);
  const fwd = _v1.set(0, 0, -1).applyQuaternion(q);
  const shakeVec = _v3.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(shake * 0.09 + speedAbs * 0.0006);

  if (photo) {
    camera.position.set(p.x + Math.sin(photo.az) * photo.dist, photo.height, p.z + Math.cos(photo.az) * photo.dist);
    camera.up.set(0, 1, 0);
    camera.lookAt(p.x, photo.lookY ?? 0.65, p.z);
    if (camera.fov !== 38) {
      camera.fov = 38;
      camera.updateProjectionMatrix();
    }
    return;
  }

  if (camMode === 0) {
    // dynamic chase cam: pulls back and widens with speed, swings slightly with steering
    const velDir = vehicle.vel.lengthSq() > 9 ? _v4.copy(vehicle.vel).normalize() : _v4.copy(fwd);
    const dir = _v2.copy(fwd).lerp(velDir, 0.42).normalize();
    const dist = 4.95 + speedAbs * 0.035 + (vehicle.nitroActive ? 0.8 : 0);
    const height = 1.82 + speedAbs * 0.006;
    const desired = new THREE.Vector3().copy(p).addScaledVector(dir, -dist);
    desired.y = height;
    desired.x += -vehicle.steer * 0.5;
    if (!camInit) {
      camChasePos.copy(desired);
      camLookSmooth.copy(p).addScaledVector(fwd, 6);
      camInit = true;
    }
    const k = 1 - Math.exp(-9 * dt);
    camChasePos.lerp(desired, k);
    const look = new THREE.Vector3().copy(p).addScaledVector(fwd, 5.0 + speedAbs * 0.045);
    look.y = 0.66;
    camLookSmooth.lerp(look, 1 - Math.exp(-11 * dt));
    camera.position.copy(camChasePos).add(shakeVec);
    camera.up.set(0, 1, 0);
    camera.lookAt(camLookSmooth);
    camera.rotation.z += (vehicle.steer * speedAbs) * 0.0012 + rand(-1, 1) * shake * 0.012;
    const targetFov = 57 + clamp(speedAbs / 62, 0, 1.3) * 14 + (vehicle.nitroActive ? 6 : 0);
    camFov = damp(camFov, targetFov, 4, dt);
  } else if (camMode === 1) {
    // hood cam
    camera.position.set(0, 0.34, -1.28).applyQuaternion(q).add(p).addScaledVector(shakeVec, 0.6);
    const look = new THREE.Vector3(0, 0.18, -16).applyQuaternion(q).add(p);
    camera.up.set(0, 1, 0).applyQuaternion(q);
    camera.lookAt(look);
    camFov = damp(camFov, 68 + clamp(speedAbs / 62, 0, 1.2) * 10, 5, dt);
  } else {
    // cockpit cam (driver's eye) — window glass hidden, dark inner shell shown
    camera.position.set(0, 0.3, -0.16).applyQuaternion(q).add(p).addScaledVector(shakeVec, 0.8);
    const look = new THREE.Vector3(0, 0.22, -20).applyQuaternion(q).add(p);
    camera.up.set(0, 1, 0).applyQuaternion(q);
    camera.lookAt(look);
    camera.rotation.z += rand(-1, 1) * shake * 0.02;
    camFov = damp(camFov, 64 + clamp(speedAbs / 62, 0, 1.2) * 10, 5, dt);
  }
  if (Math.abs(camera.fov - camFov) > 0.01) {
    camera.fov = camFov;
    camera.updateProjectionMatrix();
  }
}

// ---------------------------------------------------------------- audio state
function updateAudio(dt) {
  const throttle = vehicle.throttle;
  if (prevThrottle > 0.55 && throttle < 0.2 && vehicle.rpm > 3000) audio.blowOff(clamp(vehicle.rpm / 7000, 0.4, 1));
  prevThrottle = throttle;
  audio.update(
    {
      rpm: vehicle.rpm,
      throttle,
      speed: Math.abs(vehicle.speed),
      boost: vehicle.boost,
      slip: Math.abs(vehicle.speed) > 4 ? vehicle.slip : 0,
      nitro: vehicle.nitro,
      reversing: vehicle.reversing,
    },
    dt
  );
}

// ---------------------------------------------------------------- main loop
let lastT = 0;
function frame(now) {
  const t = now / 1000;
  let dt = lastT ? t - lastT : 0.016;
  lastT = t;
  dt = clamp(dt, 0, 0.05);

  // fps
  fpsFrames++;
  fpsTime += dt;
  if (fpsTime >= 0.4) {
    fpsAvg = fpsFrames / fpsTime;
    fpsFrames = 0;
    fpsTime = 0;
  }

  if (ready) {
    // slow-motion state
    slowTimer = Math.max(0, slowTimer - dt);
    timeScale = damp(timeScale, slowmo || slowTimer > 0 ? 0.25 : 1, 7, dt);
    const sdt = dt * timeScale;
    simTime += sdt;

    // inputs (only once the game has started)
    const inp = vehicle.input;
    const active = started;
    inp.up = active && (keys.has('KeyW') || keys.has('ArrowUp'));
    inp.down = active && (keys.has('KeyS') || keys.has('ArrowDown'));
    inp.left = active && (keys.has('KeyA') || keys.has('ArrowLeft'));
    inp.right = active && (keys.has('KeyD') || keys.has('ArrowRight'));
    inp.handbrake = active && keys.has('Space');
    inp.nitro = active && (keys.has('ShiftLeft') || keys.has('ShiftRight'));

    vehicle.step(sdt);
    traffic.update(sdt, vehicle.pos, simTime);
    handleCollisions(dt);
    syncCarVisual(dt);

    // combo timer runs in real time
    if (comboTimer > 0) {
      comboTimer -= dt;
      if (comboTimer <= 0) combo = 0;
    }

    shake = Math.max(0, shake * Math.exp(-4.5 * dt) - 0.01 * dt);
    whiteFlash = Math.max(0, whiteFlash - dt * 2);

    env.update(vehicle.pos);
    world.update(vehicle.pos);
    effects.update(sdt);

    updateCamera(dt);
    updateAudio(dt);

    hud.update({
      speedKmh: vehicle.speedKmh,
      speedMph: vehicle.speedKmh * 0.621371,
      rpm: vehicle.rpm,
      maxRpm: MAX_RPM,
      gear: vehicle.gear === -1 ? 'R' : vehicle.gear === 0 ? 'N' : String(vehicle.gear),
      fps: fpsAvg,
      nitro: vehicle.nitro,
      combo,
      score,
      cameraName: CAM_NAMES[camMode],
      slowmo: slowmo || slowTimer > 0,
      traffic: TRAFFIC_COUNT,
      redline: vehicle.rpm > 6900,
    });
  }

  if (filmPass) filmPass.uniforms.tTime.value = t;
  composer.render();
  requestAnimationFrame(frame);
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  if (composer) composer.setSize(window.innerWidth, window.innerHeight);
});

// debug/verification hook
window.__game = {
  get vehicle() { return vehicle; },
  get car() { return car; },
  get audio() { return audio; },
  get traffic() { return traffic; },
  get ready() { return ready; },
  get fps() { return fpsAvg; },
  get renderer() { return renderer; },
  get scene() { return scene; },
  get started() { return started; },
  start: startGame,
  setCam(m) { camMode = m; camInit = false; if (car) car.setCockpit(m === 2); },
  photo(az, dist = 6.5, height = 1.5, lookY = 0.65) { photo = az === null || az === undefined ? null : { az, dist, height, lookY }; },
};

init().then(() => requestAnimationFrame(frame)).catch((err) => {
  console.error(err);
  hud.setLoading('failed to load: ' + err.message);
});
