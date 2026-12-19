import type { Color, Vector3, Vector4 } from 'three'
import { terrainHeight } from '../terrain/heightField'
import {
  FF,
  FF_RING_MAX,
  createSample,
  effectiveActivity,
  ffBrightnessW,
  ffCluster,
  ffInvGather,
  ffInvTraits,
  ffPositionW,
  ffWorld,
  ffWorldAt,
  type FireflyData,
} from './fireflyModel'

/**
 * Firefly light proxies without point lights.
 *
 * Every frame the picker evaluates the firefly model (the exact CPU twin of the vertex
 * shader) for a subset of near-layer fireflies around the camera and keeps the K best,
 * scored by brightness × proximity × "in view". Their positions and current brightness
 * go to `uFireflyLights` (consumed by egFireflyIrradiance in every garden material).
 *
 * Continuity: the intensity written for a selected firefly is scaled by
 * (1 − s_{K+1} / s_i), where s_{K+1} is the best *rejected* score. A firefly entering or
 * leaving the selection therefore does so at zero intensity — no popping on the flowers.
 *
 * Cost control (branch and bound, result identical to an exhaustive search; the unit tests
 * compare it with `exhaustive: true`, which scores every candidate and checks every bound):
 *   pass 1  per candidate: wrapped home, cached cluster visibility, a disc that certainly
 *           contains the firefly (around the last exact position, radius = max speed ×
 *           elapsed time, or if that is stale around the home, radius = max wander + drift),
 *           the distance and "in view" bounds over that disc, and only then the exact
 *           (noise-free) brightness. Their product bounds the score.
 *   pass 2  exact positions (noise-heavy) only while a bound can still beat the best
 *           rejected score: first the K+1 largest bounds, then any remaining contender.
 * Ranking uses a local plane fit of the terrain; the K winners get the exact height.
 */
export interface FireflyLightSettings {
  /** number of light slots to fill (0..WORLD.maxFireflyLights) */
  lights: number
  /** search radius around the camera (m) */
  radius?: number
  /** light intensity per unit firefly brightness */
  gain?: number
  /** max number of near-layer fireflies that may become lights (bounds the CPU cost) */
  maxCandidates?: number
  /** testing: score every candidate exactly, without the bounds (reference for the pruned search) */
  exhaustive?: boolean
}

/** |egNoise| ≤ NOISE_MAX and |∂egNoise/∂x| ≤ NOISE_SLOPE (checked in the unit tests). */
export const NOISE_MAX = 1.1
export const NOISE_SLOPE = 3.2
/** max breeze drift (m): (strength 0.6 + gust 1) × (0.35 + 0.25 × 2) */
const DRIFT_MAX = 1.4
/** max drift speed (m/s): breeze waves (≤ 1.6/s), gust fronts (≤ 0.9/s), own motion through the field */
const DRIFT_SPEED = 2.5
/** Inverted World: max d(tau)/dt of the stepped wander (smoothstep(0.62, 1) over the shortest step) */
const INV_TAU_SPEED = (FF.invStep * 1.5) / (0.38 * FF.invStepMin)
/** Inverted World: pale lights' upwind glide (half span m, max speed m/s) */
const INV_UPWIND_REACH = FF.invUpwind * 0.5
const INV_UPWIND_SPEED = FF.invUpwind * FF.invUpwindRate * 1.3

export class FireflyLightPicker {
  readonly data: FireflyData
  readonly k: number
  readonly radius: number
  gain: number
  private readonly exhaustive: boolean
  /** CPU time of the last update (ms) and a smoothed average */
  lastMs = 0
  avgMs = 0
  /** number of slots with w > 0 after the last update */
  active = 0
  /** diagnostics of the last update */
  inRange = 0
  candidates = 0
  evaluated = 0
  /** reference mode only: exact scores above their pruning bound in the last update (must be 0) */
  boundViolations = 0
  /** particle index per slot after the last update (-1 = empty) */
  readonly selected: Int32Array

