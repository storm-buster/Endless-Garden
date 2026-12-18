import { fastHash2, fastNoise2 as noise2 } from './fastNoise'
import { terrainHeight } from '../terrain/heightField'
import { windGustAt, windWave } from '../wind/windField'
import { windState } from '../wind/windState'
import { mulberry32 } from '../../utils/math'

/**
 * Firefly model — the CPU twin of src/shaders/particles/fireflyModel.glsl.
 *
 * Every firefly is a pure function of its static per-particle parameters (generated
 * once, uploaded as instanced attributes), the animation clock, the camera position
 * (the field wraps around it) and a few global uniforms (activity, wind). The GPU
 * evaluates it for every particle in the vertex shader; the CPU evaluates the very same
 * maths for a small candidate set to place the firefly light proxies.
 *
 * Keep this file and fireflyModel.glsl in lock-step: same constants (FF, injected into
 * GLSL as #defines by `fireflyDefines()`), same operations, same order.
 */
export const FF = {
  /** share of particles in the near layer (the light-emitting candidates) */
  nearFraction: 0.25,
  /** tile size (m) of the near layer: full density within fadeStart × L, gone at L / 2 */
  nearTile: 48,
  /**
   * tile sizes (m) of the far layers: continuous, biased toward small tiles, so the
   * density falls off smoothly (≈ 1/d²) from the viewer to the horizon — no visible disc
   */
  farTileMin: 50,
  farTileMax: 640,
  farTileBias: 1.6,
  /** radial wrap fade, as a fraction of the tile size */
  fadeStart: 0.2,
  fadeEnd: 0.5,
  /**
   * world-anchored clustering: loose clusters (~23 m) + meadow-scale variation (~150 m).
   * Offsets chosen so the spawn view (WORLD.spawn) looks into a cluster 8–22 m ahead.
   */
  clusterFreq: 0.043,
  clusterOffsetX: 0.716, // 49.22 - spawn.x * clusterFreq
  clusterOffsetZ: 42.156, // 28.74 - spawn.z * clusterFreq
  clusterWeight: 0.9,
  meadowFreq: 0.0065,
  meadowOffsetX: 21.568, // 28.9 - spawn.x * meadowFreq
  meadowOffsetZ: -11.442, // -13.47 - spawn.z * meadowFreq
  meadowWeight: 0.6,
  /** small clumps (~8 m) inside the clusters */
  clumpFreq: 0.12,
  clumpWeight: 0.3,
  /** per-particle visibility thresholds are spread over [clusterLo, clusterHi) */
  clusterLo: -0.25,
  clusterHi: 0.85,
  /** emergence thresholds are spread over [0, thresholdMax) */
  thresholdMax: 0.92,
  /** cluster cores light up first: activity × (1 + coreBonus × core) */
  coreBonus: 0.5,
  emergeWidth: 0.08,
  /**
   * subtle synchrony: dense cluster cores now and then fall into step (each cluster at
   * its own moment, ~a quarter of the time) and a flash wave rolls through them
   */
  syncRate: 0.045,
  syncMax: 0.7,
  syncDirX: 0.6,
  syncDirZ: 0.8,
  /** s per metre (the sync wave travels at 1 / syncSlowness m/s) */
  syncSlowness: 0.3125,
  syncPeriod: 2.6,
  /** flight speed modulation depth (gentle pauses) */
  pauseDepth: 0.85,
  /** upward swoop during a flash (m) */
  jStroke: 0.07,
  /** glow sizes (m) before per-particle scale */
  coreRadius: 0.019,
  haloRadius: 0.13,
  haloAmp: 0.12,
  /** energy compensation exponent when a core is smaller than the minimum pixel size */
  dimExp: 0.7,
  /** steady glow between flashes: base + range × k (glow species: emberGlow + 0.12 k) */
  emberBase: 0.1,
  emberRange: 0.14,
  emberGlow: 0.34,
  /** colour keys >= amberKey are amber, below it yellow-green → warm yellow */
  amberKey: 0.93,
} as const

