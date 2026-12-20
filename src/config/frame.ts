/**
 * `useFrame` priorities. Lower numbers run first. All values are negative so R3F keeps
 * ownership of the render loop until the post-processing composer (priority 1) renders.
 *
 * Order matters:
 *  controls   → camera pose for this frame is final
 *  time       → time of day advanced
 *  world      → dimension transition advanced (garden ↔ Inverted World)
 *  environment→ sky/light/fog parameters + shared uniforms updated
 *  wind       → wind uniforms updated
 *  streaming  → chunk streaming (needs final camera pose)
 *  lighting   → light follows the camera, shadow frustum updated
 *  effects    → particles and other per-frame work
 */
export const FRAME_PRIORITY = {
  /** frame bookkeeping (stats snapshot + reset) — runs before anything else */
  first: -1000,
  controls: -200,
  time: -150,
  world: -120,
  /** Inverted World event manager (after the transition, before the environment reads its uniforms) */
  events: -115,
  environment: -100,
  wind: -90,
  streaming: -60,
  /** playable character: transformation, pose, secondary motion, attachments (after wind) */
  character: -50,
  /** character effects: particles, vegetation push, audio cues (after the pose) */
  characterFx: -45,
  lighting: -40,
  effects: -20,
  debug: -5,
} as const
