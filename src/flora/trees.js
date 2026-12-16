import * as THREE from "three";
import { jitterGeo, applyWindSway, TRUNK, buildLeafGeo } from "../util.js";
import {
  makeLeafballTreeLeafPBRMaterial,
  makeLeafballTreeTrunkPBRMaterial,
} from "../pbr.js";
import { pooled, joinFloraParts, skipFloraUUIDs, applyLeafPlateWind, applyLeafPlateGradient, makeInstancedLeafBatch, shouldUseLeafballCanopyShadowProxy, makeLeafballCanopyShadowProxy, getLeafballTreePalette } from "./_shared.js";

/**
 * Builds a simple low-poly tree: a trunk cylinder and a single jittered
 * icosahedron canopy with wind sway applied.
 * Registered in `FLORA_BUILDERS` under the `"tree"` key.
 * @param {object} biome - Biome config; reads `biome.ground[0]` for the canopy tint.
 * @returns {THREE.Group} Mesh-local group (trunk + canopy), no userData.
 */
export function tree(biome) {
    const g = new THREE.Group();
    const trunkGeo = pooled("tree.trunk.geo", () =>
      new THREE.CylinderGeometry(0.13, 0.18, 1.1, 6).translate(0, 0.55, 0)
    );
    const trunkMat = pooled("tree.trunk.mat", () =>
      new THREE.MeshStandardMaterial({ color: TRUNK, flatShading: true, roughness: 1 })
    );
    const trunk = new THREE.Mesh(trunkGeo, trunkMat);
    trunk.castShadow = true;
    g.add(trunk);
    // Canopy geometry is pre-positioned so transformed.y measures height above
    // the ground rather than the canopy's center. With windAmp = y²·strength,
    // the bottom of the canopy stays put and only the top tilts — the whole
    // crown reads as bending in the wind rather than just smearing upward.
    const leafGeo = pooled("tree.leaves.geo", () => {
      const geo = jitterGeo(new THREE.IcosahedronGeometry(0.75, 0), 0.12);
      geo.scale(1, 1.15, 1);
      geo.translate(0, 1.45, 0);
      return geo;
    });
    const leafMat = pooled("tree.leaves.mat", () =>
      applyWindSway(
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(biome.ground[0]).offsetHSL(0, 0.05, 0.08),
          flatShading: true,
          roughness: 0.85,
        }),
        0.18
      )
    );
    const leaves = new THREE.Mesh(leafGeo, leafMat);
    leaves.castShadow = true;
    g.add(leaves);
    return g;
}

/**
 * All levels share vertices, normals and wind anchors. The intermediate
 * grid skips two columns on either flank but retains the narrow central rib.
 * @param {object} profile
 * @returns {THREE.BufferGeometry}
 */
function buildCanopyLeaf(profile) {
  const geo = buildLeafGeo({
    ...profile,
    widthSegs: 8,
    centerRibLift: 0.030,
    secondaryRibLift: 0.018,
    secondaryRibFrequency: 8.5,
  });
  return addLeafDetailRanges(geo, profile.lengthSegs, 9);
}

/**
 * Both surfaces follow the same edge and spine samples at island scale.
 * @param {THREE.BufferGeometry} geo
 * @param {number} rows
 * @param {number} stride - vertices per row, 9 for the fill or 3 for the outline
 */
function addLeafDetailRanges(geo, rows, stride) {
  const indices = Array.from(geo.index.array);
  const full = indices.length;
  function appendGrid(columns, step) {
    const dy = stride * step;
    for (let row = 0; row < rows; row += step) {
      for (let i = 1; i < columns.length; i++) {
        const a = row * stride + columns[i - 1];
        const b = row * stride + columns[i];
        indices.push(a, a + dy, b, b, a + dy, b + dy);
      }
    }
  }
  if (stride === 9) {
    geo.userData.detailCount = full;
    appendGrid([0, 3, 4, 5, 8], 1);
  }
  geo.userData.farStart = indices.length;
  appendGrid([0, (stride - 1) / 2, stride - 1], 2);
  geo.setIndex(indices);
  geo.setDrawRange(0, full);
  return geo;
}

