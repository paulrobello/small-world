import assert from "node:assert/strict";
import * as THREE from "three";

globalThis.__APP_VERSION__ = "test";
globalThis.Audio = class { load() {} };
globalThis.document = {
  createElement: () => ({
    getContext: () => ({ createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} }),
  }),
};

const { state, DAY_NIGHT_PERIOD_S } = await import("../src/state.js");
const { BIOMES } = await import("../src/biomes.js");
const { pickLayout } = await import("../src/terrain.js");
const { buildAtmosphereAndTerrain, fitSunShadow } = await import("../src/world/atmosphere.js");
const { setSceneRef, updateDayNight } = await import("../src/world.js");

function layoutFor(roll) {
  const random = Math.random;
  try {
    Math.random = () => roll;
    return pickLayout();
  } finally {
    Math.random = random;
  }
}

function assertCoverage() {
  const { sunLight: sun, world, ISLAND_RADIUS: radius } = state;
  world.updateMatrixWorld(true);
  sun.shadow.updateMatrices(sun);
  const point = new THREE.Vector3();
  // The rim, underwater terrain, near-edge trees and central giant canopy.
  for (const [fraction, height] of [[1, 0], [0.75, -8], [0.9, 10], [2 / 3, 25]]) {
    for (let i = 0; i < 32; i++) {
      const angle = i * Math.PI / 16;
      const r = radius * fraction;
      point.set(Math.cos(angle) * r, height, Math.sin(angle) * r);
      point.applyMatrix4(world.matrixWorld).project(sun.shadow.camera);
      assert.ok(Math.max(Math.abs(point.x), Math.abs(point.y), Math.abs(point.z)) < 1,
        `Shadow camera clipped radius ${r} at y=${height}, scale=${world.scale.x}, NDC=${point.toArray()}`);
    }
  }
}

Object.assign(state.userSettings, { musicEnabled: false, pbrDetails: false, autoCycle: true });
for (const roll of [0.1, 0.5, 0.9]) {
  const layout = layoutFor(roll);
  state.currentLayout = layout;
  state.ISLAND_RADIUS = layout.boundRadius;
  state.ISLAND_SIZE = layout.planeSize;
  state.world = new THREE.Group();
  const scene = new THREE.Scene();
  scene.add(state.world);
  setSceneRef(scene);
  await buildAtmosphereAndTerrain({
    worldState: state, worldScene: scene, biome: BIOMES[0], seed: 42, layout, yieldIfNeeded() {},
  });

  const sun = state.sunLight;
  assert.deepEqual(sun.shadow.mapSize.toArray(), [2048, 2048]);
  assert.ok(sun.shadow.camera.right * 2 < layout.planeSize, "Exclude unused terrain margins.");
  assertCoverage();
  const unitBias = sun.shadow.normalBias;
  for (const scale of [0.5, 2, 1]) {
    state.world.scale.setScalar(scale);
    fitSunShadow(state);
    assertCoverage(); // Scale changes must work even when simulation time is frozen.
    assert.equal(sun.shadow.normalBias, unitBias * scale);
    for (let i = 0; i < 32; i++) {
      updateDayNight(DAY_NIGHT_PERIOD_S * i / 32);
      const direction = sun.position.clone().normalize();
      assert.ok(direction.y > 0, 'The island always gets some directional light.');
      const factor = state.nightFactor;
      updateDayNight(DAY_NIGHT_PERIOD_S * (1 + i / 32));
      assert.ok(sun.position.clone().normalize().distanceTo(direction) < 1e-12, 'Light repeats each sky cycle.');
      assert.ok(Math.abs(state.nightFactor - factor) < 1e-12);
      assertCoverage();
    }
  }
}

state.userSettings.autoCycle = false;
function elevation(day) {
  state.userSettings.manualDayFactor = day;
  updateDayNight(0);
  assert.equal(state.nightFactor, 1 - day);
  return state.sunLight.position.clone().normalize().y;
}
assert.ok(elevation(1) > 0.8, 'Sun should be high at midday.');
assert.ok(elevation(0.75) > elevation(0.5), 'Lower light should cast longer dusk shadows.');
assert.ok(elevation(0.5) < 0.3);
assert.ok(elevation(0) > elevation(0.5), 'Moonlight clears the terrain at night.');
elevation(0);
assert.ok(state.hemiLight.color.g > state.dayNight.nightSky.g, 'Retain detail in unlit terrain.');
