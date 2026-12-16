import * as THREE from "three";
import { jitterGeo, applyWindSway, replaceOrWarn } from "../util.js";
import { withSeededRandom } from "../seed.js";
import { BLOOM_LAYER } from "../postfx.js";
import {
  makeDeadTreePBRMaterial,
  makeFlyerNestPBRMaterial,
  makeMushroomCapPBRMaterial,
  makeMushroomUndersideMaterial,
} from "../pbr.js";
import { pooled, getFlyerNestPalette, makeMushroomStemGeometry, makeMushroomCapGeometry, makeMushroomUndersideGeometry, enableMushroomCapShadowUnderside, addGroveMushroomFamily, skipFloraUUIDs, joinFloraParts } from "./_shared.js";

/**
 * Builds a woven bird's-nest structure — a bowl + twig ring + radial twigs — that
 * fliers can land in.
 * Registered in `FLORA_BUILDERS` under the `"flyer_nest"` key.
 * @param {object} biome - Biome config; passed to `getFlyerNestPalette` for base/light twig tints.
 * @returns {THREE.Group} Mesh-local group. `userData.capTopY` is the local-Y of the nest rim
 *   (obstacle-avoidance reference), `userData.obstacleTopY` is the collision-top height, and
 *   `userData.perchRadius` is the landing radius consumed by the flier perch-selection logic
 *   in `src/fauna/creature.js` (flyer_nest perches are searched globally and preferred over
 *   other perch kinds — see CLAUDE.md "Flier landing system").
 */
export function flyer_nest(biome) {
    const g = new THREE.Group();
    const FLYER_NEST_PERCH_RADIUS = 0.612;
    const nestPalette = getFlyerNestPalette(biome);
    const nestColor = nestPalette.base;
    const bowlMat = makeFlyerNestPBRMaterial({
      color: nestColor,
      flatShading: true,
      roughness: 0.96,
      side: THREE.DoubleSide,
    });
    const mat = makeFlyerNestPBRMaterial({
      color: nestColor,
      flatShading: true,
      roughness: 0.96,
    });
    const twigMat = makeFlyerNestPBRMaterial({
      color: nestPalette.light,
      flatShading: true,
      roughness: 0.94,
    });
    twigMat.color.set(0xffffff);
    const outerRingGeo = pooled("flyer_nest.outerRing.geo", () => {
      const geo = new THREE.TorusGeometry(0.558, 0.252, 6, 18);
      geo.rotateX(Math.PI / 2);
      geo.scale(1, 0.62, 1);
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        if (p.getY(i) < -0.01) p.setY(i, -0.185);
      }
      geo.computeVertexNormals();
      return geo;
    });
    const innerBowlGeo = pooled("flyer_nest.innerBowl.geo", () => {
      const geo = new THREE.CircleGeometry(0.558, 18);
      geo.rotateX(-Math.PI / 2);
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const z = pos.getZ(i);
        const r = Math.min(1, Math.sqrt(x * x + z * z) / 0.558);
        pos.setY(i, 0.117 + r * r * 0.108);
      }
      pos.needsUpdate = true;
      geo.computeVertexNormals();
      return geo;
    });
    const bowl = new THREE.Mesh(innerBowlGeo, bowlMat);
    bowl.castShadow = true;
    bowl.receiveShadow = true;
    g.add(bowl);
    const ring = new THREE.Mesh(outerRingGeo, mat);
    ring.position.y = 0.225;
    ring.castShadow = true;
    ring.receiveShadow = true;
    g.add(ring);

    const twigGeo = pooled("flyer_nest.twig.geo", () =>
      new THREE.CylinderGeometry(0.029, 0.058, 1, 4)
    );
    const up = new THREE.Vector3(0, 1, 0);
    const position = new THREE.Vector3();
    const rotation = new THREE.Quaternion();
    const twist = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const matrix = new THREE.Matrix4();
    let twigs;
    const straw = new THREE.Color("#ffdc95");
    const dark = twigMat.map ? nestColor.clone().lerp(new THREE.Color("#e7b68b"), 0.72) : nestColor;
    const light = nestPalette.light.lerp(straw, twigMat.map ? 0.8 : 0.35);
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2 + (Math.random() - 0.5) * 0.20;
      const len = 0.342 + Math.random() * 0.306;
      const radius = 0.47 + Math.random() * 0.21;
      const slope = (i % 2 ? 1 : -1) * (0.06 + Math.random() * 0.04);
      const tangent = new THREE.Vector3(-Math.sin(a), slope, Math.cos(a)).normalize();
      if (i === 0) {
        twigs = new THREE.InstancedMesh(twigGeo, twigMat, 18);
        twigs.castShadow = true;
        g.add(twigs);
      } else {
        skipFloraUUIDs(1);
      }
      position.set(Math.cos(a) * radius, 0.316 + Math.random() * 0.016, Math.sin(a) * radius);
      rotation.setFromUnitVectors(up, tangent);
      rotation.multiply(twist.setFromAxisAngle(up, (Math.random() - 0.5) * 0.65));
      scale.setScalar(0.9 + Math.random() * 0.25);
      scale.y = len;
      twigs.setMatrixAt(i, matrix.compose(position, rotation, scale));
      twigs.setColorAt(i, i % 4 === 1 || i % 7 === 3 ? light : dark);
    }

    g.userData.capTopY = 0.387;
    g.userData.obstacleTopY = 0.432;
    g.userData.perchRadius = FLYER_NEST_PERCH_RADIUS;
    return g;
}
/**
 * @param {THREE.CylinderGeometry} geo
 * @returns {THREE.CylinderGeometry}
 */
