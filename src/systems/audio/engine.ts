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
} from './birds'

/**
 * The soundscape engine: a fully synthesized Web Audio graph.
 *
 *   wind (brown-noise loop → low body + band-passed "air", panned by wind direction)
 *   rustle (grain texture loop + gust bursts + footstep swishes in the grass)
 *   birds (individual singers placed in the world, oscillator notes with curves)
 *   insects (evening shimmer loop) · crickets (distant chorus loop + near individuals)
 *   night pad (three soft partials + low air) · owl (rare, distant)
 *        └─ every voice → master (+ sends → generated convolution reverb) → limiter → out
 *
 * Continuous layers glide with setTargetAtTime; event layers are scheduled ahead on
 * the audio clock with capped voice counts. `update()` runs ~20 times per second.
 */
export interface EngineFrame {
  phases: PhaseWeights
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
}

const LEVEL = {
  windBody: 0.2,
  windAir: 0.36,
  rustle: 0.25,
  insects: 0.08,
  chorus: 0.085,
  pad: 0.014,
  air: 0.028,
  bird: 0.6,
  cricket: 0.12,
  owl: 0.5,
  burst: 0.22,
  step: 0.22,
} as const

/** Output make-up gain (+4 dB) in front of the limiter, so the default volume is comfortable. */
const MAKEUP = 1.6

const MAX_SINGERS = 3
const MAX_CRICKETS = 5
const MAX_BURSTS = 3
const MAX_STEPS = 2

interface Smooth {
  param: AudioParam
  last: number
}

/** Read-only engine snapshot (QA / debugging). Gains are the live AudioParam values. */
export interface AudioStatus {
  state: AudioContextState
  active: boolean
  master: number
  layers: Record<'windBody' | 'windAir' | 'rustle' | 'insects' | 'chorus' | 'pad' | 'air', number>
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

export class SoundscapeEngine {
  readonly ctx: AudioContext
  private readonly rng: Rng
  private readonly master: GainNode
  private readonly limiter: DynamicsCompressorNode
  private readonly reverbIn: GainNode
  private readonly reverb: ConvolverNode
  private readonly birdsBus: GainNode
  private readonly fxBus: GainNode
  private readonly sources: AudioScheduledSourceNode[] = []
  private readonly mix: MixTargets = createMixTargets()
  private readonly mixInput: MixInput = {
    phases: { dawn: 0, morning: 0, afternoon: 0, golden: 0, sunset: 0, twilight: 0, night: 0 },
    windStrength: 0, windGust: 0, windWave: 0, speed: 0, onFoot: 0, altitude: 1.5,
  }
  private readonly spatial = createSpatial()
  private readonly smooth = new Map<string, Smooth>()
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
  private padVoices: GainNode[] = []
  private pinkBuffer: AudioBuffer | null = null
  private rustleBuffer: AudioBuffer | null = null
  private chirps: AudioBuffer[] = []

  // event voices
  private readonly channels: BirdChannel[] = []
  private readonly singers: ActiveSinger[] = []
  private readonly crickets: NearCricket[] = []
  private nextSpawnAt = 0
  private bursts = 0
  private steps = 0
  private stepDistance = 0
  private stepSide = 1
  private lastUpdate = 0
  private lastPadDrift = 0
  private volume = 0.7
  private active = false
  private suspendTimer = 0
  private stageTimer = 0
  private disposed = false

  constructor(ctx: AudioContext, seed = 20250) {
    this.ctx = ctx
    this.rng = mulberry32(seed)
    this.master = ctx.createGain()
    this.master.gain.value = 0
    this.limiter = ctx.createDynamicsCompressor()
    this.limiter.threshold.value = -12
    this.limiter.knee.value = 10
    this.limiter.ratio.value = 6
    this.limiter.attack.value = 0.008
    this.limiter.release.value = 0.3
    this.master.connect(this.limiter).connect(ctx.destination)

    this.reverbIn = ctx.createGain()
    this.reverb = ctx.createConvolver()
    const reverbOut = ctx.createGain()
    reverbOut.gain.value = 0.75
    this.reverbIn.connect(this.reverb).connect(reverbOut).connect(this.master)

    this.birdsBus = this.bus(1)
    this.fxBus = this.bus(1)

    this.waves = [
      ctx.createPeriodicWave(new Float32Array([0, 0]), new Float32Array([0, 1])),
      ctx.createPeriodicWave(new Float32Array([0, 0, 0, 0]), new Float32Array([0, 1, 0.12, 0.04])),
      ctx.createPeriodicWave(new Float32Array([0, 0, 0, 0, 0]), new Float32Array([0, 1, 0.3, 0.14, 0.06])),
    ]
    for (let i = 0; i < MAX_SINGERS + 1; i++) this.channels.push(this.createChannel())

    this.buildWind()
    this.scheduleStages()
  }

