import { describe, expect, it } from 'vitest'
import { invertedSkyAmounts } from '../../src/systems/lighting/atmosphereUniforms'

describe('inverted sky amounts', () => {
  it('are all zero in the garden (blend 0)', () => {
    const a = invertedSkyAmounts(0, 0, 0)
    expect(a.coverageFloor).toBe(0)
    expect(a.eye).toBe(0)
    expect(a.towers).toBe(0)
    expect(a.stars).toBe(0)
    expect(a.lining).toBe(0)
  })

  it('reach their full values in the settled Inverted World', () => {
    const a = invertedSkyAmounts(1, 1, 1)
    expect(a.coverageFloor).toBeCloseTo(0.58)
    expect(a.eye).toBeCloseTo(0.34)
    expect(a.towers).toBeCloseTo(0.45)
    expect(a.stars).toBe(1)
    expect(a.lining).toBe(1)
  })

  it('grow monotonically with the blend', () => {
    let prev = invertedSkyAmounts(0, 0, 0)
    for (let i = 1; i <= 20; i++) {
      const b = i / 20
      const a = invertedSkyAmounts(b, b, b)
      expect(a.coverageFloor).toBeGreaterThanOrEqual(prev.coverageFloor)
      expect(a.towers).toBeGreaterThanOrEqual(prev.towers)
      expect(a.stars).toBeGreaterThanOrEqual(prev.stars)
      prev = a
    }
  })
})
