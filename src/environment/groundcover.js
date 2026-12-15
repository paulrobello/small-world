import * as THREE from "three";
import { state } from "../state.js";
import { jitterGeo, applyWindSway } from "../util.js";
import { pickGroundPoint } from "../terrain.js";
import {
  WILDFLOWER_PALETTES,
  FLOWER_DENSITY,
  PEBBLE_DENSITY,
  BEACHCOMB_DENSITY,
} from "../biomes.js";
import { LOWFX } from "../lowfx.js";
import { BLOOM_LAYER } from "../postfx.js";
import { coverScale as _coverScale } from "./_shared.js";

// ─── ground cover ───
/**
 * Rejection-sample ground positions via `pickGroundPoint` and build an
 * `InstancedMesh` of `geo`/`mat` scattered across them, skipping points that
 * fall outside the given height range, inside excluded circles, or too close
 * to obstacles of the given kinds. Gives up on a given slot after 5×`count`
 * total attempts, so `mesh.count` may end up below the requested `count`.
 * @param {THREE.BufferGeometry} geo - instance geometry.
 * @param {THREE.Material} mat - instance material.
 * @param {number} count - requested instance count (upper bound; see above).
 * @param {(x: number, z: number) => number} heightFn - terrain height sampler.
 * @param {object} [opts]
 * @param {number} [opts.yOffset=0] - vertical offset added to the sampled ground height.
 * @param {number} [opts.maxRadiusFrac=0.88] - max placement radius as a fraction of the island radius.
 * @param {number} [opts.minScale=0.6] - min per-instance uniform scale.
 * @param {number} [opts.maxScale=1.3] - max per-instance uniform scale.
 * @param {number} [opts.minHeight=-0.15] - reject points with ground height below this.
 * @param {number} [opts.maxHeight=Infinity] - reject points with ground height above this.
 * @param {number} [opts.tilt=0.25] - max random tilt (radians) on X/Z rotation.
 * @param {boolean} [opts.fullRotation=true] - randomize full 0..2π Y rotation (vs. leaving it 0).
 * @param {Array<string>|Set<string>} [opts.avoidObstacleKinds=null] - obstacle kinds to keep clear of.
 * @param {number} [opts.avoidRadius=0] - extra clearance (world units) added to an obstacle's own radius.
 * @param {boolean} [opts.visualRadius=false] - passed through to `pickGroundPoint`.
 * @param {Array<{x:number,z:number,r:number}>} [opts.excludedCircles=[]] - circles to keep clear of (e.g. fairy rings, portal pads).
 * @returns {THREE.InstancedMesh} the placed mesh; `mesh.userData.positions` holds the `{x,y,z}` of each placed instance.
 */
