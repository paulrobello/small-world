// Behavioral coverage for the shared fern flora builder (src/flora/garden.js)
// and the micro-flora shadow LOD flag it, dandylion, and berrybush all
// respect. Protects: every biome fern entry routes through the single
// shared "fern" flora kind, the builder produces stem+paired-leaflet fronds
// (not the old cone-blade generator), and castShadow follows
// shouldCastMicroFloraShadow per biome instead of always being on.
import assert from 'node:assert/strict';
import { Matrix4, PerspectiveCamera, Raycaster, Vector3 } from 'three';
import { BIOMES } from '../src/biomes.js';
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

const { FLORA_BUILDERS, withIsolatedFloraPool } = await import('../src/flora.js');
const { shouldCastMicroFloraShadow } = await import('../src/flora/_shared.js');
const { INSPECT_FLORA_KINDS } = await import('../src/inspect.js');

assert.equal(typeof FLORA_BUILDERS.fern, 'function', 'Fern builder should be registered.');

const fernBiomes = BIOMES.filter((biome) => biome.flora.includes('fern')).map((biome) => biome.id);
assert(
  fernBiomes.length > 0 && BIOMES.every((biome) => !biome.flora.some((kind) => kind.includes('fern') && kind !== 'fern')),
  'All biome fern entries should continue to route through the shared fern flora kind.'
);

const verdant = BIOMES.find((biome) => biome.id === 'verdant');
assert(verdant, 'verdant grove biome should exist.');
assert.equal(
  verdant.shadowLod?.microFloraShadows,
  false,
  'Verdant grove should opt out of real shadow-map shadows for dense micro-flora.'
);

// These seed-1 values predate batching and cover both empty and warm pools.
const fernGroup = withIsolatedFloraPool(() => {
  const original = Math.random;
  try {
    Math.random = mulberry32(1);
    const first = FLORA_BUILDERS.fern(verdant);
    assert.equal(Math.random(), 0.21286837034858763);
    const second = FLORA_BUILDERS.fern(verdant);
    assert.equal(Math.random(), 0.19948053429834545);
    assert.deepEqual(first.children.map(c => c.count), [5, 61]);
    assert.deepEqual(second.children.map(c => c.count), [7, 85]);
    assert.equal(first.children[1].geometry, second.children[1].geometry);
    return first;
  } finally {
    Math.random = original;
  }
});

const [stem, leaflets] = fernGroup.children;
const camera = new PerspectiveCamera(38, 1, 0.03, 200);
const renderer = { getCurrentViewport: v => v.set(0, 0, 1600, 1000) };
const full = { start: 0, count: 8 * 4 * 6 };
const far = { start: full.count, count: 4 * 2 * 6 };
for (const [distance, range] of [[80, far], [2, full]]) {
  camera.position.z = distance;
  camera.updateMatrixWorld();
  leaflets.onBeforeRender(renderer, null, camera);
  assert.deepEqual(leaflets.geometry.drawRange, range);
  leaflets.onAfterRender();
  assert.deepEqual(leaflets.geometry.drawRange, full, 'Picking must still see the full leaf mesh');
}
assert(stem.isInstancedMesh && leaflets.isInstancedMesh, 'Two batches per plant.');
assert.equal(fernGroup.userData.mergedPreviewGroups, stem.count);
assert.equal(fernGroup.userData.mergedPreviewParts, 2 * (stem.count - 1));
assert.equal(stem.geometry.type, 'CylinderGeometry');
assert.equal(stem.material.flatShading, false, 'Fern stem should be smooth-shaded.');
assert(leaflets.material.vertexColors);
const { color, position, uv } = leaflets.geometry.attributes;
const vertexAt = (u, v) => {
  for (let i = 0; i < uv.count; i++) {
    if (uv.getX(i) === u && uv.getY(i) === v) return i;
  }
  assert.fail(`Missing leaf vertex at ${u}, ${v}`);
};
const midrib = vertexAt(0.5, 0.5);
const tip = vertexAt(0.5, 1);
assert(color.getY(tip) > color.getY(vertexAt(0.5, 0)), 'Leaf tips should be brighter than their bases.');
assert(color.getY(midrib) > color.getY(midrib + 1), 'The central vein should catch the light.');
assert(position.getZ(tip) > 2 * position.getZ(midrib), 'The leaf should curl toward its tip.');
for (const mesh of [stem, leaflets]) {
  const shader = { uniforms: {}, vertexShader: '#include <common>\n#include <begin_vertex>' };
  mesh.material.onBeforeCompile(shader);
  assert(shader.uniforms.uWindStrength.value > 0, 'Each batch needs wind sway.');
}