/** GLSL #defines for the FF constants (prepended to the firefly shaders). */
export function fireflyDefines(): string {
  const f = (v: number) => (Number.isInteger(v) ? `${v}.0` : `${v}`)
  const lines = [
    ['FF_FADE_START', FF.fadeStart],
    ['FF_FADE_END', FF.fadeEnd],
    ['FF_CLUSTER_FREQ', FF.clusterFreq],
    ['FF_CLUSTER_OFFSET_X', FF.clusterOffsetX],
    ['FF_CLUSTER_OFFSET_Z', FF.clusterOffsetZ],
    ['FF_CLUSTER_WEIGHT', FF.clusterWeight],
    ['FF_MEADOW_FREQ', FF.meadowFreq],
    ['FF_MEADOW_OFFSET_X', FF.meadowOffsetX],
    ['FF_MEADOW_OFFSET_Z', FF.meadowOffsetZ],
    ['FF_MEADOW_WEIGHT', FF.meadowWeight],
    ['FF_CLUMP_FREQ', FF.clumpFreq],
    ['FF_CLUMP_WEIGHT', FF.clumpWeight],
    ['FF_CORE_BONUS', FF.coreBonus],
    ['FF_EMERGE_WIDTH', FF.emergeWidth],
    ['FF_SYNC_RATE', FF.syncRate],
    ['FF_SYNC_MAX', FF.syncMax],
    ['FF_SYNC_DIR_X', FF.syncDirX],
    ['FF_SYNC_DIR_Z', FF.syncDirZ],
    ['FF_SYNC_SLOWNESS', FF.syncSlowness],
    ['FF_SYNC_PERIOD', FF.syncPeriod],
    ['FF_PAUSE_DEPTH', FF.pauseDepth],
    ['FF_JSTROKE', FF.jStroke],
    ['FF_CORE_RADIUS', FF.coreRadius],
    ['FF_HALO_RADIUS', FF.haloRadius],
    ['FF_HALO_AMP', FF.haloAmp],
    ['FF_DIM_EXP', FF.dimExp],
    ['FF_EMBER_BASE', FF.emberBase],
    ['FF_EMBER_RANGE', FF.emberRange],
    ['FF_EMBER_GLOW', FF.emberGlow],
    ['FF_AMBER_KEY', FF.amberKey],
  ] as const
  return lines.map(([k, v]) => `#define ${k} ${f(v)}`).join('\n')
}

export const FF_SPECIES = { single: 0, double: 1, glow: 2, flicker: 3 } as const

/** Static per-particle parameters, 4 floats per particle per array (instanced attributes). */
export interface FireflyData {
  count: number
  /** aFfA = (tile u, tile v, tile size L m, hover height m) */
  a: Float32Array
  /** aFfB = (wander radius m, wander rate 1/s, noise lane, riser height m) */
  b: Float32Array
  /** aFfC = (flash period s, duty, phase, species) */
  c: Float32Array
  /** aFfD = (colour key, size, emergence threshold, intensity) */
  d: Float32Array
  /** aFfE = (cluster threshold, sync susceptibility, pause rate rad/s, id) */
  e: Float32Array
  /** indices of the near-layer particles (light candidates) */
  near: Int32Array
}

/**
 * Generates the particle parameters. Particles are ordered by emergence threshold, so
 * at activity `a` only the first `activeCount(a)` instances can be visible.
 */
