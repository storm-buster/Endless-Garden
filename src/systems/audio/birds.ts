import { clamp } from '../../utils/math'
import type { Rng } from './dsp'

/**
 * Synthesized bird (and owl) songs (pure, unit-tested). Each singer is an individual
 * with its own pitch, tempo and a personal motif that it repeats with variations, like
 * a real bird on its perch. Songs are lists of notes; the engine turns every note into
 * an oscillator with pre-computed frequency and amplitude curves.
 */
export type Species = 'blackbird' | 'robin' | 'chaffinch' | 'sparrow' | 'warbler' | 'dove' | 'lark' | 'owl'

export interface BirdNote {
  /** start offset within the song (s) */
  t: number
  dur: number
  f0: number
  f1: number
  /** glide shape: 0 linear, > 0 fast start (ease-out), < 0 slow start */
  bend: number
  vibRate: number
  /** relative vibrato depth (0.02 = ±2 %) */
  vibDepth: number
  amp: number
  /** attack as a fraction of the duration */
  attack: number
  /** timbre: 0 pure, 1 soft harmonics, 2 rich */
  wave: 0 | 1 | 2
  /** breathy noise share (owl, dove) */
  breath?: number
}

export interface Singer {
  species: Species
  pitch: number
  tempo: number
  /** personal motif: pitch ratios and duration factors reused by every song */
  motif: number[]
  motifDur: number[]
  songsLeft: number
  /** seconds between songs */
  gapMin: number
  gapMax: number
  /** reference distance for loudness (louder species carry further) */
  loudness: number
}

const range = (rng: Rng, a: number, b: number) => a + (b - a) * rng()
const int = (rng: Rng, a: number, b: number) => Math.floor(range(rng, a, b + 1))

const GAPS: Record<Species, [number, number]> = {
  blackbird: [3.5, 8],
  robin: [3, 7],
  chaffinch: [6, 12],
  sparrow: [2, 6],
  warbler: [5, 10],
  dove: [9, 18],
  lark: [0.8, 2.5],
  owl: [25, 60],
}

const LOUDNESS: Record<Species, number> = {
  blackbird: 1,
  robin: 0.8,
  chaffinch: 0.9,
  sparrow: 0.75,
  warbler: 0.7,
  dove: 0.8,
  lark: 0.65,
  owl: 1,
}

export function createSinger(species: Species, rng: Rng): Singer {
  const motifLength = species === 'blackbird' ? int(rng, 4, 6) : species === 'robin' ? int(rng, 5, 8) : 6
  const motif: number[] = []
  const motifDur: number[] = []
  for (let i = 0; i < motifLength; i++) {
    motif.push(range(rng, 0.75, 1.35))
    motifDur.push(range(rng, 0.6, 1.5))
  }
  const [gapMin, gapMax] = GAPS[species]
  return {
    species,
    pitch: range(rng, 0.9, 1.12),
    tempo: range(rng, 0.88, 1.15),
    motif,
    motifDur,
    songsLeft: species === 'owl' ? int(rng, 1, 3) : species === 'lark' ? int(rng, 3, 6) : int(rng, 3, 9),
    gapMin,
    gapMax,
    loudness: LOUDNESS[species],
  }
}

function note(partial: Partial<BirdNote> & Pick<BirdNote, 't' | 'dur' | 'f0'>): BirdNote {
  return {
    f1: partial.f0,
    bend: 0,
    vibRate: 0,
    vibDepth: 0,
    amp: 1,
    attack: 0.15,
    wave: 0,
    ...partial,
  }
}

