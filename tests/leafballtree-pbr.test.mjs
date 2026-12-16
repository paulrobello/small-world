// Behavioral coverage for the leafball tree's trunk/leaf PBR materials
// (src/pbr.js) and the geometry they're applied to (src/flora/trees.js).
// Protects: the trunk and canopy leaves build MeshPhysicalMaterial through
// dedicated PBR helpers (falling back to plain MeshStandardMaterial only
// under LOWFX/no-pbrDetails), have normal/roughness/specular maps and
// values strong enough to read under inspect lighting, and the leaf
// geometry has enough length/width segments plus rib-lift z displacement
// for veins to read beyond the texture maps.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { mulberry32 } from '../src/seed.js';

globalThis.__APP_VERSION__ = 'test';
globalThis.window = { location: { search: '' }, matchMedia: () => ({ matches: false }) };
Object.defineProperty(globalThis, 'navigator', { value: { maxTouchPoints: 0 }, configurable: true });
globalThis.document = {
  createElement() {
    return {
      width: 0,
      height: 0,
      getContext() {
        return {
          createImageData(w, h) {
            return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
          },
          putImageData() {},
        };
      },
    };
  },
};

const { state } = await import('../src/state.js');
const { BIOMES } = await import('../src/biomes.js');
const { FLORA_BUILDERS, withIsolatedFloraPool } = await import('../src/flora.js');
const { skipFloraUUIDs } = await import('../src/flora/_shared.js');
const { makeLeafballTreeTrunkPBRMaterial, makeLeafballTreeLeafPBRMaterial } = await import('../src/pbr.js');

state.userSettings.pbrDetails = true;

const golden = BIOMES.find((biome) => biome.id === 'golden');
assert(golden, 'golden steppe biome should exist.');

// Build a real leafball tree and inspect its actual meshes instead of
// grepping the builder's source text.
const tree = withIsolatedFloraPool(() => FLORA_BUILDERS.leafballtree(golden));

const trunk = tree.children.find((c) => c.geometry.type === 'CylinderGeometry');
assert(trunk, 'leafballtree should build a cylindrical trunk mesh.');
assert.equal(
  trunk.material.flatShading,
  false,
  'leafballtree trunk should be smooth-shaded so bark PBR detail is visible instead of faceted.'
);
assert.equal(
  trunk.material.type,
  'MeshPhysicalMaterial',
  'leafballtree trunk should build its material through the PBR helper (MeshPhysicalMaterial), not a plain fallback.'
);
assert.equal(trunk.material.specularIntensity, 0.46, 'leafballtree bark PBR should be strong enough to read under inspect lighting.');
assert.equal(trunk.material.normalScale.x, 0.90, 'leafballtree bark PBR normal strength should read under inspect lighting.');

const branches = tree.children.find(c => c.isInstancedMesh && c.material === trunk.material);
assert.equal(branches.count, 5);
assert.equal(branches.castShadow, true);
for (const wood of [trunk, branches]) {
  const { color, position } = wood.geometry.attributes;
  assert.equal(color.count, position.count);
  assert.ok(color.getX(0) > color.getZ(0), 'the bark warms toward the tips');
  assert.ok(color.getX(0) !== color.getX(1), 'bark grain should vary around the circumference');
}
const branchMatrix = new THREE.Matrix4();
const canopyOffset = tree.userData.obstacleTopY - 2.25;
for (let i = 0; i < branches.count; i++) {
  branches.getMatrixAt(i, branchMatrix);
  const root = new THREE.Vector3(0, -0.5, 0).applyMatrix4(branchMatrix);
  const tip = new THREE.Vector3(0, 0.5, 0).applyMatrix4(branchMatrix);
  assert.ok(Math.abs(Math.hypot(root.x, root.z) - 0.03) < 1e-6);
  assert.ok(Math.abs(root.y - (1.10 + canopyOffset + i * 0.025)) < 1e-6);
  assert.ok(Math.abs(Math.hypot(tip.x, tip.z) - 0.62) < 1e-6);
  assert.ok(Math.abs(tip.y - (1.34 + canopyOffset + (i % 2) * 0.10)) < 1e-6);
}
const leafBatches = tree.children.filter(c => c.geometry.userData.detailCount);
assert.equal(leafBatches.length, 3);
const [leafBatch] = leafBatches;
assert(leafBatch, 'leafballtree should build at least one visible (non-outline) leaf batch.');
assert.equal(
  leafBatch.material.type,
  'MeshPhysicalMaterial',
  'leafballtree leaves should build their material through the PBR helper (MeshPhysicalMaterial), not a plain fallback.'
);
assert.equal(leafBatch.material.specularIntensity, 0.58, 'leafballtree leaf PBR should be strong enough for subtle highlights to read.');
assert.equal(leafBatch.material.normalScale.x, 0.72, 'leafballtree leaf PBR normal strength should read under inspect lighting.');

