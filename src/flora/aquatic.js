import * as THREE from "three";
import { jitterGeo } from "../util.js";
import { joinFloraParts, pooled, skipFloraUUIDs } from "./_shared.js";

const cream = new THREE.Color("#fff2b3");

/**
 * @param {THREE.BufferGeometry} geo
 * @param {THREE.Color} low
 * @param {THREE.Color} high
 * @returns {THREE.BufferGeometry}
 */
function tint(geo, low, high) {
  const p = geo.attributes.position;
  const colors = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3);
  const color = new THREE.Color();
  geo.computeBoundingBox();
  const { min, max } = geo.boundingBox;
  for (let i = 0; i < p.count; i++) {
    color.lerpColors(low, high, (p.getY(i) - min.y) / (max.y - min.y));
    colors.setXYZ(i, color.r, color.g, color.b);
  }
  geo.boundingBox = null;
  geo.deleteAttribute("uv");
  return geo.setAttribute("color", colors);
}

/**
 * Retain the first mesh UUID in each shadow class. Skipping the others in
 * place keeps later size, orientation and world placement rolls unchanged.
 * @param {THREE.Group} group
 * @param {THREE.Material} material
 * @param {boolean} castShadow
 */
function batch(group, material, castShadow) {
  const parts = [];
  let mesh;
  return {
    add(geometry) {
      if (mesh) skipFloraUUIDs(1);
      else {
        mesh = new THREE.Mesh(geometry, material);
        mesh.castShadow = castShadow;
        group.add(mesh);
      }
      parts.push(geometry);
    },
    finish() {
      mesh.geometry = joinFloraParts(parts);
    },
  };
}

/**
 * @param {{accent: string}} biome
 * @returns {THREE.Group}
 */
export function coral(biome) {
  const group = new THREE.Group();
  const pink = new THREE.Color(biome.accent);
  const peach = pink.clone().lerp(cream, 0.34);
  const root = pink.clone().offsetHSL(-0.025, 0, -0.17);
  const mat = pooled("coral.trunk.mat", () => {
    skipFloraUUIDs(3); // former pooled base geometry and two branch finishes
    return new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.53 });
  });
  const branches = batch(group, mat, true);
  const forks = batch(group, mat, false);
  const base = tint(new THREE.SphereGeometry(0.2, 8, 6), root, pink);
  base.scale(1, 0.64, 1).translate(0, 0.105, 0);
  const count = 3 + Math.floor(Math.random() * 3);
  // The unpooled base geometry takes the old base mesh's UUID slot.
  // Its mesh now takes the first branch group's slot.
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + Math.random() * 0.4;
    const len = 0.7 + Math.random() * 0.4;
    const color = i % 2 ? peach : pink;
    if (i) skipFloraUUIDs(1);
    else branches.add(base);
    const frame = new THREE.Matrix4().makeRotationY(-a)
      .multiply(new THREE.Matrix4().makeRotationZ(-0.55))
      .setPosition(Math.cos(a) * 0.045, 0.135, Math.sin(a) * 0.045);
    const stalk = tint(new THREE.CylinderGeometry(0.052, 0.086, len, 7), root, color);
    branches.add(stalk.translate(0, len / 2, 0).applyMatrix4(frame));
    const tip = jitterGeo(new THREE.IcosahedronGeometry(0.1, 0), 0.032);
    branches.add(tint(tip, color, cream).scale(1, 1.16, 1).translate(0, len, 0).applyMatrix4(frame));
    for (let k = 0; k < 2; k++) {
      const radius = 0.057 + Math.random() * 0.021;
      const fork = new THREE.SphereGeometry(radius, 6, 4);
      forks.add(fork);
      const tilt = (0.68 + Math.random() * 0.38) * (k ? -1 : 1);
      const rise = len * (0.35 + k * 0.29 + Math.random() * 0.06);
      tint(fork, color, cream).scale(1, 2.8, 1).translate(0, radius * 2, 0)
        .rotateX(tilt).translate(0, rise, 0).applyMatrix4(frame);
    }
  }
  branches.finish();
  forks.finish();
  return group;
}

