import * as THREE from "three";
import { createNoise2D } from "simplex-noise";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { state, DENSITY_BASE, GRASS_DENSITY_BASE } from "./state.js";
import { mulberry32 } from "./seed.js";
import { pickGroundPoint } from "./terrain.js";
import { GRASS_DENSITY, GRASS_HEIGHT, SHORT_GRASS_THRESHOLD } from "./biomes.js";
import { LOWFX, LOWFX_DENSITY } from "./lowfx.js";
import { replaceOrWarn } from "./util.js";
import { GLSL_HASH2_G, GLSL_VALUE_NOISE_G } from "./shaders/noise.js";

// Two 32-bit words per axis cover all 40 slots, including worm segments.
const MAX_PUSHERS = 40;
const PUSHER_GRID_SIZE = 32;
const PUSH_RADIUS_SCALE = 0.9;

/** The slider reserves up to 300% for live changes without regeneration. */
export const MAX_DENSITY_MULTIPLIER = 3 * GRASS_DENSITY_BASE;
// Earlier worlds generated 75× stock before placing flowers and fauna.
const LEGACY_GRASS_CAPACITY = 75;

const _lowfxScale = (n) => (LOWFX ? Math.max(1, Math.round(n * LOWFX_DENSITY)) : n);
const _coverScale = (n, gain = 1) =>
  _lowfxScale(Math.round(n * (state.ISLAND_SIZE / DENSITY_BASE) * gain));
const SHORT_GRASS_CELL_SIZE = 1.25;

function _circleCellKey(cx, cz) {
  return `${cx},${cz}`;
}

/**
 * Build a coarse spatial-hash index over circular "shorten grass here" zones
 * (e.g. around flora footprints) for fast lookup by `grassHeightScaleAt`.
 * @param {Array<{x: number, z: number, r: number, shortenTo?: number}>} [circles=[]]
 *   world-space circles; `r <= 0` and `shortenTo >= 1` entries are skipped (no-op).
 * @returns {{cellSize: number, cells: Map<string, object[]>}} the index, keyed
 *   by `"cellX,cellZ"` grid cells of size `SHORT_GRASS_CELL_SIZE`.
 */
export function makeFloraShortGrassIndex(circles = []) {
  const cells = new Map();
  for (const circle of circles) {
    const r = circle.r ?? 0;
    if (r <= 0) continue;
    const shortenTo = Math.max(0.05, Math.min(1, circle.shortenTo ?? 0.28));
    if (shortenTo >= 1) continue;
    const entry = {
      x: circle.x,
      z: circle.z,
      r,
      r2: r * r,
      shortenTo,
    };
    const minX = Math.floor((circle.x - r) / SHORT_GRASS_CELL_SIZE);
    const maxX = Math.floor((circle.x + r) / SHORT_GRASS_CELL_SIZE);
    const minZ = Math.floor((circle.z - r) / SHORT_GRASS_CELL_SIZE);
    const maxZ = Math.floor((circle.z + r) / SHORT_GRASS_CELL_SIZE);
    for (let cx = minX; cx <= maxX; cx++) {
      for (let cz = minZ; cz <= maxZ; cz++) {
        const key = _circleCellKey(cx, cz);
        const bucket = cells.get(key);
        if (bucket) bucket.push(entry);
        else cells.set(key, [entry]);
      }
    }
  }
  return { cellSize: SHORT_GRASS_CELL_SIZE, cells };
}

/**
 * Look up the grass-height multiplier at a world-space point from a
 * `makeFloraShortGrassIndex` index, smoothly blending toward each circle's
 * `shortenTo` factor near its edge (the minimum across overlapping circles wins).
 * @param {number} x - world-space X.
 * @param {number} z - world-space Z.
 * @param {{cellSize: number, cells: Map<string, object[]>}} index - an index from `makeFloraShortGrassIndex`.
 * @returns {number} a 0..1 height multiplier (1 = full height, unaffected).
 */
export function grassHeightScaleAt(x, z, index) {
  if (!index?.cells?.size) return 1;
  const cx = Math.floor(x / index.cellSize);
  const cz = Math.floor(z / index.cellSize);
  const circles = index.cells.get(_circleCellKey(cx, cz));
  if (!circles) return 1;

  let heightScale = 1;
  for (const circle of circles) {
    const dx = x - circle.x;
    const dz = z - circle.z;
    const d2 = dx * dx + dz * dz;
    if (d2 >= circle.r2) continue;
    const t = Math.sqrt(d2) / circle.r;
    const fade = t * t * (3 - 2 * t);
    const circleScale = circle.shortenTo + (1 - circle.shortenTo) * fade;
    heightScale = Math.min(heightScale, circleScale);
  }
  return heightScale;
}