const leafViewCenter = new THREE.Vector3();
const leafViewport = new THREE.Vector4();

/**
 * @this {THREE.InstancedMesh}
 * @param {THREE.Camera} camera
 */
function selectLeafDetail(renderer, _scene, camera) {
  // Sample the common tree origin so all bands and the outline switch together.
  leafViewCenter.setFromMatrixPosition(this.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
  const depth = camera.isOrthographicCamera ? 1 : Math.max(0.001, -leafViewCenter.z);
  const pixels = 0.21 * this.matrixWorld.getMaxScaleOnAxis() * camera.projectionMatrix.elements[5]
    * renderer.getCurrentViewport(leafViewport).height / depth;
  const { geometry } = this;
  if (pixels < 21) {
    const start = geometry.userData.farStart;
    geometry.setDrawRange(start, geometry.index.count - start);
  } else if (pixels < 52 && geometry.userData.detailCount) {
    useCoarseLeafDetail.call(this);
  }
}

// Three passes geometry in different argument slots for color and shadow draws.
/** @this {THREE.InstancedMesh} */
function useCoarseLeafDetail() {
  const { geometry } = this;
  const start = geometry.userData.detailCount;
  geometry.setDrawRange(start, geometry.userData.farStart - start);
}

// Pooled geometry must be back at full detail for picking and sibling draws.
/** @this {THREE.InstancedMesh} */
function restoreLeafDetail() {
  const { geometry } = this;
  geometry.setDrawRange(0, geometry.userData.detailCount ?? geometry.userData.farStart);
}

/**
 * Paint the grain in straight cylinder space before bending the trunk.
 * @param {THREE.CylinderGeometry} geometry
 * @returns {THREE.CylinderGeometry}
 */
function paintLeafballBark(geometry) {
  const { position } = geometry.attributes;
  const colors = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3);
  for (let i = 0; i < position.count; i++) {
    const t = 0.5 + position.getY(i) / geometry.parameters.height;
    const angle = Math.atan2(position.getZ(i), position.getX(i));
    const grain = Math.sin(3 * angle + 1.6 * t) * 0.11 + Math.cos(5 * angle - 3 * t) * 0.06;
    const light = 0.78 + 0.17 * t + grain + 0.05 * Math.sin(t * 8 + angle);
    colors.setXYZ(i, light + 0.08 * t, light, light * (1.08 - 0.18 * t));
  }
  return geometry.setAttribute("color", colors);
}

/**
 * Builds a large rounded canopy tree assembled from hundreds of individually
 * oriented, instanced leaf plates (plus matching outline plates and 5 support
 * branches) arranged in concentric rings over a hemisphere, shingled so upper
 * rows overlap lower ones.
 * Registered in `FLORA_BUILDERS` under the `"leafballtree"` key.
 * @param {object} biome - Biome config; passed to `getLeafballTreePalette` for
 *   trunk/leaf/outline tints, and to `shouldUseLeafballCanopyShadowProxy` to decide
 *   whether the per-leaf instances cast shadows or a single low-cost proxy volume does.
 * @returns {THREE.Group} Mesh-local group (trunk, instanced branches, a single
 *   outline batch and three leaf bands). `userData.obstacleTopY` is the canopy's
 *   top world-Y offset above ground, consumed by the air-passing obstacle filter.
 */
