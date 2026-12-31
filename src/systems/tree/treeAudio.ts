import { gardenStore } from '../../stores/useGardenStore'
import { getAudioContext } from '../audio/context'

/**
 * The Tree of Eternity's heartbeat on the shared AudioContext (no second context, no
 * continuous processing): a few short-lived oscillators per beat, louder near the tree.
 *   Tree of Life   a soft double thump and a quiet crystal resonance
 *   Tree of Death  a deep, slow double heartbeat
 */
let out: GainNode | null = null
let outCtx: AudioContext | null = null

function output(ctx: AudioContext): GainNode {
  if (!out || outCtx !== ctx) {
    out = ctx.createGain()
    out.gain.value = 1
    out.connect(ctx.destination)
    outCtx = ctx
  }
  return out
}

function thump(ctx: AudioContext, dst: AudioNode, t: number, freq: number, gain: number, dur: number): void {
  const o = ctx.createOscillator()
  const g = ctx.createGain()
  o.type = 'sine'
  o.frequency.setValueAtTime(freq * 1.6, t)
  o.frequency.exponentialRampToValueAtTime(freq, t + 0.07)
  g.gain.setValueAtTime(0.0001, t)
  g.gain.exponentialRampToValueAtTime(gain, t + 0.012)
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  o.connect(g)
  g.connect(dst)
  o.start(t)
  o.stop(t + dur + 0.05)
}

function bell(ctx: AudioContext, dst: AudioNode, t: number, freq: number, gain: number): void {
  const o = ctx.createOscillator()
  const g = ctx.createGain()
  o.type = 'sine'
  o.frequency.setValueAtTime(freq, t)
  g.gain.setValueAtTime(0.0001, t)
  g.gain.exponentialRampToValueAtTime(gain, t + 0.04)
  g.gain.exponentialRampToValueAtTime(0.0001, t + 2.6)
  o.connect(g)
  g.connect(dst)
  o.start(t)
  o.stop(t + 2.7)
}

/** one heartbeat; `distance` = metres from the listener to the heart */
export function treeHeartbeat(death: boolean, strength: number, distance: number): void {
  const ctx = getAudioContext()
  if (!ctx || ctx.state !== 'running') return
  const s = gardenStore.getState()
  if (!s.audioEnabled || !s.hasEntered) return
  const near = Math.max(0, 1 - distance / (death ? 1100 : 800))
  const level = near * near * s.volume * s.volume * Math.min(1.5, Math.max(0, strength)) * (death ? 0.3 : 0.15)
  if (!(level > 0.002)) return
  const now = ctx.currentTime + 0.03
  const dst = output(ctx)
  if (death) {
    thump(ctx, dst, now, 42, level, 0.6)
    thump(ctx, dst, now + 0.36, 35, level * 0.8, 0.75)
  } else {
    thump(ctx, dst, now, 64, level, 0.4)
    thump(ctx, dst, now + 0.28, 56, level * 0.6, 0.45)
    bell(ctx, dst, now + 0.05, 880, level * 0.22)
    bell(ctx, dst, now + 0.09, 1318.5, level * 0.12)
  }
}
