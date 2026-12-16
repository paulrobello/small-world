// main.js touches the DOM at import time. Exercise the actual Three.js
// composite and its camera uniforms separately from the render-loop wiring.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';

globalThis.__APP_VERSION__ = 'test';
globalThis.window = { innerWidth: 1600, innerHeight: 1000, location: { search: '' } };

const { WATER_SURFACE_Y } = await import('../src/world-constants.js');
const { BIOMES } = await import('../src/biomes.js');
const { state } = await import('../src/state.js');
const { initPostFX } = await import('../src/postfx.js');
const mainSource = readFileSync(new URL('../main.js', import.meta.url), 'utf8');

assert.equal(WATER_SURFACE_Y, -0.12, 'Water should sit at the terrain trough.');
assert(
  mainSource.includes('import { WATER_SURFACE_Y as WATER_SURFACE_Y_BASE } from "./src/world-constants.js";')
    && mainSource.includes('const scale = state.userSettings.worldScale || 1;')
    && mainSource.includes('const depth = WATER_SURFACE_Y_BASE - camera.position.y / scale;')
    && /state\.waterMesh && state\.currentBiome\?\.water\s*\? THREE\.MathUtils\.smoothstep\(depth, 0, 0\.32\) : 0/.test(mainSource)
    && mainSource.includes('postfx.setUnderwaterTint(waterColor, strength);'),
  'Submersion must ease from zero at the scaled waterline and require a water mesh and biome.'
);

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2();
const camera = new THREE.PerspectiveCamera(38, 1.6, 0.03, 400);
const fx = initPostFX({
  getPixelRatio: () => 1,
  getSize: size => size.set(1600, 1000),
  getRenderTarget: () => null,
  setRenderTarget() {},
  clear() {},
  render: (_, cam) => cam.updateMatrixWorld(),
}, scene, camera);
fx.setBloom(false);
fx.setTiltShift(false);
fx.setOutline(false);
fx.setAo(false);
fx.setDepthFog(false);
assert.equal(fx.isActive(), false);
const { uniforms, material } = fx.depthFXPass;
const shader = material.fragmentShader;
assert.match(shader, /bool needsDepth = [^;]*uUnderwaterStrength > 0\.001;/);
assert.match(shader, /float path = depth \* rayLength;/);
assert.match(shader, /vec3 transmission = exp\(-vec3\([^)]+\) \* path\);/);
assert.match(shader, /mix\(haze, [^,]+, transmission\)/);
assert.match(shader, /base\.rgb = mix\(base\.rgb, submerged, uUnderwaterStrength\)/);

for (const biome of BIOMES.filter(b => b.water)) {
  const water = new THREE.Color(biome.water);
  scene.fog.color.set(biome.fog);
  fx.setUnderwaterTint(water, 1);
  assert.equal(fx.isActive(), true, 'Water alone must enable the composite.');
  const day = uniforms.uUnderwaterColor.value.clone();
  scene.fog.color.set(biome.night.fog);
  fx.setUnderwaterTint(water, 1);
  const night = uniforms.uUnderwaterColor.value;
  assert.ok(day.b > night.b && day.b < 0.6 && night.b > 0.03, biome.id + ' must retain colored haze across the day cycle.');
  assert.ok(day.b > day.r && day.b > day.g, biome.id + ' must retain its cool palette.');
}

for (const scale of [0.5, 2]) {
  state.userSettings.worldScale = scale;
  camera.rotation.x = scale * 0.3;
  fx.render(scene, camera);
  const ray = new THREE.Vector3(1, 1, -1).applyMatrix3(uniforms.uWaterRays.value);
  const corner = new THREE.Vector3(1, 1, -1).unproject(camera).divideScalar(camera.near * scale);
  assert.ok(ray.distanceTo(corner) < 1e-10, 'Water distance and elevation must follow camera pitch, aspect and world scale.');
}
fx.setUnderwaterTint(new THREE.Color(), 0);
assert.equal(fx.isActive(), false, 'Surfacing must restore the direct rendering path.');
fx.dispose();
