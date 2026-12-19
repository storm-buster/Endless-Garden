/**
 * The two dimensions of the garden and the cinematic transition between them.
 *
 *   world 0 — The Endless Garden        world 1 — The Inverted World
 *
 * One mutable singleton (`worldState`), advanced every frame by the DimensionController
 * (src/components/world/DimensionController.tsx) before the environment is computed.
 * Every subsystem reads it (CPU) or the matching uniforms (GPU, worldUniforms.ts):
 *
 *   blend     global look 0 → 1 (sky, lighting, grading, music). Eased, follows the wave.
 *   local     per-point blend in shaders: egWorldBlendAt(xz) (the travelling front).
 *   hush      stage 1: wind and life stop, nature sounds fade, music muffles.
 *   fracture  stage 2: colour drains, light weakens, reality bends (transient).
 *   wave      stage 3: a front expanding from the player, converting the world.
 *   settle    stage 4: the new world's wind, life and music come in.
 *
 * The timeline is reversible: pressing I again mid-transition plays it backwards from
 * the current moment, so every value stays continuous.
 */
export type WorldId = 'garden' | 'inverted'

/** Transition timeline in seconds (entering and leaving use the same choreography). */
export const TRANSITION = {
  duration: 7.6,
  hushIn: [0.0, 2.0],
  fractureIn: [1.2, 3.6],
  fractureOut: [5.0, 7.2],
  waveStart: 3.0,
  waveEnd: 6.6,
  blend: [3.3, 6.4],
  settle: [5.8, 7.6],
  /** front radius (m) reached at waveEnd: beyond the fog, so the whole world converts */
  waveReach: 2700,
  /** exponent of the radius curve: slow at the player's feet, racing to the horizon */
  waveCurve: 2.2,
} as const

export interface WorldWave {
  /** origin (world xz): the camera position when the transition started */
  x: number
  z: number
  /** front radius (m) */
  radius: number
  /** front half-width (m), grows with the radius */
  width: number
}

/** Audio cues raised by the environment and the event manager (read by the audio engine). */
export interface WorldAudioCues {
  /** 0..1 duck of every ambient layer ("all sound fades into near silence") */
  silence: number
  /** 0..1 crimson-pulse drone (the score fades into a low drone) */
  pulse: number
  /** a faint distant note: increments per request */
  noteSeq: number
  noteAzimuth: number
  noteDistance: number
  /** lightning → thunder: increments per flash */
  thunderSeq: number
  /** world azimuth of the flash (radians, atan2(x, -z) convention: 0 = north, +π/2 = east) */
  thunderAzimuth: number
  thunderDistance: number
  /** 0..1 */
  thunderPower: number
}

export interface WorldState {
  /** the world the transition starts from (the settled world when t = 0) */
  from: WorldId
  /** the world the player asked for (store.world) */
  target: WorldId
  /** timeline position in seconds, 0 .. TRANSITION.duration */
  t: number
  /** +1 while t increases toward the other world, -1 while rewinding, 0 settled */
  direction: 1 | -1 | 0
  /** true while any transition is in progress (0 < t < duration) */
  transitioning: boolean
  /** global blend 0 = garden .. 1 = inverted (eased) */
  blend: number
  /** blend outside / inside the travelling front (equal when settled) */
  outer: number
  inner: number
  hush: number
  fracture: number
  settle: number
  /** transient screen-space effects (0..1), already scaled by reducedEffects */
  distortion: number
  aberration: number
  wave: WorldWave
  /** user setting: no aberration / distortion, gentler flashes */
  reducedEffects: boolean
  /** debug: timeline pinned at this time (seconds) or null */
  pinned: number | null
  cues: WorldAudioCues
}

export function createWorldState(from: WorldId = 'garden'): WorldState {
  const b = from === 'inverted' ? 1 : 0
  return {
    from,
    target: from,
    t: 0,
    direction: 0,
    transitioning: false,
    blend: b,
    outer: b,
    inner: b,
    hush: 0,
    fracture: 0,
    settle: 0,
    distortion: 0,
    aberration: 0,
    wave: { x: 0, z: 0, radius: 1e7, width: 1 },
    reducedEffects: false,
    pinned: null,
    cues: {
      silence: 0,
      pulse: 0,
      noteSeq: 0,
      noteAzimuth: 0,
      noteDistance: 0,
      thunderSeq: 0,
      thunderAzimuth: 0,
      thunderDistance: 0,
      thunderPower: 0,
    },
  }
}