export function placeInstanced(geo, mat, count, heightFn, opts = {}) {
  const {
    yOffset = 0,
    maxRadiusFrac = 0.88,
    minScale = 0.6,
    maxScale = 1.3,
    minHeight = -0.15,
    maxHeight = Infinity,
    tilt = 0.25,
    fullRotation = true,
    avoidObstacleKinds = null,
    avoidRadius = 0,
    visualRadius = false,
    excludedCircles = [],
  } = opts;
  const avoidObstacleKindSet = avoidObstacleKinds
    ? (avoidObstacleKinds instanceof Set ? avoidObstacleKinds : new Set(avoidObstacleKinds))
    : null;

  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.frustumCulled = false;

  const m = new THREE.Matrix4();
  const v = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const e = new THREE.Euler();

  const positions = [];

  let placed = 0;
  let attempts = 0;
  while (placed < count && attempts < count * 5) {
    attempts++;
    const p = pickGroundPoint(maxRadiusFrac, { visualRadius });
    const x = p.x;
    const z = p.z;
    if (avoidObstacleKindSet) {
      let blocked = false;
      for (const obstacle of state.obstacles) {
        if (!avoidObstacleKindSet.has(obstacle.kind)) continue;
        const minD = obstacle.r + avoidRadius;
        const dx = x - obstacle.x;
        const dz = z - obstacle.z;
        if (dx * dx + dz * dz < minD * minD) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
    }
    let excluded = false;
    for (const c of excludedCircles) {
      const dx = x - c.x, dz = z - c.z;
      if (dx * dx + dz * dz < c.r * c.r) { excluded = true; break; }
    }
    if (excluded) continue;
    const y = heightFn(x, z);
    if (y < minHeight || y > maxHeight) continue;

    v.set(x, y + yOffset, z);
    s.setScalar(minScale + Math.random() * (maxScale - minScale));
    e.set(
      (Math.random() - 0.5) * tilt,
      fullRotation ? Math.random() * Math.PI * 2 : 0,
      (Math.random() - 0.5) * tilt
    );
    q.setFromEuler(e);
    m.compose(v, q, s);
    mesh.setMatrixAt(placed, m);
    positions.push({ x, y: y + yOffset, z });
    placed++;
  }
  mesh.count = placed;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.userData.positions = positions;
  return mesh;
}

// ─── wildflower geometries (pooled, shared across all calls) ───

// Four sides keep the bent stem round at field scale with smooth normals.
export const _wfStemGeo = /* @__PURE__ */ (() => {
  const geo = new THREE.CylinderGeometry(0.006, 0.012, 0.44, 4, 2, true).translate(0, 0.22, 0);
  const pos = geo.attributes.position;
  const colors = [];
  for (let i = 0; i < pos.count; i++) {
    const t = pos.getY(i) / 0.44;
    pos.setX(i, pos.getX(i) + Math.sin(t * Math.PI) * 0.006);
    colors.push(0.58 + t * 0.78, 0.68 + t * 0.61, 0.75 + t * 0.23);
  }
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  return geo;
})();

// Honey-colored pollen rim with a raised, pale crown.
export const _wfPistilGeo = /* @__PURE__ */ (() => {
  const positions = [0, 0.021, 0, 0, -0.009, 0];
  const colors = [1.34, 1.46, 1.62, 0.51, 0.21, 0.12];
  const indices = [];
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3;
    positions.push(0.023 * Math.sin(a), 0.006, 0.023 * Math.cos(a));
    colors.push(1.05, i % 2 ? 0.63 : 0.78, 0.24);
    const next = 2 + (i + 1) % 6;
    indices.push(0, i + 2, next, 1, next, i + 2);
  }
  return coloredGeometry(positions, colors, indices);
})();
export const _wfPistilMat = /* @__PURE__ */ new THREE.MeshStandardMaterial({
  color: "#ffcf59",
  vertexColors: true,
  roughness: 0.63,
});

// The petal splays along +Y, so its -Z edges turn upward around the throat.
export const _wfPetalGeo = /* @__PURE__ */ coloredGeometry([
  0, 0, 0,                     0, 0.039, 0.014,
  -0.03, 0.018, 0.003,        -0.044, 0.046, 0.005,
  -0.029, 0.073, 0.01,         0, 0.083, 0.016,
  0.029, 0.073, 0.01,          0.044, 0.046, 0.005,
  0.03, 0.018, 0.003,
], [
  0.91, 0.42, 0.18,   0.94, 0.76, 0.68,
  0.87, 0.61, 0.50,   1.09, 0.99, 0.98,
  1.24, 1.18, 1.25,   1.32, 1.28, 1.38,
  1.24, 1.18, 1.25,   1.09, 0.99, 0.98,
  0.87, 0.61, 0.50,
], [
  1, 0, 2, 1, 2, 3, 1, 3, 4, 1, 4, 5,
  1, 5, 6, 1, 6, 7, 1, 7, 8, 1, 8, 0,
]);

// Leaves pitch the opposite way. A raised midrib catches light on the fold.
export const _wfLeafGeo = /* @__PURE__ */ coloredGeometry([
  0, 0, 0,                  0, -0.07, 0.024,
  -0.036, -0.045, 0,       -0.039, -0.094, 0.009,
  0, -0.15, 0.031,          0.039, -0.094, 0.009,
  0.036, -0.045, 0,
], [
  0.48, 0.57, 0.56,   1.47, 1.39, 0.97,
  0.68, 0.81, 0.73,   1.13, 1.08, 0.85,
  1.68, 1.48, 1.01,   1.13, 1.08, 0.85,
  0.68, 0.81, 0.73,
], [
  1, 0, 2, 1, 2, 3, 1, 3, 4,
  1, 4, 5, 1, 5, 6, 1, 6, 0,
]);

