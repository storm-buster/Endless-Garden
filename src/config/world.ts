/**
 * Global, immutable world constants shared by every subsystem.
 *
 * Coordinate conventions (used everywhere):
 *  - Units are metres, +Y is up.
 *  - +X = east, -X = west, -Z = north, +Z = south.
 *  - Camera yaw 0 looks toward -Z (north); positive yaw turns left (toward -X / west).
 */
export const WORLD = {
  /** Seed shared by the JS and GLSL noise implementations (must stay a uint32). */
  seed: 1729,
  /** Edge length of a streaming chunk in metres. */
  chunkSize: 32,
  /** Eye height of the walking camera above the terrain. */
  eyeHeight: 1.55,
  /** Spawn point (x, z) and initial look direction (degrees). */
  spawn: { x: 1128, z: -312, yawDeg: 70, pitchDeg: -2 },
  /** Distance at which atmospheric fog reaches 100 % (hides the world edge). */
  fogFar: 2600,
  /** Camera far plane. Must be > fogFar. */
  cameraFar: 3200,
  cameraNear: 0.08,
  cameraFov: 60,
  /** Maximum number of firefly point-light proxies passed to vegetation shaders. */
  maxFireflyLights: 8,
} as const

export type Vec2Tuple = [number, number]
