import assert from 'node:assert/strict';
import * as THREE from 'three';
import { BIOMES } from '../src/biomes.js';
import { mulberry32 } from '../src/seed.js';

globalThis.__APP_VERSION__ = 'test';
const { makeGrassField, tintGrassField } = await import('../src/grass.js');
const biome = BIOMES.find((b) => b.id === 'verdant');
const originalRandom = Math.random;

function field() {
  Math.random = mulberry32(0x2676);
  try {
    return makeGrassField(biome, () => 0, [], [], [], {
      overshoot: 1, maxDensityMultiplier: 2, initialDensity: 1,
    });
  } finally {
    Math.random = originalRandom;
  }
}

const mesh = field();
const { index, attributes } = mesh.geometry;
assert.equal(index.count / 3, 6, 'A crossed tuft should cost six triangles.');
assert.equal(attributes.position.count, 10, 'Each blade should share a single tip.');
const triangle = new THREE.Triangle();
let area = 0;
for (let i = 0; i < index.count; i += 3) {
  triangle.setFromAttributeAndIndices(attributes.position, ...index.array.subarray(i, i + 3));
  assert.ok(triangle.getArea() > 0, 'No collapsed tip triangles.');
  area += triangle.getArea();
}
assert.ok(Math.abs(area - 0.044) < 0.001, 'Preserve the original two blades’ surface area.');
for (let i = 0; i < attributes.position.count; i++) {
  assert.ok(Math.abs(attributes.position.getY(i) / 0.34 - attributes.aTipFactor.getX(i)) < 1e-6);
}

assert.ok(!mesh.material.vertexColors || attributes.color, 'Unbound vertex colors black out the instance tint.');
assert.ok(mesh.instanceColor.count > mesh.count, 'Reserved density slots need colors too.');
assert.equal(mesh.instanceColor.count, attributes.aWindSeed.count);
assert.deepEqual(mesh.instanceColor.array, field().instanceColor.array, 'Tint must repeat by seed.');

// Isolate the wash from the two random per-blade color rolls.
let rolls = 0;
Math.random = () => { rolls++; return 0.5; };
try {
  for (const [i, x] of [-4, -3.99, 4].entries()) {
    mesh.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0, 0));
  }
  tintGrassField(mesh, 3, (x) => x, new THREE.Vector2(1, 0));
  const colors = mesh.instanceColor;
  assert.ok(Math.abs(colors.getX(0) - colors.getX(1)) < 0.01, 'Neighboring blades share the same wash.');
  assert.ok(colors.getX(0) < colors.getX(2) && colors.getZ(0) > colors.getZ(2), 'A warm patch gains red and loses blue.');
  assert.equal(rolls, 6, 'Changing the color roll count shifts all subsequent world generation.');
} finally {
  Math.random = originalRandom;
}
