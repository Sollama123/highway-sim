import * as THREE from 'three';
import { GeoBucket, mat4 } from './util.js';

export const WHEEL_RADIUS = 0.365;
export const WHEEL_WIDTH = 0.29;

/**
 * Wheel pieces (axis = X, centred at origin):
 *  - tire: rounded-shoulder lathe tyre
 *  - dark: rim barrel + brake disc
 *  - bright: rim lip, 5 spokes, hub
 */
export function buildWheelGeometries() {
  const tirePts = [
    [0.2, -0.135], [0.275, -0.145], [0.33, -0.12], [0.355, -0.07], [0.36, -0.02],
    [0.36, 0.02], [0.355, 0.07], [0.33, 0.12], [0.275, 0.145], [0.2, 0.135],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const tire = new LatheGeometry2(tirePts, 44);

  const dark = new GeoBucket();
  const barrel = new THREE.CylinderGeometry(0.225, 0.225, 0.19, 26);
  barrel.rotateZ(Math.PI / 2);
  dark.add(barrel, mat4(0, 0, 0));
  const disc = new THREE.CylinderGeometry(0.185, 0.185, 0.03, 24);
  disc.rotateZ(Math.PI / 2);
  dark.add(disc, mat4(-0.03, 0, 0));
  barrel.dispose();
  disc.dispose();

  const bright = new GeoBucket();
  // rim lip
  const lip = new THREE.TorusGeometry(0.228, 0.018, 8, 28);
  lip.rotateY(Math.PI / 2);
  bright.add(lip, mat4(0.095, 0, 0));
  lip.dispose();
  // spokes
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const m = new THREE.Matrix4().makeRotationX(a).multiply(new THREE.Matrix4().makeTranslation(0.088, 0.115, 0));
    const spoke = new THREE.BoxGeometry(0.05, 0.235, 0.052);
    bright.add(spoke, m);
    spoke.dispose();
  }
  const hub = new THREE.CylinderGeometry(0.062, 0.062, 0.09, 18);
  hub.rotateZ(Math.PI / 2);
  bright.add(hub, mat4(0.085, 0, 0));
  hub.dispose();

  return { tire, dark: dark.build(), bright: bright.build() };
}

function LatheGeometry2(points, segments) {
  const g = new THREE.LatheGeometry(points, segments);
  g.rotateZ(Math.PI / 2); // revolve axis Y -> X
  return g;
}

/** Single geometry (non-indexed) merging tire + rim pieces with 2 material groups (0 = tire, 1 = rim). */
export function buildTrafficWheelGeometry() {
  const { tire, bright } = buildWheelGeometries();
  const t = tire.index ? tire.toNonIndexed() : tire;
  const r = bright.index ? bright.toNonIndexed() : bright;
  const tPos = t.attributes.position.array;
  const rPos = r.attributes.position.array;
  const tNor = t.attributes.normal.array;
  const rNor = r.attributes.normal.array;
  const pos = new Float32Array(tPos.length + rPos.length);
  pos.set(tPos, 0);
  pos.set(rPos, tPos.length);
  const nor = new Float32Array(tNor.length + rNor.length);
  nor.set(tNor, 0);
  nor.set(rNor, tNor.length);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.addGroup(0, tPos.length / 3, 0);
  geo.addGroup(tPos.length / 3, rPos.length / 3, 1);
  geo.computeBoundingSphere();
  return geo;
}
