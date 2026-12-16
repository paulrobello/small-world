import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { state } from "./state.js";
import { LOWFX } from "./lowfx.js";

const _FULLSCREEN_QUAD_VERTEX_SHADER = `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `;

// Mip-chain bloom — the project's only bloom pipeline.
// Progressive filtered downsample + tent upsample à la Jimenez (SIGGRAPH 2014
// "Next Generation Post Processing in Call of Duty"): blur work happens at
// 1/2..1/32 resolution for a fraction of the stacked-pair Gaussian's fragment
// cost. The wide-footprint 13-tap downsample (+ Karis average on the first
// step, which kills single-pixel fireflies) and the 3×3 tent upsamples are
// what prevent the pixelation/shimmer that naive half-res bloom produces —
// no step ever point-samples, and no upsample ever magnifies more than 2×.
const _bloomDownsampleShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTexel: { value: new THREE.Vector2(1, 1) }, // 1 / source resolution
    uKaris: { value: 0.0 },                     // 1.0 on the first (full→half) step
  },
  vertexShader: _FULLSCREEN_QUAD_VERTEX_SHADER,
  fragmentShader: `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform vec2 uTexel;
    uniform float uKaris;
    varying vec2 vUv;

    float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

    void main() {
      vec2 t = uTexel;
      // Jimenez 13-tap downsample: a 6x6 footprint sampled as 13 bilinear
      // fetches. Every source pixel contributes — that's the anti-aliasing
      // property a plain bilinear 2x2 downsample lacks.
      vec3 a = texture2D(tDiffuse, vUv + t * vec2(-2.0,  2.0)).rgb;
      vec3 b = texture2D(tDiffuse, vUv + t * vec2( 0.0,  2.0)).rgb;
      vec3 c = texture2D(tDiffuse, vUv + t * vec2( 2.0,  2.0)).rgb;
      vec3 d = texture2D(tDiffuse, vUv + t * vec2(-2.0,  0.0)).rgb;
      vec3 e = texture2D(tDiffuse, vUv).rgb;
      vec3 f = texture2D(tDiffuse, vUv + t * vec2( 2.0,  0.0)).rgb;
      vec3 g = texture2D(tDiffuse, vUv + t * vec2(-2.0, -2.0)).rgb;
      vec3 h = texture2D(tDiffuse, vUv + t * vec2( 0.0, -2.0)).rgb;
      vec3 i = texture2D(tDiffuse, vUv + t * vec2( 2.0, -2.0)).rgb;
      vec3 j = texture2D(tDiffuse, vUv + t * vec2(-1.0,  1.0)).rgb;
      vec3 k = texture2D(tDiffuse, vUv + t * vec2( 1.0,  1.0)).rgb;
      vec3 l = texture2D(tDiffuse, vUv + t * vec2(-1.0, -1.0)).rgb;
      vec3 m = texture2D(tDiffuse, vUv + t * vec2( 1.0, -1.0)).rgb;

      if (uKaris > 0.5) {
        // Karis average: weight the five overlapping 2x2 boxes by 1/(1+luma)
        // so an isolated ultra-bright pixel can't dominate its box — the
        // primary cause of temporal flicker in reduced-res bloom.
        vec3 g0 = (a + b + d + e) * 0.25;
        vec3 g1 = (b + c + e + f) * 0.25;
        vec3 g2 = (d + e + g + h) * 0.25;
        vec3 g3 = (e + f + h + i) * 0.25;
        vec3 g4 = (j + k + l + m) * 0.25;
        float w0 = 0.125 / (1.0 + luma(g0));
        float w1 = 0.125 / (1.0 + luma(g1));
        float w2 = 0.125 / (1.0 + luma(g2));
        float w3 = 0.125 / (1.0 + luma(g3));
        float w4 = 0.5   / (1.0 + luma(g4));
        vec3 col = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4)
                 / (w0 + w1 + w2 + w3 + w4);
        gl_FragColor = vec4(col, 1.0);
      } else {
        vec3 col = e * 0.125
                 + (a + c + g + i) * 0.03125
                 + (b + d + f + h) * 0.0625
                 + (j + k + l + m) * 0.125;
        gl_FragColor = vec4(col, 1.0);
      }
    }
  `,
};

