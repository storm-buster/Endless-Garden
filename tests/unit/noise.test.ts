import { describe, expect, it } from 'vitest'
import { fbm2, hash2, hash2D, noise2 } from '../../src/systems/terrain/noise'
import { terrainHeight, terrainNormal } from '../../src/systems/terrain/heightField'

describe('integer hash', () => {
  it('is deterministic and 32-bit unsigned', () => {
    const a = hash2(65536, 65536)
    expect(a).toBe(hash2(65536, 65536))
    expect(a).toBeGreaterThanOrEqual(0)
    expect(a).toBeLessThan(2 ** 32)
    expect(Number.isInteger(a)).toBe(true)
  })

  it('differs between neighbouring cells', () => {
    const seen = new Set<number>()
    for (let i = 0; i < 64; i++) for (let j = 0; j < 64; j++) seen.add(hash2(65536 + i, 65536 + j))
    expect(seen.size).toBe(64 * 64)
  })

  it('hash2D is uniform-ish in [0,1)', () => {
    let sum = 0
    const n = 20000
    for (let i = 0; i < n; i++) {
      const v = hash2D(i * 1.37 - 5000, i * 0.71 + 300)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThan(1)
      sum += v
    }
    expect(sum / n).toBeGreaterThan(0.47)
    expect(sum / n).toBeLessThan(0.53)
  })
})

describe('gradient noise', () => {
  it('stays within [-1.1, 1.1] and is centred', () => {
    let min = Infinity
    let max = -Infinity
    let sum = 0
    const n = 40000
    for (let i = 0; i < n; i++) {
      const v = noise2(i * 0.173 - 3000, (i % 211) * 0.391 + 17)
      min = Math.min(min, v)
      max = Math.max(max, v)
      sum += v
    }
    expect(min).toBeGreaterThan(-1.1)
    expect(max).toBeLessThan(1.1)
    expect(Math.abs(sum / n)).toBeLessThan(0.05)
  })

  it('is continuous across lattice boundaries', () => {
    for (let i = -20; i < 20; i++) {
      const a = noise2(i - 1e-7, 0.37)
      const b = noise2(i + 1e-7, 0.37)
      expect(Math.abs(a - b)).toBeLessThan(1e-5)
    }
  })

  it('fbm is normalised', () => {
    for (let i = 0; i < 5000; i++) {
      const v = fbm2(i * 0.0131, i * 0.0077 - 9, 4)
      expect(Math.abs(v)).toBeLessThan(1.1)
    }
  })
})

describe('terrain height field', () => {
  it('is gentle, bounded and has unit normals', () => {
    let maxAbs = 0
    let maxSlope = 0
    for (let x = -3000; x <= 3000; x += 37) {
      for (let z = -3000; z <= 3000; z += 41) {
        const h = terrainHeight(x, z)
        maxAbs = Math.max(maxAbs, Math.abs(h))
        const n = terrainNormal(x, z)
        expect(Math.abs(n.length() - 1)).toBeLessThan(1e-6)
        maxSlope = Math.max(maxSlope, 1 - n.y)
      }
    }
    expect(maxAbs).toBeLessThan(30)
    // 1 - cos(25°) ≈ 0.094 — the meadow never becomes a cliff
    expect(maxSlope).toBeLessThan(0.094)
  })

  it('is deterministic', () => {
    expect(terrainHeight(123.4, -567.8)).toBe(terrainHeight(123.4, -567.8))
  })
})