export function leafballtree(biome) {
    const g = new THREE.Group();
    const palette = getLeafballTreePalette(biome);
    const trunkMat = pooled("leafballtree.trunk.mat", () =>
      makeLeafballTreeTrunkPBRMaterial({
        color: palette.trunk,
        flatShading: false,
        roughness: 0.95,
        vertexColors: true,
      })
    );
    const trunkGeo = pooled("leafballtree.trunk.geo", () => {
      const geo = paintLeafballBark(new THREE.CylinderGeometry(0.12, 0.24, 1.45, 12, 12)).translate(0, 0.725, 0);
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        const t = y / 1.45;
        const bend = Math.sin(t * Math.PI) * 0.07;
        const taperTwist = Math.sin(t * Math.PI * 2.2) * 0.026;
        pos.setX(i, pos.getX(i) + bend);
        pos.setZ(i, pos.getZ(i) + taperTwist);
      }
      geo.computeVertexNormals();
      return geo;
    });
    const trunk = new THREE.Mesh(trunkGeo, trunkMat);
    const leafballtreeTrunkHeightMul = 1 + Math.random() * 0.25;
    const canopyYOffset = 1.45 * (leafballtreeTrunkHeightMul - 1);
    trunk.scale.y = leafballtreeTrunkHeightMul;
    trunk.castShadow = true;
    g.add(trunk);

    const leafMats = [
      pooled("leafballtree.leaf.mat.shadow", () =>
        applyLeafPlateWind(
          applyLeafPlateGradient(
            makeLeafballTreeLeafPBRMaterial({
              color: palette.leaves[0],
              side: THREE.DoubleSide,
              flatShading: false,
              roughness: 0.82,
            }),
            { tipLift: 0.08, baseShade: 0.12, veinShade: 0.18, sideShade: 0.11, ribShade: 0.26 }
          ),
          0.10
        )
      ),
      pooled("leafballtree.leaf.mat.mid", () =>
        applyLeafPlateWind(
          applyLeafPlateGradient(
            makeLeafballTreeLeafPBRMaterial({
              color: palette.leaves[1],
              side: THREE.DoubleSide,
              flatShading: false,
              roughness: 0.78,
            }),
            { tipLift: 0.10, baseShade: 0.10, veinShade: 0.20, sideShade: 0.12, ribShade: 0.28 }
          ),
          0.13
        )
      ),
      pooled("leafballtree.leaf.mat.light", () =>
        applyLeafPlateWind(
          applyLeafPlateGradient(
            makeLeafballTreeLeafPBRMaterial({
              color: palette.leaves[2],
              side: THREE.DoubleSide,
              flatShading: false,
              roughness: 0.82,
            }),
            { tipLift: 0.045, baseShade: 0.08, veinShade: 0.16, sideShade: 0.10, ribShade: 0.24 }
          ),
          0.12
        )
      ),
    ];
    // Curved, anchored leaf. Local y=0 is the upper attachment point and
    // local -Y is the tip. Local +Z bows outward, so upper-row tips sit in
    // front of lower-row bases like overlapping shingles.
    const leafProfile = {
      lengthSegs: 14,
      length: 0.42,
      maxWidth: 0.165,
      minWidth: 0.006,
      profileExp: 0.72,
      taperEnd: 0.16,
      centerLift: 0.012,
      centerLiftFade: 0.35,
      tipCurlStrength: 0.060,
      tipCurlExp: 1.45,
      edgeCurlStrength: 0.010,
    };
    const leafGeo = pooled("leafballtree.leaf.geo", () => buildCanopyLeaf(leafProfile));
    const leafOutlineGeo = pooled("leafballtree.leaf.outline.geo", () => {
      // The unlit backing only needs both edges and a spine. Match every
      // length sample so the contour stays registered as the tip flutters.
      const geo = buildLeafGeo({ ...leafProfile, widthSegs: 2 });
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        pos.setX(i, pos.getX(i) * 1.075);
        pos.setY(i, y < 0 ? y * 1.04 : y);
        pos.setZ(i, pos.getZ(i) - 0.006);
      }
      return addLeafDetailRanges(geo, leafProfile.lengthSegs, 3);
    });
    const leafOutlineMat = pooled("leafballtree.leaf.outline.mat", () =>
      applyLeafPlateWind(
        new THREE.MeshBasicMaterial({
          name: "leafballtree.leaf.outline.mat",
          color: palette.outline.clone().lerp(new THREE.Color(palette.leaves[0]), 0.32),
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        }),
        0.12
      )
    );

    const canopyCenter = new THREE.Vector3(0, 1.46 + canopyYOffset, 0);
    const canopyRadius = new THREE.Vector3(0.88, 0.68, 0.88);
    const useCanopyShadowProxy = shouldUseLeafballCanopyShadowProxy(biome);
    const up = new THREE.Vector3(0, 1, 0);
    const basis = new THREE.Matrix4();
    const leafBuckets = leafMats.map(() => []);
    const matrix = new THREE.Matrix4();
    const scaleVec = new THREE.Vector3();
    const orientLeaf = (leaf, normal, shingleLift = 0.10) => {
      const tangentDown = up.clone().sub(normal.clone().multiplyScalar(up.dot(normal)));
      if (tangentDown.lengthSq() < 0.0001) tangentDown.set(0, 0, 1);
      tangentDown.normalize().multiplyScalar(-1);
      // Point each teardrop down the dome, then tip its face slightly outward.
      // That shingle lift gives rows visible overlap without leaf planes
      // slicing through each other like a flat shell.
      const faceNormal = normal.clone().addScaledVector(tangentDown, shingleLift).normalize();
      // ShapeGeometry leaf tip is local -Y; map local -Y to tangentDown so
      // upper leaves point down over lower leaves, not underneath them.
      const yAxis = tangentDown.clone().multiplyScalar(-1);
      const xAxis = yAxis.clone().cross(faceNormal).normalize();
      basis.makeBasis(xAxis, yAxis, faceNormal);
      leaf.quaternion.setFromRotationMatrix(basis);
    };

    const rowCounts = [9, 14, 18, 22, 26, 26, 24, 20, 17, 13, 10];
    const addLeafRing = ({ count, phi, shell = 1, scale = 0.8, matIndex = 1, phase = 0, lift = 0.12, yOffset = 0, pitchOffset = 0 }) => {
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + phase + (Math.random() - 0.5) * 0.04;
        const normal = new THREE.Vector3(
          Math.sin(phi) * Math.cos(a),
          Math.cos(phi),
          Math.sin(phi) * Math.sin(a)
        ).normalize();
        const leaf = new THREE.Object3D();
        leaf.position.set(
          canopyCenter.x + normal.x * canopyRadius.x * shell,
          canopyCenter.y + normal.y * canopyRadius.y * shell + yOffset,
          canopyCenter.z + normal.z * canopyRadius.z * shell
        );
        orientLeaf(leaf, normal, lift);
        leaf.rotateX(0.02 + lift * 0.18 + pitchOffset);
        leaf.rotateZ((Math.random() - 0.5) * 0.08);
        const s = scale * (0.92 + Math.random() * 0.16);
        scaleVec.set(s * 0.94, s * 1.18, s);
        matrix.compose(leaf.position, leaf.quaternion, scaleVec);
        leafBuckets[matIndex].push(matrix.clone());
      }
    };

    const topHighlightRows = 3;
    const topMotionTuckRows = 4;
    const topMotionTuckAngle = -(0.045 + THREE.MathUtils.degToRad(2));
    const firstTopRowBackoffAngle = THREE.MathUtils.degToRad(2);
    addLeafRing({ count: 6, phi: 0.07, shell: 0.54, scale: 0.72, matIndex: 2, phase: 0.18, lift: 0.32, yOffset: 0.40, pitchOffset: topMotionTuckAngle });
    const earlyRowPhaseOffsets = [0.16, 0.48, -0.08, 0.31];
    let staggerPhase = earlyRowPhaseOffsets[earlyRowPhaseOffsets.length - 1] + Math.PI / rowCounts[earlyRowPhaseOffsets.length - 1];
    for (let row = 0; row < rowCounts.length; row++) {
      const t = row / (rowCounts.length - 1);
      const phi = 0.18 + t * 2.50;
      const rowScale = 0.76 + Math.sin((1 - t) * Math.PI * 0.5) * 0.16;
      const matIndex = row < topHighlightRows ? 2 : row > 6 ? 0 : 1;
      const rowPhase = row < earlyRowPhaseOffsets.length ? earlyRowPhaseOffsets[row] : staggerPhase;
      addLeafRing({
        count: rowCounts[row],
        phi,
        shell: 1.09 - t * 0.15 + (Math.random() - 0.5) * 0.01,
        scale: rowScale,
        matIndex,
        phase: rowPhase,
        lift: row === rowCounts.length - 2 ? 0.48 - t * 0.08 : row === rowCounts.length - 1 ? 0.35 - t * 0.08 : 0.22 - t * 0.10,
        pitchOffset: row === 0 ? topMotionTuckAngle + firstTopRowBackoffAngle : row < topMotionTuckRows ? topMotionTuckAngle : 0,
      });
      if (row >= earlyRowPhaseOffsets.length) staggerPhase += Math.PI / rowCounts[row];
    }

    const outline = makeInstancedLeafBatch(leafOutlineGeo, leafOutlineMat, leafBuckets.flat(), false);
    outline.renderOrder = -1;
    outline.onBeforeRender = selectLeafDetail;
    outline.onAfterRender = restoreLeafDetail;
    g.add(outline);
    skipFloraUUIDs(leafBuckets.length - 1);
    const [shadow, mid, light] = palette.leaves.map((color) => new THREE.Color(color));
    const leafTint = new THREE.Color();
    const warmth = new THREE.Color();
    for (let i = 0; i < leafBuckets.length; i++) {
      const leaves = makeInstancedLeafBatch(leafGeo, leafMats[i], leafBuckets[i], !useCanopyShadowProxy);
      if (!leaves) continue;
      leaves.onBeforeRender = selectLeafDetail;
      leaves.onAfterRender = restoreLeafDetail;
      if (leaves.castShadow) {
        leaves.onBeforeShadow = useCoarseLeafDetail;
        leaves.onAfterShadow = restoreLeafDetail;
      }
      // Instance colors carry the full palette blend. Each material keeps
      // its own specular tint, shading and wind without tinting it twice.
      leaves.material.color.set(0xffffff);
      for (let j = 0; j < leaves.count; j++) {
        const m = leafBuckets[i][j].elements;
        const tone = 0.65 * Math.sin(m[12] * 6 + m[13] * 4 + m[14] * 3) + 0.35 * Math.cos(j * 2.4);
        const height = (m[13] - canopyCenter.y) / canopyRadius.y + tone * 0.10;
        leafTint.copy(shadow).lerp(mid, THREE.MathUtils.smoothstep(height, -0.60, 0.05))
          .lerp(light, THREE.MathUtils.smoothstep(height, 0.39, 1.03));
        warmth.setRGB(1 + tone * 0.21, 1 + tone * 0.11, 1 - tone * 0.08);
        leaves.setColorAt(j, leafTint.multiply(warmth));
      }
      g.add(leaves);
    }
    if (useCanopyShadowProxy) {
      g.add(makeLeafballCanopyShadowProxy(canopyCenter, canopyRadius));
    }

    const branchGeo = pooled("leafballtree.branch.geo", () =>
      paintLeafballBark(new THREE.CylinderGeometry(0.045, 0.075, 1, 6))
    );
    const branches = new THREE.InstancedMesh(branchGeo, trunkMat, 5);
    const branchRotation = new THREE.Quaternion();
    const yAxis = new THREE.Vector3(0, 1, 0);
    const branchReach = 0.62;
    const minLeafMotionGap = 0.20;
    const branchTipRadius = Math.min(branchReach, canopyRadius.x - minLeafMotionGap);
    for (let i = 0; i < branches.count; i++) {
      const a = (i / branches.count) * Math.PI * 2 + 0.24;
      const start = new THREE.Vector3(0.03 * Math.cos(a), 1.10 + canopyYOffset + i * 0.025, 0.03 * Math.sin(a));
      const end = new THREE.Vector3(Math.cos(a) * branchTipRadius, 1.34 + canopyYOffset + (i % 2) * 0.10, Math.sin(a) * branchTipRadius);
      const delta = end.clone().sub(start);
      scaleVec.set(1, delta.length(), 1);
      branchRotation.setFromUnitVectors(yAxis, delta.normalize());
      branches.setMatrixAt(i, matrix.compose(start.lerp(end, 0.5), branchRotation, scaleVec));
    }
    branches.castShadow = true;
    g.add(branches);
    skipFloraUUIDs(branches.count - 1);
    g.userData.mergedPreviewParts = (leafBuckets.length - 1) + (branches.count - 1);
    g.userData.obstacleTopY = 2.25 + canopyYOffset;
    return g;
}
/**
 * Builds a simple stacked-cone pine tree (trunk + 3-4 tapering cone tiers).
 * Registered in `FLORA_BUILDERS` under the `"pine"` key.
 * @param {object} biome - Biome config; reads `biome.accent` for the cone tint.
 * @returns {THREE.Group} Mesh-local group (trunk + cone tiers), no userData.
 */
