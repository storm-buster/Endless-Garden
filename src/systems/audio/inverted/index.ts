import { mulberry32 } from '../../../utils/math'
import { GARDEN_MOTIF } from '../motif'
import { createSpatial, spatialize } from '../spatial'
import {
  CHORDS,
  EventScheduler,
  azimuthToWorld,
  computeStaging,
  corruptMotif,
  corruptPitch,
  createEventWeights,
  createMood,
  createStaging,
  dayMood,
  eventWeights,
  motifSpan,
  nextChord,
  thunderShape,
  type CorruptNote,
  type EventKind,
  type ThunderShape,
} from './score'
import {
  bellGen,
  breathGen,
  brittleGen,
  creakGen,
  groanGen,
  hallGen,
  musicBoxGen,
  pianoGen,
  renderKnock,
  reversed,
  rumbleGen,
  shimmerGen,
  thunderGen,
  whisperGen,
  windGen,
  type Gen,
} from './synth'
import type { InvertedFrame, InvertedScore, InvertedScoreOptions, InvertedScoreStatus } from './types'

export type { InvertedFrame, InvertedScore, InvertedScoreOptions, InvertedScoreStatus } from './types'

/**
 * The Inverted World score: a fully synthesized, deterministic, cinematic nightmare
 * built on a corruption of the garden's own music (motif.ts).
 *
 *   rumble (brown noise, 30–95 Hz) · drone bed (corrupted G–D–A pad: detuned saws,
 *   minor / tritone clusters drifting slowly) · glassy string harmonics · the corrupted
 *   garden motif (slowed, detuned music box with wow / flutter, missing / hanging notes)
 *   · reversed piano swells into a long dark hall · whispers · distant bells · cold wind
 *   through brittle stalks · thunder from lightning cues · landscape one-shots fixed in
 *   the world (knock, groan, creak, breath) · the transition swell · the pulse drone.
 *
 * Everything is scheduled on the audio clock (≥ 0.45 s lookahead), parameters glide,
 * every one-shot starts and ends at 0. Buffers are rendered lazily, a few ms per
 * update(). While the garden is settled for > 8 s, every source stops (buffers stay).
 */
const LOOKAHEAD = 0.45
const DORMANT_AFTER = 8
const JOB_BUDGET_MS = 5
const BASE_HZ = 98 // G2, root of the garden pad
const DRONE_VOICE = 0.085
const DRONE_SUB = 0.12
/** score bus trim: settled night ≈ -24 dBFS RMS, peaks well below the -6 dBFS ceiling */
const TRIM = 0.68
/** the long dark hall: length (s) and number of delayed convolver segments */
const HALL_SECONDS = 3.6
const HALL_SEGMENTS = 6

const LEVEL = {
  rumble: 0.34,
  drone: 0.5,
  strings: 1,
  motif: 0.3,
  piano: 0.22,
  eerie: 1,
  wind: 0.4,
  thunder: 0.3,
  events: 1,
  swell: 0.1,
  pulse: 0.3,
} as const

type LayerName = keyof typeof LEVEL
const LAYERS = Object.keys(LEVEL) as LayerName[]

/** per-kind one-shot level (before spatial gain and the events layer) */
const SHOT = { whisper: 0.06, breath: 0.05, knock: 0.32, groan: 0.22, creak: 0.2, metal: 0.42, note: 0.3 } as const

/** Output ceiling: linear below 0.35, soft knee, never above 0.5 (-6 dBFS). */
function ceilingCurve(): Float32Array<ArrayBuffer> {
  const n = 2049
  const c = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1
    const a = Math.abs(x)
    c[i] = a < 0.35 ? x : Math.sign(x) * (0.35 + 0.15 * Math.tanh((a - 0.35) / 0.15))
  }
  return c
}

interface Channel {
  input: GainNode
  lp: BiquadFilterNode
  pan: StereoPannerNode
  dry: GainNode
  wet: GainNode
  near: GainNode
  thunder: boolean
  busy: boolean
  until: number
  x: number
  z: number
  vx: number
  vz: number
  ref: number
  level: number
  cutoff: number
}

interface Bufs {
  rumble?: AudioBuffer
  hall?: AudioBuffer
  piano?: AudioBuffer
  pianoRev?: AudioBuffer
  shimmer?: AudioBuffer
  bell?: AudioBuffer
  bellRev?: AudioBuffer
  box?: AudioBuffer
  wind?: AudioBuffer
  brittle?: AudioBuffer
  thunder: AudioBuffer[]
  whisper: AudioBuffer[]
  knock: AudioBuffer[]
  creak: AudioBuffer[]
  groan: AudioBuffer[]
  breath: AudioBuffer[]
}

