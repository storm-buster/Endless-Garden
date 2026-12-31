import { WORLD } from '../../config/world'

/**
 * The Tree of Eternity: one permanent landmark at a fixed world position. It is never
 * streamed, regenerated or moved (both dimensions, every character). It stands ~460 m
 * straight ahead of the spawn view (yaw 70°), so a fresh start faces it across the meadow
 * and the blood moon (which rises in front of the spawn view) sits behind it.
 *
 * Sizes are metres. Tree-local space: origin at the trunk centre on the ground
 * (TREE_SITE.ground, heightField.ts), +Y up, same axes as the world.
 */
const SPAWN_YAW = (WORLD.spawn.yawDeg * Math.PI) / 180
const SPAWN_DISTANCE = 460

const TX = Math.round(WORLD.spawn.x - Math.sin(SPAWN_YAW) * SPAWN_DISTANCE)
const TZ = Math.round(WORLD.spawn.z - Math.cos(SPAWN_YAW) * SPAWN_DISTANCE)
const OX = WORLD.spawn.x - TX
const OZ = WORLD.spawn.z - TZ
const OL = Math.hypot(OX, OZ)

export const TREE = {
  x: TX,
  z: TZ,
  /** trunk radius above the root flare */
  trunkRadius: 26,
  /** crown top above the base */
  height: 430,
  /** where the twisted trunk strands part into the main limbs */
  forkHeight: 205,
  canopyRadius: 175,
  /** mean height of the canopy layer above the base */
  canopyHeight: 290,
  /** the heart floats inside the hollow, this high above the base... */
  heartHeight: 21,
  /** ...and this far from the trunk axis, toward the opening */
  heartOffset: 16.5,
  seed: 90217,
} as const

/** Unit xz direction from the trunk toward the spawn: the hollow opening faces it. */
export const TREE_OPEN = { x: OX / OL, z: OZ / OL, angle: Math.atan2(OZ / OL, OX / OL) }

/** Hollow opening at the base: half-width (rad) and height (m) of the arch. */
export const TREE_HOLLOW = { halfAngle: 0.42, height: 46 }

const POND_ANGLE = TREE_OPEN.angle + 1.08

/** The celestial pond, hugging the base beside the opening (never on the approach path). */
export const POND = {
  x: TX + Math.cos(POND_ANGLE) * 80,
  z: TZ + Math.sin(POND_ANGLE) * 80,
  radius: 46,
}

/** Deterministic PRNG (mulberry32): the same tree on every machine and every load. */
export function treeRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function smooth01(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}
