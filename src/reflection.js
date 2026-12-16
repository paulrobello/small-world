import * as THREE from "three";
import { state } from "./state.js";
import { LOWFX, MIDFX } from "./lowfx.js";
import { WATER_SURFACE_Y } from "./world-constants.js";

/**
 * Build a sky-only reflection scene by cloning the live sky dome / starfield
 * / aurora / clouds (materials re-bound to the live refs so day/night
 * updates flow through) and rendering into a dedicated render target — only
 * constructed on biomes with `water` set. Call {@link updateWaterReflection}
 * each frame before drawing water, and {@link disposeWaterReflection} on regen.
 * The target is 256x256 (128x128 under LOWFX/MIDFX).
 * @param {object} _biome - unused; kept for call-site symmetry with other `makeX(biome)` factories.
 */
export function makeWaterReflection(_biome) {
  const rt = new THREE.WebGLRenderTarget(
    LOWFX || MIDFX ? 128 : 256,
    LOWFX || MIDFX ? 128 : 256,
    { depthBuffer: false }
  );
  // Preserve the two temporary UUIDs consumed by pre-r187 render targets.
  for (let i = 0; i < 8; i++) Math.random();
  const scene = new THREE.Scene();

  let domeClone = null;
  let starfieldClone = null;
  let auroraClone = null;
  let cloudsClone = null;
  if (state.skyDome) {
    domeClone = state.skyDome.clone();
    // A mirrored view reverses winding. Keep the live dome single-sided.
    const m = state.skyDome.material.clone();
    m.side = THREE.DoubleSide;
    if (state.skyDome.material.uniforms) {
      for (const k of Object.keys(state.skyDome.material.uniforms)) {
        m.uniforms[k] = state.skyDome.material.uniforms[k];
      }
    }
    domeClone.material = m;
    scene.add(domeClone);
  }
  if (state.starfield) {
    starfieldClone = state.starfield.clone();
    starfieldClone.material = state.starfield.material;
    scene.add(starfieldClone);
  }
  if (state.aurora) {
    // Aurora is a group; clone each curtain mesh individually so its shader
    // material (and live uniforms) persist into the reflection scene.
    auroraClone = new THREE.Group();
    state.aurora.traverse((o) => {
      if (o.isMesh && o.material && o.material.uniforms) {
        const m = o.clone();
        // Flatten the curtain's pivot along with the mesh into the clone group.
        o.parent.updateMatrix();
        m.applyMatrix4(o.parent.matrix);
        m.material = o.material;
        auroraClone.add(m);
      }
    });
    scene.add(auroraClone);
  }
  if (state.clouds) {
    // The live shader supplies both drift and tint to the reflection.
    const { geometry, material, renderOrder } = state.clouds;
    cloudsClone = new THREE.Mesh(geometry, material);
    cloudsClone.frustumCulled = false;
    cloudsClone.renderOrder = renderOrder;
    scene.add(cloudsClone);
    // The batch replaces the group. Each former Sprite.clone() allocated
    // UUIDs for the clone and its default material inside the seeded window.
    for (let i = 0; i < geometry.instanceCount * 8; i++) Math.random();
  }

  const camera = new THREE.PerspectiveCamera();
  // Camera.updateMatrixWorld strips scale, including the mirror's negative axis.
  camera.matrixAutoUpdate = false;
  camera.matrixWorldAutoUpdate = false;

  return {
    rt, scene, camera, domeClone, starfieldClone, auroraClone, cloudsClone,
    lastView: new THREE.Matrix4(),
    lastTime: -Infinity,
    paused: false,
    autoCycle: false,
    manualDayFactor: 0,
    ambientBoost: 0,
  };
}

/**
 * Tear down a reflection target built by {@link makeWaterReflection}. Must
 * run before the live sky materials it references are disposed at regen
 * time — clearing the scene and dropping clone refs makes any stray future
 * `updateWaterReflection` call a no-op instead of a GPU read of disposed
 * resources.
 * @param {ReturnType<typeof makeWaterReflection>|null} refl
 */
