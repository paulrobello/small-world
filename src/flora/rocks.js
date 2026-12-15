import * as THREE from "three";
import { jitterGeo } from "../util.js";
import {
  makePlainRockPBRMaterial,
  makeStonePBRMaterial,
} from "../pbr.js";
import { pooled, addPillarSurfaceMarks, makePlainRockGeometry, joinFloraParts, skipFloraUUIDs } from "./_shared.js";

/**
 * Bake a shaded foot and sun-bleached crown into each stone before joining it.
 * @param {THREE.BufferGeometry} geo
 * @param {THREE.Color} tint
 * @param {number} radius
 */
function shadeStone(geo, tint, radius) {
  const p = geo.attributes.position;
  const colors = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3);
  const crown = tint.clone().lerp(new THREE.Color("#ffefd2"), 0.14);
  const color = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const height = (p.getY(i) + 0.12 * p.getX(i) - 0.08 * p.getZ(i)) / radius;
    const light = 0.65 + 0.35 * THREE.MathUtils.smoothstep(height, -0.24, 0.34);
    color.copy(tint).lerp(crown, THREE.MathUtils.smoothstep(height, 0.38, 0.68)).multiplyScalar(light);
    colors.setXYZ(i, color.r, color.g, color.b);
  }
  geo.setAttribute("color", colors);
}

/**
 * Builds a small boulder with 2 chipped "shoulder" fragments clustered around it.
 * Registered in `FLORA_BUILDERS` under the `"rock"` key.
 * @param {object} biome - Biome config; reads `biome.cliff` for the base rock tint.
 * @returns {THREE.Group} Mesh-local group (main rock + shoulder chips), no userData.
 */
export function rock(biome) {
    const g = new THREE.Group();
    const r = 0.18 + Math.random() * 0.35;
    const baseCol = new THREE.Color(biome.cliff).offsetHSL(
      0,
      0,
      0.05 + Math.random() * 0.1
    );
    const mat = makePlainRockPBRMaterial({
      color: baseCol,
      vertexColors: true,
      flatShading: true,
      roughness: 1,
    });
    mat.color.setScalar(1);
    const mesh = new THREE.Mesh(makePlainRockGeometry(r), mat);
    shadeStone(mesh.geometry, baseCol, r);
    const parts = [mesh.geometry];
    mesh.castShadow = true;
    g.add(mesh);

    const shoulders = 2;
    const shoulderPhase = Math.random() * Math.PI * 2;
    for (let i = 0; i < shoulders; i++) {
      const a = shoulderPhase + i * Math.PI * 0.82;
      const chipRadius = r * (0.46 + Math.random() * 0.18);
      const chipColor = baseCol.clone().offsetHSL(0, -0.02, -0.03 + Math.random() * 0.08);
      const chip = makePlainRockGeometry(chipRadius, { shoulder: true });
      skipFloraUUIDs(2); // Former chip material and mesh.
      shadeStone(chip, chipColor, chipRadius);
      chip.rotateY(a + Math.PI * (0.25 + Math.random() * 0.5));
      chip.translate(Math.cos(a) * r * 0.74, -r * 0.14, Math.sin(a) * r * 0.62);
      parts.push(chip);
    }
    mesh.geometry = joinFloraParts(parts);
    return g;
}
/**
 * Builds a single squashed, cream-tinted limestone boulder.
 * Registered in `FLORA_BUILDERS` under the `"limestonerock"` key.
 * @param {object} biome - Biome config; reads `biome.ground[0]` as the base tint before lerping toward cream.
 * @returns {THREE.Group} Mesh-local group containing one flattened icosahedron mesh, no userData.
 */
