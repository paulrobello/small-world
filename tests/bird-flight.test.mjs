import assert from 'node:assert/strict';
import * as THREE from 'three';

globalThis.__APP_VERSION__ = 'test';
const { state } = await import('../src/state.js');
const { makeBird, stepFlock } = await import('../src/birds.js');

const bird = makeBird(0x1a1a22);
const [left, right] = bird.wings.map((pivot) => pivot.children[0]);
assert.equal(left.geometry, right.geometry);
assert.equal(left.scale.x, -right.scale.x);
assert.ok(left.geometry.index.count / 3 < 20, 'a wing should cost less than the old icosahedron');
for (const mesh of [bird.body, left]) {
  assert.equal(mesh.geometry.attributes.position.count, mesh.geometry.attributes.color.count);
  assert.equal(mesh.material.vertexColors, true);
}

state.heightFn = () => 0;
bird.group.position.y = 7;
bird.velocity.set(0, 0, 3);
bird.flapPhase = 0;
bird.flapSpeed = 24;
const flock = { birds: [bird], waypointTimer: 1, waypoint: new THREE.Vector3(0, 7, 5) };
stepFlock(flock, 1 / 60);
assert.ok(bird.flapPhase > 0.4 && bird.flapPhase < 0.5);
assert.equal(bird.wings[0].rotation.z, -bird.wings[1].rotation.z);
const pose = bird.wings[0].rotation.z;
bird.velocity.set(0, 0, 4);
stepFlock(flock, 0);
assert.equal(bird.wings[0].rotation.z, pose, 'a speed change cannot advance a paused wing beat');