// Pooled materials (green stem/leaf, per-color petal).
export const _wfStemMat = /* @__PURE__ */ applyWindSway(
  new THREE.MeshStandardMaterial({
    color: "#366522",
    vertexColors: true,
    roughness: 0.85,
  }),
  1.0
);
export const _wfLeafMat = /* @__PURE__ */ applyWindSway(
  new THREE.MeshStandardMaterial({
    color: "#3a7228",
    vertexColors: true,
    side: THREE.DoubleSide,
    roughness: 0.80,
  }),
  1.0
);

export function _wfPetalMat(color, glow) {
  const baseCol = new THREE.Color(color);
  return applyWindSway(
    new THREE.MeshStandardMaterial({
      color: baseCol,
      vertexColors: true,
      emissive: glow ? baseCol.clone() : 0x000000,
      emissiveIntensity: glow ? 1.1 : 0,
      side: THREE.DoubleSide,
      roughness: 0.56,
    }),
    1.2
  );
}

// Helper: create an InstancedMesh from pre-computed matrices (same as flora.js).
function _makeInstancedBatch(geometry, material, matrices) {
  if (!matrices.length) return null;
  const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
  for (let i = 0; i < matrices.length; i++) mesh.setMatrixAt(i, matrices[i]);
  mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  mesh.instanceMatrix.needsUpdate = true;
  mesh.castShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

// Pick a ground position using the same rejection sampling as placeInstanced,
// but return just { x, y, z } instead of building an InstancedMesh.
function _pickWildflowerPos(heightFn, opts) {
  const {
    maxRadiusFrac = 0.88,
    minHeight = -0.15,
    maxHeight = Infinity,
    avoidObstacleKindSet = null,
    avoidRadius = 0,
    visualRadius = false,
    excludedCircles = [],
  } = opts;
  let attempts = 0;
  while (attempts < 20) {
    attempts++;
    const p = pickGroundPoint(maxRadiusFrac, { visualRadius });
    const x = p.x, z = p.z;
    if (avoidObstacleKindSet) {
      let blocked = false;
      for (const obstacle of state.obstacles) {
        if (!avoidObstacleKindSet.has(obstacle.kind)) continue;
        const minD = obstacle.r + avoidRadius;
        const dx = x - obstacle.x, dz = z - obstacle.z;
        if (dx * dx + dz * dz < minD * minD) { blocked = true; break; }
      }
      if (blocked) continue;
    }
    let excluded = false;
    for (const c of excludedCircles) {
      const dx = x - c.x, dz = z - c.z;
      if (dx * dx + dz * dz < c.r * c.r) { excluded = true; break; }
    }
    if (excluded) continue;
    const y = heightFn(x, z);
    if (y < minHeight || y > maxHeight) continue;
    return { x, y, z };
  }
  return null;
}

/**
 * Build clustered wildflower instances (stems, leaves, pistils, per-colour
 * petals) for a biome, batched into a handful of `InstancedMesh`es for
 * performance. Applies `biome.glowFlowers` emissive + bloom-layer tagging when set.
 * @param {object} biome - biome config (uses `id`, `glowFlowers`).
 * @param {(x: number, z: number) => number} heightFn - terrain height sampler.
 * @param {Array<{x:number,z:number,r:number}>} [excludedCircles=[]] - zones to keep clear of.
 * @returns {THREE.InstancedMesh[]} the batched meshes; the first mesh with
 *   petals carries `userData.positions` — the flower spot list consumed by
 *   `state.flowerSpots` for butterfly targeting.
 */
export function makeWildflowerField(biome, heightFn, excludedCircles = []) {
  const palette = WILDFLOWER_PALETTES[biome.id] ?? ["#ffffff"];
  const total = _coverScale(FLOWER_DENSITY[biome.id] ?? 100, 1.6);
  if (total <= 0) return [];
  const perColor = Math.max(3, Math.floor(total / palette.length / 3));
  const glow = !!biome.glowFlowers;
  const meshes = [];

  const placeOpts = {
    maxRadiusFrac: 0.88,
    minHeight: -0.15,
    avoidObstacleKindSet: new Set(["lavafissure"]),
    avoidRadius: 0.12,
    visualRadius: true,
    excludedCircles,
  };

  // Pre-compute petal materials per palette colour.
  const petalMats = palette.map(c => _wfPetalMat(c, glow));

  // We build all matrices first, then batch into InstancedMeshes per type.
  // For each colour: stem matrices, leaf matrices, petal matrices.
  const stemMatrices = [];
  const leafMatrices = [];
  const pistilMatrices = [];
  const petalMatrices = palette.map(() => []);
  const allPositions = []; // flowerSpots

  const _m = new THREE.Matrix4();
  const _v = new THREE.Vector3();
  const _q = new THREE.Quaternion();
  const _s = new THREE.Vector3();
  const _e = new THREE.Euler();
  const _q2 = new THREE.Quaternion();
  const _axis = new THREE.Vector3();
  const _q3 = new THREE.Quaternion();

  for (let ci = 0; ci < palette.length; ci++) {
    for (let fi = 0; fi < perColor; fi++) {
      const pos = _pickWildflowerPos(heightFn, placeOpts);
      if (!pos) continue;

      const { x, y, z } = pos;
      // Cluster of 2-4 flowers around this spot.
      const clusterSize = 2 + Math.floor(Math.random() * 3);
      for (let cf = 0; cf < clusterSize; cf++) {
        // Small offset within the cluster.
        const co = (cf / clusterSize) * Math.PI * 2 + Math.random() * 0.5;
        const cr = 0.02 + Math.random() * 0.03;
        const fx = x + Math.sin(co) * cr;
        const fz = z + Math.cos(co) * cr;
        const flowerScale = (0.9 + Math.random() * 1.0) * 1.25; // 25% larger
        const heightMul = 0.80 + Math.random() * 0.25 / 0.44; // 20% shorter min, up to +0.25 extra stem height
        const stemH = 0.44 * heightMul; // effective stem height
        const yRot = Math.random() * Math.PI * 2;
        const lean = Math.random() * 0.22;

        // stem — yaw to lean direction, then pitch in local space.
        _v.set(fx, y + 0.08, fz);
        _e.set(0, yRot, 0);
        _q.setFromEuler(_e);
        _q2.setFromAxisAngle(_axis.set(1, 0, 0), lean);
        _q.multiply(_q2);
        _s.set(flowerScale, flowerScale * heightMul, flowerScale);
        _m.compose(_v, _q, _s);
        stemMatrices.push(_m.clone());

        // 1-2 leaves attached partway up the leaned stem
        const leafCount = Math.random() < 0.6 ? 2 : 1;
        for (let li = 0; li < leafCount; li++) {
          const leafAngle = yRot + (li === 0 ? Math.PI * 0.5 : -Math.PI * 0.5) + (Math.random() - 0.5) * 0.5;
          const leafDroop = (Math.random() - 0.5) * 0.4;
          const stemFrac = 0.4 + Math.random() * 0.4;
          const stemLocal = new THREE.Vector3(0, stemH * stemFrac * flowerScale, 0);
          stemLocal.applyQuaternion(_q);
          _v.set(fx + stemLocal.x, y + 0.08 + stemLocal.y, fz + stemLocal.z);
          _e.set(0, leafAngle, 0);
          _q2.setFromEuler(_e);
          const leafQ = _q2.clone()
            .multiply(_q3.setFromAxisAngle(_axis.set(1, 0, 0), -Math.PI / 2 + leafDroop))
            .multiply(_q3.setFromAxisAngle(_axis.set(0, 0, 1), (Math.random() - 0.5) * 0.6))
            .multiply(_q3.setFromAxisAngle(_axis.set(0, 1, 0), (Math.random() - 0.5) * 0.4));
          _s.setScalar(flowerScale * (0.6 + Math.random() * 0.3));
          _m.compose(_v, leafQ, _s);
          leafMatrices.push(_m.clone());
        }

        // 4-6 petals at the stem tip, fanning outward.
        const petalCount = 4 + Math.floor(Math.random() * 3);
        const stemTipLocal = new THREE.Vector3(0, stemH * flowerScale, 0);
        stemTipLocal.applyQuaternion(_q);
        const stemTipX = fx + stemTipLocal.x;
        const stemTipY = y + 0.08 + stemTipLocal.y;
        const stemTipZ = fz + stemTipLocal.z;
        for (let pi = 0; pi < petalCount; pi++) {
          const pa = (pi / petalCount) * Math.PI * 2;
          _v.set(stemTipX, stemTipY + (Math.random() - 0.5) * 0.005, stemTipZ);
          _q2.setFromAxisAngle(_axis.set(0, 1, 0), pa);
          const petalQ = _q.clone().multiply(_q2);
          _q3.setFromAxisAngle(_axis.set(1, 0, 0), 1.15 + Math.random() * 0.35);
          petalQ.multiply(_q3);
          _s.setScalar(flowerScale * (0.8 + Math.random() * 0.4));
          _m.compose(_v, petalQ, _s);
          petalMatrices[ci].push(_m.clone());
        }

        // Pistil (yellow center) at stem tip, oriented with stem.
        _v.set(stemTipX, stemTipY, stemTipZ);
        _m.compose(_v, _q, _s.setScalar(flowerScale));
        pistilMatrices.push(_m.clone());
      } // end cluster

      allPositions.push({ x, y: y + 0.08, z });
    }
  }

  // Build InstancedMeshes.
  const stemMesh = _makeInstancedBatch(_wfStemGeo, _wfStemMat, stemMatrices);
  if (stemMesh) {
    stemMesh.userData.inspect = { category: "flora", variant: "wildflower" };
    meshes.push(stemMesh);
  }

  const leafMesh = _makeInstancedBatch(_wfLeafGeo, _wfLeafMat, leafMatrices);
  if (leafMesh) {
    leafMesh.userData.inspect = { category: "flora", variant: "wildflower" };
    meshes.push(leafMesh);
  }

  const pistilMesh = _makeInstancedBatch(_wfPistilGeo, _wfPistilMat, pistilMatrices);
  if (pistilMesh) {
    pistilMesh.userData.inspect = { category: "flora", variant: "wildflower" };
    meshes.push(pistilMesh);
  }

  let positionsAttached = false;
  for (let ci = 0; ci < palette.length; ci++) {
    const petalMesh = _makeInstancedBatch(_wfPetalGeo, petalMats[ci], petalMatrices[ci]);
    if (petalMesh) {
      if (glow) petalMesh.layers.enable(BLOOM_LAYER);
      // Only attach positions to the first petal mesh so world.js doesn't
      // duplicate flowerSpots when iterating all returned meshes.
      if (!positionsAttached) {
        petalMesh.userData.positions = allPositions;
        positionsAttached = true;
      }
      petalMesh.userData.inspect = { category: "flora", variant: "wildflower" };
      meshes.push(petalMesh);
    }
  }

  // Fallback: ensure flowerSpots are available on at least one mesh.
  if (!positionsAttached && meshes.length > 0) {
    meshes[0].userData.positions = allPositions;
  }

  return meshes;
}

/** @param {object} biome */
export function makeDewParts(biome) {
  const geometry = new THREE.SphereGeometry(0.032, 6, 3);
  geometry.scale(1.13, 0.92, 1.13);
  const pos = geometry.attributes.position;
  const colors = [];
  for (let i = 0; i < pos.count; i++) {
    const t = 0.5 + pos.getY(i) / 0.059;
    const glint = t > 0.7 && pos.getX(i) > 0.03 ? 1.4 : 0;
    colors.push(0.17 + 0.86 * t + glint, 0.54 + 0.53 * t + glint, 0.65 + 0.5 * t + glint);
  }
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color("#e2fff6").lerp(new THREE.Color(biome.sky), 0.16),
    vertexColors: true,
    emissive: new THREE.Color("#bbfff0").multiplyScalar(0.08),
    roughness: 0.16,
  });
  return { geometry, material };
}

