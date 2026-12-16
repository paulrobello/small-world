import * as THREE from "three";
import { state } from "../state.js";
import { jitterGeo, applyWindSway, buildLeafGeo } from "../util.js";
import {
  makeMushroomCapPBRMaterial,
  makeMushroomUndersideMaterial,
} from "../pbr.js";
import { addCapsuleNeedles, joinFloraParts, skipFloraUUIDs, pooled, applyLeafPlateWind, applyLeafPlateGradient, applyDandylionHeadWind, makeInstancedLeafBatch, shouldCastMicroFloraShadow, getDandylionFloraPalette, makeMushroomStemGeometry, makeMushroomCapGeometry, makeMushroomUndersideGeometry, enableMushroomCapShadowUnderside, addGroveMushroomFamily } from "./_shared.js";

/**
 * Builds a dandylion flora specimen: a curved wind-swayable stem, a ring of
 * base leaves, a fuzzy seed-head core, and three layered particle systems
 * (fuzz filament lines, attached spores, and slowly detaching drifting
 * spores) that together read as a dandelion puff. Glows if
 * `biome.glowFlowers` is set.
 * @param {object} biome
 * @returns {THREE.Group} tagged `userData.flowerSpotY` (local Y of the seed head, consumed by butterfly targeting via `state.flowerSpots`).
 */