  private readonly ids: Int32Array
  /** the candidates' parameters, in candidate order */
  private readonly sub: FireflyData
  private readonly homeU: Float64Array
  private readonly homeV: Float64Array
  /** max horizontal distance from home (wander + drift) */
  private readonly reach: Float64Array
  /** max horizontal speed (m/s) */
  private readonly vmax: Float64Array
  /** the same bounds for the Inverted World motion (stepped wander, lockstep groups) */
  private readonly reachInv: Float64Array
  private readonly vmaxInv: Float64Array
  /** world blend of the last exact evaluation (the cached position is only valid for the same blend) */
  private readonly lastIb: Float32Array
  private readonly candIb: Float64Array
  private readonly topIb: Float64Array
  private readonly tileX: Int32Array
  private readonly tileZ: Int32Array
  private readonly cacheVis: Float32Array
  private readonly cacheCore: Float32Array
  /** last exact evaluation: time and horizontal offset from home */
  private readonly lastT: Float64Array
  private readonly lastOX: Float64Array
  private readonly lastOZ: Float64Array
  // pass-1 candidates
  private readonly cand: Int32Array
  private readonly candBound: Float64Array
  private readonly candB: Float64Array
  private readonly candFlash: Float64Array
  private readonly candHX: Float64Array
  private readonly candHZ: Float64Array
  /** reference mode: the bound of each candidate (0 = the pruned search drops it) */
  private readonly candRef: Float64Array
  private readonly first: Int32Array
  // best K+1, sorted by score (descending)
  private readonly topScore: Float64Array
  private readonly topIdx: Int32Array
  private readonly topB: Float64Array
  private readonly topX: Float64Array
  private readonly topY: Float64Array
  private readonly topZ: Float64Array
  private readonly s = createSample()
  private facingMix = 1
  // local plane fit of the terrain around the camera (ranking only)
  private planeX = 0
  private planeZ = 0
  private planeH = 0
  private planeGX = 0
  private planeGZ = 0
  private readonly planeGround = (x: number, z: number) =>
    this.planeH + this.planeGX * (x - this.planeX) + this.planeGZ * (z - this.planeZ)

  constructor(data: FireflyData, settings: FireflyLightSettings) {
    this.data = data
    this.k = Math.max(0, Math.floor(settings.lights))
    this.radius = settings.radius ?? 8.5
    this.gain = settings.gain ?? 1.8
    this.exhaustive = settings.exhaustive ?? false
    const n = Math.min(data.near.length, settings.maxCandidates ?? 1000)
    // the near list is in emergence order: the first ones are also the first to appear
    this.ids = data.near.slice(0, n)
    // compact copy of the candidates' parameters (contiguous, cache friendly); the model
    // functions read the original particle id from e.w, so results are unchanged
    const sub: FireflyData = {
      count: n,
      a: new Float32Array(n * 4),
      b: new Float32Array(n * 4),
      c: new Float32Array(n * 4),
      d: new Float32Array(n * 4),
      e: new Float32Array(n * 4),
      near: new Int32Array(0),
    }
    for (let j = 0; j < n; j++) {
      const src = this.ids[j] * 4
      for (const key of ['a', 'b', 'c', 'd', 'e'] as const) sub[key].set(data[key].subarray(src, src + 4), j * 4)
    }
    this.sub = sub
    this.homeU = new Float64Array(n)
    this.homeV = new Float64Array(n)
    this.reach = new Float64Array(n)
    this.vmax = new Float64Array(n)
    this.reachInv = new Float64Array(n)
    this.vmaxInv = new Float64Array(n)
    for (let j = 0; j < n; j++) {
      const o = j * 4
      this.homeU[j] = sub.a[o] * sub.a[o + 2]
      this.homeV[j] = sub.a[o + 1] * sub.a[o + 2]
      const wander = sub.b[o]
      const rate = sub.b[o + 1]
      // wander offset = radius × (n1 + 0.35 n2) per axis
      this.reach[j] = wander * 1.35 * NOISE_MAX * Math.SQRT2 + DRIFT_MAX
      // d/dt: radius × rate × (1 + pauseDepth) × (1 + 0.35 × 2.3) × slope, per axis
      this.vmax[j] = wander * rate * (1 + FF.pauseDepth) * (1 + 0.35 * 2.3) * NOISE_SLOPE * Math.SQRT2 + DRIFT_SPEED
      // Inverted World: own stepped wander or the group's lockstep moves (radius invLockRadius, one octave)
      this.reachInv[j] = Math.max(this.reach[j], Math.max(wander * 1.35, FF.invLockRadius) * NOISE_MAX * Math.SQRT2 + DRIFT_MAX)
      this.vmaxInv[j] =
        Math.max(wander * (1 + 0.35 * 2.3), FF.invLockRadius) * INV_TAU_SPEED * NOISE_SLOPE * Math.SQRT2 + DRIFT_SPEED
    }
    this.lastIb = new Float32Array(n)
    this.candIb = new Float64Array(n)
    this.tileX = new Int32Array(n).fill(0x7fffffff)
    this.tileZ = new Int32Array(n).fill(0x7fffffff)
    this.cacheVis = new Float32Array(n)
    this.cacheCore = new Float32Array(n)
    this.lastT = new Float64Array(n).fill(Number.NEGATIVE_INFINITY)
    this.lastOX = new Float64Array(n)
    this.lastOZ = new Float64Array(n)
    this.cand = new Int32Array(n)
    this.candBound = new Float64Array(n)
    this.candB = new Float64Array(n)
    this.candFlash = new Float64Array(n)
    this.candHX = new Float64Array(n)
    this.candHZ = new Float64Array(n)
    this.candRef = new Float64Array(this.exhaustive ? n : 0)
    const m = this.k + 1
    this.first = new Int32Array(m)
    this.topScore = new Float64Array(m)
    this.topIdx = new Int32Array(m)
    this.topB = new Float64Array(m)
    this.topX = new Float64Array(m)
    this.topY = new Float64Array(m)
    this.topZ = new Float64Array(m)
    this.topIb = new Float64Array(m)
    this.selected = new Int32Array(Math.max(1, this.k)).fill(-1)
  }

