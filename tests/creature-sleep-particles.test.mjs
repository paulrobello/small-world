import assert from 'node:assert/strict';

globalThis.__APP_VERSION__ = 'test';
const { BIOMES } = await import('../src/biomes.js');
const { makeCreature, stepCreature, wakeCreature } = await import('../src/fauna/creature.js');
const { stepZParticles, updateSleepiness } = await import('../src/fauna/creature-sleep.js');
const { disposeGroup, state } = await import('../src/state.js');

const originalRandom = Math.random;
const context = {
  beginPath() {}, moveTo() {}, quadraticCurveTo() {}, lineTo() {}, stroke() {},
};
globalThis.document = { createElement: () => ({ getContext: () => context }) };
try {
  const biome = BIOMES.find((b) => b.id === 'verdant');
  state.currentBiome = biome;
  state.nightFactor = 0;
  Math.random = () => 0.8;
  const c = makeCreature(biome, { sleeper: true, furry: false });
  const parts = [...c.eyeParts, c.belly, ...c.antennae];
  assert.equal(c.antennae.length, 2);

  Math.random = () => 0; // shortest spawn interval
  const flat = () => 0;
  stepCreature(c, 0.1, 0.1, flat);
  assert.ok(parts.every((part) => !part.visible));
  assert.ok(c.eyeParts.every((eye) => eye.parent === c.group), 'keep the POV anchors attached');
  const first = c.zSprites[0];
  const size = first.scale.x;
  const opacity = first.material.opacity;
  stepZParticles(c, 0);
  assert.equal(first.userData.life, 0.1);
  assert.equal(c.zSpawnTimer, 0.63);
  stepZParticles(c, 0.5);
  assert.ok(first.material.opacity > opacity && first.scale.x > size);
  assert.ok(first.material.rotation > 0);
  assert.equal(c.zSprites.length, 1);

  const seen = new Set([first]);
  const materials = new Set([first.material]);
  let peak = 1;
  for (let i = 0; i < 600; i++) {
    stepZParticles(c, 0.1);
    peak = Math.max(peak, c.zSprites.length);
    for (const s of c.zSprites) {
      assert.ok(s.visible && s.layers.isEnabled(0));
      assert.equal(s.material.map, first.material.map);
      assert.ok(s.userData.life < 2.4);
      seen.add(s);
      materials.add(s.material);
    }
  }
  assert.equal(peak, 4);
  assert.equal(seen.size, peak, 'a sustained night should reuse the same sprites');
  assert.equal(materials.size, peak, 'each slot keeps one independently fading material');

  wakeCreature(c);
  stepCreature(c, 0.1, 0.2, flat);
  assert.ok(parts.every((part) => part.visible), 'restore all parts on the first wake frame');
  assert.ok(c.zSprites.length > 0, 'the last cue should continue rising after wake');
  stepZParticles(c, 2.4);
  assert.equal(c.zSprites.length, 0);
  assert.ok([...seen].every((s) => !s.visible && s.layers.mask === 0), 'idle sprites cannot be picked');

  c._waking = false;
  c.alertUntil = 0;
  updateSleepiness(c, 2, 1);
  assert.ok(parts.every((part) => !part.visible), 'natural sleep hides collapsed meshes');
  stepZParticles(c, 1);
  assert.ok(seen.has(c.zSprites[0]), 'reuse slots across sleep cycles');
  updateSleepiness(c, 1, 0);
  assert.ok(parts.every((part) => part.visible), 'dawn restores the meshes without a wake event');

  let disposed = 0;
  let textureDisposals = 0;
  for (const mat of materials) mat.addEventListener('dispose', () => disposed++);
  first.material.map.addEventListener('dispose', () => textureDisposals++);
  disposeGroup(c.group);
  assert.equal(disposed, peak, 'teardown reaches active and idle materials');
  assert.equal(textureDisposals, 1);
} finally {
  Math.random = originalRandom;
  delete globalThis.document;
}
