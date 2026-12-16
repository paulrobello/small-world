import assert from 'node:assert/strict';
import * as THREE from 'three';
import { BIOMES } from '../src/biomes.js';
import { mulberry32 } from '../src/seed.js';

globalThis.__APP_VERSION__ = 'test';
const { state } = await import('../src/state.js');
const { FLORA_BUILDERS, withIsolatedFloraPool } = await import('../src/flora.js');
const { cloneGiantFloraMaterial, skipFloraUUIDs } = await import('../src/flora/_shared.js');

// The original unbatched builders consumed these counts with detail maps off.
// Three.js allocates UUIDs from the same seeded stream as world placement.
const settings = state.userSettings;
const pbr = settings.pbrDetails;
const originalRandom = Math.random;
try {
  settings.pbrDetails = false;
  for (const [variant, cold, warm, preview, id = 'golden'] of [
    ['dandylion', 728, 680, 204],
    ['mushroom', 43, 23, 64],
    ['balloontree', 3952, 4075, 304, 'cloud'],
  ]) {
    const biome = BIOMES.find(b => b.id === id);
    const rng = mulberry32(0x2676);
    withIsolatedFloraPool(() => {
      for (const expected of [cold, warm]) {
        let count = 0;
        Math.random = () => { count++; return rng(); };
        const group = FLORA_BUILDERS[variant](biome);
        assert.equal(count, expected, variant + ' must preserve the world seed stream');
        count = 0;
        group.clone(true).traverse(child => {
          child.geometry?.clone();
          child.material?.clone();
        });
        skipFloraUUIDs(5 * (group.userData.mergedPreviewParts ?? 0));
        assert.equal(count, preview, variant + ' must preserve portal preview clone rolls');
      }
    });
  }
  for (const [variant, id, draws, meshes] of [
    ['balloontree', 'cloud', 3952, 5],
    ['balloontree', 'desert', 865, 2],
    ['fairyring', 'verdant', 372, 5],
    ['bigmushroom', 'golden', 140, 4],
  ]) {
    const rng = mulberry32(0x2676);
    let count = 0;
    Math.random = () => { count++; return rng(); };
    const biome = BIOMES.find(b => b.id === id);
    const group = withIsolatedFloraPool(() => FLORA_BUILDERS[variant](biome));
    assert.equal(count, draws, variant + ' must leave the world stream unchanged');
    assert.equal(group.children.length, meshes);
    if (variant === 'bigmushroom') {
      const spots = group.children.find(c => c.userData.spotCount);
      assert.equal(spots.userData.spotCount, 5);
      assert.equal(spots.geometry.attributes.color.count, spots.geometry.attributes.position.count);
      group.traverse(child => {
        if (child.isMesh) child.material = cloneGiantFloraMaterial(child);
      });
      assert.equal(count, 172, 'Giant promotion preserves the former eight material clones');
    } else if (variant === 'fairyring') {
      const [stems, caps, gills] = group.children.filter(c => c.isInstancedMesh);
      assert.equal(stems.count, 12);
      assert.equal(caps.count, stems.count);
      assert.equal(gills.count, stems.count);
      assert(stems.castShadow && caps.castShadow && !gills.castShadow);
      assert.equal(caps.material.shadowSide, THREE.DoubleSide);
      assert.deepEqual(caps.instanceMatrix.array, gills.instanceMatrix.array);
      assert.deepEqual(stems.instanceMatrix.array, caps.instanceMatrix.array, "Freckles must follow each tilted cap");
      assert.equal(group.children[0].geometry.attributes.color.count, group.children[0].geometry.attributes.position.count);
      assert(group.children[1].layers.isEnabled(1), "The hollow should contribute to bloom");
      assert(new Set(caps.instanceColor.array).size > 3);
      assert.equal(group.userData.willowispCount, 3);
    } else {
      const canopy = group.children.find(c => c.geometry.attributes.aPuffLocal && !c.material.transparent);
      const shader = { ...THREE.ShaderLib.standard, uniforms: {} };
      canopy.material.onBeforeCompile(shader);
      assert.equal(canopy.material.defines.WIND_LOCAL_HEIGHT, 'aPuffLocal.y');
      assert.match(shader.vertexShader, /attribute vec3 aPuffLocal;/);
      assert.match(shader.vertexShader, /max\(WIND_LOCAL_HEIGHT, 0\.0\)/);
      assert.match(shader.vertexShader, /vBalloonTint = mix\(shade, glow, lightSide\)/);
      assert.match(shader.fragmentShader, /diffuseColor.rgb \*= vBalloonTint/);
      assert.equal(shader.uniforms.uTime, state.windUniforms.uTime);
    }
  }
} finally {
  Math.random = originalRandom;
  settings.pbrDetails = pbr;
}


// A sloping hillside must not bury mushrooms at the rim of the clearing.
const { applyFlatZonesToHeightFn } = await import('../src/world-constants.js');
const hillside = (x) => x;
const clearing = applyFlatZonesToHeightFn(hillside, [{ cx: 0, cz: 0, r: 2, innerRadius: 1, flatY: 0 }]);
assert.equal(clearing(1, 0), 0);
assert.equal(clearing(-1, 0), 0);
assert.ok(clearing(1.5, 0) > 0 && clearing(1.5, 0) < 1.5);
assert.equal(clearing(2, 0), 2);

console.log('flora-detail-batching.test.mjs passed');
