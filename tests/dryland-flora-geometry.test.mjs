import assert from 'node:assert/strict';
import { Raycaster, Vector3 } from 'three';
import { BIOMES } from '../src/biomes.js';
import { mulberry32 } from '../src/seed.js';

globalThis.__APP_VERSION__ = 'test';
const { FLORA_BUILDERS, resetFloraPool } = await import('../src/flora.js');
const { state } = await import('../src/state.js');
state.userSettings.pbrDetails = false;

// Seed 6 has both arms with cold and warm pools. Counts include Three.js UUIDs.
for (const [kind, cold, warm, draws, budget, casters] of [
  ['cactus', 859, 834, 4, 909, 3],
  ['skull', 32, 16, 2, 208, 1],
  ['deadtree', 45, 33, 2, 68, 2],
  ['pillar', 521, 521, 2, 68, 1],
]) {
  resetFloraPool();
  const biome = BIOMES.find(b => b.id === (kind === 'deadtree' ? 'ashen' : 'desert'));
  for (const expected of [cold, warm]) {
    const random = Math.random;
    const rng = mulberry32(6);
    let rolls = 0;
    let group;
    try {
      Math.random = () => { rolls++; return rng(); };
      group = FLORA_BUILDERS[kind](biome);
    } finally {
      Math.random = random;
    }
    assert.equal(rolls, expected, kind + ' must preserve downstream placement');
    group.updateMatrixWorld(true);
    const parts = [];
    group.traverse(part => { if (part.isMesh || part.isLine) parts.push(part); });
    assert.equal(parts.length, draws, kind + ' draw count');
    assert.equal(parts.filter(part => part.castShadow).length, casters, kind + ' shadow casters');
    let triangles = 0;
    for (const part of parts) {
      if (part.isMesh) triangles += part.geometry.index.count / 3 * (part.count ?? 1);
      if (part.castShadow) assert.ok(part.material.vertexColors && part.geometry.attributes.color);
    }
    assert.ok(triangles <= budget, kind + ' triangle count ' + triangles);
    const ray = new Raycaster(new Vector3(0, kind === 'skull' ? 0.15 : 0.35, 2), new Vector3(0, 0, -1));
    assert.ok(ray.intersectObject(group, true).some(hit => hit.object.castShadow), kind + ' must be pickable');
    if (kind === 'skull') {
      for (const [x, y, index] of [[-0.068, 0.16, 0], [0.068, 0.16, 1], [0, 0.105, 2]]) {
        ray.ray.origin.set(x, y, 2);
        assert.equal(ray.intersectObject(group, true)[0].instanceId, index, 'socket must emerge from the dome');
      }
    }
    if (kind === 'pillar') {
      assert.equal(group.userData.capTopY, 1.3222730103810318);
      assert.equal(group.userData.nestHostRadius, 0.35162500156136234);
    }
  }
}
console.log('dryland-flora-geometry.test.mjs passed');
