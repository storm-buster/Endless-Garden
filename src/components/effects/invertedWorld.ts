/**
 * Pure helpers shared by the ambient effects for the Inverted World (petals, birds and
 * the atmospheric particles). No three.js, no React: unit-tested in
 * tests/unit/effects-inverted.test.ts.
 */

export interface WorldBlendSource {
  blend: number
  outer: number
  inner: number
  fracture: number
  hush: number
  from: 'garden' | 'inverted'
}

export interface WorldSpan {
  /** lowest per-point inverted blend anywhere in the world right now */
  lo: number
  /** highest per-point inverted blend anywhere in the world right now */
  hi: number
}

/**
 * Range of egWorldBlendAt() over the world. Settled: both equal the blend. During a
 * transition the front separates `outer` (outside) from `inner` (inside).
 */
export function worldBlendSpan(w: WorldBlendSource, out: WorldSpan): WorldSpan {
  out.lo = Math.min(w.outer, w.inner)
  out.hi = Math.max(w.outer, w.inner)
  return out
}

/** True when any Inverted World particle can be visible (else the layer is not drawn). */
export function invertedParticlesActive(w: WorldBlendSource): boolean {
  return Math.max(w.outer, w.inner) > 0.001 || w.fracture > 0.001
}

/**
 * How still the inverted particles hang (0 = drifting .. 1 = motionless): the global
 * stillness event, and the hush while the Inverted World is being left ("wind and life
 * stop"). Entering, the hush stops the garden's wind but the new particles keep rising.
 */
export function invertedStillness(w: WorldBlendSource, gazeStill: number): number {
  const hush = w.from === 'inverted' ? w.hush : 0
  return Math.min(1, Math.max(0, gazeStill, hush))
}

export interface InvertedParticleCounts {
  ash: number
  spores: number
  embers: number
  dust: number
  wisps: number
}

/**
 * Particle budget for a quality preset, derived from its firefly count (the night
 * particle budget: 2500 low .. 15000 ultra; the petal count is 0 on low).
 */
export function invertedParticleCounts(fireflies: number): InvertedParticleCounts {
  const f = Math.max(0, fireflies)
  return {
    ash: Math.round(f * 0.1),
    spores: Math.round(f * 0.04),
    embers: Math.round(f * 0.012),
    dust: Math.round(f * 0.12),
    wisps: Math.max(f > 0 ? 8 : 0, Math.round(f * 0.004)),
  }
}

/**
 * Petal visibility drawn anywhere: the garden petals where the garden is, the inverted
 * petals where the Inverted World is. Equals the garden value when the garden is settled.
 */
export function petalsDrawn(gardenVis: number, invertedVis: number, span: WorldSpan): number {
  return Math.max(gardenVis * (1 - span.lo), invertedVis * span.hi)
}
