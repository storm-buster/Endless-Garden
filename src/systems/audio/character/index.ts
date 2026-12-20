import type { SoundscapeEngine } from '../engine'
import type { CharacterEvent } from '../../character/characterState'

/**
 * Character sounds (synthesized, subtle): footsteps through grass synced to the
 * animator's 'step' events, fabric swishes (turns, speed changes, jumps, landings), the
 * sword (draw / sheathe / socket clicks, a faint jingle while running), delicate magic on
 * character switches, a soft landing, the occasional pendant chime. Inverted World
 * (worldState.blend crossfade): deeper steps, dark metallic resonance, heavy fabric, low
 * sword resonance, sparse faint whispers and shadow whooshes.
 *
 * Routing: a single bus into the engine's master stage (engine.tapNodes().pre: volume,
 * mute fades and the soft clipper apply; the music buses are never touched). Runs only
 * while the engine is active and the context is running (the Soundscape lifecycle).
 * Voices: a fixed pool of filter -> gain -> pan chains built once; each sound only
 * creates its one-shot source node (released on `ended`). One shared noise buffer.
 *
 * Levels (bus-referenced): master = volumeToGain(v) * 2.49, then the clipper's 0.5
 * pre-gain, i.e. x0.54 at the default volume 0.7: the strongest footstep / landing peaks
 * at ~0.12 on this bus = about -24 dBFS out; most sounds sit 6-20 dB lower.
 */
const VOICES = 20
const LEAD = 0.012

interface Voice {
  filter: BiquadFilterNode
  gain: GainNode
  pan: StereoPannerNode
  until: number
}

export interface CharacterAudioFrame {
  speed: number
  headingVelocity: number
  grounded: boolean
  visible: boolean
  /** Inverted World blend 0..1 */
  blend: number
  cameraDistance: number
}

const GARDEN_SHIMMER = [1318.5, 1661.2, 1975.5, 2217.5, 2637.0, 3322.4]
const INVERTED_SHIMMER = [987.8, 932.3, 659.3, 622.3, 493.9, 466.2]
const PENDANT = [2093.0, 2349.3, 2637.0, 3136.0, 3520.0]
const PENDANT_INV = [1046.5, 1108.7, 739.99, 830.6]
const JINGLE = [4186.0, 5274.0, 6271.9, 7040.0, 5919.9]