// 3x3 tent-filter upsample, rendered with additive blending into the next
// larger mip. Each step only magnifies 2x through the tent kernel, so
// bilinear texel blocks never become visible; uScatter weights each step's
// contribution (deeper mips contribute scatter^n — the radius control).
const _bloomUpsampleShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTexel: { value: new THREE.Vector2(1, 1) }, // 1 / source (smaller mip) resolution
    uScatter: { value: 0.6 },
  },
  vertexShader: _FULLSCREEN_QUAD_VERTEX_SHADER,
  fragmentShader: `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform vec2 uTexel;
    uniform float uScatter;
    varying vec2 vUv;
    void main() {
      // At subtexel phase f, the linear-filtered 1:2:1 tent spans four
      // texels with weights (1-f, 2-f, 1+f, f)/4. Pair adjacent weights
      // into one linear fetch each, even for odd-sized destination mips.
      vec2 p = vUv / uTexel - 0.5;
      vec2 f = fract(p);
      vec2 center = (floor(p) + 0.5) * uTexel;
      vec2 right = 1.0 + 2.0 * f;
      vec2 lo = center - uTexel * (1.0 - f) / (4.0 - right);
      vec2 hi = center + uTexel * (1.0 + f / right);
      vec2 w = right * 0.25;
      vec3 a = mix(texture2D(tDiffuse, lo).rgb, texture2D(tDiffuse, vec2(hi.x, lo.y)).rgb, w.x);
      vec3 b = mix(texture2D(tDiffuse, vec2(lo.x, hi.y)).rgb, texture2D(tDiffuse, hi).rgb, w.x);
      gl_FragColor = vec4(mix(a, b, w.y) * uScatter, 1.0);
    }
  `,
};

/**
 * Selective bloom render layer. Meshes opted-in to bloom (glow eyes, glow
 * flowers, crystal cores, lantern orbs, obsidian shards) call
 * `mesh.layers.enable(BLOOM_LAYER)` at construction time. The post-fx pipeline
 * then runs a second scene render with the camera limited to this layer; the
 * bloom pass operates on that bloom-only image, and the result is added back
 * onto the main render. This decouples bloom from luminance — lit
 * cream/pastel creature bodies can be as bright as they like and still won't
 * bloom because they don't carry this layer flag.
 */
export const BLOOM_LAYER = 1;

// Three keeps offscreen targets in linear HDR. Apply the renderer's exposure,
// an ACES filmic approximation and the sRGB transfer function once on output.
const _srgbOutputShader = {
  uniforms: {
    tDiffuse: { value: null },
    uExposure: { value: 1.05 },
  },
  vertexShader: _FULLSCREEN_QUAD_VERTEX_SHADER,
  fragmentShader: `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform float uExposure;
    varying vec2 vUv;

    vec3 ACESFilmic(vec3 x) {
      float a = 2.51;
      float b = 0.03;
      float c = 2.43;
      float d = 0.59;
      float e = 0.14;
      return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
    }

    vec3 linearToSRGB(vec3 c) {
      vec3 lo = c * 12.92;
      vec3 hi = pow(c, vec3(1.0/2.4)) * 1.055 - 0.055;
      return mix(lo, hi, step(0.0031308, c));
    }

    void main() {
      vec4 t = texture2D(tDiffuse, vUv);
      vec3 color = t.rgb * uExposure;
      color = ACESFilmic(color);
      gl_FragColor = vec4(linearToSRGB(color), t.a);
    }
  `,
};