// buildLeafGeo produces (lengthSegs + 1) * (widthSegs + 1) vertices; the
// leafballtree leaf uses lengthSegs: 14, widthSegs: 8 for enough geometry
// resolution, and centerRibLift/secondaryRibLift should visibly displace
// vertices along the leaf's local z-axis so ribs read beyond the texture.
const leafGeo = leafBatch.geometry;
const outlines = tree.children.filter(c => c.isInstancedMesh && c.renderOrder === -1);
assert.equal(outlines.length, 1);
const [outlineBatch] = outlines;
assert(outlineBatch.material.color.toArray().every(Number.isFinite), "Outline should accept hex palette entries");
assert.equal(outlineBatch.castShadow, false);
assert.equal(outlineBatch.count, 205, 'every leaf should keep its outline');
assert.deepEqual([...outlineBatch.instanceMatrix.array], leafBatches.flatMap(batch => [...batch.instanceMatrix.array]));
assert.equal(tree.children.length, 6, 'one trunk, one branch batch, one outline and three fill bands');
assert.equal(outlineBatch.geometry.drawRange.count, leafGeo.drawRange.count / 4, 'the outline should omit the interior rib grid');
assert.equal(leafBatch.instanceColor.count, leafBatch.count);
assert.ok(new Set(leafBatch.instanceColor.array.filter((_, i) => i % 3 === 0)).size > 1,
  'leaves in a single canopy band should vary in tone');
const edge = outlineBatch.geometry.attributes.position;
for (let row = 0; row <= 14; row++) {
  for (const side of [0, 1]) {
    const outer = edge.getX(row * 3 + side * 2);
    const inner = leafGeo.attributes.position.getX(row * 9 + side * 8);
    assert.ok(Math.abs(outer / inner - 1.075) < 1e-5, 'outline must follow the full curved leaf contour');
  }
}
assert.equal(
  leafGeo.attributes.position.count,
  15 * 9,
  'leafballtree leaves should have enough geometry (lengthSegs: 14, widthSegs: 8) for veins to read beyond texture maps.'
);
let minZ = Infinity;
let maxZ = -Infinity;
for (let i = 0; i < leafGeo.attributes.position.count; i++) {
  const z = leafGeo.attributes.position.getZ(i);
  if (z < minZ) minZ = z;
  if (z > maxZ) maxZ = z;
}
assert(
  maxZ - minZ > 0.02,
  'leafballtree leaf geometry should have visible center/secondary rib lift displacing vertices along z.'
);
assert.equal(leafBatch.material.flatShading, false, 'leafballtree leaves should use smooth shading, not flat plates.');

const camera = new THREE.PerspectiveCamera(38, 1, 0.03, 400);
const shadowCamera = new THREE.OrthographicCamera();
const full = { start: 0, count: 14 * 8 * 6 };
const orbit = { start: full.count, count: 14 * 4 * 6 };
const far = { start: full.count + orbit.count, count: 7 * 2 * 6 };
assert.equal(leafGeo.index.count, far.start + far.count);
const renderer = { getCurrentViewport: v => v.set(0, 0, 1600, 1000) };
const farVertices = new Set(leafGeo.index.array.slice(far.start));
assert.equal(farVertices.size, 24);
for (let row = 0; row <= 14; row += 2) {
  for (const col of [0, 4, 8]) assert(farVertices.has(row * 9 + col));
}
const orbitVertices = new Set(leafGeo.index.array.slice(orbit.start, far.start));
for (let row = 0; row <= 14; row++) {
  for (const col of [0, 4, 8]) {
    assert.ok(orbitVertices.has(row * 9 + col), 'orbit must retain every edge and spine sample');
  }
}
function checkDraw(distance, scale, range) {
  tree.scale.setScalar(scale);
  tree.updateMatrixWorld(true);
  camera.position.z = distance;
  camera.updateMatrixWorld(true);
  outlineBatch.onBeforeRender(renderer, null, camera);
  assert.equal(outlineBatch.geometry.drawRange.count, range === far ? far.count : full.count / 4);
  outlineBatch.onAfterRender();
  assert.equal(outlineBatch.geometry.drawRange.start, 0);
  for (const batch of leafBatches) {
    assert.equal(batch.geometry, leafGeo);
    assert.equal(batch.castShadow, true);
    batch.onBeforeShadow(null, batch, camera, shadowCamera, leafGeo, null, null);
    assert.deepEqual(leafGeo.drawRange, orbit, 'shadows should use the 112-triangle grid even up close');
    batch.onAfterShadow(null, batch, camera, shadowCamera, leafGeo, null, null);
    assert.deepEqual(leafGeo.drawRange, full, 'shadow draws must restore shared geometry before color draws');
    batch.onBeforeRender(renderer, null, camera, leafGeo);
    assert.deepEqual(leafGeo.drawRange, range);
    batch.onAfterRender(null, null, camera, leafGeo);
    assert.deepEqual(leafGeo.drawRange, full, 'shared geometry must be restored for picking');
  }
}
checkDraw(4, 1, full);
checkDraw(20, 1, orbit);
checkDraw(40, 1, far);
camera.zoom = 2;
camera.updateProjectionMatrix();
checkDraw(40, 1, orbit);
camera.zoom = 1;
camera.updateProjectionMatrix();
checkDraw(40, 5, full);
checkDraw(4, 1, full);
const ray = new THREE.Raycaster(new THREE.Vector3(0, tree.userData.obstacleTopY - 0.9, 3), new THREE.Vector3(0, 0, -1));
const hits = ray.intersectObject(tree).filter(hit => hit.object.geometry === leafGeo);
assert.ok(hits.length && hits.every(hit => hit.faceIndex < full.count / 3), 'picking uses only detailed triangles');

