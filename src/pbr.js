// Procedural PBR detail textures: paints normal / roughness-specular (and for
// some families color) maps into canvases at runtime, with no image assets. The
// exported makeXPBRMaterial() helpers wrap MeshPhysicalMaterial with these maps;
// pbrDetailPrewarmSteps(biome) returns thunks generateWorld yields between so the
// 10-20ms canvas paints don't hitch flora placement. Built families are cached by
// key (resetPBRTextureCache clears it) and all of this drops to plain
// MeshStandardMaterial under LOWFX or when userSettings.pbrDetails is off.
import * as THREE from "three";
import { state } from "./state.js";
import { LOWFX } from "./lowfx.js";
import { replaceOrWarn } from "./util.js";

const TERRAIN_PBR_TEX_SIZE = 384;
const LEAFBALL_BARK_TEX_SIZE = 256;
const LEAFBALL_LEAF_TEX_SIZE = 128;
const DEAD_TREE_BARK_TEX_SIZE = 256;
const FLYER_NEST_TWIG_TEX_SIZE = 192;
const STONE_PBR_TEX_SIZE = 128;
const PLAIN_ROCK_PBR_TEX_SIZE = 128;
const MUSHROOM_CAP_TEX_SIZE = 256;
const MUSHROOM_UNDERSIDE_TEX_SIZE = 256;
const PLAIN_ROCK_DETAIL_BOOST = 1.55;
const PLAIN_ROCK_NORMAL_SCALE = 0.82;
const MUSHROOM_CAP_DETAIL_BOOST = 1.28;
const UNDERSIDE_GILL_BANDS = 38;
const UNDERSIDE_GILL_LINE_WIDTH = 0.026;
const UNDERSIDE_GILL_CONTRAST = 2.1;
const _detailTextureCache = new Map();
// Scratch vector reused across the per-texel normal computation in
// buildTerrainPBRTextures (avoids ~147k `new THREE.Vector3()` allocations
// per regen at the default TERRAIN_PBR_TEX_SIZE).
const _scratchNormal = /* @__PURE__ */ new THREE.Vector3();

/**
 * Dispose and clear every cached detail-texture family. Must run at the top
 * of every regen (mirrors the other per-regen pool resets in this codebase)
 * so a stale family isn't handed out after its textures were already
 * disposed by `disposeGroup`.
 */
export function resetPBRTextureCache() {
  // Dispose defensively: textures attached to world materials were already
  // disposed by disposeGroup (double-dispose is a no-op), but prewarmed
  // families the biome never ended up instantiating are only referenced here.
  for (const entry of _detailTextureCache.values()) {
    for (const tex of Object.values(entry)) tex?.dispose?.();
  }
  _detailTextureCache.clear();
}

function cachedDetailTextures(key, build) {
  let textures = _detailTextureCache.get(key);
  if (!textures) {
    textures = build();
    _detailTextureCache.set(key, textures);
  }
  return textures;
}

// ── Detail-texture prewarming ─────────────────────────────────────────────
// Building a texture family paints several canvases synchronously (10–20ms on
// slower devices). Left to first use, that cost lands mid-flora-placement and
// hitches the loading animation. generateWorld instead prewarms the families
// the biome's flora will need, yielding between each (the builders consume no
// Math.random, so prewarming does not perturb the seeded determinism window).
const FLORA_KIND_TEXTURE_FAMILIES = {
  leafballtree: ["leafball-bark", "leafball-leaf"],
  mushroom: ["mushroom-cap", "mushroom-underside"],
  bigmushroom: ["mushroom-cap", "mushroom-underside"],
  fairyring: ["mushroom-cap", "mushroom-underside"],
  rock: ["plain-rock"],
  limestonerock: ["stone"],
  pillar: ["stone"],
  archstone: ["stone"],
  deadtree: ["deadtree-bark"],
  flyer_nest: ["flyer-nest-twigs"],
};
const TEXTURE_FAMILY_BUILDERS = {
  "leafball-bark": () => cachedDetailTextures("leafball-bark", buildLeafballBarkTextures),
  "leafball-leaf": () => cachedDetailTextures("leafball-leaf", buildLeafballLeafTextures),
  "mushroom-cap": () => cachedDetailTextures("mushroom-cap", buildMushroomCapTextures),
  "mushroom-underside": () => cachedDetailTextures("mushroom-underside", buildMushroomUndersideTextures),
  "plain-rock": () => cachedDetailTextures("plain-rock", buildPlainRockTextures),
  "stone": () => cachedDetailTextures("stone", buildStoneTextures),
  "deadtree-bark": () => cachedDetailTextures("deadtree-bark", buildDeadTreeBarkTextures),
  "flyer-nest-twigs": () => cachedDetailTextures("flyer-nest-twigs", buildFlyerNestTwigTextures),
};

/**
 * Return thunks that each build one detail-texture family this biome's flora
 * (and grove-mushroom decorations) will need, into the shared cache.
 * `generateWorld` awaits `yieldIfNeeded` between calling each thunk so the
 * 10-20ms canvas paints don't hitch flora placement — safe because these
 * builders consume no `Math.random` and don't perturb the seeded
 * determinism window. Returns `[]` under LOWFX or when `userSettings.pbrDetails`
 * is false. A flora kind missing from the internal family map simply builds
 * lazily at first use instead of being prewarmed.
 * @param {object} biome - biome config (`flora` kind list, optional `groveDetails.mushroomFamilies`).
 * @returns {Array<() => object>} zero-arg thunks; call each once, yielding between calls.
 */
