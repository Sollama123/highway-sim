import * as THREE from 'three';
import { profile, clamp, smoothstep } from './util.js';

/**
 * Procedural car body sculpted from a lofted lattice (ground-based local coords:
 * z from -2.25 front to +2.25 rear, y=0 at ground, x = width).  The lattice is
 * dense enough (thousands of shared vertices) that the crash deformer can dent it.
 *
 * Material groups: 0 = paint, 1 = glass, 2 = dark trim.
 */

const P_TOP = [
  [-2.25, 0.74], [-2.05, 0.82], [-1.75, 0.885], [-1.25, 0.92], [-0.85, 0.945], [-0.28, 1.32],
  [0.55, 1.335], [0.95, 1.25], [1.38, 1.03], [1.75, 0.99], [2.05, 0.96], [2.25, 0.84],
];
const P_MAXW = [
  [-2.25, 0.76], [-1.9, 0.9], [-1.2, 0.95], [0.0, 0.96], [1.2, 0.95], [1.9, 0.9], [2.25, 0.78],
];
const P_TOPW = [
  [-2.25, 0.66], [-1.8, 0.78], [-0.85, 0.86], [-0.28, 0.64], [0.55, 0.63], [1.38, 0.70], [1.8, 0.78], [2.25, 0.68],
];
const P_BOT = [
  [-2.25, 0.42], [-1.95, 0.36], [-1.5, 0.34], [1.5, 0.34], [1.95, 0.37], [2.25, 0.44],
];

export const WHEEL_WELL_Z = [-1.42, 1.38];
const WELL_R = 0.47;
const WELL_Y = 0.37;

function inWheelWell(x, y, z) {
  if (Math.abs(x) < 0.5) return false;
  for (const wz of WHEEL_WELL_Z) {
    const dy = y - WELL_Y;
    const dz = z - wz;
    if (dy * dy + dz * dz < WELL_R * WELL_R) return true;
  }
  return false;
}

export const topY = (z) => profile(P_TOP, z);
export const botY = (z) => profile(P_BOT, z);
export const maxW = (z) => profile(P_MAXW, z);
export const topW = (z) => profile(P_TOPW, z);

export const CAR_LENGTH = 4.5;
export const CAR_HALF_WIDTH = 0.95;
const N_EXP = 4.0;

function classify(cx, cy, cz, wells = true) {
  const top = topY(cz);
  const bot = botY(cz);
  const ax = Math.abs(cx);

  // dark wheel wells
  if (wells && inWheelWell(cx, cy, cz)) return 2;
  // dark trim: rocker / lower lip, front grille mouth, rear diffuser
  if (cy < bot + 0.075) return 2;
  if (cz < -2.16 && cy < 0.64 && ax < 0.5) return 2;
  if (cz > 2.12 && cy < 0.62) return 2;

  // windshield (upper surface band of the sloping front)
  if (cz > -0.88 && cz < -0.272 && cy > top - 0.115 && ax < 0.78) return 1;
  // rear window
  if (cz > 0.57 && cz < 1.34 && cy > top - 0.125 && ax < 0.68) return 1;
  // side windows, interrupted by the B pillar and bounded by the C pillar
  if (cy > 0.972 && cy < top - 0.07 && ax > 0.28) {
    if ((cz > -0.72 && cz < 0.02) || (cz > 0.14 && cz < 0.84)) return 1;
  }
  return 0;
}

/**
 * Indexed geometry (shared vertices → smooth normals, cheap to deform).
 * Triangles are sorted by material so the 3 groups stay contiguous.
 */
