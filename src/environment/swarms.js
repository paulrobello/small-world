import * as THREE from "three";
import { lowfxScale as _lowfxScale } from "./_shared.js";
import { replaceOrWarn } from "../util.js";

/**
 * All specks start at the same point. Store that origin on the object so
 * the only vertex buffer holds immutable launch velocities.
 * @param {Float32Array} velocities
 * @param {THREE.PointsMaterial} material
 * @param {number} radius - maximum travel from the origin, including lift.
 * @returns {THREE.Points}
 */
function makeBurst(velocities, material, radius) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(velocities, 3));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius + material.size);
  const motion = new THREE.Vector3();
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uBurstMotion = { value: motion };
    shader.vertexShader = "uniform vec3 uBurstMotion;\n" +
      replaceOrWarn(shader.vertexShader, "#include <begin_vertex>", `
        vec3 transformed = position * uBurstMotion.xyx;
        transformed.y = max(0.0, transformed.y - uBurstMotion.z);
      `, "burst trajectory");
    shader.vertexShader = replaceOrWarn(shader.vertexShader, "gl_PointSize = size;", `
      gl_PointSize = size * (0.9 + 0.4 * fract(position.y * 7.0));
    `, "burst grain size");
    shader.fragmentShader = replaceOrWarn(shader.fragmentShader, "#include <map_particle_fragment>", `
      vec2 p = gl_PointCoord - 0.5;
      diffuseColor.a *= 1.0 - smoothstep(0.035, 0.25, dot(p, p));
      diffuseColor.rgb *= 1.0 - 0.45 * p.y;
    `, "rounded burst grains");
  };
  const points = new THREE.Points(geometry, material);
  points.userData = { velocities, age: 0, motion, size: material.size };
  return points;
}

// ─── dirt puffs (burrower emerge/sink bursts) ───
//
// Each puff is a small Points cloud of brown specks that fly outward,
// fall under "gravity," and fade out. Self-contained — the world manager
// adds them to the scene at spawn; stepDirtPuffs removes them at expiry.
const PUFF_PARTICLES = 24;
const PUFF_LIFE = 1.7; // seconds
/**
 * Build a burst of dirt specks that fly outward from a point, fall under
 * gravity, and fade out — used for burrower emerge/sink events. Self-contained:
 * the caller adds the returned `Points` to the scene at spawn, and
 * `stepDirtPuffs` disposes it once its life expires.
 * @param {number} x - world-space spawn X.
 * @param {number} y - world-space spawn Y (ground height).
 * @param {number} z - world-space spawn Z.
 * @param {THREE.ColorRepresentation} baseColor - tint, offset toward a dirtier hue for the specks.
 * @returns {THREE.Points} the puff.
 */
export function makeDirtPuff(x, y, z, baseColor) {
  const velocities = new Float32Array(PUFF_PARTICLES * 3);
  for (let i = 0; i < PUFF_PARTICLES; i++) {
    const ang = Math.random() * Math.PI * 2;
    const sp = 1.2 + Math.random() * 1.4;
    velocities[i * 3 + 0] = Math.cos(ang) * sp;
    velocities[i * 3 + 1] = 1.6 + Math.random() * 1.2;
    velocities[i * 3 + 2] = Math.sin(ang) * sp;
  }
  const mat = new THREE.PointsMaterial({
    color: new THREE.Color(baseColor).offsetHSL(0.04, 0.15, 0.12),
    size: 0.18,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    sizeAttenuation: true,
  });
  // Max horizontal travel is 2.6 / 3.7, peak lift is 2.8² / (2 × 6.5).
  const points = makeBurst(velocities, mat, 1);
  points.position.set(x, y + 0.05, z);
  return points;
}

/**
 * Advance and age every active dirt puff in place; disposes and splices out
 * (from `puffs`, in place) any puff whose age has passed `PUFF_LIFE`.
 * @param {THREE.Points[]} puffs - live puffs, mutated in place (array and each puff's `userData.age`).
 * @param {number} dt - elapsed time in seconds since the last call.
 */
