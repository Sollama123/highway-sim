import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

export const HDRI_FILE = `${import.meta.env.BASE_URL}assets/hdri/evening_road_01_puresky_2k.hdr`;

/**
 * Dusk environment: Poly Haven HDRI (CC0) -> PMREM for PBR reflections.
 *
 * Lighting budget (the previous rev washed out because every source was
 * summed at full strength: env 0.95 + hemi 0.38 + fill 0.5 + sun 3.4 on top
 * of exposure 1.02). Now the PMREM environment does most of the ambient
 * work at reduced intensity, the sun is the only strong directional, and
 * fill/hemisphere are whispers so shadow sides keep dusk contrast instead
 * of going pale or blowing to white (see ARCHITECTURE.md §3).
 */
export async function createEnvironment(renderer, scene, onProgress) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const hdr = await new HDRLoader().setDataType(THREE.FloatType).loadAsync(HDRI_FILE, (e) => {
    if (onProgress && e.total) onProgress(e.loaded / e.total);
  });
  hdr.mapping = THREE.EquirectangularReflectionMapping;

  // The raw puresky HDRI has a ~50k-nit sun disc that would nuke ACES + bloom.
  // Soft-clamp hot pixels to a saturated-but-bounded range.
  const px = hdr.image?.data;
  if (px && px.length) {
    const hot = 1.15;
    const gain = 0.55;
    for (let i = 0; i < px.length; i += 4) {
      px[i] = Math.min(px[i] * gain, hot);
      px[i + 1] = Math.min(px[i + 1] * gain, hot);
      px[i + 2] = Math.min(px[i + 2] * gain, hot);
    }
    hdr.needsUpdate = true;
  }

  const envRT = pmrem.fromEquirectangular(hdr);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.55;
  scene.background = hdr;
  scene.backgroundIntensity = 0.6;
  scene.backgroundBlurriness = 0.0;
  const skyTurn = -(Math.PI - 0.628);
  scene.backgroundRotation.y = skyTurn;
  scene.environmentRotation.y = skyTurn;

  scene.fog = new THREE.FogExp2(0x655a68, 0.0032);

  // Low dusk sun from the west (left of the driver, who heads toward -Z).
  const sun = new THREE.DirectionalLight(0xffa057, 2.35);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 5;
  sun.shadow.camera.far = 240;
  sun.shadow.camera.left = -46;
  sun.shadow.camera.right = 46;
  sun.shadow.camera.top = 46;
  sun.shadow.camera.bottom = -46;
  sun.shadow.bias = -0.00035;
  sun.shadow.normalBias = 0.03;
  sun.shadow.radius = 3;
  sun.shadow.camera.updateProjectionMatrix();
  scene.add(sun);
  scene.add(sun.target);

  // Faint cool fill from the opposite side — just enough to keep the
  // shadow side readable; the environment does the rest.
  const fill = new THREE.DirectionalLight(0x6c84d8, 0.18);
  fill.position.set(40, 30, 60);
  scene.add(fill);

  const hemi = new THREE.HemisphereLight(0x8f9ce0, 0x2a211c, 0.12);
  scene.add(hemi);

  const sunOffset = new THREE.Vector3(-62, 34, 22);

  return {
    sun,
    fill,
    hemi,
    envRT,
    /** call once per frame with the player position */
    update(playPos) {
      sun.position.copy(playPos).add(sunOffset);
      sun.target.position.set(playPos.x, 0, playPos.z - 10);
      sun.target.updateMatrixWorld();
    },
  };
}
