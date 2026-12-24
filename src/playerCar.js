import * as THREE from 'three';
import { buildCarGeometry } from './carShape.js';
import { buildWheelGeometries, WHEEL_RADIUS } from './wheel.js';
import { loadGLB, bakedGeometry, mergeList, unionCenter } from './glbCars.js';
import { radialTexture } from './util.js';

/**
 * Player car — the Khronos "Car Concept" GLB (CC BY 4.0), normalised into the
 * physics frame (forward = -Z, origin at CoM, ground-based model coords in
 * `bodyGroup`). Measured source data (see ARCHITECTURE.md §5):
 *   glTF bounds 2.72 x 1.31 x 4.36 m, front = +Z, wheel centres
 *   FL(0.975,0.384,1.486) FR(-0.977,0.384,1.484) RL(0.983,0.384,-1.314) RR(-0.982,0.384,-1.314)
 *   (L = +X in glTF space), ground at y ~ -0.159.
 * The model is scaled x0.8 and Ry(pi)-flipped so the tuned suspension keeps
 * working: wheelbase 2.24 m, track 1.56 m, tyre radius ~0.40 m.
 *
 * If the GLB fails to load, a condensed procedural fallback (the previous
 * loft body) is built so the game still runs — see buildFallback().
 */
export const COM_HEIGHT = 0.55;
export const WHEEL_X = 0.78;
export const WHEEL_Z_FRONT = -1.12;
export const WHEEL_Z_REAR = 1.12;
export const REST_LENGTH = 0.32;

// wheel order: 0 FL, 1 FR, 2 RL, 3 RR (left = -X with forward -Z)
export const WHEEL_ATTACH = [
  new THREE.Vector3(-WHEEL_X, 0, WHEEL_Z_FRONT),
  new THREE.Vector3(WHEEL_X, 0, WHEEL_Z_FRONT),
  new THREE.Vector3(-WHEEL_X, 0, WHEEL_Z_REAR),
  new THREE.Vector3(WHEEL_X, 0, WHEEL_Z_REAR),
];

const CAR_MODEL_URL = `${import.meta.env.BASE_URL}assets/models/car-concept.glb`;
const MODEL_SCALE = 0.8;
// equilibrium suspension compression: (m*g/4)/k with m=1400, k=45000 (vehicle.js)
const EXT_REST = (1400 * 9.81 / 4) / 45000;
const CENTER_Y_REST = -(REST_LENGTH - EXT_REST);
// body height at rest: spring equilibrium of the raycast suspension
const POS_Y_REST = WHEEL_RADIUS + REST_LENGTH - EXT_REST;
const WHEEL_GROUPS = ['WheelFrontL', 'WheelFrontR', 'WheelRearL', 'WheelRearR']; // physics FL,FR,RL,RR after Ry(pi)

function inWheelGroup(obj) {
  let o = obj;
  while (o) {
    if (WHEEL_GROUPS.includes(o.name)) return o.name;
    o = o.parent;
  }
  return null;
}

export class PlayerCar {
  constructor(scene) {
    this.scene = scene;
    this.root = new THREE.Group();
    scene.add(this.root);
    this.bodyGroup = new THREE.Group();
    this.bodyGroup.position.y = -COM_HEIGHT; // ground-based model coords inside
    this.root.add(this.bodyGroup);

    this.built = false;
    this.wheels = []; // {group, pivot, offsetY, isFront}
    this.deformables = []; // {geo, orig}
    this.glassMeshes = [];
    this.interiorGroup = null;
    this.steeringGroup = null;
    this.steeringAxis = new THREE.Vector3(0, 0.42, 0.91).normalize();
    this.brakeMats = [];
    this.flames = [];
    this.materials = {};
    this.brakeLevel = 0;
    this.damageCount = 0;
  }

  async build() {
    try {
      await this._buildGLB();
    } catch (err) {
      console.warn('[PlayerCar] GLB load failed, using procedural fallback:', err);
      this._buildFallback();
    }
    this.built = true;
  }

