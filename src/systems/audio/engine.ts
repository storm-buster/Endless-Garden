import { mulberry32 } from '../../utils/math'
import { noise2 } from '../terrain/noise'
import {
  brownNoise,
  cricketChorus,
  impulseResponse,
  insectShimmer,
  pinkNoise,
  renderChirp,
  renderTrill,
  rustleTexture,
  seamlessLoop,
  type Rng,
} from './dsp'
import { computeMix, createMixTargets, volumeToGain, type MixInput, type MixTargets, type PhaseWeights } from './mix'
import { createSpatial, spatialize } from './spatial'
import {
  amplitudeCurve,
  createSinger,
  frequencyCurve,
  pickSpecies,
  songDuration,
  songFor,
  speciesWeights,
  type BirdNote,
  type Singer,
  type SpeciesWeights,
} from './birds'
import {
  MIN_LEAD,
  PAD_BREATH,
  createGardenWorldMix,
  eventStart,
  gardenWorldMix,
  isDue,
  type GardenWorldMix,
} from './garden/timing'
import { MusicBox, motifDensity, nextPhraseGap, planPhrase, type PhraseNote } from './garden/musicBox'
import { createInvertedScore, type InvertedFrame, type InvertedScore, type InvertedScoreStatus } from './inverted'
import type { WorldAudioCues } from '../world/worldState'

/**
 * The soundscape engine: a fully synthesized Web Audio graph.
 *
 *   wind (brown-noise loop → low body + band-passed "air", panned by wind direction)
 *   rustle (grain texture loop + gust bursts + footstep swishes in the grass)
 *   birds (individual singers placed in the world, oscillator notes with curves)
 *   insects (evening shimmer loop) · crickets (distant chorus loop + near individuals)
 *   owl (rare, distant)                                   └─ natureBus ─┐
 *   night pad (G–D–A, LFO breathing) + garden motif (music box)          │
 *        └─ musicBus → muffle low-pass → musicFade ──────────────────────┤
 *   Inverted World score (inverted/, created lazily once) ───────────────┤
 *   sends (post-fade) → generated convolution reverb ────────────────────┤
 *                                       master (volume, fades) → static soft clipper → out
 *
 * Master stage: a fixed gain and a memoryless soft clipper. There is deliberately no
 * compressor: the old DynamicsCompressor "limiter" (threshold -12 dB, ratio 6) ducked
 * the whole mix — night pad included — by up to 2 dB whenever a near bird sang (see
 * .tmp/agents/audio-fix.md). The mix peaks around -8 dBFS, so the clipper (linear up to
 * -4.4 dBFS) is only a safety net and can never pump.
 *
 * Scheduling: event layers are planned on the audio clock up to LOOKAHEAD (0.6 s) ahead
 * by `update()` (~20 Hz, Soundscape interval, frame-rate independent). Late events are
 * moved to now + MIN_LEAD or dropped (garden/timing.ts); no envelope starts in the past.
 *
 * World crossfade (garden/timing.ts gardenWorldMix): the engine attenuates only the
 * GARDEN side — nature with (1 - hush)(1 - blend), the garden music muffled by the hush
 * (12 kHz → 350 Hz) and faded with an equal-power cos(blend·π/2). The Inverted score
 * stages its own entrance from the same frame values (no double attenuation).
 */
export interface EngineFrame {
  phases: PhaseWeights
  /** hour of day [0, 24) */
  hour: number
  windStrength: number
  windGust: number
  windWave: number
  /** unit xz vector the wind blows toward */
  windDirX: number
  windDirZ: number
  camX: number
  camZ: number
  camYaw: number
  speed: number
  altitude: number
  onFoot: number
  /** world transition (worldState) */
  blend: number
  hush: number
  fracture: number
  settle: number
  direction: number
  transitioning: boolean
  cues: WorldAudioCues
  reducedEffects: boolean
}

const LEVEL = {
  windBody: 0.2,
  windAir: 0.36,
  rustle: 0.25,
  insects: 0.08,
  chorus: 0.085,
  pad: 0.014,
  air: 0.028,
  motif: 0.03,
  // birds / owl: -0.8 dB vs. phase 1, they are no longer squashed by the old limiter
  bird: 0.55,
  cricket: 0.12,
  owl: 0.46,
  burst: 0.22,
  step: 0.22,
} as const

/**
 * Output gain in front of the soft clipper. Phase 1 used 1.6 (+4 dB) into a
 * DynamicsCompressor whose automatic make-up added another +3.8 dB (measured); this
 * single static gain keeps the same loudness for everything below the old threshold.
 */
const MAKEUP = 2.49

const MAX_SINGERS = 3
const MAX_CRICKETS = 5
const MAX_BURSTS = 3
const MAX_STEPS = 2
/** the Inverted score is built this long after start (idle), or as soon as it is needed */
const SCORE_DELAY = 4

/** Read-only engine snapshot (QA / debugging). Gains are the live AudioParam values. */
export interface AudioStatus {
  state: AudioContextState
  active: boolean
  master: number
  layers: Record<'windBody' | 'windAir' | 'rustle' | 'insects' | 'chorus' | 'pad' | 'air' | 'motif', number>
  world?: {
    blend: number
    hush: number
    /** targets (garden/timing.ts) */
    nature: number
    music: number
    musicCutoff: number
    /** live gains */
    natureGain: number
    musicGain: number
    musicFilterHz: number
    idle: boolean
    score: InvertedScoreStatus | null
  }
}

interface BirdChannel {
  input: GainNode
  filter: BiquadFilterNode
  panner: StereoPannerNode
  dry: GainNode
  wet: GainNode
  busy: boolean
}

interface ActiveSinger {
  singer: Singer
  channel: BirdChannel
  x: number
  z: number
  nextSongAt: number
  songEndsAt: number
  isOwl: boolean
}

