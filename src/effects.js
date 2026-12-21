import * as THREE from 'three';
import { radialTexture } from './util.js';

/** Pooled GPU particle system rendered as THREE.Points (one draw call). */
export class ParticlePool {
  constructor(scene, { count = 400, size = 0.12, additive = true, gravity = -9.8, drag = 1.4, map, growth = 0 }) {
    this.count = count;
    this.gravity = gravity;
    this.drag = drag;
    this.growth = growth;
    this.cursor = 0;

    this.pos = new Float32Array(count * 3);
    this.col = new Float32Array(count * 3);
    this.vel = new Float32Array(count * 3);
    this.life = new Float32Array(count);
    this.maxLife = new Float32Array(count);
    this.baseCol = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) this.pos[i * 3 + 1] = -1000;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

    const mat = new THREE.PointsMaterial({
      size,
      map: map || radialTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)'),
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      sizeAttenuation: true,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
    scene.add(this.points);
    this.geo = geo;
  }

  emit(px, py, pz, vx, vy, vz, life, r, g, b) {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.count;
    const k = i * 3;
    this.pos[k] = px; this.pos[k + 1] = py; this.pos[k + 2] = pz;
    this.vel[k] = vx; this.vel[k + 1] = vy; this.vel[k + 2] = vz;
    this.baseCol[k] = r; this.baseCol[k + 1] = g; this.baseCol[k + 2] = b;
    this.col[k] = r; this.col[k + 1] = g; this.col[k + 2] = b;
    this.life[i] = life;
    this.maxLife[i] = life;
  }

  update(dt) {
    const { pos, vel, col, baseCol, life, maxLife, count, gravity, drag } = this;
    const damp = Math.max(0, 1 - drag * dt);
    let any = false;
    for (let i = 0; i < count; i++) {
      if (life[i] <= 0) continue;
      any = true;
      const k = i * 3;
      life[i] -= dt;
      if (life[i] <= 0) {
        pos[k + 1] = -1000;
        col[k] = col[k + 1] = col[k + 2] = 0;
        continue;
      }
      vel[k + 1] += gravity * dt;
      vel[k] *= damp; vel[k + 1] *= damp; vel[k + 2] *= damp;
      pos[k] += vel[k] * dt; pos[k + 1] += vel[k + 1] * dt; pos[k + 2] += vel[k + 2] * dt;
      if (pos[k + 1] < 0.02) {
        pos[k + 1] = 0.02;
        vel[k + 1] *= -0.35;
        vel[k] *= 0.7; vel[k + 2] *= 0.7;
      }
      const f = life[i] / maxLife[i];
      col[k] = baseCol[k] * f;
      col[k + 1] = baseCol[k + 1] * f * f;
      col[k + 2] = baseCol[k + 2] * f * f * f;
    }
    if (any || this._wasAny) {
      this.geo.attributes.position.needsUpdate = true;
      this.geo.attributes.color.needsUpdate = true;
      this._wasAny = any;
    }
  }
}

/** Metallic impact sparks and brake/tyre smoke built on the pool. */
export class Effects {
  constructor(scene) {
    const sparkTex = radialTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)', 64, [
      [0, 'rgba(255,255,255,1)'],
      [0.18, 'rgba(255,230,170,1)'],
      [0.45, 'rgba(255,170,70,0.55)'],
      [1, 'rgba(255,140,40,0)'],
    ]);
    this.sparks = new ParticlePool(scene, { count: 520, size: 0.072, additive: true, gravity: -9.8, drag: 1.1, map: sparkTex });
    const smokeTex = radialTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)', 128, [
      [0, 'rgba(255,255,255,0.75)'],
      [0.45, 'rgba(255,255,255,0.28)'],
      [1, 'rgba(255,255,255,0)'],
    ]);
    this.smoke = new ParticlePool(scene, { count: 220, size: 1.5, additive: true, gravity: 0.5, drag: 2.1, map: smokeTex });
  }

  /** Burst of sparks at a world point, biased along normal. */
  burst(point, normal, n = 28, speed = 9) {
    for (let i = 0; i < n; i++) {
      const rx = (Math.random() - 0.5) * 2;
      const ry = Math.random() * 1.2;
      const rz = (Math.random() - 0.5) * 2;
      const sp = speed * (0.35 + Math.random() * 0.9);
      this.sparks.emit(
        point.x + rx * 0.15, Math.max(0.06, point.y + (Math.random() - 0.3) * 0.25), point.z + rz * 0.15,
        (normal.x * 0.7 + rx) * sp, (ry + 0.25) * sp * 0.7, (normal.z * 0.7 + rz) * sp,
        0.35 + Math.random() * 0.6,
        1.0, 0.62, 0.22
      );
    }
  }

  tireSmoke(point, vel, amount = 1) {
    const n = Math.random() < 0.6 * amount ? 1 : 0;
    for (let i = 0; i < n; i++) {
      this.smoke.emit(
        point.x + (Math.random() - 0.5) * 0.3, 0.12, point.z + (Math.random() - 0.5) * 0.3,
        vel.x * 0.15 + (Math.random() - 0.5) * 1.4, 0.7 + Math.random() * 0.8, vel.z * 0.15 + (Math.random() - 0.5) * 1.4,
        0.9 + Math.random() * 0.7,
        0.16, 0.16, 0.18
      );
    }
  }

  update(dt) {
    this.sparks.update(dt);
    this.smoke.update(dt);
  }
}
