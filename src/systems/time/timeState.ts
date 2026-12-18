/**
 * Precise, per-frame time of day. The zustand store holds a throttled copy for the UI
 * (≈10 Hz); everything that renders should read `timeState.hour`.
 */
export const timeState = {
  /** hours in [0, 24) */
  hour: 17.4,
  /** in-game hours advanced during the last frame (0 when paused) */
  deltaHours: 0,
}