/**
 * Build the verdant-grove-only dew-bead ground cover, gated on
 * `biome.groveDetails.groundCover`.
 * @param {object} biome - biome config (uses `groveDetails.groundCover`).
 * @param {(x: number, z: number) => number} heightFn - terrain height sampler.
 * @param {Array<{x:number,z:number,r:number}>} [excludedCircles=[]] - zones to keep clear of.
 * @returns {THREE.Group|null} the dew-bead group, or `null` if the biome doesn't opt in.
 */
export function makeVerdantGroveDetails(biome, heightFn, excludedCircles = []) {
  if (!biome.groveDetails?.groundCover) return null;

  const group = new THREE.Group();
  group.name = "verdant-grove-details";

  const { geometry, material } = makeDewParts(biome);
  const dew = placeInstanced(geometry, material, _coverScale(38), heightFn, {
    yOffset: 0.085,
    minScale: 0.45,
    maxScale: 0.95,
    tilt: 0,
    maxRadiusFrac: 0.78,
    minHeight: -0.12,
    avoidObstacleKinds: ["lavafissure"],
    avoidRadius: 0.12,
    visualRadius: true,
    excludedCircles,
  });
  dew.name = "dew-beads";
  dew.userData.inspect = { category: "flora", variant: "dew" };
  group.add(dew);

  group.userData.inspect = dew.userData.inspect;
  return group;
}