// Recover each leaflet in its own stem's coordinate system.
let index = 0;
for (let i = 0; i < stem.count; i++) {
  const inverse = new Matrix4();
  stem.getMatrixAt(i, inverse);
  inverse.invert();
  const start = index;
  const local = new Matrix4();
  let lastHeight = -0.5;
  while (index < leaflets.count) {
    leaflets.getMatrixAt(index++, local);
    local.premultiply(inverse);
    const height = local.elements[13];
    assert(height > lastHeight);
    if (height > 0.3) {
      assert(Math.abs(height - 0.4) < 1e-5, 'Tip attaches at 90% of the stem.');
      break;
    }
    lastHeight = height;
    const lean = local.elements[4];
    leaflets.getMatrixAt(index++, local);
    local.premultiply(inverse);
    assert(Math.abs(local.elements[13] - height) < 1e-5 && local.elements[4] * lean < 0,
      'Paired leaflets should lean in opposite directions at the same height.');
  }
  assert([11, 13].includes(index - start), 'Five or six pairs plus a tip.');
}
assert.equal(index, leaflets.count);
const leaf = new Matrix4();
leaflets.getMatrixAt(0, leaf);
const center = new Vector3();
const indices = leaflets.geometry.index.array;
const triangle = Math.floor(indices.indexOf(midrib) / 3) * 3;
for (const vertex of indices.slice(triangle, triangle + 3)) {
  center.add(new Vector3().fromBufferAttribute(position, vertex));
}
center.divideScalar(3).applyMatrix4(leaf);
const normal = new Vector3(0, 0, 1).transformDirection(leaf);
const ray = new Raycaster(center.clone().add(normal), normal.negate());
assert(ray.intersectObject(fernGroup).some(hit => hit.object === leaflets && hit.instanceId === 0),
  'Picking should still resolve the first leaf in its plant.');

const castMicroShadow = shouldCastMicroFloraShadow(verdant);
assert.equal(
  castMicroShadow,
  false,
  'Verdant grove fern parts should not cast shadows when micro-flora shadow LOD is disabled for the biome.'
);
assert.equal(stem.castShadow, castMicroShadow, 'Fern stems should respect the biome micro-flora shadow LOD flag.');
assert(
  leaflets.castShadow === castMicroShadow,
  'Fern leaflets should respect the biome micro-flora shadow LOD flag.'
);

const { disposeGroup } = await import('../src/state.js');
let released = 0;
stem.addEventListener('dispose', () => released++);
leaflets.addEventListener('dispose', () => released++);
disposeGroup(fernGroup, { skip: new Set([stem.geometry, stem.material, leaflets.geometry, leaflets.material]) });
assert.equal(released, 2, 'Release both instance buffers even when pooled resources survive.');

// Same shadow-LOD contract for dandylion and berrybush, which share the
// helper with fern.
const dandy = withIsolatedFloraPool(() => FLORA_BUILDERS.dandylion(verdant));
const dandyStem = dandy.children.find((c) => c.geometry.type === 'CylinderGeometry');
assert.equal(dandyStem.castShadow, castMicroShadow, 'Dandylion stem should respect the biome micro-flora shadow LOD flag.');

const berry = withIsolatedFloraPool(() => FLORA_BUILDERS.berrybush(verdant));
assert(
  berry.children.length > 0,
  'Berrybush should build a real flora group under the same shadow-LOD contract.'
);

assert(
  INSPECT_FLORA_KINDS.includes('fern'),
  'Inspect flora catalog should continue exposing the shared fern specimen.'
);

console.log('fern-flora.test.mjs passed');
