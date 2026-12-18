import type { HeightFn } from './walk'

/**
 * Distance (m) along a view ray to the terrain, by marching the height field with
 * growing steps and refining the hit by bisection. Returns `maxDistance` when the ray
 * escapes to the sky. Pure; ~40 height samples per call.
 */
export function terrainRayDistance(
  height: HeightFn,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDistance = 140,
): number {
  let prev = 0
  let t = 0.6
  let step = 0.6
  while (t < maxDistance) {
    const y = oy + dy * t
    if (y <= height(ox + dx * t, oz + dz * t)) {
      let lo = prev
      let hi = t
      for (let i = 0; i < 6; i++) {
        const mid = (lo + hi) / 2
        if (oy + dy * mid <= height(ox + dx * mid, oz + dz * mid)) hi = mid
        else lo = mid
      }
      return (lo + hi) / 2
    }
    // above the ground and going up faster than any hill: the ray escapes
    if (dy > 0.25 && y - oy > 40) break
    prev = t
    step = Math.min(6, step * 1.25)
    t += step
  }
  return maxDistance
}
