import * as THREE from "three";
import { LOWFX } from "./lowfx.js";

const _furVS = `
uniform float uLayers;
uniform float uFurLength;
uniform vec3 uLightDir;
varying vec3 vPos;
varying float vLayerT;
varying float vFurLight;
void main() {
  vLayerT = float(gl_InstanceID + 1) / uLayers;
  vec3 p = position + normal * uFurLength * vLayerT;
  // Pass the ORIGINAL (un-displaced) position so the fragment shader can
  // compute a stable per-cell hash that matches across all shells — that's
  // what makes a single hair appear as one column running through every
  // layer instead of disconnected stripes.
  vPos = position;
  vec4 viewPos = modelViewMatrix * vec4(p, 1.0);
  vec3 N = normalize(normalMatrix * normal);
  vec3 L = normalize(mat3(viewMatrix) * uLightDir);
  float wrap = max(0.0, dot(N, L) * 0.75 + 0.25);
  float rim = 1.0 - abs(dot(N, normalize(-viewPos.xyz)));
  vFurLight = 0.62 + 0.40 * wrap + vLayerT * (0.06 + 0.20 * rim * rim);
  gl_Position = projectionMatrix * viewPos;
}
`;

const _furFS = `
precision highp float;
uniform vec3 uBaseColor;
uniform vec3 uTipColor;
uniform vec3 uStripeColor;
uniform float uStripeBandCount;
uniform float uStripeBandWidth;
uniform float uStripeOffset;
uniform float uPatternType;  // 0=none, 1=stripes, 2=spots, 3=patches
uniform float uPatternScale;
varying vec3 vPos;
varying float vLayerT;
varying float vFurLight;

// 3D point hash — irrational multipliers in each axis decorrelate the
// output so adjacent cells get visually random values. Returns [0, 1].
float hash13(vec3 p) {
  p = fract(p * vec3(443.897, 441.423, 437.195));
  p += dot(p, p.yzx + 19.19);
  return fract((p.x + p.y) * p.z);
}

// Value noise for smooth patches.
float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash13(i);
  float b = hash13(i + vec3(1,0,0));
  float c = hash13(i + vec3(0,1,0));
  float d = hash13(i + vec3(1,1,0));
  float e = hash13(i + vec3(0,0,1));
  float f2 = hash13(i + vec3(1,0,1));
  float g = hash13(i + vec3(0,1,1));
  float h = hash13(i + vec3(1,1,1));
  return mix(
    mix(mix(a, b, f.x), mix(c, d, f.x), f.y),
    mix(mix(e, f2, f.x), mix(g, h, f.x), f.y),
    f.z
  );
}

void main() {
  vec3 cell = floor(vPos * 80.0);
  float h = hash13(cell);
  float threshold = 0.0 + vLayerT * 0.70;
  if (h < threshold) discard;

  vec3 baseCol = uBaseColor;
  vec3 c = mix(baseCol, uTipColor, vLayerT);

  // Apply pattern AFTER the base→tip blend so the pattern remains
  // visible at all fur heights instead of being washed out by uTipColor.
  float patType = floor(uPatternType + 0.5);

  if (patType > 0.5) {
    float scale = uPatternScale > 0.5 ? uPatternScale : 6.0;
    // Blend the pattern color toward tip too (less aggressively) so it
    // reads as part of the same fur strand rather than flat bands.
    vec3 patCol = mix(uStripeColor, uTipColor, vLayerT * 0.25);
    bool hit = false;

    if (patType < 1.5) {
      // Stripes — continuous bands along the Z axis
      float z = vPos.z + uStripeOffset;
      float period = 1.0 / max(uStripeBandCount, 0.0001);
      float phase = mod(z, period);
      float halfBand = uStripeBandWidth * period * 0.5;
      hit = (phase < halfBand || phase > period - halfBand);
    } else if (patType < 2.5) {
      // Spots — scattered discs using a grid of random centres
      vec3 sp = vPos * scale;
      vec3 cell3 = floor(sp);
      float rnd = hash13(cell3 + 0.5);
      vec3 centre = cell3 + vec3(
        fract(rnd * 127.1),
        fract(rnd * 269.5),
        fract(rnd * 419.2)
      );
      float d = length(sp - centre);
      hit = (d < uStripeBandWidth * 0.55);
    } else {
      // Patches — smooth noise threshold for organic blobs
      float n = noise3(vPos * scale * 0.5 + uStripeOffset);
      hit = (n > (1.0 - uStripeBandWidth));
    }

    if (hit) c = patCol;
  }

  gl_FragColor = vec4(c * vFurLight, 1.0 - vLayerT * 0.35);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Shared uniforms (one object reference, mutated each frame). `uLayers` is
 * intentionally NOT here — it's a per-creature shell count (LOWFX vs. full
 * fidelity), and a single shared value would ratchet up via Math.max and
 * never reset, leaving stale (too-large) denominators for creatures built
 * after a higher-layer-count world. Only `uLightDir` is truly global (updated
 * once per frame in main.js).
 */
export const sharedFurUniforms = {
  uLightDir: { value: new THREE.Vector3(1, 1, 1) },
};

function makeFurMaterial(baseColor, tipColor, furLength, layers, opts) {
  return new THREE.ShaderMaterial({
    vertexShader: _furVS,
    fragmentShader: _furFS,
    transparent: true,
    depthWrite: true,
    uniforms: {
      uLayers: { value: layers },
      uFurLength: { value: furLength },
      uBaseColor: { value: baseColor.clone() },
      uTipColor: { value: tipColor.clone() },
      uLightDir: sharedFurUniforms.uLightDir,
      uStripeColor: { value: new THREE.Color(opts.patternColor ?? opts.stripeColor ?? 0xffd13b) },
      uStripeBandCount: { value: opts.stripeBandCount ?? 0 },
      uStripeBandWidth: { value: opts.stripeBandWidth ?? 0 },
      uStripeOffset: { value: opts.stripeOffset ?? 0 },
      uPatternType: { value: opts.patternType ?? 0 },
      uPatternScale: { value: opts.patternScale ?? 6 },
    },
  });
}

/**
 * Draw concentric shells (8, or 4 under LOWFX) in one instanced batch.
 * Instance order is root to tip so the depth-writing layers blend in order.
 * @param {THREE.Mesh} body - target mesh; shells become its children and
 *   inherit its animated scale/rotation/squash.
 * @param {object} biome - biome config (used for `furLength`/`furTip`/`accent` fallbacks).
 * @param {object} [opts] - overrides: `layers`, `length`, `baseColor`,
 *   `tipColor`, `patternColor`/`stripeColor`, `patternType`, `patternScale`,
 *   `stripeBandCount`, `stripeBandWidth`, `stripeOffset`.
 * @returns {THREE.InstancedMesh[]} shell batches attached to the body.
 */
export function applyShellFur(body, biome, opts = {}) {
  // Keep fur visible in LOWFX, but use a cheaper, shorter stack. The inspector
  // is often viewed full-size while the live world may auto-enter LOWFX on
  // smaller windows, so skipping fur entirely made the two modes disagree.
  const layers = opts.layers ?? (LOWFX ? 4 : 8);
  const furLength = opts.length ?? biome.furLength ?? (LOWFX ? 0.082 : 0.072);
  const baseColor =
    opts.baseColor ?? (body.material && body.material.color
      ? body.material.color.clone()
      : new THREE.Color(0xffffff));
  const tipColor =
    opts.tipColor ?? new THREE.Color(biome.furTip ?? biome.accent ?? "#ffffff");

  if (layers <= 0) return [];
  const mat = makeFurMaterial(baseColor, tipColor, furLength, layers, opts);
  const shell = new THREE.InstancedMesh(body.geometry, mat, layers);
  // During world generation Three's UUIDs draw from the world seed. Keep the
  // stream position of the former template plus one material and mesh per layer.
  for (let i = 0; i < (2 * layers - 1) * 4; i++) Math.random();
  shell.userData.isFurShell = true;
  // Shader displacement is invisible to CPU bounds and picking. Only the
  // parent body is selectable, including for sleeper hover and photo mode.
  shell.raycast = () => {};
  if (!body.geometry.boundingSphere) body.geometry.computeBoundingSphere();
  if (!body.geometry.boundingBox) body.geometry.computeBoundingBox();
  shell.boundingSphere = body.geometry.boundingSphere.clone();
  shell.boundingSphere.radius += furLength;
  shell.boundingBox = body.geometry.boundingBox.clone().expandByScalar(furLength);
  mat.addEventListener("dispose", () => shell.dispose());
  body.add(shell);
  return [shell];
}