export function createFireflyData(count: number, seed = 20240611): FireflyData {
  const rand = mulberry32(seed)
  const a = new Float32Array(count * 4)
  const b = new Float32Array(count * 4)
  const c = new Float32Array(count * 4)
  const d = new Float32Array(count * 4)
  const e = new Float32Array(count * 4)
  const near: number[] = []
  const between = (lo: number, hi: number) => lo + (hi - lo) * rand()

  for (let i = 0; i < count; i++) {
    const o = i * 4
    // --- placement: near layer or one of the continuous far layers
    const isNear = rand() < FF.nearFraction
    const tile = isNear
      ? FF.nearTile
      : FF.farTileMin * Math.pow(FF.farTileMax / FF.farTileMin, Math.pow(rand(), FF.farTileBias))
    if (isNear) near.push(i)
    // mostly 0.25–1.6 m among the flowers (more of them low), some drifting higher
    const hover = rand() < 0.8 ? 0.25 + Math.pow(rand(), 1.4) * 1.35 : 1.6 + rand() * 1.7
    a[o] = rand()
    a[o + 1] = rand()
    a[o + 2] = tile
    a[o + 3] = hover

    // --- flight: wander radius (log-uniform 0.6–3.2 m), rate, lane, occasional riser
    b[o] = 0.6 * Math.pow(3.2 / 0.6, rand())
    b[o + 1] = between(0.05, 0.19)
    b[o + 2] = rand() * 256
    b[o + 3] = rand() < 0.035 ? Math.max(0, between(3, 8) - hover) : 0

    // --- blink species
    const r = rand()
    let species: number
    let period: number
    let duty: number
    let sync: number
    if (r < 0.55) {
      species = FF_SPECIES.single
      period = between(3.5, 7.5)
      duty = between(0.08, 0.16)
      sync = between(0.4, 1)
    } else if (r < 0.75) {
      species = FF_SPECIES.double
      period = between(4, 8)
      duty = between(0.07, 0.12)
      sync = between(0.4, 1)
    } else if (r < 0.87) {
      species = FF_SPECIES.glow
      period = between(6, 12)
      duty = between(0.45, 0.65)
      sync = 0
    } else {
      species = FF_SPECIES.flicker
      period = between(5, 9)
      duty = between(0.12, 0.2)
      sync = between(0.2, 0.5)
    }
    c[o] = period
    c[o + 1] = duty
    c[o + 2] = rand()
    c[o + 3] = species

    // --- look: colour key, size, emergence threshold (sorted by index), intensity
    d[o] = rand()
    d[o + 1] = 0.7 + 0.7 * Math.pow(rand(), 1.6)
    d[o + 2] = (FF.thresholdMax * (i + rand())) / count
    d[o + 3] = rand() < 0.1 ? between(1, 1.25) : between(0.5, 1)

    // --- cluster threshold, sync susceptibility, pause rate, id
    e[o] = between(FF.clusterLo, FF.clusterHi)
    e[o + 1] = sync
    e[o + 2] = between(0.15, 0.45)
    e[o + 3] = i
  }
  return { count, a, b, c, d, e, near: Int32Array.from(near) }
}

/** Number of leading instances that can be visible at the given activity. */
export function activeCount(data: FireflyData, activity: number): number {
  if (activity <= 0) return 0
  const reach = (activity * (1 + FF.coreBonus)) / FF.thresholdMax
  return Math.min(data.count, Math.ceil(reach * data.count) + 1)
}

// ---------------------------------------------------------------------------------
// Model (twin of fireflyModel.glsl)

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

function fract(x: number): number {
  return x - Math.floor(x)
}

/** Scratch record filled by the model functions (reuse one per caller; no allocation). */
export interface FireflySample {
  homeX: number
  homeZ: number
  fade: number
  vis: number
  core: number
  flash: number
  brightness: number
  x: number
  y: number
  z: number
}

export function createSample(): FireflySample {
  return { homeX: 0, homeZ: 0, fade: 0, vis: 0, core: 0, flash: 0, brightness: 0, x: 0, y: 0, z: 0 }
}

/** ffHome: wrapped home position around the camera + radial boundary fade. */
export function ffHome(data: FireflyData, i: number, camX: number, camZ: number, s: FireflySample): void {
  const o = i * 4
  const L = data.a[o + 2]
  let rx = data.a[o] * L - camX + 0.5 * L
  let rz = data.a[o + 1] * L - camZ + 0.5 * L
  rx = rx - L * Math.floor(rx / L) - 0.5 * L
  rz = rz - L * Math.floor(rz / L) - 0.5 * L
  s.fade = 1 - smoothstep(FF.fadeStart, FF.fadeEnd, Math.sqrt(rx * rx + rz * rz) / L)
  s.homeX = camX + rx
  s.homeZ = camZ + rz
}