function coloredGeometry(positions, colors, indices) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// Two staggered pentagons and the poles form each rounded lobe.
function cloudletGeometry() {
  const positions = [], colors = [], indices = [];
  for (const [x, y, z, radius] of [
    [0, 0.035, 0, 0.32], [-0.25, -0.06, 0.06, 0.2], [0.23, -0.09, -0.08, 0.23],
  ]) {
    const start = positions.length / 3;
    positions.push(x, y + radius, z, x, y - radius, z);
    colors.push(1.1, 1.04, 0.98, 0.45, 0.56, 0.87);
    for (let i = 0; i < 5; i++) {
      const a = i * Math.PI * 0.4;
      const b = a + Math.PI * 0.2;
      positions.push(
        x + radius * 0.9 * Math.sin(a), y + radius * 0.45, z + radius * 0.9 * Math.cos(a),
        x + radius * 0.9 * Math.sin(b), y - radius * 0.45, z + radius * 0.9 * Math.cos(b)
      );
      colors.push(1, 0.98, 1, 0.72, 0.79, 1);
      const top = start + 2 + 2 * i;
      const next = start + 2 + 2 * ((i + 1) % 5);
      indices.push(start, top, next, top, top + 1, next,
        next, top + 1, next + 1, start + 1, next + 1, top + 1);
    }
  }
  return coloredGeometry(positions, colors, indices);
}