export function buildCarGeometry({ stations = 140, ring = 32, wells = false } = {}) {
  const rows = stations + 1;
  const gridVerts = rows * ring;
  const pos = new Float32Array((gridVerts + 2) * 3);

  for (let i = 0; i < rows; i++) {
    const z = -CAR_LENGTH / 2 + (i / stations) * CAR_LENGTH;
    const top = topY(z);
    const bot = botY(z);
    const mw = maxW(z);
    const tw = topW(z);
    const bw = mw - 0.12;
    const yc = (top + bot) * 0.5;
    const az = Math.abs(z);
    // round off the nose and tail so the caps don't read as flat walls
    const taperH = 1 - 0.22 * smoothstep(2.02, 2.25, az);
    const taperW = 1 - 0.15 * smoothstep(2.04, 2.25, az);
    const h = (top - bot) * 0.5 * taperH;
    for (let j = 0; j < ring; j++) {
      const th = (j / ring) * Math.PI * 2;
      const c = Math.cos(th);
      const s = Math.sin(th);
      const cx = Math.sign(c) * Math.pow(Math.abs(c), 2 / N_EXP);
      const cy = Math.sign(s) * Math.pow(Math.abs(s), 2 / N_EXP);
      const y0 = clamp(yc + ((top - bot) * 0.5) * cy, bot, top);
      const v = (y0 - bot) / (top - bot);
      const w = (v < 0.45 ? bw + (mw - bw) * smoothstep(0, 1, v / 0.45) : mw + (tw - mw) * smoothstep(0, 1, (v - 0.45) / 0.55)) * taperW;
      let x = w * cx;
      const y = yc + h * cy;
      // carve smooth wheel-well pockets into the body sides (player car only)
      if (wells && Math.abs(x) > 0.5) {
        for (const wz of WHEEL_WELL_Z) {
          const dy = y - WELL_Y;
          const dz = z - wz;
          const d = Math.sqrt(dy * dy + dz * dz);
          if (d < WELL_R) {
            const f = smoothstep(WELL_R, WELL_R * 0.5, d);
            x = Math.sign(x) * (Math.abs(x) * (1 - f) + 0.57 * f);
          }
        }
      }
      const k = (i * ring + j) * 3;
      pos[k] = x;
      pos[k + 1] = y;
      pos[k + 2] = z;
    }
  }
  const capF = gridVerts;
  const capR = gridVerts + 1;
  pos[capF * 3] = 0;
  pos[capF * 3 + 1] = (topY(-CAR_LENGTH / 2) + botY(-CAR_LENGTH / 2)) * 0.5;
  pos[capF * 3 + 2] = -CAR_LENGTH / 2;
  pos[capR * 3] = 0;
  pos[capR * 3 + 1] = (topY(CAR_LENGTH / 2) + botY(CAR_LENGTH / 2)) * 0.5;
  pos[capR * 3 + 2] = CAR_LENGTH / 2;

  const vid = (i, j) => i * ring + (((j % ring) + ring) % ring);
  const vert = (idx) => [pos[idx * 3], pos[idx * 3 + 1], pos[idx * 3 + 2]];
  const lists = [[], [], []];

  const push = (a, b, c, mat, centroid) => {
    const m = mat !== undefined ? mat : classify(centroid[0], centroid[1], centroid[2], wells);
    lists[m].push(a, b, c);
  };

  for (let i = 0; i < stations; i++) {
    for (let j = 0; j < ring; j++) {
      const a = vid(i, j), b = vid(i, j + 1), c = vid(i + 1, j), d = vid(i + 1, j + 1);
      const pa = vert(a), pb = vert(b), pc = vert(c), pd = vert(d);
      const c1 = [(pa[0] + pb[0] + pc[0]) / 3, (pa[1] + pb[1] + pc[1]) / 3, (pa[2] + pb[2] + pc[2]) / 3];
      const c2 = [(pb[0] + pd[0] + pc[0]) / 3, (pb[1] + pd[1] + pc[1]) / 3, (pb[2] + pd[2] + pc[2]) / 3];
      push(a, b, c, undefined, c1);
      push(b, d, c, undefined, c2);
    }
  }
  // end caps: front faces -Z, rear faces +Z
  for (let j = 0; j < ring; j++) {
    const a0 = vid(0, j), a1 = vid(0, j + 1);
    const cF = vert(capF);
    const p0 = vert(a0), p1 = vert(a1);
    const cyF = (cF[1] + p0[1] + p1[1]) / 3;
    push(capF, a1, a0, cyF < 0.63 ? 2 : 0, [0, cyF, -CAR_LENGTH / 2]);
    const b0 = vid(stations, j), b1 = vid(stations, j + 1);
    const cR = vert(capR);
    const q0 = vert(b0), q1 = vert(b1);
    const cyR = (cR[1] + q0[1] + q1[1]) / 3;
    push(capR, b0, b1, cyR < 0.58 ? 2 : 0, [0, cyR, CAR_LENGTH / 2]);
  }

  const total = lists[0].length + lists[1].length + lists[2].length;
  const index = new Uint32Array(total);
  let o = 0;
  for (const l of lists) {
    index.set(l, o);
    o += l.length;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  let start = 0;
  for (let m = 0; m < 3; m++) {
    const count = lists[m].length;
    if (count > 0) geo.addGroup(start, count, m);
    start += count;
  }
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}
