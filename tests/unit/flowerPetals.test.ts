import { describe, expect, it } from 'vitest'
import { measurePetals, speciesPetals } from '../../src/components/vegetation/flowerMaterial'
import { SPECIES, SPECIES_INDEX } from '../../src/systems/terrain/species'

describe('measurePetals (Inverted World petal parameterisation)', () => {
  it('recovers the along-petal ramp and the petal length of a synthetic petal', () => {
    // one petal: 3 rows (t = 0, 0.5, 1) x 2 columns, 4 cm long, sway = 0.3 + 0.4 t
    const part = [1, 1, 1, 1, 1, 1, 0]
    const sway = [0.3, 0.3, 0.5, 0.5, 0.7, 0.7, 0.9]
    const pos = [0, 0, 0, 0.01, 0, 0, 0, 0, 0.02, 0.01, 0, 0.02, 0, 0, 0.04, 0.01, 0, 0.04, 5, 5, 5]
    const s = measurePetals(part, sway, pos)
    expect(s.swayMin).toBeCloseTo(0.3, 6)
    expect(s.swayScale).toBeCloseTo(1 / 0.4, 6)
    expect(s.length).toBeCloseTo(0.04, 6)
  })

  it('rejects ramps that run along a whole spike (no petal curl there)', () => {
    const part = [1, 1]
    const sway = [0.1, 0.6]
    const pos = [0, 0.3, 0, 0, 0.55, 0]
    expect(measurePetals(part, sway, pos).swayScale).toBe(0)
  })

  it('gives every species sane petal stats', () => {
    for (const sp of SPECIES) {
      const s = speciesPetals(sp.id)
      expect(Number.isFinite(s.swayMin)).toBe(true)
      expect(s.length).toBeGreaterThanOrEqual(0)
      expect(s.length).toBeLessThanOrEqual(0.07)
      if (s.swayScale > 0) expect(s.length).toBeGreaterThan(0.002)
    }
    // radial flowers with real petals get a ramp
    for (const name of ['poppy', 'daisy', 'cosmos'] as const) {
      expect(speciesPetals(SPECIES_INDEX[name]).swayScale).toBeGreaterThan(0)
    }
    // the lavender spike carries no per-petal ramp
    expect(speciesPetals(SPECIES_INDEX.lavender).swayScale).toBe(0)
  })
})
