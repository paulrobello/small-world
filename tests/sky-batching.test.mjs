import assert from 'node:assert/strict';
import * as THREE from 'three';
import { BIOMES } from '../src/biomes.js';
import { mulberry32 } from '../src/seed.js';

globalThis.__APP_VERSION__ = 'test';
globalThis.window = { location: { search: '' }, matchMedia: () => ({ matches: false }) };
globalThis.document = {
  createElement: () => ({
    getContext: () => ({ createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} }),
  }),
};

const { state, disposeGroup } = await import('../src/state.js');
const { makeCloudLayer, makeStarfield, makeAurora, stepClouds } = await import('../src/sky.js');
const { makeWaterReflection, disposeWaterReflection } = await import('../src/reflection.js');
const { setSceneRef, updateDayNight } = await import('../src/world.js');
const coral = BIOMES.find(b => b.id === 'coral');
const cloud = BIOMES.find(b => b.id === 'cloud');

// Pre-batching counts include Three's lazy sprite geometry, canvas texture,
// per-sprite material UUIDs and the copies made by the water reflection.
const original = Math.random;
function buildWithDraws(count, build) {
  const rng = mulberry32(0x2676);
  let draws = 0;
  Math.random = () => { draws++; return rng(); };
  try {
    const result = build();
    assert.equal(draws, count, 'Preserve downstream seeded placement');
    return result;
  } finally {
    Math.random = original;
  }
}

state.clouds = buildWithDraws(581, () => makeCloudLayer(coral));
const preview = buildWithDraws(565, () => makeCloudLayer(cloud));
const layer = state.clouds;
assert.ok(layer.geometry.isInstancedBufferGeometry);
assert.equal(layer.geometry.instanceCount, 30);
assert.equal(layer.geometry.index.count, 6);
assert.equal(layer.geometry.attributes.aOrbit.count, 30);
assert.equal(layer.material.map, preview.material.map);
assert.equal(layer.material.depthWrite, false);
assert.match(layer.material.vertexShader, /clip\.xyww/);
state.starfield = buildWithDraws(1812, makeStarfield);
const water = buildWithDraws(280, () => makeWaterReflection(coral));
assert.equal(water.cloudsClone.geometry, layer.geometry);
assert.equal(water.cloudsClone.material, layer.material);
stepClouds(layer, 0.375);
assert.equal(water.cloudsClone.material.uniforms.uTime.value, 0.375);
assert.equal(preview.material.uniforms.uTime.value, 0);
disposeWaterReflection(water);

state.aurora = buildWithDraws(55, () => makeAurora(cloud));
const reflected = buildWithDraws(320, () => makeWaterReflection(cloud));
for (const [i, curtain] of state.aurora.userData.curtains.entries()) {
  const copy = reflected.auroraClone.children[i];
  assert.equal(copy.material, curtain.material);
  assert.ok(copy.getWorldPosition(new THREE.Vector3()).distanceTo(
    curtain.getWorldPosition(new THREE.Vector3())) < 1e-6);
  assert.equal(curtain.geometry.index.count / 3, 24);
}

const scene = new THREE.Scene();
scene.background = new THREE.Color();
scene.fog = new THREE.FogExp2();
setSceneRef(scene);
state.sunLight = new THREE.DirectionalLight();
state.hemiLight = new THREE.HemisphereLight();
state.dayNight = { fogDensity: 0.01, skyForHemi: new THREE.Color(cloud.sky) };
for (const key of ['sky', 'fog', 'sun', 'ground']) {
  const suffix = key[0].toUpperCase() + key.slice(1);
  state.dayNight[key] = new THREE.Color(key === 'ground' ? cloud.ground[0] : cloud[key]);
  state.dayNight['dusk' + suffix] = new THREE.Color(cloud.dusk[key]);
  state.dayNight['night' + suffix] = new THREE.Color(cloud.night[key]);
}
state.userSettings.autoCycle = false;
state.userSettings.ambientBoost = 0;
for (const day of [1, 0, 1]) {
  state.userSettings.manualDayFactor = day;
  updateDayNight(1);
  for (const copy of [reflected.starfieldClone, ...reflected.auroraClone.children]) {
    assert.equal(copy.material.visible, !day);
    assert.equal(copy.material.uniforms.uAlpha.value > 0, !day);
  }
  assert.ok(reflected.cloudsClone.material.uniforms.uTint.value.equals(
    day ? layer.userData.baseTint : state.dayNight.nightSky));
}
disposeWaterReflection(reflected);
disposeGroup(layer);
const regenerated = buildWithDraws(573, () => makeCloudLayer(coral));
assert.notEqual(regenerated.material.map, layer.material.map);
console.log('sky-batching.test.mjs passed');
