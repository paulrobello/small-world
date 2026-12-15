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

// Wing outlines in the hinge's XZ plane, from the root around the outer edge.
const FOREWING = [
  [0.009, 0.01], [0.068, 0.088], [0.163, 0.16], [0.229, 0.183],
  [0.262, 0.17], [0.28, 0.134], [0.267, 0.084], [0.247, 0.061],
  [0.252, 0.04], [0.233, 0.003], [0.19, -0.015], [0.014, -0.049],
];
const HINDWING = [
  [0.01, 0.044], [0.155, 0.075], [0.186, 0.055], [0.199, 0.014],
  [0.18, -0.033], [0.184, -0.057], [0.165, -0.092], [0.131, -0.103],
  [0.113, -0.131], [0.073, -0.14], [0.035, -0.112], [0.01, -0.032],
];

/**
 * @param {number[][]} outline
 * @param {number} cx
 * @param {number} cz
 * @param {THREE.ColorRepresentation} color
 * @returns {THREE.BufferGeometry}
 */
function paintedWing(outline, cx, cz, color) {
  const positions = [cx, 0.014, cz];
  const pigment = new THREE.Color(color);
  const cream = new THREE.Color(0xfff3c9);
  const ink = new THREE.Color(0x402e49);
  const colors = pigment.clone().lerp(cream, 0.26).toArray();
  const indices = [];
  for (let i = 0; i < outline.length; i++) {
    const [x, z] = outline[i];
    const ix = cx + (x - cx) * 0.81;
    const iz = cz + (z - cz) * 0.81;
    // Split the color seam so the ink stays crisp against the petal gradient.
    positions.push(ix, 0.003, iz, ix, 0.003, iz, x, 0, z);
    colors.push(pigment.r, pigment.g, pigment.b, ink.r, ink.g, ink.b, ink.r, ink.g, ink.b);
  }
  for (let i = 0; i < outline.length; i++) {
    const a = 1 + 3 * i;
    const b = 1 + 3 * ((i + 1) % outline.length);
    indices.push(0, a, b);
    if (i === 3 || i === 5 || i === 8) {
      const [x, z] = outline[i];
      const [nx, nz] = outline[i + 1];
      const point = positions.length / 3;
      positions.push(cx + ((x + nx) / 2 - cx) * 0.905, 0.0015, cz + ((z + nz) / 2 - cz) * 0.905);
      colors.push(...cream.toArray());
      indices.push(a + 1, a + 2, point, a + 2, b + 2, point,
        b + 2, b + 1, point, b + 1, a + 1, point);
    } else {
      indices.push(a + 1, a + 2, b + 2, a + 1, b + 2, b + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

// ─────────────────────────────────────────────────────────────────────────────
// Butterflies — small bright fliers that flutter between flowers
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Build one butterfly entity (body + two two-tone wing pairs).
 *
 * @param {Array} palette - candidate wing colors; front and back wing pairs
 *   each independently pick a color, retrying once if they land on the same one.
 * @param {Object} biome - biome config; only `biome.id` is used, for the catalog subject.
 * @returns {{group: THREE.Group, wings: Array, target: THREE.Vector3, hasTarget: boolean,
 *   state: "cruising"|"hovering", holdUntil: number, velocity: THREE.Vector3,
 *   flapPhase: number, flapSpeed: number, wobblePhase: number, wobbleSpeed: number}}
 *   butterfly state consumed by `stepButterfly`.
 */
export function makeButterfly(palette, biome) {
  const group = new THREE.Group();
  group.userData.catalog = buildCatalogSubject({
    category: "fauna",
    variant: "butterfly",
    biomeId: biome.id,
  });

  const c1 = palette[Math.floor(Math.random() * palette.length)];
  let c2 = palette[Math.floor(Math.random() * palette.length)];
  if (palette.length > 1 && c2 === c1)
    c2 = palette[(palette.indexOf(c1) + 1) % palette.length];

  // tiny dark body
  const body = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.04, 0),
    new THREE.MeshStandardMaterial({
      color: 0x1a1a22,
      flatShading: true,
      roughness: 0.5,
    })
  );
  body.scale.set(0.7, 0.7, 1.8);
  body.castShadow = true;
  group.add(body);

  const wingMat1 = new THREE.MeshStandardMaterial({
    vertexColors: true,
    flatShading: true,
    roughness: 0.45,
    side: THREE.DoubleSide,
  });
  const wingMat2 = wingMat1.clone();
  wingMat2.roughness = 0.65;
  const frontGeo = paintedWing(FOREWING, 0.125, 0.045, c1);
  const backGeo = paintedWing(HINDWING, 0.094, -0.033, c2);

  const wings = [];
  // front (forewing) pair — larger, on the +Z (motion-forward) side
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(0, 0.01, 0.04);
    group.add(pivot);
    const w = new THREE.Mesh(frontGeo, wingMat1);
    w.scale.x = side;
    w.castShadow = true;
    pivot.add(w);
    wings.push({ pivot, side, isBack: false });
  }
  // back (hindwing) pair — smaller, on the -Z (trailing) side
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(0, 0.005, -0.04);
    group.add(pivot);
    const w = new THREE.Mesh(backGeo, wingMat2);
    w.scale.x = side;
    w.castShadow = true;
    pivot.add(w);
    wings.push({ pivot, side, isBack: true });
  }

  // 25% smaller overall (then another 25% smaller per user request)
  group.scale.setScalar(0.5625);

  return {
    group,
    wings,
    target: new THREE.Vector3(),
    hasTarget: false,
    state: "cruising", // "cruising" → flying to flower, "hovering" → near it
    holdUntil: 0,
    velocity: new THREE.Vector3(
      (Math.random() - 0.5) * 2,
      (Math.random() - 0.5) * 0.5,
      (Math.random() - 0.5) * 2
    ),
    flapPhase: Math.random() * Math.PI * 2,
    flapSpeed: 28 + Math.random() * 18,
    wobblePhase: Math.random() * Math.PI * 2,
    wobbleSpeed: 4.5 + Math.random() * 3,
  };
}