export function pbrDetailPrewarmSteps(biome) {
  if (LOWFX || state.userSettings.pbrDetails === false) return [];
  const families = new Set();
  for (const kind of biome.flora ?? []) {
    for (const fam of FLORA_KIND_TEXTURE_FAMILIES[kind] ?? []) families.add(fam);
  }
  // Grove mushroom families decorate other flora's bases when enabled.
  if (biome.groveDetails?.mushroomFamilies) {
    families.add("mushroom-cap");
    families.add("mushroom-underside");
  }
  return [...families].map((fam) => TEXTURE_FAMILY_BUILDERS[fam]);
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function smoothstep(edge0, edge1, value) {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function makeCanvas(size) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

function hashNoise(x, z, seed) {
  const n = Math.sin(x * 12.9898 + z * 78.233 + seed * 0.071) * 43758.5453;
  return n - Math.floor(n);
}

function smoothHashNoise(x, z, seed) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const a = hashNoise(ix, iz, seed);
  const b = hashNoise(ix + 1, iz, seed);
  const c = hashNoise(ix, iz + 1, seed);
  const d = hashNoise(ix + 1, iz + 1, seed);
  return (a + (b - a) * sx) + (c + (d - c) * sx - (a + (b - a) * sx)) * sz;
}

function detailNoise(x, z, seed) {
  return (
    Math.sin(x * 1.7 + seed * 0.013) * 0.38 +
    Math.sin(z * 2.1 - seed * 0.019) * 0.28 +
    Math.sin((x + z) * 3.6 + seed * 0.031) * 0.19 +
    (hashNoise(Math.floor(x * 2.4), Math.floor(z * 2.4), seed) - 0.5) * 0.30
  );
}

function sampleDetailHeight(heightFn, biome, x, z) {
  const detailStrength = biome.cloudlike ? 0.10 : 0.28;
  return heightFn(x, z) + detailNoise(x, z, state.currentSeed) * detailStrength;
}

function configurePBRTexture(texture) {
  texture.colorSpace = THREE.NoColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

function configureColorTexture(texture) {
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

function buildTerrainPBRTextures(biome, heightFn) {
  const size = TERRAIN_PBR_TEX_SIZE;
  const normalCanvas = makeCanvas(size);
  const materialCanvas = makeCanvas(size);
  const normalCtx = normalCanvas.getContext("2d");
  const materialCtx = materialCanvas.getContext("2d");
  const normalImage = normalCtx.createImageData(size, size);
  const materialImage = materialCtx.createImageData(size, size);
  const worldSize = state.ISLAND_SIZE;
  const texelWorld = worldSize / (size - 1);
  const normalStrength = biome.cloudlike ? 0.55 : 0.82;

  // A one-texel border keeps central differences valid at the island bounds.
  const rows = Array.from({ length: 3 }, () => new Float64Array(size + 2));
  for (let py = -2; py < size; py++) {
    const next = rows[(py + 2) % 3];
    const nextZ = ((py + 1) / (size - 1) - 0.5) * worldSize;
    for (let px = -1; px <= size; px++) {
      const x = (px / (size - 1) - 0.5) * worldSize;
      next[px + 1] = sampleDetailHeight(heightFn, biome, x, nextZ);
    }
    if (py < 0) continue;
    const prev = rows[py % 3];
    const curr = rows[(py + 1) % 3];
    const z = (py / (size - 1) - 0.5) * worldSize;
    for (let px = 0; px < size; px++) {
      const x = (px / (size - 1) - 0.5) * worldSize;
      const dX = (curr[px + 2] - curr[px]) / (texelWorld * 2);
      const dZ = (next[px + 1] - prev[px + 1]) / (texelWorld * 2);
      const normal = _scratchNormal.set(-dX * normalStrength, 1, -dZ * normalStrength).normalize();
      const slope = clamp01((Math.abs(dX) + Math.abs(dZ)) * 0.45);
      const grain = clamp01(detailNoise(x * 1.8, z * 1.8, state.currentSeed + 97) * 0.5 + 0.5);
      const flatGlint = (1 - slope) * grain;
      const roughness = biome.cloudlike
        ? 0.82 + grain * 0.10
        : 0.70 + slope * 0.22 + (1 - grain) * 0.07;
      const specular = biome.cloudlike
        ? 0.04 + flatGlint * 0.07
        : 0.07 + flatGlint * 0.25;
      const index = (py * size + px) * 4;

      normalImage.data[index + 0] = Math.round((normal.x * 0.5 + 0.5) * 255);
      normalImage.data[index + 1] = Math.round((normal.y * 0.5 + 0.5) * 255);
      normalImage.data[index + 2] = Math.round((normal.z * 0.5 + 0.5) * 255);
      normalImage.data[index + 3] = 255;

      materialImage.data[index + 0] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 1] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 2] = Math.round(clamp01(0.5 + (grain - 0.5) * (biome.cloudlike ? 0.18 : 0.56) - slope * 0.10) * 255);
      materialImage.data[index + 3] = Math.round(clamp01(specular) * 255);
    }
  }

  normalCtx.putImageData(normalImage, 0, 0);
  materialCtx.putImageData(materialImage, 0, 0);

  return {
    normalCanvas,
    materialCanvas,
    normalTexture: configurePBRTexture(new THREE.CanvasTexture(normalCanvas)),
    materialTexture: configurePBRTexture(new THREE.CanvasTexture(materialCanvas)),
  };
}

function buildLeafballBarkTextures() {
  const size = LEAFBALL_BARK_TEX_SIZE;
  const barkNormalCanvas = makeCanvas(size);
  const barkMaterialCanvas = makeCanvas(size);
  const normalCtx = barkNormalCanvas.getContext("2d");
  const materialCtx = barkMaterialCanvas.getContext("2d");
  const normalImage = normalCtx.createImageData(size, size);
  const materialImage = materialCtx.createImageData(size, size);
  for (let py = 0; py < size; py++) {
    const v = py / (size - 1);
    for (let px = 0; px < size; px++) {
      const u = px / (size - 1);
      const fineBarkGrain =
        Math.sin(u * Math.PI * 92 + v * 17.0) * 0.18 +
        Math.sin(u * Math.PI * 137 - v * 23.0) * 0.10 +
        (hashNoise(px * 2, py * 3, state.currentSeed + 719) - 0.5) * 0.20;
      const barkRidge =
        Math.sin(u * Math.PI * 26 + Math.sin(v * Math.PI * 12) * 0.65) * 0.46 +
        Math.sin(u * Math.PI * 61 + v * 9.0) * 0.24 +
        fineBarkGrain;
      const ring = 0.5 + 0.5 * Math.sin(v * Math.PI * 14);
      const ridge = clamp01(barkRidge * 0.5 + 0.5);
      const nx = (ridge - 0.5) * 0.62;
      const ny = (ring - 0.5) * 0.12 + fineBarkGrain * 0.10;
      const nz = Math.sqrt(Math.max(0.05, 1 - nx * nx - ny * ny));
      const roughness = 0.74 + ridge * 0.17 + ring * 0.04;
      const specular = 0.08 + (1 - ridge) * 0.13;
      const index = (py * size + px) * 4;

      normalImage.data[index + 0] = Math.round((nx * 0.5 + 0.5) * 255);
      normalImage.data[index + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normalImage.data[index + 2] = Math.round(nz * 255);
      normalImage.data[index + 3] = 255;

      materialImage.data[index + 0] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 1] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 2] = Math.round(clamp01(0.5 + (ridge - 0.5) * 0.86 + fineBarkGrain * 0.25) * 255);
      materialImage.data[index + 3] = Math.round(clamp01(specular) * 255);
    }
  }
  normalCtx.putImageData(normalImage, 0, 0);
  materialCtx.putImageData(materialImage, 0, 0);
  return {
    normalTexture: configurePBRTexture(new THREE.CanvasTexture(barkNormalCanvas)),
    materialTexture: configurePBRTexture(new THREE.CanvasTexture(barkMaterialCanvas)),
  };
}

