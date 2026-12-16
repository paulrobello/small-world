import assert from 'node:assert/strict';
import * as THREE from 'three';
import { BIOMES } from '../src/biomes.js';
import { mulberry32 } from '../src/seed.js';
import { findCatalogSubjectInHits } from '../src/photoSubject.js';

globalThis.__APP_VERSION__ = 'test';
const { state } = await import('../src/state.js');
const { FLORA_BUILDERS, withIsolatedFloraPool } = await import('../src/flora.js');
const { BLOOM_LAYER } = await import('../src/postfx.js');

const originalRandom = Math.random;
const pbr = state.userSettings.pbrDetails;
try {
  state.userSettings.pbrDetails = false;
  // Cumulative cold and warm random draws measured before batching.
  for (const [kind, id, cold, warm, meshes, triangles] of [
    ['flyer_nest', 'golden', 234, 456, 3, 522],
    ['crystal', 'frozen', 63, 136, 1, 64],
    ['lantern', 'marsh', 41, 62, 3, 116],
  ]) {
    const biome = BIOMES.find(b => b.id === id);
    const rng = mulberry32(0x2676);
    let count = 0;
    Math.random = () => { count++; return rng(); };
    withIsolatedFloraPool(() => {
      const group = FLORA_BUILDERS[kind](biome);
      assert.equal(count, cold, kind);
      const next = FLORA_BUILDERS[kind](biome);
      assert.equal(count, warm, kind);
      assert.equal(group.children.length, meshes);
      const total = group.children.reduce((n, mesh) =>
        n + (mesh.geometry.index ?? mesh.geometry.attributes.position).count / 3 * mesh.count, 0);
      assert(total <= triangles, kind + ' triangle budget');
      group.userData.catalog = { key: kind };
      group.updateMatrixWorld();
      const [first, second, third] = group.children;
      if (kind === 'lantern') {
        assert(!first.layers.isEnabled(BLOOM_LAYER));
        assert(second.layers.isEnabled(BLOOM_LAYER) && third.layers.isEnabled(BLOOM_LAYER));
        assert(second.material.vertexColors && second.material.emissive.r > 0);
        assert.equal(third.material.blending, THREE.AdditiveBlending);
        assert.equal(third.material.depthWrite, false);
        assert.equal(third.geometry.index.count, 6);
        assert.equal(third.geometry, next.children[2].geometry);
        assert.equal(first.geometry.index.count / 3, 66);
        assert.equal(first.geometry.attributes.color.count, first.geometry.attributes.position.count);
        for (const [mesh, source, marker] of [
          [second, THREE.ShaderLib.standard, 'float rib'],
          [third, THREE.ShaderLib.basic, 'float glow'],
        ]) {
          const shader = { ...source };
          mesh.material.onBeforeCompile(shader);
          assert(shader.fragmentShader.includes(marker));
        }
        const ray = new THREE.Raycaster(new THREE.Vector3(0, second.position.y, 2), new THREE.Vector3(0, 0, -1));
        assert.equal(findCatalogSubjectInHits(ray.intersectObject(second))?.subject.key, kind);
        assert.deepEqual(ray.intersectObject(third), [], 'The halo must not enlarge the photo target');
        return;
      }
      assert(group.children.every(m => m.castShadow));
      const batch = kind === 'crystal' ? first : third;
      assert(batch.isInstancedMesh);
      assert.equal(batch.layers.isEnabled(BLOOM_LAYER), kind === 'crystal');
      if (kind === 'crystal') {
        assert.equal(batch.count, 4);
        assert.equal(batch.geometry, next.children[0].geometry);
        assert(batch.material.vertexColors && batch.material.emissive.b > 0);
        assert.equal(Math.max(...batch.geometry.attributes.position.array), 2);
      } else {
        assert(first.receiveShadow && second.receiveShadow);
        assert.equal(group.userData.obstacleTopY, 0.432);
      }
      const matrix = new THREE.Matrix4();
      batch.getMatrixAt(0, matrix);
      const origin = new THREE.Vector3(0, kind === 'crystal' ? 0.7 : 0, 0).applyMatrix4(matrix);
      origin.z += 2;
      const ray = new THREE.Raycaster(origin, new THREE.Vector3(0, 0, -1));
      const pick = findCatalogSubjectInHits(ray.intersectObject(batch));
      assert.equal(pick?.subject.key, kind);
      assert(Number.isInteger(pick.hit.instanceId));
    });
  }
} finally {
  Math.random = originalRandom;
  state.userSettings.pbrDetails = pbr;
}
console.log('landmark-flora.test.mjs passed');
