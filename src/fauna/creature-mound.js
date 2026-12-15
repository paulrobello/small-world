import * as THREE from "three";
import { state } from "../state.js";
import { nearestCenter } from "../terrain.js";
import { makeDirtPuff } from "../environment.js";
import { WATER_AVOID_Y, sampleTerrainNormal } from "./shared.js";

// ── burrower dirt mound ──
/** @returns {THREE.BufferGeometry} Shared open soil cap with its edges buried. */
function makeMoundGeometry() {
  const positions = [0, 0.175, 0];
  const colors = [0.09, 0.055, 0.04];
  const indices = [];
  const lobes = [1, 0.87, 1.04, 0.94, 1.08, 0.89, 1, 0.91, 1.05];
  for (let i = 0; i < lobes.length; i++) {
    const angle = -2 * Math.PI * i / lobes.length;
    const bulge = lobes[i];
    const x = Math.cos(angle) * bulge, z = Math.sin(angle) * bulge;
    // Each spoke runs from the shadowed hollow over the crest into the ground.
    positions.push(
      x * 0.057 - 0.012, 0.21, z * 0.05,
      x * 0.113, 0.345 * bulge, z * 0.11,
      x * 0.235, -0.025, z * 0.22,
    );
    colors.push(0.22, 0.15, 0.11, 1.18 * bulge, bulge, 0.78 * bulge, 0.42, 0.3, 0.24);
    const a = 1 + 3 * i, b = 1 + 3 * ((i + 1) % lobes.length);
    indices.push(0, a, b);
    for (let j = 0; j < 2; j++) {
      const inner = a + j, next = b + j;
      indices.push(inner, inner + 1, next, next, inner + 1, next + 1);
    }
  }

  for (const [x, z, radius, height] of [[0.17, 0.097, 0.049, 0.245], [0.103, 0.18, 0.034, 0.195]]) {
    const tip = positions.length / 3;
    positions.push(x, height, z);
    colors.push(1.4, 1.16, 0.9);
    for (let i = 0; i < 5; i++) {
      const angle = -2 * Math.PI * i / 5;
      positions.push(x + radius * Math.cos(angle), 0.035, z + radius * Math.sin(angle));
      colors.push(0.57, 0.38, 0.3);
      indices.push(tip, tip + 1 + i, tip + 1 + (i + 1) % 5);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

const MOUND_GEO = makeMoundGeometry();
const MOUND_SCALE_Y = 0.35;
const MOUND_SCALE_XZ = 2.0;
const MOUND_SINK_SPEED = 1.25; // rate per second (~0.8s duration)
const MOUND_RISE_SPEED = 1.5;  // rate per second (~0.67s duration)

/**
 * Lazily create `c.moundMesh` (material + shadow flags) if it doesn't already
 * exist. Called by every mound-showing export before positioning it, so a
 * burrower's mound mesh is only ever allocated once and reused across cycles.
 * @param {object} c - creature state.
 */
function ensureMoundMesh(c) {
  if (!c.moundMesh) {
    const mat = new THREE.MeshStandardMaterial({
      color: c.dirtColor.clone().offsetHSL(0.03, 0.1, 0.12),
      vertexColors: true,
      shadowSide: THREE.FrontSide,
      flatShading: true,
      roughness: 0.95,
    });
    c.moundMesh = new THREE.Mesh(MOUND_GEO, mat);
    c.moundMesh.castShadow = true;
    c.moundMesh.receiveShadow = true;
  }
}

const _UP = new THREE.Vector3(0, 1, 0);
/**
 * Ensure the mound mesh exists, then position and orient it at world (x, z),
 * rotated to align with the local terrain normal so it sits flush on slopes.
 * @param {object} c - creature state.
 * @param {number} x - world-space X.
 * @param {number} z - world-space Z.
 * @param {(x: number, z: number) => number} heightFn - world-space terrain height sampler.
 * @param {number} scaleY - initial vertical scale.
 */
function placeMoundAt(c, x, z, heightFn, scaleY) {
  ensureMoundMesh(c);
  c.moundMesh.scale.set(MOUND_SCALE_XZ, scaleY, MOUND_SCALE_XZ);
  const y = heightFn(x, z);
  const normal = sampleTerrainNormal(x, z, heightFn);
  c.moundMesh.quaternion.setFromUnitVectors(_UP, normal);
  c.moundMesh.position.set(x, y - 0.02, z);
  c.moundEmergeNormal = { x: normal.x, y: normal.y, z: normal.z };
  c.moundEmergeDist = 0.8 + 0.4 * c.scale;
  c.moundEmergeX = x;
  c.moundEmergeZ = z;
  c.moundMesh.visible = true;
  state.world.add(c.moundMesh);
}

/**
 * Show a fully-formed (non-animating) dirt mound at the creature's current
 * position, and cache the emerge normal/distance/XZ for the sink animation
 * used when the creature next burrows there.
 * @param {object} c - creature state.
 * @param {(x: number, z: number) => number} heightFn - world-space terrain height sampler.
 */
export function showMound(c, heightFn) {
  c.moundSinkT = -1;
  c.moundRiseT = -1;
  const pos = c.group.position;
  placeMoundAt(c, pos.x, pos.z, heightFn, MOUND_SCALE_Y);
}

/**
 * Show a flattened (zero-height) mound at world (x, z) that {@link stepMoundRise}
 * will grow over time — used when a burrower re-emerges at a new spot.
 * Caches the emerge normal/distance/XZ that position the creature during the
 * "emerging" burrow state.
 * @param {object} c - creature state.
 * @param {number} x - world-space X to place the mound.
 * @param {number} z - world-space Z to place the mound.
 * @param {(x: number, z: number) => number} heightFn - world-space terrain height sampler.
 */
export function showMoundRising(c, x, z, heightFn) {
  c.moundSinkT = -1;
  placeMoundAt(c, x, z, heightFn, 0);
  c.moundRiseT = 0;
}

/**
 * Start sinking the mound (records the animation start position/scale);
 * the actual per-frame animation is driven by {@link stepMoundSink}.
 * No-op if there is no visible mound to hide.
 * @param {object} c - creature state.
 */
export function hideMound(c) {
  if (c.moundMesh && c.moundMesh.visible) {
    c.moundSinkT = 0;
    c.moundSinkBaseY = c.moundMesh.position.y;
    c.moundSinkBaseScaleY = c.moundMesh.scale.y;
  }
}

/**
 * Advance the mound's rise animation (scale.y grows from 0 to full over
 * ~0.67s at `MOUND_RISE_SPEED`). No-op if not currently rising.
 * @param {object} c - creature state.
 * @param {number} dt - frame delta time in seconds.
 * @returns {boolean} true once the rise is complete (or wasn't in progress).
 */
export function stepMoundRise(c, dt) {
  if (c.moundRiseT < 0) return true;
  c.moundRiseT += dt * MOUND_RISE_SPEED;
  const t = Math.min(c.moundRiseT, 1);
  if (c.moundMesh) c.moundMesh.scale.y = MOUND_SCALE_Y * t;
  if (t >= 1) { c.moundRiseT = -1; return true; }
  return false;
}

/**
 * Advance the mound's sink animation (drops and scales down over ~0.8s at
 * `MOUND_SINK_SPEED`), removing the mesh from the scene and hiding it once
 * complete. No-op if not currently sinking.
 * @param {object} c - creature state.
 * @param {number} dt - frame delta time in seconds.
 * @returns {boolean} true once the sink is complete and the mound is removed
 *   (or wasn't in progress).
 */
export function stepMoundSink(c, dt) {
  if (c.moundSinkT < 0) return true;
  c.moundSinkT += dt * MOUND_SINK_SPEED;
  const t = Math.min(c.moundSinkT, 1);
  if (c.moundMesh) {
    c.moundMesh.position.y = c.moundSinkBaseY - t * 0.25;
    c.moundMesh.scale.y = c.moundSinkBaseScaleY * (1 - t);
  }
  if (t >= 1) {
    c.moundSinkT = -1;
    if (c.moundMesh) {
      c.moundMesh.visible = false;
      state.world.remove(c.moundMesh);
    }
    return true;
  }
  return false;
}

/**
 * Find a valid nearby point (2.5–6.5 units away) for a burrower to re-emerge
 * at: on solid ground above the waterline, well inside the island plateau
 * (same 90%-radius check as walker edge avoidance), and not overlapping any
 * `state.obstacles`. Tries up to 8 random candidates before falling back to
 * the nearest island center (if that spot itself clears the waterline check).
 * @param {object} c - creature state.
 * @param {(x: number, z: number) => number} heightFn - world-space terrain height sampler.
 * @returns {{x: number, z: number}|null} a valid emerge point, or null if none found.
 */
export function findEmergePoint(c, heightFn) {
  const pos = c.group.position;
  const cr = 0.25 * c.scale; // creature collision radius
  for (let attempt = 0; attempt < 8; attempt++) {
    const ang = Math.random() * Math.PI * 2;
    const dist = 2.5 + Math.random() * 4;
    let nx = pos.x + Math.cos(ang) * dist;
    let nz = pos.z + Math.sin(ang) * dist;
    // Must be on solid ground above waterline
    if (heightFn(nx, nz) < WATER_AVOID_Y) continue;
    // Must be well inside the island plateau (same check as walker edge avoidance)
    const near = nearestCenter(nx, nz);
    const dx = nx - near.cx, dz = nz - near.cz;
    if (Math.sqrt(dx * dx + dz * dz) > near.radius * 0.9) continue;
    // Must not overlap obstacles
    let blocked = false;
    for (const obs of state.obstacles) {
      const minD = obs.r + cr;
      const odx = nx - obs.x, odz = nz - obs.z;
      if (odx * odx + odz * odz < minD * minD) { blocked = true; break; }
    }
    if (blocked) continue;
    return { x: nx, z: nz };
  }
  // Fallback: nudge toward nearest island center
  const near = nearestCenter(pos.x, pos.z);
  const fx = near.cx, fz = near.cz;
  if (heightFn(fx, fz) >= WATER_AVOID_Y) return { x: fx, z: fz };
  return null;
}

/**
 * ── burrower mode ─────────────────────────────────────────────────────────
 * Advance one frame of a burrower's alternating above-ground / burrowed life
 * cycle. Drives the `c.burrowState` FSM (`surface → descending → burrowed →
 * sinking → moundGone → moundRising → emerging → surface`) plus the dirt
 * mound show/rise/sink animations and dirt-puff particles at each
 * dig/emerge transition. Must run every frame regardless of state so the
 * mound rise/sink animations (which drive later state transitions) advance.
 * Extracted from stepCreature (QA-001).
 * @param {object} c - creature state; mutates `c.burrowState`, `c.burrowTimer`,
 *   `c.burrowDepth`, and the mound-related fields.
 * @param {number} dt - frame delta time in seconds.
 * @param {(x: number, z: number) => number} heightFn - world-space terrain height sampler.
 * @returns {boolean} true while fully underground (`burrowed`/`sinking`/
 *   `moundRising`) — those states skip all motion/animation, so the caller
 *   (stepCreature's dispatcher) must early-exit for the frame.
 */
export function stepBurrower(c, dt, heightFn) {
  c.burrowTimer -= dt;
  if (c.burrowState === "surface" && c.burrowTimer <= 0) {
    c.burrowState = "descending";
    c.burrowTimer = 0.6;
    // Dirt spray + mound appear together when the creature starts digging
    const pos = c.group.position;
    const gy = heightFn(pos.x, pos.z);
    const puff = makeDirtPuff(pos.x, gy, pos.z, c.dirtColor);
    state.world.add(puff);
    state.dirtPuffs.push(puff);
    showMound(c, heightFn);
  } else if (c.burrowState === "descending") {
    c.burrowDepth = Math.min(1, c.burrowDepth + dt * 1.6);
    if (c.burrowDepth >= 1) {
      c.burrowState = "burrowed";
      c.group.visible = false;
      c.burrowTimer = 3 + Math.random() * 4;
    }
  } else if (c.burrowState === "burrowed" && c.burrowTimer <= 0) {
    // Start sinking the mound before emerging
    c.burrowState = "sinking";
    hideMound(c);
    // If no mound exists (e.g. first cycle or inspect), skip straight to emerging
    if (c.moundSinkT < 0) {
      c.burrowState = "moundGone";
    }
  } else if (c.burrowState === "sinking") {
    // Wait for mound sink animation to finish (driven by moundSinkT below)
    if (c.moundSinkT < 0) {
      c.burrowState = "moundGone";
    }
  } else if (c.burrowState === "moundGone") {
    // Pick a fresh nearby ground point for re-emergence
    const ep = findEmergePoint(c, heightFn);
    if (ep) {
      c.burrowState = "moundRising";
      showMoundRising(c, ep.x, ep.z, heightFn);
    }
    // If no valid point found, stay in moundGone and retry next frame
  } else if (c.burrowState === "moundRising") {
    // Wait for mound rise animation (driven by moundRiseT below)
    if (c.moundRiseT < 0) {
      // Rise complete — move creature to mound position, show it
      const mp = c.moundMesh.position;
      c.group.position.set(mp.x, mp.y, mp.z);
      c.group.visible = true;
      c.burrowState = "emerging";
      c.moundHideTimer = 1;
      const pos = c.group.position;
      const puff = makeDirtPuff(pos.x, heightFn(pos.x, pos.z), pos.z, c.dirtColor);
      state.world.add(puff);
      state.dirtPuffs.push(puff);
    }
  } else if (c.burrowState === "emerging") {
    c.burrowDepth = Math.max(0, c.burrowDepth - dt * 1.8);
    if (c.burrowDepth <= 0) {
      c.burrowState = "surface";
      c.burrowTimer = 5 + Math.random() * 6;
    }
  }
  // mound hide timer — counts down during emerging/surface, triggers sink
  if (c.moundHideTimer > 0 && (c.burrowState === "emerging" || c.burrowState === "surface")) {
    c.moundHideTimer -= dt;
    if (c.moundHideTimer <= 0) {
      c.moundHideTimer = -1;
      hideMound(c);
    }
  }
  // ── mound animations (must run before early-return) ──
  stepMoundRise(c, dt);
  stepMoundSink(c, dt);

  // while burrowed, sinking, or mound rising, skip all motion/animation
  return c.burrowState === "burrowed" || c.burrowState === "sinking" || c.burrowState === "moundRising";
}
