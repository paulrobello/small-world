import * as THREE from "three";
import { jitterGeo, applyWindSway } from "../util.js";
import { BLOOM_LAYER } from "../postfx.js";
import { pooled, applyBalloonPuffWisps, joinFloraParts, skipFloraUUIDs } from "./_shared.js";
import { GLSL_HASH_FLOAT } from "../shaders/noise.js";

// Sort whole translucent puffs back to front in one draw. Three calls
// onBeforeRender before updating modelViewMatrix, including for portal cameras.
class BalloonPuffBatch extends THREE.Mesh {
  /** @param {BalloonPuffBatch} source @param {boolean} recursive */
  copy(source, recursive) {
    super.copy(source, recursive);
    this.puffs = source.puffs.map(puff => ({ ...puff }));
    return this;
  }

  /** @param {THREE.WebGLRenderer} _renderer @param {THREE.Scene} _scene @param {THREE.Camera} camera */
  onBeforeRender(_renderer, _scene, camera) {
    const view = this.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, this.matrixWorld).elements;
    const puffs = this.puffs;
    for (let i = 0; i < puffs.length; i++) {
      const puff = puffs[i];
      const { x, y, z } = puff.center;
      puff.depth = x * view[2] + y * view[6] + z * view[10];
      let j = i;
      while (j > 0 && puffs[j - 1].depth > puff.depth) {
        puffs[j] = puffs[j - 1];
        j--;
      }
      puffs[j] = puff;
    }
    const index = this.geometry.index;
    let changed = false;
    for (let i = 0; i < puffs.length; i++) {
      const { indices } = puffs[i];
      const offset = i * indices.length;
      if (index.array[offset] === indices[0]) continue;
      index.array.set(indices, offset);
      changed = true;
    }
    if (changed) index.needsUpdate = true;
  }
}

/**
 * Builds a whimsical "balloon tree" — a thin trunk topped with clustered puff
 * spheres. Under `biome.cloudlike`, swaps to pale ribbon-decorated trunk styling
 * and adds extra tethered detail puffs plus loose satellite puffs for a
 * cloud-forest look.
 * Registered in `FLORA_BUILDERS` under the `"balloontree"` key.
 * @param {object} biome - Biome config; reads `biome.cloudlike` (styling switch),
 *   `biome.cliff` (non-cloudlike trunk tint), and `biome.ground[2]` (puff tint).
 * @returns {THREE.Group} Mesh-local group (trunk + puffs + optional ribbons/tethers/
 *   detail puffs). `userData.capTopY` and `userData.obstacleTopY` are the local-Y
 *   heights consumed by perch/obstacle placement (obstacleTopY is taller under
 *   `cloudlike` to account for the extra puff spread).
 */