export function stepDirtPuffs(puffs, dt) {
  if (!puffs || !puffs.length || dt === 0) return;
  for (let p = puffs.length - 1; p >= 0; p--) {
    const puff = puffs[p];
    const d = puff.userData;
    d.age += dt;
    if (d.age >= PUFF_LIFE) {
      if (puff.parent) puff.parent.remove(puff);
      puff.geometry.dispose();
      puff.material.dispose();
      puffs.splice(p, 1);
      continue;
    }
    // Continuous drag equivalent to the original 0.94 damping at 60 Hz.
    const t = d.age;
    d.motion.set((1 - Math.exp(-3.7 * t)) / 3.7, t, 3.25 * t * t);
    puff.material.size = d.size * (1 - 0.75 * t / PUFF_LIFE);
    puff.material.opacity = 0.85 * (1 - t / PUFF_LIFE);
  }
}

// ─── footstep dust kicks ───
const KICK_PARTICLES = 4;
const KICK_LIFE = 0.5;
/**
 * Build a small burst of dust specks for a footstep, weaker/shorter-lived
 * than `makeDirtPuff`. Self-contained: the caller adds it to the scene and
 * `stepDustKicks` disposes it once its life expires.
 * @param {number} x - world-space spawn X.
 * @param {number} y - world-space spawn Y (ground height).
 * @param {number} z - world-space spawn Z.
 * @param {THREE.ColorRepresentation} baseColor - tint, darkened slightly for the specks.
 * @param {object} [opts]
 * @param {number} [opts.count=4] - number of specks.
 * @param {number} [opts.velocityScale=1] - multiplier on outward/upward launch speed.
 * @param {number} [opts.size=0.08] - point size.
 * @param {number} [opts.opacity=0.7] - starting opacity.
 * @param {number} [opts.life=0.5] - seconds until fully faded and removed.
 * @param {boolean} [opts.poof=false] - wider spray on landing.
 * @returns {THREE.Points} the kick.
 */