/**
 * Build floating cloudlet ground cover for `biome.cloudlike` biomes.
 * @param {object} biome - biome config (uses `cloudlike`, `fog`, `sky`).
 * @param {(x: number, z: number) => number} heightFn - terrain height sampler.
 * @param {Array<{x:number,z:number,r:number}>} [excludedCircles=[]] - zones to keep clear of.
 * @returns {THREE.Group|null} the cloud-puff group, or `null` if the biome isn't `cloudlike`.
 */
export function makeCloudPuffField(biome, heightFn, excludedCircles = []) {
  if (!biome.cloudlike) return null;

  const geo = cloudletGeometry();
  const glow = new THREE.Color(0xffffff);
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(biome.fog).lerp(glow, 0.82),
    vertexColors: true,
    emissive: new THREE.Color(biome.sky).lerp(glow, 0.68),
    emissiveIntensity: 0.14,
    flatShading: false,
    roughness: 0.82,
    metalness: 0,
  });
  const group = new THREE.Group();
  group.name = "cloud-puff-field";
  const floatingCloudlets = placeInstanced(geo, mat, _coverScale(LOWFX ? 14 : 24), heightFn, {
    yOffset: 0.16,
    minScale: 0.22,
    maxScale: 0.56,
    tilt: 0.18,
    maxRadiusFrac: 0.72,
    minHeight: -0.25,
    excludedCircles,
  });
  floatingCloudlets.name = "floatingCloudlets";
  floatingCloudlets.castShadow = false;
  floatingCloudlets.receiveShadow = false;
  group.add(floatingCloudlets);
  return group;
}

