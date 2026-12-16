import * as THREE from "three";
import { state } from "./state.js";
import { jitterGeo } from "./util.js";
import { buildCatalogSubject } from "./catalog.js";
import { integrateVelocity, capVelocitySpeed, orientToVelocity } from "./fauna/shared.js";

// ─────────────────────────────────────────────────────────────────────────────
// Birds — small bodies + flapping wings, flocking with boid behaviour
// ─────────────────────────────────────────────────────────────────────────────
/** Wing coordinates relative to the shoulder, with the hub first. */
const wing = [
  [0.17, 0.044, 0.01],
  [0, 0, 0.08], [0.15, 0.025, 0.10], [0.30, 0.018, 0.058],
  [0.42, -0.02, -0.05], [0.30, 0, -0.042], [0.34, -0.014, -0.108],
  [0.22, 0, -0.076], [0.23, -0.01, -0.131], [0, 0, -0.075],
];

/**
 * @param {THREE.ColorRepresentation} color - flock plumage
 * @returns {{group: THREE.Group, body: THREE.Mesh, velocity: THREE.Vector3, flapPhase: number, flapSpeed: number}}
 */
export function makeBird(color) {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    flatShading: true,
    roughness: 0.72,
    side: THREE.DoubleSide,
  });
  const plumage = new THREE.Color(color);
  const breast = plumage.clone().lerp(new THREE.Color(0xffe4bb), 0.52);
  const tip = plumage.clone().multiplyScalar(0.46);
  const shoulder = plumage.clone().lerp(breast, 0.24);
  group.userData.inspect = { category: "creature", variant: "bird", color: plumage.getHexString() };

  const geo = jitterGeo(new THREE.IcosahedronGeometry(0.1, 0), 0.015);
  geo.scale(0.99, 0.96, 1.85);
  const positions = Array.from(geo.attributes.position.array);
  const indices = Array.from(geo.index.array);
  const colors = [];
  const tint = new THREE.Color();
  for (let i = 0; i < positions.length; i += 3) {
    const bib = THREE.MathUtils.smoothstep(positions[i + 2] * 0.4 - positions[i + 1], -0.01, 0.09);
    colors.push(...tint.lerpColors(plumage, breast, bib).toArray());
  }

  const detail = [];
  // These five parts consume the UUIDs of the old wing geometry, hinges and meshes.
  const head = new THREE.SphereGeometry(0.096, 10, 5).translate(0, 0.048, 0.123);
  const bill = new THREE.ConeGeometry(0.032, 0.079, 5, 1, true).rotateX(Math.PI / 2)
    .scale(1.12, 0.7, 1).translate(0, 0.033, 0.231);
  const eye = new THREE.SphereGeometry(1, 8, 2, 0, 2 * Math.PI, 0, Math.PI / 2)
    .rotateX(Math.PI / 2).scale(0.037, 0.041, 0.021).translate(0, 0, 0.084);
  const pupil = new THREE.CircleGeometry(0.023, 9).translate(-0.006, 0, 0.106);
  const glint = new THREE.CircleGeometry(0.0075, 5).translate(-0.012, 0.008, 0.107);
  /** @param {THREE.BufferGeometry} part @param {THREE.Color} shade @param {number} side */
  function append(part, shade, side = 1) {
    const start = positions.length / 3;
    const attr = part.attributes.position;
    for (let i = 0; i < attr.count; i++) {
      positions.push(side * attr.getX(i), attr.getY(i), attr.getZ(i));
      const bib = part === head ? 1 - THREE.MathUtils.smoothstep(attr.getY(i), -0.03, 0.044) : 0;
      colors.push(...tint.lerpColors(shade, breast, bib).toArray());
    }
    for (const index of part.index.array) detail.push(start + index);
  }
  append(head, plumage);
  append(bill, new THREE.Color(0xffac36));
  const white = new THREE.Color(0xfff9ec);
  const ink = new THREE.Color(0x18152a);
  for (const part of [eye, pupil, glint]) {
    part.rotateY(0.59).translate(0, 0.058, 0.123);
  }
  for (const side of [-1, 1]) {
    append(eye, white, side);
    append(pupil, ink, side);
    append(glint, white, side);
    const start = positions.length / 3;
    positions.push(0, 0, -0.075, side * 0.088, 0.024, -0.29, 0, 0.012, -0.222);
    colors.push(...plumage.toArray(), ...tip.toArray(), ...shoulder.toArray());
    detail.push(start, start + 1, start + 2);
  }

  // Two relative morphs encode the cosine and sine terms of a rigid rotation.
  // Three applies the same pose to rendering, shadow depth and ray intersections.
  const fold = new Float32Array(positions.length + 6 * wing.length);
  const lift = new Float32Array(fold.length);
  const paint = [shoulder, plumage, shoulder, shoulder, tip, plumage, tip, plumage, tip, plumage];
  for (const side of [-1, 1]) {
    const start = positions.length / 3;
    wing.forEach(([x, y, z], i) => {
      fold.set([-side * x, -y, 0], positions.length);
      lift.set([-side * y, x, 0], positions.length);
      positions.push(side * x, y + 0.025, z);
      colors.push(...paint[i].toArray());
      if (i) indices.push(start, start + i, start + (i === wing.length - 1 ? 1 : i + 1));
    });
  }
  geo.setIndex(indices.concat(detail));
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geo.deleteAttribute("normal");
  geo.computeVertexNormals();
  geo.morphTargetsRelative = true;
  geo.morphAttributes.position = [new THREE.BufferAttribute(fold, 3), new THREE.BufferAttribute(lift, 3)];
  // Negative lift on the downstroke exceeds Three's default additive morph bounds.
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.025, 0), 0.44);
  geo.boundingBox = new THREE.Box3(new THREE.Vector3(-0.43, -0.35, -0.30), new THREE.Vector3(0.43, 0.31, 0.28));
  const body = new THREE.Mesh(geo, mat);
  body.castShadow = true;
  // Under four pixels across the head, retain just the torso and moving wings.
  const viewport = new THREE.Vector4();
  const center = new THREE.Vector3();
  const silhouetteCount = indices.length;
  body.onBeforeRender = (renderer, _scene, camera) => {
    center.setFromMatrixPosition(body.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
    const depth = Math.max(0.001, -center.z);
    const pixels = 0.096 * body.matrixWorld.getMaxScaleOnAxis() * renderer.getCurrentViewport(viewport).height
      * camera.projectionMatrix.elements[5] / (camera.isOrthographicCamera ? 1 : depth);
    geo.setDrawRange(0, pixels < 4 ? silhouetteCount : geo.index.count);
  };
  group.add(body);
  return {
    group,
    body,
    velocity: new THREE.Vector3(),
    flapPhase: Math.random() * Math.PI * 2,
    flapSpeed: 22 + Math.random() * 10,
  };
}