/**
 * Build a single tapered blade plane (with a per-vertex `aTipFactor` attribute
 * for the shader's tip-color mix and push-bend weighting). `makeGrassMaterial`
 * merges two copies of this rotated 90° apart into a "crossed" blade; inspect
 * mode's single-tuft specimen (`inspect.js`) uses one directly so it shares
 * the exact same taper/attribute shape as the production field.
 * @returns {THREE.BufferGeometry}
 */
export function makeGrassBladeGeometry() {
  // The 80%-width bend row keeps the original taper's projected area.
  // A single shared tip avoids a collapsed triangle on each plane.
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([
    -0.05, 0, 0,      0.05, 0, 0,
    -0.04, 0.17, 0,   0.04, 0.17, 0,
    0, 0.34, 0,
  ], 3));
  g.setAttribute("aTipFactor", new THREE.Float32BufferAttribute([0, 0, 0.5, 0.5, 1], 1));
  g.setIndex([0, 1, 2, 2, 1, 3, 2, 3, 4]);
  return g;
}

/**
 * Build the crossed-plane blade geometry + grass shader material, shared
 * between the production world field (placed by `pickGroundPoint` across an
 * island) and the inspect-mode disc fill (placed by rejection-sampling a unit
 * disc). The shader implements wind sway, the creature-push bend (see
 * "Grass push system" in CLAUDE.md), camera-distance fade, and tip-color tinting.
 * @param {object} biome - biome config; uses `ground[1]` for the base blade color.
 * @param {object} [opts]
 * @param {boolean} [opts.disableFade=false] - zero the `uFadeEnabled` uniform so all
 *   blades stay full-height regardless of camera distance (used by inspect mode).
 * @returns {{blade: THREE.BufferGeometry, material: THREE.MeshStandardMaterial, uniforms: object, baseCol: THREE.Color}}
 *   `uniforms` includes `uWindStrength`/`uWindScale`, `uPushers`/`uPusherCount`
 *   (creature-push array, see `stepGrass`), `uHeightMul`, and camera-fade controls.
 */