interface NearCricket {
  buffer: AudioBuffer | null
  rate: number
  x: number
  z: number
  nextAt: number
  wanted: boolean
  level: number
  gain: GainNode
  filter: BiquadFilterNode
  panner: StereoPannerNode
  wet: GainNode
}

/** Memoryless soft clipper: identity up to |x| = 0.6, smooth tanh shoulder to 1. */
function softClipCurve(points = 4097): Float32Array<ArrayBuffer> {
  const out = new Float32Array(points)
  const k = 0.6
  for (let i = 0; i < points; i++) {
    const x = ((i / (points - 1)) * 2 - 1) * 2 // the curve covers input [-2, 2] (pre-gain 0.5)
    const a = Math.abs(x)
    const y = a <= k ? a : k + (1 - k) * Math.tanh((a - k) / (1 - k))
    out[i] = Math.sign(x) * y
  }
  return out
}

export class SoundscapeEngine {
  readonly ctx: AudioContext
  private readonly seed: number
  private readonly rng: Rng
  private readonly master: GainNode
  private readonly clipIn: GainNode
  private readonly clip: WaveShaperNode
  private readonly reverbIn: GainNode
  private readonly reverb: ConvolverNode
  private readonly natureBus: GainNode
  private readonly natureVerb: GainNode
  private readonly musicBus: GainNode
  private readonly musicFilter: BiquadFilterNode
  private readonly musicFade: GainNode
  private readonly musicVerb: GainNode
  private readonly birdsBus: GainNode
  private readonly fxBus: GainNode
  private readonly sources: AudioScheduledSourceNode[] = []
  private readonly mix: MixTargets = createMixTargets()
  private readonly mixInput: MixInput = {
    phases: { dawn: 0, morning: 0, afternoon: 0, golden: 0, sunset: 0, twilight: 0, night: 0 },
    windStrength: 0, windGust: 0, windWave: 0, speed: 0, onFoot: 0, altitude: 1.5,
  }
  private readonly worldMix: GardenWorldMix = createGardenWorldMix()
  private readonly spatial = createSpatial()
  private readonly lastValue = new Map<AudioParam, number>()
  private readonly waves: PeriodicWave[]

  // continuous layers (created in stages)
  private windBodyGain: GainNode | null = null
  private windAirGain: GainNode | null = null
  private windAirFilter: BiquadFilterNode | null = null
  private windPan: StereoPannerNode | null = null
  private airGain: GainNode | null = null
  private rustleGain: GainNode | null = null
  private insectsGain: GainNode | null = null
  private chorusGain: GainNode | null = null
  private padGain: GainNode | null = null
  private motifBus: GainNode | null = null
  private musicBox: MusicBox | null = null
  private pinkBuffer: AudioBuffer | null = null
  private rustleBuffer: AudioBuffer | null = null
  private chirps: AudioBuffer[] = []

  // event voices
  private readonly channels: BirdChannel[] = []
  private readonly singers: ActiveSinger[] = []
  private readonly daySingers: ActiveSinger[] = []
  private readonly crickets: NearCricket[] = []
  private weights: SpeciesWeights = {}
  private weightsAt = -1
  private nextSpawnAt = 0
  private bursts = 0
  private steps = 0
  private stepDistance = 0
  private stepSide = 1
  private nextPhraseAt = 0
  private phraseEndsAt = 0
  private phrases = 0
  private readonly phrase: PhraseNote[] = []

  // inverted score (lazy, once)
  private score: InvertedScore | null = null
  private scoreFailed = false
  private readonly invFrame: InvertedFrame

  private startedAt = -1
  private lastUpdate = 0
  private lastBlend = 0
  private lastHush = 0
  private volume = 0.7
  private active = false
  private suspendTimer = 0
  private stageTimer = 0
  private disposed = false
  private readonly slack = { n: 0, late: 0, min: Infinity }

  constructor(ctx: AudioContext, seed = 20250) {
    this.ctx = ctx
    this.seed = seed
    this.rng = mulberry32(seed)
    this.master = ctx.createGain()
    this.master.gain.value = 0
    this.clipIn = ctx.createGain()
    this.clipIn.gain.value = 0.5
    this.clip = ctx.createWaveShaper()
    this.clip.curve = softClipCurve()
    this.clip.oversample = 'none'
    this.master.connect(this.clipIn).connect(this.clip).connect(ctx.destination)

    this.reverbIn = ctx.createGain()
    this.reverb = ctx.createConvolver()
    const reverbOut = ctx.createGain()
    reverbOut.gain.value = 0.75
    this.reverbIn.connect(this.reverb).connect(reverbOut).connect(this.master)

    // garden side of the world crossfade: nature and music buses, post-fade sends
    this.natureBus = ctx.createGain()
    this.natureBus.connect(this.master)
    this.natureVerb = ctx.createGain()
    this.natureVerb.connect(this.reverbIn)
    this.musicBus = ctx.createGain()
    this.musicFilter = ctx.createBiquadFilter()
    this.musicFilter.type = 'lowpass'
    this.musicFilter.frequency.value = 12000
    this.musicFilter.Q.value = 0.5
    this.musicFade = ctx.createGain()
    this.musicBus.connect(this.musicFilter).connect(this.musicFade).connect(this.master)
    this.musicVerb = ctx.createGain()
    this.musicVerb.connect(this.reverbIn)

    this.birdsBus = this.bus(1)
    this.fxBus = this.bus(1)

    this.waves = [
      ctx.createPeriodicWave(new Float32Array([0, 0]), new Float32Array([0, 1])),
      ctx.createPeriodicWave(new Float32Array([0, 0, 0, 0]), new Float32Array([0, 1, 0.12, 0.04])),
      ctx.createPeriodicWave(new Float32Array([0, 0, 0, 0, 0]), new Float32Array([0, 1, 0.3, 0.14, 0.06])),
    ]
    for (let i = 0; i < MAX_SINGERS + 1; i++) this.channels.push(this.createChannel())

    this.invFrame = {
      blend: 0, hush: 0, fracture: 0, settle: 0, direction: 0, transitioning: false, hour: 12,
      phases: this.mixInput.phases, camX: 0, camZ: 0, camYaw: 0, speed: 0, windStrength: 0, windGust: 0,
      cues: { silence: 0, pulse: 0, noteSeq: 0, noteAzimuth: 0, noteDistance: 0, thunderSeq: 0, thunderAzimuth: 0, thunderDistance: 0, thunderPower: 0 },
      reducedEffects: false,
    }

    this.buildWind()
    this.scheduleStages()
  }