// Hybrid tilt-shift: blur radius is max(screen-Y band, depth-from-focus).
// 13-tap hexagonal-disc blur (center + 6 inner hex + 6 outer hex with the
// outer rotated 30°), with a per-pixel random rotation to dissolve any
// residual ring alignment into film-grain noise. Weights sum to exactly
// 1.0 so the in-focus band is pixel-identity (no color shift). Blur
// happens in *perceptual* (gamma-2.0) space — sqrt encode each tap,
// square-decode the average. Blurring in linear HDR lifts dark-on-light
// boundaries brighter than expected (a real "wash-out"); gamma-space
// blur matches how the eye expects soft edges to look.
const _tiltShiftShader = {
  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uFocus: { value: 0.55 },           // 0..1 screen-Y of sharp band
    uBandHalfWidth: { value: 0.10 },   // half-width of in-focus band (UV)
    uBandFalloff: { value: 0.18 },     // transition width above/below
    uFocusZ: { value: 20.0 },          // view-space distance to focus point
    uDepthHalfRange: { value: 6.0 },   // depth in-focus range (world units)
    uDepthFalloff: { value: 16.0 },    // transition width
    uBlurAmount: { value: 7.0 },       // peak blur radius in pixels
    uCameraNear: { value: 0.1 },
    uCameraFar: { value: 400.0 },
  },
  vertexShader: _FULLSCREEN_QUAD_VERTEX_SHADER,
  fragmentShader: `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform vec2 uResolution;
    uniform float uFocus;
    uniform float uBandHalfWidth;
    uniform float uBandFalloff;
    uniform float uFocusZ;
    uniform float uDepthHalfRange;
    uniform float uDepthFalloff;
    uniform float uBlurAmount;
    uniform float uCameraNear;
    uniform float uCameraFar;
    varying vec2 vUv;

    float readViewDist(vec2 uv) {
      float d = texture2D(tDepth, uv).x;
      // perspectiveDepthToViewZ inlined: returns negative viewZ in front of
      // camera. Sign-flipped here so larger = farther.
      float viewZ = (uCameraNear * uCameraFar) / ((uCameraFar - uCameraNear) * d - uCameraFar);
      return -viewZ;
    }

    // Gamma-2.0 perceptual encode/decode — cheap stand-in for sRGB OETF/EOTF
    // that's accurate enough for blur weighting and avoids 9× pow() per pixel.
    vec3 toGamma(vec3 c)   { return sqrt(max(c, 0.0)); }
    vec3 fromGamma(vec3 c) { return c * c; }

    void main() {
      float dy = abs(vUv.y - uFocus);
      float bandMask = smoothstep(uBandHalfWidth, uBandHalfWidth + uBandFalloff, dy);

      float mask = bandMask;
      if (bandMask < 1.0) {
        float dz = abs(readViewDist(vUv) - uFocusZ);
        float depthMask = smoothstep(uDepthHalfRange, uDepthHalfRange + uDepthFalloff, dz);
        mask = max(bandMask, depthMask);
      }
      float radius = mask * uBlurAmount;

      vec4 center = texture2D(tDiffuse, vUv);
      if (radius < 0.5) {
        gl_FragColor = center;
        return;
      }

      vec2 px = (1.0 / uResolution) * radius;
      // 13-tap hexagonal-disc blur: center + 6 inner hex (r=0.5) + 6 outer
      // hex (r=1.0, rotated 30°). Hex point distribution is rotationally
      // smoother than the old 4-cardinal + 4-diagonal pattern at the same
      // tap count. Per-pixel random rotation breaks any residual ring
      // alignment into film-grain noise rather than visible sample ghosts.
      float jitter = fract(sin(dot(vUv, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831853;
      float cj = cos(jitter), sj = sin(jitter);
      mat2 rot = mat2(cj, -sj, sj, cj);
      vec3 g = toGamma(center.rgb) * 0.20;
      // inner hex, r = 0.5, weights 0.08 each → 0.48 total
      g += toGamma(texture2D(tDiffuse, vUv + rot * vec2( 0.5000,  0.0000) * px).rgb) * 0.08;
      g += toGamma(texture2D(tDiffuse, vUv + rot * vec2( 0.2500,  0.4330) * px).rgb) * 0.08;
      g += toGamma(texture2D(tDiffuse, vUv + rot * vec2(-0.2500,  0.4330) * px).rgb) * 0.08;
      g += toGamma(texture2D(tDiffuse, vUv + rot * vec2(-0.5000,  0.0000) * px).rgb) * 0.08;
      g += toGamma(texture2D(tDiffuse, vUv + rot * vec2(-0.2500, -0.4330) * px).rgb) * 0.08;
      g += toGamma(texture2D(tDiffuse, vUv + rot * vec2( 0.2500, -0.4330) * px).rgb) * 0.08;
      // outer hex, r = 1.0, rotated 30°, weights 0.0533 each → 0.32 total
      g += toGamma(texture2D(tDiffuse, vUv + rot * vec2( 0.8660,  0.5000) * px).rgb) * 0.0533;
      g += toGamma(texture2D(tDiffuse, vUv + rot * vec2( 0.0000,  1.0000) * px).rgb) * 0.0533;
      g += toGamma(texture2D(tDiffuse, vUv + rot * vec2(-0.8660,  0.5000) * px).rgb) * 0.0533;
      g += toGamma(texture2D(tDiffuse, vUv + rot * vec2(-0.8660, -0.5000) * px).rgb) * 0.0533;
      g += toGamma(texture2D(tDiffuse, vUv + rot * vec2( 0.0000, -1.0000) * px).rgb) * 0.0533;
      g += toGamma(texture2D(tDiffuse, vUv + rot * vec2( 0.8660, -0.5000) * px).rgb) * 0.0535;

      // Ease into the kernel so a moving focal plane has no hard half-pixel seam.
      gl_FragColor = vec4(mix(center.rgb, fromGamma(g), smoothstep(0.5, 1.0, radius)), 1.0);
    }
  `,
};

