import assert from 'node:assert/strict';
import { BIOMES } from '../src/biomes.js';

globalThis.__APP_VERSION__ = 'test';
globalThis.window = {
  location: { search: '' },
  matchMedia: () => ({ matches: false }),
};
Object.defineProperty(globalThis, 'navigator', {
  value: { maxTouchPoints: 0 },
  configurable: true,
});

const { FLORA_BUILDERS } = await import('../src/flora.js');

const frozen = BIOMES.find((biome) => biome.id === 'frozen');
assert(frozen, 'frozen vale biome should exist.');

const tree = FLORA_BUILDERS.snowpine(frozen);
const boughs = tree.children.filter((child) => child.userData.snowpinePart === 'bough');
const snowRims = tree.children.filter((child) => child.userData.snowpinePart === 'snow-rim');

function faceNormalY(geometry, faceOffset) {
  const positions = geometry.attributes.position;
  const indices = geometry.index.array;
  const ia = indices[faceOffset];
  const ib = indices[faceOffset + 1];
  const ic = indices[faceOffset + 2];
  const ax = positions.getX(ia);
  const az = positions.getZ(ia);
  const bx = positions.getX(ib);
  const bz = positions.getZ(ib);
  const cx = positions.getX(ic);
  const cz = positions.getZ(ic);
  const abx = bx - ax;
  const abz = bz - az;
  const acx = cx - ax;
  const acz = cz - az;

  return abz * acx - abx * acz;
}

assert.equal(tree.children.length, 2, 'The trunk and the four combined boughs should use two draws.');
assert.equal(boughs.length, 1);
assert.equal(snowRims.length, 0, 'The bough shader should draw the snow.');
const [bough] = boughs;
assert(bough.castShadow);
assert(bough.material.userData.snowpineSnowShader);
assert.equal(bough.material.flatShading, false);
const { geometry } = bough;
const { position, aSnow, color } = geometry.attributes;
assert.equal(aSnow.count, position.count);
assert.equal(color.count, position.count);
assert(new Set(aSnow.array).size > 4, 'Snow depth should vary across the scalloped edge.');
assert.equal(geometry.groups.length, 0);
const segments = bough.userData.zigZagPoints;
assert(segments >= 24);
const facesPerTier = segments * 4;
const upperFaceCount = geometry.userData.snowpineUpperFaceCount;
assert.equal(upperFaceCount, segments * 3);
assert.equal(geometry.index.count / 3, facesPerTier * 4, 'Exactly four stacked skirts.');

let previousRadius = Infinity;
let previousTop = 0;
for (let tier = 0; tier < 4; tier++) {
  let radius = 0;
  let top = 0;
  for (let face = 0; face < facesPerTier; face++) {
    const offset = (tier * facesPerTier + face) * 3;
    const normalY = faceNormalY(geometry, offset);
    assert(face < upperFaceCount ? normalY > 0 : normalY < 0, 'Only underside faces should wind downward.');
    for (let j = 0; j < 3; j++) {
      const vertex = geometry.index.getX(offset + j);
      radius = Math.max(radius, Math.hypot(position.getX(vertex), position.getZ(vertex)));
      top = Math.max(top, position.getY(vertex));
    }
  }
  assert(radius < previousRadius, 'Bough skirts should taper toward the top.');
  assert(top > previousTop, 'Bough skirts should stack upward.');
  previousRadius = radius;
  previousTop = top;
}