export function dandylion(biome) {
    const g = new THREE.Group();
    const castMicroShadow = shouldCastMicroFloraShadow(biome);
    const DANDYLION_STEM_H = 0.92;
    const DANDYLION_WIND = 1.15;
    function dandylionStemOffset(t) {
      return new THREE.Vector3(
        Math.sin(t * Math.PI * 0.88) * 0.026,
        t * DANDYLION_STEM_H,
        Math.sin(t * Math.PI * 1.7 + 0.6) * 0.008
      );
    }
    const stemGeo = pooled("dandylion.stem.geo", () => {
      const geo = new THREE.CylinderGeometry(0.011, 0.022, DANDYLION_STEM_H, 7, 5).translate(0, DANDYLION_STEM_H / 2, 0);
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const t = pos.getY(i) / DANDYLION_STEM_H;
        const stemOffset = dandylionStemOffset(t);
        pos.setX(i, pos.getX(i) + stemOffset.x);
        pos.setZ(i, pos.getZ(i) + stemOffset.z);
      }
      pos.needsUpdate = true;
      geo.computeVertexNormals();
      return geo;
    });
    const dandyPalette = getDandylionFloraPalette(biome);
    const stemMat = pooled("dandylion.stem.mat.smooth", () =>
      applyWindSway(
        new THREE.MeshStandardMaterial({ color: dandyPalette.stem, flatShading: false, roughness: 0.88 }),
        DANDYLION_WIND
      )
    );
    const stem = new THREE.Mesh(stemGeo, stemMat);
    stem.castShadow = castMicroShadow;
    g.add(stem);

    const leafGeo = pooled("dandylion.baseleaf.geo", () => {
      const geo = buildLeafGeo({
        lengthSegs: 8,
        widthSegs: 4,
        length: 0.44,
        maxWidth: 0.132,
        minWidth: 0.010,
        profileExp: 0.54,
        taperEnd: 0.34,
        centerLift: 0.018,
        centerLiftFade: 0.42,
        tipCurlStrength: 0.045,
        tipCurlExp: 1.25,
        edgeCurlStrength: 0.018,
        centerRibLift: 0.018,
        secondaryRibLift: 0.010,
        secondaryRibFrequency: 6.0,
      });
      const { position, uv } = geo.attributes;
      const colors = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3);
      for (let i = 0; i < position.count; i++) {
        const t = uv.getY(i);
        const rib = uv.getX(i) === 0.5;
        if (Math.abs(uv.getX(i) - 0.5) === 0.5 && (t * 8) % 2) {
          position.setX(i, position.getX(i) * 0.72);
        }
        const light = 0.64 + 0.5 * t + (rib ? 0.34 : 0);
        colors.setXYZ(i, light * (rib ? 1.25 : 1), light, light * 0.86);
      }
      geo.setAttribute("color", colors);
      geo.computeVertexNormals();
      return geo;
    });
    const leafMat = pooled("dandylion.baseleaf.mat", () =>
      applyWindSway(
        new THREE.MeshStandardMaterial({
          color: dandyPalette.leaf,
          vertexColors: true,
          side: THREE.DoubleSide,
          flatShading: false,
          roughness: 0.86,
        }),
        0.72
      )
    );
    const baseLeafCount = 5;
    const leafHeightStart = 0.20;
    const leafHeightGap = 0.18 / Math.max(1, baseLeafCount - 1);
    const basis = new THREE.Matrix4();
    const rotation = new THREE.Quaternion();
    const tilt = new THREE.Euler();
    const variation = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    let leaves;
    for (let i = 0; i < baseLeafCount; i++) {
      const a = (i / baseLeafCount) * Math.PI * 2 + Math.random() * 0.35;
      const outward = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      const tipDir = outward.clone().multiplyScalar(0.96).add(new THREE.Vector3(0, -0.28, 0)).normalize();
      const yAxis = tipDir.clone().multiplyScalar(-1);
      const zAxis = new THREE.Vector3(0, 1, 0).addScaledVector(outward, 0.18);
      zAxis.addScaledVector(yAxis, -zAxis.dot(yAxis)).normalize();
      const xAxis = yAxis.clone().cross(zAxis).normalize();
      zAxis.copy(xAxis).cross(yAxis).normalize();
      basis.makeBasis(xAxis, yAxis, zAxis);

      // The batch replaces the first leaf exactly at its mesh UUID roll.
      if (i === 0) leaves = new THREE.InstancedMesh(leafGeo, leafMat, baseLeafCount);
      else skipFloraUUIDs(1);
      const attachT = leafHeightStart + i * leafHeightGap + Math.random() * 0.012;
      const attachPos = dandylionStemOffset(attachT);
      rotation.setFromRotationMatrix(basis);
      const leafPitchVariation = (Math.random() - 0.5) * 0.34;
      const leafYawVariation = (Math.random() - 0.5) * 0.18;
      const leafRollVariation = (Math.random() - 0.5) * 0.28;
      tilt.set(leafPitchVariation, leafYawVariation, leafRollVariation);
      rotation.multiply(variation.setFromEuler(tilt));
      scale.setScalar(0.82 + Math.random() * 0.28);
      leaves.setMatrixAt(i, basis.compose(attachPos, rotation, scale));
    }
    leaves.castShadow = castMicroShadow;
    g.add(leaves);
    g.userData.mergedPreviewParts = baseLeafCount - 1;

    const coreGeo = pooled("dandylion.core.geo", () =>
      new THREE.SphereGeometry(0.070, 10, 6).scale(1, 0.82, 1).translate(0, DANDYLION_STEM_H, 0)
    );
    const glow = !!biome.glowFlowers;
    const coreMat = pooled("dandylion.core.mat.smooth", () =>
      applyDandylionHeadWind(
        new THREE.MeshStandardMaterial({
          color: "#edb657",
          emissive: glow ? new THREE.Color(biome.accent).multiplyScalar(0.32) : 0x000000,
          emissiveIntensity: glow ? 0.55 : 0,
          flatShading: false,
          roughness: 0.78,
        }),
        DANDYLION_WIND,
        DANDYLION_STEM_H
      )
    );
    const core = new THREE.Mesh(coreGeo, coreMat);
    core.castShadow = castMicroShadow;
    g.add(core);

    const sporeCount = 288;
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const fuzzInnerRadius = 0.050;
    const fuzzOuterRadius = 0.194;
    const linePositions = new Float32Array(sporeCount * 2 * 3);
    const lineSeeds = new Float32Array(sporeCount * 2);
    const sporePositions = new Float32Array(sporeCount * 3);
    const sporeSeeds = new Float32Array(sporeCount);
    const sporeSizes = new Float32Array(sporeCount);
    const detachedSporeCount = 6;
    const detachedSporePositions = new Float32Array(detachedSporeCount * 3);
    const detachedSporeSeeds = new Float32Array(detachedSporeCount);
    const detachedSporeSizes = new Float32Array(detachedSporeCount);
    const v = new THREE.Vector3();
    for (let i = 0; i < sporeCount; i++) {
      const y = 1 - (i / (sporeCount - 1)) * 2;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const a = i * goldenAngle;
      const wobble = 0.90 + Math.random() * 0.20;
      v.set(Math.cos(a) * r, y * 0.92, Math.sin(a) * r).normalize();
      v.multiplyScalar(fuzzInnerRadius);
      v.toArray(linePositions, i * 6);
      linePositions[i * 6 + 1] += DANDYLION_STEM_H;
      v.multiplyScalar(fuzzOuterRadius * wobble / fuzzInnerRadius);
      v.y += DANDYLION_STEM_H;
      v.toArray(linePositions, i * 6 + 3);
      lineSeeds[i * 2] = i * 0.173;
      lineSeeds[i * 2 + 1] = i * 0.173 + 0.37;
      v.toArray(sporePositions, i * 3);
      sporeSeeds[i] = i * 0.173 + 0.71;
      sporeSizes[i] = 4.2 + Math.random() * 4.2;
    }
    for (let i = 0; i < detachedSporeCount; i++) {
      const y = 0.2 + Math.random() * 0.6;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const a = i * goldenAngle + Math.random() * 0.28;
      v.set(Math.cos(a) * r, y * 0.86, Math.sin(a) * r).normalize();
      const start = v.multiplyScalar(fuzzOuterRadius * (0.72 + Math.random() * 0.20));
      start.y += DANDYLION_STEM_H;
      detachedSporePositions.set([start.x, start.y, start.z], i * 3);
      detachedSporeSeeds[i] = Math.random();
      detachedSporeSizes[i] = 4.0 + Math.random() * 3.1;
    }

    const lineGeo = pooled("dandylion.fuzz.line.geo", () => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(linePositions, 3));
      geo.setAttribute("aSeed", new THREE.Float32BufferAttribute(lineSeeds, 1));
      return geo;
    });
    const sporeGeo = pooled("dandylion.spore.point.geo", () => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(sporePositions, 3));
      geo.setAttribute("aSeed", new THREE.Float32BufferAttribute(sporeSeeds, 1));
      geo.setAttribute("aSize", new THREE.Float32BufferAttribute(sporeSizes, 1));
      return geo;
    });
    const detachedSporeGeo = pooled("dandylion.detached.spore.point.geo", () => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(detachedSporePositions, 3));
      geo.setAttribute("aSeed", new THREE.Float32BufferAttribute(detachedSporeSeeds, 1));
      geo.setAttribute("aSize", new THREE.Float32BufferAttribute(detachedSporeSizes, 1));
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, DANDYLION_STEM_H + 0.35, 0), 12.5);
      return geo;
    });
    const fuzzVertexShader = `
      attribute float aSeed;
      uniform float uTime;
      uniform float uWindStrength;
      uniform float uFoliageWind;
      uniform float uDandylionHeadY;
      varying float vSeed;
      vec2 dandylionHeadWindOffset() {
        float windY = uDandylionHeadY;
        float windAmp = windY * windY * uWindStrength * uFoliageWind;
        vec4 wp = modelMatrix * vec4(vec3(0.0, uDandylionHeadY, 0.0), 1.0);
        float w1 = sin(uTime * 1.4 + wp.x * 0.30 + wp.z * 0.40);
        float w2 = sin(uTime * 0.9 + wp.x * 0.15 - wp.z * 0.25);
        vec2 windWorld = vec2(w1 * windAmp * 0.06, w2 * windAmp * 0.05);
        return windWorld;
      }
      void main() {
        vSeed = aSeed;
        vec3 p = position;
        p.xz += dandylionHeadWindOffset();
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `;
    const lineMat = pooled("dandylion.fuzz.line.mat", () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: state.windUniforms.uTime,
          uWindStrength: { value: DANDYLION_WIND },
          uFoliageWind: state.windUniforms.uFoliageWind,
          uDandylionHeadY: { value: DANDYLION_STEM_H },
          uColor: { value: new THREE.Color("#f9f0d8") },
          uOpacity: { value: glow ? 0.46 : 0.34 },
        },
        vertexShader: fuzzVertexShader,
        fragmentShader: `
          uniform vec3 uColor;
          uniform float uOpacity;
          varying float vSeed;
          void main() {
            float twinkle = 0.84 + 0.16 * sin(vSeed * 11.0);
            gl_FragColor = vec4(uColor * twinkle, uOpacity);
          }
        `,
        transparent: true,
        depthWrite: false,
      })
    );
    const sporeMat = pooled("dandylion.spore.point.mat", () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: state.windUniforms.uTime,
          uWindStrength: { value: DANDYLION_WIND },
          uFoliageWind: state.windUniforms.uFoliageWind,
          uDandylionHeadY: { value: DANDYLION_STEM_H },
          uColor: { value: new THREE.Color("#fff8e8") },
          uOpacity: { value: glow ? 0.58 : 0.44 },
        },
        vertexShader: fuzzVertexShader.replace(
          "void main() {",
          "attribute float aSize;\nvoid main() {"
        ).replace(
          "gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);",
          "vec4 mv = modelViewMatrix * vec4(p, 1.0);\n        gl_Position = projectionMatrix * mv;\n        gl_PointSize = aSize;"
        ),
        fragmentShader: `
          uniform vec3 uColor;
          uniform float uOpacity;
          varying float vSeed;
          void main() {
            vec2 c = gl_PointCoord - 0.5;
            float d = length(c);
            if (d > 0.5) discard;
            float soft = 1.0 - smoothstep(0.07, 0.5, d);
            float tuft = 1.0 - smoothstep(0.0, 0.065, min(abs(c.x), abs(c.y)));
            soft = mix(soft, sqrt(soft), tuft);
            float twinkle = 0.82 + 0.18 * sin(vSeed * 13.0);
            gl_FragColor = vec4(uColor * twinkle, soft * uOpacity);
          }
        `,
        transparent: true,
        depthWrite: false,
      })
    );
    const detachedSporeMat = pooled("dandylion.detached.spore.point.mat", () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: state.windUniforms.uTime,
          uWindStrength: { value: DANDYLION_WIND },
          uFoliageWind: state.windUniforms.uFoliageWind,
          uDandylionHeadY: { value: DANDYLION_STEM_H },
          uColor: { value: new THREE.Color("#fffaf0") },
          uOpacity: { value: glow ? 0.62 : 0.48 },
        },
        vertexShader: `
          attribute float aSeed;
          attribute float aSize;
          uniform float uTime;
          uniform float uWindStrength;
          uniform float uFoliageWind;
          uniform float uDandylionHeadY;
          varying float vSeed;
          varying float vDriftAlpha;
          void main() {
            vSeed = aSeed;
            float cycle = fract(uTime * 0.037 + aSeed);
            float rise = smoothstep(0.03, 0.18, cycle);
            float fade = rise * (1.0 - smoothstep(0.62, 0.96, cycle)) * uFoliageWind;
            vec4 headWp = modelMatrix * vec4(vec3(0.0, uDandylionHeadY, 0.0), 1.0);
            vec2 windDir = normalize(vec2(
              0.72 + sin(headWp.z * 0.23 + aSeed * 8.0) * 0.28,
              0.44 + cos(headWp.x * 0.19 + aSeed * 7.0) * 0.24
            ));
            vec3 p = position;
            float lift = smoothstep(0.0, 0.72, cycle);
            vec2 crossWind = vec2(-windDir.y, windDir.x);
            float lateralLane = (fract(aSeed * 17.0) - 0.5) * 0.055;
            float forwardGust = 0.92 + 0.16 * sin(aSeed * 37.0);
            float modelScale = max(length(modelMatrix[0].xyz), 0.001);
            float travel = 10.0 / modelScale;
            p.xz += windDir * cycle * cycle * forwardGust * uWindStrength * uFoliageWind * travel;
            p.xz += crossWind * lateralLane * lift * uFoliageWind;
            p.y += cycle * (0.18 + sin(aSeed * 19.0) * 0.045);
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            gl_PointSize = aSize * (1.0 - cycle * 0.35);
            vDriftAlpha = fade;
          }
        `,
        fragmentShader: `
          uniform vec3 uColor;
          uniform float uOpacity;
          varying float vSeed;
          varying float vDriftAlpha;
          void main() {
            vec2 c = gl_PointCoord - 0.5;
            float d = length(c);
            if (d > 0.5) discard;
            float soft = 1.0 - smoothstep(0.08, 0.5, d);
            float twinkle = 0.86 + 0.14 * sin(vSeed * 41.0);
            gl_FragColor = vec4(uColor * twinkle, soft * uOpacity * vDriftAlpha);
          }
        `,
        transparent: true,
        depthWrite: false,
      })
    );
    const fuzzLines = new THREE.LineSegments(lineGeo, lineMat);
    const spores = new THREE.Points(sporeGeo, sporeMat);
    const detachedSpores = new THREE.Points(detachedSporeGeo, detachedSporeMat);
    fuzzLines.renderOrder = 1;
    spores.renderOrder = 2;
    detachedSpores.renderOrder = 3;
    g.add(fuzzLines);
    g.add(spores);
    g.add(detachedSpores);

    g.userData.flowerSpotY = DANDYLION_STEM_H;
    return g;
}
/**
 * @param {number} radius
 * @param {number} length
 * @returns {THREE.CapsuleGeometry}
 */