export function makeGrassMaterial(biome, opts = {}) {
  const { disableFade = false } = opts;

  // Build a single tapered blade plane, then merge two copies rotated 90°
  // apart into a single "crossed" geometry. Each instance draws both
  // planes, so the blade reads as a thick silhouette from any side angle
  // (a single plane disappears edge-on at orbit distance).
  const planeA = makeGrassBladeGeometry();
  const planeB = makeGrassBladeGeometry();
  planeB.rotateY(Math.PI / 2);
  const blade = mergeGeometries([planeA, planeB], false);
  planeA.dispose();
  planeB.dispose();
  blade.computeVertexNormals();

  const baseCol = new THREE.Color(biome.ground[1]).offsetHSL(
    (Math.random() - 0.5) * 0.04, 0.1, -0.08
  );
  const tipCol = baseCol.clone().offsetHSL(0.0, -0.15, 0.18);

  const mat = new THREE.MeshStandardMaterial({
    color: baseCol,
    roughness: 0.95,
    side: THREE.DoubleSide,
  });

  const wdAngle = Math.random() * Math.PI * 2;
  // Pre-allocate the creature-pusher slots once; stepGrass mutates them in
  // place each frame. xy = world XZ, z = radius, w = bend strength.
  const pushers = new Array(MAX_PUSHERS);
  for (let i = 0; i < MAX_PUSHERS; i++) pushers[i] = new THREE.Vector4(0, 0, 0, 0);
  const uniforms = {
    uTime: state.windUniforms.uTime,
    uTipColor: { value: tipCol },
    uWindScale: { value: 0.15 },
    uWindSpeed: { value: 0.6 },
    uWindDir: { value: new THREE.Vector2(Math.cos(wdAngle), Math.sin(wdAngle)) },
    uWindStrength: { value: LOWFX ? 0.8 : 1.2 },
    uCameraXZ: { value: new THREE.Vector2(0, 0) },
    uFadeEnabled: { value: disableFade ? 0.0 : 1.0 },
    uFadeStart: { value: LOWFX ? 30.0 : 45.0 },
    uFadeEnd:   { value: LOWFX ? 55.0 : 85.0 },
    uPusherCount: { value: 0 },
    uPushers: { value: pushers },
    uPusherMasks: { value: new Uint32Array(PUSHER_GRID_SIZE * 4) },
    uPusherGridScale: { value: 1 },
    uHeightMul: { value: 1.0 },
    uBladeProfile: { value: new THREE.Vector3(1, 1, 0.5) },
  };

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uTipColor = uniforms.uTipColor;
    shader.uniforms.uWindScale = uniforms.uWindScale;
    shader.uniforms.uWindSpeed = uniforms.uWindSpeed;
    shader.uniforms.uWindDir = uniforms.uWindDir;
    shader.uniforms.uWindStrength = uniforms.uWindStrength;
    shader.uniforms.uCameraXZ = uniforms.uCameraXZ;
    shader.uniforms.uFadeEnabled = uniforms.uFadeEnabled;
    shader.uniforms.uFadeStart = uniforms.uFadeStart;
    shader.uniforms.uFadeEnd = uniforms.uFadeEnd;
    shader.uniforms.uPusherCount = uniforms.uPusherCount;
    shader.uniforms.uPushers = uniforms.uPushers;
    shader.uniforms.uPusherMasks = uniforms.uPusherMasks;
    shader.uniforms.uPusherGridScale = uniforms.uPusherGridScale;
    shader.uniforms.uHeightMul = uniforms.uHeightMul;
    shader.uniforms.uBladeProfile = uniforms.uBladeProfile;

    shader.vertexShader = replaceOrWarn(
      shader.vertexShader,
      "#include <common>",
      `#include <common>
        attribute float aTipFactor;
        attribute vec4 aTintWind;
        varying vec3 vGrassTint;
        varying float vTipFactor;
        uniform float uTime;
        uniform float uWindScale;
        uniform float uWindSpeed;
        uniform vec2  uWindDir;
        uniform float uWindStrength;
        uniform vec2  uCameraXZ;
        uniform float uFadeEnabled;
        uniform float uFadeStart;
        uniform float uFadeEnd;
        uniform float uHeightMul;
        uniform vec3 uBladeProfile;
        #define MAX_PUSHERS ${MAX_PUSHERS}
        uniform int  uPusherCount;
        uniform vec4 uPushers[MAX_PUSHERS];
        #define PUSHER_GRID_SIZE ${PUSHER_GRID_SIZE}
        uniform highp uvec4 uPusherMasks[PUSHER_GRID_SIZE];
        uniform float uPusherGridScale;
        ${GLSL_HASH2_G}
        ${GLSL_VALUE_NOISE_G}`,
      "grass.vertex.common"
    );
    shader.vertexShader = replaceOrWarn(
      shader.vertexShader,
      "#include <begin_vertex>",
      `#include <begin_vertex>
        {
          vGrassTint = aTintWind.rgb * 2.0;
          float tip = aTipFactor;
          if (aTipFactor == 0.0) {
            transformed.xz *= uBladeProfile.x;
          } else if (aTipFactor == 0.5) {
            tip = uBladeProfile.z;
            transformed.y *= 2.0 * tip;
            transformed.xz *= uBladeProfile.y;
          }
          #ifdef USE_INSTANCING
            vec4 wp4 = modelMatrix * (instanceMatrix * vec4(transformed, 1.0));
            // World-space images of mesh-local X and Z axes (instanceMatrix
            // is the source of the per-blade random Y yaw + uniform XZ
            // scale). Used below to inverse-rotate world-space bend deltas
            // into mesh-local coords — otherwise each yawed blade applies
            // the bend along its own rotated local-X and the field reads as
            // random instead of coherent wind.
            vec2 axW = vec2(instanceMatrix[0].x, instanceMatrix[0].z);
            vec2 azW = vec2(instanceMatrix[2].x, instanceMatrix[2].z);
            float invXZScaleSq = 1.0 / max(dot(axW, axW), 1e-6);
          #else
            vec4 wp4 = modelMatrix * vec4(transformed, 1.0);
            vec2 axW = vec2(1.0, 0.0);
            vec2 azW = vec2(0.0, 1.0);
            float invXZScaleSq = 1.0;
          #endif
          vec2 worldXZ = wp4.xz;
          vTipFactor = 0.0;
          if (aTipFactor > 0.0) {
            vec2 windFlow = uTime * uWindSpeed * uWindDir;
            float a = gNoise(worldXZ * uWindScale - windFlow);
            float b = gNoise(worldXZ * uWindScale * 2.3 - windFlow * 1.7);
            float gust = 0.7 * a + 0.3 * b;
            vTipFactor = tip * (1.0 + (gust - 0.5) * 0.34 * min(uWindStrength, 1.0));
            float swirl = (gust - 0.5) * 0.6;
            float cs = cos(swirl), sn = sin(swirl);
            vec2 bendDir = vec2(
              uWindDir.x * cs - uWindDir.y * sn,
              uWindDir.x * sn + uWindDir.y * cs
            );
            float amp = tip * tip
                      * uWindStrength
                      * gust
                      * (0.75 + 0.5 * aTintWind.a);
            vec2 windWorld = bendDir * amp * 0.18;
            transformed.x += dot(axW, windWorld) * invXZScaleSq;
            transformed.z += dot(azW, windWorld) * invXZScaleSq;
            if (uPusherCount > 0) {
              vec2 cell = floor(worldXZ * uPusherGridScale + float(PUSHER_GRID_SIZE) * 0.5);
              ivec2 bin = ivec2(clamp(cell, 0.0, float(PUSHER_GRID_SIZE - 1)));
              uvec2 candidates = uPusherMasks[bin.x].xy & uPusherMasks[bin.y].zw;
              // Visit only set bits, in slot order. GLSL ES 3.00 has no findLSB:
              // each isolated power of two has an exact float exponent.
              while ((candidates.x | candidates.y) != 0u) {
                int word = candidates.x != 0u ? 0 : 1;
                uint bits = candidates[word];
                uint bit = bits & (~bits + 1u);
                candidates[word] = bits & (bits - 1u);
                int pi = word * 32 + int(floatBitsToUint(float(bit)) >> 23u) - 127;
                vec4 push = uPushers[pi];
                float pr = push.z;
                if (pr < 0.001) continue;
                vec2 pd = worldXZ - push.xy;
                float pd2 = dot(pd, pd);
                float pr2 = pr * pr;
                if (pd2 > pr2) continue;
                float pdl = sqrt(pd2);
                vec2 pdir = pdl > 0.0001 ? pd / pdl : vec2(1.0, 0.0);
                float ft = 1.0 - pdl / pr;
                float pushFalloff = ft * ft;
                float pushCore = smoothstep(0.35, 0.85, ft);
                float pushBladeWeight = mix(tip * tip, tip * (0.45 + 0.55 * tip), pushCore);
                float pushAmp = pushBladeWeight * pushFalloff * push.w;
                vec2 pushWorld = pdir * pushAmp * mix(1.0, 1.15, pushCore);
                float pushFlatten = pushFalloff * pushCore * 0.65;
                transformed.x += dot(axW, pushWorld) * invXZScaleSq;
                transformed.z += dot(azW, pushWorld) * invXZScaleSq;
                transformed.y *= 1.0 - pushFlatten;
              }
            }
          }
          float dist = length(worldXZ - uCameraXZ);
          float fade = mix(1.0, 1.0 - smoothstep(uFadeStart, uFadeEnd, dist), uFadeEnabled);
          transformed.y *= fade * uHeightMul;
          transformed.x *= mix(1.0, fade, 0.5);
          transformed.z *= mix(1.0, fade, 0.5);
        }`,
      "grass.vertex.begin_vertex"
    );

    shader.fragmentShader = replaceOrWarn(
      replaceOrWarn(
        shader.fragmentShader,
        "#include <common>",
        "#include <common>\nuniform vec3 uTipColor;\nvarying vec3 vGrassTint;\nvarying float vTipFactor;",
        "grass.fragment.common"
      ),
      "#include <color_fragment>",
      "diffuseColor.rgb = vGrassTint * mix(diffuseColor.rgb, uTipColor, vTipFactor * 0.85);\n#include <color_fragment>",
      "grass.fragment.color_fragment"
    );
  };
  mat.needsUpdate = true;

  return { blade, material: mat, uniforms, baseCol };
}