/** One song of a singer (offsets relative to its start). */
export function songFor(s: Singer, rng: Rng): BirdNote[] {
  const notes: BirdNote[] = []
  const P = s.pitch
  const T = s.tempo
  let t = 0
  switch (s.species) {
    case 'blackbird': {
      // fluted, low, mellow phrase + a soft twittery ending
      for (let i = 0; i < s.motif.length; i++) {
        if (rng() < 0.12) continue // small variations between songs
        const base = 1900 * P * s.motif[i] * range(rng, 0.97, 1.03)
        const dur = (0.1 + 0.16 * s.motifDur[i]) / T
        const glide = range(rng, -0.25, 0.3)
        notes.push(note({ t, dur, f0: base, f1: base * (1 + glide), bend: range(rng, -1, 1.5), vibRate: 28, vibDepth: 0.012, amp: range(rng, 0.65, 1), attack: 0.2, wave: 1 }))
        t += dur + range(rng, 0.03, 0.09) / T
      }
      const tw = int(rng, 2, 5)
      for (let i = 0; i < tw; i++) {
        const f = range(rng, 4200, 6400) * P
        const dur = range(rng, 0.025, 0.055)
        notes.push(note({ t, dur, f0: f, f1: f * range(rng, 0.7, 0.95), bend: 1, amp: 0.35, attack: 0.1, wave: 0 }))
        t += dur + range(rng, 0.015, 0.035)
      }
      break
    }
    case 'robin': {
      // high, thin and liquid, wide leaps, varied lengths
      for (let i = 0; i < s.motif.length; i++) {
        const base = 3600 * P * s.motif[i] * range(rng, 0.94, 1.06)
        const dur = (0.05 + 0.18 * s.motifDur[i] * rng()) / T
        notes.push(note({ t, dur, f0: base, f1: base * range(rng, 0.75, 1.3), bend: range(rng, -1, 1), vibRate: range(rng, 30, 55), vibDepth: range(rng, 0, 0.03), amp: range(rng, 0.5, 0.9), attack: 0.12, wave: 0 }))
        t += dur + range(rng, 0.02, 0.08) / T
      }
      break
    }
    case 'chaffinch': {
      // accelerating, descending trill then a terminal flourish
      const sections: [number, number, number][] = [
        [int(rng, 4, 6), 5200, 0.09],
        [int(rng, 4, 6), 4200, 0.075],
        [int(rng, 3, 4), 3300, 0.06],
      ]
      for (const [count, f, step] of sections) {
        for (let i = 0; i < count; i++) {
          const f0 = f * P * range(rng, 0.98, 1.02)
          notes.push(note({ t, dur: step * 0.6 / T, f0, f1: f0 * 0.72, bend: 1.2, amp: 0.75, attack: 0.08, wave: 1 }))
          t += step / T
        }
      }
      notes.push(note({ t: t + 0.03, dur: 0.22 / T, f0: 4700 * P, f1: 2500 * P, bend: -0.6, vibRate: 40, vibDepth: 0.02, amp: 0.9, attack: 0.1, wave: 1 }))
      t += 0.25 / T
      break
    }
    case 'sparrow': {
      const count = int(rng, 2, 5)
      for (let i = 0; i < count; i++) {
        const f0 = range(rng, 4600, 6000) * P
        const dur = range(rng, 0.05, 0.08)
        notes.push(note({ t, dur, f0, f1: f0 * range(rng, 0.55, 0.7), bend: 1.4, amp: range(rng, 0.6, 0.9), attack: 0.08, wave: 2 }))
        t += dur + range(rng, 0.08, 0.2)
      }
      break
    }
    case 'warbler': {
      // willow-warbler cascade: soft notes descending sweetly
      const count = int(rng, 10, 15)
      const from = 4600 * P
      const to = 2900 * P
      for (let i = 0; i < count; i++) {
        const x = i / (count - 1)
        const f = from + (to - from) * x
        notes.push(note({ t, dur: 0.06 / T, f0: f * 1.08, f1: f * 0.92, bend: 0.5, amp: 0.55 + 0.35 * Math.sin(Math.PI * x), attack: 0.2, wave: 0 }))
        t += (0.085 - 0.012 * x) / T
      }
      break
    }
    case 'dove': {
      // wood pigeon: "coo-COO-coo, coo-coo", soft and low
      const pattern = [0.32, 0.55, 0.3, 0.28, 0.42]
      const gaps = [0.12, 0.18, 0.4, 0.12, 0]
      const f = 480 * P
      pattern.forEach((dur, i) => {
        const emph = i === 1 ? 1.06 : 1
        notes.push(note({ t, dur: dur / T, f0: f * 0.96 * emph, f1: f * 0.9 * emph, bend: -0.5, vibRate: 5, vibDepth: 0.008, amp: i === 1 ? 1 : 0.75, attack: 0.35, wave: 1, breath: 0.12 }))
        t += (dur + gaps[i]) / T
      })
      break
    }
    case 'lark': {
      // skylark: long, high, continuous warbling far above the meadow
      const count = int(rng, 36, 70)
      let f = range(rng, 3200, 4600) * P
      for (let i = 0; i < count; i++) {
        f = clamp(f * range(rng, 0.82, 1.2), 2600 * P, 6400 * P)
        const dur = range(rng, 0.035, 0.11)
        notes.push(note({ t, dur, f0: f, f1: f * range(rng, 0.8, 1.25), bend: range(rng, -1, 1), vibRate: range(rng, 25, 60), vibDepth: range(rng, 0, 0.04), amp: range(rng, 0.45, 0.85), attack: 0.1, wave: rng() < 0.5 ? 0 : 1 }))
        t += dur + range(rng, 0.005, 0.04)
      }
      break
    }
    case 'owl': {
      // tawny owl: "hooo …… hu, hu-hu-hoooooo" (wavering)
      const f = 420 * P
      notes.push(note({ t: 0, dur: 0.75, f0: f * 1.03, f1: f * 0.97, bend: -0.3, vibRate: 4, vibDepth: 0.006, amp: 0.9, attack: 0.25, wave: 1, breath: 0.18 }))
      t = 0.75 + range(rng, 2.4, 3.6)
      notes.push(note({ t, dur: 0.13, f0: f * 1.06, f1: f, amp: 0.55, attack: 0.3, wave: 1, breath: 0.15 }))
      t += 0.42
      notes.push(note({ t, dur: 0.12, f0: f * 1.04, f1: f, amp: 0.5, attack: 0.3, wave: 1, breath: 0.15 }))
      t += 0.25
      notes.push(note({ t, dur: 0.12, f0: f * 1.04, f1: f, amp: 0.55, attack: 0.3, wave: 1, breath: 0.15 }))
      t += 0.24
      notes.push(note({ t, dur: 1.35, f0: f * 1.08, f1: f * 0.94, bend: -0.2, vibRate: 7, vibDepth: 0.035, amp: 1, attack: 0.12, wave: 1, breath: 0.2 }))
      t += 1.35
      break
    }
  }
  return notes
}

