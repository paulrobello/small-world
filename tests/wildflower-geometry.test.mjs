import assert from "node:assert/strict";

globalThis.__APP_VERSION__ = "test";
const {
  _wfStemGeo, _wfPistilGeo, _wfPetalGeo, _wfPetalMat, _wfLeafGeo, _wfLeafMat,
} = await import("../src/environment/groundcover.js");

// Compare the same representative flower (five petals and two leaves).
const triangles = (_wfStemGeo.index.count + _wfPistilGeo.index.count
  + 5 * _wfPetalGeo.index.count + 2 * _wfLeafGeo.index.count) / 3;
assert(triangles <= 168, "A five-petal flower should stay within 168 triangles.");
for (const [geo, mat] of [[_wfPetalGeo, _wfPetalMat("#ffeecc", false)], [_wfLeafGeo, _wfLeafMat]]) {
  assert(mat.vertexColors, "The material must display the baked gradient.");
  const { position, color } = geo.attributes;
  assert.equal(color.count, position.count);
  assert(color.getY(color.count - 1) > color.getY(0), "Tips should be lighter than roots.");
}