function buildLeafballLeafTextures() {
  const size = LEAFBALL_LEAF_TEX_SIZE;
  const leafNormalCanvas = makeCanvas(size);
  const leafMaterialCanvas = makeCanvas(size);
  const normalCtx = leafNormalCanvas.getContext("2d");
  const materialCtx = leafMaterialCanvas.getContext("2d");
  const normalImage = normalCtx.createImageData(size, size);
  const materialImage = materialCtx.createImageData(size, size);
  for (let py = 0; py < size; py++) {
    const v = py / (size - 1);
    for (let px = 0; px < size; px++) {
      const u = px / (size - 1);
      const side = u * 2 - 1;
      const edgeFalloff = Math.sin(Math.PI * v) * (1 - Math.abs(side) * 0.58);
      const leafVein = Math.max(0, 1 - Math.abs(side) * 16) * edgeFalloff;
      const ribEmboss = Math.max(0, Math.sin(v * Math.PI * 11)) * 0.28 * edgeFalloff;
      const secondaryVeins =
        Math.max(0, Math.sin((v * 10.5 + Math.abs(side) * 2.7) * Math.PI)) *
        Math.max(0, 1 - Math.abs(side) * 1.25) *
        edgeFalloff *
        0.18;
      const noise = hashNoise(px, py, state.currentSeed + 503) - 0.5;
      const veinLift = leafVein + secondaryVeins;
      const nx = -side * (0.14 + ribEmboss * 0.32 + secondaryVeins * 0.20) + noise * 0.030;
      const ny = leafVein * 0.34 + secondaryVeins * 0.22 - ribEmboss * 0.18;
      const nz = Math.sqrt(Math.max(0.08, 1 - nx * nx - ny * ny));
      const wax = leafVein * 0.30 + secondaryVeins * 0.20 + edgeFalloff * 0.13;
      const roughness = 0.62 + (1 - edgeFalloff) * 0.16 - veinLift * 0.12;
      const leafSpecular = 0.12 + wax;
      const index = (py * size + px) * 4;

      normalImage.data[index + 0] = Math.round((nx * 0.5 + 0.5) * 255);
      normalImage.data[index + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normalImage.data[index + 2] = Math.round(nz * 255);
      normalImage.data[index + 3] = 255;

      materialImage.data[index + 0] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 1] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 2] = Math.round(clamp01(0.38 + edgeFalloff * 0.20 + leafVein * 0.36 + secondaryVeins * 0.95) * 255);
      materialImage.data[index + 3] = Math.round(clamp01(leafSpecular) * 255);
    }
  }
  normalCtx.putImageData(normalImage, 0, 0);
  materialCtx.putImageData(materialImage, 0, 0);
  return {
    normalTexture: configurePBRTexture(new THREE.CanvasTexture(leafNormalCanvas)),
    materialTexture: configurePBRTexture(new THREE.CanvasTexture(leafMaterialCanvas)),
  };
}

function buildDeadTreeBarkTextures() {
  const size = DEAD_TREE_BARK_TEX_SIZE;
  const deadTreeNormalCanvas = makeCanvas(size);
  const deadTreeMaterialCanvas = makeCanvas(size);
  const normalCtx = deadTreeNormalCanvas.getContext("2d");
  const materialCtx = deadTreeMaterialCanvas.getContext("2d");
  const normalImage = normalCtx.createImageData(size, size);
  const materialImage = materialCtx.createImageData(size, size);
  const seed = state.currentSeed + 823;

  for (let py = 0; py < size; py++) {
    const v = py / (size - 1);
    for (let px = 0; px < size; px++) {
      const u = px / (size - 1);
      const twist = Math.sin(v * Math.PI * 5.0 + smoothHashNoise(u * 3.0, v * 2.6, seed) * 1.7) * 0.07;
      const warpedU = u + twist;
      const verticalSplit =
        Math.max(0, 1 - Math.abs(Math.sin((warpedU * 9.0 + v * 1.8) * Math.PI)) * 13) *
        (0.45 + smoothHashNoise(warpedU * 20.0, v * 7.0, seed + 19) * 0.55);
      const deadWoodCrack =
        Math.max(0, 1 - Math.abs(Math.sin((warpedU * 17.0 - v * 3.1) * Math.PI)) * 19) *
        Math.max(0, smoothHashNoise(warpedU * 8.0, v * 11.0, seed + 37) - 0.34);
      const charredRidge =
        Math.sin((warpedU * 39.0 + v * 10.0) * Math.PI) * 0.19 +
        Math.sin((warpedU * 83.0 - v * 21.0) * Math.PI) * 0.10;
      const silveryAshGrain = smoothHashNoise(warpedU * 54.0, v * 62.0, seed + 53);
      const dryPits = Math.max(0, 0.57 - silveryAshGrain) * 0.36;
      const splitDepth = verticalSplit + deadWoodCrack * 0.82;
      const nx = charredRidge * 0.42 - splitDepth * 0.52 + dryPits * 0.18;
      const ny = Math.sin(v * Math.PI * 23.0 + warpedU * 8.0) * 0.11 + deadWoodCrack * 0.22 - dryPits * 0.14;
      const nz = Math.sqrt(Math.max(0.07, 1 - nx * nx - ny * ny));
      const roughness = 0.88 + dryPits * 0.20 + splitDepth * 0.10;
      const specular = 0.05 + Math.max(0, charredRidge) * 0.11 + silveryAshGrain * 0.06 - splitDepth * 0.035;
      const index = (py * size + px) * 4;

      normalImage.data[index + 0] = Math.round((nx * 0.5 + 0.5) * 255);
      normalImage.data[index + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normalImage.data[index + 2] = Math.round(nz * 255);
      normalImage.data[index + 3] = 255;

      materialImage.data[index + 0] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 1] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 2] = Math.round(clamp01(0.5 + charredRidge * 0.76 + (silveryAshGrain - 0.5) * 0.24 - splitDepth * 0.52) * 255);
      materialImage.data[index + 3] = Math.round(clamp01(specular) * 255);
    }
  }

  normalCtx.putImageData(normalImage, 0, 0);
  materialCtx.putImageData(materialImage, 0, 0);
  return {
    normalTexture: configurePBRTexture(new THREE.CanvasTexture(deadTreeNormalCanvas)),
    materialTexture: configurePBRTexture(new THREE.CanvasTexture(deadTreeMaterialCanvas)),
  };
}

