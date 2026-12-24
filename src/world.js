import * as THREE from 'three';
import { GeoBucket, mat4, addCylinderBetween, radialTexture, signTexture, rand, noiseTexture } from './util.js';

export const LANE_W = 3.6;
export const LANES_FWD = [2.4, 6.0, 9.6, 13.2]; // travelling -Z (player direction)
export const LANES_ONC = [-2.4, -6.0, -9.6, -13.2]; // oncoming, travelling +Z
export const TILE_LEN = 120;
export const TILE_COUNT = 8;
export const ROAD_HALF = 16.2;
export const OUTER_BARRIER_X = 15.55; // centre of outer jersey barrier (inner face 15.25)
export const CAR_LIMIT_X = 15.25 - 0.95; // max |x| of car centre before touching the barrier

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function extrudeAlongZ(points, len) {
  const shape = new THREE.Shape();
  points.forEach(([x, y], i) => (i === 0 ? shape.moveTo(x, y) : shape.lineTo(x, y)));
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: len, bevelEnabled: false, steps: 1 });
  g.translate(0, 0, -len / 2);
  return g;
}

function groundPlane(w, l, x, y, z) {
  const g = new THREE.PlaneGeometry(w, l);
  g.rotateX(-Math.PI / 2);
  g.translate(x, y, z);
  return g;
}