  // ------------------------------------------------------------------ public API
  setVolume(volume: number): void {
    this.volume = volume
    if (this.active && !this.disposed) this.master.gain.setTargetAtTime(volumeToGain(volume) * MAKEUP, this.ctx.currentTime, 0.15)
  }

  /**
   * Fades in (and resumes) or fades out (then suspends to save CPU). Idempotent: called
   * on every gesture / visibility change, it only touches the automation when the
   * state really changes (no cancel/restart churn on key repeats).
   */
  setActive(active: boolean): void {
    if (this.disposed) return
    if (active && this.ctx.state !== 'running') this.ctx.resume().catch(() => {})
    if (active === this.active) return
    this.active = active
    const now = this.ctx.currentTime
    window.clearTimeout(this.suspendTimer)
    this.holdParam(this.master.gain, now)
    if (active) {
      this.master.gain.setTargetAtTime(volumeToGain(this.volume) * MAKEUP, now, 0.9)
    } else {
      this.master.gain.setTargetAtTime(0, now, 0.22)
      this.suspendTimer = window.setTimeout(() => {
        if (this.active || this.disposed || this.ctx.state !== 'running') return
        this.ctx
          .suspend()
          .then(() => {
            // re-activated while the suspend was in flight (setActive(true) saw 'running' and
            // skipped resume()): resume now, else the garden stays silent until a gesture
            if (this.active && !this.disposed) this.ctx.resume().catch(() => {})
          })
          .catch(() => {})
      }, 1400)
    }
  }

  get isActive(): boolean {
    return this.active
  }

  /** Voice counts for debugging (window.__gardenAudio in development). */
  debug(): {
    singers: string[]
    crickets: number
    bursts: number
    steps: number
    motifPhrases: number
    motifVoices: number
    score: boolean
    state: AudioContextState
  } {
    return {
      singers: this.singers.map((s) => s.singer.species),
      crickets: this.crickets.filter((c) => c.wanted).length,
      bursts: this.bursts,
      steps: this.steps,
      motifPhrases: this.phrases,
      motifVoices: this.musicBox?.live ?? 0,
      score: !!this.score,
      state: this.ctx.state,
    }
  }

  /** Debug taps (scripts/audio-check.mjs): final output, master bus before the clipper, night pad. */
  tapNodes(): { post: AudioNode; pre: AudioNode; music: AudioNode | null } {
    return { post: this.clip, pre: this.master, music: this.padGain }
  }

  /** Debug metrics: scheduling slack of the event layers. */
  metrics(): Record<string, number> {
    return {
      reduction: 0,
      events: this.slack.n,
      lateEvents: this.slack.late,
      minSlackMs: Number.isFinite(this.slack.min) ? this.slack.min * 1000 : -1,
    }
  }

  /** Read-only snapshot of the context and the continuous layer gains (QA, window.__gardenAudio). */
  status(): AudioStatus {
    const v = (g: GainNode | null) => (g ? g.gain.value : 0)
    const wm = this.worldMix
    return {
      state: this.ctx.state,
      active: this.active,
      master: this.master.gain.value,
      layers: {
        windBody: v(this.windBodyGain),
        windAir: v(this.windAirGain),
        rustle: v(this.rustleGain),
        insects: v(this.insectsGain),
        chorus: v(this.chorusGain),
        pad: v(this.padGain),
        air: v(this.airGain),
        motif: v(this.motifBus),
      },
      world: {
        blend: this.lastBlend,
        hush: this.lastHush,
        nature: wm.nature,
        music: wm.music,
        musicCutoff: wm.musicCutoff,
        natureGain: this.natureBus.gain.value,
        musicGain: this.musicFade.gain.value,
        musicFilterHz: this.musicFilter.frequency.value,
        idle: wm.idle,
        score: this.score ? this.score.status() : null,
      },
    }
  }

