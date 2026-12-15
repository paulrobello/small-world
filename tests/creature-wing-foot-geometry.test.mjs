import assert from 'node:assert/strict';
import { Raycaster, Vector3 } from 'three';

globalThis.__APP_VERSION__ = 'test';
globalThis.window = { location: { search: '' }, matchMedia: () => ({ matches: false }) };
Object.defineProperty(globalThis, 'navigator', { value: { maxTouchPoints: 0 }, configurable: true });

const { BIOMES } = await import('../src/biomes.js');
const { makeCreature, resetCreaturePool, stepCreature } = await import('../src/fauna.js');
const biome = BIOMES.find(b => b.id === 'verdant');

// Original UUID and placement rolls include a recursive preview clone.
for (const [kind, cold, warm, budget] of [
  ['walker', 577, 553, 848],
  ['flier', 617, 601, 688],
  ['bumblebee', 841, 825, 1590],
]) {
  resetCreaturePool();
  for (const expected of [cold, warm]) {
    const random = Math.random;
    let rolls = 0;
    let animal, preview;
    try {
      Math.random = () => ++rolls === 1 && kind === 'flier' ? 0.1 : 0.5;
      animal = makeCreature(biome, { furry: false, variant: kind === 'bumblebee' ? kind : undefined });
      preview = animal.group.clone(true);
    } finally {
      Math.random = random;
    }
    assert.equal(rolls, expected, kind + ' changed the seeded placement stream');
    assert.equal(preview.userData.inspect.variant, kind);
    let triangles = 0;
    preview.traverse(mesh => {
      if (!mesh.isMesh) return;
      const count = mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count;
      triangles += count / 3 * (mesh.isInstancedMesh ? mesh.count : 1);
    });
    assert.ok(triangles <= budget, kind + ' exceeds its triangle budget');
    animal.group.updateMatrixWorld(true);
    if (kind === 'walker') {
      assert.equal(animal.feet.length, 4);
      assert.ok(animal.feet.every(foot => foot.castShadow && foot.geometry === animal.feet[0].geometry));
      stepCreature(animal, 1 / 60, 1, () => 1);
      assert.notEqual(animal.feet[0].position.y, animal.feet[1].position.y);
      assert.equal(animal.feet[0].position.y, animal.feet[3].position.y);
    } else {
      assert.equal(animal.wings.length, 2);
      for (const hinge of animal.wings) {
        const [wing] = hinge.children;
        const { color, position } = wing.geometry.attributes;
        assert.ok(wing.castShadow && wing.material.vertexColors);
        assert.equal(color.count, position.count);
        const root = new Vector3().fromBufferAttribute(color, 0);
        const tip = new Vector3().fromBufferAttribute(color, 4);
        assert.ok(tip.distanceTo(root) > 0.1, 'tips need a distinct tint');
        const side = Math.sign(hinge.position.x);
        const origin = hinge.localToWorld(new Vector3(side * 0.68, 1, -0.11));
        const hits = new Raycaster(origin, new Vector3(0, -1, 0)).intersectObject(animal.group);
        assert.equal(hits[0]?.object, wing, 'the swept outer wing must be pickable');
      }
      stepCreature(animal, 1 / 60, 1, () => 1);
      const [left, right] = animal.wings;
      assert.notEqual(left.rotation.z, 0);
      assert.equal(left.rotation.z, -right.rotation.z);
    }
  }
}
