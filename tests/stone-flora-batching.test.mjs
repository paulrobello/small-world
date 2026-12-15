import assert from 'node:assert/strict';
import * as THREE from 'three';
import { BIOMES } from '../src/biomes.js';
import { mulberry32 } from '../src/seed.js';
import { findCatalogSubjectInHits } from '../src/photoSubject.js';

globalThis.__APP_VERSION__ = 'test';
const { state } = await import('../src/state.js');
const { FLORA_BUILDERS, withIsolatedFloraPool } = await import('../src/flora.js');
const { BLOOM_LAYER } = await import('../src/postfx.js');
const biome = BIOMES.find(b => b.id === 'obsidian');

const originalRandom = Math.random;
const pbr = state.userSettings.pbrDetails;
try {
  state.userSettings.pbrDetails = false;
  // Cumulative random draws before batching, with both cold and populated pools.
  for (const [variant, first, second, meshes] of [
    ['rock', 268, 536, 1],
    ['archstone', 85, 120, 1],
    ['obsidianglass', 128, 215, 2],
    ['obsidianshard', 81, 135, 2],
    ['lavafissure', 84, 170, 1],
  ]) {
    const rng = mulberry32(0x2676);
    let count = 0;
    Math.random = () => { count++; return rng(); };
    withIsolatedFloraPool(() => {
      const group = FLORA_BUILDERS[variant](biome);
      assert.equal(count, first, variant);
      const next = FLORA_BUILDERS[variant](biome);
      assert.equal(count, second, variant);
      assert.equal(group.children.length, meshes);
      const [main, extra] = group.children;
      const geo = main.geometry;
      assert.equal(main.castShadow, variant !== 'lavafissure');
      assert.equal(main.layers.isEnabled(BLOOM_LAYER), ['lavafissure', 'obsidianshard'].includes(variant));
      if (variant === 'lavafissure') {
        const points = group.userData.fissureObstaclePoints;
        assert.equal(points.length, 22);
        assert.equal(geo.index.count / 3, (points.length - 1) * 8);
        assert(main.userData.surfaceConformVertices);
        assert.equal(main.userData.surfaceLift, 0.07);
        return;
      }
      if (variant === 'rock' || variant === 'archstone') {
        assert.equal(geo.index.count / 3, variant === 'rock' ? 120 : 176);
        assert.equal(geo.attributes.uv.count, geo.attributes.position.count);
        if (variant === 'rock') {
          assert(main.material.vertexColors);
          assert.equal(geo.attributes.color.count, geo.attributes.position.count);
          assert(new Set(geo.attributes.color.array).size > 10);
        }
        return;
      }
      assert(main.isInstancedMesh);
      assert.equal(main.count, variant === 'obsidianglass' ? 6 : 4);
      assert.equal(geo, next.children[0].geometry);
      if (variant === 'obsidianshard') {
        assert(main.material.vertexColors);
        assert(extra.layers.isEnabled(BLOOM_LAYER));
        assert.equal(extra.material.blending, THREE.AdditiveBlending);
      } else {
        assert.equal(group.userData.inspect.variant, variant);
        assert(extra.castShadow);
      }

      group.userData.catalog = { key: variant };
      const matrix = new THREE.Matrix4();
      main.getMatrixAt(0, matrix);
      const origin = new THREE.Vector3(0, variant === 'obsidianglass' ? 0.3 : 0, 0).applyMatrix4(matrix);
      origin.z += 2;
      const ray = new THREE.Raycaster(origin, new THREE.Vector3(0, 0, -1));
      const hit = findCatalogSubjectInHits(ray.intersectObject(main));
      assert.equal(hit?.subject.key, variant);
      assert(Number.isInteger(hit.hit.instanceId));
    });
  }
} finally {
  Math.random = originalRandom;
  state.userSettings.pbrDetails = pbr;
}
console.log('stone-flora-batching.test.mjs passed');