function cactusRibs(radius, length) {
  const geo = new THREE.CapsuleGeometry(radius, length, 2, 12);
  const { position, uv } = geo.attributes;
  const colors = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3);
  const foot = new THREE.Color("#274f3c");
  const tip = new THREE.Color("#99bf62");
  const tint = new THREE.Color();
  for (let i = 0; i < position.count; i++) {
    const t = uv.getY(i);
    const groove = Math.round(uv.getX(i) * 12) % 2 && t > 0 && t < 1;
    if (groove) {
      position.setX(i, position.getX(i) * 0.92);
      position.setZ(i, position.getZ(i) * 0.92);
    }
    tint.copy(foot).lerp(tip, t * t).multiplyScalar(groove ? 0.64 : 1);
    colors.setXYZ(i, tint.r, tint.g, tint.b);
  }
  geo.setAttribute("color", colors);
  return geo;
}

/**
 * Builds a cactus flora specimen: a capsule body with needle instances
 * (`addCapsuleNeedles`) plus 0–2 randomly-rolled angled arms, each also
 * needled.
 * @returns {THREE.Group}
 */
export function cactus() {
    const g = new THREE.Group();
    const m = pooled("cactus.mat", () =>
      new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.8 })
    );
    const bodyGeo = pooled("cactus.body.geo", () => cactusRibs(0.18, 0.7));
    const body = new THREE.Mesh(bodyGeo, m);
    body.position.y = 0.52;
    body.castShadow = true;
    g.add(body);
    const needles = addCapsuleNeedles(body, 0.18, 0.7);
    g.add(needles);
    g.userData.mergedPreviewParts = 0;
    if (Math.random() > 0.4) {
      const armGeo = pooled("cactus.arm1.geo", () => cactusRibs(0.1, 0.4));
      const arm = new THREE.Mesh(armGeo, m);
      arm.position.set(0.22, 0.7, 0);
      arm.rotation.z = -0.91;
      arm.castShadow = true;
      g.add(arm);
      addCapsuleNeedles(arm, 0.1, 0.4, needles);
      g.userData.mergedPreviewParts++;
    }
    if (Math.random() > 0.5) {
      const armGeo = pooled("cactus.arm2.geo", () => cactusRibs(0.1, 0.35));
      const arm = new THREE.Mesh(armGeo, m);
      arm.position.set(-0.22, 0.55, 0);
      arm.rotation.z = 1.07;
      arm.castShadow = true;
      g.add(arm);
      addCapsuleNeedles(arm, 0.1, 0.35, needles);
      g.userData.mergedPreviewParts++;
    }
    return g;
}
/**
 * Builds a mushroom flora specimen: a curved wind-swayable stem, a hemisphere
 * cap (accent-colored with per-instance hue/light/sat jitter) and a matching
 * underside disc, plus an optional cluster of baby mushrooms/spores via
 * `addGroveMushroomFamily`.
 * @param {object} biome
 * @returns {THREE.Group} tagged `userData.capTopY` (local Y of the cap apex — consumed by world.js to register an accurate flier perch spot) and `userData.perchWind` (`{ strength, localY }`, the wind-sway params a perched flier should inherit).
 */