  // ------------------------------------------------------------ GLB player car
  async _buildGLB() {
    const gltf = await loadGLB(CAR_MODEL_URL);
    const root = gltf.scene;

    // glTF -> physics model space: Ry(pi) (front +Z -> -Z), x0.8,
    // wheelbase midpoint (glTF z=0.086) to z=0. The Y lift is derived below
    // from ACTUAL vertex bounds of the tyres: this file's accessor min/max
    // are loose by ~9 cm (RapidPipeline variant export), so any lift based
    // on them leaves the wheels floating below their arches (verified by
    // runtime Box3 measurement — see ARCHITECTURE.md §5).
    const M = new THREE.Matrix4().compose(
      new THREE.Vector3(0, 0, 0.086 * MODEL_SCALE),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI),
      new THREE.Vector3(MODEL_SCALE, MODEL_SCALE, MODEL_SCALE)
    );
    const bakeRaw = (mesh) => {
      const g = bakedGeometry(mesh);
      g.applyMatrix4(M);
      return g;
    };
    // pass 1: tyre bottoms in model space -> ground lift
    let tireBottom = Infinity;
    root.traverse((obj) => {
      if (!obj.isMesh || !inWheelGroup(obj) || obj.name.includes('BrakePad')) return;
      const g = bakeRaw(obj);
      g.computeBoundingBox();
      tireBottom = Math.min(tireBottom, g.boundingBox.min.y);
      g.dispose();
    });
    const liftY = isFinite(tireBottom) ? -tireBottom : 0;
    const bake = (mesh) => {
      const g = bakeRaw(mesh);
      g.translate(0, liftY, 0);
      return g;
    };

    const isSteering = (o) => o.name.startsWith('InteriorSteeringWheel') || o.name === 'InteriorSteeringEmblem';
    const buckets = new Map(); // key -> {material, geos, cls}
    const addTo = (key, material, geo, cls) => {
      if (!buckets.has(key)) buckets.set(key, { material, geos: [], cls });
      buckets.get(key).geos.push(geo);
    };

    const wheelGeos = { WheelFrontL: [], WheelFrontR: [], WheelRearL: [], WheelRearR: [] };
    const wheelRimGeos = { WheelFrontL: [], WheelFrontR: [], WheelRearL: [], WheelRearR: [] };
    const steeringGeos = [];

    root.traverse((obj) => {
      if (!obj.isMesh) return;
      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      const matName = mat.name || '';

      const wg = inWheelGroup(obj);
      if (wg) {
        if (obj.name.includes('BrakePad')) {
          addTo(`static|${matName}`, mat, bake(obj), 'static'); // calipers stay fixed to the body
        } else {
          wheelGeos[wg].push({ geo: bake(obj), material: mat, name: obj.name });
          if (obj.name.includes('Rim')) wheelRimGeos[wg].push(wheelGeos[wg][wheelGeos[wg].length - 1].geo);
        }
        return;
      }
      if (isSteering(obj)) {
        steeringGeos.push({ geo: bake(obj), material: mat });
        return;
      }
      // the wiper mesh alone is 24k of the car's 213k triangles — culled
      if (obj.name.includes('Wipers') && !obj.name.endsWith('Base')) return;

      let cls;
      if (matName === 'Glass' || /Window|Windshield|Rearwindow/i.test(obj.name)) cls = 'glass';
      else if (obj.name.startsWith('Interior')) cls = 'interior';
      else cls = 'body';
      addTo(`${cls}|${matName}`, mat, bake(obj), cls);
    });