/**
 * Tint the whole root-to-tip gradient in broad, wind-aligned swaths.
 * @param {THREE.InstancedMesh} mesh
 * @param {number} count - includes slots reserved for live density changes
 * @param {(x: number, z: number) => number} noise - seeded clump noise
 * @param {THREE.Vector2} windDir
 * @param {number} [scale] - compensate for the smaller inspect-mode disc
 * @param {(index: number) => () => number} [randomFor] - random source for each slot
 */
export function tintGrassField(mesh, count, noise, windDir, scale = 1, randomFor = () => Math.random) {
  const matrices = mesh.instanceMatrix.array;
  // Normalized RGBA8: RGB stores half the linear tint (up to 1.88), A the
  // wind seed. All wind rolls must precede tint rolls for seeded world parity.
  const packed = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) packed[i * 4 + 3] = Math.round(randomFor(i)() * 255);
  for (let i = 0; i < count; i++) {
    const x = matrices[i * 16 + 12] * scale;
    const z = matrices[i * 16 + 14] * scale;
    const along = x * windDir.x + z * windDir.y;
    const across = z * windDir.x - x * windDir.y;
    // Preserve both per-blade rolls in the seeded world-generation stream.
    const random = randomFor(i);
    const warmth = noise(along * 0.055, across * 0.13) + (random() - 0.5) * 0.32;
    const value = 0.88 + random() * 0.24;
    const gain = value * 127.5;
    packed[i * 4] = Math.round(gain * (1.05 + warmth * 0.52));
    packed[i * 4 + 1] = Math.round(gain * (1.0 + warmth * 0.21));
    packed[i * 4 + 2] = Math.round(gain * (1.0 - warmth * 0.24));
  }
  mesh.geometry.setAttribute("aTintWind", new THREE.InstancedBufferAttribute(packed, 4, true));
}