export function disposeWaterReflection(refl) {
  if (!refl) return;
  // domeClone.material is a genuine clone (side: DoubleSide, see
  // makeWaterReflection) built only for this reflection scene — unlike
  // starfield/aurora/cloud clones, which reuse the live material by
  // reference and must NOT be disposed here. Dispose it before clearing.
  if (refl.domeClone && refl.domeClone.material) refl.domeClone.material.dispose();
  if (refl.scene) {
    refl.scene.clear();
    refl.scene = null;
  }
  // Drop clone refs so a stray frame doesn't try to follow disposed sky meshes.
  refl.domeClone = null;
  refl.starfieldClone = null;
  refl.auroraClone = null;
  refl.cloudsClone = null;
  if (refl.rt) refl.rt.dispose();
}

const _reflectMat = new THREE.Matrix4().makeScale(1, -1, 1);
const REFRESH_INTERVAL = 1 / (LOWFX || MIDFX ? 12 : 20);

/**
 * Refresh the sky before drawing water. Camera changes bypass the sky clock.
 * @param {ReturnType<typeof makeWaterReflection>|null} refl
 * @param {THREE.WebGLRenderer} renderer
 * @param {THREE.PerspectiveCamera} mainCamera
 * @param {number} t - simulation seconds
 * @param {boolean} paused
 */
export function updateWaterReflection(refl, renderer, mainCamera, t, paused) {
  if (!refl?.scene) return;
  const { camera, scene } = refl;
  const { worldScale, autoCycle, manualDayFactor, ambientBoost } = state.userSettings;
  const water = state.waterMesh;
  const uniforms = water.material.userData.reflectionUniforms;
  mainCamera.updateWorldMatrix(true, false);
  const view = mainCamera.matrixWorld;
  const surface = WATER_SURFACE_Y * worldScale;
  // The two vertex waves can expose a trough 0.05 + 0.03 units below the plane.
  const visibility = THREE.MathUtils.smoothstep(view.elements[13], surface - 0.08 * worldScale, surface);
  uniforms.uReflVisibility.value = visibility;
  if (!water.visible || !water.material.visible || uniforms.uReflMix.value * visibility <= 0.001) {
    refl.lastTime = -Infinity;
    return;
  }

  const age = t - refl.lastTime;
  const skyUnchanged = paused || (age >= 0 && age < REFRESH_INTERVAL - 1e-8);
  if (Number.isFinite(refl.lastTime) && paused === refl.paused && skyUnchanged &&
      worldScale === scene.scale.x && autoCycle === refl.autoCycle &&
      manualDayFactor === refl.manualDayFactor && ambientBoost === refl.ambientBoost &&
      camera.projectionMatrix.equals(mainCamera.projectionMatrix) &&
      refl.lastView.equals(view)) return;

  _reflectMat.setPosition(0, 2 * surface, 0);
  camera.matrixWorld.multiplyMatrices(_reflectMat, view);
  camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  camera.position.setFromMatrixPosition(camera.matrixWorld);
  camera.projectionMatrix.copy(mainCamera.projectionMatrix);
  camera.projectionMatrixInverse.copy(mainCamera.projectionMatrixInverse);

  // The dome and stars are at infinity. Clouds and auroras stay world-anchored.
  scene.scale.setScalar(worldScale);
  refl.domeClone?.position.copy(camera.position).divideScalar(worldScale);
  refl.starfieldClone?.position.copy(camera.position).divideScalar(worldScale);

  const previousTarget = renderer.getRenderTarget();
  try {
    renderer.setRenderTarget(refl.rt);
    if (!renderer.autoClear || !renderer.autoClearColor) renderer.clear();
    renderer.render(scene, camera);
  } finally {
    renderer.setRenderTarget(previousTarget);
  }
  refl.lastView.copy(view);
  refl.lastTime = t;
  refl.paused = paused;
  refl.autoCycle = autoCycle;
  refl.manualDayFactor = manualDayFactor;
  refl.ambientBoost = ambientBoost;
}
