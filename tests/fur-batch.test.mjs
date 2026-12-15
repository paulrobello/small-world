import assert from 'node:assert/strict';
import * as THREE from 'three';
import { applyShellFur, sharedFurUniforms } from '../src/fur.js';
import { findPhotoCatalogSubject } from '../src/photoSubject.js';
import { mulberry32 } from '../src/seed.js';

globalThis.__APP_VERSION__ = 'test';
const { disposeGroup } = await import('../src/state.js');

for (const layers of [4, 8]) {
  const body = new THREE.Mesh(new THREE.IcosahedronGeometry(0.42, 1), new THREE.MeshStandardMaterial());
  body.userData.catalog = { key: 'fauna:walker:verdant' };
  body.scale.set(1, 0.82, 1.25);
  body.castShadow = true;
  const original = Math.random;
  let batches;
  try {
    // Reproduce the old construction path's UUID consumption, so a seed
    // still picks the same creatures and placements after a furry body.
    Math.random = mulberry32(123);
    const template = new THREE.ShaderMaterial();
    for (let i = 0; i < layers; i++) new THREE.Mesh(body.geometry, template.clone());
    const next = Math.random();
    Math.random = mulberry32(123);
    batches = applyShellFur(body, {}, { layers, length: 0.08, patternType: 1, stripeBandCount: 3 });
    assert.equal(Math.random(), next);
  } finally {
    Math.random = original;
  }
  assert.equal(batches.length, 1);
  const [shell] = batches;
  assert.ok(shell.isInstancedMesh && shell.userData.isFurShell);
  assert.equal(shell.count, layers);
  assert.equal(shell.geometry, body.geometry);
  assert.equal(shell.material.uniforms.uLayers.value, layers);
  assert.equal(shell.material.uniforms.uLightDir, sharedFurUniforms.uLightDir);
  assert.equal(shell.material.uniforms.uStripeBandCount.value, 3);
  assert.equal(shell.castShadow, false);
  assert.equal(shell.boundingSphere.radius, body.geometry.boundingSphere.radius + 0.08);
  assert.deepEqual(shell.boundingBox, body.geometry.boundingBox.clone().expandByScalar(0.08));
  body.updateMatrixWorld();
  assert.deepEqual(shell.matrixWorld.elements, body.matrixWorld.elements);
  const camera = new THREE.PerspectiveCamera();
  camera.position.z = 3;
  camera.updateMatrixWorld();
  const hit = findPhotoCatalogSubject({ camera, root: body });
  assert.equal(hit.object, body);
  assert.equal(hit.subject.key, body.userData.catalog.key);
  let disposals = 0;
  shell.addEventListener('dispose', () => disposals++);
  disposeGroup(body);
  assert.equal(disposals, 1, 'the instance buffer should be released with its material');
}