/** @param {ReturnType<typeof makeBird>} bird @param {number} dt @param {number} speed */
export function stepBirdWings(bird, dt, speed) {
  bird.flapPhase = (bird.flapPhase + dt * (bird.flapSpeed + speed * 1.5)) % (Math.PI * 2);
  const angle = Math.sin(bird.flapPhase) * 0.85 - 0.15;
  bird.body.morphTargetInfluences[0] = 1 - Math.cos(angle);
  bird.body.morphTargetInfluences[1] = Math.sin(angle);
}

/**
 * Randomly pick a bird color: 50% near-black, 30% the biome's accent color,
 * 20% the biome's sun color darkened.
 * @param {object} biome - biome config; uses `accent`, `sun`.
 * @returns {THREE.Color} the chosen color.
 */
export function pickBirdColor(biome) {
  const r = Math.random();
  if (r < 0.5) return new THREE.Color(0x1a1a22);
  if (r < 0.8) return new THREE.Color(biome.accent);
  return new THREE.Color(biome.sun).offsetHSL(0, 0, -0.25);
}

/**
 * Build one flock of 5-9 same-colored birds at a random altitude and heading.
 * Unlike every other entity module, the returned object has no `.group` — a
 * flock is a loose collection of individually-grouped birds (`flock.birds`),
 * not one parented `THREE.Group` — so `stepFlock` and any disposal code must
 * walk `flock.birds` directly rather than expecting a single top-level group.
 * @param {object} biome - biome config; uses `id`, `accent`, `sun` (via `pickBirdColor`).
 * @returns {{birds: Array, waypoint: THREE.Vector3, waypointTimer: number, altitude: number}}
 *   `birds` is the array of objects returned by `makeBird`, each pre-positioned near the flock center.
 */
export function makeFlock(biome) {
  const size = 5 + Math.floor(Math.random() * 5); // 5–9
  const color = pickBirdColor(biome);
  const birds = [];

  const cx = (Math.random() - 0.5) * state.ISLAND_SIZE * 0.5;
  const cz = (Math.random() - 0.5) * state.ISLAND_SIZE * 0.5;
  const altitude = 7 + Math.random() * 5;

  const dir = Math.random() * Math.PI * 2;
  const initVel = new THREE.Vector3(Math.cos(dir), 0, Math.sin(dir))
    .multiplyScalar(2.5);

  for (let i = 0; i < size; i++) {
    const b = makeBird(color);
    b.group.userData.catalog = buildCatalogSubject({
      category: "fauna",
      variant: "bird",
      biomeId: biome.id,
    });
    b.group.position.set(
      cx + (Math.random() - 0.5) * 3,
      altitude + (Math.random() - 0.5) * 1.5,
      cz + (Math.random() - 0.5) * 3
    );
    b.velocity.copy(initVel).add(
      new THREE.Vector3(
        Math.random() - 0.5,
        Math.random() - 0.5,
        Math.random() - 0.5
      ).multiplyScalar(0.4)
    );
    birds.push(b);
  }

  return {
    birds,
    waypoint: new THREE.Vector3(cx, altitude, cz),
    waypointTimer: 0,
    altitude,
  };
}