export function mushroom(biome) {
    const g = new THREE.Group();
    // Stem geo is shifted so its base sits at y=0 (mesh at the origin) — that
    // makes applyWindSway's y² bend anchor at the ground and grow toward the
    // cap. Cap and underside use the same shared wind strength so they
    // translate along with the stem's top instead of warping on their own:
    // their geometry spans only ~0.2 in y near the stem's top, so windY² is
    // nearly uniform across each piece and the cap reads as rigid.
    const MUSH_WIND = 0.9;
    const STEM_TOP = 0.35;
    const rimY = STEM_TOP + 0.01;
    const capRadius = 0.308;
    const capHeight = 0.198;
    const rimSegments = 12;
    const stemGeo = pooled("mushroom.stem.geo", () =>
      makeMushroomStemGeometry(STEM_TOP, { baseRadius: 0.095, topRadius: 0.066, bulbRadius: 0.040, radialSegments: 7, heightSegments: 5 })
    );
    const stemMat = pooled("mushroom.stem.mat.smooth", () =>
      applyWindSway(
        new THREE.MeshStandardMaterial({ color: "#f1e8d8" }),
        MUSH_WIND
      )
    );
    const undersideMat = pooled("mushroom.underside.mat.lit", () =>
      applyWindSway(makeMushroomUndersideMaterial(), MUSH_WIND)
    );
    const stem = new THREE.Mesh(stemGeo, stemMat);
    stem.castShadow = true;
    g.add(stem);
    const capGeo = pooled("mushroom.cap.geo", () =>
      makeMushroomCapGeometry(capRadius, capHeight, rimY, rimSegments)
    );
    const capColor = new THREE.Color(biome.accent).offsetHSL(
      (Math.random() - 0.5) * 0.06,
      (Math.random() - 0.5) * 0.15,
      (Math.random() - 0.5) * 0.10
    );
    const capMat = applyWindSway(
      makeMushroomCapPBRMaterial({ color: capColor, vertexColors: true, roughness: 0.6 }),
      MUSH_WIND
    );
    enableMushroomCapShadowUnderside(capMat);
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.castShadow = true;
    g.add(cap);
    // Underside disc — closes the hemisphere so looking up under the cap
    // from first-person stroll doesn't see through into empty space.
    const undersideGeo = pooled("mushroom.underside.geo", () =>
      makeMushroomUndersideGeometry(capRadius, capRadius, rimY, rimSegments, { bevelDrop: 0.012, innerRimInset: 0.925 })
    );
    const underside = new THREE.Mesh(undersideGeo, undersideMat);
    g.add(underside);
    g.userData.capTopY = rimY + capHeight;
    g.userData.perchWind = { strength: MUSH_WIND, localY: g.userData.capTopY };
    addGroveMushroomFamily(g, biome, { radius: 0.42, count: 2, capY: g.userData.capTopY });
    return g;
}
/**
 * Builds a fern flora specimen: several angled fronds (thin cylinder stems)
 * radiating from the base, each carrying paired leaflets along its length
 * plus a tip leaflet, all wind-swayable.
 * @param {object} biome
 * @returns {THREE.Group}
 */
