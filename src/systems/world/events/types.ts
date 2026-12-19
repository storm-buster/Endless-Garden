/**
 * Environmental events of the Inverted World: shared types.
 *
 * The event manager (scheduler.ts) only DRIVES values: the uInv* uniforms and a few
 * audio cues. The visual and audio responses live in the consuming systems (flowers,
 * wind, sky, fireflies, audio, gardenMaterial).
 *
 * Event names (also accepted by `?invevent=<name>` and `window.__gardenEvents.trigger(name)`):
 *
 *   still       distant flowers suddenly motionless              uInvStill
 *   ghostwave   a wave through the vegetation without wind       uInvFront (w < 0)
 *   gust        a massive gust seen approaching from afar        uInvFront (w > 0)
 *   shadow      a vast shadow passes across the garden           uInvShadow
 *   silence     every ambient sound fades into near silence      cues.silence
 *   vanish      a cluster of lights disappears when approached   uInvFlies.y + uInvFliesAt
 *   gaze        flowers behind the player turn toward them       uInvGaze.x
 *   fog         a distant patch of fog drifts against the wind   uInvFog
 *   note        a faint musical note far away                    cues.noteSeq/noteAzimuth/noteDistance
 *   silhouette  a large shape suggested within distant clouds    uInvSky.x/y
 *   moon        the moon changes while nobody looks              uInvSky.z
 *   freeze      every firefly freezes mid-air                    uInvFlies.x
 *   gather      fireflies gather round the viewer                uInvFlies.z
 *   pulse       THE CRIMSON PULSE (rare, special)                uInvPulse, uInvGaze.yzw, uInvFlies.x, cues.pulse
 */
export const EVENT_NAMES = [
  'still',
  'ghostwave',
  'gust',
  'shadow',
  'silence',
  'vanish',
  'gaze',
  'fog',
  'note',
  'silhouette',
  'moon',
  'freeze',
  'gather',
  'pulse',
] as const

export type EventName = (typeof EVENT_NAMES)[number]

export function isEventName(v: unknown): v is EventName {
  return typeof v === 'string' && (EVENT_NAMES as readonly string[]).includes(v)
}

/**
 * Everything the scheduler reads each frame (filled by WorldEvents.tsx from the
 * singletons; tests fill it directly).
 */
export interface EventContext {
  /** the settled Inverted World: blend > 0.98, no transition running, target inverted */
  active: boolean
  camX: number
  camZ: number
  /** radians; 0 looks toward -Z (north), positive turns toward -X (west) */
  yaw: number
  /** radians; positive looks up */
  pitch: number
  /** horizontal speed (m/s) */
  speed: number
  /** unit xz vector the wind blows toward */
  windX: number
  windZ: number
  /** unit vector toward the blood moon */
  moonX: number
  moonY: number
  moonZ: number
  /** blood moon visibility 0..1 */
  moonVis: number
  /** firefly activity 0..1 */
  fireflyActivity: number
  reducedEffects: boolean
}

export function createEventContext(): EventContext {
  return {
    active: false,
    camX: 0,
    camZ: 0,
    yaw: 0,
    pitch: 0,
    speed: 0,
    windX: 0.94,
    windZ: 0.34,
    moonX: -0.9,
    moonY: 0.25,
    moonZ: -0.35,
    moonVis: 0,
    fireflyActivity: 0,
    reducedEffects: false,
  }
}

/** Mirrors a vec4 uniform (same component meaning as in world.glsl). */
export interface V4 {
  x: number
  y: number
  z: number
  w: number
}

/** The values the event manager drives (copied into worldUniforms / worldState.cues). */
export interface EventOutputs {
  /** xy centre, z radius (m), w amount */
  still: V4
  /** xy origin, z front radius (m), w amplitude (> 0 gust, < 0 windless wave) */
  front: V4
  /** xy centre, z radius (m), w darkness */
  shadow: V4
  /** xy origin, z ring radius (m), w intensity */
  pulse: V4
  /** x behind-the-viewer turn, y turn to the moon, z global stillness, w moon brightening */
  gaze: V4
  /** xy centre, z radius (m), w density */
  fog: V4
  /** x cloud silhouette amount, y silhouette azimuth (rad, 0 = north / -Z, +π/2 = east / +X), z moon change */
  sky: V4
  /** x freeze, y vanish, z gather */
  flies: V4
  /** xy centre of the vanishing group, z radius (m) */
  fliesAt: V4
  /** cues.silence 0..1 */
  silence: number
  /** cues.pulse 0..1 (the score fades into a low drone) */
  drone: number
  /** cues.noteSeq / noteAzimuth (rad, 0 = north, +π/2 = east) / noteDistance (m); persistent */
  noteSeq: number
  noteAzimuth: number
  noteDistance: number
}

export type V4Channel = 'still' | 'front' | 'shadow' | 'pulse' | 'gaze' | 'fog' | 'sky' | 'flies' | 'fliesAt'

/** Garden defaults of every channel (identical to the initial values in worldUniforms.ts). */
export const CHANNEL_DEFAULTS: Readonly<Record<V4Channel, readonly [number, number, number, number]>> = {
  still: [0, 0, 1, 0],
  front: [0, 0, 0, 0],
  shadow: [0, 0, 1, 0],
  pulse: [0, 0, 0, 0],
  gaze: [0, 0, 0, 0],
  fog: [0, 0, 1, 0],
  sky: [0, 0, 0, 0],
  flies: [0, 0, 0, 0],
  fliesAt: [0, 0, 1, 0],
}

export const V4_CHANNELS: readonly V4Channel[] = ['still', 'front', 'shadow', 'pulse', 'gaze', 'fog', 'sky', 'flies', 'fliesAt']

function v4(d: readonly [number, number, number, number]): V4 {
  return { x: d[0], y: d[1], z: d[2], w: d[3] }
}

export function createEventOutputs(): EventOutputs {
  const D = CHANNEL_DEFAULTS
  return {
    still: v4(D.still),
    front: v4(D.front),
    shadow: v4(D.shadow),
    pulse: v4(D.pulse),
    gaze: v4(D.gaze),
    fog: v4(D.fog),
    sky: v4(D.sky),
    flies: v4(D.flies),
    fliesAt: v4(D.fliesAt),
    silence: 0,
    drone: 0,
    noteSeq: 0,
    noteAzimuth: 0,
    noteDistance: 0,
  }
}

/** Resets every per-frame channel to its garden default (the note counter persists). */
export function resetEventOutputs(o: EventOutputs): void {
  for (let i = 0; i < V4_CHANNELS.length; i++) {
    const k = V4_CHANNELS[i]
    const d = CHANNEL_DEFAULTS[k]
    const c = o[k]
    c.x = d[0]
    c.y = d[1]
    c.z = d[2]
    c.w = d[3]
  }
  o.silence = 0
  o.drone = 0
}