// tScene is external to the composer: ShaderPass only rebinds tDiffuse.
// Adding bloom after the depth effects keeps ink lines underneath the glow.
const _depthFXShader = {
  uniforms: {
    tScene: { value: null },
    tDepth: { value: null },
    tBloom: { value: null },
    uBloomStrength: { value: 0.0 },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uCameraNear: { value: 0.1 },
    uCameraFar: { value: 400.0 },
    uOutlineStrength: { value: 1.0 },    // 0..1
    uOutlineThickness: { value: 1.0 },   // px
    uAoStrength: { value: 1.0 },         // 0..1
    uAoRadius: { value: 4.0 },           // px
    uFogStrength: { value: 1.0 },        // 0..1
    uFogColor: { value: new THREE.Color(0x9fb6c4) },
    uFogNear: { value: 42.0 },           // world units — sharp here
    uFogFar: { value: 160.0 },           // maximum added haze
    uUnderwaterColor: { value: new THREE.Color(0x3f9fb5) },
    uUnderwaterStrength: { value: 0.0 },
    uWaterRays: { value: new THREE.Matrix3() },
  },
  vertexShader: _FULLSCREEN_QUAD_VERTEX_SHADER,
  fragmentShader: `
    precision highp float;
    uniform sampler2D tScene;
    uniform sampler2D tDepth;
    uniform sampler2D tBloom;
    uniform float uBloomStrength;
    uniform vec2 uResolution;
    uniform float uCameraNear;
    uniform float uCameraFar;
    uniform float uOutlineStrength;
    uniform float uOutlineThickness;
    uniform float uAoStrength;
    uniform float uAoRadius;
    uniform float uFogStrength;
    uniform vec3  uFogColor;
    uniform float uFogNear;
    uniform float uFogFar;
    uniform vec3  uUnderwaterColor;
    uniform float uUnderwaterStrength;
    uniform mat3 uWaterRays;
    varying vec2 vUv;

    float linDepth(vec2 uv) {
      float d = texture2D(tDepth, uv).x;
      float viewZ = (uCameraNear * uCameraFar) / ((uCameraFar - uCameraNear) * d - uCameraFar);
      return -viewZ;
    }

    void main() {
      vec4 base = texture2D(tScene, vUv);
      bool needsDepth = uOutlineStrength + uAoStrength + uFogStrength + uUnderwaterStrength > 0.001;
      float depth = needsDepth ? linDepth(vUv) : uCameraFar;
      vec2 px = 1.0 / uResolution;

      float skyMask = step(depth, uCameraFar * 0.95);

      // Opposite samples cancel a steady slope. Positive curvature puts
      // the ink on the foreground side only, leaving the background clean.
      float ink = 1.0 - smoothstep(20.0, 100.0, depth);
      if (uOutlineStrength > 0.001 && skyMask > 0.5 && ink > 0.0) {
        vec2 t = uOutlineThickness * px;
        vec2 rightUp = vec2(linDepth(vUv + vec2(t.x, 0.0)), linDepth(vUv + vec2(0.0, t.y)));
        vec2 leftDown = vec2(linDepth(vUv - vec2(t.x, 0.0)), linDepth(vUv - vec2(0.0, t.y)));
        vec2 ridge = rightUp + leftDown - 2.0 * depth;
        float edge = smoothstep(0.03, 0.08, max(ridge.x, ridge.y) / max(depth, 0.75));
        base.rgb *= 1.0 - edge * uOutlineStrength * ink * 0.34;
      }

      // The wider diagonal pairs shade concave contacts. Test the original
      // depth gaps for range so a distant silhouette cannot cast a shadow.
      float contact = 1.0 - smoothstep(24.0, 72.0, depth);
      if (uAoStrength > 0.001 && skyMask > 0.5 && contact > 0.0) {
        vec2 r = 0.70710678 * uAoRadius * px;
        vec2 s = vec2(-r.x, r.y);
        vec4 gap = depth - vec4(linDepth(vUv + r), linDepth(vUv + s),
                                linDepth(vUv - r), linDepth(vUv - s));
        vec4 cavity = min(gap, gap + gap.zwxy);
        vec4 near = smoothstep(0.05, 0.45, cavity) * (1.0 - smoothstep(0.6, 2.0, gap));
        float occ = dot(near, vec4(0.25));
        base.rgb *= 1.0 - occ * uAoStrength * contact * 0.4;
      }

      // The world already has FogExp2. Keep some contrast at the back
      // of the island and leave the backdrop's own atmospheric gradient intact.
      if (uFogStrength > 0.001 && skyMask > 0.5) {
        float f = smoothstep(uFogNear, uFogFar, depth) * uFogStrength * 0.48;
        base.rgb = mix(base.rgb, uFogColor, f);
      }

      if (uUnderwaterStrength > 0.001) {
        // Linear depth measures distance along the camera axis. Convert it
        // to a path through the water and keep the light above the horizon.
        vec3 ray = uWaterRays * vec3(vUv * 2.0 - 1.0, -1.0);
        float rayLength = length(ray);
        float path = depth * rayLength;
        float skylight = smoothstep(-0.55, 0.65, ray.y / rayLength);
        vec3 transmission = exp(-vec3(0.108, 0.066, 0.052) * path);
        vec3 haze = uUnderwaterColor * mix(0.55, 1.25, skylight);
        // Near-black reeds need some diffuse light even at short range.
        float lowLight = 1.0 - smoothstep(0.07, 0.22, uUnderwaterColor.b);
        vec3 c = max(base.rgb, vec3(0.0));
        vec3 fill = vec3(0.010, 0.009, 0.022) + 0.032 * c / (c + 0.012);
        vec3 submerged = mix(haze, c + lowLight * fill, transmission);
        base.rgb = mix(base.rgb, submerged, uUnderwaterStrength);
      }

      if (uBloomStrength > 0.001) {
        // Roll off dense halos together across RGB so warm cores keep
        // their hue. Faint spill and the scene's own HDR lighting pass through.
        vec3 glow = texture2D(tBloom, vUv).rgb * uBloomStrength;
        float peak = max(glow.r, max(glow.g, glow.b));
        base.rgb += glow * inversesqrt(1.0 + peak * peak);
      }
      gl_FragColor = base;
    }
  `,
};