  /** Fades out (no hard cut), then stops every source and releases the graph. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    window.clearTimeout(this.suspendTimer)
    window.clearTimeout(this.stageTimer)
    const now = this.ctx.currentTime
    this.holdParam(this.master.gain, now)
    this.master.gain.setTargetAtTime(0, now, 0.06)
    window.setTimeout(() => {
      for (const s of this.sources) {
        try {
          s.stop()
        } catch {
          // already stopped
        }
        s.disconnect()
      }
      this.sources.length = 0
      try {
        this.score?.dispose()
      } catch {
        // a failing score must not keep the garden graph alive
      }
      this.score = null
      this.master.disconnect()
      this.clip.disconnect()
    }, 400)
  }

  /** Called ~20 Hz with the current world state. */
  update(f: EngineFrame): void {
    if (this.disposed || this.ctx.state !== 'running') return
    const now = this.ctx.currentTime
    const dt = this.lastUpdate > 0 ? Math.min(0.5, now - this.lastUpdate) : 0.05
    this.lastUpdate = now
    if (this.startedAt < 0) this.startedAt = now

    const mi = this.mixInput
    mi.phases = f.phases
    mi.windStrength = f.windStrength
    mi.windGust = f.windGust
    mi.windWave = f.windWave
    mi.speed = f.speed
    mi.onFoot = f.onFoot
    mi.altitude = f.altitude
    const m = computeMix(mi, this.mix)

    // --- world crossfade (garden side only) -------------------------------------------
    const wm = gardenWorldMix(f.blend, f.hush, this.worldMix)
    this.lastBlend = f.blend
    this.lastHush = f.hush
    const returning = wm.nature > (this.lastValue.get(this.natureBus.gain) ?? 1)
    // nature leaves with the hush; it comes back slowly ("waking from a nightmare")
    this.glide(this.natureBus.gain, wm.nature, returning ? 1.2 : 0.35)
    this.glide(this.natureVerb.gain, wm.nature, returning ? 1.2 : 0.35)
    this.glide(this.musicFade.gain, wm.music, 0.3)
    this.glide(this.musicVerb.gain, wm.music * (1 - 0.6 * f.hush), 0.3)
    this.glide(this.musicFilter.frequency, wm.musicCutoff, 0.3)

    // --- continuous layers --------------------------------------------------------
    const flutter = 0.86 + 0.14 * noise2(now * 0.37, 1.3)
    const swirl = noise2(now * 0.11, 7.7)
    this.glide(this.windBodyGain?.gain, m.windBody * LEVEL.windBody * flutter, 0.6)
    this.glide(this.windAirGain?.gain, m.windAir * LEVEL.windAir * (0.8 + 0.2 * flutter), 0.45)
    this.glide(this.windAirFilter?.frequency, m.windAirFreq * (1 + 0.12 * swirl), 0.5)
    // wind coming from the listener's left is louder on the left
    const fromX = -f.windDirX
    const fromZ = -f.windDirZ
    const side = fromX * Math.cos(f.camYaw) - fromZ * Math.sin(f.camYaw)
    this.glide(this.windPan?.pan, side * 0.35, 0.8)
    this.glide(this.rustleGain?.gain, m.rustle * LEVEL.rustle, 0.35)
    this.glide(this.insectsGain?.gain, m.insects * LEVEL.insects, 2.5)
    this.glide(this.chorusGain?.gain, m.crickets * LEVEL.chorus, 2.5)
    // the pad partials breathe on their own LFOs (buildPad): only the layer level glides
    this.glide(this.padGain?.gain, m.nightPad * LEVEL.pad, 3)
    this.glide(this.airGain?.gain, m.nightPad * LEVEL.air, 3)

    // --- events (silent and unscheduled in the settled Inverted World) ----------------
    if (!wm.idle) {
      this.updateBirds(now, dt, f, m, wm)
      this.updateCrickets(now, dt, f, m, wm)
      this.updateBursts(now, dt, f, m)
      this.updateSteps(now, dt, f, m)
    } else {
      for (const s of this.singers) s.singer.songsLeft = 0
      this.releaseSingers(now)
    }
    this.updateMotif(now, f, wm)

    // --- Inverted World score ------------------------------------------------------------
    this.updateScore(now, f)
  }

  // ------------------------------------------------------------------ graph helpers
  private bus(gain: number): GainNode {
    const g = this.ctx.createGain()
    g.gain.value = gain
    g.connect(this.natureBus)
    return g
  }

  /** Post-fade reverb send of a nature layer. */
  private send(from: AudioNode, amount: number, to: AudioNode = this.natureVerb): GainNode {
    const g = this.ctx.createGain()
    g.gain.value = amount
    from.connect(g).connect(to)
    return g
  }

  /** Glides a parameter toward `value` (skips negligible changes: no automation churn). */
  private glide(param: AudioParam | undefined, value: number, tc: number): void {
    if (!param) return
    const last = this.lastValue.get(param)
    if (last !== undefined && Math.abs(value - last) < Math.max(1e-5, Math.abs(last) * 0.004)) return
    this.lastValue.set(param, value)
    param.setTargetAtTime(value, this.ctx.currentTime, tc)
  }

  /** Freezes a parameter at its current value (no step) before new automation. */
  private holdParam(param: AudioParam, now: number): void {
    const p = param as AudioParam & { cancelAndHoldAtTime?: (t: number) => AudioParam }
    if (typeof p.cancelAndHoldAtTime === 'function') p.cancelAndHoldAtTime(now)
    else {
      param.cancelScheduledValues(now)
      param.setValueAtTime(param.value, now)
    }
  }

  private noteSlack(at: number): void {
    const s = at - this.ctx.currentTime
    this.slack.n++
    if (s < 0.02) this.slack.late++
    if (s < this.slack.min) this.slack.min = s
  }

  private buffer(channels: Float32Array[]): AudioBuffer {
    const b = this.ctx.createBuffer(channels.length, channels[0].length, this.ctx.sampleRate)
    channels.forEach((data, i) => b.copyToChannel(data as Float32Array<ArrayBuffer>, i))
    return b
  }

  private loop(buffer: AudioBuffer, offset = 0): AudioBufferSourceNode {
    const src = this.ctx.createBufferSource()
    src.buffer = buffer
    src.loop = true
    src.start(this.ctx.currentTime + 0.02, offset)
    this.sources.push(src)
    return src
  }

  private createChannel(): BirdChannel {
    const input = this.ctx.createGain()
    const filter = this.ctx.createBiquadFilter()
    filter.type = 'lowpass'
    filter.Q.value = 0.5
    const panner = this.ctx.createStereoPanner()
    const dry = this.ctx.createGain()
    const wet = this.ctx.createGain()
    input.connect(filter).connect(panner)
    panner.connect(dry).connect(this.birdsBus)
    panner.connect(wet).connect(this.natureVerb)
    return { input, filter, panner, dry, wet, busy: false }
  }

