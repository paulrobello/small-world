import * as THREE from "three";
import { state } from "../state.js";
import { replaceOrWarn } from "../util.js";
import { applyTerrainClip, clipCenter, trimIslandGrid } from "../terrain.js";
import { WATER_SURFACE_Y } from "../world-constants.js";

// Linear phases interpolate exactly. Keep the cosines per fragment so that
// short ripples survive even on a coarse mesh.
const waveBasis = `
  const vec2 waveA = vec2(1.116, 0.486);
  const vec2 waveB = vec2(-0.702, 1.332);
  const vec2 waveC = vec2(2.83, -1.77);
  varying vec3 vWaterPhase;
  varying vec3 vWaterProjection;`;

/**
 * Build a rippled surface for horizontal geometry in the world or inspector.
 * @param {object} biome - biome config; uses `water` or `fog` for the base color.
 * @returns {THREE.MeshStandardMaterial}
 */
export function makeWaterMaterial(biome) {
  const base = new THREE.Color(biome.water || biome.fog);
  const mat = new THREE.MeshStandardMaterial({
    color: base,
    transparent: true,
    opacity: 0.55,
    roughness: 0.24,
    metalness: 0.0,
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
    uReflVisibility: { value: 1.0 },
  };
  const waterTurbulenceUniforms = {
    uWaterTurbulenceTime: { value: 0 },
    uWaterTurbulenceStrength: { value: 1.0 },
  };
  mat.userData.reflectionUniforms = reflUniforms;
  mat.userData.waterTurbulenceUniforms = waterTurbulenceUniforms;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uReflTex = reflUniforms.uReflTex;
    shader.uniforms.uReflMix = reflUniforms.uReflMix;
    shader.uniforms.uReflVisibility = reflUniforms.uReflVisibility;
    shader.uniforms.uWaterTurbulenceTime = waterTurbulenceUniforms.uWaterTurbulenceTime;
    shader.uniforms.uWaterTurbulenceStrength = waterTurbulenceUniforms.uWaterTurbulenceStrength;
    let vs = replaceOrWarn(
      shader.vertexShader,
      "#include <common>",
      `#include <common>
         uniform float uWaterTurbulenceTime;
         ${waveBasis}`,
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
         vec2 waterXZ = (modelMatrix * vec4(transformed, 1.0)).xz;
         vWaterPhase = vec3(dot(waterXZ, waveA), dot(waterXZ, waveB), dot(waterXZ, waveC))
                     + uWaterTurbulenceTime * vec3(0.62, -0.48, 1.12);`,
      "water.vertex.worldpos"
    );
    let fs = replaceOrWarn(
      shader.fragmentShader,
      "#include <common>",
      `#include <common>
         ${waveBasis}
         uniform sampler2D uReflTex;
         uniform float uReflMix;
         uniform float uReflVisibility;
         uniform float uWaterTurbulenceStrength;`,
      "water.fragment.common"
    );
    fs = replaceOrWarn(
      fs,
      "#include <normal_fragment_begin>",
      `#include <normal_fragment_begin>
         vec3 waterTilt = viewMatrix[0].xyz * waterSlope.x + viewMatrix[2].xyz * waterSlope.y;
         normal = normalize(normal - waterTilt * (0.18 * uWaterTurbulenceStrength));`,
      "water.fragment.normal_fragment_begin"
    );
    fs = replaceOrWarn(
      fs,
      "#include <roughnessmap_fragment>",
      `#include <roughnessmap_fragment>
         vec3 swell = cos(vWaterPhase) * vec3(0.48, 0.34, 0.075);
         vec2 waterSlope = waveA * swell.x + waveB * swell.y + waveC * swell.z;
         float slopeSq = dot(waterSlope, waterSlope);
         float waterGlint = smoothstep(0.76, 1.04, slopeSq) * uWaterTurbulenceStrength;
         diffuseColor.rgb += vec3(0.13, 0.17, 0.19) * waterGlint;
         roughnessFactor = clamp(roughnessFactor + (0.08 - 0.12 * slopeSq) * uWaterTurbulenceStrength, 0.08, 0.62);`,
      "water.fragment.roughnessmap_fragment"
    );
    fs = replaceOrWarn(
      fs,
      "#include <opaque_fragment>",
      `#include <opaque_fragment>
         float grazing = 1.0 - saturate(dot(normal, geometryViewDir));
         gl_FragColor.a *= 0.78 + 0.24 * grazing + 0.12 * waterGlint;
         float reflectionMix = uReflMix * uReflVisibility;
         if (reflectionMix > 0.001) {
           // Divide after clipping and perspective interpolation, independent of device pixel ratio.
           vec2 ruv = 0.5 + 0.5 * vWaterProjection.xy / vWaterProjection.z;
           ruv += (normal.xy - nonPerturbedNormal.xy) * 0.055;
           vec3 refl = texture2D(uReflTex, ruv).rgb;
           gl_FragColor.rgb = mix(gl_FragColor.rgb, refl, reflectionMix * (0.4 + 0.6 * grazing * grazing));
         }`,
      "water.fragment.opaque_fragment"
    );
    shader.fragmentShader = fs;
  };
  return mat;
}

/**
 * @param {object} biome - biome config with a water color.
 * @returns {THREE.Mesh} the clipped water mesh at `WATER_SURFACE_Y`.
 */
export function makeWaterPlane(biome) {
  const segs = 48;
  const size = state.ISLAND_SIZE * 1.05;
  const geo = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);
  const center = clipCenter();
  trimIslandGrid(geo, center);
  const mat = makeWaterMaterial(biome);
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