/** ffCluster: world-anchored cluster visibility (s.vis) and cluster core (s.core). */
export function ffCluster(homeX: number, homeZ: number, threshold: number, s: FireflySample): void {
  const dens =
    noise2(homeX * FF.clusterFreq + FF.clusterOffsetX, homeZ * FF.clusterFreq + FF.clusterOffsetZ) * FF.clusterWeight +
    noise2(homeX * FF.meadowFreq + FF.meadowOffsetX, homeZ * FF.meadowFreq + FF.meadowOffsetZ) * FF.meadowWeight +
    noise2(homeX * FF.clumpFreq - 7.7, homeZ * FF.clumpFreq + 3.3) * FF.clumpWeight
  s.vis = smoothstep(threshold - 0.1, threshold + 0.1, dens)
  s.core = smoothstep(0.3, 0.85, dens)
}

export function ffEmergence(threshold: number, core: number, activity: number): number {
  return smoothstep(threshold, threshold + FF.emergeWidth, activity * (1 + FF.coreBonus * core))
}

export function ffPulse(u: number): number {
  return smoothstep(0, 0.28, u) * (1 - smoothstep(0.28, 1, u))
}

/** ffOwnFlash: the particle's own flash pattern in [0, 1]. */
export function ffOwnFlash(data: FireflyData, i: number, t: number): number {
  const o = i * 4
  const period = data.c[o]
  const duty = data.c[o + 1]
  const species = data.c[o + 3]
  const x = t / period + data.c[o + 2]
  const n = Math.floor(x)
  const f = x - n
  const h = fastHash2(n, data.e[o + 3])
  const j = (h >>> 8) / 16777216
  const a = (h & 255) / 255
  const amp = a < 0.1 ? 0 : 0.72 + 0.28 * a
  let b: number
  if (species < 0.5) {
    b = ffPulse((f - 0.04 - j * (0.92 - duty)) / duty)
  } else if (species < 1.5) {
    const x0 = 0.04 + j * (0.92 - duty * 1.45)
    const w = duty * 0.5
    b = ffPulse((f - x0) / w) + 0.75 * ffPulse((f - x0 - duty * 0.95) / w)
  } else if (species < 2.5) {
    const u = (f - 0.04 - j * (0.92 - duty)) / duty
    b = 0.6 * smoothstep(0, 0.5, u) * (1 - smoothstep(0.5, 1, u))
  } else {
    const u = (f - 0.04 - j * (0.92 - duty)) / duty
    b = ffPulse(u) * (0.55 + 0.45 * Math.cos(u * 25.132741))
  }
  return b * amp
}

/** ffSyncWeight (0..syncMax): how much a firefly in a cluster core follows the shared wave. */
export function ffSyncWeight(homeX: number, homeZ: number, core: number, t: number): number {
  const occurrence = smoothstep(0.35, 0.9, Math.sin(t * FF.syncRate + (homeX * 0.021 + homeZ * 0.017)))
  return core * core * occurrence * FF.syncMax
}

/** The synchronous travelling flash (0..1). */
export function ffSyncFlash(homeX: number, homeZ: number, t: number): number {
  const xs = (t - (homeX * FF.syncDirX + homeZ * FF.syncDirZ) * FF.syncSlowness) / FF.syncPeriod
  return ffPulse((fract(xs) - 0.08) / 0.3)
}

/**
 * ffBrightness: emitted brightness before the view-dependent terms (size, fog).
 * Needs s.homeX/homeZ, s.vis (cluster × wrap fade) and s.core; sets s.flash and s.brightness.
 */
