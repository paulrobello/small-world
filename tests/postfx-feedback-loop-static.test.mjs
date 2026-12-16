// Drive Three's real pass chain with a recording renderer. No GPU is needed
// to check the source/target bindings, pass counts, or runtime toggles.
import assert from 'node:assert/strict';
import * as THREE from 'three';

globalThis.__APP_VERSION__ = 'test';
globalThis.window = { innerWidth: 1600, innerHeight: 1000, location: { search: '' } };

const { BLOOM_LAYER, initPostFX, updateOrbitFog } = await import('../src/postfx.js');
const { state } = await import('../src/state.js');
const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x664433, 0.01);
const sky = new THREE.Color(0x778899);
scene.background = sky;
const emitter = new THREE.Object3D();
emitter.layers.enable(BLOOM_LAYER);
emitter.position.x = 3;
scene.add(emitter);
const camera = new THREE.PerspectiveCamera(38, 1.6, 0.03, 400);
const draws = [];
const clears = [];
const clearColor = new THREE.Color(0x123456);
let clearAlpha = 0.5;
let matrixUpdates = 0;
let target = null;
const renderer = {
  autoClear: true,
  autoClearColor: true,
  autoClearDepth: true,
  toneMappingExposure: 1.05,
  getPixelRatio: () => 1,
  getSize: (size) => size.set(window.innerWidth, window.innerHeight),
  getClearColor: (color) => color.copy(clearColor),
  getClearAlpha: () => clearAlpha,
  setClearColor(color, alpha) { clearColor.copy(color); clearAlpha = alpha; },
  getRenderTarget: () => target,
  setRenderTarget: (rt) => { target = rt; },
  clear(color = true, depth = true) { clears.push({ target, color, depth }); },
  render: (object, cam) => {
    if (object === scene) {
      if (renderer.autoClear) renderer.clear(renderer.autoClearColor, renderer.autoClearDepth);
      if (object.matrixWorldAutoUpdate) {
        matrixUpdates++;
        object.updateMatrixWorld();
      }
      if (cam.matrixWorldAutoUpdate && !cam.parent) cam.updateMatrixWorld();
    }
    const uniforms = object.material?.uniforms;
    for (const uniform of Object.values(uniforms ?? {})) {
      if (!uniform.value?.isTexture || !target) continue;
      assert.notEqual(uniform.value, target.texture, 'A pass cannot sample its own color target');
      assert.notEqual(uniform.value, target.depthTexture, 'A pass cannot sample its own depth target');
    }
    draws.push({ object, target, uniforms, material: object.material, source: uniforms?.tDiffuse?.value,
      layers: cam.layers.mask, emitterX: emitter.matrixWorld.elements[12], clearDepth: renderer.autoClearDepth });
  },
};
const fx = initPostFX(renderer, scene, camera);
fx.render(scene, camera);
const prepass = draws[0].target;
assert.equal(prepass.depthTexture, state.depthTexture);
assert.equal(draws[1].object, scene);
assert.equal(matrixUpdates, 1, 'Bloom should reuse the scene transforms that produced the depth buffer');
assert.equal(draws[0].layers, 1);
assert.equal(draws[1].layers, 1 << BLOOM_LAYER);
assert.equal(draws[1].emitterX, 3);
assert.equal(draws[1].clearDepth, false);
assert.deepEqual(clears.filter(c => c.target === draws[1].target),
  [{ target: draws[1].target, color: true, depth: false }], 'Clear only bloom color, exactly once');
assert.equal(scene.matrixWorldAutoUpdate, true);
assert.equal(camera.layers.mask, 1);
assert.equal(renderer.autoClearDepth, true);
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
assert.ok(occlusion >= 0 && shader.indexOf('vec3 glow = texture2D(tBloom') > occlusion,
  'The glow must blend over the depth effects');
assert.match(shader, /base\.rgb \+= glow \* inversesqrt\(1\.0 \+ peak \* peak\)/,
  'Compress the bloom contribution by one shared factor to preserve RGB ratios');