function rr(a: number, b: number): number {
  return a + Math.random() * (b - a)
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function pick(list: number[]): number {
  return list[Math.floor(Math.random() * list.length) % list.length]
}

export class CharacterAudio {
  private engine: SoundscapeEngine | null = null
  private ctx: AudioContext | null = null
  private bus: GainNode | null = null
  private noiseBuf: AudioBuffer | null = null
  private readonly voices: Voice[] = []
  private readonly live: AudioScheduledSourceNode[] = []
  private blend = 0
  private level = 1
  private speedS = 0
  private swishCool = 0
  private pendantT = rr(8, 20)
  private whisperT = rr(10, 24)
  private whooshT = 1.5

  /** Builds the bus and voice pool on the engine's context (idempotent). */
  attach(engine: SoundscapeEngine): void {
    if (this.engine === engine) return
    this.detach()
    const ctx = engine.ctx
    try {
      const bus = ctx.createGain()
      bus.gain.value = 1
      bus.connect(engine.tapNodes().pre)
      const len = Math.floor(ctx.sampleRate * 2)
      const buf = ctx.createBuffer(1, len, ctx.sampleRate)
      const d = buf.getChannelData(0)
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1
      for (let i = 0; i < VOICES; i++) {
        const filter = ctx.createBiquadFilter()
        const gain = ctx.createGain()
        gain.gain.value = 0
        const pan = ctx.createStereoPanner()
        filter.connect(gain).connect(pan).connect(bus)
        this.voices.push({ filter, gain, pan, until: 0 })
      }
      this.bus = bus
      this.noiseBuf = buf
      this.ctx = ctx
      this.engine = engine
    } catch {
      this.detach() // a broken Web Audio implementation must never take the page down
    }
  }

  /** Stops every sound and releases the graph. */
  detach(): void {
    for (const s of this.live) {
      try {
        s.stop()
      } catch {
        // already stopped
      }
      s.disconnect()
    }
    this.live.length = 0
    for (const v of this.voices) {
      v.filter.disconnect()
      v.gain.disconnect()
      v.pan.disconnect()
    }
    this.voices.length = 0
    this.bus?.disconnect()
    this.bus = null
    this.noiseBuf = null
    this.ctx = null
    this.engine = null
  }

  /** true while sounds may be scheduled (audio enabled, engine faded in, context running) */
  get ready(): boolean {
    return !!this.engine && !!this.ctx && this.engine.isActive && this.ctx.state === 'running'
  }

  /** debug: voices in use / sounds alive */
  stats(): { voices: number; live: number; ready: boolean } {
    const now = this.ctx?.currentTime ?? 0
    return { voices: this.voices.filter((v) => v.until > now).length, live: this.live.length, ready: this.ready }
  }

  // ------------------------------------------------------------------ per frame
  frame(dt: number, f: CharacterAudioFrame): void {
    this.blend = f.blend
    this.level = Math.min(1, Math.max(0.25, 3.4 / Math.max(f.cameraDistance, 1.5)))
    const prev = this.speedS
    this.speedS += (f.speed - this.speedS) * Math.min(1, dt * 10)
    const accel = dt > 0 ? (this.speedS - prev) / dt : 0
    if (!this.ready || !f.visible) return
    const now = this.ctx!.currentTime + LEAD
    const b = this.blend
    // fabric: turns and speed changes
    this.swishCool -= dt
    const turn = Math.abs(f.headingVelocity)
    if (this.swishCool <= 0 && f.grounded && ((turn > 2.6 && f.speed > 0.6) || Math.abs(accel) > 4.5)) {
      this.swishCool = 0.5
      this.fabric(now, Math.min(1, 0.35 + Math.abs(accel) / 14 + turn / 10))
    }
    // the pendant, now and then
    this.pendantT -= dt
    if (this.pendantT <= 0) {
      this.pendantT = rr(14, 32)
      this.pendant(now)
    }
    if (b > 0.5) {
      // faint supernatural whispers (sparse)
      this.whisperT -= dt
      if (this.whisperT <= 0) {
        this.whisperT = rr(18, 42)
        this.whisper(now, b)
      }
      // shadow whooshes while running
      this.whooshT -= dt
      if (f.speed > 3 && this.whooshT <= 0) {
        this.whooshT = rr(1.4, 2.8)
        this.whoosh(now, b * Math.min(1, f.speed / 6))
      }
    }
  }

  // ------------------------------------------------------------------ events
  onEvent(e: CharacterEvent, speed: number, swordInHand: boolean): void {
    if (!this.ready) return
    const t = this.ctx!.currentTime + LEAD
    const b = this.blend
    switch (e.type) {
      case 'step':
        this.step(t, Math.min(1.25, Math.max(0.2, e.strength)) * this.level, e.foot, speed, swordInHand)
        break
      case 'scuff':
        this.crunch(t, 0.35 * this.level, e.foot === 0 ? -0.1 : 0.1, 0.6)
        break
      case 'jump':
        this.crunch(t, 0.55 * this.level, 0, 0.8)
        this.fabric(t + 0.02, 0.75)
        break
      case 'land':
        this.land(t, Math.min(1, Math.max(0.25, e.strength)) * this.level)
        break
      case 'swordDraw':
        this.sword(t, true)
        break
      case 'swordSheathe':
        this.sword(t, false)
        break
      case 'swordSocket':
        this.socket(t)
        break
      case 'switchStart':
        this.shimmer(t, b)
        if (b > 0.3) this.whisper(t + 0.3, b * 0.8)
        break
      case 'switchSwap':
        this.swapWhoosh(t, b)
        break
      case 'switchEnd':
        this.chime(t, b, 0.9)
        break
      default:
        break
    }
  }

  // ------------------------------------------------------------------ sounds
  private step(t: number, s: number, foot: 0 | 1, speed: number, sword: boolean): void {
    const b = this.blend
    const pan = foot === 0 ? -0.12 : 0.12
    this.crunch(t, s, pan, 1)
    // body weight: a short soft thump (deeper and heavier in the Inverted World)
    this.tone(t, 'sine', mix(108, 72, b), mix(60, 38, b), mix(0.045, 0.07, b) * s, 0.003, mix(0.045, 0.075, b), 0.5, pan * 0.5)
    // Inverted World: dark metallic resonance of the armour on some steps
    if (b > 0.05 && Math.random() < 0.4) {
      const f = rr(140, 185)
      this.tone(t + 0.008, 'triangle', f, f * 0.99, 0.009 * b * s, 0.004, 0.32, 1.9, pan)
      this.tone(t + 0.008, 'sine', f * 2.76, f * 2.74, 0.005 * b * s, 0.003, 0.2, 1.3, -pan)
    }
    // the sword jingles faintly while running
    if (speed > 3 && Math.random() < 0.7) this.jingle(t + 0.03, s * (sword ? 1 : 0.7))
  }

  private crunch(t: number, s: number, pan: number, k: number): void {
    const b = this.blend
    const f = mix(3400, 1500, b) * rr(0.85, 1.15)
    this.noise(t, 'bandpass', f, f * 0.75, mix(1.1, 0.8, b), 0.15 * s * k * mix(1, 1.15, b), 0.004, mix(0.042, 0.065, b), 0.36, pan, rr(0.85, 1.15))
    // blades brushing past: a little airy tail
    this.noise(t + 0.012, 'highpass', mix(5200, 2600, b), mix(5200, 2600, b), 0.7, 0.03 * s * k * (1 - 0.5 * b), 0.02, 0.06, 0.4, pan, 1)
  }

  private fabric(t: number, k: number): void {
    const b = this.blend
    const dur = mix(0.28, 0.5, b) * rr(0.9, 1.2)
    const lvl = k * this.level
    this.noise(t, 'bandpass', mix(800, 320, b), mix(2100, 850, b), mix(1.3, 0.9, b), mix(0.075, 0.1, b) * lvl, dur * 0.4, dur * 0.25, dur * 2.4, rr(-0.2, 0.2), 1)
  }

  private land(t: number, s: number): void {
    const b = this.blend
    this.tone(t, 'sine', mix(85, 60, b), mix(44, 30, b), 0.06 * s, 0.004, mix(0.07, 0.1, b), 0.7, 0)
    this.noise(t, 'lowpass', mix(450, 300, b), mix(450, 300, b), 0.5, 0.15 * s, 0.005, 0.07, 0.5, 0, 1)
    this.crunch(t + 0.006, s * 0.75, 0, 1)
    this.fabric(t + 0.03, Math.min(1, 0.5 + s * 0.5))
    if (b > 0.05) {
      const f = rr(110, 140)
      this.tone(t + 0.01, 'triangle', f, f, 0.012 * b * s, 0.005, 0.45, 2.4, 0)
    }
  }

  private jingle(t: number, s: number): void {
    const b = this.blend
    if (b < 0.97) {
      const g = (1 - b) * s
      this.tone(t, 'sine', pick(JINGLE), 0, 0.006 * g, 0.002, 0.05, 0.35, rr(-0.3, 0.3))
      this.tone(t + rr(0.01, 0.04), 'sine', pick(JINGLE) * 1.5, 0, 0.004 * g, 0.002, 0.04, 0.3, rr(-0.3, 0.3))
    }
    if (b > 0.03) {
      const f = rr(480, 560)
      this.tone(t, 'triangle', f, 0, 0.007 * b * s, 0.003, 0.12, 0.8, rr(-0.2, 0.2))
      this.tone(t + 0.02, 'sine', f * 2.31, 0, 0.004 * b * s, 0.003, 0.09, 0.6, rr(-0.2, 0.2))
    }
  }

  private sword(t: number, draw: boolean): void {
    const b = this.blend
    const g = 1 - b
    if (g > 0.03) {
      // light metallic "shing": a bright noise sweep and a few ringing partials
      this.noise(t, 'bandpass', draw ? 2500 : 7500, draw ? 7500 : 2500, 3, (draw ? 0.05 : 0.04) * g, 0.08, 0.08, 0.55, 0.15, 1)
      const p = draw ? 0.008 : 0.005
      for (const f of [2349.3, 3729.3, 5587.7]) this.tone(t + 0.12, 'sine', f * rr(0.995, 1.005), 0, p * g, 0.004, 0.22, 1.3, rr(-0.2, 0.3))
    }
    if (b > 0.03) {
      // low sword resonance
      this.noise(t, 'bandpass', draw ? 500 : 1500, draw ? 1600 : 450, 2, 0.06 * b, 0.1, 0.12, 0.8, 0.1, 1)
      const f0 = draw ? 87 : 73
      this.tone(t + 0.1, 'triangle', f0, f0 * 0.98, 0.022 * b, 0.02, 0.55, 3, 0)
      this.tone(t + 0.1, 'sine', f0 * 2.41, f0 * 2.39, 0.01 * b, 0.02, 0.45, 2.6, -0.15)
      this.tone(t + 0.1, 'sine', f0 * 3.93, f0 * 3.9, 0.007 * b, 0.02, 0.35, 2.2, 0.15)
    }
  }

  private socket(t: number): void {
    const b = this.blend
    this.noise(t, 'highpass', 4500, 4500, 0.7, 0.07 * (1 - 0.5 * b), 0.001, 0.006, 0.06, 0.15, 1)
    if (b < 0.97) this.tone(t, 'sine', 1250, 0, 0.008 * (1 - b), 0.001, 0.03, 0.25, 0.15)
    if (b > 0.03) this.tone(t, 'triangle', 260, 255, 0.012 * b, 0.002, 0.25, 1.6, 0.1)
  }

  private shimmer(t: number, b: number): void {
    const sets: [number[], number][] = [
      [GARDEN_SHIMMER, 1 - b],
      [INVERTED_SHIMMER, b],
    ]
    for (const [notes, w] of sets) {
      if (w < 0.03) continue
      for (let i = 0; i < notes.length; i++) {
        const tt = t + i * 0.085 + rr(0, 0.02)
        const pan = -0.4 + i * 0.16
        this.tone(tt, notes === GARDEN_SHIMMER ? 'sine' : 'triangle', notes[i], 0, 0.011 * w, 0.012, 0.32, 1.9, pan)
        this.tone(tt, 'sine', notes[i] * (notes === GARDEN_SHIMMER ? 2 : 1.414), 0, 0.004 * w, 0.01, 0.18, 1.2, -pan)
      }
    }
  }

  private swapWhoosh(t: number, b: number): void {
    this.noise(t, 'bandpass', mix(400, 220, b), mix(2400, 1100, b), 1.4, 0.06, 0.3, 0.18, 1.2, 0, 1)
    this.tone(t + 0.05, 'sine', mix(196, 98, b), 0, 0.02, 0.25, 0.4, 2.4, 0)
  }

  private chime(t: number, b: number, k: number): void {
    if (b < 0.97) {
      const f = pick(PENDANT)
      this.tone(t, 'sine', f, 0, 0.01 * (1 - b) * k, 0.004, 0.5, 2.8, rr(-0.2, 0.2))
      this.tone(t, 'sine', f * 2.76, 0, 0.003 * (1 - b) * k, 0.003, 0.25, 1.6, rr(-0.2, 0.2))
    }
    if (b > 0.03) {
      const f = pick(PENDANT_INV)
      this.tone(t, 'triangle', f, 0, 0.008 * b * k, 0.006, 0.6, 3.2, rr(-0.2, 0.2))
      this.tone(t, 'sine', f * 1.012, 0, 0.005 * b * k, 0.006, 0.6, 3.2, rr(-0.2, 0.2))
    }
  }

  private pendant(t: number): void {
    this.chime(t, this.blend, this.level)
  }

  private whisper(t: number, w: number): void {
    // breathy noise through narrow formants, a few uneven "syllables", panned aside
    const pan = rr(-0.8, 0.8)
    const syl = 3 + Math.floor(Math.random() * 3)
    const formants = [rr(550, 800), rr(1000, 1400), rr(2300, 2900)]
    const peaks = [0.07, 0.05, 0.035]
    for (let k = 0; k < 3; k++) {
      const v = this.noise(t, 'bandpass', formants[k], formants[k] * rr(0.9, 1.1), 8, 0, 0, 0.1, 0.25 * syl + 0.6, pan, 1)
      if (!v) continue
      const g = v.gain.gain
      g.cancelScheduledValues(t)
      g.setValueAtTime(0, t)
      let tt = t
      const peak = peaks[k] * w * this.level
      for (let s = 0; s < syl; s++) {
        const len = rr(0.12, 0.24)
        g.linearRampToValueAtTime(peak * rr(0.55, 1), tt + len * 0.4)
        g.linearRampToValueAtTime(peak * 0.08, tt + len)
        tt += len + rr(0.02, 0.06)
      }
      g.linearRampToValueAtTime(0, tt + 0.08)
    }
  }

  private whoosh(t: number, w: number): void {
    const v = this.noise(t, 'bandpass', 250, 250, 1.2, 0.1 * w * this.level, 0.25, 0.15, 0.9, -0.5, 1)
    if (!v) return
    const f = v.filter.frequency
    f.exponentialRampToValueAtTime(1100, t + 0.3)
    f.exponentialRampToValueAtTime(300, t + 0.8)
    v.pan.pan.linearRampToValueAtTime(0.5, t + 0.7)
  }

  // ------------------------------------------------------------------ voices
  private voice(t: number, dur: number): Voice | null {
    if (this.voices.length === 0) return null
    let best = this.voices[0]
    for (const v of this.voices) {
      if (v.until <= t) {
        best = v
        break
      }
      if (v.until < best.until) best = v
    }
    best.until = t + dur
    return best
  }

  private envelope(p: AudioParam, t: number, peak: number, attack: number, decay: number): void {
    p.cancelScheduledValues(t)
    p.setValueAtTime(0, t)
    p.linearRampToValueAtTime(peak, t + attack)
    p.setTargetAtTime(0, t + attack, decay)
  }

  private track(src: AudioScheduledSourceNode): void {
    this.live.push(src)
    src.onended = () => {
      src.disconnect()
      const i = this.live.indexOf(src)
      if (i >= 0) this.live.splice(i, 1)
    }
  }

  /** band-limited noise burst; f0 -> f1 sweep over the first 80 % of `dur` */
  private noise(
    t: number,
    type: BiquadFilterType,
    f0: number,
    f1: number,
    q: number,
    peak: number,
    attack: number,
    decay: number,
    dur: number,
    pan: number,
    rate: number,
  ): Voice | null {
    const ctx = this.ctx
    if (!ctx || !this.noiseBuf) return null
    const v = this.voice(t, dur + 0.05)
    if (!v) return null
    const fl = v.filter
    fl.type = type
    fl.frequency.cancelScheduledValues(t)
    fl.frequency.setValueAtTime(f0, t)
    if (f1 > 0 && f1 !== f0) fl.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.8)
    fl.Q.cancelScheduledValues(t)
    fl.Q.setValueAtTime(q, t)
    v.pan.pan.cancelScheduledValues(t)
    v.pan.pan.setValueAtTime(pan, t)
    this.envelope(v.gain.gain, t, peak, attack, decay)
    const src = ctx.createBufferSource()
    src.buffer = this.noiseBuf
    src.playbackRate.value = rate
    src.connect(fl)
    src.start(t, Math.random() * Math.max(0, 1.95 - dur), dur)
    this.track(src)
    return v
  }

  /** oscillator tone; f0 -> f1 glide over the first half of `dur` (f1 = 0: steady) */
  private tone(t: number, type: OscillatorType, f0: number, f1: number, peak: number, attack: number, decay: number, dur: number, pan: number): void {
    const ctx = this.ctx
    if (!ctx) return
    const v = this.voice(t, dur + 0.05)
    if (!v) return
    const fl = v.filter
    fl.type = 'lowpass'
    fl.frequency.cancelScheduledValues(t)
    fl.frequency.setValueAtTime(14000, t)
    fl.Q.cancelScheduledValues(t)
    fl.Q.setValueAtTime(0.5, t)
    v.pan.pan.cancelScheduledValues(t)
    v.pan.pan.setValueAtTime(pan, t)
    this.envelope(v.gain.gain, t, peak, attack, decay)
    const o = ctx.createOscillator()
    o.type = type
    o.frequency.setValueAtTime(f0, t)
    if (f1 > 0 && f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.5)
    o.connect(fl)
    o.start(t)
    o.stop(t + dur)
    this.track(o)
  }
}

/** the single character audio instance (attached by the Soundscape, fed by CharacterInteraction) */
export const characterAudio = new CharacterAudio()
