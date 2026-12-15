// Behavioral coverage for the seaweed flora builder (src/flora/garden.js)
// and its per-biome spawn weighting. Protects: only the coral atoll biome
// spawns seaweed (double-weighted alongside branching/brain/cup coral), and
// the builder produces multi-segment wind-swaying blades with the
// surfaceReachRange/baseHeight metadata placement needs to clamp seaweed
// height to water depth. Also checks the coastal builders' seeded draw order.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BIOMES } from '../src/biomes.js';
import { mulberry32 } from '../src/seed.js';

globalThis.__APP_VERSION__ = 'test';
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

globalThis.window = { location: { search: '' }, matchMedia: () => ({ matches: false }) };
Object.defineProperty(globalThis, 'navigator', { value: { maxTouchPoints: 0 }, configurable: true });

const { FLORA_BUILDERS, withIsolatedFloraPool } = await import('../src/flora.js');
const { INSPECT_FLORA_KINDS } = await import('../src/inspect.js');

const worldSource = ["world.js","world/atmosphere.js","world/flora-placement.js","world/fauna-population.js","world/ground-cover.js","world/portal-placement.js"].map((p) => readFileSync(new URL("../src/" + p, import.meta.url), "utf8")).join("\\n");

const coral = BIOMES.find((biome) => biome.id === 'coral');
assert(coral, 'coral atoll biome should exist.');
assert(coral.flora.includes('seaweed'), 'coral atoll should include seaweed in its flora mix.');
assert.equal(
  coral.flora.filter((kind) => kind === 'seaweed').length,
  16,
  'coral atoll should double seaweed weighting from 8 to 16 flora slots.'
);
assert.equal(
  coral.flora.filter((kind) => kind === 'coral').length,
  4,
  'coral atoll should double branching coral weighting from 2 to 4 flora slots.'
);
assert.equal(
  coral.flora.filter((kind) => kind === 'braincoral').length,
  2,
  'coral atoll should double brain coral weighting from 1 to 2 flora slots.'
);
assert.equal(
  coral.flora.filter((kind) => kind === 'cupcoral').length,
  2,
  'coral atoll should double cup coral weighting from 1 to 2 flora slots.'
);

for (const biome of BIOMES) {
  if (biome.id === 'coral') continue;
  assert.equal(biome.flora.includes('seaweed'), false, `${biome.id} should not spawn seaweed yet.`);
}

// The next random number after each pre-batching build, first cold then warm.
for (const [kind, strength, nextValues] of [
  ['seaweed', 2.2, [0.9376664184965193, 0.7798923880327493, 0.3944947379641235]],
  ['reed', 1.6, [0.5148168068844825, 0.8005605204962194, 0.02734718774445355]],
  ['beachsucculent', 0.7, [0.2550391412805766, 0.6951455108355731, 0.11561158415861428]],
]) {
  withIsolatedFloraPool(() => {
    const original = Math.random;
    Math.random = mulberry32(0x3f2a);
    try {
      for (const expected of nextValues) {
        const group = FLORA_BUILDERS[kind](coral);
        assert.equal(Math.random(), expected, `${kind} shifted downstream seed rolls`);
        const succulent = kind === 'beachsucculent';
        assert.equal(group.children.length, succulent ? 2 : 1);
        assert(group.children.every(m => m.castShadow === succulent));
        const [mesh] = group.children;
        if (succulent) assert(mesh.isInstancedMesh && mesh.count >= 6 && mesh.count <= 8);
        assert(mesh.material.vertexColors);
        const { position, color } = mesh.geometry.attributes;
        assert.equal(color.count, position.count);
        assert(position.array.every(Number.isFinite) && color.array.every(Number.isFinite));
        const shader = { uniforms: {}, vertexShader: '#include <common>\n#include <begin_vertex>' };
        mesh.material.onBeforeCompile(shader);
        assert.equal(shader.uniforms.uWindStrength.value, strength);
      }
    } finally {
      Math.random = original;
    }
  });
}

const seaweed = withIsolatedFloraPool(() => FLORA_BUILDERS.seaweed(coral));
const blade = seaweed.children[0];
const { position } = blade.geometry.attributes;
const verticesPerBlade = 3 * (6 + 1); // two margins and a center rib, six height segments
const blades = position.count / verticesPerBlade;
assert(Number.isInteger(blades) && blades >= 4 && blades <= 7);
for (let i = 0; i < position.count; i += verticesPerBlade) {
  const height = position.getY(i);
  assert(height >= 0.62 && height <= seaweed.userData.baseHeight + 1e-6);
  for (let j = 3; j < verticesPerBlade; j += 3) {
    assert(position.getY(i + j) < position.getY(i + j - 3));
  }
  assert.equal(position.getY(i + verticesPerBlade - 1), 0);
}
assert.deepEqual(
  seaweed.userData.surfaceReachRange,
  [0.5, 0.95],
  'Seaweed should expose a surface-reach range for water-surface fitting.'
);
assert.equal(seaweed.userData.baseHeight, 0.8, 'Seaweed should expose its base height for water-surface fitting.');

assert(
  worldSource.includes('const MEDIUM_DEEP_WATER_FLORA = new Set(["seaweed"])')
    && worldSource.includes('const WATER_FLORA_DEPTH_RANGE = {')
    && worldSource.includes('seaweed: [2.1, 3.7]')
    && worldSource.includes('const surfaceReach = f.userData.surfaceReachRange')
    && worldSource.includes('const targetReach = surfaceReach[0] + Math.random() * (surfaceReach[1] - surfaceReach[0])')
    && worldSource.includes('const WATER_FLORA_SURFACE_CLEARANCE = 0.10')
    && worldSource.includes('const maxHeight = Math.max(0, depth - WATER_FLORA_SURFACE_CLEARANCE)')
    && worldSource.includes('const targetHeight = Math.min(depth * targetReach, maxHeight)')
    && worldSource.includes('s = targetHeight / baseHeight')
    && !worldSource.includes('s *= targetHeight / baseHeight'),
  'World placement should restrict seaweed to medium/deep water and replace random scale with a surface-clamped height.'
);

assert(
  INSPECT_FLORA_KINDS.includes('seaweed'),
  'Inspect flora catalog should expose the seaweed specimen.'
);

console.log('seaweed-flora-static.test.mjs passed');
