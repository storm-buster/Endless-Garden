/**
 * The garden's musical identity, shared by both worlds.
 *
 *  - the night pad: an open G–D–A voicing (98 / 146.83 / 220 Hz), each partial breathing;
 *  - the garden motif: a short G-major-pentatonic phrase built on the same notes, played
 *    softly by a music-box voice in the garden (dusk and night, sparse by day).
 *
 * The Inverted World score corrupts exactly this material (slower, reversed fragments,
 * minor / tritone harmony, detuned music box), so the player recognises the peaceful
 * music underneath the nightmare.
 */
export const GARDEN_PAD_HZ = [98.0, 146.83, 220.0] as const

export interface MotifNote {
  /** MIDI note number */
  note: number
  /** start, in beats from the phrase start */
  beat: number
  /** length in beats */
  len: number
  /** 0..1 */
  vel: number
}

/** Tempo of the garden motif (beats per minute). */
export const GARDEN_MOTIF_BPM = 64

/** D5 · B4 A4 · G4 … E4 · D4 … G4 — rises back home to the pad's root. */
export const GARDEN_MOTIF: readonly MotifNote[] = [
  { note: 74, beat: 0, len: 1.5, vel: 0.8 },
  { note: 71, beat: 1.5, len: 0.5, vel: 0.55 },
  { note: 69, beat: 2, len: 1, vel: 0.65 },
  { note: 67, beat: 3, len: 2, vel: 0.75 },
  { note: 64, beat: 5, len: 1, vel: 0.5 },
  { note: 62, beat: 6, len: 1.5, vel: 0.6 },
  { note: 67, beat: 7.5, len: 2.5, vel: 0.7 },
]

/** Length of the motif in beats (last note end). */
export const GARDEN_MOTIF_BEATS = GARDEN_MOTIF.reduce((m, n) => Math.max(m, n.beat + n.len), 0)

export function midiToHz(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12)
}
