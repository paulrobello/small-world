import assert from 'node:assert/strict';
import * as THREE from 'three';
import { BIOMES } from '../src/biomes.js';
import { mulberry32 } from '../src/seed.js';
import { findCatalogSubjectInHits } from '../src/photoSubject.js';

globalThis.__APP_VERSION__ = 'test';
const { BLOOM_LAYER } = await import('../src/postfx.js');
const { FLORA_BUILDERS, withIsolatedFloraPool } = await import('../src/flora.js');

function buildSequence(kind, biome, budgets) {
  const original = Math.random;
  const random = mulberry32(1234);
  let calls = 0;
  try {
    Math.random = () => { calls++; return random(); };
    return withIsolatedFloraPool(() => budgets.map(expected => {
      calls = 0;
      const plant = FLORA_BUILDERS[kind](biome);
      assert.equal(calls, expected, 'Preserve the pre-batching seeded stream, including Three UUIDs.');
      assert(plant.children.every(child => !child.layers.isEnabled(BLOOM_LAYER)));
      plant.userData.catalog = { category: 'flora', variant: kind, biomeId: biome.id };
      return plant;
    }));
  } finally {
    Math.random = original;
  }
}

function checkPick(mesh, x, z) {
  mesh.updateWorldMatrix(true, false);
  const ray = new THREE.Raycaster(new THREE.Vector3(x, 3, z), new THREE.Vector3(0, -1, 0));
  const pick = findCatalogSubjectInHits(ray.intersectObject(mesh));
  assert.equal(pick?.subject.variant, mesh.parent.userData.catalog.variant);
}

const frozen = BIOMES.find(b => b.id === 'frozen');
const [pine, second] = buildSequence('snowpine', frozen, [52, 24]);
const canopy = pine.children.find(child => child.userData.snowpinePart === 'bough');
assert.equal(canopy.geometry, second.children.find(child => child.userData.snowpinePart === 'bough').geometry);
checkPick(canopy, 0.1, 0.1);
const shader = { ...THREE.ShaderLib.standard, uniforms: {} };
canopy.material.onBeforeCompile(shader);
assert(shader.vertexShader.includes('windAmp') && shader.fragmentShader.includes('snowMask'));

for (const biome of BIOMES.filter(b => b.flora.includes('berrybush'))) {
  const bushes = buildSequence('berrybush', biome, [612, 575, 560, 595]);
  const fruitCounts = [10, 9, 8, 11];
  for (const [i, bush] of bushes.entries()) {
    assert.equal(bush.children.length, 2);
    assert(bush.children.every(child => child.isInstancedMesh));
    const [leaves, fruit] = bush.children;
    assert.equal(leaves.count, 66);
    assert.equal(leaves.castShadow, biome.shadowLod?.microFloraShadows !== false);
    assert.equal(leaves.geometry, bushes[0].children[0].geometry);
    assert.equal(leaves.geometry.index.count / 3, 40);
    assert.equal(leaves.instanceColor.count, leaves.count);
    assert(new Set(leaves.instanceColor.array).size > leaves.count);
    assert.equal(leaves.geometry.attributes.color.count, leaves.geometry.attributes.position.count);
    const leafShader = { ...THREE.ShaderLib.standard, uniforms: {} };
    leaves.material.onBeforeCompile(leafShader);
    assert(leafShader.vertexShader.includes('uLeafPlateWind'));
    assert(leafShader.fragmentShader.includes('float spine'));
    assert.equal(bush.userData.mergedPreviewParts, 3);
    assert.equal(fruit.geometry.index.count / 3, 80);
    assert.equal(fruit.count, fruitCounts[i]);
    assert.equal(fruit.castShadow, biome.shadowLod?.microFloraShadows !== false);
    assert(fruit.material.vertexColors && fruit.geometry.attributes.color);
    const matrix = new THREE.Matrix4();
    fruit.getMatrixAt(fruit.count - 1, matrix);
    if (i === 0) {
      assert.deepEqual(matrix.elements.slice(12, 15), [0.07302573936292522, 0.5006908453739276, 0.2753557409353701].map(Math.fround));
    }
    checkPick(fruit, matrix.elements[12], matrix.elements[14]);
  }
}