  // ------------------------------------------------------------------ public API
  setVolume(volume: number): void {
    this.volume = volume
    if (this.active) this.master.gain.setTargetAtTime(volumeToGain(volume) * MAKEUP, this.ctx.currentTime, 0.15)
  }

  /** Fades in (and resumes) or fades out (then suspends to save CPU). */
  setActive(active: boolean): void {
    if (this.disposed) return
    this.active = active
    const now = this.ctx.currentTime
    window.clearTimeout(this.suspendTimer)
    this.master.gain.cancelScheduledValues(now)
    this.master.gain.setValueAtTime(this.master.gain.value, now)
    if (active) {
      if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {})
      this.master.gain.setTargetAtTime(volumeToGain(this.volume) * MAKEUP, now, 0.9)
    } else {
      this.master.gain.setTargetAtTime(0, now, 0.22)
      this.suspendTimer = window.setTimeout(() => {
        if (!this.active && !this.disposed && this.ctx.state === 'running') this.ctx.suspend().catch(() => {})
      }, 1400)
    }
  }

  get isActive(): boolean {
    return this.active
  }

  /** Voice counts for debugging (window.__gardenAudio in development). */
  debug(): { singers: string[]; crickets: number; bursts: number; steps: number; state: AudioContextState } {
    return {
      singers: this.singers.map((s) => s.singer.species),
      crickets: this.crickets.filter((c) => c.wanted).length,
      bursts: this.bursts,
      steps: this.steps,
      state: this.ctx.state,
    }
  }

