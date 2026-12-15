import assert from "node:assert/strict";
import { ShaderLib } from "three";
import { BIOMES } from "../src/biomes.js";
import { mulberry32 } from "../src/seed.js";

globalThis.__APP_VERSION__ = "test";
const { makeParticles, stepParticles, makeFlySwarm, stepFlySwarms } = await import("../src/environment.js");

const counts = {
  leaf: 120, sand: 3120, snow: 900, rain: 520, cinder: 260, pollen: 240,
  lichenmote: 140, firefly: 90, bubble: 140, feather: 120, spark: 240,
};

const originalRandom = Math.random;
try {
  for (const biome of BIOMES) {
    Math.random = mulberry32(0x8a44);
    const points = makeParticles(biome);
    const { position, aSeed, aLife } = points.geometry.attributes;
    const { uTime, uAge } = points.material.uniforms;
    const kind = biome.particle;
    assert.equal(position.count, counts[kind], kind);

    // Eight draws per particle precede Three's allocation of object UUIDs.
    const expected = mulberry32(0x8a44);
    for (let i = 0; i < position.count; i++) {
      for (let j = 0; j < 6; j++) expected();
      assert.equal(aSeed.getX(i), Math.fround(expected() * 100), kind);
      assert.equal(aLife.getX(i), Math.fround(expected()), kind);
    }
    const initial = position.array.slice();
    stepParticles(points, 0.02, 31);
    stepParticles(points, 0.01, 31.01);
    assert.equal(uAge.value, 0.03);
    assert.equal(uTime.value, 31.01);
    assert.equal(aSeed.version, 0, kind);
    assert.equal(aLife.version, 0, kind);
    if (kind === "snow") {
      assert.equal(position.version, 0);
      assert.deepEqual(position.array, initial);
      assert.ok(points.geometry.boundingSphere.radius > 8);
    } else {
      assert.equal(position.version, 2, kind);
      assert.notDeepEqual(position.array, initial, kind);
    }
    const previous = position.version;
    stepParticles(points, 0, 38);
    assert.equal(position.version, previous, kind);
    assert.equal(uAge.value, 0.03);
    assert.equal(uTime.value, 31.01);
    points.geometry.dispose();
    points.material.dispose();
  }
} finally {
  Math.random = originalRandom;
}

const swarm = makeFlySwarm(1, 2, 3);
const shader = { ...ShaderLib.points, uniforms: {} };
swarm.material.onBeforeCompile(shader);
stepFlySwarms([swarm], 12.5);
assert.equal(shader.uniforms.uSwarmTime.value, 12.5);
assert.match(shader.vertexShader, /float t = uSwarmTime/);
assert.match(shader.fragmentShader, /float wings/);
assert.equal(swarm.geometry.attributes.position.count, 9);
assert.equal(swarm.geometry.attributes.position.version, 0);
assert.equal(swarm.geometry.attributes.aSeed.version, 0);
swarm.geometry.dispose();
swarm.material.dispose();

console.log("particle-motion.test.mjs passed");
