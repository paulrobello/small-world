// Behavioral coverage for the terrain PBR material (src/pbr.js
// makeTerrainPBRMaterial, wired in from src/terrain.js makeTerrain) and its
// disposal (src/state.js disposeGroup). Builds a real terrain mesh and
// checks its actual material instead of grepping source text: it should be
// a MeshPhysicalMaterial with object-space normal/roughness/specular maps
// when PBR details are enabled, fall back to plain MeshStandardMaterial
// under LOWFX/no-pbrDetails, and have its PBR textures disposed when the
// world group is torn down on regen.
import assert from 'node:assert/strict';
import * as THREE from 'three';

globalThis.__APP_VERSION__ = 'test';

globalThis.document = {
  createElement() {
    return {
      width: 0,
      height: 0,
      getContext() {
        const canvas = this;
        return {
          createImageData(w, h) {
            return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
          },
          putImageData(image) { canvas.data = image.data; },
        };
      },
    };
  },
};

const { state, disposeGroup } = await import('../src/state.js');
const { makeTerrain } = await import('../src/terrain.js');
const { BIOMES } = await import('../src/biomes.js');

state.userSettings.pbrDetails = true;
const golden = BIOMES.find((biome) => biome.id === 'golden');
assert(golden, 'golden steppe biome should exist.');
let heightCalls = 0;
const heightFn = (x, z) => {
  heightCalls++;
  return 2 * x - z;
};

const terrainMesh = makeTerrain(golden, heightFn);
const { geometry } = terrainMesh;
const { widthSegments, heightSegments } = geometry.parameters;
assert(geometry.index.count < widthSegments * heightSegments * 6 * 0.8,
  'The round island should omit at least 20% of the full grid triangles.');
const rim = state.currentLayout.centers[0].radius;
const referenced = new Set(geometry.index.array);
const positions = geometry.attributes.position;
for (let i = 0; i < positions.count; i++) {
  if (Math.hypot(positions.getX(i), positions.getZ(i)) <= rim) {
    assert(referenced.has(i), 'Every on-island terrain vertex must remain connected.');
  }
}
assert.equal(
  terrainMesh.material.type,
  'MeshPhysicalMaterial',
  'terrain should build through the PBR material helper (MeshPhysicalMaterial) for non-metal reflectivity and specular intensity maps.'
);
assert.equal(
  terrainMesh.material.normalMapType,
  THREE.ObjectSpaceNormalMap,
  'terrain normal detail should use object-space normals to avoid requiring terrain tangents.'
);
assert(
  terrainMesh.material.normalMap?.isTexture,
  'terrain PBR helper should procedurally generate a normal CanvasTexture.'
);
assert.equal(
  terrainMesh.material.roughnessMap,
  terrainMesh.material.specularIntensityMap,
  'terrain should pack roughness and specular intensity into one shared material texture.'
);
assert.equal(
  terrainMesh.material.normalMap.colorSpace,
  THREE.NoColorSpace,
  'procedural PBR data textures should be sampled as data, not color-managed albedo.'
);
const { width, data: normals } = terrainMesh.material.normalMap.image;
assert.equal(heightCalls - positions.count, (width + 2) ** 2,
  'terrain normals should reuse one height sample per texel plus the border');
const packed = terrainMesh.material.roughnessMap.image.data;
let lightest = 0;
let darkest = 255;
for (let i = 2; i < packed.length; i += 4) {
  lightest = Math.max(lightest, packed[i]);
  darkest = Math.min(darkest, packed[i]);
}
assert.ok(darkest < 96 && lightest > 144, 'terrain grain should carry both highlight and cavity tones');
for (const row of [0, 1, width / 2, width - 1]) {
  for (const col of [0, width / 2, width - 1]) {
    const i = (row * width + col) * 4;
    assert.ok(normals[i] < 128 && normals[i + 1] > 128 && normals[i + 2] > 128,
      'central differences should face up the same slope even at the border');
  }
}
const shader = { ...THREE.ShaderLib.physical, uniforms: {} };
terrainMesh.material.onBeforeCompile(shader);
const fragment = shader.fragmentShader.replace(/#include <(\w+)>/g, (_, key) => THREE.ShaderChunk[key]);
assert.match(fragment, /terrainClipDistance/, 'the PBR hook should compose with island clipping');
assert.equal(fragment.match(/texture2D\(\s*(roughnessMap|specularIntensityMap)\s*,/g)?.length, 1);
assert.match(fragment, /specularIntensityFactor \*= texelRoughness\.a/);
assert.match(fragment, /diffuseColor\.rgb.*texelRoughness\.b/);

// Fallback path: pbrDetails off should skip canvas work entirely and
// return a plain MeshStandardMaterial.
state.userSettings.pbrDetails = false;
const fallbackMesh = makeTerrain(golden, heightFn);
assert.equal(
  fallbackMesh.material.type,
  'MeshStandardMaterial',
  'terrain PBR details should be skipped for low-FX mode or when the user setting disables them.'
);

// Sample both sides of a shallow cloud bank at heights reached in normal play.
const cloud = BIOMES.find((biome) => biome.id === 'cloud');
const bank = makeTerrain(cloud, (x) => THREE.MathUtils.clamp(x * 0.1, -1.4, 1.4));
const { color } = bank.geometry.attributes;
const centerRow = Math.floor(heightSegments / 2) * (widthSegments + 1);
const trough = new THREE.Color().fromBufferAttribute(color, centerRow + Math.round(widthSegments * 0.25));
const crest = new THREE.Color().fromBufferAttribute(color, centerRow + Math.round(widthSegments * 0.75));
assert.ok(trough.b > trough.r + 0.25, 'Cloud hollows should read as cool blue.');
assert.ok(crest.r > crest.b + 0.1, 'Cloud crests should catch a warm highlight.');
assert.ok(crest.r > trough.r + 0.4, 'The cloud bank should have distinct low and high tones.');
state.userSettings.pbrDetails = true;

// Disposal: disposeGroup should dispose the terrain material's PBR
// textures, not just the material itself.
const disposedTextures = [];
const normalMap = terrainMesh.material.normalMap;
const originalDispose = normalMap.dispose.bind(normalMap);
normalMap.dispose = () => {
  disposedTextures.push('normalMap');
  originalDispose();
};
const group = new THREE.Group();
group.add(terrainMesh);
disposeGroup(group);
assert.deepEqual(
  disposedTextures,
  ['normalMap'],
  'disposeGroup should dispose material-owned PBR textures on world regen.'
);

console.log('terrain-pbr.test.mjs passed');