function weatheredWood(geo) {
  const { position, normal } = geo.attributes;
  const colors = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3);
  for (let i = 0; i < position.count; i++) {
    const exposed = normal.getY(i) > 0.99;
    const light = position.getY(i) > 0 ? 1.28 : 0.64;
    if (exposed) colors.setXYZ(i, 2.8, 2.1, 1.7);
    else colors.setXYZ(i, light, light, light);
  }
  geo.setAttribute("color", colors);
  return geo;
}

/**
 * Builds a bare, leafless trunk with four splayed branches.
 * Registered in `FLORA_BUILDERS` under the `"deadtree"` key.
 * @param {object} biome - Biome config; reads `biome.cliff` for the bark tint.
 * @returns {THREE.Group} Mesh-local group (trunk + 4 instanced branches), no userData.
 */
export function deadtree(biome) {
    const g = new THREE.Group();
    const mat = pooled("deadtree.mat.smooth", () =>
      makeDeadTreePBRMaterial({
        color: new THREE.Color(biome.cliff).offsetHSL(0, -0.1, 0.05),
        flatShading: false,
        vertexColors: true,
        roughness: 0.98,
      })
    );
    const trunkGeo = pooled("deadtree.trunk.geo", () =>
      weatheredWood(new THREE.CylinderGeometry(0.06, 0.15, 1.2, 5))
    );
    const branchGeo = pooled("deadtree.branch.geo", () => {
      const geo = weatheredWood(new THREE.CylinderGeometry(0.017, 0.046, 0.45, 4));
      // The branch root is buried in the trunk.
      geo.setIndex(Array.from(geo.index.array.slice(0, geo.groups[2].start)));
      geo.clearGroups();
      return geo.translate(0, 0.225, 0);
    });
    const trunk = new THREE.Mesh(trunkGeo, mat);
    trunk.position.y = 0.6;
    trunk.rotation.z = (Math.random() - 0.5) * 0.15;
    trunk.castShadow = true;
    g.add(trunk);
    const branches = new THREE.InstancedMesh(branchGeo, mat, 4);
    const rotation = new THREE.Euler(0, 0, 0, "YXZ");
    const matrix = new THREE.Matrix4();
    const scale = new THREE.Vector3();
    for (let i = 0; i < branches.count; i++) {
      if (i) skipFloraUUIDs(1);
      const yaw = Math.random() * Math.PI * 2;
      const tilt = 0.5 + Math.random() * 0.7;
      rotation.set(tilt, yaw, 0);
      matrix.makeRotationFromEuler(rotation).scale(scale.set(1, 1.21 - i * 0.13, 1));
      matrix.setPosition(0, 0.13 + i * 0.13, 0);
      branches.setMatrixAt(i, matrix);
    }
    branches.castShadow = true;
    trunk.add(branches);
    g.userData.mergedPreviewParts = branches.count - 1;
    return g;
}