function buildFlyerNestTwigTextures() {
  const size = FLYER_NEST_TWIG_TEX_SIZE;
  const nestColorCanvas = makeCanvas(size);
  const nestNormalCanvas = makeCanvas(size);
  const nestMaterialCanvas = makeCanvas(size);
  const colorCtx = nestColorCanvas.getContext("2d");
  const normalCtx = nestNormalCanvas.getContext("2d");
  const materialCtx = nestMaterialCanvas.getContext("2d");
  const colorImage = colorCtx.createImageData(size, size);
  const normalImage = normalCtx.createImageData(size, size);
  const materialImage = materialCtx.createImageData(size, size);
  const seed = state.currentSeed + 1249;

  for (let py = 0; py < size; py++) {
    const v = py / (size - 1);
    for (let px = 0; px < size; px++) {
      const u = px / (size - 1);
      const warp = smoothHashNoise(u * 6.0, v * 9.0, seed) * 0.08;
      const ringFlow = v + smoothHashNoise(u * 4.5, v * 7.5, seed + 31) * 0.035;
      const bowlDx = u - 0.5;
      const bowlDy = v - 0.5;
      const bowlRadius = Math.sqrt(bowlDx * bowlDx + bowlDy * bowlDy);
      const bowlAngle = Math.atan2(bowlDy, bowlDx) / Math.PI;
      const bowlSwirl =
        Math.max(0, 1 - Math.abs(Math.sin((bowlAngle * 2.4 + bowlRadius * 18.0 + warp * 0.7) * Math.PI)) * 3.8) *
        (1 - smoothstep(0.44, 0.58, bowlRadius));
      const twigStrand =
        Math.max(0, 1 - Math.abs(Math.sin((v * 34.0 + u * 0.65 + warp) * Math.PI)) * 5.2) +
        Math.max(0, 1 - Math.abs(Math.sin((v * 52.0 - u * 1.0 - warp) * Math.PI)) * 7.5) * 0.45;
      const crossWeave =
        Math.max(0, 1 - Math.abs(Math.sin((ringFlow * 18.0 + u * 1.3 + warp * 0.5) * Math.PI)) * 5.0) * 0.38 +
        Math.max(0, 1 - Math.abs(Math.sin((ringFlow * 25.0 - u * 1.65 - warp) * Math.PI)) * 6.5) * 0.24;
      const barkFuzz = smoothHashNoise(u * 62.0, v * 54.0, seed + 17);
      const raised = clamp01(twigStrand * 0.72 + crossWeave * 0.30 + bowlSwirl * 0.34 + barkFuzz * 0.18);
      const lightTwigSwirl = clamp01(raised * 0.58 + twigStrand * 0.36 + bowlSwirl * 0.52 + barkFuzz * 0.10);
      const nx = (crossWeave - twigStrand) * 0.22 + (barkFuzz - 0.5) * 0.18;
      const ny = Math.sin((ringFlow * 31.0 + u * 3.0) * Math.PI) * 0.12 + (twigStrand - 0.3) * 0.22;
      const nz = Math.sqrt(Math.max(0.08, 1 - nx * nx - ny * ny));
      const roughness = 0.84 + raised * 0.13;
      const specular = 0.06 + (1 - raised) * 0.10 + barkFuzz * 0.05;
      const index = (py * size + px) * 4;

      const darkR = 74, darkG = 48, darkB = 29;
      const midR = 118, midG = 76, midB = 42;
      const lightR = 202, lightG = 152, lightB = 88;
      const baseMix = clamp01(0.34 + barkFuzz * 0.24);
      const brightMix = smoothstep(0.54, 1.0, lightTwigSwirl);
      const baseR = darkR + (midR - darkR) * baseMix;
      const baseG = darkG + (midG - darkG) * baseMix;
      const baseB = darkB + (midB - darkB) * baseMix;
      colorImage.data[index + 0] = Math.round(baseR + (lightR - baseR) * brightMix);
      colorImage.data[index + 1] = Math.round(baseG + (lightG - baseG) * brightMix);
      colorImage.data[index + 2] = Math.round(baseB + (lightB - baseB) * brightMix);
      colorImage.data[index + 3] = 255;

      normalImage.data[index + 0] = Math.round((nx * 0.5 + 0.5) * 255);
      normalImage.data[index + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normalImage.data[index + 2] = Math.round(nz * 255);
      normalImage.data[index + 3] = 255;

      materialImage.data[index + 0] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 1] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 2] = Math.round(clamp01(0.46 + raised * 0.25) * 255);
      materialImage.data[index + 3] = Math.round(clamp01(specular) * 255);
    }
  }

  colorCtx.putImageData(colorImage, 0, 0);
  normalCtx.putImageData(normalImage, 0, 0);
  materialCtx.putImageData(materialImage, 0, 0);
  return {
    colorTexture: configureColorTexture(new THREE.CanvasTexture(nestColorCanvas)),
    normalTexture: configurePBRTexture(new THREE.CanvasTexture(nestNormalCanvas)),
    materialTexture: configurePBRTexture(new THREE.CanvasTexture(nestMaterialCanvas)),
  };
}

function buildStoneTextures() {
  const size = STONE_PBR_TEX_SIZE;
  const stoneNormalCanvas = makeCanvas(size);
  const stoneMaterialCanvas = makeCanvas(size);
  const normalCtx = stoneNormalCanvas.getContext("2d");
  const materialCtx = stoneMaterialCanvas.getContext("2d");
  const normalImage = normalCtx.createImageData(size, size);
  const materialImage = materialCtx.createImageData(size, size);
  for (let py = 0; py < size; py++) {
    const v = py / (size - 1);
    for (let px = 0; px < size; px++) {
      const u = px / (size - 1);
      const cellNoise = smoothHashNoise(u * 6, v * 5, state.currentSeed + 947);
      const grain =
        Math.sin((u * 17.0 + v * 5.0) * Math.PI + cellNoise * 2.1) * 0.20 +
        Math.sin((u * 41.0 - v * 19.0) * Math.PI) * 0.10 +
        (hashNoise(px, py, state.currentSeed + 991) - 0.5) * 0.24;
      const stoneCrack =
        Math.max(0, 1 - Math.abs(Math.sin((u * 3.2 + v * 4.6 + cellNoise) * Math.PI)) * 11) *
        (0.45 + hashNoise(px * 2, py, state.currentSeed + 1009) * 0.55);
      const verticalScratch =
        Math.max(0, 1 - Math.abs(Math.sin((u * 34.0 + cellNoise * 0.35) * Math.PI)) * 15) *
        Math.max(0, 0.75 - hashNoise(px, Math.floor(py / 9), state.currentSeed + 1017)) *
        0.95;
      const hairlineScratch =
        Math.max(0, 1 - Math.abs(Math.sin((u * 71.0 - v * 9.0) * Math.PI)) * 24) *
        (0.28 + hashNoise(px * 5, py * 2, state.currentSeed + 1023) * 0.72);
      const pitted = Math.max(0, 0.62 - hashNoise(px * 3, py * 5, state.currentSeed + 1031)) * 0.34;
      const deepStoneCut = stoneCrack + verticalScratch * 0.72 + hairlineScratch * 0.36;
      const nx = grain * 0.36 - stoneCrack * 0.42 - verticalScratch * 0.34 + pitted * 0.12;
      const ny = grain * -0.24 + stoneCrack * 0.30 - hairlineScratch * 0.20 - pitted * 0.18;
      const nz = Math.sqrt(Math.max(0.08, 1 - nx * nx - ny * ny));
      const roughness = 0.82 + pitted * 0.30 + deepStoneCut * 0.12;
      const specular = 0.08 + Math.max(0, grain) * 0.08 - deepStoneCut * 0.04;
      const index = (py * size + px) * 4;

      normalImage.data[index + 0] = Math.round((nx * 0.5 + 0.5) * 255);
      normalImage.data[index + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normalImage.data[index + 2] = Math.round(nz * 255);
      normalImage.data[index + 3] = 255;

      materialImage.data[index + 0] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 1] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 2] = Math.round(clamp01(0.53 + (cellNoise - 0.5) * 0.43 + grain * 0.32 - deepStoneCut * 0.50 - pitted * 0.42) * 255);
      materialImage.data[index + 3] = Math.round(clamp01(specular) * 255);
    }
  }
  normalCtx.putImageData(normalImage, 0, 0);
  materialCtx.putImageData(materialImage, 0, 0);
  return {
    normalTexture: configurePBRTexture(new THREE.CanvasTexture(stoneNormalCanvas)),
    materialTexture: configurePBRTexture(new THREE.CanvasTexture(stoneMaterialCanvas)),
  };
}