  // ------------------------------------------------------------------ staged build
  private buildWind(): void {
    const sr = this.ctx.sampleRate
    const len = Math.floor(sr * 9)
    const fade = Math.floor(sr * 0.5)
    const left = seamlessLoop(len, fade, (b) => brownNoise(b, this.rng))
    const right = seamlessLoop(len, fade, (b) => brownNoise(b, this.rng))
    const src = this.loop(this.buffer([left, right]))

    const body = this.ctx.createBiquadFilter()
    body.type = 'lowpass'
    body.frequency.value = 340
    body.Q.value = 0.35
    this.windBodyGain = this.ctx.createGain()
    this.windBodyGain.gain.value = 0
    src.connect(body).connect(this.windBodyGain).connect(this.natureBus)

    this.windAirFilter = this.ctx.createBiquadFilter()
    this.windAirFilter.type = 'bandpass'
    this.windAirFilter.frequency.value = 600
    this.windAirFilter.Q.value = 0.75
    this.windAirGain = this.ctx.createGain()
    this.windAirGain.gain.value = 0
    this.windPan = this.ctx.createStereoPanner()
    src.connect(this.windAirFilter).connect(this.windAirGain).connect(this.windPan).connect(this.natureBus)
    this.send(this.windPan, 0.08)

    // low nocturnal air
    const air = this.ctx.createBiquadFilter()
    air.type = 'lowpass'
    air.frequency.value = 170
    this.airGain = this.ctx.createGain()
    this.airGain.gain.value = 0
    src.connect(air).connect(this.airGain).connect(this.natureBus)
  }

  private scheduleStages(): void {
    const stages: (() => void)[] = [
      () => {
        const [l, r] = impulseResponse(this.ctx.sampleRate, 2.6, 2.3, this.rng)
        this.reverb.buffer = this.buffer([l, r])
      },
      () => this.buildRustle(),
      () => this.buildPad(),
      () => this.buildCrickets(),
      () => this.buildInsects(),
    ]
    const next = () => {
      if (this.disposed) return
      const stage = stages.shift()
      if (!stage) return
      stage()
      this.stageTimer = window.setTimeout(next, 120)
    }
    this.stageTimer = window.setTimeout(next, 60)
  }

  private buildRustle(): void {
    const sr = this.ctx.sampleRate
    const tex = rustleTexture(sr, 7, this.rng)
    const half = Math.floor(tex.length / 2)
    const right = new Float32Array(tex.length)
    for (let i = 0; i < tex.length; i++) right[i] = tex[(i + half) % tex.length]
    this.rustleBuffer = this.buffer([tex, right])
    const src = this.loop(this.rustleBuffer)
    const bp = this.ctx.createBiquadFilter()
    bp.type = 'bandpass'
    bp.frequency.value = 3600
    bp.Q.value = 0.55
    this.rustleGain = this.ctx.createGain()
    this.rustleGain.gain.value = 0
    src.connect(bp).connect(this.rustleGain).connect(this.natureBus)
    this.pinkBuffer = this.buffer([seamlessLoop(Math.floor(sr * 3), Math.floor(sr * 0.2), (b) => pinkNoise(b, this.rng))])
  }

  private buildPad(): void {
    const ctx = this.ctx
    const filter = ctx.createBiquadFilter()
    filter.type = 'lowpass'
    filter.frequency.value = 420
    filter.Q.value = 0.3
    this.padGain = ctx.createGain()
    this.padGain.gain.value = 0
    filter.connect(this.padGain).connect(this.musicBus)
    this.send(this.padGain, 0.6, this.musicVerb)
    // an open, peaceful G–D–A voicing; each partial breathes on two very slow LFOs
    // (continuous, audio-rate, no scheduling: phase 1 jumped to random gains every 5 s)
    const voices = [
      [98.0, 'sine'],
      [146.83, 'sine'],
      [220.0, 'triangle'],
    ] as const
    voices.forEach(([freq, type], i) => {
      const osc = ctx.createOscillator()
      osc.type = type
      osc.frequency.value = freq
      osc.detune.value = (this.rng() - 0.5) * 8
      const g = ctx.createGain()
      const breath = PAD_BREATH[i]
      g.gain.value = breath.base
      osc.connect(g).connect(filter)
      osc.start()
      this.sources.push(osc)
      for (let k = 0; k < breath.rates.length; k++) {
        const lfo = ctx.createOscillator()
        const ph = breath.phases[k]
        lfo.setPeriodicWave(
          ctx.createPeriodicWave(new Float32Array([0, Math.sin(ph)]), new Float32Array([0, Math.cos(ph)]), { disableNormalization: true }),
        )
        lfo.frequency.value = breath.rates[k]
        const depth = ctx.createGain()
        depth.gain.value = breath.depths[k]
        lfo.connect(depth).connect(g.gain)
        lfo.start()
        this.sources.push(lfo)
      }
    })

    // the garden motif: a soft music box through the shared reverb
    this.motifBus = ctx.createGain()
    this.motifBus.gain.value = 1
    const warm = ctx.createBiquadFilter()
    warm.type = 'lowpass'
    warm.frequency.value = 2600
    warm.Q.value = 0.4
    this.motifBus.connect(warm).connect(this.musicBus)
    this.send(warm, 0.85, this.musicVerb)
    this.musicBox = new MusicBox(ctx, this.motifBus, LEVEL.motif)
  }

