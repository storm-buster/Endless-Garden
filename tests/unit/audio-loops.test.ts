import { describe, expect, it } from 'vitest'
import {
  brownNoise,
  cricketChorus,
  highPass,
  insectShimmer,
  lowPass,
  pinkNoise,
  rms,
  rustleTexture,
  seamlessLoop,
} from '../../src/systems/audio/dsp'
import { mulberry32 } from '../../src/utils/math'

const SR = 22050

/** |x[n] - x[n-1]| for every n, circularly (index 0 = the loop seam). */
function jumps(buf: Float32Array): Float64Array {
  const n = buf.length
  const out = new Float64Array(n)
  for (let i = 0; i < n; i++) out[i] = Math.abs(buf[i] - buf[(i - 1 + n) % n])
  return out
}

/** Seam jump relative to the 99.99th percentile of the interior jumps (<= 1: like the interior). */
function seamRatio(buf: Float32Array, window = 8): number {
  const j = jumps(buf)
  const interior = Array.from(j.slice(64, j.length - 64)).sort((a, b) => a - b)
  const p = interior[Math.floor(interior.length * 0.9999)]
  let seam = 0
  for (let k = 0; k < window; k++) seam = Math.max(seam, j[k])
  return seam / Math.max(p, 1e-12)
}

describe('seamless loops', () => {
  it('circular one-pole filters equal the periodic steady state (no cold start at the wrap)', () => {
    const rng = mulberry32(9)
    const n = 4000
    const x = pinkNoise(new Float32Array(n), rng)
    for (const [name, filter, cutoff] of [
      ['highPass', highPass, 1400],
      ['lowPass', lowPass, 7000],
    ] as const) {
      // reference: filter two periods linearly, keep the second (initial state forgotten)
      const twice = new Float32Array(2 * n)
      twice.set(x, 0)
      twice.set(x, n)
      filter(twice, cutoff, SR)
      const steady = twice.subarray(n)
      const circ = filter(Float32Array.from(x), cutoff, SR, true)
      const cold = filter(Float32Array.from(x), cutoff, SR)
      let errCirc = 0
      let errCold = 0
      for (let i = 0; i < n; i++) {
        errCirc = Math.max(errCirc, Math.abs(circ[i] - steady[i]))
        errCold = Math.max(errCold, Math.abs(cold[i] - steady[i]))
      }
      const scale = rms(steady)
      expect(errCirc / scale, name).toBeLessThan(1e-4)
      // phase 1 behaviour (documented): the cold start is a real discontinuity at the seam
      if (name === 'highPass') expect(errCold / scale, name).toBeGreaterThan(0.05)
    }
  })

  it('every generated loop wraps like an interior sample step', () => {
    const rng = mulberry32(21)
    const wind = seamlessLoop(SR * 3, Math.floor(SR * 0.5), (b) => brownNoise(b, rng))
    const pink = seamlessLoop(SR * 2, Math.floor(SR * 0.2), (b) => pinkNoise(b, rng))
    const rustle = rustleTexture(SR, 2, rng)
    const [cl, cr] = cricketChorus(SR, 3, 8, rng)
    const [il, ir] = insectShimmer(SR, 3, 3, rng)
    // the engine plays the rustle's right channel rotated by half a loop: same signal
    const loops: [string, Float32Array][] = [
      ['wind', wind],
      ['pink', pink],
      ['rustle', rustle],
      ['chorusL', cl],
      ['chorusR', cr],
      ['insectsL', il],
      ['insectsR', ir],
    ]
    for (const [name, buf] of loops) expect(seamRatio(buf), name).toBeLessThanOrEqual(1)
  })

  it('the equal-power crossfade of the wind loop keeps the level (no bump at the seam)', () => {
    const rng = mulberry32(33)
    const len = SR * 4
    const fade = Math.floor(SR * 0.5)
    const ratios: number[] = []
    for (let k = 0; k < 6; k++) {
      const loop = seamlessLoop(len, fade, (b) => brownNoise(b, rng))
      ratios.push(rms(loop, 0, fade) / rms(loop, fade, len))
    }
    const mean = ratios.reduce((a, b) => a + b, 0) / ratios.length
    expect(mean).toBeGreaterThan(0.85)
    expect(mean).toBeLessThan(1.15)
  })
})