function rockDetailHeight(u, v, seed) {
  const warpA = smoothHashNoise(u * 3.4, v * 3.1, seed + 1421) - 0.5;
  const warpB = smoothHashNoise(u * 4.7, v * 4.2, seed + 1453) - 0.5;
  const wu = u + warpA * 0.08;
  const wv = v + warpB * 0.08;
  const broadMottle = smoothHashNoise(wu * 5.8, wv * 5.1, seed + 1481);
  const fineMottle = smoothHashNoise(wu * 17.0, wv * 15.0, seed + 1499);
  const poreNoise = smoothHashNoise(wu * 36.0, wv * 34.0, seed + 1511);
  const crackField = smoothHashNoise(wu * 4.6 + fineMottle * 0.52, wv * 4.1 - broadMottle * 0.45, seed + 1531);
  const crackMask = smoothHashNoise(wu * 8.3, wv * 7.7, seed + 1543);
  const irregularCracks = Math.max(0, 1 - Math.abs(crackField - 0.52) * 25) * Math.max(0, crackMask - 0.47);
  const pittedGrain = Math.max(0, 0.60 - poreNoise) * 0.58;
  const baseHeight = (broadMottle - 0.5) * 0.36 + (fineMottle - 0.5) * 0.18;
  return (baseHeight - pittedGrain - irregularCracks * 0.72) * PLAIN_ROCK_DETAIL_BOOST;
}

function buildPlainRockTextures() {
  const size = PLAIN_ROCK_PBR_TEX_SIZE;
  const rockNormalCanvas = makeCanvas(size);
  const rockMaterialCanvas = makeCanvas(size);
  const normalCtx = rockNormalCanvas.getContext("2d");
  const materialCtx = rockMaterialCanvas.getContext("2d");
  const normalImage = normalCtx.createImageData(size, size);
  const materialImage = materialCtx.createImageData(size, size);
  const seed = state.currentSeed + 1409;

  for (let py = 0; py < size; py++) {
    const v = py / (size - 1);
    for (let px = 0; px < size; px++) {
      const u = px / (size - 1);
      const step = 1 / size;
      const hL = rockDetailHeight(Math.max(0, u - step), v, seed);
      const hR = rockDetailHeight(Math.min(1, u + step), v, seed);
      const hD = rockDetailHeight(u, Math.max(0, v - step), seed);
      const hU = rockDetailHeight(u, Math.min(1, v + step), seed);
      const h = rockDetailHeight(u, v, seed);
      const pore = Math.max(0, -h);
      const nx = (hL - hR) * 1.04;
      const ny = (hD - hU) * 1.04;
      const nz = Math.sqrt(Math.max(0.12, 1 - nx * nx - ny * ny));
      const grain = smoothHashNoise(u * 19.0, v * 17.0, seed + 61);
      const roughness = 0.80 + pore * 0.22 + grain * 0.08;
      const specular = 0.06 + Math.max(0, h) * 0.10 + (1 - grain) * 0.04;
      const index = (py * size + px) * 4;

      normalImage.data[index + 0] = Math.round((nx * 0.5 + 0.5) * 255);
      normalImage.data[index + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normalImage.data[index + 2] = Math.round(nz * 255);
      normalImage.data[index + 3] = 255;

      materialImage.data[index + 0] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 1] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 2] = Math.round(clamp01(0.57 + h * 0.95 + (grain - 0.5) * 0.18) * 255);
      materialImage.data[index + 3] = Math.round(clamp01(specular) * 255);
    }
  }
  normalCtx.putImageData(normalImage, 0, 0);
  materialCtx.putImageData(materialImage, 0, 0);
  return {
    normalTexture: configurePBRTexture(new THREE.CanvasTexture(rockNormalCanvas)),
    materialTexture: configurePBRTexture(new THREE.CanvasTexture(rockMaterialCanvas)),
  };
}

function mushroomCapHeight(u, v, seed) {
  const dx = u - 0.5;
  const dy = v - 0.5;
  const radius = Math.sqrt(dx * dx + dy * dy) * 2;
  const angle = Math.atan2(dy, dx);
  const capBody = clamp01(1 - radius);
  const rimBand = clamp01((radius - 0.58) * 2.7) * capBody;
  const softCapMottle =
    (smoothHashNoise(u * 5.5, v * 5.5, seed + 17) - 0.5) * 0.42 +
    (smoothHashNoise(u * 11.0, v * 10.5, seed + 23) - 0.5) * 0.24;
  const capRidges =
    Math.max(0, softCapMottle + 0.24) * capBody * 0.46 +
    Math.max(0, Math.sin(radius * 18.0 + softCapMottle * 2.4)) * rimBand * 0.22;
  const rimLobes = Math.max(0, Math.sin(angle * 9 + smoothHashNoise(u * 4.0, v * 4.0, seed + 29) * 2.8)) * rimBand;
  const capFreckles = Math.max(0, 0.62 - smoothHashNoise(u * 42.0, v * 39.0, seed + 43)) * capBody;
  const gillPleats = Math.max(0, Math.sin(radius * 32.0 + softCapMottle * 3.0)) * rimBand * 0.42;
  const poreDimples = Math.max(0, 0.56 - smoothHashNoise(u * 28.0, v * 31.0, seed + 61)) * capBody;
  return (
    capRidges * 0.17 +
    rimLobes * 0.15 +
    capFreckles * 0.070 +
    gillPleats * 0.11 -
    poreDimples * 0.10
  ) * MUSHROOM_CAP_DETAIL_BOOST;
}

