import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const rand = (a = 1, b) => (b === undefined ? Math.random() * a : a + Math.random() * (b - a));
export const randInt = (a, b) => Math.floor(rand(a, b + 1));
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const damp = (current, target, lambda, dt) => lerp(current, target, 1 - Math.exp(-lambda * dt));

/** Smooth 1D profile: keys = [[x, value], ...] sorted by x, cosine-eased between keys. */
export function profile(keys, x) {
  if (x <= keys[0][0]) return keys[0][1];
  const last = keys[keys.length - 1];
  if (x >= last[0]) return last[1];
  for (let i = 0; i < keys.length - 1; i++) {
    const [x0, v0] = keys[i];
    const [x1, v1] = keys[i + 1];
    if (x <= x1) {
      const t = (x - x0) / (x1 - x0);
      const s = 0.5 - 0.5 * Math.cos(Math.PI * t);
      return v0 + (v1 - v0) * s;
    }
  }
  return last[1];
}

/** Collects geometries, applies a transform to each, merges them into one non-indexed geometry. */
export class GeoBucket {
  constructor() {
    this.list = [];
  }
  add(geometry, matrix) {
    let g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    // keep only the attributes every bucket member shares (position, normal, uv)
    for (const name of Object.keys(g.attributes)) {
      if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
    }
    if (!g.attributes.uv) {
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    }
    if (matrix) g.applyMatrix4(matrix);
    this.list.push(g);
    return this;
  }
  /** add a geometry already positioned (no extra matrix) */
  addRaw(geometry) {
    return this.add(geometry, null);
  }
  get count() {
    return this.list.length;
  }
  build() {
    if (!this.list.length) return null;
    const merged = mergeGeometries(this.list, false);
    for (const g of this.list) g.dispose();
    this.list.length = 0;
    merged.computeBoundingSphere();
    return merged;
  }
}

export function mat4(px = 0, py = 0, pz = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz));
  m.compose(new THREE.Vector3(px, py, pz), q, new THREE.Vector3(sx, sy, sz));
  return m;
}

/** Cylinder geometry stretched between two points. */
export function addCylinderBetween(bucket, r1, r2, p1, p2, radialSegments = 8) {
  const dir = new THREE.Vector3().subVectors(p2, p1);
  const len = dir.length();
  const g = new THREE.CylinderGeometry(r2, r1, len, radialSegments, 1, false);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  const mid = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);
  const m = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1));
  bucket.add(g, m);
  g.dispose();
}

/** Soft radial gradient sprite texture drawn on a canvas (cached). */
const canvasTexCache = new Map();
export function radialTexture(inner = 'rgba(255,255,255,1)', outer = 'rgba(255,255,255,0)', size = 128, stops) {
  const key = `${inner}|${outer}|${size}|${stops ? JSON.stringify(stops) : ''}`;
  if (canvasTexCache.has(key)) return canvasTexCache.get(key);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  if (stops) stops.forEach(([o, col]) => g.addColorStop(o, col));
  else {
    g.addColorStop(0, inner);
    g.addColorStop(0.35, inner.replace(/[\d.]+\)$/, '0.55)'));
    g.addColorStop(1, outer);
  }
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  canvasTexCache.set(key, t);
  return t;
}

/** Draws a text sign panel texture (highway guide sign). */
export function signTexture(lines) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0f6b3c';
  ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = '#e8f2ea';
  ctx.lineWidth = 8;
  ctx.strokeRect(10, 10, 492, 236);
  ctx.fillStyle = '#f2f7f2';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((line, i) => {
    ctx.font = `${i === 0 ? '700 64px' : '600 40px'} -apple-system, Helvetica, Arial, sans-serif`;
    ctx.fillText(line, 256, lines.length === 1 ? 128 : 84 + i * 84);
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Tileable-ish value-noise canvas texture (data/bump use; linear space). */
const noiseCache = new Map();
export function noiseTexture(size = 256, seed = 7) {
  const key = `${size}|${seed}`;
  if (noiseCache.has(key)) return noiseCache.get(key);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);
  // layered soft blotches (wrap-drawn so edges roughly tile)
  for (let i = 0; i < 2600; i++) {
    const r = 2 + rnd() * 26;
    const x = rnd() * size, y = rnd() * size;
    const v = rnd() < 0.5 ? 0 : 255;
    const a = 0.03 + rnd() * 0.1;
    for (const [ox, oy] of [[0, 0], [-size, 0], [size, 0], [0, -size], [0, size]]) {
      const g = ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
      g.addColorStop(0, `rgba(${v},${v},${v},${a})`);
      g.addColorStop(1, `rgba(${v},${v},${v},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x + ox, y + oy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  noiseCache.set(key, t);
  return t;
}

/** Numeric formatting for the HUD. */
export const fmt = (n) => Math.round(n).toLocaleString('en-US');
