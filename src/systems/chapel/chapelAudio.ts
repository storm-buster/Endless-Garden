import { gardenStore } from '../../stores/useGardenStore'
import { getAudioContext } from '../audio/context'

/**
 * Chapel sounds on the shared AudioContext: short-lived procedural voices only (door,
 * bell, piano notes, resonance, whispers) through one gain + a small generated reverb.
 */
interface Bus {
  ctx: AudioContext
  dry: GainNode
  wet: GainNode
  noise: AudioBuffer
}

let bus: Bus | null = null

function getBus(): Bus | null {
  const ctx = getAudioContext()
  if (!ctx || ctx.state !== 'running') return null
  const s = gardenStore.getState()
  if (!s.audioEnabled || !s.hasEntered) return null
  if (bus && bus.ctx === ctx) return bus
  const dry = ctx.createGain()
  dry.connect(ctx.destination)
  const wet = ctx.createGain()
  wet.gain.value = 0.45
  const verb = ctx.createConvolver()
  const len = Math.floor(ctx.sampleRate * 2.4)
  const ir = ctx.createBuffer(2, len, ctx.sampleRate)
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c)
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3)
  }
  verb.buffer = ir
  wet.connect(verb)
  verb.connect(dry)
  const noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate)
  const nd = noise.getChannelData(0)
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1
  bus = { ctx, dry, wet, noise }
  return bus
}

function level(): number {
  const v = gardenStore.getState().volume
  return v * v
}

function tone(b: Bus, t: number, freq: number, gain: number, attack: number, decay: number, type: OscillatorType = 'sine', send = 0.6): void {
  if (!(gain > 1e-4) || !(freq > 10)) return
  const o = b.ctx.createOscillator()
  const g = b.ctx.createGain()
  o.type = type
  o.frequency.setValueAtTime(freq, t)
  g.gain.setValueAtTime(0.0001, t)
  g.gain.exponentialRampToValueAtTime(gain, t + attack)
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay)
  o.connect(g)
  g.connect(b.dry)
  if (send > 0) {
    const s = b.ctx.createGain()
    s.gain.value = send
    g.connect(s)
    s.connect(b.wet)
  }
  o.start(t)
  o.stop(t + attack + decay + 0.05)
}

function noiseBurst(b: Bus, t: number, gain: number, dur: number, freq: number, q: number): void {
  if (!(gain > 1e-4)) return
  const src = b.ctx.createBufferSource()
  src.buffer = b.noise
  const f = b.ctx.createBiquadFilter()
  f.type = 'bandpass'
  f.frequency.value = freq
  f.Q.value = q
  const g = b.ctx.createGain()
  g.gain.setValueAtTime(0.0001, t)
  g.gain.exponentialRampToValueAtTime(gain, t + dur * 0.3)
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  src.connect(f)
  f.connect(g)
  g.connect(b.dry)
  g.connect(b.wet)
  src.start(t)
  src.stop(t + dur + 0.05)
}

export function chapelNow(): number {
  return getAudioContext()?.currentTime ?? 0
}

/** creaking wooden door */
export function playDoor(distance: number): void {
  const b = getBus()
  if (!b) return
  const g = level() * 0.12 * Math.max(0, 1 - distance / 40)
  const t = b.ctx.currentTime + 0.02
  noiseBurst(b, t, g, 1.1, 420, 6)
  tone(b, t + 0.1, 95, g * 0.6, 0.05, 0.9, 'sawtooth', 0.3)
  tone(b, t + 1.05, 55, g * 1.2, 0.01, 0.35, 'sine', 0.4)
}

/** the great bell (inharmonic partials); darker and detuned in the Forsaken Chapel */
export function playBell(distance: number, corrupt: number, strength = 1): void {
  const b = getBus()
  if (!b) return
  const near = Math.max(0, 1 - distance / 1500)
  const g = level() * 0.22 * near * near * strength
  if (!(g > 1e-4)) return
  const t = b.ctx.currentTime + 0.02
  const base = 196 * (1 - 0.18 * corrupt)
  const ratios = [0.5, 1, 1.183, 1.506, 2, 2.514, 2.662, 3.011]
  for (let i = 0; i < ratios.length; i++) {
    const detune = 1 + corrupt * 0.012 * Math.sin(i * 2.3)
    tone(b, t, base * ratios[i] * detune, g / (1 + i * 0.6), 0.005, 6 - i * 0.55, 'sine', 0.8)
  }
  noiseBurst(b, t, g * 0.5, 0.12, 1800, 1.5)
}

/** one piano note (midi), gentle; detuned and darker when corrupt */
export function playPianoNote(t: number, midi: number, dur: number, velocity: number, corrupt: number): void {
  const b = getBus()
  if (!b) return
  const detune = corrupt > 0.5 ? Math.pow(2, ((Math.sin(midi * 12.9898) * 0.5) * corrupt) / 12) : 1
  const f = 440 * Math.pow(2, (midi - 69) / 12) * detune
  const g = level() * 0.09 * velocity
  const d = Math.min(4, dur + 1.6)
  tone(b, t, f, g, 0.006, d, 'sine', 0.7)
  tone(b, t, f * 2.001, g * (0.32 - 0.15 * corrupt), 0.004, d * 0.6, 'sine', 0.7)
  tone(b, t, f * 3.003, g * 0.1, 0.003, d * 0.35, 'triangle', 0.7)
}

/** the altar's resonance: a soft celestial chord, or whispers and a dark drone */
export function playResonance(corrupt: number): void {
  const b = getBus()
  if (!b) return
  const g = level() * 0.08
  const t = b.ctx.currentTime + 0.02
  if (corrupt < 0.5) {
    for (const m of [69, 73, 76, 81]) tone(b, t + (m - 69) * 0.03, 440 * Math.pow(2, (m - 69) / 12), g, 0.9, 4.2, 'sine', 0.9)
  } else {
    tone(b, t, 55, g * 1.4, 0.6, 3.5, 'sawtooth', 0.6)
    for (let i = 0; i < 3; i++) noiseBurst(b, t + 0.4 + i * 0.7, g * 0.5, 1.4, 900 + i * 400, 9)
  }
}
