import { describe, expect, it } from 'vitest'
import { backdropLuminance, paletteContrast, uiPalette } from '../../src/components/ui/uiTheme'
import {
  DAY_LENGTH_STOPS,
  MAX_HOUR,
  TIMELINE_MARKERS,
  daySpeedForMinutes,
  formatDayLength,
  fractionToHour,
  hourToFraction,
  nearestDayLengthIndex,
  partOfDay,
  snapHour,
  stepHourForKey,
} from '../../src/components/ui/timeline'
import { DEFAULT_DAY_SPEED } from '../../src/stores/useGardenStore'
import { SUNRISE_HOUR, SUNSET_HOUR } from '../../src/systems/time/celestial'
import { computeEnvironment, createEnvironmentState } from '../../src/systems/lighting/environment'

describe('adaptive interface palette', () => {
  it('keeps the bar text readable at every darkness (WCAG AA)', () => {
    for (let d = 0; d <= 1.0001; d += 0.02) {
      const p = uiPalette(d)
      expect(paletteContrast(p, backdropLuminance(d)), `darkness ${d.toFixed(2)}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('uses denser glass by day and softer ink at night', () => {
    const day = uiPalette(0)
    const night = uiPalette(1)
    expect(day.glassAlpha).toBeGreaterThan(night.glassAlpha)
    expect(night.ink[2]).toBeGreaterThan(night.ink[0]) // cooler
    expect(night.inkAlpha).toBeLessThan(day.inkAlpha)
  })

  it('changes smoothly through the real day', () => {
    const env = createEnvironmentState()
    let prev = uiPalette(computeEnvironment(0, env).uiDarkness)
    for (let m = 1; m <= 24 * 60; m++) {
      const cur = uiPalette(computeEnvironment(m / 60, env).uiDarkness)
      expect(Math.abs(cur.glassAlpha - prev.glassAlpha)).toBeLessThan(0.01)
      for (let c = 0; c < 3; c++) expect(Math.abs(cur.ink[c] - prev.ink[c])).toBeLessThanOrEqual(3)
      prev = cur
    }
  })
})

describe('time slider helpers', () => {
  it('maps hours and fractions', () => {
    expect(hourToFraction(6)).toBeCloseTo(0.25, 9)
    expect(hourToFraction(24)).toBe(0)
    expect(fractionToHour(0.5)).toBe(12)
    expect(fractionToHour(1.2)).toBe(MAX_HOUR)
    expect(fractionToHour(-1)).toBe(0)
  })

  it('places sunrise, noon, golden hour, sunset and midnight markers in order', () => {
    const hours = TIMELINE_MARKERS.map((m) => m.hour)
    for (let i = 1; i < hours.length; i++) expect(hours[i]).toBeGreaterThan(hours[i - 1])
    expect(TIMELINE_MARKERS.map((m) => m.kind)).toEqual(['moon', 'sunrise', 'noon', 'golden', 'sunset', 'moon'])
    const golden = TIMELINE_MARKERS.find((m) => m.kind === 'golden')!
    expect(partOfDay(golden.hour)).toBe('golden hour')
  })

  it('snaps near markers only', () => {
    expect(snapHour(SUNSET_HOUR + 0.05, 0.1)).toBe(SUNSET_HOUR)
    expect(snapHour(SUNRISE_HOUR - 0.3, 0.1)).toBeCloseTo(SUNRISE_HOUR - 0.3, 9)
    expect(snapHour(23.97, 0.1)).toBe(MAX_HOUR)
  })

  it('steps with the keyboard and wraps around midnight', () => {
    expect(stepHourForKey(23.9, 'ArrowRight', false)).toBeCloseTo(0.15, 9)
    expect(stepHourForKey(0.1, 'ArrowLeft', false)).toBeCloseTo(23.85, 9)
    expect(stepHourForKey(10, 'PageUp', false)).toBe(11)
    expect(stepHourForKey(10, 'ArrowUp', true)).toBeCloseTo(10 + 1 / 60, 9)
    expect(stepHourForKey(10, 'Home', false)).toBe(0)
    expect(stepHourForKey(10, 'KeyW', false)).toBeUndefined()
  })

  it('describes the time for screen readers', () => {
    expect(partOfDay(SUNSET_HOUR)).toBe('sunset')
    expect(partOfDay(9)).toBe('morning')
    expect(partOfDay(23)).toBe('night')
    expect(partOfDay(2)).toBe('night')
    expect(partOfDay(17.2)).toBe('golden hour')
  })

  it('offers day-length stops around the default', () => {
    const i = nearestDayLengthIndex(DEFAULT_DAY_SPEED)
    expect(DAY_LENGTH_STOPS[i]).toBe(20)
    expect(daySpeedForMinutes(20)).toBeCloseTo(DEFAULT_DAY_SPEED, 12)
    expect(formatDayLength(120)).toBe('2 h')
    expect(formatDayLength(5)).toBe('5 min')
    expect(nearestDayLengthIndex(0)).toBe(DAY_LENGTH_STOPS.length - 1)
  })
})
