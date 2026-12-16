import assert from 'node:assert/strict';
import * as THREE from 'three';
import { mulberry32 } from '../src/seed.js';

globalThis.__APP_VERSION__ = 'test';
const { state } = await import('../src/state.js');
const { makeBird, stepFlock, stepBirdWings } = await import('../src/birds.js');

const random = mulberry32(0x2676);
const original = Math.random;
let draws = 0;
let bird;
try {
  Math.random = () => { draws++; return random(); };
  bird = makeBird(0x1a1a22);
} finally {
  Math.random = original;
}
assert.equal(draws, 78, 'Retain the original random stream for flock placement');
const { body, group } = bird;
const geo = body.geometry;
assert.deepEqual(group.children, [body]);
assert(body.castShadow && body.material.vertexColors);
assert.equal(geo.attributes.position.count, geo.attributes.color.count);
assert.equal(group.userData.inspect.color, '1a1a22');

const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 200);
const renderer = { getCurrentViewport: (v) => v.set(0, 0, 1000, 1000) };
function poseCamera(z) {
  camera.position.z = z;
  camera.updateMatrixWorld();
  body.onBeforeRender(renderer, null, camera);
}
poseCamera(100);
assert.equal(geo.drawRange.count / 3, 38, 'Distant birds retain the original triangle budget');
poseCamera(1);
assert.equal(geo.drawRange.count, geo.index.count);

const left = new THREE.Vector3();
const right = new THREE.Vector3();
const shoulder = new THREE.Vector3(0, 0.025, 0);
const position = geo.attributes.position;
const tips = [-1, 1].map(side => Array.from({ length: position.count }, (_, i) => i)
  .find(i => side * position.getX(i) > 0.41));
const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
for (let frame = 0; frame < 24; frame++) {
  bird.flapPhase = frame * Math.PI / 12;
  stepBirdWings(bird, 0, 3);
  body.getVertexPosition(tips[0], left);
  body.getVertexPosition(tips[1], right);
  assert.equal(left.x, -right.x);
  assert.equal(left.y, right.y);
  assert.equal(left.z, right.z);
  assert(Math.abs(left.distanceTo(shoulder) - Math.hypot(0.42, 0.02, 0.05)) < 1e-6);
  assert(geo.boundingSphere.containsPoint(right) && geo.boundingBox.containsPoint(right));
  ray.ray.origin.set(right.x * 0.7, 1, 0);
  assert(ray.intersectObject(group).length, 'Wing remains pickable through a full beat');
}

state.heightFn = () => 0;
bird.group.position.y = 7;
bird.velocity.set(0, 0, 3);
bird.flapPhase = 0;
bird.flapSpeed = 24;
const flock = { birds: [bird], waypointTimer: 1, waypoint: new THREE.Vector3(0, 7, 5) };
stepFlock(flock, 1 / 60);
assert.ok(bird.flapPhase > 0.4 && bird.flapPhase < 0.5);
const pose = [...body.morphTargetInfluences];
bird.velocity.set(0, 0, 4);
stepFlock(flock, 0);
assert.deepEqual(body.morphTargetInfluences, pose, 'a speed change cannot advance a paused wing beat');
