import assert from 'node:assert/strict';
import * as THREE from 'three';
import { BIOMES } from '../src/biomes.js';
import { mulberry32 } from '../src/seed.js';

globalThis.__APP_VERSION__ = 'test';
const { makeGrassField, makeGrassMaterial, stepGrass, tintGrassField } = await import('../src/grass.js');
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

// The old 200% and new 100% must draw identical blades, including wind and tint.
{
  const sample = (options) => {
    Math.random = mulberry32(0x2676);
    try {
      const grass = makeGrassField(biome, () => 0, [], [], [], { overshoot: 0.01, ...options });
      return {
        count: grass.count,
        matrices: grass.instanceMatrix.array.slice(0, grass.count * 16),
        tintWind: grass.geometry.attributes.aTintWind.array.slice(0, grass.count * 4),
        nextRoll: Math.random(),
      };
    } finally {
      Math.random = originalRandom;
    }
  };
  assert.deepEqual(sample({}), sample({ maxDensityMultiplier: 75, initialDensity: 50 }));
}

// Seed 12 puts the first candidate inside a formerly bare patch.
{
  const points = [];
  Math.random = mulberry32(12);
  try {
    const patch = makeGrassField(biome, (x, z) => {
      points.push([x, z]);
      return 0;
    }, [], [], [], { overshoot: 0.0025, maxDensityMultiplier: 1, initialDensity: 1 });
    assert.equal(patch.count, 1);
    assert.equal(points.length, 2, 'Keep the seeded retry for downstream placement.');
    const m = new THREE.Matrix4();
    patch.getMatrixAt(0, m);
    assert.deepEqual([m.elements[12], m.elements[14]], points[0].map(Math.fround));
    const scale = new THREE.Vector3().setFromMatrixScale(m);
    assert.ok(scale.y > 0.29 * scale.x && scale.y < 0.75 * scale.x,
      'The patch should have visible grass shorter than the normal clump minimum.');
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
const packed = attributes.aTintWind;
assert(packed.normalized && packed.array instanceof Uint8Array);
assert.equal(packed.count, mesh.instanceMatrix.count, 'Every slider slot needs tint and wind.');
assert.equal(packed.array.byteLength, packed.count * 4);
assert.equal(mesh.instanceColor, null);

const camera = new THREE.PerspectiveCamera(38, 1.6, 0.03, 400);
const renderer = { getCurrentViewport: v => v.set(0, 0, 1600, 1000) };
const shader = { ...THREE.ShaderLib.standard, uniforms: {} };
mesh.material.onBeforeCompile(shader);
const profile = shader.uniforms.uBladeProfile.value;
const count = mesh.count;
function drawAt(distance) {
  camera.position.z = distance;
  camera.updateMatrixWorld();
  mesh.onBeforeRender(renderer, null, camera);
  assert.equal(mesh.count, count, 'Detail must never remove a tuft.');
  const positions = attributes.position.clone();
  for (let i = 0; i < positions.count; i++) {
    const tip = attributes.aTipFactor.getX(i);
    const scale = tip === 0 ? profile.x : tip === 0.5 ? profile.y : 1;
    positions.setXYZ(i, positions.getX(i) * scale, tip === 0.5 ? profile.z * 0.34 : positions.getY(i), positions.getZ(i) * scale);
  }
  let drawnArea = 0;
  for (let i = 0; i < mesh.geometry.drawRange.count; i += 3) {
    triangle.setFromAttributeAndIndices(positions, ...index.array.subarray(i, i + 3));
    drawnArea += triangle.getArea();
  }
  assert.ok(Math.abs(area - drawnArea) < 1e-7, 'The bend row must conserve blade area throughout the transition.');
  return mesh.geometry.drawRange.count / 3;
}

assert.equal(drawAt(24.62), 6);
assert.deepEqual(profile.toArray(), [1, 1, 0.5]);
assert.equal(drawAt(40), 6);
assert.ok(profile.z > 0.5 && profile.z < 1, 'The bend row rises before the draw range changes.');
assert.equal(drawAt(69.7), 2);
assert.deepEqual(profile.toArray(), [1.3, 0, 1]);
assert.equal(drawAt(147.45), 2);
assert.equal(new Set(index.array.subarray(0, 6)).size, 6, 'Both crossed planes retain their own normals.');
camera.zoom = 3;
camera.updateProjectionMatrix();
assert.equal(drawAt(69.7), 6, 'Optical zoom restores detail.');
camera.zoom = 1;
camera.updateProjectionMatrix();
mesh.scale.setScalar(2.5);
mesh.updateMatrixWorld();
assert.equal(drawAt(69.7), 6, 'Larger worlds restore detail.');
mesh.scale.setScalar(1);
mesh.updateMatrixWorld();
stepGrass(camera);
assert.equal(drawAt(69.7), 6, 'A first-person camera far from the origin still sees detailed grass.');
const ortho = new THREE.OrthographicCamera(-80, 80, 50, -50);
mesh.onBeforeRender(renderer, null, ortho);
assert.equal(mesh.geometry.drawRange.count, 6);
ortho.zoom = 6;
ortho.updateProjectionMatrix();
mesh.onBeforeRender(renderer, null, ortho);
assert.equal(mesh.geometry.drawRange.count, 18);

const inspect = makeGrassMaterial(biome, { disableFade: true });
assert.deepEqual(inspect.uniforms.uBladeProfile.value.toArray(), [1, 1, 0.5]);
assert.equal(inspect.blade.index.count, 18);
const live = field();
assert.deepEqual(mesh.geometry.attributes.aTintWind.array, live.geometry.attributes.aTintWind.array, 'Tint must repeat by seed.');
mesh.onBeforeRender(renderer, null, new THREE.OrthographicCamera(-80, 80, 50, -50));
assert.equal(mesh.geometry.drawRange.count, 18, 'A separate portal field keeps its original detail.');

// Isolate the wash from the two random per-blade color rolls.
let rolls = 0;
Math.random = () => { rolls++; return 0.5; };
try {
  for (const [i, x] of [-4, -3.99, 4].entries()) {
    mesh.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0, 0));
  }
  tintGrassField(mesh, 3, (x) => x, new THREE.Vector2(1, 0));
  const colors = mesh.geometry.attributes.aTintWind;
  assert(Math.abs(colors.getW(0) - 0.5) <= 1 / 255);
  assert(Math.abs(colors.getX(2) * 2 - (1.05 + 4 * 0.055 * 0.52)) <= 1 / 255,
    'Preserve linear tints above one within half a quantization step.');
  assert.ok(Math.abs(colors.getX(0) - colors.getX(1)) < 0.01, 'Neighboring blades share the same wash.');
  assert.ok(colors.getX(0) < colors.getX(2) && colors.getZ(0) > colors.getZ(2), 'A warm patch gains red and loses blue.');
  assert.equal(rolls, 9, 'Changing the wind or color roll count shifts all subsequent world generation.');
} finally {
  Math.random = originalRandom;
}

