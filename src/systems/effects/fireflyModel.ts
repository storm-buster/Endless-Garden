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

  // ---- Inverted World (fireflyModel.glsl, second half) --------------------------------
  /** fracture (transition stage 2): blink-clock jitter (s), extra pause depth, upward drift (m) */
  fractureJitter: 1.6,
  fractureHesitate: 0.15,
  fractureRise: 0.25,
  fractureRiseRange: 0.9,
  /** share of pale white floating lights (the others are dim crimson fireflies) */
  invPale: 0.3,
  /** world-anchored groups (cell size m) */
  invCell: 14,
  /** lockstep: share of the groups, rate (rad/s) of their lockstep spells, shared move radius (m) */
  invLockShare: 0.35,
  invLockRate: 0.04,
  invLockRadius: 2.2,
  /** whole groups vanish: cycle rate (1/s), share of the groups per cycle, snap (cycle fraction ≈ 1 s) */
  invVanishRate: 0.011,
  invVanishShare: 0.3,
  invVanishSnap: 0.011,
  /** stepped wander: tau advance per step, step period (s) = min + range × b1 */
  invStep: 0.55,
  invStepMin: 4,
  invStepRange: 5,
  /** pale lights float higher (m) and glide upwind over `invUpwind` m per cycle */
  invPaleLift: 0.9,
  invUpwind: 6,
  invUpwindRate: 0.018,
  /** gather round the viewer: ring radius (m) and orbit rate (rad/s) */
  invRingMin: 2.2,
  invRingRange: 3.6,
  invOrbit: 0.05,
  /** watching pairs: share of the far-layer lights (tile > invEyeTile m), cycle rate (1/s), share of cycles on */
  invEyeShare: 0.004,
  invEyeTile: 120,
  invEyeRate: 0.025,
  invEyeOn: 0.45,
  invEyeNear: 22,
  invEyeFar: 120,
  invEyeHeight: 1.0,
  /** half separation of a pair (m) and its minimum in core radii (px) */
  invEyeSep: 0.16,
  invEyeSepPx: 2.4,
  invEyeGain: 0.9,
  /** brightness: crimson, pale, steady glow between flashes, day dimming */
  invGain: 2.4,
  invPaleGain: 0.75,
  invEmber: 0.07,
  invEmberPale: 0.18,
  invDayDim: 0.55,
  /** activity floor of the Inverted World (the lights never vanish entirely by day) */
  invFloor: 0.32,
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
    ['FF_NEAR_TILE', FF.nearTile],
    ['FF_FRACTURE_JITTER', FF.fractureJitter],
    ['FF_FRACTURE_HESITATE', FF.fractureHesitate],
    ['FF_FRACTURE_RISE', FF.fractureRise],
    ['FF_FRACTURE_RISE_RANGE', FF.fractureRiseRange],
    ['FF_INV_PALE', FF.invPale],
    ['FF_INV_CELL', FF.invCell],
    ['FF_INV_LOCK_SHARE', FF.invLockShare],
    ['FF_INV_LOCK_RATE', FF.invLockRate],
    ['FF_INV_LOCK_RADIUS', FF.invLockRadius],
    ['FF_INV_VANISH_RATE', FF.invVanishRate],
    ['FF_INV_VANISH_SHARE', FF.invVanishShare],
    ['FF_INV_VANISH_SNAP', FF.invVanishSnap],
    ['FF_INV_STEP', FF.invStep],
    ['FF_INV_STEP_MIN', FF.invStepMin],
    ['FF_INV_STEP_RANGE', FF.invStepRange],
    ['FF_INV_PALE_LIFT', FF.invPaleLift],
    ['FF_INV_UPWIND', FF.invUpwind],
    ['FF_INV_UPWIND_RATE', FF.invUpwindRate],
    ['FF_INV_RING_MIN', FF.invRingMin],
    ['FF_INV_RING_RANGE', FF.invRingRange],
    ['FF_INV_ORBIT', FF.invOrbit],
    ['FF_INV_EYE_SHARE', FF.invEyeShare],
    ['FF_INV_EYE_TILE', FF.invEyeTile],
    ['FF_INV_EYE_RATE', FF.invEyeRate],
    ['FF_INV_EYE_ON', FF.invEyeOn],
    ['FF_INV_EYE_NEAR', FF.invEyeNear],
    ['FF_INV_EYE_FAR', FF.invEyeFar],
    ['FF_INV_EYE_HEIGHT', FF.invEyeHeight],
    ['FF_INV_EYE_SEP', FF.invEyeSep],
    ['FF_INV_EYE_SEP_PX', FF.invEyeSepPx],
    ['FF_INV_EYE_GAIN', FF.invEyeGain],
    ['FF_INV_GAIN', FF.invGain],
    ['FF_INV_PALE_GAIN', FF.invPaleGain],
    ['FF_INV_EMBER', FF.invEmber],
    ['FF_INV_EMBER_PALE', FF.invEmberPale],
    ['FF_INV_DAY_DIM', FF.invDayDim],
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
  /** camera xz (the gatherers circle it; set by ffHome) */
  camX: number
  camZ: number
  /** world blend of this firefly (0 garden .. 1 inverted) and its pair flag (watching pairs) */
  ib: number
  pair: number
  /** inverted traits (valid when ib > 0): hashes, group, lockstep, gather, pale (0/1) */
  hk0: number
  hk1: number
  grpU: number
  grpB: number
  lock: number
  gather: number
  pale: number
}

