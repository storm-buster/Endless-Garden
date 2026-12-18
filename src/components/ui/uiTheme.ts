import { smoothstep } from '../../utils/math'

/**
 * Adaptive interface palette (pure). Smoked glass with light ink at every hour, so
 * legibility never dips through a light/dark crossover:
 *  - bright day  → a slightly darker, denser glass and warm ivory ink
 *  - night       → a lighter, more transparent glass with softer, cooler ink
 * Driven by `environmentState.uiDarkness` (0 = bright sky, 1 = dark sky).
 */
export type Rgb = [number, number, number]

export interface UiPalette {
  ink: Rgb
  inkAlpha: number
  glass: Rgb
  glassAlpha: number
  borderAlpha: number
  shadowAlpha: number
  accent: Rgb
}

const DAY_INK: Rgb = [250, 246, 238]
const NIGHT_INK: Rgb = [224, 231, 250]
const DAY_GLASS: Rgb = [24, 28, 40]
const NIGHT_GLASS: Rgb = [10, 14, 30]
const DAY_ACCENT: Rgb = [255, 228, 186]
const NIGHT_ACCENT: Rgb = [196, 212, 255]

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ]
}

export function uiPalette(darkness: number): UiPalette {
  const t = smoothstep(0, 1, darkness)
  return {
    ink: mix(DAY_INK, NIGHT_INK, t),
    inkAlpha: 0.96 + (0.88 - 0.96) * t,
    glass: mix(DAY_GLASS, NIGHT_GLASS, t),
    glassAlpha: 0.44 + (0.3 - 0.44) * t,
    borderAlpha: 0.17 + (0.11 - 0.17) * t,
    shadowAlpha: 0.2 + (0.34 - 0.2) * t,
    accent: mix(DAY_ACCENT, NIGHT_ACCENT, t),
  }
}

/** Approximate luminance of what sits behind the bar (lower meadow) for a darkness. */
export function backdropLuminance(darkness: number): number {
  return 0.26 + (0.01 - 0.26) * darkness
}

function channel(c: number): number {
  const s = c / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

export function relativeLuminance(rgb: Rgb): number {
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])
}

/** WCAG contrast of the ink over the glass composited on the expected backdrop. */
export function paletteContrast(p: UiPalette, backdrop: number): number {
  const glass = relativeLuminance(p.glass) * p.glassAlpha + backdrop * (1 - p.glassAlpha)
  const ink = relativeLuminance(p.ink) * p.inkAlpha + glass * (1 - p.inkAlpha)
  const hi = Math.max(ink, glass)
  const lo = Math.min(ink, glass)
  return (hi + 0.05) / (lo + 0.05)
}

/** Writes the palette as CSS custom properties (space-separated rgb for `rgb(var() / a)`). */
export function applyPalette(el: HTMLElement, p: UiPalette): void {
  const s = el.style
  s.setProperty('--ui-ink', p.ink.join(' '))
  s.setProperty('--ui-ink-a', p.inkAlpha.toFixed(3))
  s.setProperty('--ui-glass', p.glass.join(' '))
  s.setProperty('--ui-glass-a', p.glassAlpha.toFixed(3))
  s.setProperty('--ui-border-a', p.borderAlpha.toFixed(3))
  s.setProperty('--ui-shadow-a', p.shadowAlpha.toFixed(3))
  s.setProperty('--ui-accent', p.accent.join(' '))
}