/** Duration of a song (s). */
export function songDuration(notes: readonly BirdNote[]): number {
  let end = 0
  for (const n of notes) end = Math.max(end, n.t + n.dur)
  return end
}

/** Frequency automation curve for a note (glide + vibrato). */
export function frequencyCurve(n: BirdNote, points: number, out = new Float32Array(points)): Float32Array {
  for (let i = 0; i < points; i++) {
    const x = i / (points - 1)
    // bend > 0: most of the glide happens early (sweeps), < 0: late
    const shaped = n.bend >= 0 ? 1 - Math.pow(1 - x, 1 + n.bend) : Math.pow(x, 1 - n.bend)
    const f = n.f0 + (n.f1 - n.f0) * shaped
    const vib = n.vibDepth > 0 ? 1 + n.vibDepth * Math.sin(2 * Math.PI * n.vibRate * n.dur * x) : 1
    out[i] = clamp(f * vib, 40, 16000)
  }
  return out
}

/** Amplitude envelope curve for a note (smooth attack, gentle release, never clicks). */
export function amplitudeCurve(n: BirdNote, points: number, out = new Float32Array(points)): Float32Array {
  const a = clamp(n.attack, 0.02, 0.6)
  for (let i = 0; i < points; i++) {
    const x = i / (points - 1)
    const rise = x < a ? Math.sin((x / a) * (Math.PI / 2)) : 1
    const fall = x > a ? Math.pow(Math.cos(((x - a) / (1 - a)) * (Math.PI / 2)), 0.8) : 1
    out[i] = n.amp * rise * fall
  }
  out[0] = 0
  out[points - 1] = 0
  return out
}

export type SpeciesWeights = Partial<Record<Species, number>>

/** Species mix for the moment: dawn chorus, daytime meadow, dusk song. */
export function speciesWeights(eveningShare: number, dawn: number): SpeciesWeights {
  const day: SpeciesWeights = { lark: 0.22, chaffinch: 0.2, sparrow: 0.15, warbler: 0.15, dove: 0.12, blackbird: 0.09, robin: 0.07 }
  const dusk: SpeciesWeights = { blackbird: 0.5, robin: 0.34, warbler: 0.06, dove: 0.04, chaffinch: 0.03, sparrow: 0.03 }
  const out: SpeciesWeights = {}
  const e = clamp(eveningShare, 0, 1)
  for (const k of Object.keys({ ...day, ...dusk }) as Species[]) {
    out[k] = (day[k] ?? 0) * (1 - e) + (dusk[k] ?? 0) * e
  }
  // the dawn chorus is rich: more robins, blackbirds and warblers
  out.robin = (out.robin ?? 0) + 0.12 * dawn
  out.warbler = (out.warbler ?? 0) + 0.08 * dawn
  return out
}

export function pickSpecies(weights: SpeciesWeights, rng: Rng): Species {
  let total = 0
  for (const w of Object.values(weights)) total += w ?? 0
  let r = rng() * total
  for (const [k, w] of Object.entries(weights) as [Species, number][]) {
    r -= w
    if (r <= 0) return k
  }
  return 'blackbird'
}
