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
 * @param {Array<[number, number, THREE.Color]>} profile - outside to center
 * @param {number} sides
 * @param {(radius: number, height: number, angle: number) => number[]} shape
 */
function reefSurface(profile, sides, shape) {
  const positions = [], colors = [], indices = [];
  const rows = profile.length;
  for (let i = 0; i < sides; i++) {
    const angle = i * Math.PI * 2 / sides;
    for (let j = 0; j < rows; j++) {
      const [radius, height, color] = profile[j];
      const [r, y] = shape(radius, height, angle);
      positions.push(Math.sin(angle) * r, y, Math.cos(angle) * r);
      colors.push(color.r, color.g, color.b);
      if (j === 0) continue;
      const a = i * rows + j;
      const b = ((i + 1) % sides) * rows + j;
      indices.push(a - 1, b - 1, a);
      if (radius > 0) indices.push(b, a, b - 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setIndex(indices);
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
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
    const stalk = tint(new THREE.CylinderGeometry(0.067, 0.086, len, 7, 1, true), root, color);
    branches.add(stalk.translate(0, len / 2, 0).applyMatrix4(frame));
    const tip = jitterGeo(new THREE.IcosahedronGeometry(0.1, 0), 0.032);
    branches.add(tint(tip, color, cream).scale(1.13, 1.12, 1.13).translate(0, len, 0).applyMatrix4(frame));
    for (let k = 0; k < 2; k++) {
      const radius = 0.057 + Math.random() * 0.021;
      const fork = new THREE.SphereGeometry(radius, 6, 4);
      forks.add(fork);
      const tilt = (0.68 + Math.random() * 0.38) * (k ? -1 : 1);
      const rise = len * (0.35 + k * 0.29 + Math.random() * 0.06);
      tint(fork, color, cream).scale(1.1, 2.8, 1.1).translate(0, radius * 2, 0)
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
  const orange = new THREE.Color(biome.accent).lerp(new THREE.Color("#ffac35"), 0.78);
  const amber = new THREE.Color("#983547");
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
    const ring = i === 0 ? 0 : 0.265 + Math.random() * 0.032;
    const y = 0.055 + Math.random() * 0.024;
    tint(lobe, amber, orange).scale(0.76, 0.63, 0.74)
      .translate(Math.cos(a) * ring, y, Math.sin(a) * ring);
  }
  // Adjacent folds share their valley so no underside tubes cross the dome.
  const profile = [[3.42, -0.213, amber]];
  for (let i = 4; i > 0; i--) {
    profile.push([i, -0.018, amber], [i - 0.32, 0.023, orange], [i - 0.67, 0.027, cream]);
  }
  profile.push([0, 0, orange]);
  ridges.add(reefSurface(profile, 26, (radius, rise, a) => {
    const bend = Math.sin(5 * a + radius * 0.83) + 0.55 * Math.sin(3 * a - radius);
    const r = radius * 0.079 + Math.min(1, radius) * 0.022 * bend;
    return [r, 0.316 - 1.27 * r * r + rise];
  }));
  skipFloraUUIDs(6); // Three former ridge geometries and their mesh slots.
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
  const rose = new THREE.Color(biome.accent).offsetHSL(-0.025, 0, 0);
  const plum = new THREE.Color("#732058");
  const blush = rose.clone().lerp(cream, 0.48);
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
    const flare = (radius, y, angle) => {
      const wave = Math.sin(3 * angle + a) + 0.25 * Math.cos(5 * angle);
      return [r * radius * (1 + 0.065 * wave), y * h + 0.014 * wave * radius * radius];
    };
    const edge = [1, 0.96, rose];
    walls.add(reefSurface([[0.44, -0.06, plum], [0.57, 0.53, rose], edge], 12, flare)
      .applyMatrix4(frame));
    lips.add(reefSurface([edge, [0.98, 1.04, cream], [0.81, 1.0, blush],
      [0.48, 0.62, plum], [0, 0.57, plum]], 12, flare).applyMatrix4(frame));
  }
  walls.finish();
  lips.finish();
  return group;
}
