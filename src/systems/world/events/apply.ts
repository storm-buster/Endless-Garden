import type { Vector4 } from 'three'
import { worldUniforms } from '../worldUniforms'
import type { WorldAudioCues } from '../worldState'
import type { EventOutputs, V4 } from './types'

/**
 * Publishes the event outputs: the event manager is the single writer of uInvStill,
 * uInvFront, uInvShadow, uInvPulse, uInvGaze, uInvFog, uInvSky, uInvFlies, uInvFliesAt
 * and of cues.silence / cues.pulse / cues.noteSeq / noteAzimuth / noteDistance.
 */
type EventUniforms = Pick<
  typeof worldUniforms,
  'uInvStill' | 'uInvFront' | 'uInvShadow' | 'uInvPulse' | 'uInvGaze' | 'uInvFog' | 'uInvSky' | 'uInvFlies' | 'uInvFliesAt'
>

function put(dst: Vector4, c: V4): void {
  dst.set(c.x, c.y, c.z, c.w)
}

export function applyEventOutputs(o: EventOutputs, cues: WorldAudioCues, u: EventUniforms = worldUniforms): void {
  put(u.uInvStill.value, o.still)
  put(u.uInvFront.value, o.front)
  put(u.uInvShadow.value, o.shadow)
  put(u.uInvPulse.value, o.pulse)
  put(u.uInvGaze.value, o.gaze)
  put(u.uInvFog.value, o.fog)
  put(u.uInvSky.value, o.sky)
  put(u.uInvFlies.value, o.flies)
  put(u.uInvFliesAt.value, o.fliesAt)
  cues.silence = o.silence
  cues.pulse = o.drone
  if (cues.noteSeq !== o.noteSeq) {
    // direction and distance first: readers react to the sequence number
    cues.noteAzimuth = o.noteAzimuth
    cues.noteDistance = o.noteDistance
    cues.noteSeq = o.noteSeq
  }
}
