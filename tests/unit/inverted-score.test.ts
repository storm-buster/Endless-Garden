import { describe, expect, it } from 'vitest'
import { GARDEN_MOTIF, GARDEN_MOTIF_BEATS, GARDEN_MOTIF_BPM } from '../../src/systems/audio/motif'
import {
  CHORDS,
  EVENT_KINDS,
  EVENT_SPECS,
  EventScheduler,
  MOTIF_SLOW,
  azimuthToWorld,
  bump,
  computeStaging,
  corruptMotif,
  createEventWeights,
  createMood,
  createStaging,
  dayMood,
  eqIn,
  eqOut,
  eventWeights,
  motifSpan,
  nextChord,
  thunderShape,
  type CorruptNote,
  type EventKind,
  type StageInput,
  type Staging,
} from '../../src/systems/audio/inverted/score'
import {
  fadeEdges,
  renderBell,
  renderBreath,
  renderBrittle,
  renderCreak,
  renderGroan,
  renderHallIR,
  renderKnock,
  renderMusicBox,
  renderPiano,
  renderRumbleLoop,
  renderShimmer,
  renderThunder,
  renderWhisper,
  renderWindLoop,
  reversed,
} from '../../src/systems/audio/inverted/synth'
import { createWorldState, evaluateTransition, TRANSITION } from '../../src/systems/world/worldState'
import { mulberry32 } from '../../src/utils/math'

const KEYS: (keyof Staging)[] = ['master', 'rumble', 'drone', 'muffle', 'eerie', 'full', 'swell', 'pulseDrone', 'pulseDuck', 'thunder']

function stageAt(from: 'garden' | 'inverted', t: number, direction: number): Staging {
  const ws = evaluateTransition(from, t, false, createWorldState(from))
  const input: StageInput = {
    blend: ws.blend, hush: ws.hush, fracture: ws.fracture, settle: ws.settle, direction,
    transitioning: ws.transitioning, silence: 0, pulse: 0,
  }
  return computeStaging(input, createStaging())
}

const settledInput = (blend: number): StageInput => ({
  blend, hush: 0, fracture: 0, settle: 0, direction: 0, transitioning: false, silence: 0, pulse: 0,
})

describe('equal-power curves', () => {
  it('eqIn² + eqOut² = 1 and endpoints are exact', () => {
    for (let x = 0; x <= 1; x += 0.01) expect(eqIn(x) ** 2 + eqOut(x) ** 2).toBeCloseTo(1, 10)
    expect(eqIn(0)).toBe(0)
    expect(eqOut(1)).toBeCloseTo(0, 12)
    expect(eqIn(-1)).toBe(0)
    expect(eqIn(2)).toBe(1)
  })
  it('bump is 0 outside its window and 1 at the centre', () => {
    expect(bump(0.2, 0.3, 0.9)).toBe(0)
    expect(bump(0.95, 0.3, 0.9)).toBe(0)
    expect(bump(0.6, 0.3, 0.9)).toBeCloseTo(1, 10)
  })
})

describe('transition staging', () => {
  it('is silent in the settled garden and full in the settled Inverted World', () => {
    const g = computeStaging(settledInput(0), createStaging())
    for (const k of ['rumble', 'drone', 'eerie', 'full', 'swell', 'pulseDrone', 'thunder'] as const) expect(g[k]).toBe(0)
    const inv = computeStaging(settledInput(1), createStaging())
    expect(inv.full).toBeCloseTo(1, 10)
    expect(inv.drone).toBeCloseTo(1, 10)
    expect(inv.eerie).toBe(0)
    expect(inv.swell).toBe(0)
    expect(inv.master).toBeCloseTo(1, 10)
  })

  it('is continuous over the whole enter and leave timelines (1 ms steps)', () => {
    for (const [from, dir] of [['garden', 1], ['inverted', -1]] as const) {
      let prev = stageAt(from, 0, dir)
      for (let t = 0.001; t <= TRANSITION.duration + 1e-9; t += 0.001) {
        const s = stageAt(from, t, dir)
        for (const k of KEYS) expect(Math.abs(s[k] - prev[k])).toBeLessThan(0.01)
        prev = s
      }
    }
  })

  it('entering: the rumble emerges first, then the eerie fracture, then the drone and the full score', () => {
    const early = stageAt('garden', 1.0, 1)
    expect(early.rumble).toBeGreaterThan(0.2)
    expect(early.drone).toBe(0)
    expect(early.full).toBe(0)
    expect(early.eerie).toBeLessThan(0.05)
    const frac = stageAt('garden', 3.0, 1)
    expect(frac.eerie).toBeGreaterThan(0.6)
    expect(frac.full).toBe(0)
    const swell = stageAt('garden', 5.4, 1)
    expect(swell.swell).toBeGreaterThan(0.6)
    expect(swell.drone).toBeGreaterThan(0.3)
    const done = stageAt('garden', TRANSITION.duration, 1)
    expect(done.full).toBeGreaterThan(0.99)
  })

  it('leaving drains in reverse order and ends in near silence', () => {
    const hushed = stageAt('inverted', 1.6, -1)
    expect(hushed.full).toBeLessThan(0.35)
    expect(hushed.drone).toBeGreaterThan(hushed.full)
    expect(hushed.rumble).toBeGreaterThan(0.6)
    const end = stageAt('inverted', TRANSITION.duration, -1)
    for (const k of ['rumble', 'drone', 'full', 'eerie', 'swell'] as const) expect(end[k]).toBeLessThan(0.01)
    // no cinematic swell while leaving beyond a faint bloom
    expect(stageAt('inverted', 5.0, -1).swell).toBeLessThan(0.25)
  })

  it('silence ducks to near silence; the pulse trades the score for one low drone (equal power)', () => {
    const s = computeStaging({ ...settledInput(1), silence: 1 }, createStaging())
    expect(s.master).toBeGreaterThan(0)
    expect(s.master).toBeLessThan(0.06)
    const p = computeStaging({ ...settledInput(1), pulse: 0.5 }, createStaging())
    expect(p.pulseDrone ** 2 + p.pulseDuck ** 2).toBeCloseTo(1, 6)
  })
})

