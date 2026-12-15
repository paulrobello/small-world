import * as THREE from "three";
import { state } from "../state.js";
import { BLOOM_LAYER } from "../postfx.js";
import { buildCatalogSubject } from "../catalog.js";

const WISP_GEO = new THREE.SphereGeometry(0.04, 7, 5);
const orbPositions = WISP_GEO.getAttribute("position");
const orbColors = [];
const amber = new THREE.Color(0xff903c);
for (let i = 0; i < orbPositions.count; i++) {
  const y = orbPositions.getY(i);
  const tip = Math.max(0, y / 0.04) ** 2;
  orbPositions.setXYZ(i, orbPositions.getX(i) + tip * 0.012, y + tip * 0.022, orbPositions.getZ(i));
  const tint = new THREE.Color(0xffecae).lerp(amber, Math.abs(y) / 0.04);
  orbColors.push(...tint.multiplyScalar(2.4).toArray());
}
WISP_GEO.setAttribute("color", new THREE.Float32BufferAttribute(orbColors, 3));
const WISP_COLOR = new THREE.Color("#ffc36b");
const SPARKLE_GEO = new THREE.OctahedronGeometry(0.012).scale(1, 1.55, 1);
const TRAIL_MAX = 14;
const TRAIL_LIFE = 0.9;
const LIGHT_RANGE = 3.0;
const LIGHT_INTENSITY = 1.2;

const sparkleMatrix = new THREE.Matrix4();
const sparkleColor = new THREE.Color();

/** @returns {THREE.InstancedMesh} */
function makeSparkleTrail() {
  const material = new THREE.MeshBasicMaterial({
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const trail = new THREE.InstancedMesh(SPARKLE_GEO, material, TRAIL_MAX);
  trail.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  trail.setColorAt(0, WISP_COLOR);
  trail.instanceColor.setUsage(THREE.DynamicDrawUsage);
  trail.count = 0;
  trail.layers.enable(BLOOM_LAYER);
  state.world.add(trail);
  // Keep the seeded stream aligned with the former mesh and material per spark.
  for (let i = 0; i < (TRAIL_MAX - 1) * 2 * 4; i++) Math.random();
  return trail;
}

// ── factory ──
/**
 * Build one will-o'-wisp entity: a glowing orb + point light that wanders
 * within `wanderRadius` of its home point, occasionally darting in a random
 * direction, and leaves a fading sparkle trail. Instances live in
 * `state.willowisps` and are stepped in their own `animate()` phase.
 *
 * @param {number} homeX - wander-center X (mesh-local under state.world).
 * @param {number} homeY - wander-center Y.
 * @param {number} homeZ - wander-center Z.
 * @param {number} wanderRadius - max XZ distance from home the wisp will target.
 * @param {Object|null} [biome=null] - when provided, `biome.id` is used to build
 *   the catalog subject; omitted for wisps that shouldn't be catalog-trackable.
 * @returns {Object} wisp state consumed by `stepWillOWisp`, including `group`,
 *   `orb`, `light`, `sparkles` (a pre-allocated trail pool), avoidance-sphere
 *   fields (`avoidX/Y/Z/R`, set externally by callers that need the wisp to
 *   steer clear of something), and the dart-state fields (`darting`, `dartTimer`, etc).
 */
export function makeWillOWisp(homeX, homeY, homeZ, wanderRadius, biome = null) {
  const group = new THREE.Group();
  group.position.set(homeX, homeY + 0.3, homeZ);
  if (biome) {
    group.userData.catalog = buildCatalogSubject({
      category: "fauna",
      variant: "willowisp",
      biomeId: biome.id,
    });
  }

  const mat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.92,
  });
  const orb = new THREE.Mesh(WISP_GEO, mat);
  orb.layers.enable(BLOOM_LAYER);
  group.add(orb);

  // Point light
  const light = new THREE.PointLight(WISP_COLOR, LIGHT_INTENSITY, LIGHT_RANGE, 1.8);
  light.position.set(0, 0, 0);
  group.add(light);

  const trail = makeSparkleTrail();
  const sparkles = Array.from({ length: TRAIL_MAX }, () => ({
    position: new THREE.Vector3(),
    born: -Infinity,
  }));

  const seed = Math.random() * 1000;
  const speed = 0.25 + Math.random() * 0.2;
  const startY = homeY + 0.3 + Math.random() * 0.4;
  const initialDartAngle = Math.random() * Math.PI * 2;

  return {
    group,
    orb,
    light,
    sparkles,
    trail,
    homeX,
    homeY,
    homeZ,
    wanderRadius,
    innerRadius: 0,
    avoidX: 0, avoidY: 0, avoidZ: 0,
    avoidR: 0,
    seed,
    speed,
    targetX: homeX,
    targetY: startY,
    targetZ: homeZ,
    trailIdx: 0,
    trailTimer: 0,
    prevX: homeX,
    prevY: homeY + 0.3,
    prevZ: homeZ,
    // Dart state
    darting: false,
    dartTimer: 2 + Math.random() * 4, // countdown to next dart
    dartTime: 0,    // elapsed time in current dart
    dartDur: 0,     // duration of current dart
    dartNx: Math.cos(initialDartAngle),
    dartNy: 0,
    dartNz: Math.sin(initialDartAngle),
  };
}