/**
 * @param {object} biome
 * @returns {THREE.BufferGeometry}
 */
function crystalGeometry(biome) {
  let cached = true;
  const geometry = pooled("crystal.geo", () => {
    cached = false;
    const geo = new THREE.CylinderGeometry(1, 0.72, 1.44, 4).translate(0, 0.72, 0);
    const p = geo.attributes.position;
    const colors = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3);
    const tint = new THREE.Color(biome.accent);
    const root = tint.clone().multiplyScalar(0.35);
    const shoulder = tint.clone().lerp(new THREE.Color(biome.sun), 0.32);
    const tip = new THREE.Color("#fff8ec");
    for (let j = 0; j < p.count; j++) {
      const crown = p.getY(j) > 1 && p.getX(j) === 0 && p.getZ(j) === 0;
      if (crown) p.setXYZ(j, 0.13, 2, 0);
      const c = crown ? tip : p.getY(j) > 1 ? shoulder : root;
      colors.setXYZ(j, c.r, c.g, c.b);
    }
    geo.setAttribute("color", colors);
    geo.computeVertexNormals();
    return geo;
  });
  if (cached) skipFloraUUIDs(1);
  return geometry;
}

/**
 * Builds a faceted cluster of 3-5 emissive prisms sharing roots so
 * they read as one crystal formation. Shards are enrolled in the bloom layer.
 * Registered in `FLORA_BUILDERS` under the `"crystal"` key.
 * @param {object} biome - Biome config; reads `biome.accent` for the emissive tint.
 * @returns {THREE.Group} Mesh-local group of instanced shards, no userData.
 */
export function crystal(biome) {
    const g = new THREE.Group();
    const mat = pooled("crystal.mat", () => {
      const tint = new THREE.Color(biome.accent);
      return new THREE.MeshStandardMaterial({
        vertexColors: true,
        emissive: tint.clone().multiplyScalar(0.4),
        flatShading: true,
        roughness: 0.28,
        metalness: 0.1,
      });
    });
    const shards = 3 + Math.floor(Math.random() * 3);
    const position = new THREE.Vector3();
    const rotation = new THREE.Quaternion();
    const euler = new THREE.Euler(0, 0, 0, "YXZ");
    const scale = new THREE.Vector3();
    const matrix = new THREE.Matrix4();
    let cluster;
    for (let i = 0; i < shards; i++) {
      const r = 0.1 + Math.random() * 0.12;
      if (i === 0) {
        const geo = crystalGeometry(biome);
        cluster = new THREE.InstancedMesh(geo, mat, shards);
        cluster.castShadow = true;
        cluster.layers.enable(BLOOM_LAYER);
        g.add(cluster);
      } else {
        skipFloraUUIDs(2);
      }
      const a = (i / shards) * Math.PI * 2 + Math.random() * 0.5;
      const isCenter = i === 0;
      const tilt = isCenter ? 0.04 : 0.34 + Math.random() * 0.32;
      const rootOff = isCenter ? 0 : 0.025 + Math.random() * 0.035;
      const heightScale = isCenter ? 1.95 + Math.random() * 0.45 : 1.35 + Math.random() * 0.65;
      position.set(Math.cos(a) * rootOff, 0.02, Math.sin(a) * rootOff);
      scale.set(0.63 * r, heightScale * r, 0.63 * r);
      rotation.setFromEuler(euler.set(tilt, Math.PI / 2 - a, (Math.random() - 0.5) * 0.10));
      cluster.setMatrixAt(i, matrix.compose(position, rotation, scale));
    }
    return g;
}
/**
 * Builds a tall single mushroom (stem + domed cap + underside gill disc + surface
 * spots + a small satellite grove via `addGroveMushroomFamily`), tall enough for
 * creatures to pass beneath. Stem height is randomized per instance, so its
 * stem/cap/underside geometries cannot be pooled (see inline comments in the body
 * for the shared-wind-strength rationale).
 * Registered in `FLORA_BUILDERS` under the `"bigmushroom"` key.
 * @param {object} biome - Biome config; reads `biome.accent` for the cap tint.
 * @returns {THREE.Group} Mesh-local group. `userData.capTopY` is the cap-top local-Y
 *   (instance-specific — read this off userData rather than a static per-kind table).
 *   `userData.perchWind` is `{ strength, localY }`, the wind-sway strength and cap
 *   height a perching flier's approach code should match.
 */