describe('day mood and event weights', () => {
  it('night is the strongest, afternoon brings far thunder, sunset the motif', () => {
    const P = (o: Record<string, number>) => ({ dawn: 0, morning: 0, afternoon: 0, golden: 0, sunset: 0, twilight: 0, night: 0, ...o })
    const w = (p: ReturnType<typeof P>) => eventWeights(dayMood(p, createMood()), 1, false, createEventWeights())
    const night = w(P({ night: 1 }))
    const noon = w(P({ afternoon: 1 }))
    const sunset = w(P({ sunset: 1 }))
    const morning = w(P({ morning: 1 }))
    expect(noon.farThunder).toBeGreaterThan(night.farThunder * 3)
    expect(sunset.motif).toBeGreaterThan(night.motif)
    expect(night.whisper).toBeGreaterThan(morning.whisper * 3)
    expect(night.breath).toBeGreaterThan(0)
    const reduced = eventWeights(dayMood(P({ night: 1 }), createMood()), 1, true, createEventWeights())
    expect(reduced.breath).toBe(0)
    const hushed = eventWeights(dayMood(P({ night: 1 }), createMood()), 0.1, false, createEventWeights())
    for (const k of EVENT_KINDS) expect(hushed[k]).toBe(0)
  })
})

describe('corrupted garden motif', () => {
  const beat = 60 / (GARDEN_MOTIF_BPM * MOTIF_SLOW)

  it('keeps the motif recognisable: same order, first note kept, at most a semitone lower', () => {
    const rng = mulberry32(11)
    const out: CorruptNote[] = []
    for (let run = 0; run < 400; run++) {
      const n = corruptMotif(rng, run % 2 ? 1 : 0.3, out)
      expect(n).toBeGreaterThanOrEqual(4)
      expect(out[0].source).toBe(0)
      let lastSource = -1
      let lastTime = -1
      for (let i = 0; i < n; i++) {
        const note = out[i]
        const src = GARDEN_MOTIF[note.source]
        expect(note.source).toBeGreaterThan(lastSource)
        // never two missing notes in a row
        expect(note.source - lastSource).toBeLessThanOrEqual(2)
        expect(note.time).toBeGreaterThan(lastTime)
        expect([src.note, src.note - 1]).toContain(note.midi)
        expect(note.detune).toBeLessThan(0)
        expect(Number.isFinite(note.len) && note.len > 0).toBe(true)
        lastSource = note.source
        lastTime = note.time
      }
    }
  })

  it('is slowed to ~0.6× and varies from phrase to phrase', () => {
    const rng = mulberry32(5)
    const out: CorruptNote[] = []
    const spans: number[] = []
    const shapes = new Set<string>()
    for (let i = 0; i < 60; i++) {
      const n = corruptMotif(rng, 0.6, out)
      spans.push(motifSpan(out, n))
      shapes.add(out.slice(0, n).map((x) => `${x.midi}@${x.time.toFixed(1)}`).join(','))
    }
    const original = GARDEN_MOTIF_BEATS * (60 / GARDEN_MOTIF_BPM)
    for (const s of spans) expect(s).toBeGreaterThan(original)
    const sorted = [...spans].sort((x, y) => x - y)
    expect(sorted[sorted.length >> 1]).toBeGreaterThan(GARDEN_MOTIF_BEATS * beat * 0.9)
    expect(shapes.size).toBeGreaterThan(40)
    // B → B♭ is the usual alteration (minor mode)
    let flat = 0
    let total = 0
    for (let i = 0; i < 200; i++) {
      const n = corruptMotif(rng, 0.5, out)
      for (let k = 0; k < n; k++) {
        if (out[k].source === 1) {
          total++
          if (out[k].midi === 70) flat++
        }
      }
    }
    expect(flat / total).toBeGreaterThan(0.7)
  })

  it('is deterministic for a seed', () => {
    const a: CorruptNote[] = []
    const b: CorruptNote[] = []
    const na = corruptMotif(mulberry32(99), 0.5, a)
    const nb = corruptMotif(mulberry32(99), 0.5, b)
    expect(na).toBe(nb)
    expect(a.slice(0, na)).toEqual(b.slice(0, nb))
  })
})

