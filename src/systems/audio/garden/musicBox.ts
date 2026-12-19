import { GARDEN_MOTIF, GARDEN_MOTIF_BPM, midiToHz } from '../motif'
import type { Rng } from '../dsp'
import type { PhaseWeights } from '../mix'

/**
 * The garden motif (motif.ts) played by a very soft, warm music-box / kalimba voice:
 * sparse phrases (one every ~25–70 s, mostly golden hour → night, rare by day) with
 * gentle variations — partial phrases, rubato, an occasional transposition within
 * G-major pentatonic or down an octave. Phrase planning is pure (unit-tested); the
 * voice is a few sine partials with click-free envelopes baked into value curves.
 */
export interface PhraseNote {
  /** seconds from the phrase start */
  t: number
  hz: number
  /** 0..1 */
  vel: number
  /** ring time (s) */
  ring: number
}

/** G-major pentatonic pitch classes (G A B D E). */
const PENTA = [7, 9, 11, 2, 4]

/** Moves a MIDI note by `steps` degrees of G-major pentatonic (stays in the scale). */
export function pentatonicShift(note: number, steps: number): number {
  if (steps === 0) return note
  let n = note
  let left = Math.abs(steps)
  const dir = Math.sign(steps)
  while (left > 0) {
    n += dir
    if (PENTA.includes(((n % 12) + 12) % 12)) left--
  }
  return n
}

/** Phrase density by time of day (0..1): golden hour → night, rare by day. */
export function motifDensity(p: PhaseWeights): number {
  return 0.45 * p.dawn + 0.08 * p.morning + 0.06 * p.afternoon + 0.7 * p.golden + 0.95 * p.sunset + 1 * p.twilight + 0.85 * p.night
}

/** Seconds until the next phrase opportunity (25–70 s). */
export function nextPhraseGap(rng: Rng): number {
  return 25 + 45 * rng()
}

export function planPhrase(rng: Rng, out: PhraseNote[] = []): PhraseNote[] {
  out.length = 0
  const notes = GARDEN_MOTIF
  // full phrase most of the time, otherwise the opening or the homecoming
  const r = rng()
  let from = 0
  let to = notes.length
  if (r < 0.28) to = 3 + Math.floor(rng() * 2)
  else if (r < 0.5) from = 3 + Math.floor(rng() * 2)
  // transposition: mostly home, sometimes a pentatonic degree up / down, or an octave lower
  const tr = rng()
  const degrees = tr < 0.7 ? 0 : tr < 0.82 ? 1 : tr < 0.92 ? -1 : 0
  const octave = tr >= 0.92 ? -12 : 0
  const beat = (60 / GARDEN_MOTIF_BPM) * (0.92 + rng() * 0.16)
  const startBeat = notes[from].beat
  const span = notes[to - 1].beat - startBeat || 1
  for (let i = from; i < to; i++) {
    const n = notes[i]
    const x = (n.beat - startBeat) / span
    // rubato: a breath of hesitation, slowing toward the end of the phrase
    const stretch = 1 + 0.12 * x * x
    const jitter = (rng() - 0.5) * 0.08 * beat
    const t = Math.max(0, (n.beat - startBeat) * beat * stretch + (i > from ? jitter : 0))
    const midi = pentatonicShift(n.note, degrees) + octave
    const hz = midiToHz(midi)
    out.push({
      t,
      hz,
      vel: Math.min(1, n.vel * (0.88 + rng() * 0.2) * (i === to - 1 ? 0.9 : 1)),
      ring: Math.min(4.2, 1.4 + n.len * beat * 0.9 + (330 / hz) * 0.6),
    })
  }
  return out
}

/** Music-box voice: renders phrase notes into `dest` on the audio clock. */
export class MusicBox {
  private readonly ctx: AudioContext
  private readonly dest: AudioNode
  private readonly level: number
  live = 0

  constructor(ctx: AudioContext, dest: AudioNode, level: number) {
    this.ctx = ctx
    this.dest = dest
    this.level = level
  }

  play(notes: readonly PhraseNote[], at: number): number {
    let end = at
    for (const n of notes) {
      this.note(n, at + n.t)
      end = Math.max(end, at + n.t + n.ring)
    }
    return end
  }

  private note(n: PhraseNote, at: number): void {
    const ctx = this.ctx
    const amp = this.level * (0.35 + 0.65 * n.vel)
    // warm fundamental, a soft octave and a faint, fast-dying tine partial
    const partials: [number, number, number][] = [
      [1, 1, n.ring],
      [2, 0.16, n.ring * 0.45],
      [5.95, 0.035, 0.22],
    ]
    const g = ctx.createGain()
    g.gain.value = 1
    g.connect(this.dest)
    let pending = partials.length
    const stopAt = at + n.ring + 0.05
    for (const [ratio, rel, ring] of partials) {
      const f = n.hz * ratio
      if (f > 9000) {
        pending--
        continue
      }
      const osc = ctx.createOscillator()
      osc.frequency.value = f
      const env = ctx.createGain()
      env.gain.value = 0
      env.gain.setValueCurveAtTime(envelope(amp * rel, ring), at, ring)
      osc.connect(env).connect(g)
      osc.start(at)
      osc.stop(Math.min(stopAt, at + ring + 0.02))
      this.live++
      osc.onended = () => {
        osc.disconnect()
        env.disconnect()
        this.live--
        if (--pending <= 0) g.disconnect()
      }
    }
    if (pending <= 0) g.disconnect()
  }
}

/** Click-free pluck: 6 ms sine attack, exponential ring, exact zero at both ends. */
export function envelope(peak: number, ring: number, points = 96): Float32Array {
  const out = new Float32Array(points)
  const attack = Math.min(0.006 / ring, 0.2)
  for (let i = 0; i < points; i++) {
    const x = i / (points - 1)
    const rise = x < attack ? Math.sin((x / attack) * (Math.PI / 2)) : 1
    const decay = Math.exp(-4.2 * Math.max(0, x - attack))
    const tail = x > 0.85 ? Math.cos(((x - 0.85) / 0.15) * (Math.PI / 2)) : 1
    out[i] = peak * rise * decay * tail
  }
  out[0] = 0
  out[points - 1] = 0
  return out
}