export function limestonerock(biome) {
    const g = new THREE.Group();
    const r = 0.2 + Math.random() * 0.32;
    const geo = jitterGeo(new THREE.IcosahedronGeometry(r, 0), r * 0.25, { sphericalUvs: true });
    const baseCol = new THREE.Color(biome.ground[0])
      .lerp(new THREE.Color("#fff4dc"), 0.45)
      .offsetHSL(0.02, -0.08, Math.random() * 0.08);
    const mesh = new THREE.Mesh(
      geo,
      makeStonePBRMaterial({
        color: baseCol,
        flatShading: true,
        roughness: 1,
      })
    );
    mesh.scale.set(1.15, 0.45 + Math.random() * 0.25, 0.9 + Math.random() * 0.35);
    mesh.rotation.y = Math.random() * Math.PI * 2;
    mesh.castShadow = true;
    g.add(mesh);
    return g;
}
/**
 * Builds a small bleached skull decoration (no biome-driven coloring).
 * Registered in `FLORA_BUILDERS` under the `"skull"` key. Geometry/materials are
 * pulled from the shared per-regen pool (`pooled()` in `_shared.js`) since none of
 * its parameters depend on random rolls or the biome.
 * @returns {THREE.Group} Mesh-local group (skull dome + paired sockets and nose), no userData.
 */
export function skull() {
    const g = new THREE.Group();
    const mat = pooled("skull.mat", () =>
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 })
    );
    const skullGeo = pooled("skull.geo", () => {
      const geo = new THREE.SphereGeometry(0.18, 10, 6);
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        if (p.getY(i) < 0) {
          p.setX(i, p.getX(i) * 0.82);
          p.setZ(i, p.getZ(i) + 0.022);
        }
      }
      geo.computeVertexNormals();
      shadeStone(geo, new THREE.Color("#f1ead8"), 0.18);
      return geo;
    });
    const skull = new THREE.Mesh(skullGeo, mat);
    skull.scale.set(1, 0.85, 1.1);
    skull.position.y = 0.15;
    skull.castShadow = true;
    g.add(skull);
    const eyeMat = pooled("skull.eye.mat", () =>
      new THREE.MeshStandardMaterial({ color: "#493531", roughness: 1 })
    );
    const eyeGeo = pooled("skull.eye.geo", () => new THREE.SphereGeometry(1, 6, 4));
    const sockets = new THREE.InstancedMesh(eyeGeo, eyeMat, 3);
    skipFloraUUIDs(1); // Former second eye mesh.
    const matrix = new THREE.Matrix4();
    const scale = new THREE.Vector3(0.052, 0.055, 0.023);
    for (const side of [-1, 1]) {
      matrix.makeRotationY(side * 0.39).scale(scale).setPosition(side * 0.068, 0.16, 0.169);
      sockets.setMatrixAt(side < 0 ? 0 : 1, matrix);
    }
    sockets.setMatrixAt(2, matrix.makeScale(0.019, 0.024, 0.016).setPosition(0, 0.105, 0.189));
    g.add(sockets);
    g.userData.mergedPreviewParts = 1;
    return g;
}
/**
 * Builds a stack of 2-4 stone drum segments (an ancient broken pillar), topped
 * with a jittered cap ~70% of the time.
 * Registered in `FLORA_BUILDERS` under the `"pillar"` key.
 * @param {object} biome - Biome config; reads `biome.cliff`/`biome.ground[0]` for stone/lichen tint
 *   and widens the pillar on `biome.id === "desert"`.
 * @returns {THREE.Group} Mesh-local group (drum segments + optional cap). `userData.capTopY`
 *   is the local-Y of the top surface (cap top if present, else the last drum's top) and
 *   `userData.nestHostRadius` is the cap's horizontal radius — both consumed by world.js
 *   for perch/obstacle placement.
 */