export function pine(biome) {
    const g = new THREE.Group();
    // Pine is built so every piece's local y matches its height above ground:
    // trunk geo translated up by half its height, each cone tier translated to
    // its final stack position, and every mesh placed at y=0. Both trunkMat
    // and coneMat share the same wind strength so the entire silhouette sways
    // as one shape, with applyWindSway's y² term giving the downward falloff
    // (trunk barely moves, top cone moves most).
    const PINE_WIND = 0.18;
    const trunkGeo = pooled("pine.trunk.geo", () =>
      new THREE.CylinderGeometry(0.08, 0.12, 0.4, 6).translate(0, 0.2, 0)
    );
    const trunkMat = pooled("pine.trunk.mat", () =>
      applyWindSway(
        new THREE.MeshStandardMaterial({ color: TRUNK, flatShading: true }),
        PINE_WIND
      )
    );
    const trunk = new THREE.Mesh(trunkGeo, trunkMat);
    trunk.castShadow = true;
    g.add(trunk);
    const coneMat = pooled("pine.cone.mat", () =>
      applyWindSway(
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(biome.accent).lerp(new THREE.Color("#0d2c1f"), 0.35),
          flatShading: true,
        }),
        PINE_WIND
      )
    );
    const tiers = 3 + Math.floor(Math.random() * 2);
    for (let i = 0; i < tiers; i++) {
      const coneGeo = pooled("pine.cone.geo." + i, () =>
        new THREE.ConeGeometry(0.65 - i * 0.13, 0.65, 6).translate(0, 0.45 + i * 0.42, 0)
      );
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.castShadow = true;
      g.add(cone);
    }
    return g;
}
/**
 * Builds a snow-covered pine using stacked low-poly bough "skirts" (custom
 * BufferGeometry with a scalloped snow rim) rather than simple cones, with an
 * `aSnow` vertex attribute driving a snow-mask shader patched into each bough
 * material's `onBeforeCompile`.
 * Registered in `FLORA_BUILDERS` under the `"snowpine"` key.
 * @param {object} biome - Biome config; reads `biome.accent` for the bough green tint.
 * @returns {THREE.Group} Mesh-local group (trunk + 4 bough tiers). `userData.obstacleTopY`
 *   is the tree's collision-top height above ground.
 */
