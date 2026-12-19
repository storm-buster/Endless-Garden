import { Vector2, Vector4 } from 'three'

/**
 * Live wind parameters (mutable singleton). Written by the WindSystem every frame,
 * mirrored into `sharedUniforms.uWind*` and `effectsUniforms.uWindOffset/uWindGusts`.
 */
export interface WindState {
  /** unit xz vector the wind blows toward */
  direction: Vector2
  /** 0..1 base strength */
  strength: number
  /** 0..1 gust currently felt at the camera (the gust bands are local, see windField.ts) */
  gust: number
  /** metres the gust pattern has travelled along `direction` (kept for compatibility) */
  scroll: number
  /** current pattern speed in m/s */
  speed: number
  /** world-space offset (m) the wind pattern has been advected by (∫ direction × speed dt) */
  offset: Vector2
  /**
   * Travelling gust bands (x = along-wind centre in pattern space, y = width m,
   * z = amplitude, 0 = unused, w = seed) — mirrored to `uWindGusts`.
   */
  gusts: Vector4[]
  /**
   * Inverted World travelling front felt at the camera (signed profile of uInvFront,
   * > 0 gust front, < 0 windless ghost wave; 0 without an event). For audio / camera.
   */
  front: number
  /** Inverted World stillness at the camera 0..1 (uInvGaze.z / uInvStill). For audio. */
  still: number
}

export const windState: WindState = {
  direction: new Vector2(0.94, 0.34).normalize(),
  strength: 0.45,
  gust: 0,
  scroll: 0,
  speed: 4,
  offset: new Vector2(0, 0),
  gusts: Array.from({ length: 4 }, () => new Vector4(0, 40, 0, 0)),
  front: 0,
  still: 0,
}