export function pillar(biome) {
    const g = new THREE.Group();
    const stoneCol = new THREE.Color(biome.cliff).offsetHSL(
      0,
      -0.1,
      0.12 + Math.random() * 0.08
    );
    const lichenCol = new THREE.Color(biome.ground[0]).offsetHSL(0, 0.05, 0.1);
    const stoneMat = makeStonePBRMaterial({
      color: stoneCol,
      vertexColors: true,
      flatShading: true,
      roughness: 1,
    });
    stoneMat.color.setScalar(1);
    skipFloraUUIDs(1); // Former lichen material.
    const parts = [];
    const marks = { points: [], colors: [] };
    const segments = 2 + Math.floor(Math.random() * 3); // 2–4 stacked drums
    const pillarHorizontalScale = biome.id === "desert" ? 1 + Math.random() : 1;
    let y = 0;
    for (let i = 0; i < segments; i++) {
      const h = 0.45 + Math.random() * 0.25;
      const r = (0.22 - i * 0.015) * pillarHorizontalScale;
      // lichen-tinted on the first segment ~half the time
      const useLichen = i === 0 && Math.random() < 0.5;
      const drum = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 1.05, h, 6), stoneMat);
      drum.position.y = y + h / 2;
      drum.rotation.y = Math.random() * Math.PI * 2;
      drum.rotation.z = (Math.random() - 0.5) * 0.08;
      drum.updateMatrix();
      const tint = useLichen ? lichenCol : stoneCol;
      addPillarSurfaceMarks(drum, tint, marks);
      if (i < segments - 1) skipFloraUUIDs(3); // Former per-drum line, geometry and material.
      shadeStone(drum.geometry, tint, h);
      parts.push(drum.geometry.applyMatrix4(drum.matrix));
      if (!i) g.add(drum);
      y += h - 0.02;
    }
    const scratches = new THREE.LineSegments(
      new THREE.BufferGeometry()
        .setAttribute("position", new THREE.Float32BufferAttribute(marks.points, 3))
        .setAttribute("color", new THREE.Float32BufferAttribute(marks.colors, 3)),
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.42, depthWrite: false })
    );
    scratches.renderOrder = 1;
    g.add(scratches);
    let capTopY = y;
    const capRadius = 0.22 * 1.1 * pillarHorizontalScale;
    // broken cap — jittered chunk
    if (Math.random() < 0.7) {
      const cap = new THREE.Mesh(
        jitterGeo(new THREE.IcosahedronGeometry(0.22, 0), 0.08, { sphericalUvs: true }),
        stoneMat
      );
      cap.position.y = y + 0.1;
      cap.scale.set(1.1 * pillarHorizontalScale, 0.5, 1.1 * pillarHorizontalScale);
      cap.rotation.y = Math.random() * Math.PI * 2;
      cap.updateMatrix();
      shadeStone(cap.geometry, stoneCol, 0.22);
      parts.push(cap.geometry.applyMatrix4(cap.matrix));
      capTopY = cap.position.y + 0.22 * cap.scale.y;
    }
    const column = g.children[0];
    g.userData.mergedPreviewParts = (parts.length - 1) + (segments - 1);
    column.geometry = joinFloraParts(parts);
    column.position.setScalar(0);
    column.rotation.set(0, 0, 0);
    column.castShadow = true;
    g.userData.capTopY = capTopY;
    g.userData.nestHostRadius = capRadius;
    return g;
}
/**
 * Builds a two-pillar stone arch with a partial-torus lintel, occasionally
 * broken by a fallen fragment at its base.
 * Registered in `FLORA_BUILDERS` under the `"archstone"` key.
 * @param {object} biome - Biome config; reads `biome.cliff` for the stone tint.
 * @returns {THREE.Group} Mesh-local group (two pillars + arch + optional fragment), no userData.
 */
export function archstone(biome) {
    const g = new THREE.Group();
    const stoneCol = new THREE.Color(biome.cliff).offsetHSL(
      0,
      -0.1,
      0.12 + Math.random() * 0.06
    );
    const mat = makeStonePBRMaterial({
      color: stoneCol,
      flatShading: true,
      roughness: 1,
    });
    const parts = [];
    // two short pillars
    const pillarH = 0.7 + Math.random() * 0.2;
    const gap = 0.55;
    for (const sign of [-1, 1]) {
      const column = new THREE.CylinderGeometry(0.14, 0.16, pillarH, 7);
      skipFloraUUIDs(1);
      parts.push(column.translate(sign * gap, pillarH / 2, 0));
    }
    // curved arch — partial torus
    const arc = new THREE.Mesh(
      new THREE.TorusGeometry(gap, 0.11, 5, 10, Math.PI),
      mat
    );
    parts.push(arc.geometry.translate(0, pillarH, 0));
    arc.castShadow = true;
    g.add(arc);
    // crumbled keystone or missing chunk — break the arch occasionally
    if (Math.random() < 0.5) {
      const fragment = jitterGeo(new THREE.IcosahedronGeometry(0.18, 0), 0.06, { sphericalUvs: true });
      skipFloraUUIDs(1);
      fragment.scale(1, 0.5, 1);
      fragment.translate(
        (Math.random() - 0.5) * 0.4,
        0.05,
        (Math.random() - 0.5) * 0.3
      );
      parts.push(fragment);
    }
    arc.geometry = joinFloraParts(parts);
    return g;
}