    // ---- materials ----
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x0a0f16, metalness: 0.25, roughness: 0.18,
      clearcoat: 1.0, clearcoatRoughness: 0.06, envMapIntensity: 0.5,
    });
    this.materials.glass = glassMat;

    // ---- merged static buckets ----
    this.interiorGroup = new THREE.Group();
    this.interiorGroup.visible = false; // opaque tinted glass hides it from outside
    this.bodyGroup.add(this.interiorGroup);

    for (const [key, bucket] of buckets) {
      const geo = mergeList(bucket.geos);
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, bucket.cls === 'glass' ? glassMat : bucket.material);
      mesh.castShadow = bucket.cls === 'body';
      if (bucket.cls === 'glass') {
        mesh.visible = true;
        this.glassMeshes.push(mesh);
        this.bodyGroup.add(mesh);
      } else if (bucket.cls === 'interior') {
        this.interiorGroup.add(mesh);
      } else {
        this.bodyGroup.add(mesh);
      }
      const matName = bucket.material.name || '';
      if (bucket.cls === 'body' && (matName.startsWith('Paint') || matName === 'Panel Sides')) {
        bucket.material.envMapIntensity = matName.startsWith('Paint 2') ? 0.5 : 1.15;
        if (matName.startsWith('Paint 2')) bucket.material.roughness = 0.45;
        this.deformables.push({ geo, orig: geo.attributes.position.array.slice() });
      }
      if (matName === 'Brakelight') {
        bucket.material.emissive = new THREE.Color(1, 0.05, 0.02);
        bucket.material.emissiveIntensity = 0.8;
        this.brakeMats.push(bucket.material);
        this.materials.tail = bucket.material;
      }
      if (matName === 'Headlight') {
        bucket.material.emissive = new THREE.Color(1, 0.97, 0.9);
        bucket.material.emissiveIntensity = 2.4;
      }
      if (matName === 'Signallight') {
        bucket.material.emissive = new THREE.Color(1, 0.45, 0.05);
        bucket.material.emissiveIntensity = 0.7;
      }
    }

    // ---- wheels (re-pivoted on their measured axle centres) ----
    for (let i = 0; i < 4; i++) {
      const gname = WHEEL_GROUPS[i];
      const parts = wheelGeos[gname];
      if (!parts.length) continue;
      const rimGeos = wheelRimGeos[gname];
      const pivotSrc = rimGeos.length ? rimGeos : parts.map((p) => p.geo);
      const { centre: pivot } = unionCenter(pivotSrc);
      const allBox = new THREE.Box3();
      for (const p of parts) { p.geo.computeBoundingBox(); allBox.union(p.geo.boundingBox); }
      const visualRadius = (allBox.max.y - allBox.min.y) / 2;

      const group = new THREE.Group();
      group.rotation.order = 'YXZ';
      for (const p of parts) {
        p.geo.translate(-pivot.x, -pivot.y, -pivot.z);
        const m = new THREE.Mesh(p.geo, p.material);
        m.castShadow = true;
        group.add(m);
      }
      group.position.set(pivot.x, pivot.y - COM_HEIGHT, pivot.z);
      this.root.add(group);
      this.wheels.push({
        group,
        pivot,
        isFront: i < 2,
        offsetY: visualRadius - POS_Y_REST - CENTER_Y_REST,
      });
    }

    // ---- steering wheel (re-pivoted; turned from cockpit view) ----
    if (steeringGeos.length) {
      const { centre } = unionCenter(steeringGeos.map((s) => s.geo));
      this.steeringGroup = new THREE.Group();
      this.steeringGroup.position.copy(centre);
      for (const s of steeringGeos) {
        s.geo.translate(-centre.x, -centre.y, -centre.z);
        this.steeringGroup.add(new THREE.Mesh(s.geo, s.material));
      }
      this.interiorGroup.add(this.steeringGroup);
    }

    this._buildDetails();
  }

  /** Spotlights, reverse lamps, nitro flames, contact blob — shared by both paths. */
  _buildDetails() {
    const d = this.bodyGroup;

    for (const s of [-1, 1]) {
      const sl = new THREE.SpotLight(0xfff0d8, 110, 55, 0.38, 0.6, 1.9);
      sl.position.set(s * 0.52, 0.62, -1.6);
      sl.target.position.set(s * 0.85, 0.18, -16);
      d.add(sl, sl.target);
    }

    // NOTE: no reverse-light boxes — the GLB taillight panels already carry
    // pale lenses; added slabs read as blank plates on the bumper (verified
    // in screenshot iteration). Brakelight emissive carries brake feedback.

    const flameMat = new THREE.MeshBasicMaterial({
      map: radialTexture('rgba(150,205,255,1)', 'rgba(40,90,255,0)', 64, [
        [0, 'rgba(220,240,255,1)'], [0.3, 'rgba(110,170,255,0.85)'], [1, 'rgba(40,80,255,0)'],
      ]),
      color: new THREE.Color(3.2, 3.0, 3.4),
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    for (const s of [-1, 1]) {
      const f = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5), flameMat);
      f.position.set(s * 0.4, 0.34, 1.74);
      f.visible = false;
      d.add(f);
      this.flames.push(f);
    }
    // soft contact shadow under the car (reinforces the real shadow map)
    const blobMat = new THREE.MeshBasicMaterial({
      map: radialTexture('rgba(0,0,0,0.85)', 'rgba(0,0,0,0)', 128),
      transparent: true, opacity: 0.42, depthWrite: false,
    });
    const blob = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 3.9), blobMat);
    blob.rotation.x = -Math.PI / 2;
    blob.position.y = -COM_HEIGHT + 0.02;
    blob.renderOrder = 1;
    this.root.add(blob);
  }

  // ------------------------------------------------------- procedural fallback
  _buildFallback() {
    const M = (this.materials = {
      paint: new THREE.MeshPhysicalMaterial({ color: 0x9e1020, metalness: 0.75, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 1.15 }),
      glass: new THREE.MeshPhysicalMaterial({ color: 0x0a121e, metalness: 0.9, roughness: 0.05, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.7 }),
      trim: new THREE.MeshStandardMaterial({ color: 0x0b0c0f, roughness: 0.6, metalness: 0.2 }),
      tail: new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 0.05, 0.03) }),
      tire: new THREE.MeshStandardMaterial({ color: 0x0a0a0c, roughness: 0.93 }),
      rim: new THREE.MeshStandardMaterial({ color: 0xb9bfc9, metalness: 1, roughness: 0.25 }),
    });
    this.brakeMats = [M.tail];

    const geo = buildCarGeometry({ stations: 140, ring: 32, wells: true });
    geo.scale(0.78, 0.78, 0.78);
    const body = new THREE.Mesh(geo, [M.paint, M.glass, M.trim]);
    body.castShadow = true;
    this.bodyGroup.add(body);
    this.deformables.push({ geo, orig: geo.attributes.position.array.slice() });
    this.glassMeshes = [body]; // glass material toggled as a whole in cockpit mode
    this._fallbackGlassMats = [M.glass];

    const swim = new THREE.MeshBasicMaterial({ color: 0x101218, side: THREE.BackSide });
    const swimHole = new THREE.MeshBasicMaterial({ visible: false });
    const inner = new THREE.Mesh(geo, [swim, swimHole, swim]);
    inner.visible = false;
    this.bodyGroup.add(inner);
    this._fallbackInner = inner;

    const tail = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.05, 0.05), M.tail);
    tail.position.set(0, 0.68, 1.72);
    this.bodyGroup.add(tail);

    const wg = buildWheelGeometries();
    const tireDisc = new THREE.MeshStandardMaterial({ color: 0x15171b, metalness: 0.85, roughness: 0.4 });
    for (let i = 0; i < 4; i++) {
      const a = WHEEL_ATTACH[i];
      const g = new THREE.Group();
      g.rotation.order = 'YXZ';
      const t = new THREE.Mesh(wg.tire, M.tire); t.castShadow = true; g.add(t);
      g.add(new THREE.Mesh(wg.dark, tireDisc));
      g.add(new THREE.Mesh(wg.bright, M.rim));
      g.position.set(a.x, a.y - 0.22, a.z);
      this.root.add(g);
      this.wheels.push({ group: g, pivot: a.clone(), isFront: i < 2, offsetY: WHEEL_RADIUS - POS_Y_REST - CENTER_Y_REST });
    }
    this._buildDetails();
  }

  /** Permanently dent the painted panels around a world-space impact point. */
  deform(worldPoint, worldDir, strength) {
    if (strength < 0.6 || !this.deformables.length) return;
    const lp = this.bodyGroup.worldToLocal(worldPoint.clone());
    const dir = worldDir.clone().applyQuaternion(this.root.quaternion.clone().invert());
    if (dir.lengthSq() < 1e-6) return;
    dir.normalize();

    const R = Math.min(1.15, 0.38 + strength * 0.1);
    const R2 = R * R;
    const baseDepth = Math.min(0.15, strength * 0.033);
    let touched = 0;

    for (const { geo, orig } of this.deformables) {
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const k = i * 3;
        const dx = orig[k] - lp.x, dy = orig[k + 1] - lp.y, dz = orig[k + 2] - lp.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= R2) continue;
        const f = 1 - Math.sqrt(d2) / R;
        // continuous low-frequency position jitter: coincident vertices on seams
        // move together, and the wavelength stays smooth on the dense GLB mesh
        // (high-frequency jitter turned the nose into spikes — screenshot-verified)
        const jitter = 0.85 + 0.22 * Math.sin(orig[k] * 9.0 + orig[k + 1] * 5.0 + orig[k + 2] * 11.0 + this.damageCount * 1.7)
          * Math.sin(orig[k] * 4.0 - orig[k + 2] * 7.0);
        const push = baseDepth * f * f * jitter;
        let nx = pos.getX(i) + dir.x * push;
        let ny = pos.getY(i) + dir.y * push;
        let nz = pos.getZ(i) + dir.z * push;
        const ox = nx - orig[k], oy = ny - orig[k + 1], oz = nz - orig[k + 2];
        const olen = Math.sqrt(ox * ox + oy * oy + oz * oz);
        if (olen > 0.3) {
          const s = 0.3 / olen;
          nx = orig[k] + ox * s; ny = orig[k + 1] + oy * s; nz = orig[k + 2] + oz * s;
        }
        ny = Math.max(0.08, ny);
        pos.setXYZ(i, nx, ny, nz);
        touched++;
      }
      if (touched) {
        pos.needsUpdate = true;
        geo.computeVertexNormals();
        geo.computeBoundingSphere();
      }
    }
    if (touched) this.damageCount++;
  }

  /** Cockpit mode hides the exterior glass and shows the interior instead. */
  setCockpit(on) {
    if (this._fallbackGlassMats) {
      for (const m of this._fallbackGlassMats) m.visible = !on;
      if (this._fallbackInner) this._fallbackInner.visible = on;
      return;
    }
    for (const m of this.glassMeshes) m.visible = !on;
    if (this.interiorGroup) this.interiorGroup.visible = on;
  }

  resetDamage() {
    for (const { geo, orig } of this.deformables) {
      geo.attributes.position.array.set(orig);
      geo.attributes.position.needsUpdate = true;
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
    }
    this.damageCount = 0;
  }

  /** Sync visuals from physics state. */
  update(dt, s) {
    if (!this.built) return;
    for (let i = 0; i < this.wheels.length; i++) {
      const w = this.wheels[i];
      const st = s.wheels[i];
      w.group.position.set(w.pivot.x, st.centerY + w.offsetY, w.pivot.z);
      w.group.rotation.y = st.steer;
      w.group.rotation.x = -st.spin;
    }
    if (this.steeringGroup) {
      this.steeringGroup.quaternion.setFromAxisAngle(this.steeringAxis, -s.steer * 2.4);
    }

    const braking = s.braking ? 1 : 0;
    this.brakeLevel += (braking - this.brakeLevel) * Math.min(1, dt * 18);
    const b = this.brakeLevel;
    for (const m of this.brakeMats) m.emissiveIntensity = 0.8 + 5.2 * b;
    if (this.materials.reverse) {
      const r = s.reversing ? 1 : 0;
      this.materials.reverse.color.setRGB(0.09 + 2.7 * r, 0.09 + 2.7 * r, 0.1 + 2.8 * r);
    }
    const nitro = !!s.nitroActive;
    for (const f of this.flames) {
      f.visible = nitro;
      if (nitro) {
        const k = 0.55 + Math.random() * 0.75;
        f.scale.set(k, k, k);
      }
    }
  }
}