export function bigmushroom(biome) {
    const g = new THREE.Group();
    // tall stem — creatures could pass beneath the cap
    const stemH = 1.4 + Math.random() * 0.5;
    // Big mushroom uses the same trick as the small one — geometry is shifted
    // so each piece's local y matches its world height above the group's
    // anchor, and every mesh sits at y=0. Because stemH is per-instance, the
    // stem/cap/underside geometries can't be pooled. Wind on all three at the
    // same strength keeps the stem-bend coherent: the y² bend grows from the
    // ground up so the slim stem flexes more than the cap (whose vertices
    // share nearly identical y ~ stemH and so move as a rigid block).
    const BIG_WIND = 0.34;
    const stemMat = pooled("bigmushroom.stem.mat.smooth", () =>
      applyWindSway(
        new THREE.MeshStandardMaterial({ color: "#f1e8d8", roughness: 0.95 }),
        BIG_WIND
      )
    );
    const undersideMat = pooled("bigmushroom.underside.mat.lit", () =>
      applyWindSway(makeMushroomUndersideMaterial(), BIG_WIND)
    );
    const stemGeo = makeMushroomStemGeometry(stemH, {
      baseRadius: 0.17,
      topRadius: 0.12,
      bulbRadius: 0.090,
      curve: stemH * 0.024,
      radialSegments: 9,
      heightSegments: 12,
    });
    const stem = new THREE.Mesh(stemGeo, stemMat);
    stem.rotation.z = (Math.random() - 0.5) * 0.025;
    stem.castShadow = true;
    g.add(stem);
    const capR = 0.8;
    const capSY = 0.55;
    const rimSegments = 20;
    const capGeo = makeMushroomCapGeometry(capR, capR * capSY, stemH, rimSegments, 6);
    const capColor = new THREE.Color(biome.accent).offsetHSL(
      (Math.random() - 0.5) * 0.06,
      (Math.random() - 0.5) * 0.15,
      (Math.random() - 0.5) * 0.10
    );
    const capMat = applyWindSway(
      makeMushroomCapPBRMaterial({ color: capColor, vertexColors: true, roughness: 0.55 }),
      BIG_WIND
    );
    enableMushroomCapShadowUnderside(capMat);
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.castShadow = true;
    g.add(cap);
    // Local Y of the cap top — varies with this instance's random stemH,
    // so world.js needs to read it off userData rather than guess from a
    // static per-kind table.
    g.userData.capTopY = stemH + capR * capSY;
    g.userData.perchWind = { strength: BIG_WIND, localY: g.userData.capTopY };
    const undersideGeo = makeMushroomUndersideGeometry(capR, capR, stemH, rimSegments, {
      bevelDrop: 0.04, innerRimInset: 0.90,
    });
    const underside = new THREE.Mesh(undersideGeo, undersideMat);
    g.add(underside);
    // Spots share the cap's wind strength so they sway with it. Each spot's
    // orientation + world position is baked into its geometry — the mesh sits
    // at the group origin so applyWindSway's transformed.y reads the spot's
    // actual world-y above ground. Without this the spots float free of the
    // cap whenever wind nudges the cap material.
    const spotBaseColor = new THREE.Color("#fbf3df");
    const spots = 3 + Math.floor(Math.random() * 3);
    const capA2 = capR * capR;
    const capB2 = (capR * capSY) * (capR * capSY);
    const up = new THREE.Vector3(0, 1, 0);
    const tmpQuat = new THREE.Quaternion();
    const tmpMat = new THREE.Matrix4();
    const placedSpots = []; // {x, z, r} to enforce minimum separation
    const spotParts = [];
    let spotBatch;
    for (let i = 0; i < spots; i++) {
      // Try to find a non-overlapping position
      let x, z, r, attempts = 0;
      do {
        const a = Math.random() * Math.PI * 2;
        r = 0.25 + Math.random() * 0.4;
        x = Math.cos(a) * r;
        z = Math.sin(a) * r;
        attempts++;
      } while (attempts < 12 && placedSpots.some(s => {
        const dx = x - s.x, dz = z - s.z;
        return dx * dx + dz * dz < (s.r + 0.18) * (s.r + 0.18);
      }));
      const spotRadius = 0.08 + Math.random() * 0.05;
      placedSpots.push({ x, z, r: spotRadius });
      const yLocal = Math.sqrt(Math.max(0, capA2 - r * r)) * capSY;
      const n = new THREE.Vector3(x / capA2, yLocal / capB2, z / capA2).normalize();
      const sink = 0.02;
      const spotGeo = new THREE.SphereGeometry(spotRadius, 10, 6);
      spotGeo.scale(1, 0.35, 1);
      tmpQuat.setFromUnitVectors(up, n);
      tmpMat.makeRotationFromQuaternion(tmpQuat);
      spotGeo.applyMatrix4(tmpMat);
      spotGeo.translate(x - n.x * sink, stemH + yLocal - n.y * sink, z - n.z * sink);
      const spotColor = spotBaseColor.clone().offsetHSL(
        (Math.random() - 0.5) * 0.08,
        (Math.random() - 0.5) * 0.12,
        (Math.random() - 0.5) * 0.08
      );
      const colors = new THREE.BufferAttribute(new Float32Array(spotGeo.attributes.position.count * 3), 3);
      for (let j = 0; j < colors.count; j++) {
        const edge = 1 - Math.max(0, spotGeo.attributes.uv.getY(j) * 2 - 1);
        colors.setXYZ(j, spotColor.r, spotColor.g * (1 - edge * 0.09), spotColor.b * (1 - edge * 0.19));
      }
      spotGeo.setAttribute("color", colors);
      spotParts.push(spotGeo);
      if (i === 0) {
        const spotMat = applyWindSway(
          new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }),
          BIG_WIND
        );
        spotBatch = new THREE.Mesh(spotGeo, spotMat);
        spotBatch.userData.spotCount = spots;
      } else {
        skipFloraUUIDs(2);
      }
    }
    spotBatch.geometry = joinFloraParts(spotParts);
    g.add(spotBatch);
    addGroveMushroomFamily(g, biome, { radius: 1.15, count: 4, capY: stemH });
    return g;
}

