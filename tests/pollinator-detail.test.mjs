import assert from "node:assert/strict";
import * as THREE from "three";

globalThis.__APP_VERSION__ = "test";
const { makeBee, makeSwarm, makeButterfly, makeWillOWisp, stepWillOWisp } = await import("../src/fauna.js");
const { state } = await import("../src/state.js");
const { BLOOM_LAYER } = await import("../src/postfx.js");
const { findCatalogSubjectInHits } = await import("../src/photoSubject.js");

const biome = { id: "verdant" };

// Three's UUID creation draws from the same stream as all following placements.
function buildWithBudget(build, expected) {
  const original = Math.random;
  let calls = 0;
  try {
    Math.random = () => ++calls / 500;
    const entity = build();
    assert.equal(calls, expected);
    return entity;
  } finally {
    Math.random = original;
  }
}

function triangles(root) {
  let total = 0;
  root.traverse((mesh) => {
    if (!mesh.isMesh) return;
    const { index, attributes } = mesh.geometry;
    total += (index?.count ?? attributes.position.count) / 3 * (mesh.isInstancedMesh ? mesh.count : 1);
  });
  return total;
}

const bee = buildWithBudget(() => makeBee(makeSwarm(), biome), 60);
const butterfly = buildWithBudget(() => makeButterfly(["#fcb664", "#8ccbe4"], biome), 73);
assert.equal(bee.wings.length, 2);
assert.equal(butterfly.wings.length, 4);
assert.ok(triangles(bee.group) <= 120);
assert.ok(triangles(butterfly.group) <= 188);
assert.ok(bee.body.castShadow);
assert.ok(bee.body.material.vertexColors);

for (const insect of [bee, butterfly]) {
  insect.group.updateMatrixWorld();
  for (const { pivot, side } of insect.wings) {
    const wing = pivot.children[0];
    assert.ok(wing.material.vertexColors);
    assert.equal(wing.castShadow, insect === butterfly);
    if (insect === bee) assert.ok(wing.material.forceSinglePass);
    const origin = wing.localToWorld(new THREE.Vector3(insect === bee ? 0.07 : 0.085, 1, 0));
    const ray = new THREE.Raycaster(origin, new THREE.Vector3(0, -1, 0));
    assert.equal(Math.sign(origin.x), side);
    assert.equal(findCatalogSubjectInHits(ray.intersectObject(wing))?.subject.key, insect.group.userData.catalog.key);
  }
}

const wisp = buildWithBudget(() => makeWillOWisp(0, 2, 0, 1, biome), 137);
const { trail } = wisp;
assert.ok(trail.isInstancedMesh);
assert.ok(trail.layers.isEnabled(BLOOM_LAYER));
assert.equal(trail.parent, state.world);
assert.equal(trail.count, 0);
const ground = () => 0;
Object.assign(wisp, { darting: true, dartDur: 2, dartNx: 1, dartNz: 0 });
stepWillOWisp(wisp, 0.06, 0.06, ground);
assert.equal(trail.count, 1);
const first = new THREE.Matrix4();
trail.getMatrixAt(0, first);
const brightness = trail.instanceColor.getX(0);
for (let i = 2; i <= 14; i++) stepWillOWisp(wisp, 0.06, i * 0.06, ground);
assert.equal(trail.count, 14);
assert.ok(triangles(wisp.group) + triangles(trail) <= 168);
const aged = new THREE.Matrix4();
trail.getMatrixAt(0, aged);
assert.deepEqual(aged.elements.slice(12, 15), first.elements.slice(12, 15));
assert.ok(aged.elements[0] < first.elements[0]);
assert.ok(trail.instanceColor.getX(0) < brightness);
const version = trail.instanceMatrix.version;
stepWillOWisp(wisp, 0, 0.84, ground);
assert.equal(trail.instanceMatrix.version, version);
wisp.speed = 0;
stepWillOWisp(wisp, 1, 1.84, ground);
assert.equal(trail.count, 0);
