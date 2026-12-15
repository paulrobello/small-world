import * as THREE from "three";
import { state } from "./state.js";

// Shared soft-disc texture — radial gradient, white centre fading to alpha 0.
// Re-built once per session, never disposed (cheap, persistent across regens).
let _shadowTex = null;
function getShadowTexture() {
  if (_shadowTex) return _shadowTex;
  const size = 128;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, "rgba(255,255,255,0.96)");
  g.addColorStop(0.26, "rgba(255,255,255,0.78)");
  g.addColorStop(0.58, "rgba(255,255,255,0.32)");
  g.addColorStop(0.84, "rgba(255,255,255,0.06)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  _shadowTex = new THREE.CanvasTexture(c);
  _shadowTex.colorSpace = THREE.SRGBColorSpace;
  return _shadowTex;
}

const _m = new THREE.Matrix4();
/** Horizontal distance from the camera focus beyond which contact shadows are omitted. */
export const CONTACT_SHADOW_LOD_DISTANCE = 28;
const CONTACT_SHADOW_LOD_DISTANCE_SQ = CONTACT_SHADOW_LOD_DISTANCE * CONTACT_SHADOW_LOD_DISTANCE;

function isWithinContactShadowLod(position, focus) {
  if (!focus) return true;
  const dx = position.x - focus.x;
  const dz = position.z - focus.z;
  return dx * dx + dz * dz <= CONTACT_SHADOW_LOD_DISTANCE_SQ;
}

/**
 * Build one InstancedMesh holding every creature/caterpillar contact shadow
 * disc. Only the populated prefix is drawn and streamed each frame.
 * @param {object} biome - biome config; tints the disc from a darkened `fog`
 *   color and lowers opacity/darkness for `cloudlike` biomes.
 * @returns {THREE.InstancedMesh}
 */
export function makeShadowDisks(biome) {
  const tex = getShadowTexture();
  // Sized to a generous upper bound — creatures + caterpillars + 16 slack.
  const cap = Math.max(64, state.creatures.length + state.caterpillars.length + 16);
  const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  // Tint the shadow with a darkened biome fog so it feels grounded. Cloudlike
  // islands get softer, lighter shadows so the surface keeps its airy feel.
  const tint = new THREE.Color(biome.fog).multiplyScalar(biome.cloudlike ? 0.14 : 0.035);
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    color: tint,
    transparent: true,
    depthWrite: false,
    opacity: biome.cloudlike ? 0.26 : 0.45,
    fog: false,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, cap);
  // Buffer is rewritten every frame from stepShadowDisks — declare the
  // streaming usage hint up front so the driver picks the right upload path
  // from frame 1 instead of heuristically migrating after a few frames.
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.renderOrder = -5; // sit below most flora, above the terrain
  mesh.count = 0;
  mesh.userData.capacity = cap;
  return mesh;
}

/**
 * Shear the XZ plane along the walker's cached terrain gradient so each
 * point stays just above the ground without sampling more terrain noise.
 * @param {{x: number, z: number}} p
 * @param {number} y
 * @param {number} scale
 * @param {{gradientX: number, gradientZ: number}} [slope]
 */
function shadowMatrix(p, y, scale, slope) {
  return _m.set(
    scale, 0, 0, p.x,
    (slope?.gradientX ?? 0) * scale, 1, (slope?.gradientZ ?? 0) * scale, y + 0.02,
    0, 0, scale, p.z,
    0, 0, 0, 1
  );
}

/**
 * Pack visible creatures and crawler heads contiguously in draw order.
 * @param {THREE.InstancedMesh|null} disks - mesh returned by {@link makeShadowDisks}.
 * @param {(x: number, z: number) => number} heightFn - terrain height sampler.
 * @param {{x: number, z: number}|null} [focus] - LOD focus point (e.g. camera target); no LOD culling if omitted.
 */
export function stepShadowDisks(disks, heightFn, focus) {
  if (!disks || !heightFn) return;
  const cap = disks.userData.capacity;
  let i = 0;

  for (const c of state.creatures) {
    if (i >= cap) break;
    if (!c.group?.visible) continue;
    const p = c.group.position;
    if (!isWithinContactShadowLod(p, focus)) continue;
    let scale = c.scale * 1.6;
    if (c.flies) {
      const t = Math.min(1, (c.currentHover ?? 0) / 3);
      scale *= 1 - 0.7 * t;
    }
    disks.setMatrixAt(i++, shadowMatrix(p, heightFn(p.x, p.z), scale, c._slopeCache));
  }

  for (const c of state.caterpillars) {
    if (i >= cap) break;
    const p = c.segments?.[0]?.position;
    if (!p || c.group?.visible === false || !isWithinContactShadowLod(p, focus)) continue;
    disks.setMatrixAt(i++, shadowMatrix(p, heightFn(p.x, p.z), c.scale * 0.7));
  }

  disks.count = i;
  if (!i) return;
  const matrices = disks.instanceMatrix;
  matrices.clearUpdateRanges();
  matrices.addUpdateRange(0, i * matrices.itemSize);
  matrices.needsUpdate = true;
}
