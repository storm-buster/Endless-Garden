/** Angle helpers (radians). Yaw convention: 0 looks toward -Z, positive turns toward -X. */
const TAU = Math.PI * 2

/** Wraps into [-π, π). */
export function wrapAngle(a: number): number {
  let r = (a + Math.PI) % TAU
  if (r < 0) r += TAU
  return r - Math.PI
}

/** Signed shortest rotation from `from` to `to`. */
export function angleDelta(from: number, to: number): number {
  return wrapAngle(to - from)
}

export function lerpAngle(a: number, b: number, t: number): number {
  return a + angleDelta(a, b) * t
}

/** Frame-rate independent exponential approach along the shortest arc. */
export function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  return current + angleDelta(current, target) * (1 - Math.exp(-lambda * dt))
}

/** Yaw whose forward vector (-sin yaw, -cos yaw) points along (dx, dz). */
export function yawOf(dx: number, dz: number): number {
  return Math.atan2(-dx, -dz)
}

/** Log-space interpolation of a positive rate (keeps damping transitions even). */
export function lerpRate(a: number, b: number, t: number): number {
  return Math.exp(Math.log(a) + (Math.log(b) - Math.log(a)) * t)
}

/** Moves `current` toward `target` by at most `maxStep`. */
export function moveToward(current: number, target: number, maxStep: number): number {
  if (Math.abs(target - current) <= maxStep) return target
  return current + Math.sign(target - current) * maxStep
}