export function createInvertedScore(opts: InvertedScoreOptions): InvertedScore {
  const ctx = opts.ctx
  const seed = opts.seed ?? 0x1a7e5c0
  // separate streams: buffer content never depends on how many jobs ran per update
  const rng = mulberry32(seed)
  const buildRng = mulberry32(seed ^ 0x5bd1e995)
  const srHi = Math.min(ctx.sampleRate, 32000)
  const srMid = Math.min(ctx.sampleRate, 22050)
  const srLo = Math.min(ctx.sampleRate, 16000)

  // ------------------------------------------------------------------ static graph
  const output = ctx.createGain()
  output.gain.value = 1
  const ceiling = ctx.createWaveShaper()
  ceiling.curve = ceilingCurve()
  ceiling.oversample = 'none'
  const fog = ctx.createBiquadFilter()
  fog.type = 'lowpass'
  fog.frequency.value = 11000
  fog.Q.value = 0.5
  const bus = ctx.createGain()
  bus.gain.value = 0
  bus.connect(fog).connect(ceiling).connect(output)

  const hallIn = ctx.createGain()
  const hallOut = ctx.createGain()
  hallOut.gain.value = 0.8
  hallOut.connect(bus)
  // the long hall is split into delayed segments: assigning one short convolver buffer
  // per update keeps Chromium's synchronous kernel preparation under ~8 ms
  const hallSegs: ConvolverNode[] = []
  const hallSegN = Math.floor(ctx.sampleRate * (HALL_SECONDS / HALL_SEGMENTS))
  for (let i = 0; i < HALL_SEGMENTS; i++) {
    const conv = ctx.createConvolver()
    conv.normalize = false
    const d = ctx.createDelay(HALL_SECONDS + 1)
    d.delayTime.value = (i * hallSegN) / ctx.sampleRate
    hallIn.connect(d).connect(conv).connect(hallOut)
    hallSegs.push(conv)
  }

  const layer = {} as Record<LayerName, GainNode>
  for (const name of LAYERS) {
    const g = ctx.createGain()
    g.gain.value = 0
    g.connect(bus)
    layer[name] = g
  }
  const send = (from: AudioNode, amount: number, to: AudioNode = hallIn): GainNode => {
    const g = ctx.createGain()
    g.gain.value = amount
    from.connect(g).connect(to)
    return g
  }
  const filter = (type: BiquadFilterType, freq: number, q: number): BiquadFilterNode => {
    const f = ctx.createBiquadFilter()
    f.type = type
    f.frequency.value = freq
    f.Q.value = q
    return f
  }

  // rumble: src → low-pass → high-pass (felt, not boomed)
  const rumbleLP = filter('lowpass', 95, 0.5)
  const rumbleHP = filter('highpass', 31, 0.7)
  rumbleLP.connect(rumbleHP).connect(layer.rumble)

  // drone bed
  const droneLP = filter('lowpass', 420, 0.8)
  const droneHP = filter('highpass', 38, 0.7)
  droneLP.connect(droneHP).connect(layer.drone)
  send(layer.drone, 0.35)
  const droneVoices: GainNode[] = []
  for (let v = 0; v < 4; v++) {
    const g = ctx.createGain()
    g.gain.value = v === 3 ? DRONE_SUB * 0.4 : DRONE_VOICE
    g.connect(droneLP)
    droneVoices.push(g)
  }
  const droneLfoGain = ctx.createGain()
  droneLfoGain.gain.value = 70
  droneLfoGain.connect(droneLP.frequency)

  // strings (glassy harmonics)
  const stringsHP = filter('highpass', 380, 0.6)
  stringsHP.connect(layer.strings)
  send(layer.strings, 0.7)
  const glass = ctx.createPeriodicWave(new Float32Array([0, 0, 0, 0, 0, 0]), new Float32Array([0, 1, 0, 0.16, 0, 0.05]))
  const vibGain = ctx.createGain()
  vibGain.gain.value = 4

  // corrupted motif (music box): notes → low-pass → drifting pan → layer
  const boxLP = filter('lowpass', 3400, 0.6)
  const boxPan = ctx.createStereoPanner()
  boxLP.connect(boxPan).connect(layer.motif)
  send(layer.motif, 0.75)
  const wowGain = ctx.createGain()
  wowGain.gain.value = 12
  const flutterGain = ctx.createGain()
  flutterGain.gain.value = 3.5

  // reversed piano
  const pianoLP = filter('lowpass', 2300, 0.6)
  pianoLP.connect(layer.piano)
  send(layer.piano, 0.95)

  // eerie transition ambience: shimmer loop + reversed swells
  const shimmerBP = filter('bandpass', 2100, 0.6)
  const shimmerGain = ctx.createGain()
  shimmerGain.gain.value = 0.05
  shimmerBP.connect(shimmerGain).connect(layer.eerie)
  const eerieIn = ctx.createGain()
  eerieIn.gain.value = 0.2
  eerieIn.connect(layer.eerie)
  send(layer.eerie, 0.9)
  // the blood-moon bloom (entering): staged only by the silence duck
  const impact = ctx.createGain()
  impact.gain.value = 0.2
  impact.connect(bus)
  send(impact, 0.9)

  // cold wind
  const windPan = ctx.createStereoPanner()
  windPan.connect(layer.wind)
  send(layer.wind, 0.12)
  const windBodyBP = filter('bandpass', 420, 0.6)
  const windBodyGain = ctx.createGain()
  windBodyGain.gain.value = 0
  windBodyBP.connect(windBodyGain).connect(windPan)
  const whistleA = filter('bandpass', 760, 16)
  const whistleAGain = ctx.createGain()
  whistleAGain.gain.value = 0
  whistleA.connect(whistleAGain).connect(windPan)
  const whistleB = filter('bandpass', 1290, 20)
  const whistleBGain = ctx.createGain()
  whistleBGain.gain.value = 0
  whistleB.connect(whistleBGain).connect(windPan)
  const brittleHP = filter('highpass', 2400, 0.7)
  const brittleGain = ctx.createGain()
  brittleGain.gain.value = 0
  brittleHP.connect(brittleGain).connect(windPan)

  // transition swell: low cluster through an opening low-pass
  const swellLP = filter('lowpass', 160, 0.9)
  const swellHP = filter('highpass', 38, 0.7)
  swellLP.connect(swellHP).connect(layer.swell)
  send(layer.swell, 0.6)

  // pulse drone
  const pulseLP = filter('lowpass', 240, 2.2)
  const pulseHP = filter('highpass', 38, 0.7)
  pulseLP.connect(pulseHP).connect(layer.pulse)
  send(layer.pulse, 0.3)
  const pulseLfoGain = ctx.createGain()
  pulseLfoGain.gain.value = 60
  pulseLfoGain.connect(pulseLP.frequency)
  const pulseMix = ctx.createGain()
  pulseMix.gain.value = 0.25
  pulseMix.connect(pulseLP)

  // spatial channels: 5 for landscape one-shots, 2 for thunder
  const channels: Channel[] = []
  for (let i = 0; i < 7; i++) {
    const thunder = i >= 5
    const input = ctx.createGain()
    const lp = filter('lowpass', 8000, 0.5)
    const pan = ctx.createStereoPanner()
    const dry = ctx.createGain()
    const wet = ctx.createGain()
    const near = ctx.createGain()
    dry.gain.value = 0
    wet.gain.value = 0
    near.gain.value = 0
    input.connect(lp).connect(pan)
    pan.connect(dry).connect(thunder ? layer.thunder : layer.events)
    pan.connect(wet).connect(hallIn)
    pan.connect(near).connect(opts.reverbSend)
    channels.push({ input, lp, pan, dry, wet, near, thunder, busy: false, until: 0, x: 0, z: 0, vx: 0, vz: 0, ref: 10, level: 0, cutoff: 8000 })
  }

  // ------------------------------------------------------------------ state
  const bufs: Bufs = { thunder: [], whisper: [], knock: [], creak: [], groan: [], breath: [] }
  const live = new Set<AudioScheduledSourceNode>()
  const staging = createStaging()
  const mood = createMood()
  const weights = createEventWeights()
  const scheduler = new EventScheduler(rng)
  const sp = createSpatial()
  const pos = { x: 0, z: 0 }
  const thunderTmp: ThunderShape = { delay: 0, gain: 0, cutoff: 0, rate: 1 }
  const motifNotes: CorruptNote[] = []
  const lastSet = new Map<AudioParam, number>()

  let disposed = false
  let active = false
  let lastAlive = -1e9
  let lastNow = -1
  let cuesSeen = false
  let lastNoteSeq = 0
  let lastThunderSeq = 0
  let noteIndex = 0
  let chord = 0
  let prevChord = -1
  let nextChordAt = 0
  let nextBreathAt = 0
  let gust = 0
  let gustTarget = 0
  let gustTimer = 0
  let prevBlend = 0
  let fractureShots = 0
  let nextFractureAt = 0
  let wasTransitioning = false
  let maxJobMs = 0
  let liveLevel = 0
  let firstMotifAt = 0

  // continuous sources (exist only while active)
  let bed: AudioScheduledSourceNode[] = []
  let droneOscs: OscillatorNode[] = []
  let rumbleSrc: AudioBufferSourceNode | null = null
  let windSrc: AudioBufferSourceNode | null = null
  let brittleSrc: AudioBufferSourceNode | null = null
  let shimmerSrc: AudioBufferSourceNode | null = null

  // ------------------------------------------------------------------ lazy build
  const mono = (data: Float32Array, rate: number): AudioBuffer => {
    const b = ctx.createBuffer(1, data.length, rate)
    b.copyToChannel(data as Float32Array<ArrayBuffer>, 0)
    return b
  }
  const stereo = (l: Float32Array, r: Float32Array, rate: number): AudioBuffer => {
    const b = ctx.createBuffer(2, l.length, rate)
    b.copyToChannel(l as Float32Array<ArrayBuffer>, 0)
    b.copyToChannel(r as Float32Array<ArrayBuffer>, 1)
    return b
  }
  let windL: Float32Array | null = null
  type Job = () => Gen<void>
  const jobs: Job[] = [
    function* () {
      bufs.rumble = mono(yield* rumbleGen(6000, 10, buildRng), 6000)
    },
    function* () {
      const [l, r] = yield* hallGen(ctx.sampleRate, HALL_SECONDS, 3.4, buildRng)
      // same scale as ConvolverNode.normalize (so the whole hall sounds like one convolver)
      let power = 0
      for (let i = 0; i < l.length; i++) power += l[i] * l[i] + r[i] * r[i]
      const rmsH = Math.max(0.000125, Math.sqrt(power / (2 * l.length)))
      const scale = (0.00125 * (44100 / ctx.sampleRate)) / rmsH
      for (let s = 0; s < HALL_SEGMENTS; s++) {
        yield
        const a = s * hallSegN
        const b = Math.min(l.length, a + hallSegN)
        const ls = l.slice(a, b)
        const rs = r.slice(a, b)
        for (let i = 0; i < ls.length; i++) {
          ls[i] *= scale
          rs[i] *= scale
        }
        heavyStep = true
        hallSegs[s].buffer = stereo(ls, rs, ctx.sampleRate)
      }
      bufs.hall = hallSegs[0].buffer ?? undefined
    },
    function* () {
      const p = yield* pianoGen(srMid, 196, 3.4)
      bufs.piano = mono(p, srMid)
      bufs.pianoRev = mono(reversed(p, srMid), srMid)
    },
    function* () {
      bufs.shimmer = mono(yield* shimmerGen(srHi, 6, buildRng), srHi)
    },
    function* () {
      const b = yield* bellGen(srLo, 138.59, 8, buildRng)
      bufs.bell = mono(b, srLo)
      bufs.bellRev = mono(reversed(b, srLo, 0.02), srLo)
    },
    function* () {
      bufs.box = mono(yield* musicBoxGen(srHi, 392), srHi)
    },
    function* () {
      windL = yield* windGen(srHi, 9, buildRng)
    },
    function* () {
      bufs.wind = stereo(windL!, yield* windGen(srHi, 9, buildRng), srHi)
    },
    function* () {
      bufs.brittle = mono(yield* brittleGen(srHi, 7, buildRng), srHi)
    },
    function* () {
      bufs.thunder.push(mono(yield* thunderGen(srLo, 8, buildRng), srLo))
    },
    function* () {
      bufs.whisper.push(mono(yield* whisperGen(srHi, 2.2, buildRng), srHi))
    },
    function* () {
      bufs.knock.push(mono(renderKnock(srMid, buildRng), srMid))
    },
    function* () {
      bufs.creak.push(mono(yield* creakGen(srMid, 1.4, buildRng), srMid))
    },
    function* () {
      bufs.groan.push(mono(yield* groanGen(srMid, 4.6, buildRng), srMid))
    },
    function* () {
      bufs.whisper.push(mono(yield* whisperGen(srHi, 2.8, buildRng), srHi))
    },
    function* () {
      bufs.breath.push(mono(yield* breathGen(srMid, 2.6, buildRng), srMid))
    },
    function* () {
      bufs.thunder.push(mono(yield* thunderGen(srLo, 9.5, buildRng), srLo))
    },
    function* () {
      bufs.knock.push(mono(renderKnock(srMid, buildRng), srMid))
    },
    function* () {
      bufs.creak.push(mono(yield* creakGen(srMid, 1.1, buildRng), srMid))
    },
    function* () {
      bufs.whisper.push(mono(yield* whisperGen(srHi, 1.7, buildRng), srHi))
    },
  ]
  const jobCount = jobs.length
  let current: Gen<void> | null = null
  let heavyStep = false

  /** Advances the lazy build for ~JOB_BUDGET_MS; every resumed step is one chunk (≈4k samples). */
  const runJobs = (): void => {
    if (!jobs.length && !current) return
    const t0 = performance.now()
    while (performance.now() - t0 < JOB_BUDGET_MS) {
      if (!current) {
        const next = jobs.shift()
        if (!next) break
        current = next()
      }
      const j0 = performance.now()
      heavyStep = false
      const r = current.next()
      const ms = performance.now() - j0
      maxJobMs = Math.max(maxJobMs, ms)
      if (r.done) {
        current = null
        jobMs.push(Math.round((performance.now() - t0) * 100) / 100)
      }
      if (heavyStep) break
    }
  }
  const jobMs: number[] = []
  const eventLog: string[] = []
  const logEvent = (now: number, what: string): void => {
    eventLog.push(`${now.toFixed(2)} ${what}`)
    if (eventLog.length > 40) eventLog.shift()
  }

  // ------------------------------------------------------------------ helpers
  const glide = (p: AudioParam, v: number, tc: number, now: number): void => {
    const last = lastSet.get(p)
    if (last !== undefined && Math.abs(v - last) < Math.max(1e-5, Math.abs(last) * 0.005)) return
    lastSet.set(p, v)
    p.setTargetAtTime(v, now, tc)
  }
  const track = (src: AudioScheduledSourceNode, ...nodes: AudioNode[]): void => {
    live.add(src)
    src.onended = () => {
      live.delete(src)
      src.disconnect()
      for (const n of nodes) n.disconnect()
    }
  }
  const pick = <T>(arr: T[]): T | undefined => (arr.length ? arr[Math.floor(rng() * arr.length) % arr.length] : undefined)

  const playBuffer = (buf: AudioBuffer, at: number, dest: AudioNode, gain: number, rate = 1, detune = 0): AudioBufferSourceNode => {
    const src = ctx.createBufferSource()
    src.buffer = buf
    src.playbackRate.value = rate
    src.detune.value = detune
    const g = ctx.createGain()
    g.gain.value = gain
    src.connect(g).connect(dest)
    src.start(at)
    track(src, g)
    return src
  }

  // ------------------------------------------------------------------ continuous bed
  const chordHz = (c: number, v: number): number => BASE_HZ * Math.pow(2, CHORDS[c][v] / 12)

  const startBed = (now: number): void => {
    const at = now + 0.05
    const osc = (type: OscillatorType, freq: number, dest: AudioNode, detune = 0): OscillatorNode => {
      const o = ctx.createOscillator()
      o.type = type
      o.frequency.value = freq
      o.detune.value = detune
      o.connect(dest)
      o.start(at)
      bed.push(o)
      return o
    }
    // drone: 3 chord voices × 2 detuned saws + a quiet sub octave
    droneOscs = []
    for (let v = 0; v < 3; v++) {
      const f = chordHz(chord, v)
      const spread = 4 + rng() * 5
      droneOscs.push(osc('sawtooth', f, droneVoices[v], -spread))
      droneOscs.push(osc(v === 2 ? 'triangle' : 'sawtooth', f, droneVoices[v], spread))
    }
    droneOscs.push(osc('sine', BASE_HZ / 2, droneVoices[3]))
    osc('sine', 0.027, droneLfoGain)
    // modulators
    osc('sine', 4.6, vibGain)
    osc('sine', 0.53, wowGain)
    osc('sine', 6.1, flutterGain)
    osc('sine', 0.11, pulseLfoGain)
    // swell cluster (G2 · D♭3 · A♭3 · G3) and the pulse drone (D♭2, beating)
    for (const st of [0, 6, 13, 12]) osc('sawtooth', BASE_HZ * Math.pow(2, st / 12), swellLP, (rng() - 0.5) * 10)
    osc('sawtooth', 69.3, pulseMix, -4)
    osc('sawtooth', 69.3, pulseMix, 4.5)
    osc('sine', 138.59, pulseMix)
  }

  const ensureLoops = (now: number): void => {
    const loop = (buf: AudioBuffer, dest: AudioNode[]): AudioBufferSourceNode => {
      const s = ctx.createBufferSource()
      s.buffer = buf
      s.loop = true
      // every loop fades in on its own: a buffer finishing late never pops in
      const fade = ctx.createGain()
      fade.gain.setValueAtTime(0, now + 0.05)
      fade.gain.linearRampToValueAtTime(1, now + 2.5)
      s.connect(fade)
      for (const d of dest) fade.connect(d)
      s.start(now + 0.05, rng() * buf.duration * 0.9)
      const prevEnd = () => fade.disconnect()
      s.addEventListener('ended', prevEnd)
      bed.push(s)
      return s
    }
    if (!rumbleSrc && bufs.rumble) rumbleSrc = loop(bufs.rumble, [rumbleLP])
    if (!windSrc && bufs.wind) windSrc = loop(bufs.wind, [windBodyBP, whistleA, whistleB])
    if (!brittleSrc && bufs.brittle) brittleSrc = loop(bufs.brittle, [brittleHP])
    if (!shimmerSrc && bufs.shimmer) shimmerSrc = loop(bufs.shimmer, [shimmerBP])
  }

  const stopBed = (now: number): void => {
    for (const s of bed) {
      try {
        s.stop(now + 0.6)
      } catch {
        // never started
      }
      const node = s
      node.onended = () => node.disconnect()
    }
    bed = []
    droneOscs = []
    rumbleSrc = windSrc = brittleSrc = shimmerSrc = null
  }

  /**
   * Slow harmonic drift: each voice in turn fades out, changes pitch while silent and
   * fades back in on the new chord tone (staggered, so the cluster morphs one voice at a
   * time). Pitch never jumps while audible (an audible frequency automation produced a
   * transient in Chromium's oscillator in the offline harness).
   */
  const changeChord = (now: number): void => {
    const next = nextChord(chord, prevChord, rng)
    prevChord = chord
    chord = next
    for (let v = 0; v < 3; v++) {
      const f = chordHz(chord, v)
      const g = droneVoices[v].gain
      const t0 = now + LOOKAHEAD + v * (2.5 + rng() * 2)
      const tSwap = t0 + 4.5
      g.cancelScheduledValues(t0)
      g.setTargetAtTime(0, t0, 0.6)
      g.setValueAtTime(0, tSwap)
      for (const o of [droneOscs[v * 2], droneOscs[v * 2 + 1]]) o?.frequency.setValueAtTime(f, tSwap + 0.02)
      g.setTargetAtTime(DRONE_VOICE * (0.45 + 0.55 * rng()), tSwap + 0.05, 1.3)
    }
  }

  // ------------------------------------------------------------------ spatial one-shots
  const acquire = (thunder: boolean, now: number, x: number, z: number, ref: number, level: number, dur: number, f: InvertedFrame): Channel | null => {
    const c = channels.find((ch) => ch.thunder === thunder && !ch.busy)
    if (!c) return null
    c.busy = true
    c.until = now + LOOKAHEAD + dur + 0.6
    c.x = x
    c.z = z
    c.vx = 0
    c.vz = 0
    c.ref = ref
    c.level = level
    spatialParams(c, f, now, true)
    return c
  }

  const spatialParams = (c: Channel, f: InvertedFrame, now: number, snap: boolean): void => {
    spatialize(f.camX, f.camZ, f.camYaw, c.x, c.z, c.ref, sp)
    let dry: number
    let wet: number
    let near: number
    let cutoff: number
    let pan = sp.pan
    if (c.thunder) {
      dry = c.level * 0.7
      wet = c.level * 0.55
      near = 0
      cutoff = c.cutoff
      pan *= 0.7
    } else {
      const far = Math.min(1, sp.distance / 220)
      dry = c.level * sp.gain * (1 - 0.5 * sp.wet)
      wet = c.level * sp.gain * (0.15 + 0.85 * sp.wet) * (0.4 + 0.6 * far)
      near = c.level * sp.gain * 0.5 * (1 - far)
      cutoff = Math.max(320, Math.min(sp.cutoff, 16000 * Math.exp(-sp.distance / 110)))
    }
    const set = (p: AudioParam, v: number, tc: number) => {
      if (snap) {
        p.cancelScheduledValues(now)
        p.setValueAtTime(v, now)
        lastSet.set(p, v)
      } else glide(p, v, tc, now)
    }
    set(c.pan.pan, pan, 0.12)
    set(c.dry.gain, dry, 0.12)
    set(c.wet.gain, wet, 0.2)
    set(c.near.gain, near, 0.2)
    set(c.lp.frequency, cutoff, 0.15)
  }

  const placeAround = (f: InvertedFrame, dMin: number, dMax: number): void => {
    const a = rng() * Math.PI * 2
    const d = dMin + rng() * (dMax - dMin)
    pos.x = f.camX + Math.cos(a) * d
    pos.z = f.camZ + Math.sin(a) * d
  }

  const shot = (buf: AudioBuffer | undefined, f: InvertedFrame, now: number, dMin: number, dMax: number, ref: number, level: number, rate = 1): Channel | null => {
    if (!buf) return null
    placeAround(f, dMin, dMax)
    const dur = buf.duration / rate
    const c = acquire(false, now, pos.x, pos.z, ref, level, dur, f)
    if (!c) return null
    playBuffer(buf, now + LOOKAHEAD + rng() * 0.4, c.input, 1, rate)
    return c
  }

  // ------------------------------------------------------------------ musical events
  const playMotif = (now: number, intensity: number): number => {
    const box = bufs.box
    if (!box) return 0
    const count = corruptMotif(rng, intensity, motifNotes)
    const start = now + LOOKAHEAD + rng() * 0.3
    glide(boxPan.pan, (rng() - 0.5) * 1.1, 4, now)
    glide(boxLP.frequency, 2400 + rng() * 1600, 3, now)
    for (let i = 0; i < count; i++) {
      const n = motifNotes[i]
      const at = start + n.time
      const src = playBuffer(box, at, boxLP, n.vel * 0.9, Math.pow(2, (n.midi - 67) / 12), n.detune)
      if (n.sag) src.detune.setTargetAtTime(n.detune + n.sag, at + 0.05, Math.max(0.2, n.len * 0.5))
      wowGain.connect(src.detune)
      flutterGain.connect(src.detune)
      const prev = src.onended as (() => void) | null
      src.onended = () => {
        wowGain.disconnect(src.detune)
        flutterGain.disconnect(src.detune)
        prev?.call(src)
      }
    }
    return motifSpan(motifNotes, count) + 3
  }

  /** Reversed piano fragment: 1–3 corrupted pad tones swelling into their attacks. */
  const playReversePiano = (now: number, dest: AudioNode, gain: number, voices: number, low: boolean): void => {
    const buf = bufs.pianoRev
    if (!buf) return
    const c = CHORDS[chord]
    const tones: number[] = []
    for (let k = 0; k < voices; k++) {
      const v = Math.floor(rng() * 3) % 3
      tones.push(43 + c[v] + (low ? 0 : 12) + (rng() < 0.25 ? 12 : 0))
    }
    let maxDur = 0
    for (const m of tones) maxDur = Math.max(maxDur, buf.duration / Math.pow(2, (m - 55) / 12))
    const peakAt = now + LOOKAHEAD + maxDur + 0.05
    tones.forEach((m, k) => {
      const rate = Math.pow(2, (m - 55) / 12)
      const dur = buf.duration / rate
      const at = peakAt - dur + k * (0.16 + rng() * 0.3)
      playBuffer(buf, at, dest, (gain * (0.75 + rng() * 0.25)) / Math.sqrt(voices), rate, -15 + rng() * 10)
    })
  }

  /** Glassy bowed partials: a slow dissonant swell of 2–3 high chord tones. */
  const playStrings = (now: number): number => {
    const c = CHORDS[chord]
    const at = now + LOOKAHEAD + rng() * 0.5
    const attack = 4 + rng() * 3
    const hold = 2 + rng() * 3
    const release = 6 + rng() * 3
    const total = attack + hold + release
    const count = 2 + (rng() < 0.5 ? 1 : 0)
    for (let k = 0; k < count; k++) {
      const v = (k + Math.floor(rng() * 3)) % 3
      const semis = c[v] + (rng() < 0.6 ? 36 : 24) + (k === 2 && rng() < 0.5 ? 1 : 0)
      const f = BASE_HZ * Math.pow(2, semis / 12)
      const env = ctx.createGain()
      env.gain.value = 0
      const peakGain = 0.011 * (0.7 + rng() * 0.3)
      env.gain.setValueAtTime(0, at)
      env.gain.linearRampToValueAtTime(peakGain, at + attack)
      env.gain.setValueAtTime(peakGain, at + attack + hold)
      env.gain.linearRampToValueAtTime(0, at + total)
      env.connect(stringsHP)
      for (const ratio of [1, 1 + (0.6 + rng() * 0.8) / f]) {
        const o = ctx.createOscillator()
        o.setPeriodicWave(glass)
        o.frequency.value = f * ratio
        vibGain.connect(o.detune)
        o.connect(env)
        o.start(at)
        o.stop(at + total + 0.1)
        live.add(o)
        o.onended = () => {
          live.delete(o)
          vibGain.disconnect(o.detune)
          o.disconnect()
          env.disconnect()
        }
      }
    }
    return total
  }

  const playMetal = (f: InvertedFrame, now: number): void => {
    const bell = bufs.bell
    if (!bell) return
    const rate = rng() < 0.25 ? 0.5 + rng() * 0.1 : 0.88 + rng() * 0.25
    placeAround(f, 170, 420)
    const withSwell = !!bufs.bellRev && rng() < 0.4
    const swellDur = withSwell ? Math.min(3.2, bufs.bellRev!.duration / rate) : 0
    const c = acquire(false, now, pos.x, pos.z, 70, SHOT.metal, swellDur + bell.duration / rate, f)
    if (!c) return
    const strike = now + LOOKAHEAD + swellDur + 0.05
    if (withSwell) {
      const rev = bufs.bellRev!
      // the reversed resonance swells into the strike: play only its last `swellDur` seconds
      const src = ctx.createBufferSource()
      src.buffer = rev
      src.playbackRate.value = rate
      const g = ctx.createGain()
      g.gain.value = 0.5
      src.connect(g).connect(c.input)
      const offset = Math.max(0, rev.duration - swellDur * rate)
      const startAt = strike - swellDur
      g.gain.setValueAtTime(0, startAt)
      g.gain.linearRampToValueAtTime(0.5, startAt + 0.6)
      src.start(startAt, offset)
      track(src, g)
    }
    playBuffer(bell, strike, c.input, 1, rate)
  }

  const playThunder = (f: InvertedFrame, now: number, azimuth: number, distance: number, power: number): void => {
    const buf = pick(bufs.thunder)
    if (!buf) return
    thunderShape(distance, power, f.reducedEffects, thunderTmp)
    azimuthToWorld(f.camX, f.camZ, azimuth, Math.max(50, distance), pos)
    const delay = Math.max(LOOKAHEAD, thunderTmp.delay)
    const c = acquire(true, now, pos.x, pos.z, 1, thunderTmp.gain, delay + buf.duration / thunderTmp.rate, f)
    if (!c) return
    c.cutoff = thunderTmp.cutoff
    spatialParams(c, f, now, true)
    playBuffer(buf, now + delay, c.input, 1, thunderTmp.rate)
  }

  const playDistantNote = (f: InvertedFrame, now: number, azimuth: number, distance: number): void => {
    const box = bufs.box
    if (!box) return
    const src = GARDEN_MOTIF[noteIndex % GARDEN_MOTIF.length]
    noteIndex++
    const midi = corruptPitch(src.note, rng)
    azimuthToWorld(f.camX, f.camZ, azimuth, Math.max(8, distance), pos)
    const c = acquire(false, now, pos.x, pos.z, 18, SHOT.note * src.vel, box.duration, f)
    if (!c) return
    playBuffer(box, now + LOOKAHEAD, c.input, 1, Math.pow(2, (midi - 67) / 12), -30 + (rng() - 0.5) * 20)
  }

  const fire = (kind: EventKind, f: InvertedFrame, now: number): void => {
    logEvent(now, kind)
    switch (kind) {
      case 'motif': {
        firstMotifAt = 0
        const span = playMotif(now, mood.night * 0.6 + mood.crimson * 0.4)
        scheduler.hold('motif', now + span + 10)
        break
      }
      case 'piano':
        playReversePiano(now, pianoLP, 0.85, 1 + Math.floor(rng() * 3), rng() < 0.4)
        break
      case 'strings':
        scheduler.hold('strings', now + playStrings(now) * 0.8)
        break
      case 'whisper': {
        const c = shot(pick(bufs.whisper), f, now, f.reducedEffects ? 6 : 3, 9, 4, SHOT.whisper, 0.94 + rng() * 0.12)
        if (c) {
          // drifts around the listener while it whispers
          const a = Math.atan2(c.z - f.camZ, c.x - f.camX)
          const w = (rng() < 0.5 ? -1 : 1) * (0.25 + rng() * 0.3)
          const r = Math.hypot(c.x - f.camX, c.z - f.camZ)
          c.vx = -Math.sin(a) * w * r
          c.vz = Math.cos(a) * w * r
        }
        break
      }
      case 'metal':
        playMetal(f, now)
        break
      case 'knock':
        shot(pick(bufs.knock), f, now, 45, 130, 22, SHOT.knock, 0.9 + rng() * 0.2)
        break
      case 'groan':
        shot(pick(bufs.groan), f, now, 70, 220, 45, SHOT.groan, 0.85 + rng() * 0.3)
        break
      case 'creak':
        shot(pick(bufs.creak), f, now, 14, 60, 12, SHOT.creak, 0.85 + rng() * 0.3)
        break
      case 'breath':
        if (now >= nextBreathAt) {
          shot(pick(bufs.breath), f, now, 7, 13, 6, SHOT.breath, 0.95 + rng() * 0.1)
          nextBreathAt = now + 120
        }
        break
      case 'farThunder':
        playThunder(f, now, rng() * Math.PI * 2, 2600 + rng() * 1800, 0.12 + rng() * 0.25)
        break
    }
  }

  // ------------------------------------------------------------------ update
  const start = (now: number): void => {
    active = true
    startBed(now)
    nextChordAt = now + 20 + rng() * 15
    firstMotifAt = now + 9 + rng() * 4
  }

  const stop = (now: number): void => {
    active = false
    for (const name of LAYERS) glide(layer[name].gain, 0, 0.2, now)
    glide(bus.gain, 0, 0.2, now)
    stopBed(now)
  }

  function update(f: InvertedFrame, now: number): void {
    if (disposed) return
    const dt = lastNow >= 0 ? Math.min(0.5, Math.max(0, now - lastNow)) : 0.05
    lastNow = now
    runJobs()

    const c = f.cues
    if (!cuesSeen) {
      cuesSeen = true
      lastNoteSeq = c.noteSeq
      lastThunderSeq = c.thunderSeq
    }
    const alive = f.blend > 0.0005 || f.transitioning
    if (alive) lastAlive = now
    if (!active) {
      lastNoteSeq = c.noteSeq
      lastThunderSeq = c.thunderSeq
      if (!alive) return
      start(now)
    } else if (!alive && now - lastAlive > DORMANT_AFTER) {
      stop(now)
      return
    }
    ensureLoops(now)

    computeStaging(
      { blend: f.blend, hush: f.hush, fracture: f.fracture, settle: f.settle, direction: f.direction, transitioning: f.transitioning, silence: c.silence, pulse: c.pulse },
      staging,
    )
    dayMood(f.phases, mood)
    const st = staging
    const duck = st.pulseDuck

    // --- layer gains ---------------------------------------------------------------
    glide(bus.gain, st.master * TRIM, 0.5, now)
    glide(fog.frequency, 11000 - 8600 * mood.cold - 3000 * mood.storm * (1 - mood.cold), 2.5, now)
    glide(layer.rumble.gain, LEVEL.rumble * st.rumble * (0.75 + 0.35 * mood.storm + 0.2 * mood.night) * (0.45 + 0.55 * duck), 0.6, now)
    glide(layer.drone.gain, LEVEL.drone * st.drone * (0.72 + 0.3 * mood.night + 0.25 * mood.crimson - 0.3 * mood.cold) * duck, 1.2, now)
    glide(droneLP.frequency, (360 + 300 * mood.crimson + 120 * mood.storm - 60 * mood.night) * (1 - 0.55 * st.muffle), 1.5, now)
    glide(droneVoices[3].gain, DRONE_SUB * (0.25 + 0.75 * mood.night), 3, now)
    glide(layer.strings.gain, LEVEL.strings * st.full * duck, 1.5, now)
    glide(layer.motif.gain, LEVEL.motif * st.full * duck * (0.8 + 0.35 * mood.crimson + 0.2 * mood.night), 1.5, now)
    glide(layer.piano.gain, LEVEL.piano * st.full * duck, 1.2, now)
    glide(layer.eerie.gain, LEVEL.eerie * st.eerie, 0.5, now)
    glide(layer.swell.gain, LEVEL.swell * st.swell, 0.45, now)
    glide(swellLP.frequency, 150 + 1500 * st.swell * st.swell, 0.5, now)
    glide(layer.pulse.gain, LEVEL.pulse * st.pulseDrone, 1.2, now)
    glide(layer.thunder.gain, LEVEL.thunder * st.thunder * (0.4 + 0.6 * duck), 0.8, now)
    glide(layer.events.gain, LEVEL.events * st.full * duck, 1.0, now)

    // drone breathing and slow harmonic drift
    if (now >= nextChordAt) {
      changeChord(now)
      nextChordAt = now + 24 + rng() * 26
    }

    // --- cold wind -------------------------------------------------------------------
    gustTimer -= dt
    if (gustTimer <= 0) {
      gustTarget = rng() * rng()
      gustTimer = 2.5 + rng() * 5
    }
    gust += (gustTarget - gust) * (1 - Math.exp(-dt / 1.4))
    const g = Math.max(Math.min(1, f.windGust), gust)
    const strength = Math.min(1, Math.max(0, f.windStrength))
    const windAmount = (0.12 + 0.4 * strength + 0.5 * g) * (1 + 0.3 * mood.cold + 0.25 * mood.storm)
    glide(layer.wind.gain, LEVEL.wind * st.full * duck * windAmount, 0.5, now)
    glide(windBodyGain.gain, 0.8 + 0.4 * g, 0.5, now)
    glide(whistleAGain.gain, 1.6 * (0.2 + 0.8 * g * g), 0.6, now)
    glide(whistleBGain.gain, 1.4 * (0.15 + 0.85 * g * g), 0.7, now)
    glide(whistleA.frequency, 700 + 260 * g + 60 * Math.sin(now * 0.07), 0.8, now)
    glide(whistleB.frequency, 1240 + 380 * g + 90 * Math.sin(now * 0.05 + 1), 0.8, now)
    glide(brittleGain.gain, 0.5 * (0.15 + 0.85 * g), 0.4, now)
    let side: number
    if (f.windDirX !== undefined && f.windDirZ !== undefined) {
      side = -f.windDirX * Math.cos(f.camYaw) + f.windDirZ * Math.sin(f.camYaw)
    } else {
      side = Math.sin(2.1 + 0.6 * Math.sin(now * 0.01) + f.camYaw)
    }
    glide(windPan.pan, side * 0.5, 0.8, now)

    // --- cues ------------------------------------------------------------------------
    if (c.thunderSeq !== lastThunderSeq) {
      lastThunderSeq = c.thunderSeq
      if (st.thunder > 0.05) {
        logEvent(now, `thunder ${Math.round(c.thunderDistance)}m p${c.thunderPower.toFixed(2)}`)
        playThunder(f, now, c.thunderAzimuth, c.thunderDistance, c.thunderPower)
      }
    }
    if (c.noteSeq !== lastNoteSeq) {
      lastNoteSeq = c.noteSeq
      if (st.full > 0.05) {
        logEvent(now, 'note cue')
        playDistantNote(f, now, c.noteAzimuth, c.noteDistance)
      }
    }

    // --- transition staging events ---------------------------------------------------
    if (f.transitioning && !wasTransitioning) fractureShots = 0
    wasTransitioning = f.transitioning
    if (f.transitioning && st.eerie > 0.3 && fractureShots < 4 && now >= nextFractureAt) {
      fractureShots++
      nextFractureAt = now + 1.3 + rng() * 1.2
      logEvent(now, `fracture swell ${fractureShots}`)
      if (fractureShots % 2 === 1 || !bufs.bellRev) playReversePiano(now, eerieIn, 0.9, 2, true)
      else if (bufs.bellRev) playBuffer(bufs.bellRev, now + LOOKAHEAD, eerieIn, 0.5, 1.6 + rng() * 1.2)
    }
    if (f.direction > 0 && prevBlend < 0.33 && f.blend >= 0.33) {
      // the blood moon emerges: a deep reversed cluster blooming at blend ≈ 0.7
      logEvent(now, 'blood-moon bloom')
      playReversePiano(now, impact, 1.6, 3, true)
      if (bufs.bellRev) {
        const rev = bufs.bellRev
        const rate = 0.5
        const src = ctx.createBufferSource()
        src.buffer = rev
        src.playbackRate.value = rate
        const gn = ctx.createGain()
        gn.gain.value = 0
        const dur = 2.6
        const at = now + LOOKAHEAD
        gn.gain.setValueAtTime(0, at)
        gn.gain.linearRampToValueAtTime(0.9, at + dur * 0.8)
        src.connect(gn).connect(impact)
        src.start(at, Math.max(0, rev.duration - dur * rate))
        track(src, gn)
      }
    }
    prevBlend = f.blend

    // the corrupted motif comes early once the score is complete
    if (firstMotifAt > 0 && now >= firstMotifAt && st.full > 0.8 && bufs.box) {
      firstMotifAt = 0
      logEvent(now, 'motif (first)')
      const span = playMotif(now, mood.night * 0.6 + mood.crimson * 0.4)
      scheduler.hold('motif', now + span + 12)
    }

    // --- landscape & musical events --------------------------------------------------
    eventWeights(mood, st.full * Math.min(1, duck * 1.5) * (c.silence > 0.5 ? 0 : 1), f.reducedEffects, weights)
    const kind = scheduler.tick(now, dt, weights)
    if (kind) fire(kind, f, now)

    // --- spatial voices follow the listener -------------------------------------------
    for (const ch of channels) {
      if (!ch.busy) continue
      if (now > ch.until) {
        ch.busy = false
        continue
      }
      if (ch.vx || ch.vz) {
        ch.x += ch.vx * dt
        ch.z += ch.vz * dt
      }
      spatialParams(ch, f, now, false)
    }
    liveLevel = st.master
  }

  function status(): InvertedScoreStatus {
    const layers: Record<string, number> = {}
    for (const name of LAYERS) layers[name] = layer[name].gain.value
    return {
      built: jobs.length === 0 && !current,
      level: bus.gain.value * output.gain.value,
      voices: live.size + bed.length,
      layers,
      active,
      pending: jobs.length + (current ? 1 : 0),
      jobs: jobCount,
      maxJobMs: Math.round(maxJobMs * 100) / 100,
      busyChannels: channels.filter((ch) => ch.busy).length,
      target: liveLevel,
      jobMs: jobMs.slice(),
      events: eventLog.slice(),
    }
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    for (const s of [...bed, ...live]) {
      try {
        s.stop()
      } catch {
        // not started
      }
      s.disconnect()
    }
    bed = []
    live.clear()
    output.disconnect()
    bus.disconnect()
    hallIn.disconnect()
    for (const conv of hallSegs) conv.disconnect()
    hallOut.disconnect()
    for (const name of LAYERS) layer[name].disconnect()
    for (const ch of channels) {
      ch.input.disconnect()
      ch.pan.disconnect()
      ch.near.disconnect()
    }
  }

  return { output, update, status, dispose }
}