function pointInExcludedCapsule(x, z, c) {
  const dx = x - c.x, dz = z - c.z;
  const along = Math.max(-c.halfLength, Math.min(c.halfLength, dx * c.nx + dz * c.nz));
  const px = c.x + c.nx * along;
  const pz = c.z + c.nz * along;
  const sx = x - px, sz = z - pz;
  return sx * sx + sz * sz < c.r * c.r;
}

/**
 * Grass transforms are fixed after placement. Reject roots outside the
 * longest blade's reach before building per-instance world matrices.
 * @param {THREE.InstancedMesh} field
 * @param {number} maxScale - largest axis scale across all density slots
 */
function setUpGrassPicking(field, maxScale) {
  const positions = field.geometry.attributes.position;
  const root = new THREE.Vector3();
  let radiusSq = 0;
  for (let i = 0; i < positions.count; i++) {
    radiusSq = Math.max(radiusSq, root.fromBufferAttribute(positions, i).lengthSq());
  }
  // Include rounding from the float32 instance transforms.
  radiusSq *= maxScale * maxScale * 1.00001;
  const matrix = new THREE.Matrix4();
  const localRay = new THREE.Ray();
  let blade;
  field.raycast = (raycaster, hits) => {
    if (!field.count) return;
    blade ??= new THREE.Mesh(field.geometry, field.material);
    localRay.copy(raycaster.ray).applyMatrix4(matrix.copy(field.matrixWorld).invert());
    const data = field.instanceMatrix.array;
    for (let i = 0; i < field.count; i++) {
      root.fromArray(data, i * 16 + 12);
      if (localRay.distanceSqToPoint(root) > radiusSq) continue;
      field.getMatrixAt(i, matrix);
      blade.matrixWorld.multiplyMatrices(field.matrixWorld, matrix);
      const start = hits.length;
      blade.raycast(raycaster, hits);
      for (let j = start; j < hits.length; j++) {
        hits[j].instanceId = i;
        hits[j].object = field;
      }
    }
  };
}

/**
 * Keep the projected area of the unbent blade constant as the bend row
 * rises to meet the tip. Only the root triangle on each plane survives.
 * @param {THREE.InstancedMesh} mesh
 * @param {object} uniforms
 */
function setUpGrassDetail(mesh, uniforms) {
  const blade = mesh.geometry;
  // The two surviving triangles must be contiguous for a single draw.
  blade.index.array.set([0, 1, 2, 5, 6, 7, 2, 1, 3, 2, 3, 4, 7, 6, 8, 7, 8, 9]);
  blade.setDrawRange(0, blade.index.count);
  const viewport = new THREE.Vector4();
  mesh.onBeforeRender = (renderer, _scene, camera) => {
    // Portal previews have ground-level cameras and no orbit focus.
    if (state.grass?.mesh !== mesh) return;
    const { x, y: z } = uniforms.uCameraXZ.value;
    const view = camera.matrixWorldInverse.elements;
    const y = mesh.matrixWorld.elements[13];
    const depth = camera.isOrthographicCamera ? 1 : Math.max(0.001,
      -(view[2] * x + view[6] * y + view[10] * z + view[14]));
    const pixelsPerUnit = renderer.getCurrentViewport(viewport).height
      * camera.projectionMatrix.elements[5] * 0.5 / depth;
    const rootPixels = 0.1 * mesh.matrixWorld.getMaxScaleOnAxis() * pixelsPerUnit;
    const collapse = 1 - THREE.MathUtils.smoothstep(rootPixels, 2.5, 5);
    const baseScale = 1 + 0.3 * collapse;
    const rowHeight = 0.5 + 0.5 * collapse;
    // In root-width units, twice the normalized area is
    // baseScale * rowHeight + 0.8 * rowScale = 1.3.
    const rowScale = (1.3 - baseScale * rowHeight) / 0.8;
    uniforms.uBladeProfile.value.set(baseScale, rowScale, rowHeight);
    blade.setDrawRange(0, collapse === 1 ? 6 : blade.index.count);
  };
}