/**
 * @param {THREE.BufferGeometry} stump
 * @param {THREE.BufferGeometry} stem
 */
function fairyRingDetails(stump, stem) {
  // The stump and cream stems already have separate draws. Batch the ground
  // details with the former and repeat the cap freckles with the latter.
  const parts = [];
  /** @param {THREE.BufferGeometry} geo @param {string} hex */
  function paint(geo, hex) {
    const color = new THREE.Color(hex);
    const colors = new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3);
    for (let i = 0; i < colors.count; i++) colors.setXYZ(i, color.r, color.g, color.b);
    geo.setAttribute("color", colors);
    parts.push(geo);
  }
  // Recess the welded top fan below the luminous pool inside the cut rim.
  const p = stump.attributes.position;
  for (let i = 0; i < p.count; i++) {
    if (p.getY(i) > 0.2 && Math.hypot(p.getX(i), p.getZ(i)) < 0.04) p.setY(i, 0.21);
  }
  stump.computeVertexNormals();
  paint(stump, "#79442c");
  for (let i = 0; i < 9; i++) {
    const angle = i * Math.PI * 2 / 9;
    const reach = 0.17 + 0.1 * Math.random();
    paint(new THREE.SphereGeometry(1, 7, 5).scale(reach, 0.09, 0.065)
      .rotateZ(-0.32).translate(0.29, 0.035, 0).rotateY(angle), i % 2 ? "#643822" : "#895234");
    for (let j = -1; j <= 1; j++) {
      paint(new THREE.SphereGeometry(1, 6, 4).scale(0.14, 0.035, 0.058)
        .rotateZ(0.45 + Math.random() * 0.6).rotateY(j * 0.8)
        .translate(0.31, 0.055, 0).rotateY(angle + 0.34), j ? "#76a942" : "#b3cd55");
    }
  }
  for (let i = 0; i < 16; i++) {
    const a = i * Math.PI / 8;
    paint(new THREE.SphereGeometry(1, 7, 4).scale(0.095, 0.048, 0.084)
      .translate(0.23, 0.055 + Math.random() * 0.065, 0).rotateY(a), i % 2 ? "#537a32" : "#74973c");
  }
  joinFloraParts(parts);
  const spots = [stem];
  for (let i = 0; i < 6; i++) {
    const t = i === 0 ? 0 : 0.74 + 0.26 * (i % 2);
    const size = i === 0 ? 0.026 : 0.013 + (i % 3) * 0.003;
    spots.push(new THREE.SphereGeometry(1, 7, 4).scale(size, 0.006, size)
      .rotateZ(-Math.atan(0.72 / 1.28 * Math.tan(t)))
      .translate(0.1152 * Math.sin(t), 0.18 + 0.0648 * Math.cos(t), 0)
      .rotateY(i * Math.PI * 0.4));
  }
  joinFloraParts(spots);
}