describe('corrupted pad harmony', () => {
  it('drifts by small voice-leading steps and never returns to the last two chords', () => {
    const rng = mulberry32(3)
    let cur = 0
    let prev = -1
    const seen = new Set<number>()
    for (let i = 0; i < 500; i++) {
      const next = nextChord(cur, prev, rng)
      expect(next).not.toBe(cur)
      expect(next).not.toBe(prev)
      for (let v = 0; v < 2; v++) expect(Math.abs(CHORDS[next][v] - CHORDS[cur][v])).toBeLessThanOrEqual(3)
      seen.add(next)
      prev = cur
      cur = next
    }
    expect(seen.size).toBeGreaterThanOrEqual(5)
    // the garden pad G–D–A is never played straight
    for (const c of CHORDS) expect(c.join()).not.toBe('0,7,14')
  })
})

describe('event scheduler', () => {
  const night = eventWeights(dayMood({ dawn: 0, morning: 0, afternoon: 0, golden: 0, sunset: 0, twilight: 0, night: 1 }, createMood()), 1, false, createEventWeights())

  function simulate(seed: number, seconds: number) {
    const s = new EventScheduler(mulberry32(seed))
    const events: { t: number; k: EventKind }[] = []
    for (let t = 0; t < seconds; t += 0.05) {
      const k = s.tick(t, 0.05, night)
      if (k) events.push({ t, k })
    }
    return events
  }

  it('respects per-kind cool-downs and the global gap', () => {
    const ev = simulate(1, 3600)
    expect(ev.length).toBeGreaterThan(150)
    const last: Record<string, number> = {}
    for (let i = 0; i < ev.length; i++) {
      const e = ev[i]
      if (i > 0) expect(e.t - ev[i - 1].t).toBeGreaterThanOrEqual(3 - 1e-9)
      if (last[e.k] !== undefined) expect(e.t - last[e.k]).toBeGreaterThanOrEqual(EVENT_SPECS[e.k].cooldown * 0.85 - 1e-9)
      last[e.k] = e.t
    }
  })

  it('is not periodic or repetitive', () => {
    const ev = simulate(2, 3600)
    const gaps = ev.slice(1).map((e, i) => e.t - ev[i].t)
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length
    const sd = Math.sqrt(gaps.reduce((a, b) => a + (b - mean) ** 2, 0) / gaps.length)
    expect(sd / mean).toBeGreaterThan(0.4)
    let repeats = 0
    for (let i = 1; i < ev.length; i++) if (ev[i].k === ev[i - 1].k) repeats++
    expect(repeats / ev.length).toBeLessThan(0.08)
    const kinds = new Set(ev.map((e) => e.k))
    expect(kinds.size).toBeGreaterThanOrEqual(9)
    // whispers stay rare
    expect(ev.filter((e) => e.k === 'whisper').length).toBeLessThan(ev.length * 0.15)
  })

  it('is deterministic per seed and silent with zero weights', () => {
    expect(simulate(7, 600)).toEqual(simulate(7, 600))
    const s = new EventScheduler(mulberry32(1))
    const zero = createEventWeights()
    for (let t = 0; t < 600; t += 0.05) expect(s.tick(t, 0.05, zero)).toBeNull()
  })
})

