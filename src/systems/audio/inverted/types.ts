import type { PhaseWeights } from '../mix'
import type { WorldAudioCues } from '../../world/worldState'

/**
 * Contract between the soundscape engine (engine.ts, Audio Engineering workstream) and
 * the Inverted World score (this folder, Inverted Score workstream).
 *
 * The engine owns the AudioContext, the master bus, the limiter and the reverb. It calls
 * `createInvertedScore` once (lazily, the first time the Inverted World is approached),
 * connects `output` to its master bus, and calls `update()` ~20 times per second.
 * The score schedules everything on the audio clock (never on the render loop) and must
 * be silent and nearly free of CPU while `frame.blend` is 0 and no transition runs.
 */
export interface InvertedFrame {
  /** global world blend 0 = garden .. 1 = inverted (eased) */
  blend: number
  /** transition envelopes (see src/systems/world/worldState.ts) */
  hush: number
  fracture: number
  settle: number
  /** +1 entering, -1 leaving, 0 settled */
  direction: number
  transitioning: boolean
  /** hour of day [0, 24) and the day phases (dawn … night) */
  hour: number
  phases: PhaseWeights
  /** listener */
  camX: number
  camZ: number
  /** camera yaw (0 = looking north / -Z, positive turns toward -X / west) */
  camYaw: number
  speed: number
  /** wind */
  windStrength: number
  windGust: number
  /** cues raised by lightning and the event manager */
  cues: WorldAudioCues
  /** user master volume is applied by the engine; this is the score's own trim 0..1 */
  reducedEffects: boolean
  /** optional: unit xz vector the wind blows toward (pans the cold wind); a slow wander when absent */
  windDirX?: number
  windDirZ?: number
}

export interface InvertedScoreStatus {
  built: boolean
  /** live output gain */
  level: number
  voices: number
  layers: Record<string, number>
  /** optional diagnostics (Inverted Score workstream) */
  active?: boolean
  /** build jobs still pending / total */
  pending?: number
  jobs?: number
  /** longest single build job (ms, main thread) */
  maxJobMs?: number
  busyChannels?: number
  /** staging master target (silence duck) */
  target?: number
  /** duration (ms) of every finished build job, in order */
  jobMs?: number[]
  /** the last scheduled events ("<audio time> <kind>") */
  events?: string[]
}

export interface InvertedScore {
  /** connect to the engine's master bus (the engine does this) */
  readonly output: AudioNode
  /** ~20 Hz; `now` = ctx.currentTime */
  update(frame: InvertedFrame, now: number): void
  status(): InvertedScoreStatus
  /** stop every source and disconnect every node */
  dispose(): void
}

export interface InvertedScoreOptions {
  ctx: AudioContext
  /** the engine's reverb send (a GainNode feeding the shared convolver) */
  reverbSend: AudioNode
  seed?: number
}