function buildMushroomCapTextures() {
  const size = MUSHROOM_CAP_TEX_SIZE;
  const capColorCanvas = makeCanvas(size);
  const capNormalCanvas = makeCanvas(size);
  const capMaterialCanvas = makeCanvas(size);
  const colorCtx = capColorCanvas.getContext("2d");
  const normalCtx = capNormalCanvas.getContext("2d");
  const materialCtx = capMaterialCanvas.getContext("2d");
  const colorImage = colorCtx.createImageData(size, size);
  const normalImage = normalCtx.createImageData(size, size);
  const materialImage = materialCtx.createImageData(size, size);
  const seed = state.currentSeed + 1139;
  for (let py = 0; py < size; py++) {
    const v = py / (size - 1);
    for (let px = 0; px < size; px++) {
      const u = px / (size - 1);
      const dx = u - 0.5;
      const dy = v - 0.5;
      const radius = Math.sqrt(dx * dx + dy * dy) * 2;
      const angle = Math.atan2(dy, dx);
      const capBody = clamp01(1 - radius);
      const rimBand = clamp01((radius - 0.58) * 2.7) * capBody;
      const step = 1 / size;
      const hL = mushroomCapHeight(Math.max(0, u - step), v, seed);
      const hR = mushroomCapHeight(Math.min(1, u + step), v, seed);
      const hD = mushroomCapHeight(u, Math.max(0, v - step), seed);
      const hU = mushroomCapHeight(u, Math.min(1, v + step), seed);
      const h = mushroomCapHeight(u, v, seed);
      const softCapMottle =
        (smoothHashNoise(u * 5.5, v * 5.5, seed + 17) - 0.5) * 0.42 +
        (smoothHashNoise(u * 11.0, v * 10.5, seed + 23) - 0.5) * 0.24;
      const capRidges =
        Math.max(0, softCapMottle + 0.24) * capBody * 0.46 +
        Math.max(0, Math.sin(radius * 18.0 + softCapMottle * 2.4)) * rimBand * 0.22;
      const capFreckles = Math.max(0, 0.62 - smoothHashNoise(u * 42.0, v * 39.0, seed + 43)) * capBody;
      const dampSpeckle = smoothHashNoise(u * 86.0, v * 79.0, seed + 79) * capBody;
      const pores = Math.max(0, 0.56 - smoothHashNoise(u * 28.0, v * 31.0, seed + 61)) * capBody;
      const nx = (hL - hR) * 1.18 + Math.cos(angle) * (rimBand * 0.050 + pores * 0.040);
      const ny = (hD - hU) * 1.18 + Math.sin(angle) * (rimBand * 0.050 + pores * 0.040);
      const nz = Math.sqrt(Math.max(0.12, 1 - nx * nx - ny * ny));
      const roughness = 0.54 + pores * 0.24 + capFreckles * 0.18 + radius * 0.08 - Math.max(0, h) * 0.10;
      const specular = 0.14 + dampSpeckle * 0.24 + capRidges * 0.11 + rimBand * 0.07;
      const index = (py * size + px) * 4;

      normalImage.data[index + 0] = Math.round((nx * 0.5 + 0.5) * 255);
      normalImage.data[index + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normalImage.data[index + 2] = Math.round(nz * 255);
      normalImage.data[index + 3] = 255;

      const radialStain = clamp01(0.92 + softCapMottle * 0.10 + capFreckles * 0.07 - pores * 0.07);
      const rimShade = 1 - rimBand * 0.06;
      const colorDetail = clamp01(radialStain * rimShade);
      colorImage.data[index + 0] = Math.round(colorDetail * 255);
      colorImage.data[index + 1] = Math.round((0.88 + colorDetail * 0.12) * 255);
      colorImage.data[index + 2] = Math.round((0.90 + colorDetail * 0.10) * 255);
      colorImage.data[index + 3] = 255;

      materialImage.data[index + 0] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 1] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 2] = Math.round(clamp01(0.5 + softCapMottle * 0.48 + capFreckles * 0.52 - pores * 0.42) * 255);
      materialImage.data[index + 3] = Math.round(clamp01(specular) * 255);
    }
  }
  colorCtx.putImageData(colorImage, 0, 0);
  normalCtx.putImageData(normalImage, 0, 0);
  materialCtx.putImageData(materialImage, 0, 0);
  return {
    colorTexture: configureColorTexture(new THREE.CanvasTexture(capColorCanvas)),
    normalTexture: configurePBRTexture(new THREE.CanvasTexture(capNormalCanvas)),
    materialTexture: configurePBRTexture(new THREE.CanvasTexture(capMaterialCanvas)),
  };
}

function buildMushroomUndersideTextures() {
  const size = MUSHROOM_UNDERSIDE_TEX_SIZE;
  const undersideColorCanvas = makeCanvas(size);
  const normalCanvas = makeCanvas(size);
  const materialCanvas = makeCanvas(size);
  const colorCtx = undersideColorCanvas.getContext("2d");
  const normalCtx = normalCanvas.getContext("2d");
  const materialCtx = materialCanvas.getContext("2d");
  const colorImage = colorCtx.createImageData(size, size);
  const normalImage = normalCtx.createImageData(size, size);
  const materialImage = materialCtx.createImageData(size, size);
  const seed = state.currentSeed + 1277;

  for (let py = 0; py < size; py++) {
    const v = py / (size - 1);
    for (let px = 0; px < size; px++) {
      const u = px / (size - 1);
      const dx = u - 0.5;
      const dy = v - 0.5;
      const radius = Math.sqrt(dx * dx + dy * dy) * 2;
      const angle = Math.atan2(dy, dx);
      const capBody = clamp01(1 - radius);
      const radialDistance = Math.sqrt(dx * dx + dy * dy);
      const gillPhase = (angle / (Math.PI * 2)) * UNDERSIDE_GILL_BANDS + radius * 0.12;
      const gillCycleDistance = Math.abs(gillPhase - Math.round(gillPhase));
      const gillLineDistance = gillCycleDistance * (Math.PI * 2 / UNDERSIDE_GILL_BANDS) * radialDistance;
      const thinGillLines =
        (1 - smoothstep(UNDERSIDE_GILL_LINE_WIDTH, UNDERSIDE_GILL_LINE_WIDTH * 2.35, gillLineDistance)) *
        smoothstep(0.16, 0.28, radius) *
        capBody;
      const undersideGills = thinGillLines;
      const fineGillStriation =
        (1 - smoothstep(UNDERSIDE_GILL_LINE_WIDTH * 0.45, UNDERSIDE_GILL_LINE_WIDTH * 1.65, gillLineDistance)) *
        smoothstep(0.24, 0.38, radius) *
        capBody *
        0.24;
      const pore = Math.max(0, 0.58 - smoothHashNoise(u * 32.0, v * 31.0, seed)) * capBody;
      const groove = (undersideGills + fineGillStriation) * UNDERSIDE_GILL_CONTRAST;
      const nx = Math.cos(angle) * (groove * 0.42 + pore * 0.040);
      const ny = Math.sin(angle) * (groove * 0.42 + pore * 0.040);
      const nz = Math.sqrt(Math.max(0.10, 1 - nx * nx - ny * ny));
      const roughness = 0.78 + clamp01(groove) * 0.18 + pore * 0.08;
      const specular = 0.05 + (1 - clamp01(groove)) * 0.05;
      const index = (py * size + px) * 4;

      normalImage.data[index + 0] = Math.round((nx * 0.5 + 0.5) * 255);
      normalImage.data[index + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normalImage.data[index + 2] = Math.round(nz * 255);
      normalImage.data[index + 3] = 255;

      const gillInk = clamp01(undersideGills * 0.86 + fineGillStriation * 0.36 + pore * 0.06);
      const gillHighlight = clamp01((1 - thinGillLines) * capBody * 0.08);
      colorImage.data[index + 0] = Math.round(clamp01(0.98 - gillInk * 0.22 + gillHighlight) * 255);
      colorImage.data[index + 1] = Math.round(clamp01(0.89 - gillInk * 0.30 + gillHighlight * 0.55) * 255);
      colorImage.data[index + 2] = Math.round(clamp01(0.72 - gillInk * 0.26 + gillHighlight * 0.42) * 255);
      colorImage.data[index + 3] = 255;

      materialImage.data[index + 0] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 1] = Math.round(clamp01(roughness) * 255);
      materialImage.data[index + 2] = Math.round(clamp01(0.5 - gillInk * 0.14) * 255);
      materialImage.data[index + 3] = Math.round(clamp01(specular) * 255);
    }
  }

  colorCtx.putImageData(colorImage, 0, 0);
  normalCtx.putImageData(normalImage, 0, 0);
  materialCtx.putImageData(materialImage, 0, 0);
  return {
    colorTexture: configureColorTexture(new THREE.CanvasTexture(undersideColorCanvas)),
    normalTexture: configurePBRTexture(new THREE.CanvasTexture(normalCanvas)),
    materialTexture: configurePBRTexture(new THREE.CanvasTexture(materialCanvas)),
  };
}

