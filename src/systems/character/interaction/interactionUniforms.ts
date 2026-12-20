import { Vector4, type IUniform } from 'three'

/**
 * EXTENSION POINT - owned by the interaction workstream: global uniforms (merged into
 * every garden material through globalUniforms()) that let vegetation react to the
 * playable character. GLSL counterparts: src/shaders/common/wind.glsl (egCharPush,
 * egCharAvoid). Writer: CharacterInteraction (FRAME_PRIORITY.characterFx).
 *
 * Every strength is 0 while the character is hidden (first-person view) or not placed:
 * the shaders then skip the whole push (uniform branch) and the garden is unchanged.
 */
export const CH_PUSH_SLOTS = 8

export const interactionUniforms = {
  /**
   * Push sources: x/y = world x/z, z = radius (m), w = strength (0 = unused).
   * Slot 0 = the body (bends plants outward around the legs), 1/2 = the feet (press
   * down), 3.. = decaying trail of recent footprints / body positions (gradual return).
   */
  uChPush: { value: Array.from({ length: CH_PUSH_SLOTS }, () => new Vector4(0, 0, 1, 0)) },
  /** bounding circle of every source and the ripple: xy centre, z radius; w > 0 enables the push */
  uChPushBound: { value: new Vector4(0, 0, 0, 0) },
  /** running ripple through the grass: xy origin, z ring radius (m), w amplitude */
  uChRipple: { value: new Vector4(0, 0, 0, 0) },
  /** presence (fireflies keep away): xyz body centre (chest height), w strength 0..1 */
  uChAvoid: { value: new Vector4(0, -1000, 0, 0) },
  /** running disturbance (petals scatter): xyz body centre, w strength 0..1 */
  uChScatter: { value: new Vector4(0, -1000, 0, 0) },
} satisfies Record<string, IUniform>
