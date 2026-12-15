import assert from "node:assert/strict";

globalThis.__APP_VERSION__ = "test";
const {
  _wfStemGeo, _wfPistilGeo, _wfPetalGeo, _wfLeafGeo,
  makeWildflowerField, makeVerdantGroveDetails,
} = await import("../src/environment/groundcover.js");
const { BIOMES } = await import("../src/biomes.js");
const { BLOOM_LAYER } = await import("../src/postfx.js");
const { mulberry32 } = await import("../src/seed.js");

// Compare the same representative flower (five petals and two leaves).
const triangles = (_wfStemGeo.index.count + _wfPistilGeo.index.count
  + 5 * _wfPetalGeo.index.count + 2 * _wfLeafGeo.index.count) / 3;
assert(triangles <= 80, "A five-petal flower should stay within 80 triangles.");
for (const geo of [_wfPetalGeo, _wfLeafGeo]) {
  const { position, color, normal } = geo.attributes;
  const up = geo === _wfPetalGeo ? -1 : 1;
  let tip = 0;
  for (let i = 0; i < position.count; i++) {
    if (Math.abs(position.getY(i)) > Math.abs(position.getY(tip))) tip = i;
    assert(normal.getZ(i) * up > 0, "The folded surface should face upward when pitched.");
  }
  assert(color.getY(tip) > color.getY(0), "Tips should be lighter than roots.");
}

const twilight = BIOMES.find(b => b.id === "twilight");
const verdant = BIOMES.find(b => b.id === "verdant");
function buildFields() {
  const original = Math.random;
  Math.random = mulberry32(0x3f2a);
  try {
    const flowers = makeWildflowerField(twilight, () => 0);
    const dew = makeVerdantGroveDetails(verdant, () => 0).children[0];
    return { flowers, dew, next: Math.random() };
  } finally {
    Math.random = original;
  }
}

const { flowers, dew, next } = buildFields();
const warm = buildFields();
assert.equal(next, 0.775540134171024, "Ground cover must preserve the downstream seeded stream.");
assert.equal(warm.next, next);
assert.deepEqual(flowers.map(m => m.count), [489, 782, 489, 624, 630, 631, 557]);
assert.equal(flowers.filter(m => m.userData.positions).length, 1);
assert.equal(flowers.flatMap(m => m.userData.positions ?? []).length, 168);
for (const mesh of flowers) {
  assert.equal(mesh.layers.isEnabled(BLOOM_LAYER), mesh.geometry === _wfPetalGeo);
  assert.equal(mesh.userData.inspect.variant, "wildflower");
}
assert.equal(dew.count, 50);
assert.equal(dew.userData.inspect.variant, "dew");
assert(dew.geometry.index.count / 3 <= 24);
assert(Math.max(...dew.geometry.attributes.color.array) > 2, "Dew should retain its bright glint.");
const repeated = [...warm.flowers, warm.dew];
for (const [i, mesh] of [...flowers, dew].entries()) {
  assert(mesh.material.vertexColors, "The material must display the baked gradient.");
  assert.equal(mesh.geometry.attributes.color.count, mesh.geometry.attributes.position.count);
  assert.deepEqual(mesh.instanceMatrix.array, repeated[i].instanceMatrix.array);
  assert.deepEqual(mesh.userData.positions, repeated[i].userData.positions);
}
