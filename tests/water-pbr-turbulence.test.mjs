// Water shares one PBR specular response and one slope field across
// highlights, transparency, normals and reflections.
import { strict as assert } from "node:assert";
import { ShaderLib } from "three";

globalThis.__APP_VERSION__ = "test";
globalThis.window = { innerWidth: 800, innerHeight: 600, location: { search: "" } };

const { makeWaterMaterial, makeWaterPlane, stepWater } = await import("../src/environment.js");
const { BIOMES } = await import("../src/biomes.js");

const water = makeWaterPlane({ water: "#3388aa", fog: "#112233" });

assert.equal(water.material.type, "MeshStandardMaterial", "Water needs PBR highlights without a second clearcoat lobe.");
assert.equal(water.material.transparent, true);
assert.equal(water.material.depthWrite, false, "Underwater glows must pass the depth pre-pass.");
assert.equal(water.receiveShadow, true);

const turbulenceUniforms = water.material.userData.waterTurbulenceUniforms;
assert(turbulenceUniforms, "Water shader turbulence uniforms should be stored on material userData.");
assert.equal(turbulenceUniforms.uWaterTurbulenceTime.value, 0, "Turbulence time should start at 0.");
assert.equal(turbulenceUniforms.uWaterTurbulenceStrength.value, 1.0, "Turbulence strength should default to 1.0.");

const position = water.geometry.attributes.position;
const version = position.version;
stepWater(water, 0.1, 12.5);
assert.equal(position.version, version, "Animating waves must not upload the position buffer.");
assert(water.geometry.index.count < 48 * 48 * 6, "Off-island water cells should be culled.");
assert.equal(
  turbulenceUniforms.uWaterTurbulenceTime.value,
  12.5,
  "stepWater should advance the PBR turbulence time uniform each frame.",
);

const fakeShader = {
  ...ShaderLib.standard,
  uniforms: {},
};

water.material.onBeforeCompile(fakeShader);

assert.equal(
  fakeShader.uniforms.uWaterTurbulenceTime,
  turbulenceUniforms.uWaterTurbulenceTime,
  "The compiled shader should share the same turbulence-time uniform object stepWater animates.",
);
assert.equal(
  fakeShader.uniforms.uWaterTurbulenceStrength,
  turbulenceUniforms.uWaterTurbulenceStrength,
  "The compiled shader should share the same turbulence-strength uniform object.",
);
assert(
  fakeShader.vertexShader.includes("waterXZ = (modelMatrix * vec4(transformed, 1.0)).xz") &&
  fakeShader.vertexShader.includes("vWaterPhase = vec3(dot(waterXZ") &&
  fakeShader.fragmentShader.includes("cos(vWaterPhase)") &&
  !fakeShader.fragmentShader.includes("uWaterTurbulenceTime"),
  "Interpolate linear world-space phases from vertices and evaluate the ripple cosines per fragment.",
);
assert(
  fakeShader.vertexShader.includes("transformed.y += 0.05 * sin(uWaterTurbulenceTime"),
  "The vertex shader should animate wave height using the simulation clock.",
);
assert(
  fakeShader.vertexShader.includes("vWaterProjection = gl_Position.xyw") &&
  fakeShader.fragmentShader.includes("vWaterProjection.xy / vWaterProjection.z"),
  "Projection must divide after clipping, independently of canvas resolution and pixel ratio.",
);
assert(
  fakeShader.fragmentShader.includes("vec2 waterSlope =") &&
  fakeShader.fragmentShader.indexOf("vec2 waterSlope =") < fakeShader.fragmentShader.indexOf("vec3 waterTilt ="),
  "Roughness and lighting must share the analytic slope before the normal patch uses it.",
);
assert(
  fakeShader.fragmentShader.includes("normal = normalize(normal - waterTilt") &&
  fakeShader.fragmentShader.includes("normal.xy - nonPerturbedNormal.xy"),
  "Lighting and reflections must share one view-space normal perturbation.",
);
assert(
  /roughnessFactor = clamp\(roughnessFactor .*slopeSq/.test(fakeShader.fragmentShader) &&
  /diffuseColor.rgb \+= .*waterGlint/.test(fakeShader.fragmentShader) &&
  /gl_FragColor.a \*= .*grazing.*waterGlint/.test(fakeShader.fragmentShader),
  "Wave slopes should vary roughness, catch light and change transparency with viewing angle.",
);
assert(fakeShader.uniforms.uClipRadius, "The world surface must still use the terrain outline.");
assert.equal(fakeShader.uniforms.uReflTex, water.material.userData.reflectionUniforms.uReflTex);
assert.equal(fakeShader.uniforms.uReflMix, water.material.userData.reflectionUniforms.uReflMix);

for (const biome of BIOMES.filter((entry) => entry.water)) {
  const material = makeWaterMaterial(biome);
  const shader = { ...ShaderLib.standard, uniforms: {} };
  material.onBeforeCompile(shader);
  assert.equal(`#${material.color.getHexString()}`, biome.water);
  assert.equal(shader.uniforms.uClipRadius, undefined, "The inspection sample must be independent of the island.");
  assert.equal(shader.uniforms.uReflTex.value, null);
  assert.equal(shader.uniforms.uReflMix.value, 0);
  stepWater({ material }, 0.2, 4);
  assert.equal(shader.uniforms.uWaterTurbulenceTime.value, 4);
  assert.equal(turbulenceUniforms.uWaterTurbulenceTime.value, 12.5, "Inspecting water must not advance the world's clock.");
  material.dispose();
}
