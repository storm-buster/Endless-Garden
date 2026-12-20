import type { Vector3, Vector4 } from 'three'

/**
 * CPU twin of egCharAvoid() (wind.glsl): pushes a point out of a sphere around the
 * character (y squashed), drifting up a little. Used for the firefly light positions so
 * the lights follow the displaced fireflies. Keep identical to the GLSL.
 */
export const FIREFLY_AVOID_RADIUS = 2.4
export const FIREFLY_AVOID_AMOUNT = 1.3

export function charAvoid(p: Vector3 | Vector4, src: Vector4, radius: number, amount: number): void {
  if (src.w <= 0) return
  const dx = p.x - src.x
  const dy = (p.y - src.y) * 0.6
  const dz = p.z - src.z
  const l = Math.hypot(dx, dy, dz)
  if (l >= radius) return
  let k = 1 - l / radius
  k = k * k * (3 - 2 * k) * src.w
  let ux = 1
  let uy = 0
  let uz = 0
  if (l > 1e-3) {
    ux = dx / l
    uy = dy / l
    uz = dz / l
  }
  uy = uy * 0.5 + 0.3
  p.x += ux * k * amount
  p.y += uy * k * amount
  p.z += uz * k * amount
}

/** applies charAvoid to every live firefly light (w > 0) */
export function avoidLights(lights: Vector4[], src: Vector4): void {
  if (src.w <= 0) return
  for (let i = 0; i < lights.length; i++) {
    const l = lights[i]
    if (l.w > 0) charAvoid(l, src, FIREFLY_AVOID_RADIUS, FIREFLY_AVOID_AMOUNT)
  }
}