export function makeDustKick(x, y, z, baseColor, opts = {}) {
  const count = opts.count ?? KICK_PARTICLES;
  const velocities = new Float32Array(count * 3);
  const velocityScale = opts.velocityScale ?? 1;
  for (let i = 0; i < count; i++) {
    const ang = Math.random() * Math.PI * 2;
    const sp = (0.4 + Math.random() * 0.5) * velocityScale;
    velocities[i * 3 + 0] = Math.cos(ang) * sp;
    velocities[i * 3 + 1] = (0.5 + Math.random() * 0.4) * velocityScale;
    velocities[i * 3 + 2] = Math.sin(ang) * sp;
  }
  const mat = new THREE.PointsMaterial({
    color: new THREE.Color(baseColor).offsetHSL(0, -0.1, 0.12),
    size: opts.size ?? 0.08,
    transparent: true,
    opacity: opts.opacity ?? 0.7,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const points = makeBurst(velocities, mat, 1.2 * Math.abs(velocityScale));
  points.position.set(x, y + 0.02, z);
  Object.assign(points.userData, {
    count,
    life: opts.life ?? KICK_LIFE,
    opacity: opts.opacity ?? 0.7,
    poof: opts.poof ?? false,
  });
  return points;
}

/**
 * Advance and age every active dust kick in place; disposes and splices out
 * (from `kicks`, in place) any kick whose age has passed its own `userData.life`.
 * @param {THREE.Points[]} kicks - live kicks, mutated in place (array and each kick's `userData.age`).
 * @param {number} dt - elapsed time in seconds since the last call.
 */
export function stepDustKicks(kicks, dt) {
  if (!kicks || !kicks.length || dt === 0) return;
  for (let p = kicks.length - 1; p >= 0; p--) {
    const kick = kicks[p];
    const d = kick.userData;
    d.age += dt;
    if (d.age >= d.life) {
      if (kick.parent) kick.parent.remove(kick);
      kick.geometry.dispose();
      kick.material.dispose();
      kicks.splice(p, 1);
      continue;
    }
    const phase = d.age / d.life;
    const spread = phase * (2 - phase);
    d.motion.set(spread * (d.poof ? 1.2 : 1), 1.4 * phase * (1 - phase), 0);
    kick.material.size = d.size * (1 + 1.2 * spread);
    kick.material.opacity = d.opacity * (1 - phase);
  }
}

// ─── fly swarms (dark specks hovering over a fixed prop) ───
//
// Tiny erratic cloud — each speck orbits a center with phase-offset sinusoids
// so the motion reads as jittery, insect-like buzzing rather than smooth flight.
// Used for the skull flies in the desert biome.
const FLY_COUNT = 9;
/**
 * Build a small cloud of dark specks that orbit and jitter around a fixed
 * point (e.g. flies over a skull prop in the desert biome). Unlike the burst
 * effects above, this is a persistent, non-expiring system — the caller keeps
 * it parented at `(centerX, centerY, centerZ)` for the prop's lifetime.
 * @param {number} centerX - world-space orbit center X.
 * @param {number} centerY - world-space orbit center Y.
 * @param {number} centerZ - world-space orbit center Z.
 * @returns {THREE.Points} the swarm, with `userData = { centerX, centerY, centerZ, seeds, count, time }`.
 */
export function makeFlySwarm(centerX, centerY, centerZ) {
  const count = _lowfxScale(FLY_COUNT);
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    positions[i * 3 + 0] = centerX;
    positions[i * 3 + 1] = centerY;
    positions[i * 3 + 2] = centerZ;
    seeds[i] = Math.random() * 100;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(centerX, centerY, centerZ), 0.19);
  const mat = new THREE.PointsMaterial({
    color: 0x141014,
    size: 0.09,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const time = { value: 0 };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSwarmTime = time;
    shader.vertexShader = `
      attribute float aSeed;
      uniform float uSwarmTime;
    ` + replaceOrWarn(shader.vertexShader, "#include <begin_vertex>", `
      float t = uSwarmTime;
      float s = aSeed;
      float r = 0.08 + 0.045 * sin(t * 1.7 + s * 1.1);
      float ang = t * (1.5 + fract(s) * 0.9) + s * 4.1;
      vec3 transformed = position + vec3(
        cos(ang) * r + sin(t * 6.0 + s * 3.3) * 0.018,
        sin(t * 2.2 + s * 1.7) * 0.055 + sin(t * 5.5 + s * 2.0) * 0.015,
        sin(ang) * r + cos(t * 5.6 + s * 3.0) * 0.018
      );
    `, "fly swarm orbit");
    shader.fragmentShader = replaceOrWarn(shader.fragmentShader, "#include <map_particle_fragment>", `
      vec2 c = gl_PointCoord - 0.5;
      float body = 1.0 - smoothstep(0.20, 0.36, length(c * vec2(1.25, 0.85)));
      float wings = 1.0 - smoothstep(0.10, 0.19, length(vec2(abs(c.x) - 0.28, c.y + 0.11)));
      diffuseColor.rgb = mix(vec3(0.74, 0.67, 0.53), diffuseColor.rgb, body);
      diffuseColor.a *= max(body, wings * 0.55);
    `, "fly swarm silhouette");
  };
  const points = new THREE.Points(geo, mat);
  points.userData = { centerX, centerY, centerZ, seeds, count, time };
  return points;
}

/**
 * Advance every fly swarm's per-speck orbit position for one frame using a
 * layered sin/cos jitter around each swarm's fixed center, so the motion
 * reads as darting, insect-like buzzing rather than smooth flight.
 * @param {THREE.Points[]} swarms - swarms returned by `makeFlySwarm`.
 * @param {number} t - total elapsed simulation time in seconds.
 */
export function stepFlySwarms(swarms, t) {
  if (!swarms || !swarms.length) return;
  for (const sw of swarms) sw.userData.time.value = t;
}
