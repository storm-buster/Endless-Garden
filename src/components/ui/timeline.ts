import { SOLAR_NOON, SUNRISE_HOUR, SUNSET_HOUR } from '../../systems/time/celestial'
import { clamp, wrapHour } from '../../utils/math'

/** Pure helpers for the 24-hour time slider and the settings controls. */
export type MarkerKind = 'moon' | 'sunrise' | 'noon' | 'golden' | 'sunset'

export interface TimelineMarker {
  kind: MarkerKind
  hour: number
  label: string
}

/** Start of the warm, low light before sunset (the default start hour sits here). */
export const GOLDEN_HOUR = SUNSET_HOUR - 1.25

export const TIMELINE_MARKERS: readonly TimelineMarker[] = [
  { kind: 'moon', hour: 0, label: 'Midnight' },
  { kind: 'sunrise', hour: SUNRISE_HOUR, label: 'Sunrise' },
  { kind: 'noon', hour: SOLAR_NOON, label: 'Noon' },
  { kind: 'golden', hour: GOLDEN_HOUR, label: 'Golden hour' },
  { kind: 'sunset', hour: SUNSET_HOUR, label: 'Sunset' },
  { kind: 'moon', hour: 24, label: 'Midnight' },
]

export const MAX_HOUR = 24 - 1 / 600

export function hourToFraction(hour: number): number {
  return wrapHour(hour) / 24
}

export function fractionToHour(f: number): number {
  return Math.min(MAX_HOUR, clamp(f, 0, 1) * 24)
}

/** Snaps to a marker when within `threshold` hours (precise sunrise/sunset scrubbing). */
export function snapHour(hour: number, threshold: number): number {
  for (const m of TIMELINE_MARKERS) {
    if (Math.abs(hour - m.hour) <= threshold) return Math.min(MAX_HOUR, m.hour)
  }
  return hour
}

/** Keyboard stepping on the slider (wraps around midnight). */
export function stepHourForKey(hour: number, key: string, fine: boolean): number | undefined {
  const step = fine ? 1 / 60 : 0.25
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return wrapHour(hour + step)
    case 'ArrowLeft':
    case 'ArrowDown':
      return wrapHour(hour - step)
    case 'PageUp':
      return wrapHour(hour + 1)
    case 'PageDown':
      return wrapHour(hour - 1)
    case 'Home':
      return 0
    case 'End':
      return MAX_HOUR
    default:
      return undefined
  }
}

/** Words for screen readers: "18:52, sunset". */
export function partOfDay(hour: number): string {
  const h = wrapHour(hour)
  if (Math.abs(h - SUNSET_HOUR) < 0.5) return 'sunset'
  if (Math.abs(h - SUNRISE_HOUR) < 0.5) return 'sunrise'
  if (h < SUNRISE_HOUR - 0.5) return h < 4.5 ? 'night' : 'dawn'
  if (h < 11) return 'morning'
  if (h < 14) return 'midday'
  if (h < 17) return 'afternoon'
  if (h < SUNSET_HOUR - 0.5) return 'golden hour'
  if (h < 21.2) return 'twilight'
  return 'night'
}

/** Day-length presets (real minutes for 24 in-game hours). */
export const DAY_LENGTH_STOPS: readonly number[] = [2, 5, 10, 20, 30, 60, 120]

export function daySpeedForMinutes(minutes: number): number {
  return 24 / (minutes * 60)
}

export function nearestDayLengthIndex(daySpeed: number): number {
  if (!(daySpeed > 0)) return DAY_LENGTH_STOPS.length - 1
  const minutes = 24 / daySpeed / 60
  let best = 0
  let bestErr = Infinity
  DAY_LENGTH_STOPS.forEach((m, i) => {
    const err = Math.abs(Math.log(m / minutes))
    if (err < bestErr) {
      bestErr = err
      best = i
    }
  })
  return best
}

export function formatDayLength(minutes: number): string {
  return minutes >= 60 ? `${minutes / 60} h` : `${minutes} min`
}

/** Colour of the day for the slider track: night → dawn → day → sunset → night. */
export function dayGradientCss(): string {
  const pct = (h: number) => `${((h / 24) * 100).toFixed(2)}%`
  const stops: [string, number][] = [
    ['rgb(70 88 150 / 0.75)', 0],
    ['rgb(86 96 160 / 0.75)', SUNRISE_HOUR - 1.1],
    ['rgb(236 150 150 / 0.9)', SUNRISE_HOUR],
    ['rgb(252 220 170 / 0.9)', SUNRISE_HOUR + 1.2],
    ['rgb(250 246 226 / 0.95)', SOLAR_NOON],
    ['rgb(255 214 150 / 0.95)', SUNSET_HOUR - 1.6],
    ['rgb(246 140 96 / 0.95)', SUNSET_HOUR],
    ['rgb(140 104 176 / 0.85)', SUNSET_HOUR + 1.1],
    ['rgb(70 88 150 / 0.75)', 24],
  ]
  return `linear-gradient(90deg, ${stops.map(([c, h]) => `${c} ${pct(h)}`).join(', ')})`
}
