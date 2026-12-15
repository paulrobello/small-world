import assert from 'node:assert/strict';
import * as THREE from 'three';
import { BIOMES } from '../src/biomes.js';

globalThis.__APP_VERSION__ = 'test';
const { state } = await import('../src/state.js');
const { makeGrassMaterial, stepGrass } = await import('../src/grass.js');
const biome = BIOMES.find(b => b.id === 'verdant');
const { material, uniforms } = makeGrassMaterial(biome);
state.grass = { uniforms };
const preview = makeGrassMaterial(biome, { disableFade: true });
const camera = new THREE.PerspectiveCamera();
const masks = uniforms.uPusherMasks.value;

const bitAsFloat = new Float32Array(1);
const bitPattern = new Uint32Array(bitAsFloat.buffer);
function candidates(x, z) {
  const bin = v => 4 * Math.max(0, Math.min(31, Math.floor(v * uniforms.uPusherGridScale.value + 16)));
  const result = [];
  for (let word = 0; word < 2; word++) {
    let bits = masks[bin(x) + word] & masks[bin(z) + word + 2];
    while (bits) {
      bitAsFloat[0] = (bits & -bits) >>> 0;
      result.push(32 * word + (bitPattern[0] >>> 23) - 127);
      bits &= bits - 1;
    }
  }
  return result;
}

const shader = { ...THREE.ShaderLib.standard, uniforms: {} };
material.onBeforeCompile(shader);
assert.equal(shader.uniforms.uPusherMasks.value, masks);
assert.match(shader.vertexShader, /if \(aTipFactor > 0\.0\)[^{]*\{\s*vec2 windFlow/);
assert.match(shader.vertexShader, /uPusherMasks\[bin.x\].xy & uPusherMasks\[bin.y\].zw/);

state.creatures = [{ flies: true, landState: 'flying' }];
for (let i = 0; i < 32; i++) {
  const position = new THREE.Vector3(i === 31 ? 0 : -54 + i, 0, i === 31 ? 0 : 20);
  state.creatures.push({ group: { position }, scale: 1 });
}
state.caterpillars = [{
  scale: 0.8,
  segments: Array.from({ length: 8 }, (_, i) => ({ position: new THREE.Vector3(0, 0, i * 8) })),
}];

for (const scale of [0.25, 1, 2.5]) {
  state.userSettings.worldScale = scale;
  stepGrass(camera);
  assert.equal(uniforms.uPusherCount.value, 40);
  assert.deepEqual(candidates(0, 0), [31, 32], 'Overlap must survive the word boundary in slot order.');
  assert.deepEqual(candidates(20 * scale, 20 * scale), [], 'Reject remote pushers even on an occupied row.');
  for (const [i, p] of uniforms.uPushers.value.entries()) {
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      assert.ok(candidates(p.x + dx * p.z, p.y + dz * p.z).includes(i),
        'The grid must cover the complete pusher radius, including off-island bins.');
    }
  }
}
assert.ok(preview.uniforms.uPusherMasks.value.every(v => v === 0), 'Preview masks stay isolated.');
state.creatures = [];
state.caterpillars = [];
stepGrass(camera);
assert.equal(uniforms.uPusherCount.value, 0);
assert.ok(masks.every(v => v === 0), 'Removed pushers must leave no stale bits.');