export function createSample(): FireflySample {
  return {
    homeX: 0,
    homeZ: 0,
    fade: 0,
    vis: 0,
    core: 0,
    flash: 0,
    brightness: 0,
    x: 0,
    y: 0,
    z: 0,
    camX: 0,
    camZ: 0,
    ib: 0,
    pair: 0,
    hk0: 0,
    hk1: 0,
    grpU: 0,
    grpB: 0,
    lock: 0,
    gather: 0,
    pale: 0,
  }
}

/** ffHome: wrapped home position around the camera + radial boundary fade. */
export function ffHome(data: FireflyData, i: number, camX: number, camZ: number, s: FireflySample): void {
  s.camX = camX
  s.camZ = camZ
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
 * ffBrightness: emitted brightness of the garden model before the view-dependent terms
 * (size, fog). Needs s.homeX/homeZ, s.vis (cluster × wrap fade) and s.core; sets s.flash and
 * s.brightness. `tb` = blink clock (ffBlinkTime; = t unless the fracture runs).
 */
export function ffBrightness(data: FireflyData, i: number, t: number, activity: number, s: FireflySample, tb = t): number {
  const o = i * 4
  s.flash = 0
  s.brightness = 0
  const v = s.vis * ffEmergence(data.d[o + 2], s.core, activity)
  if (v <= 0) return 0
  const own = ffOwnFlash(data, i, tb)
  // the GLSL twin always evaluates both sync terms; skipping them at zero weight is exact
  const w = s.core > 0 ? ffSyncWeight(s.homeX, s.homeZ, s.core, t) * data.e[o + 1] * (1 - ffWorld.fracture) : 0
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
  const tau = rate * (t + ((FF.pauseDepth + FF.fractureHesitate * ffWorld.fracture) / pause) * Math.sin(pause * t + lane)) + lane * 1.37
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
 * Garden flight with the breeze (twin of ffGardenFlight): writes s.x, s.z and returns the
 * height above the terrain (incl. the fracture's upward drift).
 */
export function ffGardenFlight(data: FireflyData, i: number, t: number, activity: number, s: FireflySample): number {
  const h = ffFlight(data, i, t, activity, s)
  const wave = windWave(s.x, s.z)
  const gs = windState.strength * (0.3 + 0.7 * wave) + windGustAt(s.x, s.z) * (0.4 + 0.6 * wave)
  const drift = gs * (0.35 + 0.25 * Math.min(h, 2))
  s.x += windState.direction.x * drift
  s.z += windState.direction.y * drift
  return h + ffWorld.fracture * (FF.fractureRise + FF.fractureRiseRange * fract(data.b[i * 4 + 2] * 0.513))
}

/**
 * ffPosition: full world position of the garden model (wander + breeze drift + terrain).
 * `ground` lets the caller substitute a cheaper terrain estimate (e.g. for ranking); defaults
 * to the exact height field. Writes s.x, s.y, s.z.
 */
export function ffPosition(
  data: FireflyData,
  i: number,
  t: number,
  activity: number,
  s: FireflySample,
  ground: (x: number, z: number) => number = terrainHeight,
): void {
  const h = ffGardenFlight(data, i, t, activity, s)
  s.y = ground(s.x, s.z) + h
}

/** Convenience: full evaluation of particle i (brightness + position), garden and Inverted World. */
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
  ffBrightnessW(data, i, t, activity, s)
  ffPositionW(data, i, t, activity, s)
  return s
}

// ---------------------------------------------------------------------------------
// The Inverted World (twin of the second half of fireflyModel.glsl)

/**
 * Inputs of the inverted layer: copies of the uniforms the shader reads, written once per
 * frame by Fireflies.tsx (tests write them directly). All zero = the garden.
 */
export interface FireflyWorld {
  /** uWorldState.x / .y: blend outside / inside the travelling front (equal when settled) */
  outer: number
  inner: number
  /** uWorldWave: origin, front radius, half-width */
  waveX: number
  waveZ: number
  waveR: number
  waveW: number
  /** uWorldFx.x: fracture (stage 2) */
  fracture: number
  /** uWorldFx.w: reduced effects 0/1 */
  reduced: number
  /** uDayFactor */
  day: number
  /** uFfInv.x: gather round the viewer 0..1 (own schedule and uInvFlies.z) */
  gather: number
  /** uFfInv.y: activity floor of the Inverted World */
  floor: number
  /** uInvFlies.y and uInvFliesAt: the vanishing group */
  vanish: number
  vanishX: number
  vanishZ: number
  vanishR: number
}

export function createFireflyWorld(): FireflyWorld {
  return {
    outer: 0,
    inner: 0,
    waveX: 0,
    waveZ: 0,
    waveR: 1e7,
    waveW: 1,
    fracture: 0,
    reduced: 0,
    day: 0,
    gather: 0,
    floor: FF.invFloor,
    vanish: 0,
    vanishX: 0,
    vanishZ: 0,
    vanishR: 1,
  }
}

/** The values the CPU twin uses (mirrors the GPU uniforms of the current frame). */
export const ffWorld: FireflyWorld = createFireflyWorld()

/** Activity that decides how many instances can be visible (the Inverted World has a floor). */
export function effectiveActivity(activity: number): number {
  return ffWorld.outer > 0 || ffWorld.inner > 0 ? Math.max(activity, ffWorld.floor) : activity
}

function unit(h: number): number {
  return (h >>> 8) / 16777216
}

/** Fracture (stage 2): the blink clock stutters (t when settled). */
export function ffBlinkTime(lane: number, t: number): number {
  const fr = ffWorld.fracture
  return fr > 0 ? t + fr * FF.fractureJitter * noise2(t * 0.45, lane + 17) : t
}

/** World blend at xz (twin of egWorldBlendAt, worldFns.glsl). */
export function ffWorldAt(x: number, z: number): number {
  const w = ffWorld
  if (w.outer === w.inner) return w.outer
  const dx = x - w.waveX
  const dz = z - w.waveZ
  const n = noise2(x * 0.035 + 3.7, z * 0.035 + 1.9) * 0.65 + noise2(x * 0.13 - 2.1, z * 0.13 + 5.3) * 0.35
  const d = Math.sqrt(dx * dx + dz * dz) + n * w.waveW * 1.2 - w.waveR
  const inside = 1 - smoothstep(-w.waveW, w.waveW, d)
  return w.outer * (1 - inside) + w.inner * inside
}

/** Per-particle hashes (s.hk0, s.hk1) and the pale flag. */
export function ffInvTraits(id: number, s: FireflySample): void {
  s.hk0 = fastHash2(id, 40503) >>> 0
  s.hk1 = fastHash2(id, 40504) >>> 0
  s.pale = unit(s.hk0) < FF.invPale ? 1 : 0
}

/** World-anchored group (cell) of the home: s.grpU (24-bit hash), s.grpB (8-bit hash). */
export function ffInvGroup(x: number, z: number, s: FireflySample): void {
  const h = fastHash2(Math.floor(x / FF.invCell) + 65536, Math.floor(z / FF.invCell) + 65536) >>> 0
  s.grpU = unit(h)
  s.grpB = (h & 255) / 255
}

/** Lockstep spell of the group (crimson only). */
export function ffInvLock(grpU: number, grpB: number, pale: number, t: number): number {
  if (grpU >= FF.invLockShare || pale > 0.5) return 0
  return smoothstep(0.2, 0.6, Math.sin(t * FF.invLockRate + grpB * 6.2831853))
}

/** Whole groups vanish suddenly and come back slowly much later (1 = present). */
export function ffInvVanish(grpU: number, grpB: number, t: number): number {
  const x = t * FF.invVanishRate + grpB
  const n = Math.floor(x)
  const f = x - n
  const h = fastHash2(n, grpU * 16777216) >>> 0
  if (unit(h) >= FF.invVanishShare) return 1
  const a = 0.1 + (0.45 * (h & 15)) / 15
  const b = a + 0.15 + (0.15 * ((h >>> 4) & 15)) / 15
  return 1 - smoothstep(a, a + FF.invVanishSnap, f) * (1 - smoothstep(b, b + 0.05, f))
}

/** The event manager's vanishing group: the lights go out one by one (r = order 0..1). */
export function ffInvEventVanish(x: number, z: number, r: number): number {
  const w = ffWorld
  if (w.vanish <= 0) return 1
  const dx = x - w.vanishX
  const dz = z - w.vanishZ
  const near = 1 - smoothstep(0.75, 1, Math.sqrt(dx * dx + dz * dz) / Math.max(w.vanishR, 1e-3))
  return 1 - near * smoothstep(r * 0.75, r * 0.75 + 0.25, w.vanish)
}

/** Gather round the viewer (near-layer crimson minority), each light at its own moment. */
export function ffInvGather(tile: number, hk0: number, hk1: number, pale: number): number {
  const G = ffWorld.gather
  if (G <= 0 || tile > FF.nearTile + 0.5 || ((hk1 >>> 4) & 15) !== 0 || (hk0 & 255) >= 128 || pale > 0.5) return 0
  const r = (hk1 & 15) / 15
  return smoothstep(r * 0.6, r * 0.6 + 0.4, G)
}

/** Largest ring radius of the gatherers (m). */
export const FF_RING_MAX = FF.invRingMin + FF.invRingRange

/** Irregular crimson blinking (long gaps, stutters, sudden brief glows, a low smoulder). */
export function ffInvFlash(period: number, phase: number, id: number, t: number): number {
  const x = t / (period * 1.6) + phase
  const n = Math.floor(x)
  const f = x - n
  const h = fastHash2(n, id + 20011) >>> 0
  const r = unit(h)
  const a = (h & 255) / 255
  if (r < 0.42) return 0
  if (r < 0.72) {
    const x0 = 0.1 + 0.5 * a
    const w = 0.05
    return ffPulse((f - x0) / w) + 0.7 * ffPulse((f - x0 - w * 1.3) / w) + 0.45 * ffPulse((f - x0 - w * 2.9) / w)
  }
  if (r < 0.9) {
    const u = (f - 0.1 - 0.6 * a) / 0.18
    const rise = 0.06 * (1 - ffWorld.reduced) + 0.3 * ffWorld.reduced
    return smoothstep(0, rise, u) * (1 - smoothstep(rise, 1, u))
  }
  const u = (f - 0.05 - 0.3 * a) / 0.6
  return 0.55 * smoothstep(0, 0.5, u) * (1 - smoothstep(0.5, 1, u))
}

/** Pale floating lights: slow swells with long dark spells. */
export function ffInvGlow(period: number, phase: number, id: number, t: number): number {
  const x = t / (period * 2) + phase
  const n = Math.floor(x)
  const f = x - n
  const h = fastHash2(n, id + 30011) >>> 0
  const j = unit(h)
  if (j < 0.35) return 0
  const u = (f - 0.05 - (0.4 * (h & 255)) / 255) / 0.5
  return (0.6 + 0.4 * j) * smoothstep(0, 0.35, u) * (1 - smoothstep(0.6, 1, u))
}

/** Phase of the pale lights' slow upwind glide. */
export function ffInvUpwindPhase(hk0: number, hk1: number, t: number): number {
  return fract(t * FF.invUpwindRate * (0.7 + (0.6 * (hk0 & 255)) / 255) + unit(hk1))
}

/** Watching pairs: visibility 0..1 at horizontal distance `dist` from the viewer. */
export function ffInvEyes(id: number, dist: number, t: number): number {
  const x = t * FF.invEyeRate + fract(id * 0.6180339)
  const n = Math.floor(x)
  const f = x - n
  const h = fastHash2(n, id + 50021) >>> 0
  if (unit(h) >= FF.invEyeOn) return 0
  const st = 0.1 + (0.4 * (h & 255)) / 255
  const on = smoothstep(st, st + 0.06, f) * (1 - smoothstep(st + 0.3, st + 0.38, f))
  const bl = fract(t * (0.17 + (0.1 * ((h >>> 8) & 15)) / 15))
  const blink = 1 - smoothstep(0, 0.03, bl) * (1 - smoothstep(0.05, 0.09, bl))
  return on * blink * smoothstep(FF.invEyeNear, FF.invEyeNear + 12, dist) * (1 - smoothstep(FF.invEyeFar - 30, FF.invEyeFar, dist))
}

export function ffInvIsEye(tile: number, hk1: number): number {
  return tile > FF.invEyeTile && unit(hk1) < FF.invEyeShare ? 1 : 0
}

/** Inverted brightness; needs the traits in s (ffInvTraits, ffInvGroup, lock, gather). Sets s.flash. */
export function ffInvBrightness(data: FireflyData, i: number, t: number, tb: number, activity: number, s: FireflySample): number {
  const o = i * 4
  s.flash = 0
  const act = Math.max(activity, ffWorld.floor)
  const dayDim = 1 - FF.invDayDim * ffWorld.day
  if (ffInvIsEye(data.a[o + 2], s.hk1) > 0.5) {
    const dx = s.homeX - s.camX
    const dz = s.homeZ - s.camZ
    return FF.invEyeGain * dayDim * s.fade * ffEmergence(data.d[o + 2], 1, act) * ffInvEyes(data.e[o + 3], Math.sqrt(dx * dx + dz * dz), t)
  }
  const pale = s.pale
  let v = s.vis
  if (pale > 0.5) {
    const u = ffInvUpwindPhase(s.hk0, s.hk1, t)
    v *= smoothstep(0, 0.12, u) * (1 - smoothstep(0.88, 1, u))
  }
  v = Math.max(v, s.gather * s.fade)
  v *= ffInvVanish(s.grpU, s.grpB, t) * ffInvEventVanish(s.homeX, s.homeZ, (s.hk1 & 15) / 15)
  v *= ffEmergence(data.d[o + 2], s.core, act)
  if (v <= 0) return 0
  const id = data.e[o + 3]
  let f: number
  if (pale > 0.5) {
    f = ffInvGlow(data.c[o], data.c[o + 2], id, tb)
  } else {
    f = ffInvFlash(data.c[o], data.c[o + 2], id, tb)
    if (s.lock > 0) {
      const fg = ffInvFlash(FF.invStepMin * 1.5 + 4 * s.grpB, s.grpU, s.grpU * 16777216, tb)
      f = f * (1 - s.lock) + fg * s.lock
    }
  }
  s.flash = f
  const ember = pale > 0.5 ? FF.invEmberPale : FF.invEmber
  return data.d[o + 3] * (pale > 0.5 ? FF.invPaleGain : FF.invGain) * dayDim * (ember + (1 - ember) * f) * v
}

/** Inverted flight: writes s.x, s.z, returns the height above the terrain (twin of ffInvFlight). */
export function ffInvFlight(data: FireflyData, i: number, t: number, s: FireflySample): number {
  const o = i * 4
  const lane = data.b[o + 2]
  if (ffInvIsEye(data.a[o + 2], s.hk1) > 0.5) {
    s.x = s.homeX
    s.z = s.homeZ
    return FF.invEyeHeight + (0.45 * (s.hk0 & 255)) / 255 + ffWorld.fracture * FF.fractureRise
  }
  const pale = s.pale
  const b1 = (s.hk0 & 255) / 255
  const x = t / (FF.invStepMin + FF.invStepRange * b1) + lane
  const n = Math.floor(x)
  const tau = FF.invStep * (n + smoothstep(0.62, 1, x - n)) + lane * 1.37
  const wx = noise2(tau, lane) + 0.35 * noise2(tau * 2.3 + 7.1, lane + 2.1)
  const wz = noise2(tau + 31.7, lane + 5.3) + 0.35 * noise2(tau * 2.3 - 4.3, lane + 8.9)
  const radius = data.b[o]
  let ox = wx * radius
  let oz = wz * radius
  const lock = s.lock
  if (lock > 0) {
    const xg = t / (FF.invStepMin + FF.invStepRange * s.grpB) + s.grpU * 64
    const ng = Math.floor(xg)
    const tg = FF.invStep * (ng + smoothstep(0.62, 1, xg - ng)) + s.grpU * 97
    const lg = s.grpB * 256
    const gx = noise2(tg, lg) * FF.invLockRadius
    const gz = noise2(tg + 31.7, lg + 5.3) * FF.invLockRadius
    ox = ox * (1 - lock) + gx * lock
    oz = oz * (1 - lock) + gz * lock
  }
  let px = s.homeX + ox
  let pz = s.homeZ + oz
  let h = pale > 0.5 ? data.a[o + 3] + FF.invPaleLift + 1.4 * unit(s.hk1) : 0.12 + (data.a[o + 3] - 0.12) * 0.75
  h += 0.16 * noise2(tau * 0.8 + 11, lane + 3.7)
  h = Math.max(h + FF.jStroke * s.flash, 0.12)
  if (pale > 0.5) {
    const k = FF.invUpwind * (ffInvUpwindPhase(s.hk0, s.hk1, t) - 0.5)
    px -= windState.direction.x * k
    pz -= windState.direction.y * k
  }
  const g = s.gather
  if (g > 0) {
    const ang = 6.2831853 * unit(s.hk1) + t * FF.invOrbit
    const rr = FF.invRingMin + FF.invRingRange * b1 * 2
    px = px * (1 - g) + (s.camX + Math.cos(ang) * rr) * g
    pz = pz * (1 - g) + (s.camZ + Math.sin(ang) * rr) * g
    h = h * (1 - g) + (0.55 + (1.3 * (s.hk1 & 15)) / 15) * g
  }
  s.x = px
  s.z = pz
  return h + ffWorld.fracture * (FF.fractureRise + FF.fractureRiseRange * fract(lane * 0.513))
}

/**
 * Brightness of the full model (garden ↔ Inverted World, twin of the first half of ffEvaluate).
 * Needs s.homeX/homeZ, s.camX/camZ, s.fade, s.vis (cluster × fade), s.core. Sets s.ib, s.pair,
 * the inverted traits, s.flash and s.brightness.
 */
export function ffBrightnessW(data: FireflyData, i: number, t: number, activity: number, s: FireflySample): number {
  const o = i * 4
  const lane = data.b[o + 2]
  const tb = ffBlinkTime(lane, t)
  const ib = ffWorldAt(s.homeX, s.homeZ)
  s.ib = ib
  s.pair = 0
  s.lock = 0
  s.gather = 0
  let bg = 0
  let fg = 0
  if (ib < 1) {
    bg = ffBrightness(data, i, t, activity, s, tb)
    fg = s.flash
  }
  if (ib <= 0) {
    s.flash = fg
    s.brightness = bg
    return bg
  }
  ffInvTraits(data.e[o + 3], s)
  ffInvGroup(s.homeX, s.homeZ, s)
  s.lock = ffInvLock(s.grpU, s.grpB, s.pale, t)
  s.gather = ffInvGather(data.a[o + 2], s.hk0, s.hk1, s.pale)
  const bi = ffInvBrightness(data, i, t, tb, activity, s)
  const fi = s.flash
  s.pair = ffInvIsEye(data.a[o + 2], s.hk1)
  s.flash = fg * (1 - ib) + fi * ib
  s.brightness = bg * (1 - ib) + bi * ib
  return s.brightness
}

/**
 * Position of the full model (twin of the second half of ffEvaluate). Needs what
 * ffBrightnessW needs plus s.ib and s.flash; recomputes the (cheap) inverted traits.
 */
export function ffPositionW(
  data: FireflyData,
  i: number,
  t: number,
  activity: number,
  s: FireflySample,
  ground: (x: number, z: number) => number = terrainHeight,
): void {
  const ib = s.ib
  if (ib <= 0) {
    s.lock = 0
    s.gather = 0
    ffPosition(data, i, t, activity, s, ground)
    return
  }
  const o = i * 4
  ffInvTraits(data.e[o + 3], s)
  ffInvGroup(s.homeX, s.homeZ, s)
  s.lock = ffInvLock(s.grpU, s.grpB, s.pale, t)
  s.gather = ffInvGather(data.a[o + 2], s.hk0, s.hk1, s.pale)
  let h = ffInvFlight(data, i, t, s)
  if (ib < 1) {
    const ix = s.x
    const iz = s.z
    const gh = ffGardenFlight(data, i, t, activity, s)
    s.x = s.x * (1 - ib) + ix * ib
    s.z = s.z * (1 - ib) + iz * ib
    h = gh * (1 - ib) + h * ib
  }
  s.y = ground(s.x, s.z) + h
}