export function balloontree(biome) {
    const g = new THREE.Group();
    const trunkH = 1.1 + Math.random() * 0.5;
    const trunkMat = biome.cloudlike
      ? pooled("balloontree.trunk.cloud.mat", () =>
        new THREE.MeshStandardMaterial({
          color: new THREE.Color("#e1e8f8"),
          flatShading: false,
          roughness: 0.88,
        })
      )
      : pooled("balloontree.trunk.mat", () =>
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(biome.cliff).offsetHSL(0, 0, 0.15),
          flatShading: true,
          roughness: 1,
        })
      );
    const trunkTopR = biome.cloudlike ? 0.032 : 0.07;
    const trunkBaseR = biome.cloudlike ? 0.052 : 0.1;
    const trunkSegments = biome.cloudlike ? 8 : 6;
    const trunk = new THREE.Mesh(
      new THREE.CylinderGeometry(trunkTopR, trunkBaseR, trunkH, trunkSegments),
      trunkMat
    );
    trunk.position.y = trunkH / 2;
    trunk.castShadow = true;
    g.add(trunk);
    if (biome.cloudlike) {
      const ribbonMat = pooled("balloontree.trunk.ribbon.cloud.mat", () =>
        new THREE.MeshBasicMaterial({
          color: new THREE.Color("#f7fbff"),
          transparent: true,
          opacity: 0.58,
          depthWrite: false,
        })
      );
      const ribbons = [-1, 1].map(side => new THREE.PlaneGeometry(0.012, trunkH * 0.94, 1, 3)
        .rotateY(side * 0.18)
        .translate(side * trunkTopR * 0.72, trunkH * 0.52, 0.002));
      g.add(new THREE.Mesh(joinFloraParts(ribbons), ribbonMat));
      skipFloraUUIDs(1);
    }
    const puffMat = pooled("balloontree.puff.mat", () =>
      applyBalloonPuffWisps(
        applyWindSway(
          new THREE.MeshStandardMaterial({
            color: new THREE.Color(biome.ground[2]).lerp(new THREE.Color("#ffffff"), 0.6),
            flatShading: false,
            roughness: 0.95,
          }),
          0.3
        ),
        biome.cloudlike ? 1.08 : 0.48
      )
    );
    const solidPuffs = [];
    let canopy;
    /** @param {number} radius @param {number} jitter */
    function makePuff(radius, jitter) {
      const geo = jitterGeo(new THREE.IcosahedronGeometry(radius, 1), jitter);
      geo.setAttribute("aPuffLocal", geo.attributes.position.clone());
      if (canopy) skipFloraUUIDs(1);
      else canopy = new THREE.Mesh(geo, puffMat);
      solidPuffs.push(geo);
      return geo;
    }
    const puffs = biome.cloudlike ? 7 + Math.floor(Math.random() * 4) : 4 + Math.floor(Math.random() * 3);
    for (let i = 0; i < puffs; i++) {
      const r = biome.cloudlike ? 0.22 + Math.random() * 0.34 : 0.32 + Math.random() * 0.18;
      const puff = makePuff(r, r * 0.12);
      const a = (i / puffs) * Math.PI * 2;
      const ring = 0.2 + Math.random() * 0.15;
      puff.translate(
        Math.cos(a) * ring,
        trunkH + 0.1 + Math.random() * 0.25,
        Math.sin(a) * ring
      );
    }
    makePuff(0.45, 0.055).translate(0, trunkH + 0.5, 0);
    const detailPuffs = biome.cloudlike ? 8 + Math.floor(Math.random() * 5) : 0;
    if (detailPuffs) {
      const detailPuffMat = pooled("balloontree.puff.detail.mat", () =>
        applyBalloonPuffWisps(
          applyWindSway(
            new THREE.MeshStandardMaterial({
              color: new THREE.Color("#ffffff"),
              flatShading: false,
              roughness: 0.9,
              transparent: true,
              opacity: 0.82,
            }),
            0.34
          ),
          1.18
        )
      );
      const tetherMat = pooled("balloontree.tether.cloud.mat", () =>
        new THREE.MeshStandardMaterial({
          color: new THREE.Color("#f5f9ff"),
          flatShading: false,
          roughness: 0.86,
        })
      );
      const yAxis = new THREE.Vector3(0, 1, 0);
      const tetherRoot = new THREE.Vector3(0, trunkH * 0.92, 0);
      const matrix = new THREE.Matrix4();
      const rotation = new THREE.Quaternion();
      const scale = new THREE.Vector3(1, 1, 1);
      const details = [];
      const centers = [];
      let tethers, batch;
      for (let i = 0; i < detailPuffs; i++) {
        const r = 0.055 + Math.random() * 0.055;
        const puff = jitterGeo(new THREE.IcosahedronGeometry(r, 1), r * 0.08);
        puff.setAttribute("aPuffLocal", puff.attributes.position.clone());
        if (batch) skipFloraUUIDs(1);
        else batch = new BalloonPuffBatch(puff, detailPuffMat);
        const a = (i / detailPuffs) * Math.PI * 2 + Math.random() * 0.32;
        const ring = 0.18 + Math.random() * 0.38;
        const center = new THREE.Vector3(
          Math.cos(a) * ring,
          trunkH + 0.34 + Math.random() * 0.56,
          Math.sin(a) * ring
        );
        centers.push(center);
        details.push(puff.translate(center.x, center.y, center.z));

        if (i === 0) {
          tethers = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.006, 0.004, 1, 5), tetherMat, detailPuffs);
          g.add(tethers);
        } else {
          skipFloraUUIDs(2);
        }
        const delta = center.clone().sub(tetherRoot);
        scale.y = delta.length();
        rotation.setFromUnitVectors(yAxis, delta.normalize());
        matrix.compose(center.clone().lerp(tetherRoot, 0.5), rotation, scale);
        tethers.setMatrixAt(i, matrix);
      }
      const stride = details[0].index.count;
      batch.geometry = joinFloraParts(details);
      const index = batch.geometry.index.setUsage(THREE.DynamicDrawUsage);
      batch.puffs = centers.map((center, i) => ({
        center, depth: 0, indices: index.array.slice(i * stride, (i + 1) * stride),
      }));
      batch.castShadow = true;
      g.add(batch);
      g.userData.mergedPreviewParts = detailPuffs; // One ribbon plus all but one detail puff.
    }
    const satellitePuffs = biome.cloudlike ? 5 + Math.floor(Math.random() * 4) : 0;
    for (let i = 0; i < satellitePuffs; i++) {
      const r = 0.12 + Math.random() * 0.12;
      const puff = makePuff(r, r * 0.10);
      const a = Math.random() * Math.PI * 2;
      const ring = 0.34 + Math.random() * 0.22;
      puff.translate(
        Math.cos(a) * ring,
        trunkH + 0.32 + Math.random() * 0.46,
        Math.sin(a) * ring
      );
    }
    canopy.geometry = joinFloraParts(solidPuffs);
    canopy.castShadow = true;
    g.add(canopy);
    g.userData.capTopY = trunkH + 0.95;
    g.userData.obstacleTopY = trunkH + (biome.cloudlike ? 1.08 : 0.95);
    return g;
}
/**
 * Builds a ground-hugging lava ribbon: a wandering strip mesh with custom
 * per-vertex `aAcross`/`aAlong`/`aHeat` attributes feeding a hand-written
 * ShaderMaterial (rim-to-core glow with per-segment flicker).
 * Registered in `FLORA_BUILDERS` under the `"lavafissure"` key.
 * @param {object} biome - Biome config; reads `biome.accent` as the base ember tint
 *   lerped toward a hot core color.
 * @returns {THREE.Group} Mesh-local group containing the ribbon mesh, enrolled in
 *   the bloom layer. `ribbon.userData.surfaceLift`/`surfaceConformVertices` tell the
 *   placement code to conform the ribbon to ground height with a small lift.
 *   `g.userData.fissureObstaclePoints` is an array of `{x, z, r}` centerline points
 *   (mesh-local) other placement/collision code can test against.
 */