// ── per-frame step ──
/**
 * Per-frame update for one will-o'-wisp: dart/wander state machine, optional
 * avoidance-sphere deflection (soft steer plus a hard safety clamp), a gentle
 * bob, a terrain-height floor, glow pulse, and sparkle-trail spawn/fade.
 *
 * @param {Object} w - wisp state returned by `makeWillOWisp`.
 * @param {number} dt - elapsed time in seconds; 0 freezes bob/trail spawn/fade
 *   (movement and the safety clamp still run so a paused wisp can't be pushed
 *   through an obstacle by external avoidance-sphere changes).
 * @param {number} t - simulation time in seconds (frozen while paused).
 * @param {(x: number, z: number) => number} heightFn - terrain height sampler.
 */
export function stepWillOWisp(w, dt, t, heightFn) {
  const { group, homeX, homeY, homeZ, wanderRadius, seed, speed, sparkles } = w;
  const pos = group.position;

  // ── dart logic ──
  const dartSpeed = speed * 5;
  if (w.darting) {
    w.dartTime += dt;
    if (w.dartTime >= w.dartDur) {
      w.darting = false;
      w.dartTimer = 2 + Math.random() * 5;
    }
  } else {
    w.dartTimer -= dt;
    if (w.dartTimer <= 0) {
      // Start a dart in a random direction
      const angle = Math.random() * Math.PI * 2;
      const pitch = (Math.random() - 0.3) * 0.6; // slight upward bias
      w.dartNx = Math.cos(angle) * Math.cos(pitch);
      w.dartNy = Math.sin(pitch);
      w.dartNz = Math.sin(angle) * Math.cos(pitch);
      w.dartDur = 0.4 + Math.random() * 0.4;
      w.dartTime = 0;
      w.darting = true;
    }
  }

  // ── movement ──
  if (w.darting) {
    const step = dartSpeed * dt;
    let nx = pos.x + w.dartNx * step;
    let ny = pos.y + w.dartNy * step;
    let nz = pos.z + w.dartNz * step;
    // Cancel dart if it would enter avoidance sphere
    if (w.avoidR > 0) {
      const ox = nx - w.avoidX;
      const oy = ny - w.avoidY;
      const oz = nz - w.avoidZ;
      if (ox * ox + oy * oy + oz * oz < w.avoidR * w.avoidR) {
        w.darting = false;
        w.dartTimer = 1 + Math.random() * 3;
        nx = pos.x;
        ny = pos.y;
        nz = pos.z;
      }
    }
    pos.x = nx;
    pos.y = ny;
    pos.z = nz;
  } else {
    // Normal wander toward target
    const dx = w.targetX - pos.x;
    const dy = w.targetY - pos.y;
    const dz = w.targetZ - pos.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

    if (dist < 0.08) {
      // Pick a new target outside the avoidance sphere
      let tx, ty, tz;
      for (let tries = 0; tries < 10; tries++) {
        const angle = Math.random() * Math.PI * 2;
        const minR = w.innerRadius + 0.15;
        const r = minR + Math.random() * (wanderRadius - minR);
        tx = homeX + Math.cos(angle) * r;
        tz = homeZ + Math.sin(angle) * r;
        ty = homeY + 0.15 + Math.random() * wanderRadius * 0.5;
        if (w.avoidR > 0) {
          const ax = tx - w.avoidX;
          const ay = ty - w.avoidY;
          const az = tz - w.avoidZ;
          if (ax * ax + ay * ay + az * az < w.avoidR * w.avoidR) continue;
        }
        break;
      }
      w.targetX = tx;
      w.targetZ = tz;
      w.targetY = ty;
    }

    const step = speed * dt;
    const inv = step / (dist || 1);
    let mx = dx * inv;
    let my = dy * inv;
    let mz = dz * inv;
    // Deflect movement tangent to avoidance sphere when close
    if (w.avoidR > 0) {
      const ox = pos.x - w.avoidX;
      const oy = pos.y - w.avoidY;
      const oz = pos.z - w.avoidZ;
      const d = Math.sqrt(ox * ox + oy * oy + oz * oz);
      if (d < w.avoidR + 0.6) {
        // Remove the component of movement pointing toward the sphere center
        const dot = mx * ox + my * oy + mz * oz;
        if (dot < 0) { // moving toward center
          const len2 = ox * ox + oy * oy + oz * oz;
          mx -= (dot / len2) * ox;
          my -= (dot / len2) * oy;
          mz -= (dot / len2) * oz;
          // Re-normalize to keep speed consistent
          const ml = Math.sqrt(mx * mx + my * my + mz * mz) || 1;
          mx *= inv * dist / ml;
          my *= inv * dist / ml;
          mz *= inv * dist / ml;
        }
      }
    }
    pos.x += mx;
    pos.y += my;
    pos.z += mz;
  }

  // Hard safety clamp — only fires if deflection wasn't enough
  if (w.avoidR > 0) {
    const ox = pos.x - w.avoidX;
    const oy = pos.y - w.avoidY;
    const oz = pos.z - w.avoidZ;
    const d = Math.sqrt(ox * ox + oy * oy + oz * oz);
    if (d < w.avoidR) {
      const push = (w.avoidR + 0.1) / (d || 0.001);
      pos.x = w.avoidX + ox * push;
      pos.y = w.avoidY + oy * push;
      pos.z = w.avoidZ + oz * push;
    }
  }

  // Gentle bob (skip when paused — dt-independent additive drift)
  if (dt > 0) pos.y += Math.sin(t * 2.0 + seed) * 0.003;

  // Stay above terrain
  const groundY = heightFn(pos.x, pos.z);
  if (pos.y < groundY + 0.15) pos.y = groundY + 0.15;

  // Glow pulse — brighter during dart
  const basePulse = 1.0 + Math.sin(t * 3.0 + seed * 1.5) * 0.15;
  w.light.intensity = LIGHT_INTENSITY * basePulse * (w.darting ? 1.6 : 1.0);

  // ── sparkle trail (only while moving) ──
  const mvDx = pos.x - w.prevX;
  const mvDz = pos.z - w.prevZ;
  const moved = Math.sqrt(mvDx * mvDx + mvDz * mvDz);
  if (dt > 0) w.trailTimer += dt;

  if (dt > 0 && moved > 0.004 && w.trailTimer > 0.055) {
    w.trailTimer = 0;
    w.prevX = pos.x;
    w.prevY = pos.y;
    w.prevZ = pos.z;

    const sp = sparkles[w.trailIdx % TRAIL_MAX];
    // The trail stays under state.world so existing sparks do not follow the orb.
    sp.position.set(
      pos.x + (Math.random() - 0.5) * 0.04,
      pos.y + (Math.random() - 0.5) * 0.04,
      pos.z + (Math.random() - 0.5) * 0.04,
    );
    sp.born = t;
    w.trailIdx++;
  }

  if (dt > 0) {
    const trail = w.trail;
    trail.count = 0;
    for (const sp of sparkles) {
      const age = t - sp.born;
      if (age >= TRAIL_LIFE) continue;
      const frac = age / TRAIL_LIFE;
      const scale = 1.0 - frac * 0.6;
      sparkleMatrix.makeScale(scale, scale, scale).setPosition(sp.position);
      sparkleColor.copy(WISP_COLOR).lerp(amber, frac).multiplyScalar(1.65 * (1 - frac));
      trail.setMatrixAt(trail.count, sparkleMatrix);
      trail.setColorAt(trail.count, sparkleColor);
      trail.count++;
    }
    if (trail.count > 0) {
      trail.instanceMatrix.needsUpdate = true;
      trail.instanceColor.needsUpdate = true;
      trail.computeBoundingSphere();
    }
  }
}
