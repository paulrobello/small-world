import assert from 'node:assert/strict';
import { Raycaster, Vector3 } from 'three';

globalThis.__APP_VERSION__ = 'test';
globalThis.window = { location: { search: '' }, matchMedia: () => ({ matches: false }) };
Object.defineProperty(globalThis, 'navigator', { value: { maxTouchPoints: 0 }, configurable: true });

const { BIOMES } = await import('../src/biomes.js');
const { makeCreature, makeCaterpillar, resetCreaturePool, resetCaterpillarPool } = await import('../src/fauna.js');
const coral = BIOMES.find(b => b.id === 'coral');

// Three.js UUID allocation also advances the world's seeded Math.random.
// Counts come from the previous builders with empty and populated eye pools.
for (const [kind, cold, warm, maxTriangles] of [
  ['fish', 510, 494, 780],
  ['angler', 534, 518, 920],
  ['snail', 1277, 1261, 1552],
]) {
  resetCreaturePool();
  resetCaterpillarPool();
  for (const expected of [cold, warm]) {
    const random = Math.random;
    let rolls = 0;
    let animal;
    try {
      Math.random = () => { rolls++; return 0.5; };
      animal = kind === 'snail' ? makeCaterpillar(coral, { kind }) : makeCreature(coral, { angler: kind === 'angler' });
    } finally {
      Math.random = random;
    }
    assert.equal(rolls, expected, kind + ' must preserve downstream placement rolls');
    let triangles = 0;
    animal.group.traverse(mesh => {
      if (mesh.isMesh) triangles += (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
    });
    assert.ok(triangles <= maxTriangles, kind + ' exceeds its triangle budget');
    assert.equal(animal.group.userData.inspect.variant, kind);
    animal.group.updateMatrixWorld(true);
    if (kind === 'snail') {
      const shell = animal.segments.at(-1).children.find(m => m.material.name === 'snail.shell.mat.smooth');
      assert.ok(shell.castShadow);
      for (const side of [-1, 1]) {
        const ray = new Raycaster();
        let hits = 0;
        for (let i = -15; i <= 15; i++) {
          const origin = shell.localToWorld(new Vector3(side, i * 0.02, 0));
          ray.set(origin, new Vector3(-side, 0, 0));
          const hit = ray.intersectObject(shell, true)[0];
          if (hit?.object.material.name === 'snail.ridge.mat.smooth') hits++;
        }
        assert.ok(hits >= 3, 'the spiral must emerge above both sides of the shell');
      }
    } else {
      assert.equal(animal.wings.length, 2);
      for (const fin of [animal.tailFin, ...animal.wings.map(pivot => pivot.children[0])]) {
        assert.ok(fin.castShadow && fin.material.vertexColors);
        assert.equal(fin.geometry.attributes.color.count, fin.geometry.attributes.position.count);
      }
      const tail = animal.tailFin;
      const silhouette = [-0.14, 0, 0.14].map(y => {
        const origin = tail.localToWorld(new Vector3(1, y, -0.32));
        return new Raycaster(origin, new Vector3(-1, 0, 0)).intersectObject(tail).length > 0;
      });
      assert.deepEqual(silhouette, [true, false, true], 'both lobes need a visible notch between them');
      if (kind === 'angler') {
        assert.equal(animal.lureOrb.parent, animal.lureStalk);
        assert.ok(animal.lureOrb.getWorldPosition(new Vector3()).z > 0.55 * animal.scale);
      }
    }
  }
}
