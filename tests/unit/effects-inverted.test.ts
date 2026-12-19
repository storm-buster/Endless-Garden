import { describe, expect, it } from 'vitest'
import {
  invertedParticleCounts,
  invertedParticlesActive,
  invertedStillness,
  petalsDrawn,
  worldBlendSpan,
  type WorldSpan,
} from '../../src/components/effects/invertedWorld'
import { QUALITY_PRESETS } from '../../src/config/quality'
import { createWorldState, evaluateTransition } from '../../src/systems/world/worldState'

describe('Inverted World ambient effects', () => {
  const span: WorldSpan = { lo: 0, hi: 0 }

  it('are not drawn while the garden is settled', () => {
    const g = createWorldState('garden')
    expect(invertedParticlesActive(g)).toBe(false)
    expect(worldBlendSpan(g, span)).toEqual({ lo: 0, hi: 0 })
    // garden petals exactly as before, no inverted petals
    expect(petalsDrawn(0.4, 0.7, span)).toBe(0.4)
    expect(petalsDrawn(0, 0.7, span)).toBe(0)
    expect(invertedStillness(g, 0)).toBe(0)
  })

  it('emerge with the fracture and fill the world with the wave', () => {
    const s = createWorldState('garden')
    expect(invertedParticlesActive(evaluateTransition('garden', 0.5, false, s))).toBe(true) // the front exists
    expect(evaluateTransition('garden', 2.5, false, s).fracture).toBeGreaterThan(0.3)
    const settled = createWorldState('inverted')
    expect(invertedParticlesActive(settled)).toBe(true)
    expect(worldBlendSpan(settled, span)).toEqual({ lo: 1, hi: 1 })
    expect(petalsDrawn(0.4, 0.7, span)).toBe(0.7)
  })

  it('hang still while the Inverted World is left, and with the global stillness', () => {
    const s = createWorldState('inverted')
    expect(invertedStillness(evaluateTransition('inverted', 2.0, false, s), 0)).toBeCloseTo(1, 5)
    expect(invertedStillness(evaluateTransition('garden', 2.0, false, createWorldState('garden')), 0)).toBe(0)
    expect(invertedStillness(createWorldState('inverted'), 0.6)).toBe(0.6)
  })

  it('scale the particle counts with the quality preset', () => {
    const c = (q: keyof typeof QUALITY_PRESETS) => invertedParticleCounts(QUALITY_PRESETS[q].fireflies)
    const low = c('low')
    const high = c('high')
    const ultra = c('ultra')
    expect(low.ash).toBeGreaterThan(0)
    expect(low.wisps).toBeGreaterThan(0)
    expect(high.ash).toBeGreaterThan(low.ash)
    expect(ultra.dust).toBeGreaterThan(high.dust)
    // embers stay rare
    expect(high.embers).toBeLessThan(high.ash / 4)
    const total = (k: typeof high) => k.ash + k.spores + k.embers + k.dust
    expect(total(ultra)).toBeLessThan(5000)
  })
})