/**
 * Hold the target's optical depth steady beyond the normal orbit range.
 * Both fog passes must use the same distance scale, even when time is paused.
 * @param {THREE.FogExp2} fog
 * @param {number} distanceScale - camera distance relative to the normal orbit
 * @param {ShaderPass} [depthPass] - absent under LOWFX
 * @param {number} [eyeLevel] - additional thinning for first-person cloud views
 */
export function updateOrbitFog(fog, distanceScale, depthPass, eyeLevel = 1) {
  // A new biome can be rendered while paused, before its first day/night update.
  fog._baseDensity ??= fog.density;
  const scale = Math.max(1, distanceScale);
  fog.density = fog._baseDensity * eyeLevel / scale;
  if (depthPass) {
    depthPass.uniforms.uFogNear.value = _depthFXShader.uniforms.uFogNear.value * scale;
    depthPass.uniforms.uFogFar.value = _depthFXShader.uniforms.uFogFar.value * scale;
  }
}

/**
 * Build the post-processing pipeline: an EffectComposer chain (combined
 * depth-FX and bloom composite → optional tilt-shift → ACES/sRGB output)
 * plus a separate depth pre-pass render target kept OUTSIDE the composer's
 * ping-pong buffers. Keeping the depth attachment off the composer's own
 * ping-pong RTs avoids a WebGL feedback loop (sampling a depth texture while
 * writing to the FBO that owns it gives undefined/all-black output). Bloom
 * is layer-gated (see {@link BLOOM_LAYER}) and runs as a hand-rolled mip-chain
 * pipeline (Jimenez, SIGGRAPH 2014) outside any composer, sharing its depth
 * attachment with the depth pre-pass so emissives behind opaque geometry are
 * culled naturally instead of shining through.
 *
 * Returns a stub under LOWFX: no composer, no depth pre-pass, and
 * `state.depthTexture` set to null; `render` falls back to a direct
 * `renderer.render(scene, camera)` call (skipping the composer's neutral-gray
 * studio backdrop, which would otherwise tonemap to black in inspect mode).
 * @param {THREE.WebGLRenderer} renderer
 * @param {THREE.Scene} scene
 * @param {THREE.PerspectiveCamera} camera
 * @returns {{
 *   isActive: () => boolean,
 *   render: (s: THREE.Scene, cam: THREE.Camera) => void,
 *   onResize: (w: number, h: number) => void,
 *   setBloom: (on: boolean) => void,
 *   setBloomRadius: (sliderUnit: number) => void,
 *   setTiltShift: (on: boolean) => void,
 *   setOutline: (on: boolean) => void,
 *   setAo: (on: boolean) => void,
 *   setDepthFog: (on: boolean) => void,
 *   setDepthFogColor: (color: THREE.Color) => void,
 *   setUnderwaterTint: (color: THREE.Color, strength: number) => void,
 *   updateTiltShiftFocus: (focusY: number, focusZ?: number) => void,
 *   dispose?: () => void,
 * }} `dispose` is present on the real pipeline (absent on the LOWFX stub);
 *   must be called before any future re-init to avoid leaking RTs/materials.
 */