/**
 * @param {{accent: string}} biome
 * @returns {THREE.Group}
 */
export function braincoral(biome) {
  const group = new THREE.Group();
  const orange = new THREE.Color(biome.accent).lerp(cream, 0.32);
  const amber = orange.clone().offsetHSL(0, 0, -0.22);
  const mat = pooled("braincoral.mat", () => {
    skipFloraUUIDs(1); // former separate groove finish
    return new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.58 });
  });
  const lobes = batch(group, mat, true);
  const ridges = batch(group, mat, false);
  const count = 5 + Math.floor(Math.random() * 3);
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    const r = 0.11 + Math.random() * 0.05;
    const lobe = jitterGeo(new THREE.IcosahedronGeometry(r, 0), 0.025);
    lobes.add(lobe);
    const ring = i === 0 ? 0 : 0.13 + Math.random() * 0.08;
    const y = 0.11 + Math.random() * 0.045;
    tint(lobe, amber, orange).scale(1.35, 0.92, 1.25)
      .translate(Math.cos(a) * ring, y, Math.sin(a) * ring);
  }
  for (let i = 0; i < 4; i++) {
    const radius = 0.048 + i * 0.065;
    const ridge = new THREE.TorusGeometry(radius, 0.037, 5, 22).rotateX(Math.PI / 2);
    const p = ridge.attributes.position;
    for (let v = 0; v < p.count; v++) {
      const x = p.getX(v), z = p.getZ(v);
      const a = Math.atan2(z, x);
      const ripple = 1 + 0.1 * Math.sin(5 * a) + 0.06 * Math.cos(3 * a);
      p.setXYZ(v, x * ripple, p.getY(v) + 0.3 - radius * radius * 1.65, z * ripple);
    }
    ridge.computeVertexNormals();
    ridges.add(tint(ridge, amber, cream));
  }
  lobes.finish();
  ridges.finish();
  return group;
}

/**
 * @param {{accent: string}} biome
 * @returns {THREE.Group}
 */
export function cupcoral(biome) {
  const group = new THREE.Group();
  const rose = new THREE.Color(biome.accent).offsetHSL(-0.055, -0.04, 0);
  const plum = rose.clone().offsetHSL(-0.045, 0, -0.26);
  const mat = pooled("cupcoral.mat", () =>
    new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.55, side: THREE.DoubleSide })
  );
  const walls = batch(group, mat, true);
  const lips = batch(group, mat, false);
  const count = 3 + Math.floor(Math.random() * 3);
  for (let i = 0; i < count; i++) {
    const h = 0.24 + Math.random() * 0.24;
    const r = 0.11 + Math.random() * 0.05;
    const a = (i / count) * Math.PI * 2 + Math.random() * 0.35;
    skipFloraUUIDs(1); // former cup group
    const frame = new THREE.Matrix4().makeRotationY(-a)
      .multiply(new THREE.Matrix4().makeRotationZ(-0.25))
      .setPosition(Math.cos(a) * 0.115, 0, Math.sin(a) * 0.115);
    const profile = [
      [0.44, -0.06], [0.59, 0.5], [1, 1], [0.82, 0.97], [0.48, 0.63], [0, 0.56],
    ];
    const wall = new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x * r, y * h)), 8);
    tint(wall, plum, rose);
    const colors = wall.attributes.color;
    for (let v = 0; v < colors.count; v++) {
      if (v % profile.length >= 4) colors.setXYZ(v, plum.r, plum.g, plum.b);
    }
    walls.add(wall.applyMatrix4(frame));
    const lip = new THREE.TorusGeometry(r * 0.92, 0.022, 4, 8).rotateX(Math.PI / 2);
    lips.add(tint(lip, rose, cream).translate(0, h, 0).applyMatrix4(frame));
  }
  walls.finish();
  lips.finish();
  return group;
}