/**
 * Builds a hollow tree stump ringed by 10-13 small mushrooms.
 * Registered in `FLORA_BUILDERS` under the `"fairyring"` key.
 * @param {object} biome - Biome config; reads `biome.accent` for cap tint. When
 *   `biome.groveDetails?.sporeGlow` is set, rolls a 1-3 will-o'-wisp count instead
 *   of the old static spore particles — the actual `WillOWisp` instances are created
 *   and parented by the world-placement code, not by this builder.
 * @returns {THREE.Group} Mesh-local group (stump + hollow + ring of mushrooms).
 *   `userData.willowispCount` (optional) is the number of wisps to spawn.
 *   `userData.capTopY` is the stump-top local-Y.
 */
export function fairyring(biome) {
    const g = new THREE.Group();
    const stumpMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1 });
    const stump = new THREE.Mesh(
      jitterGeo(new THREE.CylinderGeometry(0.18, 0.24, 0.38, 8).translate(0, 0.19, 0), 0.025),
      stumpMat
    );
    stump.geometry.scale(1.2, 0.82, 0.9);
    stump.castShadow = true;
    g.add(stump);
    const rim = new THREE.LatheGeometry([
      [0.18, 0.294], [0.176, 0.323], [0.159, 0.332], [0.149, 0.332],
      [0.141, 0.332], [0.114, 0.332], [0.098, 0.326], [0.087, 0.303], [0.078, 0.304], [0, 0.304],
    ].map(([radius, y]) => new THREE.Vector2(radius, y)), 16);
    const rings = ["#633821", "#985733", "#e7ac65", "#ba713c", "#efb971",
      "#ffd389", "#613326", "#311832", "#ff8128", "#ffef96"].map(hex => new THREE.Color(hex));
    rings.at(-1).multiplyScalar(2);
    const colors = new THREE.BufferAttribute(new Float32Array(rim.attributes.position.count * 3), 3);
    for (let i = 0; i < colors.count; i++) {
      const c = rings[i % rings.length];
      colors.setXYZ(i, c.r, c.g, c.b);
    }
    rim.setAttribute("color", colors);
    const hollow = new THREE.Mesh(rim, new THREE.MeshBasicMaterial({ vertexColors: true }));
    hollow.layers.enable(BLOOM_LAYER);
    hollow.scale.set(1.2, 1, 0.9);
    g.add(hollow);

    const stemGeo = new THREE.CylinderGeometry(0.026, 0.04, 0.18, 5).translate(0, 0.09, 0);
    const capGeo = new THREE.SphereGeometry(0.09, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2)
      .scale(1.28, 0.72, 1.28)
      .translate(0, 0.18, 0);
    withSeededRandom(parseInt(g.uuid.slice(0, 8), 16), () => fairyRingDetails(stump.geometry, stemGeo));
    const stemMat = new THREE.MeshStandardMaterial({ color: "#f4e6c9", roughness: 0.95 });
    const undersideGeo = makeMushroomUndersideGeometry(0.09 * 1.28, 0.09 * 1.28, 0.18, 10);
    undersideGeo.name = "fairyring.underside.geo";
    const undersideMat = makeMushroomUndersideMaterial();
    const capBaseColor = new THREE.Color(biome.accent).lerp(new THREE.Color("#df3847"), 0.78);
    const mushrooms = 10 + Math.floor(Math.random() * 4);
    const matrix = new THREE.Matrix4();
    const tilt = new THREE.Matrix4();
    const size = new THREE.Vector3();
    let stems, caps, undersides;
    for (let i = 0; i < mushrooms; i++) {
      const a = (i / mushrooms) * Math.PI * 2 + (Math.random() - 0.5) * 0.18;
      const r = 0.9 + (Math.random() - 0.5) * 0.16;
      const scale = 0.75 + Math.random() * 0.55;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      if (i === 0) {
        stems = new THREE.InstancedMesh(stemGeo, stemMat, mushrooms);
        stems.castShadow = true;
        g.add(stems);
      } else {
        skipFloraUUIDs(1);
      }
      matrix.makeRotationY(a * 3).multiply(tilt.makeRotationZ(0.14 * Math.sin(a * 4)))
        .scale(size.setScalar(scale)).setPosition(x, 0, z);
      stems.setMatrixAt(i, matrix);
      const capColor = capBaseColor.clone().offsetHSL(
        (Math.random() - 0.5) * 0.06,
        (Math.random() - 0.5) * 0.15,
        (Math.random() - 0.5) * 0.10
      );
      if (i === 0) {
        const capMat = enableMushroomCapShadowUnderside(makeMushroomCapPBRMaterial({
          color: capBaseColor,
          roughness: 0.68,
        }));
        capMat.color.set(0xffffff);
        caps = new THREE.InstancedMesh(capGeo, capMat, mushrooms);
        caps.castShadow = true;
        undersides = new THREE.InstancedMesh(undersideGeo, undersideMat, mushrooms);
        g.add(caps, undersides);
      } else {
        skipFloraUUIDs(3);
      }
      caps.setMatrixAt(i, matrix);
      caps.setColorAt(i, capColor);
      undersides.setMatrixAt(i, matrix);
    }

    // Will-o-wisps replace the old static spores.
    // Store how many to spawn (1-3); the world placement code
    // creates the actual WillOWisp objects and parents them to
    // the scene so they can move independently.
    if (biome.groveDetails?.sporeGlow) {
      g.userData.willowispCount = 1 + Math.floor(Math.random() * 3);
    }

    g.userData.capTopY = 0.32;
    return g;
}
/**
 * Builds a paper lantern with a flared foot and roof on a slender pole.
 * The shade and additive halo are enrolled in the bloom layer.
 * Registered in `FLORA_BUILDERS` under the `"lantern"` key.
 * @param {object} biome - Biome config; reads `biome.cliff` for the tether tint and
 *   `biome.accent` for the orb/halo glow color.
 * @returns {THREE.Group} Mesh-local group (tether + orb + halo), no userData.
 */