  /** Read-only snapshot of the context and the continuous layer gains (QA, window.__gardenAudio). */
  status(): AudioStatus {
    const v = (g: GainNode | null) => (g ? g.gain.value : 0)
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
      },
    }
  }

  dispose(): void {
    this.disposed = true
    window.clearTimeout(this.suspendTimer)
    window.clearTimeout(this.stageTimer)
    for (const s of this.sources) {
      try {
        s.stop()
      } catch {
        // already stopped
      }
      s.disconnect()
    }
    this.master.disconnect()
  }

  /** Called ~20 Hz with the current world state. */
  update(f: EngineFrame): void {
    if (this.disposed || this.ctx.state !== 'running') return
    const now = this.ctx.currentTime
    const dt = this.lastUpdate > 0 ? Math.min(0.5, now - this.lastUpdate) : 0.05
    this.lastUpdate = now

    const mi = this.mixInput
    mi.phases = f.phases
    mi.windStrength = f.windStrength
    mi.windGust = f.windGust
    mi.windWave = f.windWave
    mi.speed = f.speed
    mi.onFoot = f.onFoot
    mi.altitude = f.altitude
    const m = computeMix(mi, this.mix)

    // --- continuous layers --------------------------------------------------------
    const flutter = 0.86 + 0.14 * noise2(now * 0.37, 1.3)
    const swirl = noise2(now * 0.11, 7.7)
    this.glide('windBody', this.windBodyGain?.gain, m.windBody * LEVEL.windBody * flutter, 0.6)
    this.glide('windAir', this.windAirGain?.gain, m.windAir * LEVEL.windAir * (0.8 + 0.2 * flutter), 0.45)
    this.glide('windAirF', this.windAirFilter?.frequency, m.windAirFreq * (1 + 0.12 * swirl), 0.5)
    // wind coming from the listener's left is louder on the left
    const fromX = -f.windDirX
    const fromZ = -f.windDirZ
    const side = fromX * Math.cos(f.camYaw) - fromZ * Math.sin(f.camYaw)
    this.glide('windPan', this.windPan?.pan, side * 0.35, 0.8)
    this.glide('rustle', this.rustleGain?.gain, m.rustle * LEVEL.rustle, 0.35)
    this.glide('insects', this.insectsGain?.gain, m.insects * LEVEL.insects, 2.5)
    this.glide('chorus', this.chorusGain?.gain, m.crickets * LEVEL.chorus, 2.5)
    this.glide('pad', this.padGain?.gain, m.nightPad * LEVEL.pad, 3)
    this.glide('air', this.airGain?.gain, m.nightPad * LEVEL.air, 3)
    if (now - this.lastPadDrift > 5 && this.padVoices.length) {
      this.lastPadDrift = now
      for (const v of this.padVoices) v.gain.setTargetAtTime(0.45 + 0.55 * this.rng(), now, 3.5)
    }

    // --- events ---------------------------------------------------------------------
    this.updateBirds(now, dt, f, m)
    this.updateCrickets(now, dt, f, m)
    this.updateBursts(now, dt, f, m)
    this.updateSteps(now, dt, f, m)
  }

  // ------------------------------------------------------------------ graph helpers
  private bus(gain: number): GainNode {
    const g = this.ctx.createGain()
    g.gain.value = gain
    g.connect(this.master)
    return g
  }

  private send(from: AudioNode, amount: number): GainNode {
    const g = this.ctx.createGain()
    g.gain.value = amount
    from.connect(g).connect(this.reverbIn)
    return g
  }

  private glide(key: string, param: AudioParam | undefined, value: number, tc: number): void {
    if (!param) return
    let s = this.smooth.get(key)
    if (!s || s.param !== param) {
      s = { param, last: Number.NaN }
      this.smooth.set(key, s)
    }
    if (Math.abs(value - s.last) < Math.max(1e-5, Math.abs(s.last) * 0.004)) return
    s.last = value
    param.setTargetAtTime(value, this.ctx.currentTime, tc)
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
    panner.connect(wet).connect(this.reverbIn)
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
    src.connect(body).connect(this.windBodyGain).connect(this.master)

    this.windAirFilter = this.ctx.createBiquadFilter()
    this.windAirFilter.type = 'bandpass'
    this.windAirFilter.frequency.value = 600
    this.windAirFilter.Q.value = 0.75
    this.windAirGain = this.ctx.createGain()
    this.windAirGain.gain.value = 0
    this.windPan = this.ctx.createStereoPanner()
    src.connect(this.windAirFilter).connect(this.windAirGain).connect(this.windPan).connect(this.master)
    this.send(this.windPan, 0.08)

    // low nocturnal air
    const air = this.ctx.createBiquadFilter()
    air.type = 'lowpass'
    air.frequency.value = 170
    this.airGain = this.ctx.createGain()
    this.airGain.gain.value = 0
    src.connect(air).connect(this.airGain).connect(this.master)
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
    src.connect(bp).connect(this.rustleGain).connect(this.master)
    this.pinkBuffer = this.buffer([seamlessLoop(Math.floor(sr * 3), Math.floor(sr * 0.2), (b) => pinkNoise(b, this.rng))])
  }

  private buildPad(): void {
    const filter = this.ctx.createBiquadFilter()
    filter.type = 'lowpass'
    filter.frequency.value = 420
    filter.Q.value = 0.3
    this.padGain = this.ctx.createGain()
    this.padGain.gain.value = 0
    filter.connect(this.padGain).connect(this.master)
    this.send(this.padGain, 0.6)
    // an open, peaceful G–D–A voicing, each partial breathing on its own
    for (const [freq, type] of [
      [98.0, 'sine'],
      [146.83, 'sine'],
      [220.0, 'triangle'],
    ] as const) {
      const osc = this.ctx.createOscillator()
      osc.type = type
      osc.frequency.value = freq
      osc.detune.value = (this.rng() - 0.5) * 8
      const g = this.ctx.createGain()
      g.gain.value = 0.6
      osc.connect(g).connect(filter)
      osc.start()
      this.sources.push(osc)
      this.padVoices.push(g)
    }
  }

  private buildCrickets(): void {
    const sr = this.ctx.sampleRate
    const [l, r] = cricketChorus(sr, 12, 30, this.rng)
    const src = this.loop(this.buffer([l, r]))
    this.chorusGain = this.ctx.createGain()
    this.chorusGain.gain.value = 0
    src.connect(this.chorusGain).connect(this.master)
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
    src.connect(this.insectsGain).connect(this.master)
    this.send(this.insectsGain, 0.25)
  }

  // ------------------------------------------------------------------ birds & owl
  private acquireChannel(): BirdChannel | null {
    const c = this.channels.find((ch) => !ch.busy)
    if (!c) return null
    c.busy = true
    return c
  }

  private updateBirds(now: number, dt: number, f: EngineFrame, m: MixTargets): void {
    // owls: rare, distant, at night
    if (m.owl > 0.2 && !this.singers.some((s) => s.isOwl) && this.rng() < (m.owl * dt) / 75) {
      this.spawnSinger(now, f, 'owl')
    }
    const target = Math.round(m.birds * MAX_SINGERS)
    const weights = speciesWeights(m.birdsEvening, f.phases.dawn)
    const day = this.singers.filter((s) => !s.isOwl)
    if (day.length < target && now >= this.nextSpawnAt) {
      this.spawnSinger(now, f, pickSpecies(weights, this.rng))
      this.nextSpawnAt = now + (2 + this.rng() * 6) / Math.max(0.2, m.birds)
    }
    // singers that no longer fit the hour finish their song and fly off
    const fit = (s: ActiveSinger) => (weights[s.singer.species] ?? 0) * m.birds
    day.sort((a, b) => fit(a) - fit(b))
    let excess = day.length - target
    for (const s of day) {
      if (excess > 0 || fit(s) < 0.015) {
        s.singer.songsLeft = 0
        excess--
      }
    }
    for (const s of this.singers) if (s.isOwl && m.owl < 0.1) s.singer.songsLeft = 0

    for (let i = this.singers.length - 1; i >= 0; i--) {
      const s = this.singers[i]
      if (now < s.songEndsAt) continue
      if (s.singer.songsLeft <= 0) {
        s.channel.busy = false
        this.singers.splice(i, 1)
        continue
      }
      if (now >= s.nextSongAt - 0.15) this.sing(s, Math.max(now + 0.05, s.nextSongAt), f)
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
  private updateCrickets(now: number, dt: number, f: EngineFrame, m: MixTargets): void {
    if (!this.crickets.length) return
    const want = Math.round(m.cricketsNear * MAX_CRICKETS)
    this.crickets.forEach((c, i) => {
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
      this.glide(`cg${i}`, c.gain.gain, LEVEL.cricket * sp.gain * c.level * shy, 0.25)
      this.glide(`cp${i}`, c.panner.pan, sp.pan, 0.2)
      this.glide(`cf${i}`, c.filter.frequency, Math.min(14000, sp.cutoff * 1.4), 0.3)
      this.glide(`cw${i}`, c.wet.gain, 0.08 + sp.wet * 0.4, 0.4)
      if (!c.buffer || c.level < 0.01) return
      while (c.nextAt < now + 0.25) {
        if (c.nextAt >= now) {
          const src = this.ctx.createBufferSource()
          src.buffer = c.buffer
          src.playbackRate.value = 0.985 + this.rng() * 0.03
          src.connect(c.gain)
          src.start(c.nextAt)
          src.onended = () => src.disconnect()
        }
        c.nextAt = Math.max(c.nextAt, now) + (1 / c.rate) * (0.96 + this.rng() * 0.08)
      }
    })
  }

  private placeCricket(c: NearCricket, f: EngineFrame, now: number, dist: number): void {
    const angle = this.rng() * Math.PI * 2
    c.x = f.camX + Math.cos(angle) * dist
    c.z = f.camZ + Math.sin(angle) * dist
    const kind = Math.floor(this.rng() * this.chirps.length)
    c.buffer = this.chirps[kind] ?? null
    c.rate = kind === 2 ? 1.6 + this.rng() * 0.8 : 1.7 + this.rng() * 1.5
    c.nextAt = now + this.rng() / c.rate
    c.level = Math.min(c.level, 0.05)
  }

  // ------------------------------------------------------------------ rustle bursts & steps
  private updateBursts(now: number, dt: number, f: EngineFrame, m: MixTargets): void {
    if (!this.rustleBuffer || this.bursts >= MAX_BURSTS) return
    const chance = Math.max(0, f.windGust - 0.25) * 1.6 * dt * (m.rustle > 0 ? 1 : 0)
    if (this.rng() >= chance) return
    const dur = 0.6 + this.rng() * 1.1
    this.oneShot(this.rustleBuffer, now + 0.02, dur, {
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
    if (m.steps < 0.02) {
      this.stepDistance = 0
      return
    }
    this.stepDistance += f.speed * dt
    const stride = f.speed > 3.4 ? 1.65 : 0.88
    if (this.stepDistance < stride) return
    this.stepDistance -= stride
    if (this.steps >= MAX_STEPS) return
    this.stepSide = -this.stepSide
    this.oneShot(this.rustleBuffer, now + 0.01, 0.2 + this.rng() * 0.08, {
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