const _flockTarget = new THREE.Vector3();
/**
 * Advance one flock's boid simulation (alignment/cohesion/separation/waypoint
 * seeking, ground-avoidance floor, wing flap) for one frame. O(N²) over the
 * flock's own birds — fine at the current flock sizes (N ≤ ~9); a spatial
 * structure would only be worth it above N ≈ 15. Because `makeFlock` returns
 * no `.group`, this walks `flock.birds` directly rather than a parented group.
 * @param {ReturnType<typeof makeFlock>} flock - a flock returned by `makeFlock`, mutated in place.
 * @param {number} dt - elapsed time in seconds since the last call.
 */
export function stepFlock(flock, dt) {
  flock.waypointTimer -= dt;
  if (flock.waypointTimer <= 0) {
    flock.waypoint.set(
      (Math.random() - 0.5) * state.ISLAND_SIZE * 0.7,
      flock.altitude + (Math.random() - 0.5) * 2.5,
      (Math.random() - 0.5) * state.ISLAND_SIZE * 0.7
    );
    flock.waypointTimer = 4 + Math.random() * 4;
  }

  const birds = flock.birds;
  const N = birds.length;

  // boid weights — tuned for tight but loose-looking flocks
  const PERCEPTION = 4.5;
  const SEP_RADIUS = 1.4;
  const MAX_SPEED  = 4.5;
  const MIN_SPEED  = 2.0;
  const W_ALIGN = 1.4;
  const W_COH   = 0.9;
  const W_SEP   = 2.6;
  const W_WAY   = 0.5;

  // O(N²) boid pairs — fine for the current flock sizes (N ≤ ~9). A spatial
  // structure is only worth it above N ≈ 15; revisit before raising flock
  // counts in biomes.js.
  for (let i = 0; i < N; i++) {
    const b = birds[i];
    const pos = b.group.position;
    let ax = 0, ay = 0, az = 0;
    let cx = 0, cy = 0, cz = 0;
    let sx = 0, sy = 0, sz = 0;
    let nN = 0, nS = 0;

    for (let j = 0; j < N; j++) {
      if (i === j) continue;
      const o = birds[j];
      const dx = o.group.position.x - pos.x;
      const dy = o.group.position.y - pos.y;
      const dz = o.group.position.z - pos.z;
      const d2 = dx * dx + dy * dy + dz * dz;

      if (d2 < PERCEPTION * PERCEPTION) {
        ax += o.velocity.x; ay += o.velocity.y; az += o.velocity.z;
        cx += o.group.position.x;
        cy += o.group.position.y;
        cz += o.group.position.z;
        nN++;
      }
      if (d2 < SEP_RADIUS * SEP_RADIUS && d2 > 1e-4) {
        const d = Math.sqrt(d2);
        sx -= dx / d; sy -= dy / d; sz -= dz / d;
        nS++;
      }
    }

    let fx = 0, fy = 0, fz = 0;
    if (nN > 0) {
      fx += (ax / nN) * W_ALIGN;
      fy += (ay / nN) * W_ALIGN;
      fz += (az / nN) * W_ALIGN;
      fx += (cx / nN - pos.x) * W_COH;
      fy += (cy / nN - pos.y) * W_COH;
      fz += (cz / nN - pos.z) * W_COH;
    }
    if (nS > 0) {
      fx += sx * W_SEP; fy += sy * W_SEP; fz += sz * W_SEP;
    }
    fx += (flock.waypoint.x - pos.x) * 0.06 * W_WAY;
    fy += (flock.waypoint.y - pos.y) * 0.15 * W_WAY;
    fz += (flock.waypoint.z - pos.z) * 0.06 * W_WAY;

    // soft boundary — gently pull back toward the island when too far
    const r2 = pos.x * pos.x + pos.z * pos.z;
    if (r2 > state.ISLAND_RADIUS * state.ISLAND_RADIUS * 1.4) {
      fx -= pos.x * 0.4;
      fz -= pos.z * 0.4;
    }

    b.velocity.x += fx * dt;
    b.velocity.y += fy * dt;
    b.velocity.z += fz * dt;

    const sp = b.velocity.length();
    capVelocitySpeed(b.velocity, MAX_SPEED, MIN_SPEED);

    integrateVelocity(pos, b.velocity, dt);

    // Ground avoidance — keep birds well clear of the terrain. heightFn drops
    // to large negatives in the void beyond the islands, so we also clamp to
    // an absolute minimum altitude so flocks can't dive off the edge into the
    // abyss and visually disappear.
    const groundY = state.heightFn(pos.x, pos.z);
    const floor = Math.max(groundY + 2.5, 3.5);
    if (pos.y < floor) {
      pos.y = floor;
      if (b.velocity.y < 0) b.velocity.y *= -0.25;
      // nudge upward so they don't graze the ground next frame either
      b.velocity.y += 1.2 * dt;
    }

    orientToVelocity(b.group, pos, b.velocity, _flockTarget);

    stepBirdWings(b, dt, sp);
  }
}
