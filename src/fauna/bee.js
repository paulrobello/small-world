import * as THREE from "three";
import { buildCatalogSubject } from "../catalog.js";
import {
  pushOutOfObstacles,
  applyWaterFloorAndSteer,
  integrateVelocity,
  dampVelocity,
  capVelocitySpeed,
  orientToVelocity,
} from "./shared.js";

// ─────────────────────────────────────────────────────────────────────────────
// Bee swarms — small fast fliers that orbit a shared flower target.
// A "swarm" is a shared object { target, retargetAt }; each bee references
// it so they all migrate together when the swarm picks a new flower.
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Create a shared swarm target that every bee added to it (via `makeBee`)
 * references, so the whole swarm migrates to the same flower together.
 *
 * @returns {{target: THREE.Vector3, hasTarget: boolean, retargetIn: number, members: Array}}
 *   `target` is pre-allocated and overwritten in place on each retarget;
 *   `members` collects the bees sharing this swarm.
 */
export function makeSwarm() {
  return {
    target: new THREE.Vector3(),          // pre-allocated; values overwritten on retarget
    hasTarget: false,
    retargetIn: 0,                        // seconds remaining until we pick a new flower
    members: [],
  };
}

/** @returns {THREE.BufferGeometry} */
function honeyBands() {
  const geometry = new THREE.SphereGeometry(1, 7, 7);
  const colors = [];
  const bands = [0x382535, 0x442637, 0xffbf34, 0xffda59, 0x3e2937, 0x3e2937, 0xffb638, 0x784033];
  for (const band of bands) {
    const color = new THREE.Color(band);
    for (let i = 0; i <= 7; i++) colors.push(color.r, color.g, color.b);
  }
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  return geometry.rotateX(Math.PI / 2);
}

/** @returns {THREE.BufferGeometry} */
function beeWing() {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([
    0.07, 0.006, 0.003, 0.008, 0, 0, 0.05, 0, 0.024,
    0.094, 0, 0.032, 0.12, 0, 0.022, 0.13, 0, -0.002,
    0.114, 0, -0.029, 0.081, 0, -0.036, 0.039, 0, -0.021,
  ], 3));
  const colors = [];
  for (const tint of [0xffffff, 0x8cc2df, 0xd1f6ff, 0xfff9e4, 0xfff9e4,
    0xb9edff, 0x91c3e7, 0xa3d9ed, 0x8cc2df]) {
    colors.push(...new THREE.Color(tint).toArray());
  }
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex([0,1,2, 0,2,3, 0,3,4, 0,4,5, 0,5,6, 0,6,7, 0,7,8, 0,8,1]);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Build a striped bee with two wings and register it with its swarm.
 *
 * @param {Object} swarm - a swarm object from `makeSwarm()`; the bee is pushed
 *   onto `swarm.members` and steers toward `swarm.target`.
 * @param {Object} biome - biome config; only `biome.id` is used, for the catalog subject.
 * @returns {{group: THREE.Group, body: THREE.Mesh, wings: Array, swarm: Object,
 *   orbitPhase: number, orbitSpeed: number, orbitRadius: number, flapPhase: number,
 *   flapSpeed: number, velocity: THREE.Vector3}} bee state consumed by `stepBee`.
 */
export function makeBee(swarm, biome) {
  const group = new THREE.Group();
  group.userData.catalog = buildCatalogSubject({
    category: "fauna",
    variant: "bee",
    biomeId: biome.id,
  });
  const body = new THREE.Mesh(
    honeyBands(),
    new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.55 })
  );
  body.scale.set(0.031, 0.031, 0.046);
  body.position.z = -0.009;
  body.castShadow = true;
  group.add(body);

  const head = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.023, 0),
    new THREE.MeshStandardMaterial({ color: 0x392538, flatShading: true, roughness: 0.38 })
  );
  head.position.set(0, 0.002, 0.033);
  group.add(head);

  const wingMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.72,
    flatShading: true,
    roughness: 0.2,
    side: THREE.DoubleSide,
    forceSinglePass: true,
  });
  const wingGeo = beeWing();
  const wings = [];
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(0, 0.02, 0.01);
    group.add(pivot);
    const w = new THREE.Mesh(wingGeo, wingMat);
    w.scale.x = side;
    pivot.add(w);
    wings.push({ pivot, side });
  }

  group.scale.setScalar(0.6);

  const bee = {
    group,
    body,
    wings,
    swarm,
    // per-bee personality so they don't all overlap on the same point
    orbitPhase: Math.random() * Math.PI * 2,
    orbitSpeed: 1.6 + Math.random() * 1.3,
    orbitRadius: 0.35 + Math.random() * 0.4,
    flapPhase: Math.random() * Math.PI * 2,
    flapSpeed: 55 + Math.random() * 18,
    velocity: new THREE.Vector3(
      (Math.random() - 0.5) * 1.5,
      (Math.random() - 0.5) * 0.4,
      (Math.random() - 0.5) * 1.5
    ),
  };
  swarm.members.push(bee);
  return bee;
}

