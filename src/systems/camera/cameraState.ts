import { Vector3 } from 'three'

/**
 * Live camera pose (mutable singleton), written by the CameraRig every frame.
 * It survives canvas remounts (quality changes), so the rig restores the pose from
 * here when `initialized` is true.
 */
export const cameraState = {
  position: new Vector3(0, 2, 0),
  /** radians; 0 looks toward -Z, positive turns toward -X */
  yaw: 0,
  /** radians; positive looks up */
  pitch: 0,
  /** terrain height under the camera */
  groundHeight: 0,
  /** horizontal speed in m/s (for head bob, footsteps, audio) */
  speed: 0,
  /** distance (m) the cinematic camera wants in focus (depth of field) */
  focusDistance: 12,
  /** true once a rig has written a pose */
  initialized: false,
  /**
   * One-shot teleport request (debug bridge / QA soak tests). The CameraRig must apply
   * it at the start of its next frame (reset smoothing/velocity) and set it back to null.
   */
  teleportRequest: null as null | { x: number; z: number; yaw?: number; pitch?: number },
}
