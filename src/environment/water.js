import * as THREE from "three";
import { state } from "../state.js";
import { replaceOrWarn } from "../util.js";
import { applyTerrainClip, clipCenter, trimIslandGrid } from "../terrain.js";
import { WATER_SURFACE_Y } from "../world-constants.js";

// ─────────────────────────────────────────────────────────────────────────────
// Water plane — translucent disk for water-adjacent biomes (marsh, ...).
// Animated in `animate()` via a small per-vertex sin displacement.
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Build the translucent water plane used by water-adjacent biomes. Patches
 * `MeshPhysicalMaterial.onBeforeCompile` to add procedural surface turbulence
 * (bump-mapped normal perturbation + roughness variation, both driven by
 * `stepWater`'s `uWaterTurbulenceTime`) and, once `state.waterReflection` is
 * set by `world.js`, a Fresnel-mixed sky reflection sampled from its render
 * target (`uReflMix` stays 0 — and the mix branch is skipped — until that happens).
 * @param {object} biome - biome config; uses `water` or `fog` for the base color.
 * @returns {THREE.Mesh} the water mesh, positioned at `WATER_SURFACE_Y`.
 */
export function makeWaterPlane(biome) {
  const segs = 48;
  const size = state.ISLAND_SIZE * 1.05;
  const geo = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);
  const center = clipCenter();
  trimIslandGrid(geo, center);
  const base = new THREE.Color(biome.water || biome.fog);
  const mat = new THREE.MeshPhysicalMaterial({
    color: base,
    transparent: true,
    opacity: 0.55,
    roughness: 0.24,
    metalness: 0.0,
    specularIntensity: 0.62,
    clearcoat: 0.32,
    clearcoatRoughness: 0.18,
    // Transparent water should tint underwater glows, not depth-occlude them
    // out of the shared bloom/depth pre-pass.
    depthWrite: false,
  });

  // Reflection patch — only kicks in if state.waterReflection is set later
  // by world.js. Until then, uReflTex stays null and uReflMix is 0 so the
  // mix branch is skipped entirely.
  const reflUniforms = {
    uReflTex: { value: null },
    uReflMix: { value: 0.0 },
  };
  const waterTurbulenceUniforms = {
    uWaterTurbulenceTime: { value: 0 },
    uWaterTurbulenceStrength: { value: 1.0 },
  };
  mat.userData.reflectionUniforms = reflUniforms;
  mat.userData.waterTurbulenceUniforms = waterTurbulenceUniforms;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader) => {
    if (prev) prev(shader);
    shader.uniforms.uReflTex = reflUniforms.uReflTex;
    shader.uniforms.uReflMix = reflUniforms.uReflMix;
    shader.uniforms.uWaterTurbulenceTime = waterTurbulenceUniforms.uWaterTurbulenceTime;
    shader.uniforms.uWaterTurbulenceStrength = waterTurbulenceUniforms.uWaterTurbulenceStrength;
    let vs = replaceOrWarn(
      shader.vertexShader,
      "#include <common>",
      `#include <common>
         uniform float uWaterTurbulenceTime;
         varying vec3 vWaterWorldPosition;
         varying vec3 vWaterProjection;`,
      "water.vertex.common"
    );
    vs = replaceOrWarn(
      vs,
      "#include <begin_vertex>",
      `#include <begin_vertex>
         transformed.y += 0.05 * sin(uWaterTurbulenceTime * 0.9 + dot(position.xz, vec2(0.5, 0.4)))
                        + 0.03 * sin(uWaterTurbulenceTime * 1.4 + dot(position.xz, vec2(0.3, -0.6)));`,
      "water.vertex.begin"
    );
    shader.vertexShader = replaceOrWarn(
      vs,
      "#include <worldpos_vertex>",
      `#include <worldpos_vertex>
         vWaterProjection = gl_Position.xyw;
         vWaterWorldPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      "water.vertex.worldpos"
    );
    let fs = replaceOrWarn(
      shader.fragmentShader,
      "#include <common>",
      `#include <common>
         varying vec3 vWaterWorldPosition;
         varying vec3 vWaterProjection;
         uniform sampler2D uReflTex;
         uniform float uReflMix;
         uniform float uWaterTurbulenceTime;
         uniform float uWaterTurbulenceStrength;
         vec2 waterTurbulenceSlope(vec2 p) {
           // Analytic gradients of two crossing swells and a finer capillary wave.
           vec2 a = vec2(1.116, 0.486);
           vec2 b = vec2(-0.702, 1.332);
           vec2 c = vec2(2.83, -1.77);
           vec3 slope = cos(vec3(dot(p, a), dot(p, b), dot(p, c))
                          + uWaterTurbulenceTime * vec3(0.62, -0.48, 1.12));
           return a * (0.48 * slope.x) + b * (0.34 * slope.y) + c * (0.075 * slope.z);
         }`,
      "water.fragment.common"
    );
    fs = replaceOrWarn(
      fs,
      "#include <normal_fragment_begin>",
      `#include <normal_fragment_begin>
         vec3 waterWorldNormal = inverseTransformDirection(normal, viewMatrix);
         waterWorldNormal = normalize(waterWorldNormal + vec3(-waterSlope.x, 0.0, -waterSlope.y) * 0.18 * uWaterTurbulenceStrength);
         normal = transformDirection(waterWorldNormal, viewMatrix);`,
      "water.fragment.normal_fragment_begin"
    );
    fs = replaceOrWarn(
      fs,
      "#include <roughnessmap_fragment>",
      `#include <roughnessmap_fragment>
         vec2 waterSlope = waterTurbulenceSlope(vWaterWorldPosition.xz);
         float waterRoughnessNoise = 0.7 - 0.45 * dot(waterSlope, waterSlope);
         roughnessFactor = clamp(roughnessFactor + waterRoughnessNoise * 0.14 * uWaterTurbulenceStrength, 0.08, 0.62);`,
      "water.fragment.roughnessmap_fragment"
    );
    fs = replaceOrWarn(
      fs,
      "#include <opaque_fragment>",
      `#include <opaque_fragment>
         if (uReflMix > 0.001) {
           // Divide after clipping and perspective interpolation, independent of device pixel ratio.
           vec2 ruv = 0.5 + 0.5 * vWaterProjection.xy / vWaterProjection.z;
           ruv += (normal.xy - normalize(vNormal).xy) * 0.055;
           vec3 refl = texture2D(uReflTex, ruv).rgb;
           float grazing = 1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
           gl_FragColor.rgb = mix(gl_FragColor.rgb, refl, uReflMix * (0.4 + 0.6 * grazing * grazing));
         }`,
      "water.fragment.opaque_fragment"
    );
    shader.fragmentShader = fs;
  };
  applyTerrainClip(mat, center);

  const mesh = new THREE.Mesh(geo, mat);
  // sit a touch below sea level so the underside cone meets the water
  mesh.position.y = WATER_SURFACE_Y;
  mesh.receiveShadow = true;
  mesh.userData.inspect = { category: "flora", variant: "water" };
  return mesh;
}

/**
 * Advance the shared wave displacement and turbulence clock.
 * @param {THREE.Mesh|null} water - a mesh returned by `makeWaterPlane`.
 * @param {number} dt - elapsed time in seconds since the last call (currently unused; kept for step-function signature parity).
 * @param {number} t - total elapsed simulation time in seconds.
 */
export function stepWater(water, dt, t) {
  if (!water) return;
  const waterTurbulenceUniforms = water.material.userData.waterTurbulenceUniforms;
  if (waterTurbulenceUniforms) {
    waterTurbulenceUniforms.uWaterTurbulenceTime.value = t;
  }
}
