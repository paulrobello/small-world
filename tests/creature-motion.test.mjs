import assert from 'node:assert/strict';
import { PerspectiveCamera, Vector3 } from 'three';

globalThis.__APP_VERSION__ = 'test';
const { BIOMES } = await import('../src/biomes.js');
const { state } = await import('../src/state.js');
const { makeCreature, stepCreature } = await import('../src/fauna/creature.js');
const { withSeededRandom } = await import('../src/seed.js');
const biome = BIOMES.find(b => b.id === 'verdant');
const walker = withSeededRandom(123, () => makeCreature(biome, { furry: false }));
assert.ok(!walker.flies && walker.body.material.vertexColors && walker.belly.material.vertexColors);
const flat = () => 1;
walker.nextThink = 100;
walker.heading = Math.PI / 2;
walker.bob = 0;
const dt = 1 / 60;
let high = 0;
let low = 0;
for (let frame = 1; frame <= 120; frame++) {
  stepCreature(walker, dt, frame * dt, flat);
  const { feet, legs, group, scale } = walker;
  const sole = Math.min(...feet.map(f => f.position.y - f.scale.y * 0.085));
  assert.ok(Math.abs(group.position.y + sole * scale - 1) < 0.003, 'supporting paws stay planted');
  for (let i = 0; i < 4; i++) {
    const ankle = new Vector3(0, -legs[i].scale.y, 0).applyQuaternion(legs[i].quaternion).add(legs[i].position);
    assert.ok(ankle.distanceTo(feet[i].position) < 1e-6, 'leg follows the paw');
  }
  assert.ok(feet[0].position.z - feet[2].position.z > 0.22, 'paws cannot overlap');
  assert.ok(feet[1].position.z - feet[3].position.z > 0.22);
  high = Math.max(high, feet[0].position.z - legs[0].position.z);
  low = Math.min(low, feet[0].position.z - legs[0].position.z);
}
assert.ok(high > 0.05 && low < -0.05, 'paws swing both ways');
walker.pauseUntil = 100;
for (let frame = 0; frame < 20; frame++) stepCreature(walker, dt, 3, flat);
assert.ok(walker.feet.every((f, i) => f.position.z === walker.legs[i].position.z));
assert.ok(walker.feet.every(f => f.position.y === walker.feet[0].position.y));

walker.age = 0.11;
stepCreature(walker, 0, 3, flat);
const [eye, pupil] = walker.eyeParts;
assert.ok(eye.scale.y < 0.1 && pupil.scale.y < 0.1);
const anchor = eye.position.clone();
const frozen = pupil.position.clone();
stepCreature(walker, 0, 3, flat);
assert.deepEqual(pupil.position, frozen);
walker.heading -= 1;
stepCreature(walker, 0.15, 3.15, flat);
assert.equal(eye.scale.y, 1);
assert.deepEqual(eye.position, anchor, 'blinking leaves the POV anchor fixed');
assert.ok(pupil.position.x > eye.position.x, 'eyes lead the turn');
walker.sleepiness = 0.25;
stepCreature(walker, 0, 3.15, flat);
assert.ok(eye.scale.x < 1 && walker.belly.scale.x < 1);
walker.sleepiness = 0.051;
stepCreature(walker, 0.05, 3.2, flat);
assert.equal(eye.scale.x, 1);
assert.equal(walker.belly.scale.x, 1, 'dawn restores the nose and bib');

const camera = state.camera = new PerspectiveCamera(60, 1, 0.1, 500);
state.renderer = { domElement: { height: 800 } };
function projectLeg(pixels) {
  camera.position.copy(walker.group.position);
  camera.position.z += 0.11 * walker.scale * 400 * camera.projectionMatrix.elements[5] / pixels;
  camera.updateMatrixWorld();
  stepCreature(walker, 0, 3.2, flat);
  assert.ok(walker.feet.every(foot => foot.visible));
  return walker.legs.map(leg => leg.visible);
}
assert.deepEqual(projectLeg(1), [false, false, false, false]);
assert.deepEqual(projectLeg(2.25), [false, false, false, false]);
assert.deepEqual(projectLeg(3), [true, true, true, true]);
assert.deepEqual(projectLeg(2.25), [true, true, true, true]);

const fish = makeCreature({ ...biome, creatureKind: 'fish' });
fish.heading = 0;
fish.age = 0.1;
fish.nextThink = 10;
stepCreature(fish, 0.01, 1, flat);
assert.ok(fish.group.rotation.z < 0, 'bank into the turn');
assert.equal(fish.eyeParts[0].scale.y, 0.92, 'fish keep their eyes open');
