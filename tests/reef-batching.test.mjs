import assert from 'node:assert/strict';
import * as THREE from 'three';
import { BIOMES } from '../src/biomes.js';
import { mulberry32 } from '../src/seed.js';

globalThis.__APP_VERSION__ = 'test';
const { FLORA_BUILDERS, withIsolatedFloraPool } = await import('../src/flora.js');
const biome = BIOMES.find(b => b.id === 'coral');
const originalRandom = Math.random;

try {
  // Legacy random draws (including UUIDs) and triangle budgets for three successive specimens.
  for (const [kind, draws, maxHeight, budgets] of [
    ['coral', [445, 261, 261], 1.3, [610, 398, 398]],
    ['braincoral', [350, 393, 291], 0.42, [770, 790, 750]],
    ['cupcoral', [101, 97, 120], 0.62, [528, 528, 660]],
  ]) {
    const random = mulberry32(0x2676);
    let count = 0;
    Math.random = () => { count++; return random(); };
    withIsolatedFloraPool(() => {
      for (const [index, expected] of draws.entries()) {
        const before = count;
        const specimen = FLORA_BUILDERS[kind](biome);
        assert.equal(count - before, expected, kind + ' must preserve world placement rolls');
        assert.deepEqual(specimen.children.map(part => part.castShadow), [true, false]);
        for (const part of specimen.children) {
          assert(part.isMesh && part.material.vertexColors && !Array.isArray(part.material));
          const { position, color } = part.geometry.attributes;
          assert.equal(color.count, position.count);
          assert(color.array.every(Number.isFinite));
          assert(new Set(color.array).size > 3, kind + ' needs contrasting growth tips or ridges');
          assert(Math.max(...part.geometry.index.array) < position.count);
          assert.equal(part.geometry.groups.length, 0);
          const triangle = new THREE.Triangle();
          const indices = part.geometry.index.array;
          for (let i = 0; i < indices.length; i += 3) {
            triangle.setFromAttributeAndIndices(position, indices[i], indices[i + 1], indices[i + 2]);
            assert(triangle.getArea() > 0, kind + " should close its center without collapsed faces");
          }
        }
        const triangles = specimen.children.reduce((sum, part) => sum + part.geometry.index.count / 3, 0);
        assert(triangles <= budgets[index], kind + " must fit the reef triangle budget");
        const bounds = new THREE.Box3().setFromObject(specimen, true);
        assert(bounds.max.y <= maxHeight, kind + ' must fit its underwater placement envelope');
        const ray = new THREE.Raycaster(new THREE.Vector3(0, 2, 0), new THREE.Vector3(0, -1, 0));
        const hits = [0, 0.1, -0.1, 0.2, -0.2].flatMap(x => {
          ray.ray.origin.x = x;
          return ray.intersectObject(specimen);
        });
        assert(hits.length && hits.every(hit => hit.object.parent === specimen), kind + ' stays pickable');
      }
    });
  }
} finally {
  Math.random = originalRandom;
}

console.log('reef-batching.test.mjs passed');