/**
 * Build the per-biome instanced grass field. Over-allocates slots up to
 * `MAX_DENSITY_MULTIPLIER × biome stock` so the live density slider can raise
 * `mesh.count` past 100% without a regen (see "Live grass density" in
 * CLAUDE.md), and records the placement bounds on `state.grass`.
 * @param {object} biome - biome config; uses `id` (via `GRASS_DENSITY`/`GRASS_HEIGHT`/`SHORT_GRASS_THRESHOLD`), `ground`.
 * @param {(x: number, z: number) => number} heightFn - terrain height sampler.
 * @param {Array<{x:number,z:number,r:number}>} [excludedCircles=[]] - zones with no grass at all (e.g. fairy rings, portal pads).
 * @param {Array<{x:number,z:number,r:number,shortenTo?:number}>} [shortGrassCircles=[]] - zones where grass is shortened, not excluded (fed to `makeFloraShortGrassIndex`).
 * @param {Array<{x:number,z:number,nx:number,nz:number,halfLength:number,r:number}>} [excludedCapsules=[]] - capsule-shaped no-grass zones (e.g. portal sightlines).
 * @param {object} [opts]
 * @param {number} [opts.overshoot] - candidate-density multiplier before rejection sampling; defaults to 55 (22 under LOWFX).
 * @param {number} [opts.maxDensityMultiplier=MAX_DENSITY_MULTIPLIER] - slot headroom multiplier over the biome's nominal stock count.
 * @param {number} [opts.initialDensity] - starting `mesh.count` fraction of stock; defaults to `state.userSettings.grassDensity` or 1.0.
 * @returns {THREE.InstancedMesh|null} the grass mesh, or `null` if the biome's density is 0.
 *   Also sets `state.grass = { mesh, uniforms, stockCount, maxPlaced }` — `stockCount` is the
 *   unscaled biome count, `maxPlaced` is the allocated slot ceiling the slider can reach.
 */