// Count the calls in the actual material. A loop would multiply the fetches.
assert.equal(shader.match(/texture2D\(tDepth,/g).length, 1);
assert.equal(shader.match(/linDepth\(vUv/g).length, 9, 'One center plus four taps per effect, previously 11');
assert.doesNotMatch(shader, /\b(for|while)\s*\(/);
assert.match(shader, /if \(uOutlineStrength [^{]*ink > 0\.0\) \{[^}]*linDepth\(/,
  'Distant outlines must skip neighbor reads');
assert.match(shader, /if \(uAoStrength [^{]*contact > 0\.0\) \{[^}]*linDepth\(/,
  'Distant contacts must skip neighbor reads');
assert.match(shader, /rightUp \+ leftDown - 2\.0 \* depth/, 'Only ink the foreground side of a depth step');
assert.match(shader, /min\(gap, gap \+ gap\.zwxy\)/, 'Opposing contact samples cancel a steady slope');

const upsamples = draws.filter(draw => draw.uniforms?.uScatter);
assert.equal(upsamples.length, 4, 'Retain the entire five-mip pyramid');
let fetches = 0;
for (const { material, target, source } of upsamples) {
  assert.equal(material.blending, THREE.AdditiveBlending);
  assert.equal(source.magFilter, THREE.LinearFilter);
  assert.equal(source.wrapS, THREE.ClampToEdgeWrapping);
  assert.equal(source.wrapT, THREE.ClampToEdgeWrapping);
  const taps = material.fragmentShader.match(/texture2D\(/g).length;
  assert.equal(taps, 4, 'Each upsample should pair the tent weights into four bilinear reads');
  fetches += taps * target.width * target.height;
}
assert.equal(fetches, 2_124_800, 'The previous nine-read tent needed 4,780,800 reads at 1600×1000');

// The tent is separable. Compare each 1D impulse response against the three
// original linear reads, including clamped edges and uneven mip ratios.
for (const width of [16, 17, 125]) {
  const n = width >> 1;
  for (let source = 0; source < n; source++) {
    const texel = i => Number(THREE.MathUtils.clamp(i, 0, n - 1) === source);
    const sample = x => THREE.MathUtils.lerp(texel(Math.floor(x)), texel(Math.floor(x) + 1), x - Math.floor(x));
    for (let dest = 0; dest < width; dest++) {
      const x = (dest + 0.5) * n / width - 0.5;
      const expected = (sample(x - 1) + 2 * sample(x) + sample(x + 1)) / 4;
      const center = Math.floor(x);
      const f = x - center;
      const right = 1 + 2 * f;
      const lo = center - (1 - f) / (4 - right);
      const hi = center + 1 + f / right;
      const paired = THREE.MathUtils.lerp(sample(lo), sample(hi), right / 4);
      assert.ok(Math.abs(paired - expected) < 1e-12, `Tent mismatch at ${n}→${width}, source ${source}, dest ${dest}`);
    }
  }
}

draws.length = 0;
emitter.position.x = 7;
camera.position.y = 4;
fx.render(scene, camera);
assert.equal(matrixUpdates, 2, 'The next frame must refresh transforms normally');
assert.equal(draws[1].emitterX, 7);
assert.equal(camera.matrixWorld.elements[13], 4);

const draw = renderer.render;
const previousTarget = new THREE.WebGLRenderTarget(1, 1);
renderer.setRenderTarget(previousTarget);
camera.layers.enable(3);
renderer.autoClearDepth = false;
for (const failAt of [1, 2]) {
  draws.length = 0;
  renderer.render = (...args) => {
    if (draws.length === failAt) throw new Error('Interrupted bloom');
    draw(...args);
  };
  assert.throws(() => fx.render(scene, camera), /Interrupted bloom/);
  assert.equal(scene.matrixWorldAutoUpdate, true);
  assert.equal(scene.background, sky);
  assert.equal(camera.layers.mask, 9);
  assert.equal(renderer.autoClear, true);
  assert.equal(renderer.autoClearDepth, false);
  assert.equal(clearColor.getHex(), 0x123456);
  assert.equal(clearAlpha, 0.5);
  assert.equal(target, previousTarget);
}
renderer.render = draw;
renderer.setRenderTarget(null);
previousTarget.dispose();
scene.matrixWorldAutoUpdate = false;
renderer.autoClear = false;
clears.length = 0;
draws.length = 0;
const beforeManual = matrixUpdates;
fx.render(scene, camera);
assert.equal(scene.matrixWorldAutoUpdate, false, 'Respect caller-managed scene transforms');
assert.equal(matrixUpdates, beforeManual);
assert.equal(renderer.autoClear, false);
assert.deepEqual(clears.at(-1), { target: draws[1].target, color: true, depth: false });
scene.matrixWorldAutoUpdate = true;
renderer.autoClear = true;
renderer.autoClearDepth = true;
camera.layers.set(0);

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

fx.setDepthFog(false);
for (const [outline, ao] of [[true, false], [false, true], [true, true], [false, false]]) {
  fx.setOutline(outline);
  fx.setAo(ao);
  assert.equal(fx.isActive(), outline || ao);
  assert.equal(fx.depthFXPass.uniforms.uOutlineStrength.value, Number(outline));
  assert.equal(fx.depthFXPass.uniforms.uAoStrength.value, Number(ao));
}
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
const tilt = draws[1].material.fragmentShader;
assert.match(tilt, /if \(bandMask < 1\.0\) \{[^}]*readViewDist\(vUv\)/,
  'The fully blurred screen bands need no depth sample');
assert.equal(tilt.match(/texture2D\(tDiffuse,/g).length, 13, 'Keep the full hexagonal blur kernel');
assert.match(tilt, /mix\(center\.rgb, fromGamma\(g\), smoothstep\(0\.5, 1\.0, radius\)\)/,
  'Blur must start smoothly at the centered sample');
fx.setUnderwaterTint(new THREE.Color(0x2299cc), 0.2);
draws.length = 0;
fx.render(scene, camera);
assert.equal(draws.length, 4);
assert.equal(draws[2].uniforms.tDiffuse.value, draws[1].target.texture, 'Tilt must pick up the tint');
fx.dispose();
assert.equal(state.depthTexture, null);
