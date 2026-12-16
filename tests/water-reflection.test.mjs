import assert from "node:assert/strict";
import * as THREE from "three";

globalThis.__APP_VERSION__ = "test";
const { LOWFX, MIDFX } = await import("../src/lowfx.js");
const { state } = await import("../src/state.js");
const { makeSkyDome, makeStarfield } = await import("../src/sky.js");
const { makeWaterPlane } = await import("../src/environment.js");
const { WATER_SURFACE_Y } = await import("../src/world-constants.js");
const { makeWaterReflection, updateWaterReflection, disposeWaterReflection } =
  await import("../src/reflection.js");

const biome = { water: "#3388aa", sky: "#60aaff", fog: "#aaeeff", sun: "#ffffff" };
state.skyDome = makeSkyDome(biome);
state.starfield = makeStarfield();
state.waterMesh = makeWaterPlane(biome);
const uniforms = state.waterMesh.material.userData.reflectionUniforms;
const refl = makeWaterReflection(biome);
assert.equal(refl.rt.width, LOWFX || MIDFX ? 128 : 256);
const shader = { ...THREE.ShaderLib.standard, uniforms: {} };
state.waterMesh.material.onBeforeCompile(shader);
assert.equal(shader.uniforms.uReflVisibility, uniforms.uReflVisibility);
assert.match(shader.fragmentShader, /reflectionMix = uReflMix \* uReflVisibility/);
uniforms.uReflTex.value = refl.rt.texture;
uniforms.uReflMix.value = 0.3;

const camera = new THREE.PerspectiveCamera(38, 1.8, 0.03, 400);
camera.position.set(25, 30, 20);
camera.lookAt(0, 0, 0);
let draws = 0;
const previousTarget = {};
let target = previousTarget;
const renderer = {
  autoClear: true,
  autoClearColor: true,
  clear() {},
  getRenderTarget() { return target; },
  setRenderTarget(next) { target = next; },
  render(scene, mirror) {
    draws++;
    assert.equal(target, refl.rt);
    scene.updateMatrixWorld();
    if (mirror.matrixWorldAutoUpdate) mirror.updateMatrixWorld();
    const y = WATER_SURFACE_Y * state.userSettings.worldScale;
    const point = new THREE.Vector3(3, y, -1);
    const live = point.clone().project(camera);
    const reflected = point.project(mirror);
    assert.ok(Math.abs(live.x - reflected.x) < 1e-7 && Math.abs(live.y - reflected.y) < 1e-7,
      "Water-plane points must land on the same pixels after Three updates the camera");
    for (const sky of [refl.starfieldClone, refl.domeClone]) {
      assert.ok(sky.getWorldPosition(new THREE.Vector3()).distanceTo(mirror.position) < 1e-7);
    }
    assert.equal(scene.scale.x, state.userSettings.worldScale);
    assert.ok(mirror.matrixWorldInverse.determinant() < 0);
  },
};
function frame(t, paused = false) {
  const before = draws;
  updateWaterReflection(refl, renderer, camera, t, paused);
  assert.equal(target, previousTarget);
  return draws - before;
}

for (let i = 0; i < 60; i++) frame(i / 60);
assert.equal(draws, LOWFX || MIDFX ? 12 : 20, "Stationary sky should use the selected tier");
assert.equal(frame(1, true), 1);
for (let i = 0; i < 60; i++) assert.equal(frame(1, true), 0);
camera.position.x += 2;
assert.equal(frame(1, true), 1, "Camera motion while paused");
camera.zoom = 1.5;
camera.updateProjectionMatrix();
assert.equal(frame(1, true), 1, "Projection change while paused");
state.userSettings.worldScale = 2;
assert.equal(frame(1, true), 1);
camera.position.set(0, 500, 0);
camera.rotation.set(-Math.PI / 2, 0, 0);
assert.equal(frame(1, true), 1, "Overhead camera");
state.userSettings.autoCycle = true;
assert.equal(frame(1, true), 1);
state.userSettings.manualDayFactor = 0.2;
assert.equal(frame(1, true), 1);
state.userSettings.ambientBoost = 0.5;
assert.equal(frame(1, true), 1);
assert.equal(frame(1), 1, "Refresh when the sky resumes");
for (let i = 0; i < 10; i++) {
  camera.rotation.z += 0.002;
  assert.equal(frame(1 + i / 60), 1, "Camera rotation must bypass the sky clock");
}
state.waterMesh.visible = false;
assert.equal(frame(1, true), 0);
state.waterMesh.visible = true;
assert.equal(frame(1, true), 1);
uniforms.uReflMix.value = 0;
assert.equal(frame(1.2), 0);
uniforms.uReflMix.value = 0.3;
assert.equal(frame(1.2), 1);

camera.position.y = (WATER_SURFACE_Y - 0.04) * 2;
assert.equal(frame(1.21), 1, "Partially submerged camera still sees waves");
assert.ok(Math.abs(uniforms.uReflVisibility.value - 0.5) < 1e-7);
camera.position.y = (WATER_SURFACE_Y - 0.09) * 2;
assert.equal(frame(1.22), 0);
assert.equal(uniforms.uReflVisibility.value, 0);
assert.equal(frame(4), 0);
camera.position.y = (WATER_SURFACE_Y - 0.04) * 2;
assert.equal(frame(4), 1, "Refresh immediately after surfacing to the same pose");
camera.position.y = 0;
assert.equal(frame(4), 1);
assert.equal(uniforms.uReflVisibility.value, 1);
assert.equal(uniforms.uReflMix.value, 0.3);
disposeWaterReflection(refl);
assert.equal(frame(5), 0);
