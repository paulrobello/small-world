import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { BIOMES } from '../src/biomes.js';
import { mulberry32 } from '../src/seed.js';

globalThis.__APP_VERSION__ = 'test';
const { state } = await import('../src/state.js');
const { BLOOM_LAYER } = await import('../src/postfx.js');
const {
  addGroveMushroomFamily, cloneGiantFloraMaterial, skipFloraUUIDs, withIsolatedFloraPool,
} = await import('../src/flora/_shared.js');
const { conformSurfaceChildrenToTerrain } = await import('../src/world/flora-placement.js');
const { findCatalogSubjectInHits } = await import('../src/photoSubject.js');

const grove = BIOMES.find(b => b.id === 'grove');
const originalRandom = Math.random;
const pbr = state.userSettings.pbrDetails;
const height = (x, z) => x * 0.6 - z * 0.35;
try {
  state.userSettings.pbrDetails = false;
  const rng = mulberry32(0x2676);
  let draws = 0;
  Math.random = () => { draws++; return rng(); };
  withIsolatedFloraPool(() => {
    for (const pooledDraws of [28, 0]) {
      const group = new THREE.Group();
      draws = 0;
      addGroveMushroomFamily(group, grove);
      const [stems, caps, gills, spores] = group.children;
      assert.equal(group.children.length, 4);
      assert(group.children.every(child => child.isInstancedMesh));
      assert(stems.count >= 3 && stems.count <= 5);
      assert(spores.count >= 1 && spores.count <= 2);
      // Original builders used 7 rolls + 4 UUIDs per baby, 3 rolls + 1 UUID per spore.
      assert.equal(draws, pooledDraws + 2 + 23 * stems.count + 7 * spores.count);
      const parts = 3 * stems.count + spores.count;
      draws = 0;
      group.clone(true).traverse(child => {
        child.geometry?.clone();
        child.material?.clone();
      });
      skipFloraUUIDs(5 * group.userData.mergedPreviewParts);
      assert.equal(draws, 4 + 20 * parts, 'portal preview must preserve clone rolls');
      draws = 0;
      for (const child of group.children) cloneGiantFloraMaterial(child);
      assert.equal(draws, 4 * parts, 'giant promotion must preserve material clone rolls');

      assert(stems.castShadow && caps.castShadow && !gills.castShadow);
      assert.equal(caps.material.shadowSide, THREE.DoubleSide);
      assert(caps.material.vertexColors && new Set(caps.instanceColor.array).size > 3);
      assert.equal(caps.geometry.attributes.uv.getX(0), 0.5);
      assert.equal(caps.geometry.attributes.uv.getY(0), 0.5);
      assert.equal(gills.geometry.attributes.position.count, 1 + 2 * caps.geometry.parameters.widthSegments);
      assert(spores.layers.isEnabled(BLOOM_LAYER));
      const shader = { ...THREE.ShaderLib.standard, uniforms: {} };
      spores.material.onBeforeCompile(shader);
      assert.match(shader.vertexShader, /instanceMatrix \* localSpore/);
      const airborne = spores.instanceMatrix.array.slice();
      group.position.set(2, -0.3, 3);
      group.scale.setScalar(4.25);
      group.rotation.y = 1.2;
      group.updateMatrixWorld();
      let samples = 0;
      conformSurfaceChildrenToTerrain(group, (x, z) => { samples++; return height(x, z); });
      assert.equal(samples, stems.count);
      assert.deepEqual(spores.instanceMatrix.array, airborne);
      assert.deepEqual(caps.instanceMatrix.array, gills.instanceMatrix.array);
      for (const batch of [stems, caps, gills]) {
        assert.equal(batch.count, stems.count);
        assert.equal(batch.userData.surfaceLift, 0);
        for (let i = 0; i < batch.count; i++) {
          const matrix = new THREE.Matrix4();
          batch.getMatrixAt(i, matrix);
          const root = new THREE.Vector3().setFromMatrixPosition(matrix).applyMatrix4(group.matrixWorld);
          assert(Math.abs(root.y - height(root.x, root.z)) < 1e-6, 'each part must sit on its own slope sample');
        }
      }
      group.userData.catalog = { key: 'flora:grove:bigmushroom' };
      const firstCap = new THREE.Matrix4();
      caps.getMatrixAt(0, firstCap);
      const origin = new THREE.Vector3(0.012, 1, 0.01).applyMatrix4(firstCap).applyMatrix4(group.matrixWorld);
      const ray = new THREE.Raycaster(origin, new THREE.Vector3(0, -1, 0));
      const hits = ray.intersectObject(caps);
      assert(hits.some(hit => hit.instanceId === 0));
      assert.equal(findCatalogSubjectInHits(hits).subject, group.userData.catalog);
    }
  });
} finally {
  Math.random = originalRandom;
  state.userSettings.pbrDetails = pbr;
}

assert.match(
  readFileSync(new URL('../src/world/flora-placement.js', import.meta.url), 'utf8'),
  /kind === "mushroom" \|\| kind === "bigmushroom"\) \{\s*conformSurfaceChildrenToTerrain\(f, worldState.heightFn\);/,
  'World generation must ground each family after final placement and scale.'
);

console.log('mushroom-slope-grounding-static.test.mjs passed');