// Mutates swarm.target in place. Returns true when a flower was picked.
function pickBeeFlower(swarm, flowerSpots) {
  if (!flowerSpots.length) return false;
  const f = flowerSpots[Math.floor(Math.random() * flowerSpots.length)];
  swarm.target.set(f.x, f.y + 0.35, f.z);
  swarm.hasTarget = true;
  return true;
}

const _beeTarget = new THREE.Vector3();
const _beeOffset = new THREE.Vector3();

/**
 * Per-frame update for one bee: shared-swarm flower retargeting, tight
 * pursuit toward the swarm target plus personal orbit offset, buzzy jitter,
 * damping/speed cap, water floor, obstacle avoidance, orientation, and wing flap.
 *
 * @param {Object} b - bee state returned by `makeBee`.
 * @param {number} dt - elapsed time in seconds (0 when the sim is paused).
 * @param {number} t - simulation time in seconds (frozen while paused).
 * @param {Array<{x: number, y: number, z: number}>} flowerSpots - candidate flower
 *   targets, mesh-local under state.world (from `state.flowerSpots`).
 * @param {(x: number, z: number) => number} heightFn - terrain height sampler.
 */
export function stepBee(b, dt, t, flowerSpots, heightFn) {
  // shared swarm target — countdown shared across the swarm, so it's only
  // decremented by the first bee each frame.
  if (b === b.swarm.members[0]) b.swarm.retargetIn -= dt;
  if (!b.swarm.hasTarget || b.swarm.retargetIn <= 0) {
    if (pickBeeFlower(b.swarm, flowerSpots)) {
      b.swarm.retargetIn = 4 + Math.random() * 5;
    }
  }

  const pos = b.group.position;
  const target = b.swarm.hasTarget ? b.swarm.target : null;

  // personal orbit offset — small circle in XZ around the shared target
  const op = b.orbitPhase + t * b.orbitSpeed;
  _beeOffset.set(
    Math.cos(op) * b.orbitRadius,
    Math.sin(op * 0.7) * 0.18,
    Math.sin(op) * b.orbitRadius
  );

  if (target) {
    _beeTarget.copy(target).add(_beeOffset);
    const dx = _beeTarget.x - pos.x;
    const dy = _beeTarget.y - pos.y;
    const dz = _beeTarget.z - pos.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d > 0.001) {
      // tight pursuit — much harder than butterflies
      const accel = 8.0;
      b.velocity.x += (dx / d) * accel * dt;
      b.velocity.y += (dy / d) * accel * dt;
      b.velocity.z += (dz / d) * accel * dt;
    }
  }

  // small jitter so straight lines feel buzzy
  b.velocity.x += (Math.random() - 0.5) * 1.0 * dt;
  b.velocity.y += (Math.random() - 0.5) * 0.7 * dt;
  b.velocity.z += (Math.random() - 0.5) * 1.0 * dt;

  // damping (bees are tighter / less drifty than butterflies)
  dampVelocity(b.velocity, 0.7, dt);

  // cap speed — faster top end than butterflies
  capVelocitySpeed(b.velocity, 4.5);

  integrateVelocity(pos, b.velocity, dt);

  const ground = heightFn(pos.x, pos.z);
  applyWaterFloorAndSteer(pos, b.velocity, ground, {
    minLandY: 0.18,
    minWaterY: 0.5,
    steerStrength: 4.0,
    bounceVy: 0.3,
  }, dt);

  pushOutOfObstacles(pos, b.velocity, 0.1);

  // orient — same trick as butterflies: lookAt(pos + velocity)
  orientToVelocity(b.group, pos, b.velocity, _beeTarget, 0.05);

  // very fast wing buzz
  for (const w of b.wings) {
    const f = Math.sin(t * b.flapSpeed + b.flapPhase);
    w.pivot.rotation.z = w.side * (0.5 + f * 0.85);
  }
}