export function makeGrassField(
  biome,
  heightFn,
  excludedCircles = [],
  shortGrassCircles = [],
  excludedCapsules = [],
  opts = {}
) {
  // Per-biome 0 = no grass field at all (burnt/volcanic biomes). Caller
  // handles the null and skips the .add() rather than allocating an empty
  // InstancedMesh.
  const density = GRASS_DENSITY[biome.id] ?? 300;
  if (density <= 0) return null;
  // Overshoot factor produces a dense carpet visible at orbit distance.
  // Combined with the crossed-plane blade geometry, each instance now
  // contributes meaningful screen area regardless of viewing angle.
  // LOWFX trims the count to stay inside a smaller GPU budget.
  const overshoot = opts.overshoot ?? (LOWFX ? 22.0 : 55.0);
  const nominalCount = _coverScale(density, overshoot);
  // Allocate headroom so the user's density slider can push above the
  // biome's stock count without needing a regen. The slider's visible
  // range is [0, MAX_DENSITY_MULTIPLIER]; live changes just shift
  // mesh.count between 0 and the allocated maximum.
  const maxCount = Math.ceil(nominalCount * (opts.maxDensityMultiplier ?? MAX_DENSITY_MULTIPLIER));
  const count = maxCount;
  const legacySlots = nominalCount * LEGACY_GRASS_CAPACITY;
  const extraRandom = mulberry32(state.currentSeed ^ 0x67726173);
  const randomFor = (index) => index < legacySlots ? Math.random : extraRandom;

  const { blade, material: mat, uniforms } = makeGrassMaterial(biome);

  const mesh = new THREE.InstancedMesh(blade, mat, count);
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.frustumCulled = false;
  setUpGrassDetail(mesh, uniforms);

  // Short-patch and clump noise — two independent fields, both seeded by the
  // monkey-patched Math.random inside generateWorld so the patchwork is
  // deterministic from the seed.
  const patchNoise = createNoise2D();
  const clumpNoise = createNoise2D();
  const patchThreshold = SHORT_GRASS_THRESHOLD[biome.id] ?? 0.18;
  const biomeHeightMul = GRASS_HEIGHT[biome.id] ?? 1.0;
  const shortGrassIndex = makeFloraShortGrassIndex(shortGrassCircles);

  const m = new THREE.Matrix4();
  const v = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const e = new THREE.Euler();
  let maxScale = 0;
  let placed = 0;
  let attempts = 0;
  let patchHeight = null;
  const candidateAttempts = Math.floor(count * 5);
  while (placed < count && attempts < candidateAttempts) {
    attempts++;
    const random = randomFor(placed);
    const p = pickGroundPoint(1.0, { visualRadius: true, random });
    const x = p.x;
    const z = p.z;
    const y = heightFn(x, z);
    // -4.0 = "void zone past the island falloff", not "natural valley".
    // pickGroundPoint(... visualRadius) already keeps us inside the visible island;
    // the inner noise amplitude is ±3.2 so any negative under -4 is the
    // edge plunge. Don't reject mid-island dips.
    if (y < -4.0) continue;

    // Exclude bare-earth zones such as fairy rings and portal sightlines.
    let excluded = false;
    for (const c of excludedCircles) {
      const dx = x - c.x, dz = z - c.z;
      if (dx * dx + dz * dz < c.r * c.r) { excluded = true; break; }
    }
    if (!excluded) {
      for (const c of excludedCapsules) {
        if (pointInExcludedCapsule(x, z, c)) { excluded = true; break; }
      }
    }
    if (excluded) continue;

    const d = patchNoise(x * 0.55, z * 0.55) * 0.5 + 0.5;
    // Keep the first eligible point, even in a short patch. Finish the old
    // rejection sequence before rolling its transform so later world RNG
    // and the number of grass instances stay unchanged.
    if (patchHeight === null) {
      v.set(x, y, z);
      patchHeight = patchThreshold > 0
        ? 0.4 + 0.6 * THREE.MathUtils.smoothstep(d, patchThreshold * 0.5, patchThreshold + 0.12)
        : 1;
    }
    if (d < patchThreshold) continue;

    const cN = clumpNoise(v.x * 0.35, v.z * 0.35) * 0.5 + 0.5;
    const baseScale = 0.7 + random() * 0.7;
    const heightMul = (0.75 + 0.7 * cN) * patchHeight;
    const floraHeightMul = grassHeightScaleAt(v.x, v.z, shortGrassIndex);
    patchHeight = null;
    s.set(baseScale, baseScale * heightMul * biomeHeightMul * floraHeightMul, baseScale);
    e.set(
      (random() - 0.5) * 0.18,
      random() * Math.PI * 2,
      (random() - 0.5) * 0.18
    );
    q.setFromEuler(e);
    maxScale = Math.max(maxScale, s.x, s.y);
    m.compose(v, q, s);
    mesh.setMatrixAt(placed, m);
    placed++;
  }
  // `placed` is the actual filled-slot count; `nominalCount` is the
  // biome's stock density (slider value 1.0). Live density changes set
  // mesh.count between 0 and `placed` so the slider scales how many of
  // the placed blades are drawn each frame without rebuilding the mesh.
  const maxPlaced = placed;
  const stockCount = Math.min(nominalCount, maxPlaced);
  const initialDensity = opts.initialDensity ?? state.userSettings.grassDensity ?? 1.0;
  mesh.count = Math.min(maxPlaced, Math.max(0, Math.round(stockCount * initialDensity)));
  mesh.instanceMatrix.needsUpdate = true;

  setUpGrassPicking(mesh, maxScale);
  tintGrassField(mesh, maxPlaced, clumpNoise, uniforms.uWindDir.value, 1, randomFor);

  // Apply the user's initial height multiplier (the uniform default is
  // 1.0, but settings may have been persisted from a previous session).
  uniforms.uHeightMul.value = state.userSettings.grassHeight ?? 1.0;

  state.grass = { mesh, uniforms, stockCount, maxPlaced };
  mesh.userData.inspect = { category: "flora", variant: "grassfield" };
  return mesh;
}

/** @param {number} scaled - world coordinate in grid cells. */
function pusherBin(scaled) {
  return Math.max(0, Math.min(PUSHER_GRID_SIZE - 1, Math.floor(scaled + PUSHER_GRID_SIZE / 2)));
}