describe('space and thunder', () => {
  it('azimuth convention: 0 = north (-Z), +π/2 = east (+X)', () => {
    const p = azimuthToWorld(10, 20, 0, 100, { x: 0, z: 0 })
    expect(p.x).toBeCloseTo(10, 9)
    expect(p.z).toBeCloseTo(-80, 9)
    const e = azimuthToWorld(0, 0, Math.PI / 2, 50, { x: 0, z: 0 })
    expect(e.x).toBeCloseTo(50, 9)
    expect(e.z).toBeCloseTo(0, 9)
  })
  it('thunder: delay = distance / 343, far is darker and softer, power is louder and brighter', () => {
    const o = { delay: 0, gain: 0, cutoff: 0, rate: 1 }
    const near = { ...thunderShape(400, 1, false, o) }
    const far = { ...thunderShape(3000, 1, false, o) }
    const weak = { ...thunderShape(400, 0.2, false, o) }
    const reduced = { ...thunderShape(400, 1, true, o) }
    expect(near.delay).toBeCloseTo(400 / 343, 9)
    expect(far.gain).toBeLessThan(near.gain)
    expect(far.cutoff).toBeLessThan(near.cutoff)
    expect(weak.gain).toBeLessThan(near.gain)
    expect(weak.cutoff).toBeLessThan(near.cutoff)
    expect(reduced.gain).toBeLessThan(near.gain)
    expect(near.gain).toBeLessThanOrEqual(1)
    expect(near.cutoff).toBeLessThan(1400)
  })
})

describe('synth renderers', () => {
  const SR = 16000
  const finite = (b: Float32Array) => b.every((x) => Number.isFinite(x))
  const peakOf = (b: Float32Array) => b.reduce((m, x) => Math.max(m, Math.abs(x)), 0)

  it('one-shots are finite, below full scale and start/end at exactly 0', () => {
    const rng = mulberry32(4)
    const shots = [
      renderMusicBox(SR, 392, 1.5),
      renderPiano(SR, 196, 1.5),
      reversed(renderPiano(SR, 196, 1.5), SR),
      renderBell(SR, 138.59, 2, rng),
      renderWhisper(SR, 1.5, rng),
      renderThunder(SR, 3, rng),
      renderKnock(SR, rng),
      renderGroan(SR, 2, rng),
      renderCreak(SR, 1, rng),
      renderBreath(SR, 2, rng),
    ]
    for (const b of shots) {
      expect(finite(b)).toBe(true)
      expect(peakOf(b)).toBeGreaterThan(0.5)
      expect(peakOf(b)).toBeLessThanOrEqual(0.9 + 1e-6)
      expect(Math.abs(b[0])).toBe(0)
      expect(Math.abs(b[b.length - 1])).toBe(0)
    }
  })

  it('the reversed piano swells into its attack (energy at the end)', () => {
    const p = renderPiano(SR, 196, 2)
    const r = reversed(p, SR)
    const e = (b: Float32Array, a: number, z: number) => b.subarray(a, z).reduce((s, x) => s + x * x, 0)
    const n = r.length
    expect(e(r, n - Math.floor(n / 5), n)).toBeGreaterThan(e(r, 0, Math.floor(n / 5)) * 5)
  })

  it('loops are seamless (the seam step is like any other step)', () => {
    const rng = mulberry32(8)
    const loops = [renderRumbleLoop(6000, 4, rng), renderWindLoop(SR, 3, rng), renderBrittle(SR, 3, rng), renderShimmer(SR, 3, rng)]
    for (const b of loops) {
      expect(finite(b)).toBe(true)
      const n = b.length
      let maxStep = 0
      for (let i = 1; i < n; i++) maxStep = Math.max(maxStep, Math.abs(b[i] - b[i - 1]))
      const seam = Math.abs(b[0] - b[n - 1])
      expect(seam).toBeLessThanOrEqual(maxStep * 0.9 + 1e-6)
    }
  })

  it('the hall impulse response is unit-peak, stereo, decaying, with soft ends', () => {
    const [l, r] = renderHallIR(SR, 2, 1.8, mulberry32(1))
    expect(Math.max(peakOf(l), peakOf(r))).toBeCloseTo(1, 1)
    const q = Math.floor(l.length / 4)
    const e = (b: Float32Array, a: number, z: number) => b.subarray(a, z).reduce((s, x) => s + x * x, 0)
    expect(e(l, 0, q)).toBeGreaterThan(e(l, 3 * q, 4 * q) * 50)
    expect(Math.abs(l[l.length - 1])).toBe(0)
  })

  it('fadeEdges zeroes both ends', () => {
    const b = fadeEdges(new Float32Array(100).fill(1), 1000, 0.01, 0.01)
    expect(b[0]).toBe(0)
    expect(b[99]).toBe(0)
    expect(b[50]).toBe(1)
  })
})
