/**
 * The single AudioContext of the garden. Browsers only let audio start from a user
 * gesture, so the context is created (or resumed) by `unlockAudio()` inside click /
 * key handlers (the intro overlay, the sound button). The Soundscape builds its graph
 * on whatever context exists and never creates one outside a gesture.
 */
let ctx: AudioContext | null = null
const listeners = new Set<(ctx: AudioContext) => void>()

type AudioContextCtor = typeof AudioContext

function audioContextClass(): AudioContextCtor | undefined {
  if (typeof window === 'undefined') return undefined
  const w = window as Window & { webkitAudioContext?: AudioContextCtor }
  return window.AudioContext ?? w.webkitAudioContext
}

export function getAudioContext(): AudioContext | null {
  return ctx
}

/** Call from a user gesture. Creates the context on first use and resumes it. */
export function unlockAudio(): AudioContext | null {
  const Ctor = audioContextClass()
  if (!Ctor) return null
  if (!ctx) {
    try {
      ctx = new Ctor({ latencyHint: 'playback' })
    } catch {
      return null
    }
    for (const fn of listeners) fn(ctx)
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {})
  return ctx
}

/** Notifies when a context gets created by a gesture (returns unsubscribe). */
export function onAudioContextCreated(fn: (ctx: AudioContext) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function closeAudioContext(): void {
  if (ctx) {
    ctx.close().catch(() => {})
    ctx = null
  }
}