export function initPostFX(renderer, scene, camera) {
  // LOWFX never builds a composer — returns a stub that always reports off.
  if (LOWFX) {
    state.depthTexture = null;
    return {
      isActive: () => false,
      render: () => renderer.render(scene, camera),
      onResize: () => {},
      setBloom: () => {},
      setTiltShift: () => {},
      setOutline: () => {},
      setAo: () => {},
      setDepthFog: () => {},
      setDepthFogColor: () => {},
      setUnderwaterTint: () => {},
      updateTiltShiftFocus: () => {},
      setBloomRadius: () => {},
    };
  }

  const size = new THREE.Vector2(window.innerWidth, window.innerHeight);
  const pixelRatio = renderer.getPixelRatio();

  // Bloom is rendered at full resolution because it shares its depth
  // attachment with the depth pre-pass (see bloomRT below) for proper depth
  // occlusion — bloom emissives behind opaque geometry get culled by depth
  // test rather than shining through. Shared depth attachments require
  // matching dimensions, so we cannot downscale the bloom RT. The cost is
  // bounded: layer-filtering means only emissive meshes get rasterized.

  // Depth pre-pass RT, kept OUTSIDE the composer's ping-pong.
  const depthTexture = new THREE.DepthTexture(
    Math.max(1, Math.round(size.x * pixelRatio)),
    Math.max(1, Math.round(size.y * pixelRatio))
  );
  depthTexture.format = THREE.DepthFormat;
  depthTexture.type = THREE.UnsignedIntType;

  const depthRT = new THREE.WebGLRenderTarget(
    Math.max(1, Math.round(size.x * pixelRatio)),
    Math.max(1, Math.round(size.y * pixelRatio)),
    // HalfFloat stores un-tone-mapped linear HDR without clipping values >1,
    // preserving highlight detail for the ACES pass at the end of the
    // composer chain. UnsignedByte would clamp everything above 1.0 to white.
    { type: THREE.HalfFloatType, depthBuffer: true, depthTexture }
  );
  // Expose for depth-based post-processing passes.
  state.depthTexture = depthTexture;

  // Bloom emissive-capture RT. The camera is layer-filtered to BLOOM_LAYER
  // for this render (see renderBloomChain) so only emissive meshes
  // rasterize. Captured at full physical resolution so the depth attachment
  // can be shared with the depth pre-pass — the capture runs with
  // autoClearDepth=false, preserving the scene depth so emissives behind
  // opaque geometry are culled by depthTest instead of shining through.
  // The capture itself is cheap (sparse fragments); all blur work happens
  // down the mip chain at 1/2..1/32 resolution.
  const bloomPhysSize = new THREE.Vector2(
    Math.max(1, Math.round(size.x * pixelRatio)),
    Math.max(1, Math.round(size.y * pixelRatio))
  );
  // HalfFloat for HDR headroom — emissives with linear values >1 (very
  // bright glow flowers / lantern orbs) contribute to bloom in proportion
  // to their true brightness instead of being clamped at 1, and 16-bit
  // precision eliminates the 8-bit gradient banding in soft halo falloffs.
  const bloomRT = new THREE.WebGLRenderTarget(
    bloomPhysSize.x, bloomPhysSize.y,
    {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      depthBuffer: true,
      depthTexture,
    }
  );

  // ── Mip-chain bloom resources ────────────────────────────────────────────
  const BLOOM_MAX_MIPS = 5;
  const bloomScatterUniform = { value: 0.6 };
  let bloomMips = [];
  function bloomMipsResize(pw, ph) {
    for (const m of bloomMips) m.dispose();
    bloomMips = [];
    let w = pw >> 1;
    let h = ph >> 1;
    for (let i = 0; i < BLOOM_MAX_MIPS && w >= 8 && h >= 8; i++) {
      bloomMips.push(new THREE.WebGLRenderTarget(w, h, {
        type: THREE.HalfFloatType, // HDR headroom + no banding, same as bloomRT
        format: THREE.RGBAFormat,
        depthBuffer: false,
      }));
      w >>= 1;
      h >>= 1;
    }
  }
  bloomMipsResize(bloomPhysSize.x, bloomPhysSize.y);
  const bloomDownMat = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.clone(_bloomDownsampleShader.uniforms),
    vertexShader: _bloomDownsampleShader.vertexShader,
    fragmentShader: _bloomDownsampleShader.fragmentShader,
    depthTest: false,
    depthWrite: false,
  });
  const bloomUpMat = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.clone(_bloomUpsampleShader.uniforms),
    vertexShader: _bloomUpsampleShader.vertexShader,
    fragmentShader: _bloomUpsampleShader.fragmentShader,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending, // accumulate into the larger mip
  });
  bloomUpMat.uniforms.uScatter = bloomScatterUniform; // share the live ref
  const bloomQuad = new FullScreenQuad(bloomDownMat);
  const _bloomClearColor = new THREE.Color(0, 0, 0);
  const _prevClearColor = new THREE.Color();

  // Capture emissives into bloomRT at full res (against the preserved scene
  // depth, exactly like the legacy path — occlusion is unchanged), then run
  // the down/up chain. Output lands in bloomMips[0] (half res); the
  // composite's bilinear fetch handles the final 2× — invisible on content
  // this blurred.
  function renderBloomChain(s, cam) {
    const prevBackground = s.background;
    const prevLayerMask = cam.layers.mask;
    const prevMatrixUpdate = s.matrixWorldAutoUpdate;
    const prevAutoClearDepth = renderer.autoClearDepth;
    renderer.getClearColor(_prevClearColor);
    const prevClearAlpha = renderer.getClearAlpha();
    try {
      // Only the layer mask changes between scene draws. Reuse the transforms
      // that produced the shared depth without walking the entire world again.
      s.matrixWorldAutoUpdate = false;
      s.background = null;
      cam.layers.set(BLOOM_LAYER);
      renderer.setClearColor(_bloomClearColor, 1);
      renderer.autoClearDepth = false;
      renderer.setRenderTarget(bloomRT);
      if (!renderer.autoClear || !renderer.autoClearColor) renderer.clear(true, false, false);
      renderer.render(s, cam);
    } finally {
      s.matrixWorldAutoUpdate = prevMatrixUpdate;
      cam.layers.mask = prevLayerMask;
      s.background = prevBackground;
      renderer.autoClearDepth = prevAutoClearDepth;
      renderer.setClearColor(_prevClearColor, prevClearAlpha);
    }

    // autoClear must be off: downsamples overwrite every pixel anyway, and
    // the additive upsamples must NOT clear the mip they accumulate into.
    renderer.autoClear = false;
    bloomQuad.material = bloomDownMat;
    let srcTex = bloomRT.texture;
    let srcW = bloomRT.width;
    let srcH = bloomRT.height;
    for (let i = 0; i < bloomMips.length; i++) {
      bloomDownMat.uniforms.tDiffuse.value = srcTex;
      bloomDownMat.uniforms.uTexel.value.set(1 / srcW, 1 / srcH);
      bloomDownMat.uniforms.uKaris.value = i === 0 ? 1.0 : 0.0;
      renderer.setRenderTarget(bloomMips[i]);
      bloomQuad.render(renderer);
      srcTex = bloomMips[i].texture;
      srcW = bloomMips[i].width;
      srcH = bloomMips[i].height;
    }
    bloomQuad.material = bloomUpMat;
    for (let i = bloomMips.length - 1; i >= 1; i--) {
      bloomUpMat.uniforms.tDiffuse.value = bloomMips[i].texture;
      bloomUpMat.uniforms.uTexel.value.set(
        1 / bloomMips[i].width, 1 / bloomMips[i].height
      );
      renderer.setRenderTarget(bloomMips[i - 1]);
      bloomQuad.render(renderer);
    }
    return bloomMips[0]?.texture ?? bloomRT.texture;
  }

  function applyBloomRadiusSetting(sliderUnit) {
    // sliderUnit ∈ [0, 3]. Maps to the per-step upsample weight ("scatter") —
    // deeper mips contribute scatter^n, so higher values read as a wider,
    // softer halo.
    bloomScatterUniform.value = THREE.MathUtils.clamp(0.4 + 0.2 * sliderUnit, 0.2, 1.0);
  }
  applyBloomRadiusSetting(state.userSettings.bloomRadius ?? 1.0);

  const composer = new EffectComposer(renderer);
  composer.setSize(size.x, size.y);

  const BLOOM_COMPOSITE_STRENGTH = 1.8;
  const depthFXPass = new ShaderPass(_depthFXShader);
  const waterProjection = new THREE.Matrix3();
  const waterAmbient = new THREE.Color(0.015, 0.013, 0.032);
  depthFXPass.uniforms.tScene.value = depthRT.texture;
  depthFXPass.uniforms.uBloomStrength.value = state.userSettings.bloom ? BLOOM_COMPOSITE_STRENGTH : 0;
  depthFXPass.uniforms.tDepth.value = depthTexture;
  depthFXPass.uniforms.uResolution.value.copy(size);
  depthFXPass.uniforms.uCameraNear.value = camera.near;
  depthFXPass.uniforms.uCameraFar.value = camera.far;
  depthFXPass.uniforms.uOutlineStrength.value = state.userSettings.outline ? 1.0 : 0.0;
  depthFXPass.uniforms.uAoStrength.value = state.userSettings.ao ? 1.0 : 0.0;
  depthFXPass.uniforms.uFogStrength.value = state.userSettings.depthFog ? 1.0 : 0.0;
  composer.addPass(depthFXPass);

  const tiltShiftPass = new ShaderPass(_tiltShiftShader);
  tiltShiftPass.uniforms.tDepth.value = depthTexture;
  tiltShiftPass.uniforms.uResolution.value.copy(size);
  tiltShiftPass.uniforms.uCameraNear.value = camera.near;
  tiltShiftPass.uniforms.uCameraFar.value = camera.far;
  tiltShiftPass.enabled = state.userSettings.tiltShift;
  composer.addPass(tiltShiftPass);

  const outputPass = new ShaderPass(_srgbOutputShader);
  composer.addPass(outputPass);

  function refreshDepthFXEnabled() {
    depthFXPass.enabled =
      depthFXPass.uniforms.uBloomStrength.value > 0.001 ||
      depthFXPass.uniforms.uOutlineStrength.value > 0.001 ||
      depthFXPass.uniforms.uAoStrength.value > 0.001 ||
      depthFXPass.uniforms.uFogStrength.value > 0.001 ||
      depthFXPass.uniforms.uUnderwaterStrength.value > 0.001;
    // A tilt-only frame also reads the scene directly, without a copy pass.
    tiltShiftPass.textureID = depthFXPass.enabled ? "tDiffuse" : null;
    if (!depthFXPass.enabled) tiltShiftPass.uniforms.tDiffuse.value = depthRT.texture;
  }
  refreshDepthFXEnabled();

  return {
    composer,
    tiltShiftPass,
    depthFXPass,
    // Anything that reads depth keeps the depth pre-pass alive.
    isActive: () => tiltShiftPass.enabled || depthFXPass.enabled,
    render: (s, cam) => {
      // Render depthRT first so bloom and depth FX have a fresh depthTexture.
      const prevTarget = renderer.getRenderTarget();
      const prevAutoClear = renderer.autoClear;
      try {
        renderer.setRenderTarget(depthRT);
        renderer.clear();
        renderer.render(s, cam);
        if (depthFXPass.uniforms.uBloomStrength.value > 0.001) {
          depthFXPass.uniforms.tBloom.value = renderBloomChain(s, cam);
        }
      } finally {
        renderer.autoClear = prevAutoClear;
        renderer.setRenderTarget(prevTarget);
      }
      if (s.fog) depthFXPass.uniforms.uFogColor.value.copy(s.fog.color);
      if (depthFXPass.uniforms.uUnderwaterStrength.value > 0.001) {
        const projection = cam.projectionMatrixInverse.elements;
        depthFXPass.uniforms.uWaterRays.value.setFromMatrix4(cam.matrixWorld)
          .multiply(waterProjection.makeScale(projection[0], projection[5]))
          .multiplyScalar(1 / (state.userSettings.worldScale || 1));
      }
      outputPass.uniforms.uExposure.value = renderer.toneMappingExposure;
      composer.render();
    },
    onResize: (w, h) => {
      composer.setSize(w, h);
      const pr = renderer.getPixelRatio();
      // Bloom RT shares depth with depthRT — keep them locked at the same
      // physical-pixel size. Custom RT pins the composer's _pixelRatio to 1,
      // so we pass physical pixels directly.
      const pw = Math.max(1, Math.round(w * pr));
      const ph = Math.max(1, Math.round(h * pr));
      // bloomRT shares its depth attachment with depthRT — BOTH must resize
      // to the same physical size, or three throws "Attached DepthTexture is
      // initialized to the incorrect size" on the next bind and every frame
      // after (black canvas). setSize() disposes the GL objects; the shared
      // depth texture re-initializes at the new size on next bind.
      bloomRT.setSize(pw, ph);
      bloomMipsResize(pw, ph);
      tiltShiftPass.uniforms.uResolution.value.set(w, h);
      depthFXPass.uniforms.uResolution.value.set(w, h);
      depthRT.setSize(pw, ph);
    },
    setBloom: (on) => {
      depthFXPass.uniforms.uBloomStrength.value = on ? BLOOM_COMPOSITE_STRENGTH : 0.0;
      if (!on) depthFXPass.uniforms.tBloom.value = null;
      refreshDepthFXEnabled();
    },
    setBloomRadius: (r) => { applyBloomRadiusSetting(r); },
    setTiltShift: (on) => { tiltShiftPass.enabled = on; },
    setOutline: (on) => {
      depthFXPass.uniforms.uOutlineStrength.value = on ? 1.0 : 0.0;
      refreshDepthFXEnabled();
    },
    setAo: (on) => {
      depthFXPass.uniforms.uAoStrength.value = on ? 1.0 : 0.0;
      refreshDepthFXEnabled();
    },
    setDepthFog: (on) => {
      depthFXPass.uniforms.uFogStrength.value = on ? 1.0 : 0.0;
      refreshDepthFXEnabled();
    },
    // Match the biome's atmosphere — called from world.js on every regen.
    setDepthFogColor: (color) => {
      depthFXPass.uniforms.uFogColor.value.copy(color);
    },
    setUnderwaterTint: (color, strength) => {
      if (strength > 0.001) {
        // Fog tracks daylight. Keep a little violet light in the darkest water.
        const fog = scene.fog?.color ?? depthFXPass.uniforms.uFogColor.value;
        depthFXPass.uniforms.uUnderwaterColor.value.copy(color)
          .multiplyScalar(0.14 + 0.50 * Math.sqrt(fog.b))
          .lerp(fog, 0.10)
          .add(waterAmbient);
      }
      depthFXPass.uniforms.uUnderwaterStrength.value = THREE.MathUtils.clamp(strength, 0, 1);
      refreshDepthFXEnabled();
    },
    updateTiltShiftFocus: (focusY, focusZ) => {
      tiltShiftPass.uniforms.uFocus.value = focusY;
      if (focusZ !== undefined) {
        tiltShiftPass.uniforms.uFocusZ.value = focusZ;
      }
    },
    // Tear down every RT/material/geometry allocated by initPostFX. Latent
    // today (called once per page load), but any future re-init path (LOWFX
    // toggle, hot-reload, scene rebuild) MUST call this first or every prior
    // RT and shader leaks. The hand-rolled bloom chain (bloomRT, bloomMips[],
    // bloom materials/quad) and the depth pre-pass (depthRT + depthTexture)
    // live outside the composer, so they need explicit disposal here.
    // composer.dispose() only frees its two ping-pong RTs + copyPass, so the
    // ShaderPasses are disposed by walking composer.passes. depthRT.depthTexture
    // === depthTexture, so a single depthTexture.dispose() covers both
    // attachments.
    dispose: () => {
      for (const p of composer?.passes ?? []) p?.dispose?.();
      for (const m of bloomMips) m?.dispose?.();
      bloomMips = [];
      bloomRT?.dispose?.();
      bloomQuad?.dispose?.();          // FullScreenQuad disposes its geometry + material
      bloomDownMat?.dispose?.();
      bloomUpMat?.dispose?.();
      depthRT?.dispose?.();
      depthTexture?.dispose?.();
      composer?.dispose?.();
      // Drop the depthTexture ref so any stale consumer doesn't sample a
      // disposed texture.
      if (state.depthTexture === depthTexture) state.depthTexture = null;
    },
  };
}
