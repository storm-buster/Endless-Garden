/**
 * Live performance telemetry and adaptive-quality outputs (mutable singleton).
 * Written by PerformanceManager; read by the UI stats readout and the debug bridge.
 */
export const perfState = {
  fps: 60,
  /** average frame time in ms over the last sampling window */
  frameMs: 16.7,
  /** worst single frame time in ms over the last sampling window (hitch detector) */
  worstFrameMs: 16.7,
  dpr: 1,
  /** multiplies vegetation draw distances (mirrored to uDistanceScale) */
  distanceScale: 1,
  /** flower instances drawn per LOD (written by Vegetation) */
  flowers: [0, 0, 0] as [number, number, number],
}