export function fern(biome) {
    const g = new THREE.Group();
    const castMicroShadow = shouldCastMicroFloraShadow(biome);
    const stemMat = pooled("fern.frond.stem.mat", () =>
      applyWindSway(
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(biome.ground[0]).offsetHSL(0, 0.04, -0.06),
          flatShading: false,
          roughness: 0.92,
        }),
        1.0
      )
    );
    const leafMat = pooled("fern.frond.leaflet.mat", () => {
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(biome.ground[1] ?? biome.ground[0]).offsetHSL(0, 0.10, 0.02),
        vertexColors: true,
        side: THREE.DoubleSide,
        flatShading: false,
        roughness: 0.84,
      });
      // Combined frond and leaflet tilt can make the X axis almost vertical.
      // Bound the inverse XZ scale in applyWindSway with its squared height term.
      mat.defines.WIND_LOCAL_HEIGHT = "position.y * min(1.0, 2.0 * length(instanceMatrix[0].xz))";
      return applyWindSway(mat, 1.45);
    });
    const stemBend = (t) => 0.032 * t ** 3;
    const stemGeo = pooled("fern.frond.stem.geo", () => {
      const geo = new THREE.CylinderGeometry(0.007, 0.014, 1, 5, 4);
      const { position } = geo.attributes;
      for (let i = 0; i < position.count; i++) {
        position.setZ(i, position.getZ(i) + stemBend(position.getY(i) + 0.5));
      }
      geo.computeVertexNormals();
      return geo;
    });
    const leafletGeo = pooled("fern.frond.leaflet.geo", () => {
      const geo = buildLeafGeo({
        lengthSegs: 8,
        widthSegs: 4,
        length: 0.18,
        maxWidth: 0.030,
        minWidth: 0.003,
        profileExp: 0.72,
        taperEnd: 0.28,
        centerLift: 0.006,
        centerLiftFade: 0.45,
        tipCurlStrength: 0.045,
        tipCurlExp: 2.2,
        edgeCurlStrength: 0.012,
        centerRibLift: 0.004,
        secondaryRibLift: 0.0025,
        secondaryRibFrequency: 5.8,
      });
      geo.rotateZ(Math.PI);
      const { uv } = geo.attributes;
      const colors = new THREE.BufferAttribute(new Float32Array(uv.count * 3), 3);
      for (let i = 0; i < uv.count; i++) {
        const t = uv.getY(i);
        const side = uv.getX(i) * 2 - 1;
        const rib = side === 0 ? 0.26 * Math.sin(Math.PI * t) : 0;
        const light = 0.68 + t * 0.55 + side * 0.09 + rib;
        colors.setXYZ(i, light * (0.88 + t * 0.28 + rib), light, light * (1.06 - t * 0.28));
      }
      geo.setAttribute("color", colors);
      return geo;
    });
    const yAxis = new THREE.Vector3(0, 1, 0);
    const fronds = 5 + Math.floor(Math.random() * 3);
    const basis = new THREE.Matrix4();
    const pose = new THREE.Matrix4();
    const rotation = new THREE.Quaternion();
    const tilt = new THREE.Euler();
    const position = new THREE.Vector3();
    const size = new THREE.Vector3();
    // The two batches take the first frond group's and first stem's UUID slots.
    const stems = new THREE.InstancedMesh(stemGeo, stemMat, fronds);
    let leaves;
    let leafCount = 0;
    for (let i = 0; i < fronds; i++) {
      if (i > 0) skipFloraUUIDs(1);
      const a = (i / fronds) * Math.PI * 2 + (Math.random() - 0.5) * 0.42;
      const lean = 0.40 + Math.random() * 0.34;
      const frondLength = 0.44 + Math.random() * 0.20;
      const dir = new THREE.Vector3(
        Math.cos(a) * Math.sin(lean),
        Math.cos(lean),
        Math.sin(a) * Math.sin(lean)
      ).normalize();
      basis.makeRotationFromQuaternion(rotation.setFromUnitVectors(yAxis, dir));
      basis.setPosition(Math.cos(a) * 0.025, 0, Math.sin(a) * 0.025);
      pose.makeScale(1, frondLength, 1).setPosition(0, frondLength * 0.5, 0);
      stems.setMatrixAt(i, pose.premultiply(basis));
      if (i === 0) leaves = new THREE.InstancedMesh(leafletGeo, leafMat, fronds * 13);
      else skipFloraUUIDs(1);

      const leafletPairs = 5 + Math.floor(Math.random() * 2);
      for (let j = 0; j < leafletPairs; j++) {
        const t = (j + 1) / (leafletPairs + 1);
        const height = 0.14 + t * 0.70;
        const leafletScale = 0.72 + t * 0.46 + Math.random() * 0.08;
        for (const side of [-1, 1]) {
          skipFloraUUIDs(1); // Former per-leaf transform object.
          position.set(side * (0.006 + t * 0.010), frondLength * height, stemBend(height) + (Math.random() - 0.5) * 0.010);
          tilt.z = side * (0.82 + t * 0.34 + Math.random() * 0.12);
          tilt.y = side * (0.10 + Math.random() * 0.18);
          tilt.x = -0.14 + t * 0.20 + (Math.random() - 0.5) * 0.08;
          pose.compose(position, rotation.setFromEuler(tilt), size.setScalar(leafletScale));
          leaves.setMatrixAt(leafCount++, pose.premultiply(basis));
        }
      }

      skipFloraUUIDs(1); // Former per-frond leaf batch.
      const tipZ = (Math.random() - 0.5) * 0.16;
      const tipX = 0.08 + Math.random() * 0.10;
      const scale = 0.80 + Math.random() * 0.16;
      position.set(0, frondLength * 0.90, stemBend(0.90));
      pose.compose(position, rotation.setFromEuler(tilt.set(tipX, 0, tipZ)), size.setScalar(scale));
      leaves.setMatrixAt(leafCount++, pose.premultiply(basis));
    }
    leaves.count = leafCount;
    stems.castShadow = leaves.castShadow = castMicroShadow;
    g.add(stems, leaves);
    g.userData.mergedPreviewParts = 2 * (fronds - 1);
    g.userData.mergedPreviewGroups = fronds;
    return g;
}
/**
 * @param {{accent: string}} biome
 * @returns {THREE.Group} A fan of violet rushes with warm cattail heads.
 */
export function reed(biome) {
    const g = new THREE.Group();
    const mat = pooled("reed.mat", () =>
      applyWindSway(new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true }), 1.6)
    );
    const root = new THREE.Color("#443259");
    const leaf = new THREE.Color("#bd98d8");
    const seed = new THREE.Color(biome.accent).lerp(new THREE.Color("#f0945d"), 0.45);
    const pollen = seed.clone().lerp(new THREE.Color("#fff4c7"), 0.6);
    const count = 5 + Math.floor(Math.random() * 4);
    const parts = [];
    let mesh;
    for (let i = 0; i < count; i++) {
      const h = 0.6 + Math.random() * 0.5;
      const head = i % 3 === 0;
      const profile = head
        ? [[0.021, 0], [0.013, 0.78], [0.045, 0.81], [0.043, 0.96], [0, 1]]
        : [[0.024, 0], [0.037, 0.56], [0, 1]];
      const geo = new THREE.LatheGeometry(profile.map(([r, t]) => new THREE.Vector2(r, t)), head ? 5 : 3);
      if (i === 0) mesh = new THREE.Mesh(geo, mat);
      else skipFloraUUIDs(1);
      const x = (Math.random() - 0.5) * 0.18;
      const z = (Math.random() - 0.5) * 0.18;
      const lean = (Math.random() - 0.5) * 0.3;
      const angle = i * Math.PI * 2 / count;
      const p = geo.attributes.position;
      const colors = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3);
      const color = new THREE.Color();
      for (let j = 0; j < p.count; j++) {
        const t = p.getY(j);
        const spread = (head ? 0.10 : 0.24) * t * t;
        p.setXYZ(j, p.getX(j) + x + t * lean + spread * Math.cos(angle),
          t * (head ? 0.36 + 0.7 * h : 0.83 * h), p.getZ(j) + z + spread * Math.sin(angle));
        if (head && t > 0.8) color.lerpColors(seed, pollen, (t - 0.81) / 0.19);
        else color.lerpColors(root, leaf, t);
        colors.setXYZ(j, color.r, color.g, color.b);
      }
      geo.deleteAttribute("uv");
      geo.setAttribute("color", colors);
      parts.push(geo);
    }
    mesh.geometry = joinFloraParts(parts);
    mesh.geometry.computeVertexNormals();
    g.add(mesh);
    return g;
}