// Roughness (G), relief tint (B) and specular intensity (A) share one UV and sample.
const packedPhysicalLighting = replaceOrWarn(
  THREE.ShaderChunk.lights_physical_fragment,
  "texture2D( specularIntensityMap, vSpecularIntensityMapUv ).a",
  "texelRoughness.a",
  "pbr.packedSpecular"
);

function applyDetailMaps(material, normalTexture, materialTexture, colorTexture = null) {
  if (colorTexture) material.map = colorTexture;
  material.normalMap = normalTexture;
  material.roughnessMap = materialTexture;
  material.specularIntensityMap = materialTexture;
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    prev(shader);
    shader.fragmentShader = replaceOrWarn(
      shader.fragmentShader,
      "#include <lights_physical_fragment>",
      `diffuseColor.rgb *= 1.0 + (texelRoughness.b - 0.5) * vec3(0.50, 0.43, 0.35);
      ${packedPhysicalLighting}`,
      "pbr.packedLighting"
    );
  };
  material.userData.pbrDetailTextures = [normalTexture, materialTexture, colorTexture].filter(Boolean);
  return material;
}

function addProceduralMushroomGillTint(material) {
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    if (prev) prev(shader);
    shader.fragmentShader = replaceOrWarn(
      shader.fragmentShader,
      "#include <map_fragment>",
      `#include <map_fragment>
      #ifdef USE_MAP
        {
          vec2 gillUv = vMapUv - vec2(0.5);
          float gillRadius = clamp(length(gillUv) * 2.0, 0.0, 1.0);
          float gillBody = smoothstep(0.16, 0.28, gillRadius) * (1.0 - smoothstep(0.95, 1.0, gillRadius));
          float gillAngle = atan(gillUv.y, gillUv.x);
          float gillPhase = gillAngle / 6.2831853 * 38.0 + gillRadius * 0.12;
          float gillCycleDistance = abs(fract(gillPhase + 0.5) - 0.5);
          float gillLineDistance = gillCycleDistance * (6.2831853 / 38.0) * length(gillUv);
          float gillMask = (1.0 - smoothstep(0.014, 0.032, gillLineDistance)) * gillBody;
          float gillCore = (1.0 - smoothstep(0.004, 0.012, gillLineDistance)) * gillBody;
          vec3 warmGillHighlight = vec3(1.04, 0.95, 0.78);
          vec3 warmGillValley = vec3(0.38, 0.26, 0.15);
          diffuseColor.rgb = mix(diffuseColor.rgb * warmGillHighlight, warmGillValley, gillMask * 0.82 + gillCore * 0.30);
        }
      #endif`,
      "pbr.mushroomGillTint.map_fragment"
    );
  };
  material.customProgramCacheKey = () => "small-world-procedural-mushroom-gills-v2";
  return material;
}

// Every makeXPBRMaterial() below wants the same fallback: plain
// MeshStandardMaterial under LOWFX or when the user has disabled PBR detail
// textures, otherwise build the MeshPhysicalMaterial + detail-map variant.
function pbrMaterialOr(fallbackParams, buildPhysical) {
  if (LOWFX || state.userSettings.pbrDetails === false) {
    return new THREE.MeshStandardMaterial(fallbackParams);
  }
  return buildPhysical();
}

function baseTerrainMaterialParams(biome) {
  const cloudlike = !!biome.cloudlike;
  return {
    vertexColors: true,
    flatShading: !cloudlike,
    roughness: cloudlike ? 0.82 : 0.96,
    metalness: 0,
    emissive: cloudlike ? new THREE.Color(biome.fog).lerp(new THREE.Color(0xffffff), 0.35) : 0x000000,
    emissiveIntensity: cloudlike ? 0.08 : 0,
  };
}

/**
 * Build the terrain material, painting a fresh normal/roughness-specular
 * texture pair from `heightFn` (not cached — terrain is per-world). Falls
 * back to a plain `MeshStandardMaterial` under LOWFX or when
 * `userSettings.pbrDetails` is false.
 * @param {object} biome - biome config (`cloudlike` softens normal strength and material response).
 * @param {(x: number, z: number) => number} heightFn - terrain height sampler used to derive slope/normals.
 * @returns {THREE.MeshPhysicalMaterial|THREE.MeshStandardMaterial}
 */
export function makeTerrainPBRMaterial(biome, heightFn) {
  const baseParams = baseTerrainMaterialParams(biome);
  return pbrMaterialOr(baseParams, () => {
    const material = new THREE.MeshPhysicalMaterial({
      ...baseParams,
      reflectivity: biome.cloudlike ? 0.14 : 0.28,
      specularIntensity: biome.cloudlike ? 0.18 : 0.42,
      specularColor: new THREE.Color(biome.sun).lerp(new THREE.Color(0xffffff), 0.55),
    });
    const { normalTexture, materialTexture } = buildTerrainPBRTextures(biome, heightFn);
    material.normalMapType = THREE.ObjectSpaceNormalMap;
    return applyDetailMaps(material, normalTexture, materialTexture);
  });
}

/**
 * Build the leafball-tree trunk/bark material using the cached
 * "leafball-bark" detail-texture family. Falls back to plain
 * `MeshStandardMaterial` under LOWFX or when `userSettings.pbrDetails` is false.
 * @param {object} params - base `MeshStandardMaterial`-style params (color, roughness, etc.).
 * @returns {THREE.MeshPhysicalMaterial|THREE.MeshStandardMaterial}
 */
export function makeLeafballTreeTrunkPBRMaterial(params) {
  return pbrMaterialOr(params, () => {
    const material = new THREE.MeshPhysicalMaterial({
      ...params,
      reflectivity: 0.20,
      specularIntensity: 0.46,
      specularColor: new THREE.Color(params.color).lerp(new THREE.Color(0xffffff), 0.38),
    });
    const { normalTexture, materialTexture } = cachedDetailTextures("leafball-bark", buildLeafballBarkTextures);
    material.normalScale.set(0.90, 0.90);
    return applyDetailMaps(material, normalTexture, materialTexture);
  });
}

/**
 * Build the leafball-tree foliage material using the cached
 * "leafball-leaf" detail-texture family. Falls back to plain
 * `MeshStandardMaterial` under LOWFX or when `userSettings.pbrDetails` is false.
 * @param {object} params - base `MeshStandardMaterial`-style params (color, roughness, etc.).
 * @returns {THREE.MeshPhysicalMaterial|THREE.MeshStandardMaterial}
 */