export function lavafissure(biome) {
    const g = new THREE.Group();
    const ember = new THREE.Color(biome.accent);
    const hot = new THREE.Color("#ffd166");
    const rim = new THREE.Color("#000000");
    const ribbonMat = pooled("lavafissure.ribbon.mat", () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uRim: { value: rim },
          uLava: { value: ember.clone().lerp(hot, 0.25) },
          uCore: { value: hot },
        },
        vertexShader: `
          attribute float aAcross;
          attribute float aAlong;
          attribute float aHeat;
          varying float vAcross;
          varying float vAlong;
          varying float vHeat;
          void main() {
            vAcross = abs(aAcross);
            vAlong = aAlong;
            vHeat = aHeat;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          precision highp float;
          uniform vec3 uRim;
          uniform vec3 uLava;
          uniform vec3 uCore;
          varying float vAcross;
          varying float vAlong;
          varying float vHeat;
          ${GLSL_HASH_FLOAT}
          void main() {
            float crust = 0.50 + 0.22 * vHeat;
            float edge = smoothstep(crust, 0.92, vAcross);
            float redBand = smoothstep(0.0084375, 0.285, vAcross);
            float coreMask = 1.0 - smoothstep(0.01, 0.10, vAcross);
            float flicker = 0.82 + 0.18 * hash(floor(vAlong * 34.0) + vHeat * 19.0);
            vec3 redGlow = uLava * vec3(0.95, 0.28, 0.16);
            vec3 lava = mix(uCore, redGlow * flicker, redBand);
            vec3 col = mix(lava, uRim, edge) + uCore * coreMask * (0.28 + 0.55 * vHeat);
            float alpha = 1.0 - smoothstep(0.92, 1.0, vAcross);
            gl_FragColor = vec4(col, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );

    const pointCount = 18 + Math.floor(Math.random() * 8);
    const totalLen = 3.4 + Math.random() * 1.2;
    const step = totalLen / (pointCount - 1);
    const centers = [];
    let wanderZ = (Math.random() - 0.5) * 0.08;
    for (let i = 0; i < pointCount; i++) {
      if (i > 0) wanderZ += (Math.random() - 0.5) * 0.42;
      centers.push({
        x: -totalLen * 0.5 + step * i,
        z: Math.max(-0.85, Math.min(0.85, wanderZ)),
        halfW: 0.144 + Math.random() * 0.063,
        heat: Math.random(),
      });
    }

    const across = [-1, -0.5, 0, 0.5, 1];
    const positions = [];
    const acrossAttr = [];
    const alongAttr = [];
    const heatAttr = [];
    for (let i = 0; i < pointCount; i++) {
      const prev = centers[Math.max(0, i - 1)];
      const next = centers[Math.min(pointCount - 1, i + 1)];
      const tx = next.x - prev.x;
      const tz = next.z - prev.z;
      const tl = Math.max(0.001, Math.sqrt(tx * tx + tz * tz));
      const nx = -tz / tl;
      const nz = tx / tl;
      const taper = Math.sin((i / (pointCount - 1)) * Math.PI);
      const halfW = centers[i].halfW * taper;
      for (const a of across) {
        positions.push(
          centers[i].x + nx * a * halfW,
          0.07,
          centers[i].z + nz * a * halfW
        );
        acrossAttr.push(a);
        alongAttr.push(i / (pointCount - 1));
        heatAttr.push(centers[i].heat);
      }
    }

    const cols = across.length;
    const indices = [];
    for (let i = 0; i < pointCount - 1; i++) {
      for (let j = 0; j < cols - 1; j++) {
        const a = i * cols + j;
        const b = a + 1;
        const c = (i + 1) * cols + j;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    g.userData.fissureObstaclePoints = centers.map(({ x, z, halfW }) => ({
      x,
      z,
      r: Math.max(0.22, halfW * 1.5),
    }));

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute("aAcross", new THREE.BufferAttribute(new Float32Array(acrossAttr), 1));
    geo.setAttribute("aAlong", new THREE.BufferAttribute(new Float32Array(alongAttr), 1));
    geo.setAttribute("aHeat", new THREE.BufferAttribute(new Float32Array(heatAttr), 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const ribbon = new THREE.Mesh(geo, ribbonMat);
    ribbon.userData.surfaceLift = 0.07;
    ribbon.userData.surfaceConformVertices = true;
    ribbon.layers.enable(BLOOM_LAYER);
    g.add(ribbon);
    return g;
}
/**
 * Builds a cluster of glossy black glass "fins" (a physically-based clearcoat
 * material) fanned around a squashed base — no biome-driven coloring.
 * Registered in `FLORA_BUILDERS` under the `"obsidianglass"` key.
 * @returns {THREE.Group} Mesh-local group (fins + base). `userData.inspect` tags
 *   the group for the `?inspect=1` specimen-viewer's category/variant cycling.
 */
export function obsidianglass() {
    const g = new THREE.Group();
    const glassGeo = pooled("obsidianglass.fin.geo", () => {
      const geo = new THREE.ConeGeometry(0.22, 1, 5, 1);
      geo.scale(0.74, 1, 0.23);
      geo.applyMatrix4(new THREE.Matrix4().makeShear(0, 0, 0.055, 0, 0, 0));
      geo.translate(0, 0.5, 0);
      return geo;
    });
    const glassMat = pooled("obsidianglass.glass.mat", () =>
      new THREE.MeshPhysicalMaterial({
        color: new THREE.Color("#020204"),
        emissive: new THREE.Color("#000000"),
        flatShading: true,
        roughness: 0.035,
        metalness: 0.88,
        clearcoat: 1.0,
        clearcoatRoughness: 0.02,
        specularIntensity: 1.0,
        specularColor: new THREE.Color("#b9c7d8"),
        reflectivity: 1.0,
      })
    );
    const fins = 5 + Math.floor(Math.random() * 3);
    const matrix = new THREE.Matrix4();
    const rotation = new THREE.Euler(0, 0, 0, "YXZ");
    const scale = new THREE.Vector3();
    let cluster;
    for (let i = 0; i < fins; i++) {
      const a = (i / fins) * Math.PI * 2 + Math.random() * 0.34;
      const height = 0.42 + Math.random() * 0.78;
      const off = 0.03 + Math.random() * 0.22;
      if (i === 0) cluster = new THREE.InstancedMesh(glassGeo, glassMat, fins);
      else skipFloraUUIDs(1);
      scale.set(0.55 + Math.random() * 0.34, height, 0.72 + Math.random() * 0.28);
      rotation.y = a + Math.PI * 0.5;
      rotation.x = -Math.sin(a) * (0.18 + Math.random() * 0.24);
      rotation.z = Math.cos(a) * (0.18 + Math.random() * 0.28);
      matrix.makeRotationFromEuler(rotation).scale(scale);
      matrix.setPosition(Math.cos(a) * off, 0.015, Math.sin(a) * off);
      cluster.setMatrixAt(i, matrix);
    }
    cluster.castShadow = true;
    g.add(cluster);
    const base = new THREE.Mesh(
      pooled("obsidianglass.base.geo", () => jitterGeo(new THREE.IcosahedronGeometry(0.22, 0), 0.05)),
      glassMat
    );
    base.scale.set(1.35, 0.28, 1.05);
    base.position.y = 0.04;
    base.rotation.y = Math.random() * Math.PI * 2;
    base.castShadow = true;
    g.add(base);
    g.userData.inspect = { category: "flora", variant: "obsidianglass" };
    return g;
}
/**
 * @param {THREE.Color} ember
 * @returns {THREE.BufferGeometry}
 */
function shardGeometry(ember) {
  let cached = true;
  const geometry = pooled("obsidianshard.geo", () => {
    cached = false;
    const geo = new THREE.IcosahedronGeometry(1, 0);
    const p = geo.attributes.position;
    const colors = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3);
    const dark = new THREE.Color("#20182e");
    const tip = new THREE.Color("#766391");
    const foot = ember.clone().multiplyScalar(0.64);
    const color = new THREE.Color();
    for (let j = 0; j < p.count; j++) {
      const y = p.getY(j);
      color.copy(dark).lerp(y > 0 ? tip : foot, y * y);
      colors.setXYZ(j, color.r, color.g, color.b);
    }
    geo.setAttribute("color", colors);
    return geo;
  });
  if (cached) skipFloraUUIDs(1);
  return geometry;
}

/**
 * Builds a cluster of 3-5 tall emissive-glass shards (bloom-enrolled) with a warm
 * additive halo near the base reading as crack-light.
 * Registered in `FLORA_BUILDERS` under the `"obsidianshard"` key.
 * @param {object} biome - Biome config; reads `biome.accent` for the emissive/halo tint.
 * @returns {THREE.Group} Mesh-local group (shards + halo), no userData.
 */
export function obsidianshard(biome) {
    const g = new THREE.Group();
    const ember = new THREE.Color(biome.accent);
    const glassMat = pooled("obsidianshard.glass.mat", () =>
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        emissive: ember.clone().multiplyScalar(0.12),
        flatShading: true,
        roughness: 0.25,
        metalness: 0.35,
      })
    );
    const shards = 3 + Math.floor(Math.random() * 3); // 3–5
    const matrix = new THREE.Matrix4();
    const rotation = new THREE.Euler();
    const scale = new THREE.Vector3();
    let cluster;
    for (let i = 0; i < shards; i++) {
      const r = 0.1 + Math.random() * 0.13;
      if (i === 0) {
        const geo = shardGeometry(ember);
        cluster = new THREE.InstancedMesh(geo, glassMat, shards);
      } else {
        skipFloraUUIDs(2);
      }
      const a = (i / shards) * Math.PI * 2 + Math.random() * 0.4;
      const off = 0.04 + Math.random() * 0.1;
      const y = r * (0.85 + Math.random() * 1.5);
      scale.set(r * 0.5, r * (1.6 + Math.random() * 0.8), r * 0.5);
      rotation.y = Math.random() * Math.PI * 2;
      rotation.z = (Math.random() - 0.5) * 0.4;
      matrix.makeRotationFromEuler(rotation).scale(scale);
      matrix.setPosition(Math.cos(a) * off, y, Math.sin(a) * off);
      cluster.setMatrixAt(i, matrix);
    }
    cluster.castShadow = true;
    cluster.layers.enable(BLOOM_LAYER);
    g.add(cluster);
    // warm halo near the base — small additive sphere reading as crack-light
    const haloGeo = pooled("obsidianshard.halo.geo", () => new THREE.IcosahedronGeometry(0.18, 1));
    const haloMat = pooled("obsidianshard.halo.mat", () =>
      new THREE.MeshBasicMaterial({
        color: ember,
        transparent: true,
        opacity: 0.22,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    const halo = new THREE.Mesh(haloGeo, haloMat);
    halo.position.y = 0.05;
    halo.scale.set(1.2, 0.4, 1.2);
    halo.layers.enable(BLOOM_LAYER);
    g.add(halo);
    return g;
}