  private buildCrickets(): void {
    const sr = this.ctx.sampleRate
    const [l, r] = cricketChorus(sr, 12, 30, this.rng)
    const src = this.loop(this.buffer([l, r]))
    this.chorusGain = this.ctx.createGain()
    this.chorusGain.gain.value = 0
    src.connect(this.chorusGain).connect(this.natureBus)
    this.send(this.chorusGain, 0.3)

    // individual voices: two field-cricket chirps, a tree-cricket trill, a soft buzz
    this.chirps = [
      this.buffer([renderChirp(sr, { carrier: 4500, pulses: 4, pulse: 0.016, gap: 0.012, drop: 0.03, harmonic: 0.1 })]),
      this.buffer([renderChirp(sr, { carrier: 4950, pulses: 3, pulse: 0.018, gap: 0.014, drop: 0.025, harmonic: 0.08 })]),
      this.buffer([renderTrill(sr, 3100, 0.32, 48)]),
      this.buffer([renderChirp(sr, { carrier: 4200, pulses: 5, pulse: 0.012, gap: 0.009, drop: 0.04, harmonic: 0.12 })]),
    ]
    for (let i = 0; i < MAX_CRICKETS; i++) {
      const gain = this.ctx.createGain()
      gain.gain.value = 0
      const filter = this.ctx.createBiquadFilter()
      filter.type = 'lowpass'
      filter.frequency.value = 12000
      const panner = this.ctx.createStereoPanner()
      gain.connect(filter).connect(panner).connect(this.fxBus)
      const wet = this.send(panner, 0.12)
      this.crickets.push({ buffer: null, rate: 2, x: 0, z: 0, nextAt: 0, wanted: false, level: 0, gain, filter, panner, wet })
    }
  }

  private buildInsects(): void {
    const [l, r] = insectShimmer(this.ctx.sampleRate, 10, 5, this.rng)
    const src = this.loop(this.buffer([l, r]))
    this.insectsGain = this.ctx.createGain()
    this.insectsGain.gain.value = 0
    src.connect(this.insectsGain).connect(this.natureBus)
    this.send(this.insectsGain, 0.25)
  }

  // ------------------------------------------------------------------ inverted score
  private updateScore(now: number, f: EngineFrame): void {
    if (!this.score && !this.scoreFailed) {
      const needed = f.blend > 0 || f.transitioning
      const idleLongEnough = now - this.startedAt > SCORE_DELAY && f.hush === 0
      if (needed || idleLongEnough) {
        try {
          this.score = createInvertedScore({ ctx: this.ctx, reverbSend: this.reverbIn, seed: (this.seed ^ 0x5eed) >>> 0 })
          this.score.output.connect(this.master)
        } catch (err) {
          this.scoreFailed = true
          console.warn('[audio] Inverted World score unavailable', err)
        }
      }
    }
    if (!this.score) return
    const fr = this.invFrame
    fr.blend = f.blend
    fr.hush = f.hush
    fr.fracture = f.fracture
    fr.settle = f.settle
    fr.direction = f.direction
    fr.transitioning = f.transitioning
    fr.hour = f.hour
    fr.phases = f.phases
    fr.camX = f.camX
    fr.camZ = f.camZ
    fr.camYaw = f.camYaw
    fr.speed = f.speed
    fr.windStrength = f.windStrength
    fr.windGust = f.windGust
    fr.windDirX = f.windDirX
    fr.windDirZ = f.windDirZ
    fr.cues = f.cues
    fr.reducedEffects = f.reducedEffects
    try {
      this.score.update(fr, now)
    } catch (err) {
      // never let the score take the garden down: silence and release it
      console.warn('[audio] Inverted World score failed', err)
      this.scoreFailed = true
      try {
        this.score.output.disconnect()
        this.score.dispose()
      } catch {
        // ignore
      }
      this.score = null
    }
  }

  // ------------------------------------------------------------------ garden motif
  private updateMotif(now: number, f: EngineFrame, wm: GardenWorldMix): void {
    if (!this.musicBox) return
    if (this.nextPhraseAt === 0) this.nextPhraseAt = now + 10 + this.rng() * 15
    if (!isDue(this.nextPhraseAt, now)) return
    const play = wm.spawn && wm.music > 0.97 && now >= this.phraseEndsAt && this.rng() < motifDensity(f.phases)
    if (play) {
      const at = eventStart(this.nextPhraseAt, now)
      if (at >= 0) {
        this.noteSlack(at)
        planPhrase(this.rng, this.phrase)
        this.phraseEndsAt = this.musicBox.play(this.phrase, at)
        this.phrases++
      }
    }
    this.nextPhraseAt = Math.max(now, this.nextPhraseAt) + nextPhraseGap(this.rng)
  }

  // ------------------------------------------------------------------ birds & owl
  private acquireChannel(): BirdChannel | null {
    for (const ch of this.channels) {
      if (!ch.busy) {
        ch.busy = true
        return ch
      }
    }
    return null
  }

  private releaseSingers(now: number): void {
    for (let i = this.singers.length - 1; i >= 0; i--) {
      const s = this.singers[i]
      if (now < s.songEndsAt) continue
      if (s.singer.songsLeft <= 0) {
        s.channel.busy = false
        this.singers.splice(i, 1)
      }
    }
  }