/**
 * @param {{accent: string, underside: string}} biome
 * @returns {THREE.Group} Folded ribbons scaled together by water depth.
 */
export function seaweed(biome) {
    const g = new THREE.Group();
    const SEAWEED_BASE_HEIGHT = 0.8;
    const SEAWEED_SEGMENTS = 6;
    const base = new THREE.Color(biome.underside || "#3aa8b8");
    const tips = [
      new THREE.Color(biome.accent).lerp(new THREE.Color("#ffcf9c"), 0.34),
      base.clone().lerp(new THREE.Color("#8efac9"), 0.70),
    ];
    const mat = pooled("seaweed.mat", () => {
      // The former alternating blade materials consumed two UUIDs on a cold pool.
      skipFloraUUIDs(1);
      return applyWindSway(new THREE.MeshStandardMaterial({
        vertexColors: true, side: THREE.DoubleSide, flatShading: true, roughness: 0.75,
      }), 2.2);
    });
    const count = 4 + Math.floor(Math.random() * 4);
    const parts = [];
    let mesh;
    for (let i = 0; i < count; i++) {
      const h = SEAWEED_BASE_HEIGHT * (0.78 + Math.random() * 0.22);
      const w = 0.055 + Math.random() * 0.035;
      const geo = new THREE.PlaneGeometry(w, h, 2, SEAWEED_SEGMENTS);
      const bow = (Math.random() - 0.5) * 2;
      if (i === 0) mesh = new THREE.Mesh(geo, mat);
      else skipFloraUUIDs(1);
      const a = (i / count) * Math.PI * 2 + Math.random() * 0.5;
      const lean = (Math.random() - 0.5) * 0.45;
      const p = geo.attributes.position;
      const colors = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3);
      const color = new THREE.Color();
      for (let j = 0; j < p.count; j++) {
        const t = geo.attributes.uv.getY(j);
        const side = j % 3 - 1;
        const width = w * (0.08 + 0.75 * Math.sin(Math.PI * t ** 1.4));
        const wave = Math.sin(t * Math.PI * 2 + a);
        const x = side * width + bow * 0.06 * wave * t;
        const z = 0.08 + (0.14 + lean) * t * t + width * (side ? 0.32 * side * wave : 0.36);
        p.setXYZ(j, x * Math.sin(a) + z * Math.cos(a), t * h, z * Math.sin(a) - x * Math.cos(a));
        color.lerpColors(base, tips[i % 2], t * t).multiplyScalar((side ? 0.54 : 0.78) + 0.46 * t);
        colors.setXYZ(j, color.r, color.g, color.b);
      }
      geo.deleteAttribute("uv");
      geo.setAttribute("color", colors);
      parts.push(geo);
    }
    mesh.geometry = joinFloraParts(parts);
    mesh.geometry.computeVertexNormals();
    g.add(mesh);
    g.userData.surfaceReachRange = [0.5, 0.95];
    g.userData.baseHeight = SEAWEED_BASE_HEIGHT;
    return g;
}
/**
 * Builds a small non-instanced grass-tuft flora specimen (distinct from the
 * biome-wide instanced grass field in src/grass.js): a handful of tapered
 * wind-swayable cone blades scattered near the origin.
 * @param {object} biome
 * @returns {THREE.Group}
 */
export function grass(biome) {
    const g = new THREE.Group();
    const mat = pooled("grass.mat", () =>
      applyWindSway(
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(biome.ground[2]).offsetHSL(0, 0, -0.1),
          flatShading: true,
        }),
        1.8
      )
    );
    const count = 3 + Math.floor(Math.random() * 4);
    for (let i = 0; i < count; i++) {
      const blade = new THREE.Mesh(
        new THREE.ConeGeometry(0.04, 0.3 + Math.random() * 0.2, 3),
        mat
      );
      blade.position.set(
        (Math.random() - 0.5) * 0.2,
        0.15,
        (Math.random() - 0.5) * 0.2
      );
      blade.rotation.z = (Math.random() - 0.5) * 0.6;
      g.add(blade);
    }
    return g;
}
/**
 * Builds a cupped rosette with coral-tipped leaves and a central bud.
 * @param {object} biome
 * @returns {THREE.Group}
 */
export function beachsucculent(biome) {
    const g = new THREE.Group();
    const leafMat = pooled("beachsucculent.leaf.mat", () =>
      applyWindSway(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          flatShading: true,
          roughness: 0.8,
        }),
        0.7
      )
    );
    const budMat = pooled("beachsucculent.bud.mat", () =>
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(biome.accent).lerp(new THREE.Color("#fff2b3"), 0.35),
        flatShading: true,
        roughness: 0.65,
      })
    );
    const leafGeo = pooled("beachsucculent.leaf.geo", () => {
      const geo = jitterGeo(new THREE.IcosahedronGeometry(0.11, 0), 0.025);
      const base = new THREE.Color(biome.underside || biome.fog);
      const mint = base.clone().lerp(new THREE.Color("#d7fff3"), 0.55);
      const blush = new THREE.Color(biome.accent);
      const p = geo.attributes.position;
      const colors = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3);
      const color = new THREE.Color();
      for (let i = 0; i < p.count; i++) {
        const t = p.getZ(i) / 0.22 + 0.5;
        p.setXYZ(i, p.getX(i) * (0.57 + 0.38 * t), p.getY(i) * 0.40 + 0.06 * t * t, p.getZ(i) * 1.46);
        color.lerpColors(base, mint, t).lerp(blush, Math.max(0, (t - 0.70) * 2.7));
        colors.setXYZ(i, color.r, color.g, color.b);
      }
      geo.computeVertexNormals();
      return geo.setAttribute("color", colors);
    });
    const leaves = 6 + Math.floor(Math.random() * 3);
    const matrix = new THREE.Matrix4();
    let rosette;
    for (let i = 0; i < leaves; i++) {
      const a = (i / leaves) * Math.PI * 2 + Math.random() * 0.25;
      if (i === 0) rosette = new THREE.InstancedMesh(leafGeo, leafMat, leaves);
      else skipFloraUUIDs(1);
      const tilt = 0.16 + Math.random() * 0.25;
      matrix.makeRotationFromEuler(new THREE.Euler(-tilt, Math.PI / 2 - a, 0, "YXZ"));
      matrix.setPosition(Math.cos(a) * 0.12, 0.063, Math.sin(a) * 0.12);
      rosette.setMatrixAt(i, matrix);
    }
    rosette.castShadow = true;
    g.add(rosette);
    const bud = new THREE.Mesh(jitterGeo(new THREE.IcosahedronGeometry(0.09, 0), 0.02), budMat);
    bud.position.y = 0.135;
    bud.scale.set(1.1, 1.14, 1.1);
    bud.castShadow = true;
    g.add(bud);
    return g;
}
/**
 * Builds a berry bush flora specimen: a domed hemisphere of instanced leaf
 * plates (three shade variants plus matching dark outline shells, wind-swept
 * and gradient-shaded via `applyLeafPlateWind`/`applyLeafPlateGradient`) with
 * a random per-bush berry color variant scattered as small glossy spheres
 * poking through the foliage (rejecting placements too close to an existing
 * berry).
 * @param {object} biome
 * @returns {THREE.Group}
 */
