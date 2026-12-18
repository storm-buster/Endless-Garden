import { Color } from 'three'

/**
 * Creates a linear-space Color from an sRGB hex string. All authored palette values
 * in this project are written in sRGB (what an artist picks) and converted once.
 */
export function srgb(hex: string): Color {
  return new Color().setStyle(hex) // three converts CSS/sRGB input to the linear working space
}

/** Linear-space luminance (Rec. 709). */
export function luminance(c: Color): number {
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
}

export function lerpColor(out: Color, a: Color, b: Color, t: number): Color {
  out.r = a.r + (b.r - a.r) * t
  out.g = a.g + (b.g - a.g) * t
  out.b = a.b + (b.b - a.b) * t
  return out
}