export function createWorld(scene, renderer) {
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const texLoader = new THREE.TextureLoader();
  const loadTex = (file, srgb = false) => {
    const t = texLoader.load(`${import.meta.env.BASE_URL}assets/asphalt/${file}`);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = maxAniso;
    t.repeat.set((ROAD_HALF * 2) / 6, TILE_LEN / 6);
    return t;
  };
  const asphaltMap = loadTex('asphalt_diff_1k.jpg', true);
  const asphaltNormal = loadTex('asphalt_normal_1k.jpg');
  const asphaltRough = loadTex('asphalt_rough_1k.jpg');

  const lampTex = radialTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)', 128, [
    [0, 'rgba(255,225,180,0.95)'],
    [0.25, 'rgba(255,190,120,0.5)'],
    [0.6, 'rgba(255,160,90,0.12)'],
    [1, 'rgba(255,150,80,0)'],
  ]);
  const signA = signTexture(['CITY CENTER', '2 mi   ↑   EXIT 24']);
  const signB = signTexture(['NORTH 101', 'AIRPORT  →  EXIT 26']);

  const M = {
    asphalt: new THREE.MeshStandardMaterial({
      map: asphaltMap,
      normalMap: asphaltNormal,
      normalScale: new THREE.Vector2(0.7, 0.7),
      roughnessMap: asphaltRough,
      roughness: 1.0,
      metalness: 0.0,
      color: 0xf4f4f4,
      envMapIntensity: 0.22,
    }),
    lineWhite: new THREE.MeshStandardMaterial({
      color: 0xc9c9b8,
      roughness: 0.85,
      metalness: 0.0,
      envMapIntensity: 0.3,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    lineYellow: new THREE.MeshStandardMaterial({
      color: 0xc79a2e,
      roughness: 0.85,
      metalness: 0.0,
      envMapIntensity: 0.3,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    concrete: new THREE.MeshStandardMaterial({ color: 0x847f76, roughness: 0.96, metalness: 0.0, envMapIntensity: 0.28, bumpMap: noiseTexture(256, 11), bumpScale: 0.6 }),
    metal: new THREE.MeshStandardMaterial({ color: 0x2c3138, roughness: 0.45, metalness: 0.85, envMapIntensity: 0.7 }),
    emissive: new THREE.MeshBasicMaterial({ color: new THREE.Color(3.0, 1.9, 1.0) }),
    glow: new THREE.MeshBasicMaterial({
      map: lampTex,
      color: 0xffb060,
      transparent: true,
      opacity: 0.16,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    }),
    dirt: new THREE.MeshStandardMaterial({ color: 0x4c4036, roughness: 1.0, metalness: 0.0, flatShading: true, envMapIntensity: 0.22 }),
    bush: new THREE.MeshStandardMaterial({ color: 0x1f281b, roughness: 1.0, metalness: 0.0, flatShading: true, envMapIntensity: 0.18 }),
    signA: new THREE.MeshStandardMaterial({
      map: signA,
      emissive: 0xffffff,
      emissiveMap: signA,
      emissiveIntensity: 0.38,
      roughness: 0.55,
      metalness: 0.05,
    }),
    signB: new THREE.MeshStandardMaterial({
      map: signB,
      emissive: 0xffffff,
      emissiveMap: signB,
      emissiveIntensity: 0.38,
      roughness: 0.55,
      metalness: 0.05,
    }),
  };

  // ---------- shared geometry pieces ----------
  const centerBarrierGeo = extrudeAlongZ(
    [
      [-0.6, 0], [0.6, 0], [0.6, 0.07], [0.36, 0.34], [0.30, 0.95],
      [-0.30, 0.95], [-0.36, 0.34], [-0.6, 0.07],
    ],
    TILE_LEN
  );
  const outerBarrierGeo = extrudeAlongZ(
    [[-0.30, 0], [0.30, 0], [0.30, 0.07], [0.16, 0.32], [0.12, 0.95], [-0.12, 0.95], [-0.16, 0.32], [-0.30, 0.07]],
    TILE_LEN
  );
  const asphaltGeo = new THREE.PlaneGeometry(ROAD_HALF * 2, TILE_LEN, 1, 8);
  asphaltGeo.rotateX(-Math.PI / 2);

  function buildCommon() {
    const b = {
      lineWhite: new GeoBucket(),
      lineYellow: new GeoBucket(),
      concrete: new GeoBucket(),
      metal: new GeoBucket(),
      emissive: new GeoBucket(),
      glow: new GeoBucket(),
      dirt: new GeoBucket(),
      bush: new GeoBucket(),
    };

    // ---- lane markings ----
    for (const x of [4.2, 7.8, 11.4, -4.2, -7.8, -11.4]) {
      for (let i = 0; i < 10; i++) {
        b.lineWhite.addRaw(groundPlane(0.15, 4.6, x, 0.012, -TILE_LEN / 2 + 6 + i * 12));
      }
    }
    for (const x of [15.08, -15.08]) b.lineWhite.addRaw(groundPlane(0.16, TILE_LEN, x, 0.012, 0));
    for (const x of [0.86, -0.86]) b.lineYellow.addRaw(groundPlane(0.14, TILE_LEN, x, 0.012, 0));

    // ---- jersey barriers ----
    b.concrete.add(centerBarrierGeo, mat4(0, 0, 0));
    b.concrete.add(outerBarrierGeo, mat4(OUTER_BARRIER_X, 0, 0));
    b.concrete.add(outerBarrierGeo, mat4(-OUTER_BARRIER_X, 0, 0));

    // ---- median double-arm streetlights (4 per tile) ----
    const lampZs = [-45, -15, 15, 45];
    for (const lz of lampZs) {
      addCylinderBetween(b.metal, 0.11, 0.08, new THREE.Vector3(0, 0, lz), new THREE.Vector3(0, 10.4, lz), 8);
      b.metal.add(new THREE.BoxGeometry(0.36, 0.5, 0.36), mat4(0, 0.25, lz));
      for (const s of [-1, 1]) {
        addCylinderBetween(b.metal, 0.06, 0.05, new THREE.Vector3(0, 9.3, lz), new THREE.Vector3(s * 2.1, 10.35, lz), 6);
        addCylinderBetween(b.metal, 0.05, 0.045, new THREE.Vector3(s * 2.1, 10.35, lz), new THREE.Vector3(s * 3.35, 10.42, lz), 6);
        // lamp housing + glowing lens
        b.metal.add(new THREE.BoxGeometry(0.95, 0.10, 0.34), mat4(s * 3.55, 10.42, lz));
        b.emissive.add(new THREE.BoxGeometry(0.78, 0.05, 0.24), mat4(s * 3.55, 10.355, lz));
        // light pool on the asphalt
        b.glow.addRaw(groundPlane(16, 16, s * 4.2, 0.03, lz));
      }
    }

    // ---- outer single-arm streetlights (3 per tile, both sides) ----
    for (const lz of [-30, 0, 30]) {
      for (const s of [-1, 1]) {
        const px = s * 16.35;
        addCylinderBetween(b.metal, 0.10, 0.075, new THREE.Vector3(px, 0, lz), new THREE.Vector3(px, 10.0, lz), 8);
        b.metal.add(new THREE.BoxGeometry(0.34, 0.45, 0.34), mat4(px, 0.22, lz));
        addCylinderBetween(b.metal, 0.055, 0.045, new THREE.Vector3(px, 9.2, lz), new THREE.Vector3(s * 14.6, 10.15, lz), 6);
        addCylinderBetween(b.metal, 0.045, 0.04, new THREE.Vector3(s * 14.6, 10.15, lz), new THREE.Vector3(s * 13.4, 10.22, lz), 6);
        b.metal.add(new THREE.BoxGeometry(0.95, 0.10, 0.34), mat4(s * 13.2, 10.22, lz));
        b.emissive.add(new THREE.BoxGeometry(0.78, 0.05, 0.24), mat4(s * 13.2, 10.155, lz));
        b.glow.addRaw(groundPlane(14, 14, s * 13.0, 0.03, lz));
      }
    }

    // ---- scenery: mesas + scrub (deterministic per tile) ----
    const rng = mulberry32(1337);
    for (let i = 0; i < 3; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      const dist = 260 + rng() * 170;
      const h = 16 + rng() * 22;
      const r = 120 + rng() * 95;
      const g = new THREE.ConeGeometry(r, h, 9, 2);
      // jitter radially with a continuous trig hash of position (shared
      // vertices move together — no cracks, no more perfect cones)
      const gp = g.attributes.position;
      for (let vi = 0; vi < gp.count; vi++) {
        const vx = gp.getX(vi), vy = gp.getY(vi), vz = gp.getZ(vi);
        const n = Math.sin(vx * 0.11 + vy * 0.31) * Math.sin(vz * 0.13 - vy * 0.17) * 0.16
          + Math.sin(vx * 0.031 - vz * 0.047) * 0.22;
        const rad = Math.hypot(vx, vz) || 1;
        gp.setX(vi, vx + (vx / rad) * n * r * 0.14);
        gp.setZ(vi, vz + (vz / rad) * n * r * 0.14);
        gp.setY(vi, vy + Math.sin(vx * 0.07 + vz * 0.09) * h * 0.05);
      }
      g.computeVertexNormals();
      b.dirt.add(g, mat4(side * dist, h / 2 - 3, (rng() - 0.5) * TILE_LEN, 0, rng() * Math.PI, 0, 1, 1, 0.72));
      g.dispose();
    }
    const bushGeo = new THREE.IcosahedronGeometry(1, 0);
    for (let i = 0; i < 46; i++) {
      const side = rng() < 0.5 ? 1 : -1;
      const x = side * (21 + rng() * 30);
      const z = (rng() - 0.5) * TILE_LEN;
      const s = 0.28 + rng() * 0.65;
      b.bush.add(bushGeo, mat4(x, s * 0.4, z, rng(), rng() * 3, rng(), s * 1.5, s * 0.72, s * 1.5));
    }
    bushGeo.dispose();
    return b;
  }

  function buildGantry() {
    const metal = new GeoBucket();
    const signA = new GeoBucket();
    const signB = new GeoBucket();
    const concrete = new GeoBucket();
    for (const s of [-1, 1]) {
      const px = s * 17.6;
      concrete.add(new THREE.BoxGeometry(1.3, 0.6, 1.3), mat4(px, 0.3, 0));
      metal.add(new THREE.BoxGeometry(0.55, 8.8, 0.55), mat4(px, 4.4, 0));
      metal.add(new THREE.BoxGeometry(0.9, 0.35, 0.9), mat4(px, 8.8, 0));
    }
    // truss: top + bottom chords with diagonal bracing
    for (const y of [8.05, 9.35]) metal.add(new THREE.BoxGeometry(36.2, 0.22, 0.22), mat4(0, y, 0));
    for (let x = -16.5; x <= 16.5; x += 3.0) {
      addCylinderBetween(metal, 0.055, 0.055, new THREE.Vector3(x, 8.05, 0), new THREE.Vector3(x + 1.5, 9.35, 0), 5);
      addCylinderBetween(metal, 0.045, 0.045, new THREE.Vector3(x + 1.5, 9.35, 0), new THREE.Vector3(x + 3.0, 8.05, 0), 5);
    }
    // two sign panels per carriageway (forward ones face +Z = approaching player);
    // inner panel CITY CENTER, outer panel NORTH 101 (mirrored for oncoming)
    for (const [x, bucket] of [[4.6, signA], [10.9, signB]]) {
      metal.add(new THREE.BoxGeometry(5.7, 2.45, 0.12), mat4(x, 8.25, 0.24));
      const p = new THREE.PlaneGeometry(5.55, 2.3);
      p.translate(x, 8.25, 0.315);
      bucket.addRaw(p);
    }
    for (const [x, bucket] of [[-4.6, signB], [-10.9, signA]]) {
      metal.add(new THREE.BoxGeometry(5.7, 2.45, 0.12), mat4(x, 8.25, -0.24));
      const p = new THREE.PlaneGeometry(5.55, 2.3);
      p.rotateY(Math.PI);
      p.translate(x, 8.25, -0.315);
      bucket.addRaw(p);
    }
    return {
      metal: metal.build(),
      signA: signA.build(),
      signB: signB.build(),
      concrete: concrete.build(),
    };
  }
  const gantry = buildGantry();

  // ---------- tile factory ----------
  function buildTile() {
    const group = new THREE.Group();

    const road = new THREE.Mesh(asphaltGeo, M.asphalt);
    road.receiveShadow = true;
    group.add(road);

    const common = buildCommon();
    const add = (geo, mat, { cast = false, receive = false } = {}) => {
      if (!geo) return null;
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = cast;
      m.receiveShadow = receive;
      m.matrixAutoUpdate = false;
      group.add(m);
      return m;
    };
    add(common.lineWhite.build(), M.lineWhite);
    add(common.lineYellow.build(), M.lineYellow);
    add(common.concrete.build(), M.concrete, { cast: true, receive: true });
    add(common.metal.build(), M.metal, { cast: true });
    add(common.emissive.build(), M.emissive);
    add(common.glow.build(), M.glow).renderOrder = 2;
    add(common.dirt.build(), M.dirt, { cast: false });
    add(common.bush.build(), M.bush, { cast: true });

    const vg = new THREE.Group();
    const mm = new THREE.Mesh(gantry.metal, M.metal);
    mm.castShadow = true;
    mm.matrixAutoUpdate = false;
    const smA = new THREE.Mesh(gantry.signA, M.signA);
    smA.matrixAutoUpdate = false;
    const smB = new THREE.Mesh(gantry.signB, M.signB);
    smB.matrixAutoUpdate = false;
    const cm = new THREE.Mesh(gantry.concrete, M.concrete);
    cm.castShadow = true;
    cm.matrixAutoUpdate = false;
    vg.add(mm, smA, smB, cm);
    group.add(vg);
    return group;
  }

  // ---------- static ground that follows the player ----------
  const groundGeo = new THREE.PlaneGeometry(1400, 1400, 1, 1);
  groundGeo.rotateX(-Math.PI / 2);
  const groundBump = noiseTexture(256, 23);
  groundBump.repeat.set(80, 80);
  const groundMat = new THREE.MeshStandardMaterial({ color: 0x4c4036, roughness: 1.0, metalness: 0.0, bumpMap: groundBump, bumpScale: 1.2, envMapIntensity: 0.18 });
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.position.y = -0.06;
  ground.receiveShadow = false;
  scene.add(ground);

  // ---------- tile pool ----------
  const tiles = [];
  for (let i = 0; i < TILE_COUNT; i++) {
    const t = buildTile();
    t.position.z = (i - TILE_COUNT / 2 + 0.5) * TILE_LEN;
    applyVariant(t);
    scene.add(t);
    tiles.push(t);
  }

  function applyVariant(tile) {
    // signs are split A/B per panel now (no per-tile variants to toggle)
    void tile;
  }

  const halfSpan = (TILE_COUNT / 2) * TILE_LEN;

  function update(playerPos) {
    for (const t of tiles) {
      if (t.position.z - TILE_LEN / 2 > playerPos.z + halfSpan) {
        t.position.z -= TILE_COUNT * TILE_LEN;
        applyVariant(t);
        t.updateMatrixWorld();
      }
    }
    ground.position.x = playerPos.x;
    ground.position.z = playerPos.z;
  }

  return { update, materials: M, tiles, ground };
}
