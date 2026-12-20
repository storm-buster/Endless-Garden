import { Quaternion, Vector3, type Bone } from 'three'
import { startup } from '../../../config/startup'
import { windState } from '../../wind/windState'
import { worldState } from '../../world/worldState'
import { bodyProfile } from '../bodyProfile'
import { characterState } from '../characterState'
import type { ChainKind, CharacterRig } from '../rig'
import type { SecondaryMotion } from '../types'
import { buildBodyCapsules, capsuleSurfaceDistance, updateCapsules, type BodyCapsules } from './capsules'

/**
 * Secondary motion of every rig chain (hair locks, coat tails, dress panels, cape, scarf,
 * chains, pendant): position-based verlet particles, one per chain joint, simulated in
 * WORLD space so the body's own motion (walk, run, turns, jumps, landings) produces the
 * inertia and air drag naturally.
 *
 * Per frame (after the animator posed the body and root.updateMatrixWorld ran):
 *   1. animated rest shape = chain bind offsets x parent bone world matrix; body capsules
 *      from the current bone matrices
 *   2. n equal substeps (<= 1/110 s each, at most MAX_SUB; anchors and capsules are
 *      interpolated from last frame's pose, so low frame rates stay smooth):
 *        verlet (time-corrected) + gravity + air drag vs. own motion + wind/turbulence
 *        + Inverted World drift / unnatural inversion swirl
 *        -> pull toward the rest shape relative to the parent particle (stiffness)
 *        -> segment length -> group sheet spacing -> length -> capsule / ground push-out
 *   3. write back: each chain bone's LOCAL quaternion turns its child toward the
 *      simulated child particle (forward kinematics from the parent's world rotation).
 *
 * Per-step params (stiffness, damping) are defined at the 60 Hz reference rate and
 * converted to the actual substep length, so the look is the same at 20-240 fps.
 * No allocations in update().
 */

const G = 9.81
/** reference rate of the per-step params */
const REF_RATE = 60
const H_MAX = 1 / 110
const MAX_SUB = 6
/** air drag rate (1/s) at drag = 1 / wind = 1 */
const AIR_RATE = 3.2
/** root moved further than this in one frame: teleport -> reset */
const TELEPORT = 2.5

const KIND: Record<ChainKind, { code: number; stiffness: number; damping: number; gravity: number; wind: number; drag: number; radius: number; weightless: number; swirl: number }> = {
  hair: { code: 0, stiffness: 0.08, damping: 0.1, gravity: 1, wind: 1, drag: 1, radius: 0.012, weightless: 0.78, swirl: 0.7 },
  cloth: { code: 1, stiffness: 0.04, damping: 0.08, gravity: 1, wind: 0.8, drag: 1, radius: 0.02, weightless: 0.5, swirl: 1 },
  accessory: { code: 2, stiffness: 0.02, damping: 0.06, gravity: 1, wind: 0.15, drag: 0.4, radius: 0.012, weightless: 0.35, swirl: 0.45 },
}

/** charpose gaits: the root is static, so the air flows past at the gait speed instead */
const VIRTUAL_SPEED: Record<string, number> = { walk: 1.35, run: 3.9, sprint: 6.2 }

export interface SecondarySolver extends SecondaryMotion {
  /** particle positions (world, xyz per particle; particle 0 of each chain is the anchor) */
  readonly x: Float64Array
  /** animated rest positions of the current frame */
  readonly rest: Float64Array
  readonly chainStart: Int32Array
  readonly chainCount: Int32Array
  readonly capsules: BodyCapsules
  /** substeps of the last update */
  lastSteps: number
  /** debug / tests: extra air velocity added to every chain (world m/s) */
  extraAir: Vector3
}