  /** proximity weight: ~1 nearby, soft falloff, 0 beyond the search radius */
  private proximity(d: number): number {
    const r = this.radius
    const t = Math.min(1, Math.max(0, (d - (r - 3)) / 3))
    return (1 - t * t * (3 - 2 * t)) / (1 + (d * d) / 16)
  }

  /**
   * "in view" weight from the cosine between the horizontal view direction and the
   * direction to the firefly: 0 behind/beside the viewer (lights there are never seen),
   * 1 inside the view. Blended toward 1 when looking almost straight up or down.
   */
  private facing(cos: number): number {
    const f = Math.min(1, Math.max(0, (cos + 0.2) / 0.8))
    return 1 - this.facingMix * (1 - f * f * (3 - 2 * f))
  }

  private insert(score: number, i: number, b: number, x: number, y: number, z: number, ib: number): void {
    let p = this.k
    if (score <= this.topScore[p]) return
    while (p > 0 && this.topScore[p - 1] < score) {
      this.topScore[p] = this.topScore[p - 1]
      this.topIdx[p] = this.topIdx[p - 1]
      this.topB[p] = this.topB[p - 1]
      this.topX[p] = this.topX[p - 1]
      this.topY[p] = this.topY[p - 1]
      this.topZ[p] = this.topZ[p - 1]
      this.topIb[p] = this.topIb[p - 1]
      p--
    }
    this.topScore[p] = score
    this.topIdx[p] = i
    this.topB[p] = b
    this.topX[p] = x
    this.topY[p] = y
    this.topZ[p] = z
    this.topIb[p] = ib
  }