export function snowpine(biome) {
    const g = new THREE.Group();
    // Snow-covered pine — stacked low-poly bough skirts with scalloped snow
    // rims, closer to the chunky frozen-forest reference than simple cones.
    const PINE_WIND = 0.18;
    const boughSegments = 28;
    const coneGreen = new THREE.Color(biome.accent).lerp(new THREE.Color("#0b5749"), 0.68);

    const trunkGeo = pooled("snowpine.trunk.geo", () =>
      new THREE.CylinderGeometry(0.075, 0.13, 0.62, 6).translate(0, 0.31, 0)
    );
    const trunkMat = pooled("snowpine.trunk.mat", () =>
      applyWindSway(
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(TRUNK).lerp(new THREE.Color("#8ba4b8"), 0.12),
          flatShading: true,
        }),
        PINE_WIND
      )
    );
    const trunk = new THREE.Mesh(trunkGeo, trunkMat);
    trunk.castShadow = true;
    g.add(trunk);

    function applySnowMaskShader(material) {
      material.userData.snowpineSnowShader = true;
      material.customProgramCacheKey = () => "snowpine";
      material.onBeforeCompile = (shader) => {
        shader.uniforms.uSnowColor = { value: new THREE.Color("#e4edf7") };
        shader.vertexShader = shader.vertexShader
          .replace(
            "#include <common>",
            "#include <common>\nattribute float aSnow;\nvarying float vSnow;"
          )
          .replace(
            "#include <begin_vertex>",
            "#include <begin_vertex>\nvSnow = aSnow;"
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <common>",
            "#include <common>\nuniform vec3 uSnowColor;\nvarying float vSnow;"
          )
          .replace(
            "#include <color_fragment>",
            `#include <color_fragment>
            float snowMask = smoothstep(0.43, 0.54, vSnow);
            vec3 snow = uSnowColor * mix(vec3(0.54, 0.72, 0.91), vec3(1.0), vSnow);
            diffuseColor.rgb = mix(diffuseColor.rgb, snow, snowMask);`
          );
      };
      return material;
    }

    const boughMat = pooled("snowpine.bough.mat", () =>
      applyWindSway(
        applySnowMaskShader(
          new THREE.MeshStandardMaterial({
            color: 0xffffff,
            flatShading: false,
            roughness: 0.82,
            vertexColors: true,
          })
        ),
        PINE_WIND
      )
    );

    function makeBoughGeometry(radius, height, tierY, tier) {
      const topY = tierY + height * 0.52;
      const skirtY = tierY - height * 0.32;
      const vertices = [];
      const snowMask = [];
      const colors = [];
      const innerRing = [];
      const outerRing = [];
      const undersideRing = [];
      function pushVertex(x, y, z, snow, color) {
        const index = vertices.length / 3;
        vertices.push(x, y, z);
        snowMask.push(snow);
        colors.push(color.r, color.g, color.b);
        return index;
      }
      const recess = coneGreen.clone().multiplyScalar(0.42);
      const tip = coneGreen.clone().lerp(new THREE.Color("#60b59b"), 0.34);
      const apex = pushVertex(0, topY, 0, tier === 3 ? 1 : 0, recess);
      const undersideCenter = pushVertex(0, skirtY + height * 0.02, 0, 0, recess);
      for (let j = 0; j < boughSegments; j++) {
        const a = (j / boughSegments) * Math.PI * 2 + tier * 0.79;
        const drift = Math.sin(3 * a + tier) * 0.045 + Math.cos(5 * a) * 0.025;
        const point = j % 2 === 0;
        const innerR = radius * ((point ? 0.79 : 0.70) + drift);
        const outerR = radius * ((point ? 1.05 : 0.94) + drift);
        const innerY = skirtY + height * (0.115 + drift);
        const outerY = skirtY - height * ((point ? 0.14 : 0.035) + drift);
        const ox = Math.cos(a) * outerR;
        const oz = Math.sin(a) * outerR;
        innerRing.push(pushVertex(Math.cos(a) * innerR, innerY, Math.sin(a) * innerR, (point ? 0.34 : 0.08) + drift, point ? tip : coneGreen));
        outerRing.push(pushVertex(ox, outerY, oz, point ? 1 : 0.76, tip));
        undersideRing.push(pushVertex(ox, outerY, oz, 0, coneGreen));
      }
      const indices = [];
      for (let j = 0; j < boughSegments; j++) {
        const next = (j + 1) % boughSegments;
        const innerA = innerRing[j];
        const innerB = innerRing[next];
        const outerA = outerRing[j];
        const outerB = outerRing[next];
        indices.push(
          apex, innerB, innerA,
          innerA, innerB, outerB,
          innerA, outerB, outerA
        );
      }
      for (let j = 0; j < boughSegments; j++) {
        const next = (j + 1) % boughSegments;
        const underA = undersideRing[j];
        const underB = undersideRing[next];
        indices.push(undersideCenter, underA, underB);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
      geo.setAttribute("aSnow", new THREE.Float32BufferAttribute(snowMask, 1));
      geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
      geo.setIndex(indices);
      geo.userData.snowpineUpperFaceCount = boughSegments * 3;
      geo.computeVertexNormals();
      return geo;
    }

    const tiers = 4;
    const boughGeo = pooled("snowpine.bough.geo", () =>
      joinFloraParts(Array.from({ length: tiers }, (_, i) =>
        makeBoughGeometry(0.82 - i * 0.115, 0.62 - i * 0.03, 0.48 + i * 0.36, i)
      ))
    );
    const bough = new THREE.Mesh(boughGeo, boughMat);
    skipFloraUUIDs(tiers - 1);
    bough.castShadow = true;
    bough.userData.snowpinePart = "bough";
    bough.userData.zigZagPoints = boughSegments;
    g.add(bough);

    g.userData.obstacleTopY = 1.95;
    return g;
}