  private updateBirds(now: number, dt: number, f: EngineFrame, m: MixTargets, wm: GardenWorldMix): void {
    // species weights change slowly: recompute twice a second (no per-update garbage)
    if (now - this.weightsAt > 0.5 || this.weightsAt < 0) {
      this.weightsAt = now
      this.weights = speciesWeights(m.birdsEvening, f.phases.dawn)
    }
    const weights = this.weights
    let hasOwl = false
    for (const s of this.singers) if (s.isOwl) hasOwl = true
    // owls: rare, distant, at night
    if (wm.spawn && m.owl > 0.2 && !hasOwl && this.rng() < (m.owl * dt) / 75) this.spawnSinger(now, f, 'owl')

    const target = wm.spawn ? Math.round(m.birds * MAX_SINGERS) : 0
    const day = this.daySingers
    day.length = 0
    for (const s of this.singers) if (!s.isOwl) day.push(s)
    if (wm.spawn && day.length < target && now >= this.nextSpawnAt) {
      this.spawnSinger(now, f, pickSpecies(weights, this.rng))
      this.nextSpawnAt = now + (2 + this.rng() * 6) / Math.max(0.2, m.birds)
    }
    // singers that no longer fit the hour (or the world) finish their song and fly off
    let excess = day.length - target
    if (excess > 0 || !wm.spawn) {
      day.sort((a, b) => (weights[a.singer.species] ?? 0) - (weights[b.singer.species] ?? 0))
    }
    for (const s of day) {
      if (excess > 0 || (weights[s.singer.species] ?? 0) * m.birds < 0.015) {
        s.singer.songsLeft = 0
        excess--
      }
    }
    for (const s of this.singers) if (s.isOwl && (m.owl < 0.1 || !wm.spawn)) s.singer.songsLeft = 0

    for (let i = this.singers.length - 1; i >= 0; i--) {
      const s = this.singers[i]
      if (now < s.songEndsAt) continue
      if (s.singer.songsLeft <= 0) {
        s.channel.busy = false
        this.singers.splice(i, 1)
        continue
      }
      if (isDue(s.nextSongAt, now)) {
        const at = eventStart(s.nextSongAt, now)
        if (at < 0) s.nextSongAt = now + s.singer.gapMin // too late after a stall: skip this song
        else this.sing(s, at, f)
      }
    }
  }

  private spawnSinger(now: number, f: EngineFrame, species: Singer['species']): void {
    const channel = this.acquireChannel()
    if (!channel) return
    const singer = createSinger(species, this.rng)
    const isOwl = species === 'owl'
    const angle = this.rng() * Math.PI * 2
    const dist = isOwl ? 70 + this.rng() * 90 : species === 'lark' ? 30 + this.rng() * 40 : 16 + this.rng() * 95
    this.singers.push({
      singer,
      channel,
      x: f.camX + Math.cos(angle) * dist,
      z: f.camZ + Math.sin(angle) * dist,
      nextSongAt: now + 0.2 + this.rng() * 1.5,
      songEndsAt: 0,
      isOwl,
    })
  }

  private sing(s: ActiveSinger, at: number, f: EngineFrame): void {
    const notes = songFor(s.singer, this.rng)
    const sp = spatialize(f.camX, f.camZ, f.camYaw, s.x, s.z, s.isOwl ? 30 : 14, this.spatial)
    const c = s.channel
    const t = this.ctx.currentTime
    c.panner.pan.setTargetAtTime(sp.pan, t, 0.05)
    c.filter.frequency.setTargetAtTime(s.isOwl ? Math.min(sp.cutoff, 2200) : sp.cutoff, t, 0.05)
    const level = (s.isOwl ? LEVEL.owl : LEVEL.bird) * s.singer.loudness * sp.gain
    c.dry.gain.setTargetAtTime(level * (1 - sp.wet * 0.5), t, 0.05)
    c.wet.gain.setTargetAtTime(level * (sp.wet + (s.isOwl ? 0.35 : 0)), t, 0.05)
    for (const n of notes) this.playNote(n, at + n.t, c.input)
    const dur = songDuration(notes)
    s.songEndsAt = at + dur
    s.singer.songsLeft--
    s.nextSongAt = s.songEndsAt + s.singer.gapMin + this.rng() * (s.singer.gapMax - s.singer.gapMin)
  }

  private playNote(n: BirdNote, at: number, dest: AudioNode): void {
    const ctx = this.ctx
    this.noteSlack(at)
    const points = Math.max(8, Math.min(64, Math.ceil(n.dur * 220)))
    const osc = ctx.createOscillator()
    osc.setPeriodicWave(this.waves[n.wave])
    const env = ctx.createGain()
    env.gain.value = 0
    osc.frequency.setValueCurveAtTime(frequencyCurve(n, points), at, n.dur)
    env.gain.setValueCurveAtTime(amplitudeCurve(n, points), at, n.dur)
    osc.connect(env).connect(dest)
    osc.start(at)
    osc.stop(at + n.dur + 0.03)
    osc.onended = () => {
      osc.disconnect()
      env.disconnect()
    }
    if (n.breath && this.pinkBuffer) {
      const noise = ctx.createBufferSource()
      noise.buffer = this.pinkBuffer
      const bp = ctx.createBiquadFilter()
      bp.type = 'bandpass'
      bp.frequency.value = n.f0 * 1.5
      bp.Q.value = 1.6
      const g = ctx.createGain()
      g.gain.value = 0
      const curve = amplitudeCurve({ ...n, amp: n.amp * n.breath * 2.2 }, points)
      g.gain.setValueCurveAtTime(curve, at, n.dur)
      noise.connect(bp).connect(g).connect(dest)
      noise.start(at, this.rng() * 2)
      noise.stop(at + n.dur + 0.03)
      noise.onended = () => {
        noise.disconnect()
        bp.disconnect()
        g.disconnect()
      }
    }
  }