  /** exact evaluation of candidate c (pass 2) */
  private evaluate(c: number, time: number, realTime: number, activity: number, cam: Vector3, fx: number, fz: number): void {
    const s = this.s
    const j = this.cand[c]
    s.homeX = this.candHX[c]
    s.homeZ = this.candHZ[c]
    s.camX = cam.x
    s.camZ = cam.z
    s.flash = this.candFlash[c]
    s.ib = this.candIb[c]
    ffPositionW(this.sub, j, time, activity, s, this.planeGround)
    this.evaluated++
    this.lastT[j] = realTime
    // the cached offset is only reusable while nothing outruns the speed bound (see pass 1)
    this.lastIb[j] = s.gather > 0 || ffWorld.fracture > 0 ? -1 : s.ib
    this.lastOX[j] = s.x - s.homeX
    this.lastOZ[j] = s.z - s.homeZ
    const dx = s.x - cam.x
    const dy = s.y - cam.y
    const dz = s.z - cam.z
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
    const dh = Math.sqrt(dx * dx + dz * dz)
    const wf = this.facing(dh > 1e-6 ? (dx * fx + dz * fz) / dh : 1)
    const b = this.candB[c]
    const score = b * this.proximity(d) * wf
    // reference mode: every exact score must respect the bound the pruned search would use
    if (this.exhaustive && score > this.candRef[c] * (1 + 1e-9) + 1e-12) this.boundViolations++
    this.insert(score, j, b, s.x, s.y, s.z, s.ib)
  }