export const worldState: WorldState = createWorldState()

export function otherWorld(w: WorldId): WorldId {
  return w === 'garden' ? 'inverted' : 'garden'
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Front radius (m) at timeline time t. */
export function waveRadiusAt(t: number): number {
  const k = Math.min(1, Math.max(0, (t - TRANSITION.waveStart) / (TRANSITION.waveEnd - TRANSITION.waveStart)))
  return -6 + (TRANSITION.waveReach + 6) * Math.pow(k, TRANSITION.waveCurve)
}

/**
 * Evaluates every envelope for timeline time t (seconds) of a transition starting in
 * `from`. Pure: writes into `out` and returns it.
 */
export function evaluateTransition(from: WorldId, t: number, reduced: boolean, out: WorldState): WorldState {
  const T = TRANSITION
  const tt = Math.min(T.duration, Math.max(0, t))
  const a = from === 'inverted' ? 1 : 0 // blend of the world being left
  const b = 1 - a // blend of the world arriving

  const settle = smoothstep(T.settle[0], T.settle[1], tt)
  const hush = smoothstep(T.hushIn[0], T.hushIn[1], tt) * (1 - settle)
  const fracture = smoothstep(T.fractureIn[0], T.fractureIn[1], tt) * (1 - smoothstep(T.fractureOut[0], T.fractureOut[1], tt))
  const g = smoothstep(T.blend[0], T.blend[1], tt)

  out.t = tt
  out.hush = hush
  out.fracture = fracture
  out.settle = tt >= T.duration ? 0 : settle
  out.blend = a + (b - a) * g
  out.outer = a
  out.inner = b

  const radius = waveRadiusAt(tt)
  out.wave.radius = radius
  out.wave.width = 3 + 0.055 * Math.max(0, radius)

  // transient lens effects: a breath of distortion while reality bends, a short
  // chromatic shiver when the front leaves the player's feet
  const launch = Math.exp(-(((tt - (T.waveStart + 0.25)) / 0.45) ** 2))
  const scale = reduced ? 0 : 1
  out.distortion = scale * Math.min(1, 0.55 * fracture + 0.45 * launch)
  out.aberration = scale * Math.min(1, 0.25 * fracture + 0.75 * launch)
  out.transitioning = tt > 0 && tt < T.duration
  return out
}

/** Settles the state into `world` (no transition running). */
export function settleWorld(world: WorldId, out: WorldState): WorldState {
  const b = world === 'inverted' ? 1 : 0
  out.from = world
  out.t = 0
  out.direction = 0
  out.transitioning = false
  out.blend = b
  out.outer = b
  out.inner = b
  out.hush = 0
  out.fracture = 0
  out.settle = 0
  out.distortion = 0
  out.aberration = 0
  out.wave.radius = 1e7
  out.wave.width = 1
  return out
}

/**
 * Advances the transition by dt seconds toward `target`. Starting a transition anchors
 * the wave at (camX, camZ). Returns true when the state changed.
 */
export function stepWorld(s: WorldState, target: WorldId, dt: number, camX: number, camZ: number): boolean {
  s.target = target
  if (s.pinned !== null) {
    if (s.t === 0 && s.pinned > 0) {
      s.wave.x = camX
      s.wave.z = camZ
    }
    evaluateTransition(s.from, s.pinned, s.reducedEffects, s)
    s.direction = 0
    return true
  }
  const goingOver = target !== s.from
  if (!goingOver && s.t <= 0) {
    if (s.direction !== 0 || s.transitioning) {
      settleWorld(s.from, s)
      return true
    }
    return false
  }
  if (goingOver && s.t <= 0) {
    // a new transition begins where the player stands
    s.wave.x = camX
    s.wave.z = camZ
  }
  const step = Math.min(Math.max(dt, 0), 0.1)
  s.direction = goingOver ? 1 : -1
  const t = s.t + step * s.direction
  if (t >= TRANSITION.duration) {
    settleWorld(target, s)
    return true
  }
  if (t <= 0) {
    settleWorld(s.from, s)
    return true
  }
  evaluateTransition(s.from, t, s.reducedEffects, s)
  return true
}
