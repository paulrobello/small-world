// Drive Three's real pass chain with a recording renderer. No GPU is needed
// to check the source/target bindings, pass counts, or runtime toggles.
import assert from 'node:assert/strict';
import * as THREE from 'three';

globalThis.__APP_VERSION__ = 'test';
globalThis.window = { innerWidth: 1280, innerHeight: 800, location: { search: '' } };

const { initPostFX, updateOrbitFog } = await import('../src/postfx.js');
const { state } = await import('../src/state.js');
const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x664433, 0.01);
const camera = new THREE.PerspectiveCamera(38, 1.6, 0.03, 400);
const draws = [];
let target = null;
const renderer = {
  toneMappingExposure: 1.05,
  getPixelRatio: () => 1,
  getSize: (size) => size.set(window.innerWidth, window.innerHeight),
  getClearColor: (color) => color.set(0),
  getClearAlpha: () => 1,
  setClearColor() {},
  getRenderTarget: () => target,
  setRenderTarget: (rt) => { target = rt; },
  clear() {},
  render: (object) => {
    const uniforms = object.material?.uniforms;
    for (const uniform of Object.values(uniforms ?? {})) {
      if (!uniform.value?.isTexture || !target) continue;
      assert.notEqual(uniform.value, target.texture, 'A pass cannot sample its own color target');
      assert.notEqual(uniform.value, target.depthTexture, 'A pass cannot sample its own depth target');
    }
    draws.push({ object, target, uniforms });
  },
};
const fx = initPostFX(renderer, scene, camera);
fx.render(scene, camera);
const prepass = draws[0].target;
assert.equal(prepass.depthTexture, state.depthTexture);
assert.equal(draws[1].object, scene);
assert.equal(draws[1].target.depthTexture, prepass.depthTexture, 'Bloom must respect foreground depth');
const composite = draws.at(-2);
assert.equal(composite.uniforms.tScene.value, prepass.texture);
assert.equal(composite.uniforms.tDepth.value, prepass.depthTexture);
assert.equal(composite.uniforms.tBloom.value, draws.at(-3).target.texture);
assert.equal(draws.at(-1).uniforms.tDiffuse.value, composite.target.texture);
assert.equal(draws.at(-1).target, null);
assert.equal(fx.composer.passes.filter(p => p.enabled).length, 2, 'Only composite and display should run');
const shader = composite.object.material.fragmentShader;
const occlusion = shader.indexOf('occ * uAoStrength');
assert.ok(occlusion >= 0 && shader.indexOf('base.rgb += texture2D(tBloom') > occlusion,
  'The glow must blend over the depth effects');

draws.length = 0;
fx.setBloom(false); // Biome opt-out leaves the global preference intact.
assert.equal(state.userSettings.bloom, true);
assert.equal(fx.depthFXPass.uniforms.tBloom.value, null, 'Release the mip before a resize disposes it');
scene.fog.color.set(0x0a1418);
renderer.toneMappingExposure = 2.6;
fx.render(scene, camera);
assert.equal(draws.length, 3, 'Bloom opt-out must skip the capture and entire mip chain');
assert.ok(draws[1].uniforms.uFogColor.value.equals(scene.fog.color), 'Fog should follow dusk and night');
assert.equal(draws[2].uniforms.uExposure.value, renderer.toneMappingExposure);

// Hold the island center's haze constant across zoom, including repeated
// paused renders and the return to a near camera.
for (const scale of [0.25, 1, 2, 2, 1]) {
  updateOrbitFog(scene.fog, scale, fx.depthFXPass);
  const expected = Math.max(1, scale);
  assert.equal(scene.fog.density, 0.01 / expected);
  assert.equal(fx.depthFXPass.uniforms.uFogNear.value, 42 * expected);
  assert.equal(fx.depthFXPass.uniforms.uFogFar.value, 160 * expected);
}
scene.fog = new THREE.FogExp2(0x123456, 0.02);
updateOrbitFog(scene.fog, 2, fx.depthFXPass);
assert.equal(scene.fog.density, 0.01, 'Paused regeneration uses the new biome density');
updateOrbitFog(scene.fog, 0.1, fx.depthFXPass, 0.55);
assert.equal(scene.fog.density, 0.02 * 0.55, 'Cloud stroll adjusts the unscaled baseline');
updateOrbitFog(scene.fog, 2);
assert.equal(scene.fog.density, 0.01, 'Low-effects mode has no depth pass');

fx.setOutline(false);
fx.setAo(false);
fx.setDepthFog(false);
scene.fog._baseDensity = 0;
updateOrbitFog(scene.fog, 2, fx.depthFXPass);
assert.equal(scene.fog.density, 0);
assert.equal(fx.depthFXPass.uniforms.uFogStrength.value, 0);
assert.equal(fx.isActive(), false);
fx.setTiltShift(true);
fx.onResize(640, 480);
draws.length = 0;
fx.render(scene, camera);
assert.equal(draws.length, 3);
assert.equal(draws[1].uniforms.tDiffuse.value, prepass.texture, 'Tilt alone reads the scene directly');
fx.setUnderwaterTint(new THREE.Color(0x2299cc), 0.2);
draws.length = 0;
fx.render(scene, camera);
assert.equal(draws.length, 4);
assert.equal(draws[2].uniforms.tDiffuse.value, draws[1].target.texture, 'Tilt must pick up the tint');
fx.dispose();
assert.equal(state.depthTexture, null);
