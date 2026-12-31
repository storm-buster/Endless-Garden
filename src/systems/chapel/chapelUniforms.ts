import { Color, Vector4, type IUniform } from 'three'

/**
 * EXTENSION POINT — Chapel of Eternal Silence global uniforms, merged into every garden
 * material through globalUniforms(). GLSL: systems/chapel/chapelGlsl.ts.
 * Single writer: components/chapel/Chapel.tsx. Neutral (uCpState.y = -1) until it runs.
 */
export const chapelUniforms = {
  /** x = corruption 0..1, y = candle level (-1 = absent), z = resonance glow, w = midnight glow */
  uCpState: { value: new Vector4(0, -1, 0, 0) },
  /** x = pulse radius (m), y = amplitude, z = crimson 0..1 */
  uCpPulse: { value: new Vector4(0, 0, 0, 0) },
  uCpCandles: { value: Array.from({ length: 6 }, () => new Vector4(0, -1000, 0, 0)) },
  uCpCandleColor: { value: new Color(1.0, 0.62, 0.28) },
} satisfies Record<string, IUniform>

export function resetChapelUniforms(): void {
  chapelUniforms.uCpState.value.set(0, -1, 0, 0)
  chapelUniforms.uCpPulse.value.set(0, 0, 0, 0)
  for (const c of chapelUniforms.uCpCandles.value) c.set(0, -1000, 0, 0)
}
