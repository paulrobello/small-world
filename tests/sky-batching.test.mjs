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
const { makeCloudLayer, makeStarfield, makeAurora, makeIslandEdgeMist, stepClouds } = await import('../src/sky.js');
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

const center = { cx: 3, cz: -4, radius: 46.2, visualRadius: 54.516 };
state.currentLayout = { centers: [center] };
const mist = buildWithDraws(12, () => makeIslandEdgeMist(cloud));
assert.equal(mist.material.depthWrite, false);
assert.equal(mist.material.depthTest, true);
assert.equal(mist.material.uniforms.uTime, state.windUniforms.uTime);
assert.equal(mist.position.x, center.cx);
assert.equal(mist.position.z, center.cz);
const twilight = BIOMES.find(b => b.id === 'twilight');
const meadow = buildWithDraws(19228, () => makeIslandEdgeMist(twilight));
const ground = meadow.getObjectByName('island-edge-grass-ground');
assert.equal(ground.material.depthWrite, true);
assert.equal(meadow.getObjectByName('island-edge-grass-lines').geometry.attributes.position.count, 6400);
for (const { geometry } of [mist, ground]) {
  const { position, aEdgeRadial } = geometry.attributes;
  assert.equal(position.count, 320);
  assert.equal(geometry.index.count / 3, 320);
  assert.deepEqual(Array.from(geometry.index.array.slice(-6)), [318, 0, 319, 0, 1, 319]);
  for (let i = 0; i < position.count; i++) {
    const radius = Math.hypot(position.getX(i), position.getY(i));
    assert.ok(Math.abs(radius - center.visualRadius - aEdgeRadial.getX(i)) < 1e-5);
  }
}
console.log('sky-batching.test.mjs passed');
