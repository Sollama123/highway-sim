import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeBufferGeometries as mergeGeometries } from 'three-stdlib'; // utilities via three-stdlib (see ARCHITECTURE §2)

/**
 * Loading / baking utilities for downloaded .glb vehicles.
 *
 * The downloaded models ship with baked world-space geometry (nodes at the
 * origin, dozens of small meshes). For a 60 FPS game we need the opposite:
 * few draw calls, known pivots for wheels, and predictable dimensions.
 * These helpers bake every mesh into a common car-local space, normalise
 * geometry attributes so merging always succeeds, and merge by material.
 */

const loader = new GLTFLoader();

export async function loadGLB(url) {
  const gltf = await loader.loadAsync(url);
  gltf.scene.updateMatrixWorld(true);
  return gltf;
}

/** Clone a mesh geometry, apply its world matrix, keep only position/normal/uv. */
export function bakedGeometry(mesh) {
  const g = mesh.geometry.clone();
  g.applyMatrix4(mesh.matrixWorld);
  return normalizeGeometry(g);
}

/** Make a geometry merge-compatible: non-indexed, position+normal+uv only. */
export function normalizeGeometry(g) {
  let out = g.index ? g.toNonIndexed() : g;
  if (out !== g) g.dispose();
  for (const name of Object.keys(out.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') out.deleteAttribute(name);
  }
  if (!out.attributes.uv) {
    out.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(out.attributes.position.count * 2), 2));
  }
  if (!out.attributes.normal) out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/** Merge a list of geometries (all already normalised) into one, or null. */
export function mergeList(geos) {
  const list = geos.filter(Boolean);
  if (!list.length) return null;
  if (list.length === 1) return list[0];
  const merged = mergeGeometries(list, false);
  for (const g of list) g.dispose();
  return merged;
}

function bucketKey(mat) {
  return mat && mat.name ? mat.name : '';
}

/**
 * Bake every mesh under `root` into per-material buckets.
 * `classify(mesh)` returns a bucket-name suffix (e.g. 'glass') or null to skip
 * the mesh. Returns Map<materialKey, {material, geos:[], meshes:[]}> where the
 * key is the GLTF material name — callers decide what to merge/deform/hide.
 */
export function bakeByMaterial(root, classify) {
  const buckets = new Map();
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    const cls = classify(obj);
    if (cls === null || cls === undefined) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    const key = `${bucketKey(mat)}|${cls}`;
    if (!buckets.has(key)) buckets.set(key, { material: mat, geos: [], meshes: [], cls });
    buckets.get(key).geos.push(bakedGeometry(obj));
    buckets.get(key).meshes.push(obj);
  });
  return buckets;
}

export function mergedMesh(bucket, material) {
  const geo = mergeList(bucket.geos);
  if (!geo) return null;
  return new THREE.Mesh(geo, material || bucket.material);
}

/**
 * Transform a Box3-style {min,max} by a matrix (for baked-space pivots).
 * Works on THREE.Box3.
 */
export function transformBox(box, m) {
  const out = new THREE.Box3(new THREE.Vector3(Infinity, Infinity, Infinity), new THREE.Vector3(-Infinity, -Infinity, -Infinity));
  const v = new THREE.Vector3();
  for (const x of [box.min.x, box.max.x])
    for (const y of [box.min.y, box.max.y])
      for (const z of [box.min.z, box.max.z]) {
        v.set(x, y, z).applyMatrix4(m);
        out.expandByPoint(v);
      }
  return out;
}

/** Centre of the union bounding box of a geometry list. */
export function unionCenter(geos) {
  const box = new THREE.Box3();
  const tmp = new THREE.Box3();
  for (const g of geos) {
    g.computeBoundingBox();
    tmp.copy(g.boundingBox);
    box.union(tmp);
  }
  const centre = box.getCenter(new THREE.Vector3());
  return { box, centre };
}

/**
 * Split a baked "all wheels in one mesh" geometry (CesiumMilkTruck) into the
 * four wheel clusters by quadrant around the bbox centre, and return one
 * wheel geometry recentred on its own axle centre.
 */
export function extractSingleWheel(bakedGeo) {
  const pos = bakedGeo.attributes.position;
  const nor = bakedGeo.attributes.normal;
  const uv = bakedGeo.attributes.uv;
  bakedGeo.computeBoundingBox();
  const c = bakedGeo.boundingBox.getCenter(new THREE.Vector3());
  // First try splitting by X (an axle pair: two wheels side by side). A single
  // wheel must look round in the YZ plane and narrower than it is tall.
  const byX = [[], []];
  const clusters = [[], [], [], []]; // [x<0,z<0],[x<0,z>=0],[x>=0,z<0],[x>=0,z>=0] vertex indices (triangle triplets)
  for (let t = 0; t < pos.count; t += 3) {
    const cx = (pos.getX(t) + pos.getX(t + 1) + pos.getX(t + 2)) / 3;
    const cz = (pos.getZ(t) + pos.getZ(t + 1) + pos.getZ(t + 2)) / 3;
    byX[cx >= c.x ? 1 : 0].push(t, t + 1, t + 2);
    const qi = (cx >= c.x ? 2 : 0) + (cz >= c.z ? 1 : 0);
    clusters[qi].push(t, t + 1, t + 2);
  }
  const clusterBox = (idxs) => {
    const b = new THREE.Box3();
    const v = new THREE.Vector3();
    for (const i of idxs) b.expandByPoint(v.set(pos.getX(i), pos.getY(i), pos.getZ(i)));
    return b;
  };
  let best = null;
  for (const half of byX) {
    if (!half.length) continue;
    const b = clusterBox(half);
    const sx = b.max.x - b.min.x, sy = b.max.y - b.min.y, sz = b.max.z - b.min.z;
    if (sy > 0.05 && sz < 1.35 * sy && sx < sz) { best = half; break; }
  }
  if (!best) {
    best = clusters[0];
    for (const cl of clusters) if (cl.length > best.length) best = cl;
  }
  const n = best.length;
  const out = new THREE.BufferGeometry();
  const take = (attr, size) => {
    const a = new Float32Array(n * size);
    for (let i = 0; i < n; i++) {
      const s = best[i] * size;
      for (let k = 0; k < size; k++) a[i * size + k] = attr.array[s + k];
    }
    return new THREE.BufferAttribute(a, size);
  };
  out.setAttribute('position', take(pos, 3));
  out.setAttribute('normal', take(nor, 3));
  if (uv) out.setAttribute('uv', take(uv, 2));
  out.computeBoundingBox();
  const ctr = out.boundingBox.getCenter(new THREE.Vector3());
  out.translate(-ctr.x, -ctr.y, -ctr.z);
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return { geometry: out, radius: (out.boundingBox.max.y - out.boundingBox.min.y) / 2 };
}

/**
 * Replace a GLTF material with a physical equivalent keeping its maps.
 * Used for traffic: the Kenney colormap is authored rough=1/metal=0 flat
 * shaded; a clearcoat physical material with the same map reads as paint
 * under the HDRI at a fraction of the cost of re-authoring textures.
 */
export function physicalize(material, { roughness = 0.38, metalness = 0.05, clearcoat = 0.6, clearcoatRoughness = 0.25, envMapIntensity = 0.9 } = {}) {
  const m = new THREE.MeshPhysicalMaterial({
    map: material.map || null,
    color: material.color ? material.color.clone() : 0xffffff,
    roughness,
    metalness,
    clearcoat,
    clearcoatRoughness,
    envMapIntensity,
  });
  m.name = material.name;
  return m;
}
