import assert from 'node:assert/strict';
import * as THREE from 'three';

globalThis.__APP_VERSION__ = 'test';
globalThis.window = { location: { search: '' }, matchMedia: () => ({ matches: false }) };
const { state } = await import('../src/state.js');
const { showMound, showMoundRising, hideMound, stepMoundSink, stepMoundRise } =
  await import('../src/fauna/creature-mound.js');

const creature = { group: new THREE.Group(), dirtColor: new THREE.Color('#88633c'), scale: 0.75 };
creature.group.position.set(2, 0, -3);
let samples = 0;
const slope = (x, z) => {
  samples++;
  return x * 0.25 - z * 0.5;
};
showMound(creature, slope);
const mesh = creature.moundMesh;
assert.equal(samples, 5, 'sample the center and four slope neighbors once');
assert.equal(mesh.parent, state.world);
assert.deepEqual(mesh.position.toArray(), [2, 1.98, -3]);
assert.deepEqual(mesh.scale.toArray(), [2, 0.35, 2]);
const normal = new THREE.Vector3(-0.25, 1, 0.5).normalize();
assert.ok(new THREE.Vector3(0, 1, 0).applyQuaternion(mesh.quaternion).distanceTo(normal) < 1e-10);
assert.ok(normal.distanceTo(creature.moundEmergeNormal) < 1e-10);

const { index, attributes: { position, color } } = mesh.geometry;
assert.ok(index.count / 3 <= 55, 'fewer than the previous 80 sphere triangles');
assert.ok(position.count <= 40);
assert.equal(mesh.children.length, 0);
assert.equal(mesh.material.vertexColors, true);
assert.equal(color.count, position.count);
assert.ok(mesh.castShadow && mesh.receiveShadow);
const point = (i) => new THREE.Vector3().fromBufferAttribute(position, index.getX(i));
for (let i = 0; i < index.count; i += 3) {
  const a = point(i);
  assert.ok(point(i + 1).sub(a).cross(point(i + 2).sub(a)).y > 0, 'soil faces must be visible from above');
}
const heights = Array.from({ length: position.count }, (_, i) => position.getY(i) * mesh.scale.y - 0.02);
assert.ok(Math.min(...heights) < 0, 'the edge penetrates the ground');
assert.ok(heights[0] > 0.04 && heights[0] < Math.max(...heights) / 2, 'the hollow sits above ground beneath the crest');
assert.ok(color.getX(0) < color.getX(heights.indexOf(Math.max(...heights))) / 3, 'center is in shade');

hideMound(creature);
assert.equal(stepMoundSink(creature, 0.4), false);
assert.equal(mesh.scale.y, 0.175);
assert.equal(stepMoundSink(creature, 0.4), true);
assert.equal(mesh.parent, null);
assert.equal(mesh.visible, false);
showMoundRising(creature, -2, 1, slope);
assert.equal(samples, 10);
assert.equal(creature.moundMesh, mesh);
assert.equal(mesh.visible, true);
assert.deepEqual(mesh.position.toArray(), [-2, -1.02, 1]);
assert.deepEqual(mesh.scale.toArray(), [2, 0, 2]);
assert.equal(stepMoundRise(creature, 1 / 3), false);
assert.equal(mesh.scale.y, 0.175);
assert.equal(stepMoundRise(creature, 1 / 3), true);
assert.equal(mesh.scale.y, 0.35);

const other = { group: new THREE.Group(), dirtColor: new THREE.Color('#a98257'), scale: 1 };
showMound(other, () => 0);
assert.equal(other.moundMesh.geometry, mesh.geometry);
assert.notEqual(other.moundMesh.material, mesh.material, 'each burrower owns its disposable material');
assert.ok(normal.distanceTo(creature.moundEmergeNormal) < 1e-10, 'another placement cannot overwrite the cached slope');
