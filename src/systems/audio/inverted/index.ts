import type { InvertedFrame, InvertedScore, InvertedScoreOptions, InvertedScoreStatus } from './types'

export type { InvertedFrame, InvertedScore, InvertedScoreOptions, InvertedScoreStatus } from './types'

/**
 * Factory of the Inverted World score. PLACEHOLDER (silent) until the Inverted Score
 * workstream replaces it with the real implementation behind the same signature.
 */
export function createInvertedScore(opts: InvertedScoreOptions): InvertedScore {
  const output = opts.ctx.createGain()
  output.gain.value = 0
  return {
    output,
    update(_frame: InvertedFrame, _now: number): void {},
    status(): InvertedScoreStatus {
      return { built: false, level: output.gain.value, voices: 0, layers: {} }
    },
    dispose(): void {
      output.disconnect()
    },
  }
}