  // ------------------------------------------------------------------ near crickets
  private updateCrickets(now: number, dt: number, f: EngineFrame, m: MixTargets, wm: GardenWorldMix): void {
    if (!this.crickets.length) return
    const want = wm.spawn ? Math.round(m.cricketsNear * MAX_CRICKETS) : 0
    for (let i = 0; i < this.crickets.length; i++) {
      const c = this.crickets[i]
      const wanted = i < want
      if (wanted && !c.wanted) this.placeCricket(c, f, now, 3 + this.rng() * 12)
      c.wanted = wanted
      const d = Math.hypot(c.x - f.camX, c.z - f.camZ)
      // walked away: a new cricket starts somewhere around the listener
      if (c.wanted && d > 24) this.placeCricket(c, f, now, 6 + this.rng() * 10)
      c.level += ((c.wanted ? 1 : 0) - c.level) * (1 - Math.exp(-dt / 1.6))
      const sp = spatialize(f.camX, f.camZ, f.camYaw, c.x, c.z, 3.5, this.spatial)
      // crickets fall silent when you come very close
      const shy = sp.distance < 2.2 ? 0 : 1
      this.glide(c.gain.gain, LEVEL.cricket * sp.gain * c.level * shy, 0.25)
      this.glide(c.panner.pan, sp.pan, 0.2)
      this.glide(c.filter.frequency, Math.min(14000, sp.cutoff * 1.4), 0.3)
      this.glide(c.wet.gain, 0.08 + sp.wet * 0.4, 0.4)
      if (!c.buffer || c.level < 0.01) continue
      // after a long stall, restart the rhythm instead of catching up
      if (c.nextAt < now - 1) c.nextAt = now + MIN_LEAD + this.rng() / c.rate
      while (isDue(c.nextAt, now)) {
        const at = eventStart(c.nextAt, now, MIN_LEAD, 0.06)
        if (at >= 0) {
          this.noteSlack(at)
          const src = this.ctx.createBufferSource()
          src.buffer = c.buffer
          src.playbackRate.value = 0.985 + this.rng() * 0.03
          src.connect(c.gain)
          src.start(at)
          src.onended = () => src.disconnect()
        }
        c.nextAt = Math.max(c.nextAt, at) + (1 / c.rate) * (0.96 + this.rng() * 0.08)
      }
    }
  }

  private placeCricket(c: NearCricket, f: EngineFrame, now: number, dist: number): void {
    const angle = this.rng() * Math.PI * 2
    c.x = f.camX + Math.cos(angle) * dist
    c.z = f.camZ + Math.sin(angle) * dist
    const kind = Math.floor(this.rng() * this.chirps.length)
    c.buffer = this.chirps[kind] ?? null
    c.rate = kind === 2 ? 1.6 + this.rng() * 0.8 : 1.7 + this.rng() * 1.5
    c.nextAt = now + MIN_LEAD + this.rng() / c.rate
    c.level = Math.min(c.level, 0.05)
  }

  // ------------------------------------------------------------------ rustle bursts & steps
  private updateBursts(now: number, dt: number, f: EngineFrame, m: MixTargets): void {
    if (!this.rustleBuffer || this.bursts >= MAX_BURSTS || !this.worldMix.spawn) return
    const chance = Math.max(0, f.windGust - 0.25) * 1.6 * dt * (m.rustle > 0 ? 1 : 0)
    if (this.rng() >= chance) return
    const dur = 0.6 + this.rng() * 1.1
    this.oneShot(this.rustleBuffer, now + MIN_LEAD, dur, {
      rate: 0.9 + this.rng() * 0.3,
      freq: 2200 + this.rng() * 2600,
      q: 0.7,
      pan: this.rng() * 1.6 - 0.8,
      gain: LEVEL.burst * (0.5 + 0.8 * f.windGust) * (m.rustle / Math.max(0.2, m.rustle + 0.2)) * 1.6,
      attack: 0.38,
      onEnd: () => this.bursts--,
    })
    this.bursts++
  }

  private updateSteps(now: number, dt: number, f: EngineFrame, m: MixTargets): void {
    if (!this.rustleBuffer) return
    if (m.steps < 0.02 || !this.worldMix.spawn) {
      this.stepDistance = 0
      return
    }
    this.stepDistance += f.speed * dt
    const stride = f.speed > 3.4 ? 1.65 : 0.88
    if (this.stepDistance < stride) return
    this.stepDistance -= stride
    if (this.steps >= MAX_STEPS) return
    this.stepSide = -this.stepSide
    this.oneShot(this.rustleBuffer, now + MIN_LEAD, 0.2 + this.rng() * 0.08, {
      rate: 0.72 + this.rng() * 0.16,
      freq: 1500 + this.rng() * 900,
      q: 0.8,
      pan: this.stepSide * 0.12,
      gain: LEVEL.step * m.steps,
      attack: 0.22,
      onEnd: () => this.steps--,
    })
    this.steps++
  }

  private oneShot(
    buffer: AudioBuffer,
    at: number,
    dur: number,
    o: { rate: number; freq: number; q: number; pan: number; gain: number; attack: number; onEnd: () => void },
  ): void {
    const ctx = this.ctx
    this.noteSlack(at)
    const src = ctx.createBufferSource()
    src.buffer = buffer
    src.playbackRate.value = o.rate
    const bp = ctx.createBiquadFilter()
    bp.type = 'bandpass'
    bp.frequency.value = o.freq
    bp.Q.value = o.q
    const pan = ctx.createStereoPanner()
    pan.pan.value = o.pan
    const g = ctx.createGain()
    g.gain.value = 0
    const curve = new Float32Array(24)
    for (let i = 0; i < curve.length; i++) {
      const x = i / (curve.length - 1)
      curve[i] = o.gain * (x < o.attack ? Math.sin((x / o.attack) * (Math.PI / 2)) : Math.cos(((x - o.attack) / (1 - o.attack)) * (Math.PI / 2)) ** 1.5)
    }
    curve[curve.length - 1] = 0
    g.gain.setValueCurveAtTime(curve, at, dur)
    src.connect(bp).connect(g).connect(pan).connect(this.fxBus)
    const offset = this.rng() * Math.max(0, buffer.duration - dur * o.rate - 0.05)
    src.start(at, offset)
    src.stop(at + dur + 0.02)
    src.onended = () => {
      src.disconnect()
      bp.disconnect()
      g.disconnect()
      pan.disconnect()
      o.onEnd()
    }
  }
}