export function lantern(biome) {
    const g = new THREE.Group();
    const tetherH = 1.3 + Math.random() * 0.4;
    const tetherMat = pooled("lantern.tether.mat", () =>
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        flatShading: true,
        roughness: 1,
      })
    );
    const y = tetherH + 0.05;
    const frame = new THREE.LatheGeometry([
      new THREE.Vector2(0.019, 0),
      new THREE.Vector2(0.014, y - 0.19),
      new THREE.Vector2(0.124, y - 0.148),
      new THREE.Vector2(0.079, y - 0.116),
      new THREE.Vector2(0.095, y + 0.115),
      new THREE.Vector2(0.176, y + 0.105),
      new THREE.Vector2(0.045, y + 0.182),
      new THREE.Vector2(0, y + 0.208),
    ], 6);
    const wood = new THREE.Color(biome.cliff).offsetHSL(0, 0, 0.12);
    const copper = new THREE.Color("#cf743d");
    const trim = new THREE.Color("#ffd589");
    const frameTints = [wood, wood, copper, trim, trim, copper, wood, trim];
    const frameColors = new THREE.BufferAttribute(new Float32Array(frame.attributes.position.count * 3), 3);
    for (let i = 0; i < frameColors.count; i++) {
      const c = frameTints[i % frameTints.length];
      frameColors.setXYZ(i, c.r, c.g, c.b);
    }
    frame.setAttribute("color", frameColors);
    // The opaque paper encloses the middle strip. The last row meets at a point.
    const trianglesPerSide = 2 * (frameTints.length - 1);
    frame.setIndex(new THREE.BufferAttribute(frame.index.array.filter((_, i) => {
      const face = Math.floor(i / 3) % trianglesPerSide;
      return Math.floor(face / 2) !== 3 && face !== trianglesPerSide - 1;
    }), 1));
    g.add(new THREE.Mesh(frame, tetherMat));
    const orbGeo = pooled("lantern.orb.geo", () => {
      const geo = new THREE.LatheGeometry([
        new THREE.Vector2(0.082, -0.134),
        new THREE.Vector2(0.136, -0.071),
        new THREE.Vector2(0.136, 0.071),
        new THREE.Vector2(0.082, 0.134),
      ], 8);
      const edge = new THREE.Color(biome.accent).multiplyScalar(0.36);
      const center = new THREE.Color("#fff3c0");
      const colors = new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3);
      for (let i = 0; i < colors.count; i++) {
        const c = Math.abs(geo.attributes.position.getY(i)) > 0.1 ? edge : center;
        colors.setXYZ(i, c.r, c.g, c.b);
      }
      geo.setAttribute("color", colors);
      return geo;
    });
    const orbMat = pooled("lantern.orb.mat", () => {
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        emissive: new THREE.Color(biome.accent),
        flatShading: true,
        roughness: 0.82,
      });
      mat.defines.USE_UV = "";
      mat.onBeforeCompile = (shader) => {
        shader.fragmentShader = replaceOrWarn(shader.fragmentShader, "#include <emissivemap_fragment>", `
          #include <emissivemap_fragment>
          float panel = vUv.x * 8.0;
          float footprint = max(fwidth(panel), 0.001);
          float seam = abs(fract(panel + 0.5) - 0.5);
          float rib = (1.0 - smoothstep(0.039, 0.039 + footprint, seam))
                    * (1.0 - smoothstep(0.04, 0.32, footprint));
          float core = 1.0 - smoothstep(0.0, 0.5, abs(vUv.y - 0.5));
          diffuseColor.rgb *= 1.0 - 0.84 * rib;
          totalEmissiveRadiance *= mix(vec3(0.5, 0.15, 0.04), vec3(1.1, 0.84, 0.65), core)
                                 * (1.0 - 0.98 * rib);
        `, "lantern paper");
      };
      return mat;
    });
    const orb = new THREE.Mesh(orbGeo, orbMat);
    orb.position.y = y;
    orb.layers.enable(BLOOM_LAYER);
    g.add(orb);
    const haloGeo = pooled("lantern.halo.geo", () => new THREE.PlaneGeometry(0.71, 0.71));
    const haloMat = pooled("lantern.halo.mat", () => {
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(biome.accent),
        transparent: true,
        opacity: 0.17,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      mat.defines = { USE_UV: "" };
      mat.onBeforeCompile = (shader) => {
        shader.vertexShader = replaceOrWarn(shader.vertexShader, "#include <project_vertex>", `
          vec4 mvPosition = modelViewMatrix[3];
          mvPosition.xy += position.xy * length(modelViewMatrix[0].xyz);
          gl_Position = projectionMatrix * mvPosition;
        `, "lantern billboard");
        shader.fragmentShader = replaceOrWarn(shader.fragmentShader, "#include <color_fragment>", `
          vec2 delta = 2.0 * vUv - 1.0;
          float glow = max(0.0, 1.0 - dot(delta, delta));
          diffuseColor.a *= glow * glow * glow;
        `, "lantern falloff");
      };
      return mat;
    });
    const halo = new THREE.Mesh(haloGeo, haloMat);
    halo.raycast = () => {};
    halo.position.copy(orb.position);
    halo.layers.enable(BLOOM_LAYER);
    g.add(halo);
    return g;
}
