import assert from "node:assert/strict";
import { ShaderLib } from "three";

globalThis.__APP_VERSION__ = "test";
const { state } = await import("../src/state.js");
const { BIOMES } = await import("../src/biomes.js");
const { makeTerrain } = await import("../src/terrain.js");
const { WATER_SURFACE_Y } = await import("../src/world-constants.js");

state.userSettings.pbrDetails = false;
const height = (x) => WATER_SURFACE_Y + (x < -9 ? 1 : x < -3 ? 0.04 : x < 6 ? -0.7 : -3);

/** @param {object} biome */
function build(biome) {
  const original = Math.random;
  let draws = 0;
  try {
    Math.random = () => { draws++; return 0.5; };
    return { mesh: makeTerrain(biome, height), draws };
  } finally {
    Math.random = original;
  }
}

for (const id of ["coral", "marsh"]) {
  const biome = BIOMES.find((entry) => entry.id === id);
  const { mesh, draws } = build(biome);
  const dry = build({ ...biome, water: null });
  assert.equal(draws, dry.draws, "The shore must not advance the placement RNG.");
  const { position, color } = mesh.geometry.attributes;
  assert.deepEqual(position.array, dry.mesh.geometry.attributes.position.array);
  assert.deepEqual(mesh.geometry.index.array, dry.mesh.geometry.index.array);
  for (const [material, source] of [[mesh.material, ShaderLib.standard], [mesh.customDepthMaterial, ShaderLib.depth]]) {
    const shader = { ...source, uniforms: {} };
    material.onBeforeCompile(shader);
    assert.match(shader.fragmentShader, /terrainClipDistance\(vClipXZ\) > uClipRadius/);
  }

  // A uniform swatch isolates light variation from the biome's ground patches.
  const swatch = build({ ...biome, ground: Array(3).fill(biome.water), cliff: biome.water });
  const light = swatch.mesh.geometry.attributes.color;
  const baseline = dry.mesh.geometry.attributes.color;
  const shallow = [];
  const deep = [];
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    if (Math.abs(position.getZ(i)) > 15) continue;
    if (x < -10) assert.equal(color.getY(i), baseline.getY(i), "Dry ground retains its palette.");
    if (x > -8 && x < -4) assert.ok(color.getY(i) < baseline.getY(i) * 0.8, "The damp bank should read darker.");
    if (Math.abs(x) < 2) shallow.push(light.getY(i));
    if (x > 7 && x < 12) deep.push(light.getY(i));
  }
  assert.ok(Math.max(...shallow) > Math.min(...shallow) * 1.15, "Shallow beds should catch patterned light.");
  assert.ok(Math.max(...deep) < Math.min(...shallow), "Deep water should stay darker.");
  assert.equal(Math.max(...deep), Math.min(...deep), "Light patterns should fade out at depth.");
}