// Mutates b.target in place — pre-allocated to avoid per-retarget Vector3 churn.
function pickFlower(b, flowerSpots) {
  if (!flowerSpots.length) {
    b.hasTarget = false;
    return;
  }
  const f = flowerSpots[Math.floor(Math.random() * flowerSpots.length)];
  b.target.set(f.x, f.y + 0.22, f.z);
  b.hasTarget = true;
}

const _bflyTarget = new THREE.Vector3();
/**
 * Per-frame update for one butterfly: cruise/hover state machine over
 * `flowerSpots`, steering, erratic wobble, damping/speed cap, water floor,
 * obstacle avoidance, and orientation/wing flap.
 *
 * @param {Object} b - butterfly state returned by `makeButterfly`.
 * @param {number} dt - elapsed time in seconds (0 when the sim is paused).
 * @param {number} t - simulation time in seconds (frozen while paused).
 * @param {Array<{x: number, y: number, z: number}>} flowerSpots - candidate flower
 *   targets, mesh-local under state.world (from `state.flowerSpots`).
 * @param {(x: number, z: number) => number} heightFn - terrain height sampler.
 */
export function stepButterfly(b, dt, t, flowerSpots, heightFn) {
  const pos = b.group.position;

  // state machine — pick flower → fly → hover → pick another
  if (b.state === "hovering" && t > b.holdUntil) {
    b.state = "cruising";
    pickFlower(b, flowerSpots);
  }
  if (b.state === "cruising" && !b.hasTarget) {
    pickFlower(b, flowerSpots);
  }
  if (b.state === "cruising" && b.hasTarget) {
    const dx = pos.x - b.target.x;
    const dy = pos.y - b.target.y;
    const dz = pos.z - b.target.z;
    if (dx * dx + dy * dy + dz * dz < 0.05) {
      b.state = "hovering";
      b.holdUntil = t + 1.2 + Math.random() * 2.5;
    }
  }

  // steer toward target
  if (b.hasTarget) {
    const dx = b.target.x - pos.x;
    const dy = b.target.y - pos.y;
    const dz = b.target.z - pos.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d > 0.001) {
      const accel = b.state === "hovering" ? 1.0 : 4.0;
      b.velocity.x += (dx / d) * accel * dt;
      b.velocity.y += (dy / d) * accel * dt;
      b.velocity.z += (dz / d) * accel * dt;
    }
  }

  // erratic wobble — what makes butterflies look like butterflies
  const wt = b.wobblePhase + t * b.wobbleSpeed;
  b.velocity.x += Math.sin(wt * 1.7) * 1.4 * dt;
  b.velocity.y += Math.cos(wt * 2.3) * 1.8 * dt;
  b.velocity.z += Math.cos(wt * 1.3) * 1.4 * dt;

  // damping
  dampVelocity(b.velocity, 0.78, dt);

  // cap speed (slower when hovering)
  const maxSp = b.state === "hovering" ? 1.4 : 3.0;
  capVelocitySpeed(b.velocity, maxSp);

  integrateVelocity(pos, b.velocity, dt);

  // Water + terrain floor — over water, stay clear of the waves; over
  // land, stay just above the grass blades. Also steer back toward the
  // nearest island center when we've drifted out over open water so we
  // don't just hover above the surface forever.
  const ground = heightFn(pos.x, pos.z);
  applyWaterFloorAndSteer(pos, b.velocity, ground, {
    minLandY: 0.12,
    minWaterY: 0.45,
    steerStrength: 3.2,
    bounceVy: 0.2,
  }, dt);

  // Route around trunks below the canopy.
  pushOutOfObstacles(pos, b.velocity, 0.12);

  // orient toward velocity — Object3D.lookAt() points local +Z at the target,
  // so the larger forewing pair (placed at +Z) leads the direction of motion.
  orientToVelocity(b.group, pos, b.velocity, _bflyTarget, 0.08);

  // fast wing flap; back pair lags slightly behind the front
  for (const w of b.wings) {
    const phaseOff = w.isBack ? 0.35 : 0;
    const f = Math.sin(t * b.flapSpeed + b.flapPhase + phaseOff);
    w.pivot.rotation.z = w.side * (0.35 + f * 0.95);
  }
}
