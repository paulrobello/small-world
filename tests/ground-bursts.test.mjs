import assert from "node:assert/strict";
import * as THREE from "three";

globalThis.__APP_VERSION__ = "test";
const { makeDirtPuff, makeDustKick, stepDirtPuffs, stepDustKicks } =
  await import("../src/environment.js");

/** Count the seeded draws including Three's object UUIDs. */
function buildWithDrawCount(build) {
  let draws = 0;
  const original = Math.random;
  try {
    Math.random = () => (++draws % 23) / 23;
    const points = build();
    return { points, draws };
  } finally {
    Math.random = original;
  }
}

const uuidDraws = buildWithDrawCount(() =>
  new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial())
).draws;
const sand = { count: 2, size: 0.045, opacity: 0.28, velocityScale: 0.35, life: 0.28 };
const snow = { count: 4, size: 0.055, opacity: 0.4, velocityScale: 0.3, life: 0.38, poof: true };

for (const options of [null, sand, snow]) {
  const step = options ? stepDustKicks : stepDirtPuffs;
  const life = options?.life ?? 1.7;
  const count = options?.count ?? 24;
  const { points, draws } = buildWithDrawCount(() => options
    ? makeDustKick(5, 1, -3, "#bda88d", options)
    : makeDirtPuff(5, 1, -3, "#bda88d"));
  assert.equal(draws, uuidDraws + 3 * count);
  assert.deepEqual(points.position.toArray(), [5, options ? 1.02 : 1.05, -3]);
  const { position } = points.geometry.attributes;
  assert.equal(position.count, count);
  assert.equal(position.usage, THREE.StaticDrawUsage);
  const launch = position.array.slice();
  const shader = { ...THREE.ShaderLib.points, uniforms: {} };
  points.material.onBeforeCompile(shader);
  assert.match(shader.vertexShader, /position \* uBurstMotion\.xyx/);
  assert.match(shader.vertexShader, /fract\(position\.y/);
  assert.match(shader.fragmentShader, /gl_PointCoord/);
  const motion = shader.uniforms.uBurstMotion.value;
  const live = [points];
  const parent = new THREE.Group();
  parent.add(points);
  let disposals = 0;
  points.geometry.addEventListener("dispose", () => disposals++);
  points.material.addEventListener("dispose", () => disposals++);
  const startSize = points.material.size;
  const startOpacity = points.material.opacity;
  for (let i = 0; i < 8; i++) {
    step(live, life / 16);
    const { x: spread, y: lift, z: gravity } = motion;
    assert.ok(spread > 0 && lift > 0);
    for (let j = 0; j < launch.length; j += 3) {
      const height = Math.max(0, launch[j + 1] * lift - gravity);
      const distance = Math.hypot(launch[j] * spread, height, launch[j + 2] * spread);
      assert.ok(distance <= points.geometry.boundingSphere.radius);
    }
  }
  assert.equal(position.version, 0, "motion must not request particle buffer uploads");
  assert.deepEqual(position.array, launch);
  assert.ok(options ? points.material.size > startSize : points.material.size < startSize);
  assert.ok(Math.abs(points.material.opacity - startOpacity / 2) < 1e-6);
  const halfway = motion.clone();
  step(live, 0);
  assert.deepEqual(motion, halfway);
  assert.equal(disposals, 0);
  step(live, life);
  assert.equal(live.length, 0);
  assert.equal(parent.children.length, 0);
  assert.equal(disposals, 2);
}

console.log("ground-bursts.test.mjs passed");
