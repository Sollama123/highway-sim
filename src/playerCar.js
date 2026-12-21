import * as THREE from 'three';
import { buildCarGeometry } from './carShape.js';
import { buildWheelGeometries, WHEEL_RADIUS } from './wheel.js';
import { mat4, clamp, radialTexture } from './util.js';

export const COM_HEIGHT = 0.62;
export const WHEEL_X = 0.79;
export const WHEEL_Z_FRONT = -1.42;
export const WHEEL_Z_REAR = 1.38;
export const REST_LENGTH = 0.34;

// wheel order: 0 FL, 1 FR, 2 RL, 3 RR
export const WHEEL_ATTACH = [
  new THREE.Vector3(-WHEEL_X, 0, WHEEL_Z_FRONT),
  new THREE.Vector3(WHEEL_X, 0, WHEEL_Z_FRONT),
  new THREE.Vector3(-WHEEL_X, 0, WHEEL_Z_REAR),
  new THREE.Vector3(WHEEL_X, 0, WHEEL_Z_REAR),
];

function mesh(parent, geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, cast = true) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  m.castShadow = cast;
  parent.add(m);
  return m;
}

export class PlayerCar {
  constructor(scene) {
    this.root = new THREE.Group();
    scene.add(this.root);

    // ---------- materials ----------
    const M = (this.materials = {
      paint: new THREE.MeshPhysicalMaterial({
        color: 0x0d54c4,
        metalness: 0.86,
        roughness: 0.3,
        clearcoat: 1.0,
        clearcoatRoughness: 0.05,
        envMapIntensity: 1.25,
      }),
      glass: new THREE.MeshPhysicalMaterial({
        color: 0x05080f,
        metalness: 0.92,
        roughness: 0.03,
        clearcoat: 1.0,
        clearcoatRoughness: 0.015,
        envMapIntensity: 2.1,
      }),
      trim: new THREE.MeshStandardMaterial({ color: 0x0b0c0f, metalness: 0.25, roughness: 0.55 }),
      head: new THREE.MeshBasicMaterial({ color: new THREE.Color(3.6, 3.3, 2.7) }),
      drl: new THREE.MeshBasicMaterial({ color: new THREE.Color(2.0, 2.5, 3.3) }),
      tail: new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, 0.05, 0.03) }),
      reverse: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.09, 0.09, 0.1) }),
      chrome: new THREE.MeshStandardMaterial({ color: 0xc7ccd3, metalness: 1.0, roughness: 0.12 }),
      plate: new THREE.MeshStandardMaterial({ color: 0xdfe3e6, roughness: 0.6, metalness: 0.0 }),
      interior: new THREE.MeshStandardMaterial({ color: 0x0a0b0e, roughness: 0.9, metalness: 0.1 }),
      tire: new THREE.MeshStandardMaterial({ color: 0x0a0a0c, roughness: 0.93, metalness: 0.0 }),
      rimDark: new THREE.MeshStandardMaterial({ color: 0x15171b, metalness: 0.9, roughness: 0.38 }),
      rimBright: new THREE.MeshStandardMaterial({ color: 0xb9bfc9, metalness: 1.0, roughness: 0.2 }),
    });

    // ---------- body shell (deformable, multi-material) ----------
    this.bodyGeo = buildCarGeometry({ stations: 210, ring: 46, wells: true });
    this.origPositions = this.bodyGeo.attributes.position.array.slice();
    this.body = new THREE.Mesh(this.bodyGeo, [M.paint, M.glass, M.trim]);
    this.body.position.y = -COM_HEIGHT; // sculpt coords are ground-based; root origin is the CoM
    this.body.castShadow = true;
    this.body.receiveShadow = false;
    this.root.add(this.body);

    // inner shell (rendered from the inside only, used by the cockpit camera):
    // paint/trim become a dark headliner, glass groups are skipped so the windows are open
    const innerDark = new THREE.MeshBasicMaterial({ color: 0x101218, side: THREE.BackSide });
    const innerHole = new THREE.MeshBasicMaterial({ visible: false });
    this.innerShell = new THREE.Mesh(this.bodyGeo, [innerDark, innerHole, innerDark]);
    this.innerShell.position.copy(this.body.position);
    this.innerShell.visible = false;
    this.root.add(this.innerShell);

    // ---------- details (ground-based local coords inside an offset group) ----------
    const d = (this.details = new THREE.Group());
    d.position.y = -COM_HEIGHT;
    this.root.add(d);

    // front fascia
    const headGeo = new THREE.BoxGeometry(0.36, 0.06, 0.07);
    mesh(d, headGeo, M.head, -0.52, 0.705, -2.19, 0, 0.16, 0.03);
    mesh(d, headGeo, M.head, 0.52, 0.705, -2.19, 0, -0.16, -0.03);
    const drlGeo = new THREE.BoxGeometry(0.32, 0.018, 0.04);
    mesh(d, drlGeo, M.drl, -0.52, 0.652, -2.215, 0, 0.16, 0.03);
    mesh(d, drlGeo, M.drl, 0.52, 0.652, -2.215, 0, -0.16, -0.03);
    mesh(d, new THREE.BoxGeometry(0.74, 0.13, 0.06), M.trim, 0, 0.575, -2.205);
    mesh(d, new THREE.BoxGeometry(1.3, 0.03, 0.2), M.trim, 0, 0.392, -2.12);
    mesh(d, new THREE.BoxGeometry(0.18, 0.08, 0.05), M.trim, -0.62, 0.5, -2.13, 0, 0.24, 0);
    mesh(d, new THREE.BoxGeometry(0.18, 0.08, 0.05), M.trim, 0.62, 0.5, -2.13, 0, -0.24, 0);

    // rear: slim full-width light bar + corner blocks
    mesh(d, new THREE.BoxGeometry(1.36, 0.045, 0.05), M.tail, 0, 0.80, 2.215);
    const tailGeo = new THREE.BoxGeometry(0.18, 0.07, 0.06);
    mesh(d, tailGeo, M.tail, -0.56, 0.80, 2.208, 0, -0.12, 0);
    mesh(d, tailGeo, M.tail, 0.56, 0.80, 2.208, 0, 0.12, 0);
    const revGeo = new THREE.BoxGeometry(0.15, 0.04, 0.04);
    mesh(d, revGeo, M.reverse, -0.37, 0.728, 2.222, 0, -0.08, 0, false);
    mesh(d, revGeo, M.reverse, 0.37, 0.728, 2.222, 0, 0.08, 0, false);
    mesh(d, new THREE.BoxGeometry(1.16, 0.05, 0.16), M.trim, 0, 0.392, 2.14);
    mesh(d, new THREE.BoxGeometry(0.42, 0.11, 0.02), M.plate, 0, 0.57, 2.232, 0, 0, 0, false);
    const exhaust = new THREE.CylinderGeometry(0.048, 0.052, 0.16, 14);
    exhaust.rotateX(Math.PI / 2);
    mesh(d, exhaust, M.chrome, -0.42, 0.43, 2.2, 0, 0, 0, false);
    mesh(d, exhaust, M.chrome, 0.42, 0.43, 2.2, 0, 0, 0, false);

    // sides
    for (const s of [-1, 1]) {
      mesh(d, new THREE.BoxGeometry(0.05, 0.08, 2.4), M.trim, s * 0.915, 0.375, 0.02, 0, 0, 0, false);
      mesh(d, new THREE.BoxGeometry(0.07, 0.025, 0.05), M.trim, s * 0.94, 0.945, -0.63, 0, 0, 0, false);
      mesh(d, new THREE.BoxGeometry(0.19, 0.085, 0.14), M.paint, s * 1.005, 0.955, -0.62);
      mesh(d, new THREE.BoxGeometry(0.012, 0.062, 0.105), M.chrome, s * 1.103, 0.955, -0.605, 0, 0, 0, false);
      // wheel arch lip flush with the body skin
      const arch = new THREE.TorusGeometry(0.455, 0.03, 8, 26, Math.PI);
      arch.rotateY(Math.PI / 2);
      mesh(d, arch, M.trim, s * 0.945, 0.365, WHEEL_Z_FRONT, 0, 0, 0, false);
      mesh(d, arch, M.trim, s * 0.945, 0.365, WHEEL_Z_REAR, 0, 0, 0, false);
    }

    // interior (visible through the tinted glass, needed for the cockpit camera)
    mesh(d, new THREE.BoxGeometry(1.44, 0.07, 0.42), M.interior, 0, 0.925, -0.74, 0, 0, 0, false);
    mesh(d, new THREE.BoxGeometry(0.48, 0.5, 0.15), M.interior, -0.36, 0.93, 0.3, -0.14, 0, 0, false);
    mesh(d, new THREE.BoxGeometry(0.48, 0.5, 0.15), M.interior, 0.36, 0.93, 0.3, -0.14, 0, 0, false);
    mesh(d, new THREE.BoxGeometry(0.24, 0.14, 0.1), M.interior, -0.36, 1.17, 0.37, -0.14, 0, 0, false);
    mesh(d, new THREE.BoxGeometry(0.24, 0.14, 0.1), M.interior, 0.36, 1.17, 0.37, -0.14, 0, 0, false);
    const swPivot = new THREE.Group();
    swPivot.position.set(-0.36, 0.985, -0.44);
    swPivot.rotation.x = -0.32;
    d.add(swPivot);
    this.steeringWheel = mesh(swPivot, new THREE.TorusGeometry(0.15, 0.019, 8, 26), M.interior, 0, 0, 0, 0, 0, 0, false);
    mesh(swPivot, new THREE.BoxGeometry(0.27, 0.035, 0.025), M.interior, 0, 0, 0, 0, 0, 0, false);

    // ---------- wheels ----------
    const wg = buildWheelGeometries();
    this.wheels = [];
    for (let i = 0; i < 4; i++) {
      const g = new THREE.Group();
      g.rotation.order = 'YXZ';
      const tire = new THREE.Mesh(wg.tire, M.tire);
      tire.castShadow = true;
      g.add(tire);
      g.add(new THREE.Mesh(wg.dark, M.rimDark));
      g.add(new THREE.Mesh(wg.bright, M.rimBright));
      g.position.set(WHEEL_ATTACH[i].x, -0.264, WHEEL_ATTACH[i].z);
      this.root.add(g);
      this.wheels.push(g);
    }

    // ---------- headlight beams ----------
    this.headlights = [];
    for (const s of [-1, 1]) {
      const sl = new THREE.SpotLight(0xfff0d8, 320, 60, 0.42, 0.6, 1.6);
      sl.position.set(s * 0.52, 0.705, -2.16);
      sl.target.position.set(s * 0.9, 0.2, -26);
      d.add(sl);
      d.add(sl.target);
      this.headlights.push(sl);
    }

    // nitro exhaust flames (additive sprites)
    this.flames = [];
    const flameMat = new THREE.MeshBasicMaterial({
      map: radialTexture('rgba(150,205,255,1)', 'rgba(40,90,255,0)', 64, [
        [0, 'rgba(220,240,255,1)'],
        [0.3, 'rgba(110,170,255,0.85)'],
        [1, 'rgba(40,80,255,0)'],
      ]),
      color: new THREE.Color(3.2, 3.0, 3.4),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    for (const s of [-1, 1]) {
      const f = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5), flameMat);
      f.position.set(s * 0.45, 0.415, 2.36);
      f.visible = false;
      d.add(f);
      this.flames.push(f);
    }

    this.brakeLevel = 0;
    this.damageCount = 0;
  }

  /** Permanently dent the body mesh around a world-space impact point. */
  deform(worldPoint, worldDir, strength) {
    if (strength < 0.6) return;
    this.root.updateMatrixWorld(true);
    const lp = this.body.worldToLocal(worldPoint.clone()); // body local == ground-based sculpt coords
    const dir = worldDir.clone().applyQuaternion(this.root.quaternion.clone().invert());
    if (dir.lengthSq() < 1e-6) return;
    dir.normalize();

    const pos = this.bodyGeo.attributes.position;
    const orig = this.origPositions;
    const n = pos.count;
    const R = Math.min(1.8, 0.55 + strength * 0.2);
    const R2 = R * R;
    const baseDepth = Math.min(0.3, strength * 0.07);
    let touched = 0;

    for (let i = 0; i < n; i++) {
      const k = i * 3;
      const dx = orig[k] - lp.x;
      const dy = orig[k + 1] - lp.y;
      const dz = orig[k + 2] - lp.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= R2) continue;
      const f = 1 - Math.sqrt(d2) / R;
      const jitter = 0.6 + 0.8 * Math.abs(Math.sin(i * 12.9898 + this.damageCount * 4.1414));
      const push = baseDepth * f * f * jitter;
      let nx = pos.getX(i) + dir.x * push;
      let ny = pos.getY(i) + dir.y * push;
      let nz = pos.getZ(i) + dir.z * push;
      // keep each vertex within 0.5 m of its original spot and above the ground
      const ox = nx - orig[k];
      const oy = ny - orig[k + 1];
      const oz = nz - orig[k + 2];
      const olen = Math.sqrt(ox * ox + oy * oy + oz * oz);
      if (olen > 0.5) {
        const s = 0.5 / olen;
        nx = orig[k] + ox * s;
        ny = orig[k + 1] + oy * s;
        nz = orig[k + 2] + oz * s;
      }
      ny = Math.max(0.14, ny);
      pos.setXYZ(i, nx, ny, nz);
      touched++;
    }
    if (touched) {
      pos.needsUpdate = true;
      this.bodyGeo.computeVertexNormals();
      this.bodyGeo.computeBoundingSphere();
      this.damageCount++;
    }
  }

  /** Cockpit mode hides the exterior glass and shows the dark inner shell instead. */
  setCockpit(on) {
    this.materials.glass.visible = !on;
    this.innerShell.visible = on;
  }

  resetDamage() {
    this.bodyGeo.attributes.position.array.set(this.origPositions);
    this.bodyGeo.attributes.position.needsUpdate = true;
    this.bodyGeo.computeVertexNormals();
    this.bodyGeo.computeBoundingSphere();
    this.damageCount = 0;
  }

  /** Sync visuals from physics state. */
  update(dt, s) {
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const st = s.wheels[i];
      w.position.y = st.centerY;
      w.rotation.y = st.steer;
      w.rotation.x = -st.spin;
    }
    this.steeringWheel.rotation.z = -s.steer * 2.6;

    // lights
    const braking = s.braking ? 1 : 0;
    this.brakeLevel += (braking - this.brakeLevel) * Math.min(1, dt * 18);
    const b = this.brakeLevel;
    this.materials.tail.color.setRGB(1.1 + 5.6 * b, 0.035 + 0.32 * b, 0.02 + 0.14 * b);
    const r = s.reversing ? 1 : 0;
    this.materials.reverse.color.setRGB(0.09 + 2.7 * r, 0.09 + 2.7 * r, 0.1 + 2.8 * r);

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