export function makeLeafballTreeLeafPBRMaterial(params) {
  return pbrMaterialOr(params, () => {
    const material = new THREE.MeshPhysicalMaterial({
      ...params,
      reflectivity: 0.22,
      specularIntensity: 0.58,
      specularColor: new THREE.Color(params.color).lerp(new THREE.Color(0xffffff), 0.38),
    });
    const { normalTexture, materialTexture } = cachedDetailTextures("leafball-leaf", buildLeafballLeafTextures);
    material.normalScale.set(0.72, 0.72);
    return applyDetailMaps(material, normalTexture, materialTexture);
  });
}

/**
 * Build the dead-tree bark material using the cached "deadtree-bark"
 * detail-texture family. Falls back to plain `MeshStandardMaterial` under
 * LOWFX or when `userSettings.pbrDetails` is false.
 * @param {object} params - base `MeshStandardMaterial`-style params (color, roughness, etc.).
 * @returns {THREE.MeshPhysicalMaterial|THREE.MeshStandardMaterial}
 */
export function makeDeadTreePBRMaterial(params) {
  return pbrMaterialOr(params, () => {
    const material = new THREE.MeshPhysicalMaterial({
      ...params,
      reflectivity: 0.16,
      specularIntensity: 0.34,
      specularColor: new THREE.Color(params.color).lerp(new THREE.Color(0xd8d2c7), 0.34),
    });
    const { normalTexture, materialTexture } = cachedDetailTextures("deadtree-bark", buildDeadTreeBarkTextures);
    material.normalScale.set(1.18, 1.18);
    return applyDetailMaps(material, normalTexture, materialTexture);
  });
}

/**
 * Build the flyer-nest twig material using the cached "flyer-nest-twigs"
 * detail-texture family, including its color map. Falls back to plain
 * `MeshStandardMaterial` under LOWFX or when `userSettings.pbrDetails` is false.
 * @param {object} params - base `MeshStandardMaterial`-style params (color, roughness, etc.).
 * @returns {THREE.MeshPhysicalMaterial|THREE.MeshStandardMaterial}
 */
export function makeFlyerNestPBRMaterial(params) {
  return pbrMaterialOr(params, () => {
    const material = new THREE.MeshPhysicalMaterial({
      ...params,
      reflectivity: 0.14,
      specularIntensity: 0.28,
      specularColor: new THREE.Color(params.color).lerp(new THREE.Color(0xe6d4b0), 0.30),
    });
    const { colorTexture, normalTexture, materialTexture } = cachedDetailTextures("flyer-nest-twigs", buildFlyerNestTwigTextures);
    material.color.set(0xffffff);
    material.normalScale.set(1.05, 1.05);
    return applyDetailMaps(material, normalTexture, materialTexture, colorTexture);
  });
}

/**
 * Build the stone material (pillars/limestone/archstone) using the cached
 * "stone" detail-texture family. Falls back to plain `MeshStandardMaterial`
 * under LOWFX or when `userSettings.pbrDetails` is false.
 * @param {object} params - base `MeshStandardMaterial`-style params (color, roughness, etc.).
 * @returns {THREE.MeshPhysicalMaterial|THREE.MeshStandardMaterial}
 */
export function makeStonePBRMaterial(params) {
  return pbrMaterialOr(params, () => {
    const material = new THREE.MeshPhysicalMaterial({
      ...params,
      reflectivity: 0.14,
      specularIntensity: 0.30,
      specularColor: new THREE.Color(params.color).lerp(new THREE.Color(0xffffff), 0.20),
    });
    const { normalTexture, materialTexture } = cachedDetailTextures("stone", buildStoneTextures);
    material.normalScale.set(0.74, 0.74);
    return applyDetailMaps(material, normalTexture, materialTexture);
  });
}

/**
 * Build the plain-rock material using the cached "plain-rock"
 * detail-texture family. Falls back to plain `MeshStandardMaterial` under
 * LOWFX or when `userSettings.pbrDetails` is false.
 * @param {object} params - base `MeshStandardMaterial`-style params (color, roughness, etc.).
 * @returns {THREE.MeshPhysicalMaterial|THREE.MeshStandardMaterial}
 */
export function makePlainRockPBRMaterial(params) {
  return pbrMaterialOr(params, () => {
    const material = new THREE.MeshPhysicalMaterial({
      ...params,
      reflectivity: 0.12,
      specularIntensity: 0.34,
      specularColor: new THREE.Color(params.color).lerp(new THREE.Color(0xffffff), 0.18),
    });
    const { normalTexture, materialTexture } = cachedDetailTextures("plain-rock", buildPlainRockTextures);
    material.normalScale.set(PLAIN_ROCK_NORMAL_SCALE, PLAIN_ROCK_NORMAL_SCALE);
    return applyDetailMaps(material, normalTexture, materialTexture);
  });
}

/**
 * Build the mushroom-cap material using the cached "mushroom-cap"
 * detail-texture family, including its color map. Falls back to plain
 * `MeshStandardMaterial` under LOWFX or when `userSettings.pbrDetails` is false.
 * @param {object} params - base `MeshStandardMaterial`-style params (color, roughness, etc.).
 * @returns {THREE.MeshPhysicalMaterial|THREE.MeshStandardMaterial}
 */
export function makeMushroomCapPBRMaterial(params) {
  return pbrMaterialOr(params, () => {
    const material = new THREE.MeshPhysicalMaterial({
      ...params,
      reflectivity: 0.30,
      specularIntensity: 0.70,
      specularColor: new THREE.Color(params.color).lerp(new THREE.Color(0xffffff), 0.36),
    });
    const { colorTexture, normalTexture, materialTexture } = cachedDetailTextures("mushroom-cap", buildMushroomCapTextures);
    material.normalScale.set(1.22, 1.22);
    return applyDetailMaps(material, normalTexture, materialTexture, colorTexture);
  });
}

/**
 * Build the mushroom-underside material using the cached
 * "mushroom-underside" detail-texture family (gill color map wired as both
 * the base map and the emissive map, plus a procedural gill-tint shader
 * patch). Falls back to plain `MeshStandardMaterial` under LOWFX or when
 * `userSettings.pbrDetails` is false.
 * @param {object} [params] - overrides for `color`/`roughness`/`emissive` (defaults are cream/off-white gill tones).
 * @returns {THREE.MeshPhysicalMaterial|THREE.MeshStandardMaterial}
 */
export function makeMushroomUndersideMaterial(params = {}) {
  const baseParams = {
    color: params.color ?? "#f1e8d8",
    roughness: params.roughness ?? 0.94,
    side: THREE.FrontSide,
    emissive: params.emissive ?? "#e8d7b9",
    emissiveIntensity: 0.24,
  };
  return pbrMaterialOr(baseParams, () => {
    const material = new THREE.MeshPhysicalMaterial({
      ...baseParams,
      reflectivity: 0.08,
      specularIntensity: 0.16,
      specularColor: new THREE.Color(baseParams.color).lerp(new THREE.Color(0xffffff), 0.16),
    });
    const { colorTexture, normalTexture, materialTexture } = cachedDetailTextures(
      "mushroom-underside",
      buildMushroomUndersideTextures
    );
    material.normalScale.set(1.72, 1.72);
    material.emissiveMap = colorTexture;
    addProceduralMushroomGillTint(material);
    return applyDetailMaps(material, normalTexture, materialTexture, colorTexture);
  });
}
