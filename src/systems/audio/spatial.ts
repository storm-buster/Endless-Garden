import { clamp, smoothstep } from '../../utils/math'

/**
 * Cheap spatialisation for world-placed sound sources (pure): stereo pan from the
 * listener's yaw, distance attenuation, air absorption (low-pass) and a reverb send
 * that grows with distance.
 */
export interface Spatial {
  distance: number
  pan: number
  gain: number
  /** low-pass cutoff (Hz) */
  cutoff: number
  /** reverb send 0..1 */
  wet: number
}

export function createSpatial(): Spatial {
  return { distance: 0, pan: 0, gain: 1, cutoff: 16000, wet: 0.1 }
}

export function spatialize(
  listenerX: number,
  listenerZ: number,
  listenerYaw: number,
  sourceX: number,
  sourceZ: number,
  refDistance: number,
  out: Spatial,
): Spatial {
  const dx = sourceX - listenerX
  const dz = sourceZ - listenerZ
  const d = Math.hypot(dx, dz)
  out.distance = d
  // right vector for yaw (0 looks toward -Z): (cos yaw, -sin yaw)
  const side = d > 1e-3 ? (dx * Math.cos(listenerYaw) - dz * Math.sin(listenerYaw)) / d : 0
  out.pan = clamp(side * 0.9, -0.92, 0.92)
  out.gain = Math.pow(refDistance / Math.max(refDistance, d), 0.9)
  out.cutoff = clamp(17000 * Math.exp(-d / 75), 1600, 16000)
  out.wet = 0.1 + 0.55 * smoothstep(8, 150, d)
  return out
}