export function ffBrightness(data: FireflyData, i: number, t: number, activity: number, s: FireflySample): number {
  const o = i * 4
  s.flash = 0
  s.brightness = 0
  const v = s.vis * ffEmergence(data.d[o + 2], s.core, activity)
  if (v <= 0) return 0
  const own = ffOwnFlash(data, i, t)
  // the GLSL twin always evaluates both sync terms; skipping them at zero weight is exact
  const w = s.core > 0 ? ffSyncWeight(s.homeX, s.homeZ, s.core, t) * data.e[o + 1] : 0
  const flash = w > 0 ? own + (ffSyncFlash(s.homeX, s.homeZ, t) - own) * w : own
  const ember = ffEmber(data, i)
  s.flash = flash
  s.brightness = data.d[o + 3] * ffBreathe(data, i, t) * (ember + (1 - ember) * flash) * v
  return s.brightness
}

/** Steady glow between flashes (fraction of the flash peak). */
export function ffEmber(data: FireflyData, i: number): number {
  const o = i * 4
  const species = data.c[o + 3]
  const k = fract(data.b[o + 2] * 0.137)
  return species > 1.5 && species < 2.5 ? FF.emberGlow + 0.12 * k : FF.emberBase + FF.emberRange * k
}

/** Slowly changing intensity. */
export function ffBreathe(data: FireflyData, i: number, t: number): number {
  const lane = data.b[i * 4 + 2]
  return 0.72 + 0.28 * Math.sin(t * (0.05 + 0.04 * fract(lane * 0.0731)) + lane)
}

/** Wandered xz position (no wind): writes s.x, s.z; returns the hover height above terrain. */
export function ffFlight(data: FireflyData, i: number, t: number, activity: number, s: FireflySample): number {
  const o = i * 4
  const radius = data.b[o]
  const rate = data.b[o + 1]
  const lane = data.b[o + 2]
  const riser = data.b[o + 3]
  const pause = data.e[o + 2]
  const tau = rate * (t + (FF.pauseDepth / pause) * Math.sin(pause * t + lane)) + lane * 1.37
  const wx = noise2(tau, lane) + 0.35 * noise2(tau * 2.3 + 7.1, lane + 2.1)
  const wz = noise2(tau + 31.7, lane + 5.3) + 0.35 * noise2(tau * 2.3 - 4.3, lane + 8.9)
  s.x = s.homeX + wx * radius
  s.z = s.homeZ + wz * radius
  let h = 0.12 + (data.a[o + 3] - 0.12) * (0.55 + 0.45 * smoothstep(0.15, 0.85, activity))
  h += 0.16 * noise2(tau * 0.8 + 11, lane + 3.7)
  h += riser * Math.pow(0.5 + 0.5 * Math.sin(t * (0.021 + 0.013 * fract(lane * 0.37)) + lane * 3.7), 7)
  return Math.max(h + FF.jStroke * s.flash, 0.12)
}

/**
 * ffPosition: full world position (wander + breeze drift + terrain). `ground` lets the
 * caller substitute a cheaper terrain estimate (e.g. for ranking); defaults to the exact
 * height field. Writes s.x, s.y, s.z.
 */
export function ffPosition(
  data: FireflyData,
  i: number,
  t: number,
  activity: number,
  s: FireflySample,
  ground: (x: number, z: number) => number = terrainHeight,
): void {
  const h = ffFlight(data, i, t, activity, s)
  const wave = windWave(s.x, s.z)
  const gs = windState.strength * (0.3 + 0.7 * wave) + windGustAt(s.x, s.z) * (0.4 + 0.6 * wave)
  const drift = gs * (0.35 + 0.25 * Math.min(h, 2))
  s.x += windState.direction.x * drift
  s.z += windState.direction.y * drift
  s.y = ground(s.x, s.z) + h
}

/** Convenience: full evaluation of particle i (brightness + position). */
export function evaluateFirefly(
  data: FireflyData,
  i: number,
  t: number,
  activity: number,
  camX: number,
  camZ: number,
  s: FireflySample,
): FireflySample {
  ffHome(data, i, camX, camZ, s)
  ffCluster(s.homeX, s.homeZ, data.e[i * 4], s)
  s.vis *= s.fade
  ffBrightness(data, i, t, activity, s)
  ffPosition(data, i, t, activity, s)
  return s
}