  /**
   * Fills `lights` (xyz = position, w = intensity; unused slots w = 0) and `color`.
   * `palette` = [yellow-green, warm yellow, amber] (linear) — the shader's colours;
   * `invPalette` = [crimson, pale white, burgundy] (linear light colours of the Inverted World).
   * `time` is the model clock (the freezable firefly clock); `realTime` the wall clock that
   * bounds the motion since the last exact evaluation (defaults to `time`).
   * The Inverted World state comes from `ffWorld` (fireflyModel.ts).
   */
  update(
    time: number,
    activity: number,
    cam: Vector3,
    forward: Vector3,
    lights: Vector4[],
    color: Color,
    palette: readonly Color[],
    invPalette: readonly Color[] = palette,
    realTime: number = time,
  ): number {
    const t0 = performance.now()
    const k = this.k
    this.active = 0
    this.inRange = 0
    this.candidates = 0
    this.evaluated = 0
    this.boundViolations = 0
    this.selected.fill(-1)
    if (k === 0 || effectiveActivity(activity) <= 0.002) {
      for (let i = 0; i < lights.length; i++) lights[i].set(0, -1000, 0, 0)
      this.finish(t0)
      return 0
    }
    const sub = this.sub
    const s = this.s
    const cx = cam.x
    const cz = cam.z
    const R = this.radius
    const L = FF.nearTile
    const half = 0.5 * L
    // Inverted World present at all / settled (one blend everywhere) / anything that moves
    // the lights faster than their bounds (fracture: changing pause depth)
    const inv = ffWorld.outer > 0 || ffWorld.inner > 0
    const settled = ffWorld.outer === ffWorld.inner
    const fracturing = ffWorld.fracture > 0

    // horizontal view direction (looking straight down: everything counts as in view)
    let fx = forward.x
    let fz = forward.z
    const fl = Math.sqrt(fx * fx + fz * fz)
    this.facingMix = smooth(0.1, 0.35, fl)
    if (fl > 1e-6) {
      fx /= fl
      fz /= fl
    }

    // terrain plane around the camera (ranking only)
    this.planeX = cx
    this.planeZ = cz
    this.planeH = terrainHeight(cx, cz)
    this.planeGX = (terrainHeight(cx + 2, cz) - terrainHeight(cx - 2, cz)) / 4
    this.planeGZ = (terrainHeight(cx, cz + 2) - terrainHeight(cx, cz - 2)) / 4

    // ---- pass 1: exact brightness, bounded position
    // camera position inside its wrap tile (the per-particle wrap is then a compare)
    const kcx = Math.floor(cx / L)
    const kcz = Math.floor(cz / L)
    const cu = cx - kcx * L
    const cv = cz - kcz * L
    const ids = this.ids
    const ex = this.exhaustive
    let nCand = 0
    for (let j = 0; j < ids.length; j++) {
      // wrapped home relative to the camera, in [-L/2, L/2) (same result as ffHome)
      let rx = this.homeU[j] - cu
      let rz = this.homeV[j] - cv
      let tx = -kcx
      let tz = -kcz
      if (rx < -half) {
        rx += L
        tx++
      } else if (rx >= half) {
        rx -= L
        tx--
      }
      if (rz < -half) {
        rz += L
        tz++
      } else if (rz >= half) {
        rz -= L
        tz--
      }
      // Inverted World: the firefly's blend and how far its motion can take it
      let reach = this.reach[j]
      let vmax = this.vmax[j]
      let ib = 0
      let g = 0
      if (inv) {
        ib = settled ? ffWorld.outer : ffWorldAt(cx + rx, cz + rz)
        if (ib > 0) {
          ffInvTraits(sub.e[j * 4 + 3], s)
          g = ffInvGather(sub.a[j * 4 + 2], s.hk0, s.hk1, s.pale)
          reach = this.reachInv[j] + (s.pale > 0.5 ? INV_UPWIND_REACH : 0)
          vmax = this.vmaxInv[j] + (s.pale > 0.5 ? INV_UPWIND_SPEED : 0)
        }
      }
      // disc around the home (gatherers: between the home and the ring round the viewer;
      // a gatherer only partly converted (ib < 1) is pulled by g × ib)
      let px = rx
      let pz = rz
      let pr = reach
      const ge = g * ib
      if (ge > 0) {
        px = rx * (1 - ge)
        pz = rz * (1 - ge)
        pr = (1 - ge) * reach + ge * FF_RING_MAX
      }
      const lim = R + pr
      const d2 = rx * rx + rz * rz
      // (reference mode keeps what the pruned search drops, with a zero bound: kept = false)
      let kept = px * px + pz * pz <= lim * lim
      if (!kept && !ex) continue
      this.inRange++
      // world-anchored cluster visibility, cached per wrap tile
      if (tx !== this.tileX[j] || tz !== this.tileZ[j]) {
        ffCluster(cx + rx, cz + rz, sub.e[j * 4], s)
        this.tileX[j] = tx
        this.tileZ[j] = tz
        this.cacheVis[j] = s.vis
        this.cacheCore[j] = s.core
        this.lastT[j] = Number.NEGATIVE_INFINITY
      }
      const vis = this.cacheVis[j]
      if (vis <= 0 && g <= 0) continue

      // the cheap geometric tests come before the brightness (all are pure filters)
      // disc that certainly contains the firefly (horizontally): around the last exact
      // position when that is recent enough and still valid (same blend, no gather, no fracture)
      if (g <= 0 && !fracturing && (ib === 0 || ib === 1) && this.lastIb[j] === ib) {
        const unc = Math.abs(realTime - this.lastT[j]) * vmax
        if (unc < reach) {
          px = rx + this.lastOX[j]
          pz = rz + this.lastOZ[j]
          pr = unc
        }
      }
      const dc = Math.sqrt(px * px + pz * pz)
      if (dc - pr > R) {
        if (!ex) continue
        kept = false
      }
      // best "in view" weight over the disc: cos(max(0, θ − α)), cos θ = along, sin α = pr / dc
      let cosBound = 1
      if (dc > pr) {
        const ca = Math.min(1, Math.max(-1, (px * fx + pz * fz) / dc))
        const sa = pr / dc
        const cr = Math.sqrt(1 - sa * sa)
        cosBound = ca >= cr ? 1 : ca * cr + Math.sqrt(1 - ca * ca) * sa
      }
      const facingBound = this.facing(cosBound)
      if (facingBound <= 0) {
        if (!ex) continue
        kept = false
      }

      const fade = 1 - smooth(FF.fadeStart, FF.fadeEnd, Math.sqrt(d2) / L)
      if (fade <= 0) continue
      s.vis = vis * fade
      if (s.vis <= 0 && g <= 0) continue
      s.fade = fade
      s.homeX = cx + rx
      s.homeZ = cz + rz
      s.camX = cx
      s.camZ = cz
      s.core = this.cacheCore[j]
      const b = ffBrightnessW(sub, j, time, activity, s)
      if (b <= 0) continue
      this.cand[nCand] = j
      const bound = kept ? b * this.proximity(Math.max(0, dc - pr)) * facingBound : 0
      this.candBound[nCand] = ex ? Number.POSITIVE_INFINITY : bound
      if (ex) this.candRef[nCand] = bound
      this.candB[nCand] = b
      this.candFlash[nCand] = s.flash
      this.candHX[nCand] = s.homeX
      this.candHZ[nCand] = s.homeZ
      this.candIb[nCand] = s.ib
      nCand++
    }
    this.candidates = nCand

    // ---- pass 2: exact positions while a bound can still win
    this.topScore.fill(0)
    // 2a: the K+1 largest bounds first (raises the bar quickly)
    const m = k + 1
    let nFirst = 0
    for (let c = 0; c < nCand; c++) {
      const bound = this.candBound[c]
      if (nFirst === m && bound <= this.candBound[this.first[m - 1]]) continue
      let p = nFirst < m ? nFirst++ : m - 1
      while (p > 0 && this.candBound[this.first[p - 1]] < bound) {
        this.first[p] = this.first[p - 1]
        p--
      }
      this.first[p] = c
    }
    for (let f = 0; f < nFirst; f++) {
      const c = this.first[f]
      this.evaluate(c, time, realTime, activity, cam, fx, fz)
      this.candBound[c] = -1
    }
    // 2b: every remaining contender (the bar only rises, so skipping is exact)
    for (let c = 0; c < nCand; c++) {
      if (this.candBound[c] > this.topScore[k]) this.evaluate(c, time, realTime, activity, cam, fx, fz)
    }

    // ---- output, with the continuity scaling
    const rejected = this.topScore[k]
    let wr = 0
    let wg = 0
    let wb = 0
    let wsum = 0
    for (let slot = 0; slot < lights.length; slot++) {
      if (slot >= k || this.topScore[slot] <= 0) {
        lights[slot].set(0, -1000, 0, 0)
        continue
      }
      const j = this.topIdx[slot]
      const x = this.topX[slot]
      const z = this.topZ[slot]
      const y = this.topY[slot] - this.planeGround(x, z) + terrainHeight(x, z)
      const w = this.gain * this.topB[slot] * (1 - rejected / this.topScore[slot])
      lights[slot].set(x, y, z, w)
      this.selected[slot] = this.ids[j]
      if (w > 0) this.active++
      // colour of this firefly (same palette logic as the shader)
      const key = sub.d[j * 4]
      let r: number
      let gg: number
      let bb: number
      if (key < FF.amberKey) {
        const mix = Math.pow(key / FF.amberKey, 1.3)
        r = palette[0].r + (palette[1].r - palette[0].r) * mix
        gg = palette[0].g + (palette[1].g - palette[0].g) * mix
        bb = palette[0].b + (palette[1].b - palette[0].b) * mix
      } else {
        r = palette[2].r
        gg = palette[2].g
        bb = palette[2].b
      }
      const ib = this.topIb[slot]
      if (ib > 0) {
        // Inverted World: crimson (→ burgundy) or the pale lights' cold white
        ffInvTraits(sub.e[j * 4 + 3], s)
        const q = key * key
        const ir = s.pale > 0.5 ? invPalette[1].r : invPalette[0].r + (invPalette[2].r - invPalette[0].r) * q
        const ig = s.pale > 0.5 ? invPalette[1].g : invPalette[0].g + (invPalette[2].g - invPalette[0].g) * q
        const ibb = s.pale > 0.5 ? invPalette[1].b : invPalette[0].b + (invPalette[2].b - invPalette[0].b) * q
        r += (ir - r) * ib
        gg += (ig - gg) * ib
        bb += (ibb - bb) * ib
      }
      wr += r * w
      wg += gg * w
      wb += bb * w
      wsum += w
    }
    if (wsum > 1e-6) color.setRGB(wr / wsum, wg / wsum, wb / wsum)
    this.finish(t0)
    return this.active
  }

  private finish(t0: number): void {
    this.lastMs = performance.now() - t0
    this.avgMs += (this.lastMs - this.avgMs) * 0.05
  }
}

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}