const shade = new THREE.Color(golden.leafballTreePalette.leaves[0]);
const greens = leafBatch.instanceColor.array.filter((_, i) => i % 3 === 1);
assert.ok(Math.max(...greens) > shade.g * 1.11, 'upper shade rows must blend toward the midtone beyond the warmth variation');
assert.ok(Math.max(...greens.slice(-10)) <= shade.g * 1.111, 'the lowest row keeps its bronze color');

// Direct construction coverage for the two PBR helpers themselves: both
// build a full MeshPhysicalMaterial with normal/roughness/specular maps
// when PBR details are enabled, and fall back to a plain
// MeshStandardMaterial (no canvas work at all) when they're disabled.
const trunkMat = makeLeafballTreeTrunkPBRMaterial({ color: '#7a5230' });
assert(trunkMat.normalMap?.isTexture && trunkMat.roughnessMap?.isTexture && trunkMat.specularIntensityMap?.isTexture,
  'leafballtree bark PBR should generate normal, roughness, and specular intensity maps.');

const leafMat = makeLeafballTreeLeafPBRMaterial({ color: '#4f7d2b' });
assert(leafMat.normalMap?.isTexture && leafMat.roughnessMap?.isTexture && leafMat.specularIntensityMap?.isTexture,
  'leafballtree leaf PBR should generate normal, roughness, and specular intensity maps.');

state.userSettings.pbrDetails = false;
withIsolatedFloraPool(() => {
  const random = Math.random;
  const rng = mulberry32(6);
  let rolls = 0;
  try {
    Math.random = () => { rolls++; return rng(); };
    const original = FLORA_BUILDERS.leafballtree(golden);
    assert.equal(rolls, 1535, 'cold leafball tree should preserve the seeded stream');
    rolls = 0;
    FLORA_BUILDERS.leafballtree(golden);
    assert.equal(rolls, 1499, 'warm leafball tree should preserve the seeded stream');
    rolls = 0;
    const preview = original.clone(true);
    preview.traverse(child => {
      if (child.geometry) child.geometry = child.geometry.clone();
      if (child.material) child.material = child.material.clone();
      if (child.geometry?.userData.detailCount) {
        assert.deepEqual(child.geometry.drawRange, full, 'detached previews must draw a single surface');
      }
    });
    skipFloraUUIDs(5 * original.userData.mergedPreviewParts);
    assert.equal(rolls, 244, 'portal clone should preserve the seeded stream');
  } finally {
    Math.random = random;
  }
});
const fallbackTrunk = makeLeafballTreeTrunkPBRMaterial({ color: '#7a5230' });
assert.equal(
  fallbackTrunk.type,
  'MeshStandardMaterial',
  'leafballtree PBR details should be skipped for low-FX mode or when the user setting disables them.'
);
assert(!(fallbackTrunk instanceof THREE.MeshPhysicalMaterial), 'the fallback material should not be a MeshPhysicalMaterial.');
state.userSettings.pbrDetails = true;

console.log('leafballtree-pbr.test.mjs passed');