export function berrybush(biome) {
    const g = new THREE.Group();
    const castMicroShadow = shouldCastMicroFloraShadow(biome);
    const palette = biome.leafballTreePalette?.leaves ?? biome.ground;

    // --- Leaf plates (layered dome, like the leafball tree but smaller/bushy) ---
    const leafMats = [
      pooled("berrybush.leaf.mat.shadow", () =>
        applyLeafPlateWind(
          applyLeafPlateGradient(
            new THREE.MeshStandardMaterial({
              color: new THREE.Color(palette[0]).multiplyScalar(0.78),
              side: THREE.DoubleSide,
              flatShading: true,
              roughness: 0.82,
            }),
            { tipLift: 0.22, baseShade: 0.25, veinShade: 0.18, sideShade: 0.24 }
          ),
          0.14
        )
      ),
      pooled("berrybush.leaf.mat.mid", () =>
        applyLeafPlateWind(
          applyLeafPlateGradient(
            new THREE.MeshStandardMaterial({
              color: new THREE.Color(palette[1]),
              side: THREE.DoubleSide,
              flatShading: true,
              roughness: 0.78,
            }),
            { tipLift: 0.28, baseShade: 0.22, veinShade: 0.16, sideShade: 0.26 }
          ),
          0.16
        )
      ),
      pooled("berrybush.leaf.mat.light", () =>
        applyLeafPlateWind(
          applyLeafPlateGradient(
            new THREE.MeshStandardMaterial({
              color: new THREE.Color(palette[1]).lerp(new THREE.Color(palette[2]), 0.60),
              side: THREE.DoubleSide,
              flatShading: true,
              roughness: 0.82,
            }),
            { tipLift: 0.20, baseShade: 0.18, veinShade: 0.14, sideShade: 0.22 }
          ),
          0.15
        )
      ),
    ];

    // Wider, rounder leaf shape for bush foliage (not the teardrop leaf of the tree)
    const leafGeo = pooled("berrybush.leaf.geo", () =>
      buildLeafGeo({
        lengthSegs: 5,
        widthSegs: 3,
        length: 0.28,
        maxWidth: 0.165,
        minWidth: 0.005,
        profileExp: 0.55,
        taperEnd: null,
        centerLift: 0.028,
        centerLiftFade: 0.3,
        tipCurlStrength: 0.040,
        tipCurlExp: 1.3,
        edgeCurlStrength: 0.028,
      })
    );
    const leafOutlineGeo = pooled("berrybush.leaf.outline.geo", () => {
      const geo = leafGeo.clone();
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        pos.setX(i, pos.getX(i) * 1.08);
        pos.setZ(i, pos.getZ(i) - 0.004);
      }
      pos.needsUpdate = true;
      geo.computeVertexNormals();
      return geo;
    });
    const leafOutlineMat = pooled("berrybush.leaf.outline.mat", () =>
      applyLeafPlateWind(
        new THREE.MeshBasicMaterial({
          name: "berrybush.leaf.outline.mat",
          color: "#0e1e12",
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        }),
        0.14
      )
    );

    // Bush dome placement: hemisphere centered at (0, 0.30, 0)
    const bushCenter = new THREE.Vector3(0, 0.30, 0);
    const bushRadius = new THREE.Vector3(0.34, 0.28, 0.34);
    const up = new THREE.Vector3(0, 1, 0);
    const basis = new THREE.Matrix4();
    const matrix = new THREE.Matrix4();
    const scaleVec = new THREE.Vector3();
    const leafBuckets = leafMats.map(() => []);

    const orientLeaf = (leaf, normal, shingleLift = 0.08) => {
      const tangentDown = up.clone().sub(normal.clone().multiplyScalar(up.dot(normal)));
      if (tangentDown.lengthSq() < 0.0001) tangentDown.set(0, 0, 1);
      tangentDown.normalize().multiplyScalar(-1);
      const faceNormal = normal.clone().addScaledVector(tangentDown, shingleLift).normalize();
      const yAxis = tangentDown.clone().multiplyScalar(-1);
      const xAxis = yAxis.clone().cross(faceNormal).normalize();
      basis.makeBasis(xAxis, yAxis, faceNormal);
      leaf.quaternion.setFromRotationMatrix(basis);
    };

    // Dome rows — upper hemisphere only, tighter than the tree
    const addLeafRing = ({ count, phi, shell = 1, scale = 0.7, matIndex = 1, phase = 0, lift = 0.10 }) => {
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + phase + (Math.random() - 0.5) * 0.06;
        const normal = new THREE.Vector3(
          Math.sin(phi) * Math.cos(a),
          Math.cos(phi),
          Math.sin(phi) * Math.sin(a)
        ).normalize();
        const leaf = new THREE.Object3D();
        leaf.position.set(
          bushCenter.x + normal.x * bushRadius.x * shell,
          bushCenter.y + normal.y * bushRadius.y * shell,
          bushCenter.z + normal.z * bushRadius.z * shell
        );
        orientLeaf(leaf, normal, lift);
        leaf.rotateX(0.02 + lift * 0.15);
        leaf.rotateZ((Math.random() - 0.5) * 0.10);
        const s = scale * (0.90 + Math.random() * 0.20);
        scaleVec.set(s * 0.96, s * 1.12, s);
        matrix.compose(leaf.position, leaf.quaternion, scaleVec);
        leafBuckets[matIndex].push(matrix.clone());
      }
    };

    // Cap cluster — tight rosette with tips converging at center.
    // Use orientLeaf with a tilted normal so the tangent is valid near the pole.
    const capCount = 4;
    const capY = bushCenter.y + bushRadius.y * 1.18;
    const capBaseR = 0.02;
    for (let i = 0; i < capCount; i++) {
      const a = (i / capCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.04;
      // Normal mostly up but tilted outward enough for a valid tangent
      const capNormal = new THREE.Vector3(
        Math.cos(a) * 0.35,
        1.0,
        Math.sin(a) * 0.35
      ).normalize();
      const leaf = new THREE.Object3D();
      leaf.position.set(
        bushCenter.x + Math.cos(a) * capBaseR,
        capY,
        bushCenter.z + Math.sin(a) * capBaseR
      );
      orientLeaf(leaf, capNormal, 0.44);
      const s = 0.45 * (0.92 + Math.random() * 0.16);
      scaleVec.set(s * 0.96, s * 1.12, s);
      matrix.compose(leaf.position, leaf.quaternion, scaleVec);
      leafBuckets[1].push(matrix.clone());
    }
    // Dome rings (upper hemisphere phi 0..PI/2)
    const rowCounts = [7, 9, 12, 12, 9, 13];
    for (let row = 0; row < rowCounts.length; row++) {
      const t = row / (rowCounts.length - 1);
      const phi = 0.20 + t * 1.35;
      const rowScale = 0.68 + Math.sin((1 - t) * Math.PI * 0.5) * 0.12;
      const matIndex = row === 0 ? 2 : row > 3 ? 0 : 1;
      const rowLift = row === 0 ? 0.28 : 0.18 - t * 0.08;
      addLeafRing({
        count: rowCounts[row],
        phi,
        shell: 1.05 - t * 0.08 + (Math.random() - 0.5) * 0.02,
        scale: rowScale,
        matIndex,
        phase: (row % 2) * (Math.PI / rowCounts[row]),
        lift: rowLift,
      });
    }

    const outline = makeInstancedLeafBatch(leafOutlineGeo, leafOutlineMat, leafBuckets.flat(), false);
    skipFloraUUIDs(leafBuckets.length - 1);
    outline.renderOrder = -1;
    g.add(outline);
    for (let i = 0; i < leafBuckets.length; i++) {
      const leaves = makeInstancedLeafBatch(leafGeo, leafMats[i], leafBuckets[i], castMicroShadow);
      if (leaves) g.add(leaves);
    }

    // --- Shiny berries with per-bush color variation ---
    // Pick a berry color variant per bush
    const BERRY_PALETTES = [
      { color: "#e63946", hsl: [0.98, 0.72, 0.45] },   // bright red
      { color: "#d62839", hsl: [0.97, 0.65, 0.40] },   // deep crimson
      { color: "#f4845f", hsl: [0.06, 0.80, 0.58] },   // coral-orange
      { color: "#9b2335", hsl: [0.95, 0.60, 0.32] },   // dark wine
      { color: "#ff6b6b", hsl: [0.0, 0.78, 0.62] },    // cherry pink
      { color: "#c1440e", hsl: [0.06, 0.72, 0.35] },   // burnt orange
      { color: "#8b1a4a", hsl: [0.92, 0.65, 0.30] },   // plum
      { color: "#e85d75", hsl: [0.95, 0.72, 0.55] },    // rose
    ];
    const berryVariant = BERRY_PALETTES[Math.floor(Math.random() * BERRY_PALETTES.length)];
    const berryBaseColor = new THREE.Color(berryVariant.color);

    const berryMat = pooled("berrybush.berry.mat." + berryVariant.color, () =>
      new THREE.MeshStandardMaterial({
        color: berryBaseColor,
        vertexColors: true,
        roughness: 0.18,
        metalness: 0.05,
      })
    );
    const berryGeo = pooled("berrybush.berry.geo", () => {
      const geo = new THREE.SphereGeometry(0.038, 8, 6);
      const pos = geo.attributes.position;
      const colors = [];
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i) / 0.038;
        if (y > 0.99) pos.setY(i, 0.026);
        const light = y > 0.99 ? 0.25 : 0.93 + y * 0.44;
        colors.push(light, light, light * (1 - y * 0.22));
      }
      geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
      geo.computeVertexNormals();
      return geo;
    });

    // Place berries on the dome surface so they poke out between leaves.
    // Reject placements that overlap an existing berry (min center-to-center gap).
    const berryCount = 12 + Math.floor(Math.random() * 12);
    const berryR = 0.37; // just outside the leaf shell so berries read on the surface
    const minBerryGap = 0.15; // minimum distance between berry centers
    const berryPositions = [];
    let berries;
    for (let i = 0; i < berryCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const elev = 0.1 + Math.random() * 1.47;
      const c = Math.cos(elev);
      const s = Math.sin(elev);
      const bx = Math.cos(a) * c * berryR;
      const by = 0.30 + s * berryR * 0.85;
      const bz = Math.sin(a) * c * berryR;
      // Skip if too close to an existing berry
      const tooClose = berryPositions.some(p =>
        (p.x - bx) ** 2 + (p.y - by) ** 2 + (p.z - bz) ** 2 < minBerryGap * minBerryGap
      );
      if (tooClose) continue;
      berryPositions.push({ x: bx, y: by, z: bz });
      // Each accepted fruit consumed a mesh UUID before its size roll.
      if (berries) skipFloraUUIDs(1);
      else berries = new THREE.InstancedMesh(berryGeo, berryMat, berryCount);
      const bs = 0.85 + Math.random() * 0.20;
      matrix.makeScale(bs, bs, bs).setPosition(bx, by, bz);
      berries.setMatrixAt(berryPositions.length - 1, matrix);
    }
    berries.count = berryPositions.length;
    berries.castShadow = castMicroShadow;
    berries.computeBoundingSphere();
    g.add(berries);
    return g;
}
