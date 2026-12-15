import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { BIOMES } from '../src/biomes.js';
import { mulberry32 } from '../src/seed.js';

globalThis.__APP_VERSION__ = 'test';
const { state } = await import('../src/state.js');
const { makeCloudPuffField, makeBeachcombField, makePebbleField } =
  await import('../src/environment/groundcover.js');

const coral = BIOMES.find(b => b.id === 'coral');
const cloud = BIOMES.find(b => b.id === 'cloud');
const height = (x, z) => x * 0.01 + z * 0.008;
const exclusions = [{ x: 1, z: 0, r: 6 }];
state.ISLAND_SIZE = 100;
state.currentLayout = { centers: [{ cx: 0, cz: 0, radius: 47 }] };

const originalRandom = Math.random;
Math.random = mulberry32(0xcafe);
let puffs, beach, pebbles;
try {
  puffs = makeCloudPuffField(cloud, height, exclusions);
  beach = makeBeachcombField(coral, height, exclusions);
  pebbles = makePebbleField(coral, height, exclusions);
  assert.equal(Math.random(), 0.6220280476845801, 'Downstream seed stream changed');
} finally {
  Math.random = originalRandom;
}

assert.equal(puffs.children.length, 1);
assert.equal(beach.children.length, 2);
const [cloudlets] = puffs.children;
const [shells, stars] = beach.children;
// Matrix fingerprints from the original fields include rejection sampling, scale and tilt.
for (const [mesh, expected] of [
  [cloudlets, 'a59e227afb682c99'], [shells, '9367700c09897ec1'],
  [stars, '35ecfe6b496f2ad0'], [pebbles, 'e7ad03b25fcef63f'],
]) {
  assert(mesh.isInstancedMesh && mesh.material.vertexColors);
  assert(mesh.instanceMatrix.array.every(Number.isFinite));
  const hash = createHash('sha256').update(mesh.instanceMatrix.array).digest('hex');
  assert.equal(hash.slice(0, 16), expected);
  const { attributes, index } = mesh.geometry;
  assert.equal(attributes.color.count, attributes.position.count);
  assert(attributes.normal.array.every(Number.isFinite));
  const edges = new Set();
  for (let i = 0; i < index.count; i += 3) {
    for (let j = 0; j < 3; j++) {
      const a = index.getX(i + j), b = index.getX(i + (j + 1) % 3);
      assert(a !== b && b < attributes.position.count);
      edges.add(a + ':' + b);
    }
  }
  assert.equal(edges.size, index.count, 'Faces must have consistent winding');
  for (const edge of edges) {
    assert(edges.has(edge.split(':').reverse().join(':')), 'Ground cover must have a closed underside');
  }
}
const triangles = mesh => mesh.geometry.index.count / 3 * mesh.count;
assert(triangles(cloudlets) <= 0.75 * 80 * cloudlets.count);
assert(triangles(shells) + triangles(stars) <= 0.75 * (80 * shells.count + 9 * stars.count));
assert(triangles(pebbles) <= 20 * pebbles.count);
assert(new Set(pebbles.instanceColor.array).size > pebbles.count);
console.log('groundcover-detail.test.mjs passed');