/** @param {object} biome */
export function makePebbleParts(biome) {
  const geometry = jitterGeo(new THREE.IcosahedronGeometry(0.08, 0), 0.025);
  geometry.scale(1.4, 0.56, 1.1);
  const pos = geometry.attributes.position;
  const colors = [];
  for (let i = 0; i < pos.count; i++) {
    const light = 0.94 + 9 * pos.getY(i) + 1.4 * pos.getX(i);
    colors.push(light * 1.06, light, light * 0.94);
  }
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  const material = new THREE.MeshLambertMaterial({
    color: new THREE.Color(biome.cliff).offsetHSL(0, -0.05, 0.08 + Math.random() * 0.1),
    vertexColors: true,
    flatShading: true,
  });
  return { geometry, material };
}

/**
 * Build scattered pebble ground cover, density-tuned per biome via `PEBBLE_DENSITY`.
 * @param {object} biome - biome config (uses `id`, `cliff`).
 * @param {(x: number, z: number) => number} heightFn - terrain height sampler.
 * @param {Array<{x:number,z:number,r:number}>} [excludedCircles=[]] - zones to keep clear of.
 * @returns {THREE.InstancedMesh|null} the pebble mesh, or `null` if the biome's density is 0.
 */
export function makePebbleField(biome, heightFn, excludedCircles = []) {
  const count = _coverScale(PEBBLE_DENSITY[biome.id] ?? 80);
  if (count <= 0) return null;
  const { geometry, material } = makePebbleParts(biome);
  const mesh = placeInstanced(geometry, material, count, heightFn, {
    yOffset: 0.02,
    minScale: 0.4,
    maxScale: 1.1,
    tilt: 0.5,
    avoidObstacleKinds: ["lavafissure"],
    avoidRadius: 0.12,
    visualRadius: true,
    excludedCircles,
  });
  const tint = new THREE.Color();
  for (let i = 0; i < mesh.count; i++) {
    const { x, z } = mesh.userData.positions[i];
    const t = Math.sin(x * 7 + z * 13);
    mesh.setColorAt(i, tint.setRGB(1 + 0.26 * t, 1 + 0.18 * t, 1 + 0.08 * t));
  }
  mesh.userData.inspect = { category: "flora", variant: "pebble" };
  return mesh;
}

// Each spoke runs from the raised center through a ridge to the outer lip.
// The scallop fan ends at the hinge, while the star closes around its center.
function ridgedGeometry(positions, colors, closed) {
  const indices = [];
  const spokes = (positions.length / 3 - 2) / 2;
  for (let i = 0; i < spokes; i++) {
    const a = 2 + 2 * i;
    const b = 2 + 2 * ((i + 1) % spokes);
    if (!closed && i === spokes - 1) {
      indices.push(0, a, a + 1, 0, a + 1, 1, 0, 1, b + 1, 0, b + 1, b);
      break;
    }
    indices.push(0, a, b, a, a + 1, b, b, a + 1, b + 1, 1, b + 1, a + 1);
  }
  return coloredGeometry(positions, colors, indices);
}

/** @param {object} biome */
export function makeShellParts(biome) {
  const positions = [0, -0.012, -0.075, 0, -0.052, 0];
  const colors = [0.88, 0.43, 0.32, 0.64, 0.33, 0.3];
  for (let i = -5; i <= 5; i++) {
    const a = i * 0.22;
    const ridge = i % 2 === 0;
    const x = Math.sin(a) * 0.12;
    const z = Math.cos(a) * 0.155;
    const rim = ridge ? 1 : 0.94;
    positions.push(x * 0.56, (ridge ? 0.046 : 0.023) * Math.cos(a), z * 0.56 - 0.075,
      x * rim, ridge ? -0.008 : -0.018, z * rim - 0.075);
    if (ridge) colors.push(1.1, 0.88, 0.75, 1.2, 1.14, 1);
    else colors.push(0.79, 0.39, 0.36, 1, 0.74, 0.6);
  }
  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(biome.ground[0]).lerp(new THREE.Color("#fff8e8"), 0.55),
    vertexColors: true,
    flatShading: true,
    roughness: 0.55,
  });
  return { geometry: ridgedGeometry(positions, colors, false), material };
}