// Compare actual intersections, including instance IDs and distances, against
// Three's exhaustive picker at each detail level and after slider changes.
{
  const grass = field();
  grass.position.set(4, -2, 7);
  grass.rotation.y = 0.63;
  grass.scale.setScalar(2.5);
  grass.updateMatrixWorld();
  const matrix = new THREE.Matrix4();
  const ray = new THREE.Raycaster();
  const expected = [];
  const actual = [];
  const stock = grass.count;
  for (const count of [0, stock, grass.instanceMatrix.count]) {
    grass.count = count;
    grass.boundingSphere = null;
    grass.getMatrixAt(Math.max(0, count - 1), matrix);
    matrix.premultiply(grass.matrixWorld);
    for (const faces of [2, 6]) {
      grass.geometry.setDrawRange(0, faces * 3);
      const target = new THREE.Vector3(0.01, 0.04, 0).applyMatrix4(matrix);
      ray.ray.origin.set(0.01, 0.04, 1).applyMatrix4(matrix);
      ray.ray.direction.subVectors(target, ray.ray.origin).normalize();
      expected.length = actual.length = 0;
      THREE.InstancedMesh.prototype.raycast.call(grass, ray, expected);
      grass.raycast(ray, actual);
      assert.deepEqual(actual, expected);
      assert.equal(actual.some(hit => hit.instanceId === count - 1), count > 0);
    }
  }
}