/**
 * Each bin stores two X words and two Z words. Intersecting a column and a
 * row in the shader conservatively selects nearby circles without a texture.
 * @param {object} uniforms - grass field uniforms.
 * @param {number} worldScale
 */
function indexPushers(uniforms, worldScale) {
  const masks = uniforms.uPusherMasks.value;
  masks.fill(0);
  const scale = Math.fround(PUSHER_GRID_SIZE / (state.ISLAND_SIZE * worldScale));
  uniforms.uPusherGridScale.value = scale;
  for (let i = 0; i < uniforms.uPusherCount.value; i++) {
    const { x, y: z, z: radius } = uniforms.uPushers.value[i];
    // Include bin boundaries despite float rounding of shader coordinates.
    const extent = radius * scale + 0.0001;
    const minX = pusherBin(x * scale - extent), maxX = pusherBin(x * scale + extent);
    const minZ = pusherBin(z * scale - extent), maxZ = pusherBin(z * scale + extent);
    const word = i >>> 5;
    const bit = 1 << (i & 31);
    for (let j = minX; j <= maxX; j++) masks[4 * j + word] |= bit;
    for (let j = minZ; j <= maxZ; j++) masks[4 * j + word + 2] |= bit;
  }
}

/**
 * Per-frame grass upkeep: updates the camera-distance fade center, and
 * rebuilds the creature → grass push-pusher array from `state.creatures`
 * (skipping airborne fliers) and every `state.caterpillars` segment. Creature/
 * segment positions are mesh-local under `state.world`; both position and
 * push radius are scaled by `state.userSettings.worldScale` to match the
 * grass shader's world-space XZ comparison frame.
 * @param {THREE.Camera} camera - active camera; no-op if falsy or `state.grass` is unset.
 * @param {THREE.Vector3} [fadeCenter=camera?.position] - world-space point the distance fade is measured from.
 */
export function stepGrass(camera, fadeCenter = camera?.position) {
  if (!state.grass || !camera || !fadeCenter) return;
  const u = state.grass.uniforms.uCameraXZ.value;
  u.x = fadeCenter.x;
  u.y = fadeCenter.z;

  // Creature → grass push. The grass shader compares against world-space XZ
  // (modelMatrix is applied before the test), but creature.group.position is
  // in state.world's local space, so scale both position and radius by
  // worldScale to match. Caterpillars/snails animate per-segment inside a
  // root group pinned at the origin; we push from each segment so the whole
  // worm's path bends grass, not just the head's logical anchor.
  const pushers = state.grass.uniforms.uPushers.value;
  const MAX = pushers.length;
  const ws = state.userSettings.worldScale ?? 1;
  let n = 0;

  for (const c of state.creatures) {
    if (n >= MAX) break;
    // Skip airborne fliers — their shadow disc shrinks with hover already,
    // and we don't want grass laying over below an in-flight insect.
    if (c.flies && c.landState !== "landed") continue;
    const p = c.group.position;
    // Body silhouette is ~0.5*c.scale. Radius is ~2.6× that — tighter
    // than before so the trampled patch matches the creature's footprint
    // rather than reading as a wide invisible bubble. Min radius keeps
    // tiny creatures from pushing a sub-unit halo at default zoom.
    const r = Math.max(1.0 * ws, 1.3 * c.scale * ws) * PUSH_RADIUS_SCALE;
    pushers[n].set(p.x * ws, p.z * ws, r, 0.5 * c.scale * ws);
    n++;
  }
  for (const c of state.caterpillars) {
    if (!c.segments) continue;
    // Skinnier than walkers — segment radius is ~0.22*c.scale. Push
    // radius keeps the bend right around each segment, so the whole worm
    // reads as a flattened narrow trail rather than a wide swath. Slot
    // budget is high enough (MAX_PUSHERS=40) that every segment of every
    // caterpillar fits without competing with walkers.
    const r = Math.max(0.45 * ws, 0.6 * c.scale * ws) * PUSH_RADIUS_SCALE;
    const str = 0.4 * c.scale * ws;
    for (let i = 0; i < c.segments.length; i++) {
      if (n >= MAX) break;
      const sp = c.segments[i].position;
      pushers[n].set(sp.x * ws, sp.z * ws, r, str);
      n++;
    }
    if (n >= MAX) break;
  }

  for (let i = n; i < MAX; i++) pushers[i].set(0, 0, 0, 0);
  state.grass.uniforms.uPusherCount.value = n;
  indexPushers(state.grass.uniforms, ws);
}