/** @param {object} biome */
export function makeStarfishParts(biome) {
  // Keep the Shape UUID draw in the seeded stream.
  const outline = new THREE.Shape();
  for (let i = 0; i < 5; i++) {
    const a = i * Math.PI * 0.4;
    const valley = a + Math.PI * 0.2;
    const radius = 0.13 + Math.sin(i * 4) * 0.009;
    const x = Math.sin(a - 0.075) * radius;
    const z = Math.cos(a - 0.075) * radius;
    if (i === 0) outline.moveTo(x, z);
    else outline.lineTo(x, z);
    outline.lineTo(Math.sin(a + 0.075) * radius, Math.cos(a + 0.075) * radius);
    outline.lineTo(Math.sin(valley) * 0.049, Math.cos(valley) * 0.049);
  }
  const positions = [0, 0.038, 0, 0, -0.078, 0];
  const colors = [1.15, 1.75, 1.25, 0.62, 0.48, 0.51];
  for (const [i, p] of outline.getPoints().entries()) {
    const tip = i % 3 !== 2;
    positions.push(p.x * 0.61, tip ? 0.019 : 0.006, p.y * 0.61,
      p.x, tip ? -0.011 : -0.024, p.y);
    if (tip) colors.push(1.1, 1.34, 0.83, 1.06, 0.63, 0.56);
    else colors.push(0.92, 0.46, 0.54, 0.69, 0.32, 0.39);
  }
  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(biome.accent).lerp(new THREE.Color("#ffd89a"), 0.35),
    vertexColors: true,
    roughness: 0.82,
  });
  return { geometry: ridgedGeometry(positions, colors, true), material };
}

/**
 * Build beachcombed shell + starfish ground cover, density-tuned per biome
 * via `BEACHCOMB_DENSITY` (split ~78% shells / ~22% starfish).
 * @param {object} biome - biome config (uses `id`, `ground`, `accent`).
 * @param {(x: number, z: number) => number} heightFn - terrain height sampler.
 * @param {Array<{x:number,z:number,r:number}>} [excludedCircles=[]] - zones to keep clear of.
 * @returns {THREE.Group|null} the shell/starfish group, or `null` if the biome's density is 0.
 */
export function makeBeachcombField(biome, heightFn, excludedCircles = []) {
  const total = BEACHCOMB_DENSITY[biome.id] ?? 0;
  if (total <= 0) return null;

  const group = new THREE.Group();
  const shellCount = _coverScale(Math.round(total * 0.78));
  const starCount = _coverScale(Math.round(total * 0.22));

  const shell = makeShellParts(biome);
  const shells = placeInstanced(shell.geometry, shell.material, shellCount, heightFn, {
    yOffset: 0.025,
    maxRadiusFrac: 0.96,
    minScale: 0.55,
    maxScale: 1.25,
    minHeight: -0.08,
    maxHeight: 0.32,
    tilt: 0.35,
    excludedCircles,
  });
  shells.userData.inspect = { category: "flora", variant: "shell" };
  group.add(shells);

  const star = makeStarfishParts(biome);
  const stars = placeInstanced(star.geometry, star.material, starCount, heightFn, {
    yOffset: 0.035,
    maxRadiusFrac: 0.96,
    minScale: 0.45,
    maxScale: 0.9,
    minHeight: -0.12,
    maxHeight: 0.22,
    tilt: 0.12,
    excludedCircles,
  });
  stars.userData.inspect = { category: "flora", variant: "starfish" };
  group.add(stars);

  group.userData.inspect = { category: "flora", variant: "shell" };
  return group;
}