function smooth(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export function createSecondarySolver(rig: CharacterRig): SecondarySolver {
  const chains = rig.chains
  const C = chains.length
  const caps = buildBodyCapsules(rig, bodyProfile(rig.gender))
  const NC = caps.count

  // ---- layout ---------------------------------------------------------------------
  const chainStart = new Int32Array(C)
  const chainCount = new Int32Array(C)
  let P = 0
  for (let c = 0; c < C; c++) {
    chainStart[c] = P
    chainCount[c] = chains[c].bones.length + 1
    P += chainCount[c]
  }
  const parents: Bone[] = chains.map((ch) => ch.parent)
  const bindLocal = new Float64Array(P * 3) // relative to the parent's bind position
  const bindModel = new Float64Array(P * 3)
  const segLen = new Float64Array(P) // distance to the previous particle (0 for anchors)
  const boneOff = new Float64Array(P * 3) // chain bone i: bind offset to its child (points[i+1]-points[i])
  const tipW = new Float64Array(P) // 0 at the anchor .. 1 at the tip
  const pullW = new Float64Array(P) // stiffness falloff along the chain
  const pullStep = new Float64Array(P) // per-substep pull (recomputed per frame)
  const x = new Float64Array(P * 3)
  const xp = new Float64Array(P * 3)
  const restPrev = new Float64Array(P * 3)
  const restCur = new Float64Array(P * 3)
  const allow = new Float64Array(Math.max(1, P * NC)) // per particle x capsule: allowed extra distance

  const cStiff = new Float64Array(C)
  const cDamp = new Float64Array(C)
  const cGrav = new Float64Array(C)
  const cWind = new Float64Array(C)
  const cDrag = new Float64Array(C)
  const cRad = new Float64Array(C)
  const cSuper = new Float64Array(C)
  const cWeightless = new Float64Array(C)
  const cSwirl = new Float64Array(C)
  const cKind = new Uint8Array(C)
  const cCollide = new Uint8Array(C)
  const cMask = new Int32Array(C)
  const cSeed = new Float64Array(C)
  // per-frame chain forces
  const cAir = new Float64Array(C * 3) // air velocity (m/s), already scaled by the wind response
  const cAcc = new Float64Array(C * 3) // extra acceleration (supernatural drift)
  const cG = new Float64Array(C) // effective gravity (m/s^2)
  const cLift = new Float64Array(C) // tip lift (m/s^2)
  const cDampStep = new Float64Array(C)
  const cS = new Float64Array(C) // supernatural amount this frame (0..1)

  for (let c = 0; c < C; c++) {
    const ch = chains[c]
    const p = ch.params
    const k = KIND[p.kind] ?? KIND.cloth
    cKind[c] = k.code
    cStiff[c] = Math.min(1, Math.max(0, p.stiffness ?? k.stiffness))
    cDamp[c] = Math.min(0.95, Math.max(0, p.damping ?? k.damping))
    cGrav[c] = p.gravity ?? k.gravity
    cWind[c] = p.wind ?? k.wind
    cDrag[c] = Math.max(0, p.drag ?? k.drag)
    cRad[c] = Math.max(0, p.radius ?? k.radius)
    cSuper[c] = Math.max(0, p.supernatural ?? 0)
    cWeightless[c] = k.weightless
    cSwirl[c] = k.swirl
    cCollide[c] = p.collide === false ? 0 : 1
    let hsh = 2166136261
    for (let i = 0; i < ch.name.length; i++) hsh = Math.imul(hsh ^ ch.name.charCodeAt(i), 16777619)
    cSeed[c] = ((hsh >>> 0) % 10000) * 0.001 + c * 0.37
    const pb = new Vector3()
    rig.bindPosition(ch.parent, pb)
    const n = chainCount[c]
    const s = chainStart[c]
    for (let j = 0; j < n; j++) {
      const q = ch.points[j]
      const o = (s + j) * 3
      bindModel[o] = q.x
      bindModel[o + 1] = q.y
      bindModel[o + 2] = q.z
      bindLocal[o] = q.x - pb.x
      bindLocal[o + 1] = q.y - pb.y
      bindLocal[o + 2] = q.z - pb.z
      segLen[s + j] = j > 0 ? q.distanceTo(ch.points[j - 1]) : 0
      if (j < n - 1) {
        const nq = ch.points[j + 1]
        boneOff[o] = nq.x - q.x
        boneOff[o + 1] = nq.y - q.y
        boneOff[o + 2] = nq.z - q.z
      }
      const u = n > 1 ? j / (n - 1) : 0
      tipW[s + j] = u
      pullW[s + j] = 1.25 - 0.5 * u
    }
    // capsules near the chain (bind pose) + allowed distances so the rest shape itself is never pushed
    let mask = 0
    for (let ci = 0; ci < NC; ci++) {
      let near = false
      for (let j = 0; j < n; j++) {
        const o = (s + j) * 3
        const d = capsuleSurfaceDistance(caps.bind, ci * 6, caps.ra[ci], caps.rb[ci], bindModel[o], bindModel[o + 1], bindModel[o + 2])
        if (d < 0.3) near = true
        // allowed extra distance beyond the capsule surface: the particle radius, or less if
        // the bind shape is closer (or inside); never below -radius (capsule vanishes)
        const r = Math.max(caps.ra[ci], caps.rb[ci])
        allow[(s + j) * NC + ci] = Math.max(-r, Math.min(cRad[c], d - 1e-4))
      }
      if (near && ci < 31) mask |= 1 << ci
    }
    cMask[c] = cCollide[c] ? mask : 0
  }

  // ---- group sheets (cape, coat tails, skirt panels) -------------------------------
  const pairA: number[] = []
  const pairB: number[] = []
  const pairRest: number[] = []
  const groups = new Map<string, number[]>()
  for (let c = 0; c < C; c++) {
    const g = chains[c].params.group
    if (!g) continue
    if (!groups.has(g)) groups.set(g, [])
    groups.get(g)!.push(c)
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue
    list.sort((a, b) => (chains[a].params.groupIndex ?? a) - (chains[b].params.groupIndex ?? b))
    const links: Array<[number, number]> = []
    const rootGap: number[] = []
    for (let i = 0; i + 1 < list.length; i++) {
      links.push([list[i], list[i + 1]])
      rootGap.push(chains[list[i]].points[0].distanceTo(chains[list[i + 1]].points[0]))
    }
    if (list.length >= 3) {
      // closed ring (skirt around the legs): first and last roots are as close as neighbours
      const sorted = [...rootGap].sort((a, b) => a - b)
      const median = sorted[sorted.length >> 1]
      const a = list[0]
      const b = list[list.length - 1]
      if (chains[a].points[0].distanceTo(chains[b].points[0]) < median * 1.6) links.push([b, a])
    }
    for (const [a, b] of links) {
      const n = Math.min(chainCount[a], chainCount[b])
      for (let j = 1; j < n; j++) {
        pairA.push(chainStart[a] + j)
        pairB.push(chainStart[b] + j)
        pairRest.push(chains[a].points[j].distanceTo(chains[b].points[j]))
      }
    }
  }
  const NP = pairA.length
  const pA = Int32Array.from(pairA)
  const pB = Int32Array.from(pairB)
  const pRest = Float64Array.from(pairRest)

  // ---- scratch (no per-frame allocations) ----------------------------------------
  const capStep = new Float64Array(Math.max(1, NC * 6))
  const _pos = new Vector3()
  const _quat = new Quaternion()
  const _scale = new Vector3()
  const _qw = new Quaternion()
  const _qinv = new Quaternion()
  const _q = new Quaternion()
  const _from = new Vector3()
  const _to = new Vector3()
  const _off = new Vector3()
  const extraAir = new Vector3()
  let hPrev = 1 / REF_RATE
  let needsReset = true
  let lastRootX = 0
  let lastRootY = 0
  let lastRootZ = 0
  let virtX = 0
  let virtY = 0
  let virtZ = 0
  let groundY = -1e9

  function computeRest(out: Float64Array): void {
    for (let c = 0; c < C; c++) {
      const e = parents[c].matrixWorld.elements
      const s = chainStart[c]
      const n = chainCount[c]
      for (let j = 0; j < n; j++) {
        const o = (s + j) * 3
        const lx = bindLocal[o]
        const ly = bindLocal[o + 1]
        const lz = bindLocal[o + 2]
        out[o] = e[0] * lx + e[4] * ly + e[8] * lz + e[12]
        out[o + 1] = e[1] * lx + e[5] * ly + e[9] * lz + e[13]
        out[o + 2] = e[2] * lx + e[6] * ly + e[10] * lz + e[14]
      }
    }
  }

  function snap(): void {
    computeRest(restCur)
    restPrev.set(restCur)
    x.set(restCur)
    xp.set(restCur)
    updateCapsules(caps)
    caps.prev.set(caps.cur)
    hPrev = 1 / REF_RATE
    const e = rig.root.matrixWorld.elements
    lastRootX = e[12]
    lastRootY = e[13]
    lastRootZ = e[14]
    needsReset = false
  }

  /** per-frame forces of every chain: wind + turbulence, Inverted World drift, inversion swirl */
  function computeForces(time: number): void {
    const re = rig.root.matrixWorld.elements
    const rootX = re[12]
    const rootZ = re[14]
    groundY = re[13] - 0.01
    // charpose gaits: static root, the air flows past at the gait speed
    virtX = virtY = virtZ = 0
    const pose = startup.charPose?.name
    if (pose) {
      const sp = VIRTUAL_SPEED[pose] ?? 0
      let fx = -re[8]
      let fz = -re[10]
      const fl = Math.hypot(fx, fz) || 1
      fx /= fl
      fz /= fl
      virtX = fx * sp
      virtZ = fz * sp
      if (pose === 'fall') virtY = -4.5
      else if (pose === 'jump') virtY = 2.5
    }
    const sNat = Math.max(characterState.corrupt, worldState.blend)
    const dirX = windState.direction.x
    const dirZ = windState.direction.y
    const strength = Number.isFinite(windState.strength) ? windState.strength : 0
    const gust = Number.isFinite(windState.gust) ? windState.gust : 0
    const base = strength > 0.001 ? (0.25 + 3.1 * strength) * (1 + 0.9 * gust) : 0
    // stage 1 of the inversion toward the Inverted World: an unnatural wind swirling around the body
    let swirl = 0
    if (worldState.transitioning && worldState.from === 'garden' && worldState.target === 'inverted') {
      swirl = smooth(0.05, 0.6, worldState.t) * (1 - smooth(2.0, 2.7, worldState.t))
    }
    for (let c = 0; c < C; c++) {
      const seed = cSeed[c]
      const o0 = chainStart[c] * 3
      const rx = restCur[o0]
      const rz = restCur[o0 + 2]
      // travelling gust bands along the wind + low-frequency turbulence
      const along = rx * dirX + rz * dirZ
      const band = 0.5 + 0.5 * Math.sin(along * 0.42 - time * 1.55 + seed)
      const turb = 0.5 + 0.35 * band + 0.28 * Math.sin(time * 2.3 + seed * 1.7) * Math.sin(time * 0.87 + seed * 3.1) + 0.08 * Math.sin(time * 6.1 + seed * 7.3)
      const wob = 0.3 * Math.sin(time * 0.63 + seed * 2.3) + 0.17 * Math.sin(time * 1.71 + seed * 4.1)
      const cw = Math.cos(wob)
      const sw = Math.sin(wob)
      const sp = base * turb
      let wx = (dirX * cw - dirZ * sw) * sp
      let wz = (dirX * sw + dirZ * cw) * sp
      let wy = base * 0.14 * Math.sin(time * 1.13 + seed * 2.7)
      let ax = 0
      let ay = 0
      let az = 0
      const s = Math.min(1.5, cSuper[c] * sNat)
      if (s > 0) {
        // now and then the chain drifts AGAINST the wind (slow envelope, per chain)
        const env = 0.5 + 0.5 * Math.sin(time * 0.19 + seed * 5.7) * Math.sin(time * 0.083 + seed)
        const k = 1 - 1.75 * smooth(0.45, 0.8, env) * Math.min(1, s)
        wx *= k
        wy *= k
        wz *= k
        // slow, weightless drift
        ax = 2.2 * s * (Math.sin(time * 0.31 + seed * 1.3) + 0.4 * Math.sin(time * 0.71 + seed * 2.1))
        ay = 0.9 * s * Math.sin(time * 0.23 + seed * 2.9)
        az = 2.2 * s * (Math.sin(time * 0.27 + seed * 3.7) + 0.4 * Math.sin(time * 0.59 + seed * 1.1))
      }
      if (swirl > 0) {
        const dx = rx - rootX
        const dz = rz - rootZ
        const d = Math.hypot(dx, dz) || 1e-3
        const ux = dx / d
        const uz = dz / d
        const ang = Math.atan2(dz, dx)
        const pulse = 0.55 + 0.45 * Math.sin(time * 5.3 + ang * 2 + seed)
        const v = 5 * swirl * pulse * cSwirl[c]
        const breathe = 0.35 * Math.sin(time * 3.1 + seed)
        wx += -uz * v + ux * v * breathe
        wz += ux * v + uz * v * breathe
        wy += v * 0.4 * (0.5 + 0.5 * Math.sin(time * 4.2 + seed * 2))
      }
      const wr = cWind[c]
      cAir[c * 3] = (wx + extraAir.x) * wr
      cAir[c * 3 + 1] = (wy + extraAir.y) * wr
      cAir[c * 3 + 2] = (wz + extraAir.z) * wr
      cAcc[c * 3] = ax
      cAcc[c * 3 + 1] = ay
      cAcc[c * 3 + 2] = az
      const sl = Math.min(1, s)
      cS[c] = sl
      cG[c] = G * cGrav[c] * (1 - cWeightless[c] * sl)
      cLift[c] = cKind[c] === 0 ? 4.5 * sl : 0
    }
  }

  /** one substep of length h; anchors / capsules at blend `alpha` between last and this frame */
  function step(h: number, alpha: number): void {
    const invHPrev = 1 / hPrev
    const h2 = h * h
    const ia = 1 - alpha
    // capsules for this substep
    const cp = caps.prev
    const cc = caps.cur
    for (let i = 0; i < NC * 6; i++) capStep[i] = cp[i] * ia + cc[i] * alpha
    // pass A: integrate, pull toward the rest shape, segment length (root -> tip)
    for (let c = 0; c < C; c++) {
      const s = chainStart[c]
      const n = chainCount[c]
      const o0 = s * 3
      x[o0] = restPrev[o0] * ia + restCur[o0] * alpha
      x[o0 + 1] = restPrev[o0 + 1] * ia + restCur[o0 + 1] * alpha
      x[o0 + 2] = restPrev[o0 + 2] * ia + restCur[o0 + 2] * alpha
      xp[o0] = x[o0]
      xp[o0 + 1] = x[o0 + 1]
      xp[o0 + 2] = x[o0 + 2]
      const damp = cDampStep[c]
      const dragK = AIR_RATE * cDrag[c]
      const airX = AIR_RATE * cAir[c * 3]
      const airY = AIR_RATE * cAir[c * 3 + 1]
      const airZ = AIR_RATE * cAir[c * 3 + 2]
      const g = cG[c]
      const lift = cLift[c]
      const exX = cAcc[c * 3]
      const exY = cAcc[c * 3 + 1]
      const exZ = cAcc[c * 3 + 2]
      for (let j = 1; j < n; j++) {
        const i = s + j
        const o = i * 3
        const q = o - 3
        let vx = (x[o] - xp[o]) * invHPrev
        let vy = (x[o + 1] - xp[o + 1]) * invHPrev
        let vz = (x[o + 2] - xp[o + 2]) * invHPrev
        // velocity limit (dt spikes, teleports the detector missed)
        const v2 = vx * vx + vy * vy + vz * vz
        if (v2 > 900) {
          const k = 30 / Math.sqrt(v2)
          vx *= k
          vy *= k
          vz *= k
        }
        const w = tipW[i]
        const ax = airX - dragK * (vx + virtX) + exX * w
        const ay = airY - dragK * (vy + virtY) - g + lift * w * w + exY * w
        const az = airZ - dragK * (vz + virtZ) + exZ * w
        vx *= damp
        vy *= damp
        vz *= damp
        xp[o] = x[o]
        xp[o + 1] = x[o + 1]
        xp[o + 2] = x[o + 2]
        let px = x[o] + vx * h + ax * h2
        let py = x[o + 1] + vy * h + ay * h2
        let pz = x[o + 2] + vz * h + az * h2
        // pull toward the animated rest shape, relative to the (already solved) parent particle
        const k = pullStep[i]
        if (k > 0) {
          const tx = x[q] + (restPrev[o] - restPrev[q]) * ia + (restCur[o] - restCur[q]) * alpha
          const ty = x[q + 1] + (restPrev[o + 1] - restPrev[q + 1]) * ia + (restCur[o + 1] - restCur[q + 1]) * alpha
          const tz = x[q + 2] + (restPrev[o + 2] - restPrev[q + 2]) * ia + (restCur[o + 2] - restCur[q + 2]) * alpha
          px += (tx - px) * k
          py += (ty - py) * k
          pz += (tz - pz) * k
        }
        // segment length
        const dx = px - x[q]
        const dy = py - x[q + 1]
        const dz = pz - x[q + 2]
        const len = Math.sqrt(dx * dx + dy * dy + dz * dz)
        if (len > 1e-9) {
          const f = segLen[i] / len
          x[o] = x[q] + dx * f
          x[o + 1] = x[q + 1] + dy * f
          x[o + 2] = x[q + 2] + dz * f
        } else {
          x[o] = x[q] + (restCur[o] - restCur[q])
          x[o + 1] = x[q + 1] + (restCur[o + 1] - restCur[q + 1])
          x[o + 2] = x[q + 2] + (restCur[o + 2] - restCur[q + 2])
        }
      }
    }
    // pass B: group sheets keep neighbour spacing (soft, allows folds and flare)
    for (let k = 0; k < NP; k++) {
      const a = pA[k] * 3
      const b = pB[k] * 3
      const dx = x[b] - x[a]
      const dy = x[b + 1] - x[a + 1]
      const dz = x[b + 2] - x[a + 2]
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz)
      if (len < 1e-9) continue
      const r = pRest[k]
      const lo = r * 0.7
      const hi = r * 1.25
      if (len >= lo && len <= hi) continue
      const target = len < lo ? lo : hi
      const f = (0.25 * (len - target)) / len
      x[a] += dx * f
      x[a + 1] += dy * f
      x[a + 2] += dz * f
      x[b] -= dx * f
      x[b + 1] -= dy * f
      x[b + 2] -= dz * f
    }
    // pass C: lengths again, then body capsules and the ground
    for (let c = 0; c < C; c++) {
      const s = chainStart[c]
      const n = chainCount[c]
      const mask = cMask[c]
      const rad = cRad[c]
      for (let j = 1; j < n; j++) {
        const i = s + j
        const o = i * 3
        const q = o - 3
        if (NP > 0) {
          const dx = x[o] - x[q]
          const dy = x[o + 1] - x[q + 1]
          const dz = x[o + 2] - x[q + 2]
          const len = Math.sqrt(dx * dx + dy * dy + dz * dz)
          if (len > 1e-9) {
            const f = segLen[i] / len
            x[o] = x[q] + dx * f
            x[o + 1] = x[q + 1] + dy * f
            x[o + 2] = x[q + 2] + dz * f
          }
        }
        if (mask === 0) continue
        let px = x[o]
        let py = x[o + 1]
        let pz = x[o + 2]
        for (let ci = 0; ci < NC; ci++) {
          if ((mask & (1 << ci)) === 0) continue
          const co = ci * 6
          const ax = capStep[co]
          const ay = capStep[co + 1]
          const az = capStep[co + 2]
          const abx = capStep[co + 3] - ax
          const aby = capStep[co + 4] - ay
          const abz = capStep[co + 5] - az
          const l2 = abx * abx + aby * aby + abz * abz
          let t = l2 > 1e-12 ? ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / l2 : 0
          t = t < 0 ? 0 : t > 1 ? 1 : t
          const cx = ax + abx * t
          const cy = ay + aby * t
          const cz = az + abz * t
          let dx = px - cx
          let dy = py - cy
          let dz = pz - cz
          const R = caps.ra[ci] + (caps.rb[ci] - caps.ra[ci]) * t + allow[i * NC + ci]
          if (R <= 0) continue
          const d2 = dx * dx + dy * dy + dz * dz
          if (d2 >= R * R) continue
          let d = Math.sqrt(d2)
          if (d < 1e-6) {
            // on the axis: push toward the rest position
            dx = restCur[o] - cx
            dy = restCur[o + 1] - cy
            dz = restCur[o + 2] - cz
            d = Math.sqrt(dx * dx + dy * dy + dz * dz)
            if (d < 1e-6) {
              dx = 0
              dy = 0
              dz = 1
              d = 1
            }
          }
          const f = R / d
          px = cx + dx * f
          py = cy + dy * f
          pz = cz + dz * f
        }
        const gy = groundY + rad * 0.5
        if (py < gy) py = gy
        x[o] = px
        x[o + 1] = py
        x[o + 2] = pz
      }
    }
    hPrev = h
  }

  /** chain bones' local quaternions from the particles (FK from each parent's world rotation) */
  function writeBack(): void {
    for (let c = 0; c < C; c++) {
      const ch = chains[c]
      const bones = ch.bones
      const s = chainStart[c]
      parents[c].matrixWorld.decompose(_pos, _quat, _scale)
      _qw.copy(_quat)
      const sc = _scale.x
      const o0 = s * 3
      let bx = restCur[o0]
      let by = restCur[o0 + 1]
      let bz = restCur[o0 + 2]
      for (let i = 0; i < bones.length; i++) {
        const o = (s + i) * 3
        const t = o + 3
        _from.set(boneOff[o], boneOff[o + 1], boneOff[o + 2])
        const fl = _from.length()
        _to.set(x[t] - bx, x[t + 1] - by, x[t + 2] - bz)
        const tl = _to.length()
        if (fl > 1e-9 && tl > 1e-9 && Number.isFinite(tl)) {
          _from.multiplyScalar(1 / fl)
          _qinv.copy(_qw).invert()
          _to.applyQuaternion(_qinv).multiplyScalar(1 / tl)
          _q.setFromUnitVectors(_from, _to)
        } else _q.identity()
        bones[i].quaternion.copy(_q)
        _qw.multiply(_q)
        _off.set(boneOff[o], boneOff[o + 1], boneOff[o + 2]).applyQuaternion(_qw)
        bx += _off.x * sc
        by += _off.y * sc
        bz += _off.z * sc
      }
      if (bones.length) bones[0].updateMatrixWorld(true)
    }
  }

  function finiteState(): boolean {
    for (let c = 0; c < C; c++) {
      const o = (chainStart[c] + chainCount[c] - 1) * 3
      if (!Number.isFinite(x[o]) || !Number.isFinite(x[o + 1]) || !Number.isFinite(x[o + 2])) return false
    }
    return true
  }

  const solver: SecondarySolver = {
    x,
    rest: restCur,
    chainStart,
    chainCount,
    capsules: caps,
    lastSteps: 0,
    extraAir,
    reset() {
      if (C === 0) return
      snap()
      writeBack()
    },
    update(dt: number, time: number) {
      if (C === 0) return
      if (needsReset) snap()
      const re = rig.root.matrixWorld.elements
      const jump = Math.hypot(re[12] - lastRootX, re[13] - lastRootY, re[14] - lastRootZ)
      if (!(jump < TELEPORT)) snap()
      lastRootX = re[12]
      lastRootY = re[13]
      lastRootZ = re[14]
      restPrev.set(restCur)
      computeRest(restCur)
      caps.prev.set(caps.cur)
      updateCapsules(caps)
      const d = Number.isFinite(dt) ? Math.max(0, dt) : 0
      if (d <= 0) {
        // no time passed: keep the particles, follow the anchors
        solver.lastSteps = 0
        for (let c = 0; c < C; c++) {
          const o0 = chainStart[c] * 3
          x[o0] = restCur[o0]
          x[o0 + 1] = restCur[o0 + 1]
          x[o0 + 2] = restCur[o0 + 2]
        }
        writeBack()
        return
      }
      let n = Math.ceil(d / H_MAX - 1e-6)
      let h = d / Math.max(1, n)
      if (n > MAX_SUB) {
        // long frame / dt spike: simulate at most MAX_SUB full steps (time is dropped)
        n = MAX_SUB
        h = H_MAX
      }
      n = Math.max(1, n)
      computeForces(time)
      const e = h * REF_RATE
      for (let c = 0; c < C; c++) {
        cDampStep[c] = Math.pow(1 - cDamp[c], e)
        // weightless hair / cloth in the Inverted World: looser, so the drift reads
        const st = cStiff[c] * (1 - 0.6 * cS[c])
        const s = chainStart[c]
        for (let j = 0; j < chainCount[c]; j++) {
          const k = Math.min(0.95, st * pullW[s + j])
          pullStep[s + j] = k > 0 ? 1 - Math.pow(1 - k, e) : 0
        }
      }
      for (let k = 1; k <= n; k++) step(h, k / n)
      solver.lastSteps = n
      if (!finiteState()) snap()
      writeBack()
    },
    dispose() {
      // nothing GPU-side; the bones belong to the rig
    },
  }
  return solver
}
