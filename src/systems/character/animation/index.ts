import { Euler, Quaternion, SkeletonHelper, Vector3, type Bone } from 'three'
import { startup } from '../../../config/startup'
import { useGardenStore } from '../../../stores/useGardenStore'
import { cameraState } from '../../camera/cameraState'
import { environmentState } from '../../lighting/environment'
import { terrainHeight } from '../../terrain/heightField'
import { characterEvents, characterState as cs } from '../characterState'
import type { BoneName, CharacterRig } from '../rig'
import type { Animator } from '../types'
import {
  angleDiff, BouncySpring, clamp, createRandom, dutyFactor, footCycle, fract, lerp, runWeight, smoothstep, solveTwoBone,
  sprintWeight, Spring, strideLength, type FootSample,
} from './animMath'

/**
 * Procedural skeletal animator (one per character). No clips: a parametric gait (stride
 * matched to speed, duty factor / lift / bob blended continuously from walk to sprint),
 * world-locked idle feet with pivot steps, two-bone leg IK on the terrain, airborne /
 * landing poses, sword draw / sheathe, look-at with eyes, blinking and contextual idle
 * actions. Everything is blended with critically damped springs.
 *
 * Frames: every bone's bind rotation is identity in model space (rig.ts), the model faces
 * -Z with its right side +X. Signs used below: +X rotation swings a hanging limb forward
 * but tilts an upright bone (spine, head) backward (= look up); +Y turns toward the left
 * (-X); +Z rolls the top toward the left (-X).
 */

const GAIT_SPEED: Record<string, number> = { walk: 1.5, run: 4.3, sprint: 7.2 }
const GARDEN_ACTIONS = ['skyGaze', 'butterfly', 'examineSword', 'touchFlower', 'fireflies', 'adjustClothing', 'moonGaze'] as const
const INVERTED_ACTIONS = ['examineCorruptSword', 'crimsonMoon', 'glowingHand', 'headTilt', 'watchShadows', 'energyPulse'] as const
const ALL_ACTIONS: readonly string[] = [...GARDEN_ACTIONS, ...INVERTED_ACTIONS]
const FINGERS = ['index', 'middle', 'ring', 'pinky'] as const

const X = new Vector3(1, 0, 0)
const Y = new Vector3(0, 1, 0)
const Z = new Vector3(0, 0, 1)

interface LockFoot {
  x: number
  z: number
  yaw: number
  stepping: boolean
  t: number
  dur: number
  fx: number
  fz: number
  fyaw: number
  tx: number
  tz: number
  tyaw: number
  scuff: boolean
}

export function createAnimator(rig: CharacterRig): Animator {
  const Bn = rig.bones
  const R = rig.rest
  const female = rig.gender === 'female'
  const rand = createRandom(female ? 0x51f00d : 0x3a7c11)
  const H = R.head.y / 1.575
  const thigh = R.upperLegR.distanceTo(R.lowerLegR)
  const shin = R.lowerLegR.distanceTo(R.footR)
  const legLen = thigh + shin
  const ankleH = R.footR.y
  const ballFwd = R.footR.z - R.toesR.z
  const ballUp = R.footR.y - R.toesR.y
  const heelBack = 0.065 * H
  const hipOff = [new Vector3().subVectors(R.upperLegL, R.hips), new Vector3().subVectors(R.upperLegR, R.hips)]
  const armDirR = new Vector3().subVectors(R.lowerArmR, R.upperArmR).normalize()
  const armDirL = new Vector3(-armDirR.x, armDirR.y, armDirR.z)
  // elbow flexion axes (forearm toward -Z), finger curl axes (toward the palm), thumb curl axes
  const elbowAxR = new Vector3().crossVectors(armDirR, new Vector3(0, 0, -1)).normalize()
  const elbowAxL = new Vector3().crossVectors(armDirL, new Vector3(0, 0, -1)).normalize()
  const curlAxR = new Vector3(0, 0, -1)
  const curlAxL = new Vector3(0, 0, 1)
  // P4: right palm normal (toward the thigh at bind) = thumb x arm; rotating the hand about it by
  // a positive angle is ulnar deviation (fingers toward the little-finger side, blade tip down)
  const palmNR = new Vector3().crossVectors(new Vector3(0, 0, -1), armDirR).normalize()
  const thumbAxR = armDirR.clone().negate()
  const thumbAxL = armDirL.clone()

  // ---- springs / state ----------------------------------------------------------
  const moveW = new Spring(0)
  const runW = new Spring(0)
  const sprintW = new Spring(0)
  const airW = new Spring(0)
  const speedS = new Spring(0)
  const accelLean = new Spring(0)
  const bank = new Spring(0)
  const hipsDrop = new Spring(0)
  const landComp = new BouncySpring()
  const corruptS = new Spring(0)
  const lookYaw = new Spring(0)
  const lookPitch = new Spring(0)
  const eyeYaw = new Spring(0)
  const eyePitch = new Spring(0)
  const actionW = new Spring(0)
  const swordHold = new Spring(1)
  const reachW = new Spring(0)
  const swayS = new Spring(0)
  let phase = 0
  let prevSpeed = 0
  // P4: last root position, the gait phase advances by the distance actually travelled
  let prevRootX = 0
  let prevRootZ = 0
  let prevRootValid = false
  let lastTime = -1
  let jumpT = 10
  let landT = 10
  let landStrength = 0
  let evCursor = characterEvents.seq
  // sword action
  let swordAction: '' | 'draw' | 'sheathe' = ''
  let swordActT = 0
  let swordInHand = cs.swordInHand
  let swordT = cs.swordT
  let swordSocketDone = false
  // idle actions
  let action = ''
  let shownAction = ''
  let actionT = 0
  let actionDur = 0
  let nextActionAt = 7 + rand() * 4
  let lastAction = ''
  let wasIdleTime = 0
  // glances / blinking
  let glanceYaw = 0
  let glancePitch = 0
  let nextGlance = 2
  let saccadeX = 0
  let saccadeY = 0
  let nextSaccade = 0.8
  let blinkT = 1
  let nextBlink = 2 + rand() * 3
  let doubleBlink = false
  // idle foot lock (world)
  const lock: [LockFoot, LockFoot] = [0, 1].map(() => ({ x: 0, z: 0, yaw: 0, stepping: false, t: 0, dur: 0.34, fx: 0, fz: 0, fyaw: 0, tx: 0, tz: 0, tyaw: 0, scuff: false })) as [LockFoot, LockFoot]
  let lockActive = false
  const planted: [boolean, boolean] = [true, true]
  const prevStance: [boolean, boolean] = [true, true]

  // ---- scratch (no per-frame allocations) ---------------------------------------
  const euler = new Euler()
  const q1 = new Quaternion()
  const q2 = new Quaternion()
  const q3 = new Quaternion()
  const rootQ = new Quaternion()
  const rootPos = new Vector3()
  const v1 = new Vector3()
  const v2 = new Vector3()
  const v3 = new Vector3()
  const pole = new Vector3()
  const pa = new Vector3()
  const pb = new Vector3()
  const pc = new Vector3()
  const rotA = new Quaternion()
  const rotB = new Quaternion()
  const parentQ = new Quaternion()
  const upperQ = new Quaternion()
  const midQ = new Quaternion()
  const footQ = new Quaternion()
  const fkUpper = new Quaternion()
  const fkMid = new Quaternion()
  const fkHand = new Quaternion()
  const hipsQ = new Quaternion()
  const hipsPos = new Vector3()
  const sample: FootSample = { stance: true, s: 0, u: 0, lift: 0 }
  const footTarget = [new Vector3(), new Vector3()]
  const footPitch = [0, 0]
  const footRoll = [0, 0]
  const footYaw = [0, 0]
  const toeBend = [0, 0]
  const handTarget = new Vector3()
  const lookPoint = new Vector3()

  let helper: SkeletonHelper | null = null
  const wantHelper = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('charbones') === '1'

  const rot = (name: BoneName, x: number, y: number, z: number, order: 'XYZ' | 'YXZ' | 'ZXY' = 'YXZ'): Quaternion =>
    Bn[name].quaternion.setFromEuler(euler.set(x, y, z, order))
  const toWorld = (mx: number, my: number, mz: number, out: Vector3): Vector3 => out.set(mx, my, mz).applyQuaternion(rootQ).add(rootPos)
  const worldPos = (b: Bone, out: Vector3): Vector3 => out.setFromMatrixPosition(b.matrixWorld)
  const worldQ = (b: Bone, out: Quaternion): Quaternion => out.setFromRotationMatrix(b.matrixWorld)

  function resetBind(): void {
    for (const b of rig.list) {
      if (b.name in R) b.quaternion.identity()
    }
    Bn.hips.position.copy(R.hips)
  }

  function snapState(): void {
    swordInHand = cs.swordInHand
    swordT = cs.swordT
    swordAction = ''
    swordHold.snap(swordInHand ? 1 : 0)
    reachW.snap(0)
    lockActive = false
    for (let i = 0; i < 2; i++) {
      idleSpot(i as 0 | 1, v1)
      footTarget[i].set(v1.x, terrainHeight(v1.x, v1.z) + ankleH, v1.z)
      footYaw[i] = idleToe(i)
      planted[i] = true
    }
    action = ''
    actionW.snap(0)
    evCursor = characterEvents.seq
    prevRootValid = false
  }

  /** world-space direction -> model yaw (+ = left) / pitch (+ = up) */
  function dirToLook(dx: number, dy: number, dz: number, out: { yaw: number; pitch: number }): void {
    v3.set(dx, dy, dz).normalize()
    q3.copy(rootQ).invert()
    v3.applyQuaternion(q3)
    out.yaw = Math.atan2(-v3.x, -v3.z)
    out.pitch = Math.asin(clamp(v3.y, -1, 1))
  }
  const look = { yaw: 0, pitch: 0 }

  function pickAction(inverted: boolean, night: boolean): string {
    const list: readonly string[] = inverted ? INVERTED_ACTIONS : GARDEN_ACTIONS
    for (let i = 0; i < 8; i++) {
      const a = list[Math.floor(rand() * list.length)]
      if (a === lastAction) continue
      if ((a === 'examineSword' || a === 'examineCorruptSword') && !swordInHand) continue
      if (a === 'fireflies' && !night) continue
      if (a === 'moonGaze' && environmentState.moonDirection.y < 0.05) continue
      return a
    }
    return inverted ? 'headTilt' : 'skyGaze'
  }

  // ---- two-bone IK on the rig ----------------------------------------------------
  /** solves upper/mid toward `target` (world) bending toward `poleDir`; returns mid's new world rotation in midQ */
  function ik(upper: Bone, mid: Bone, end: Bone, target: Vector3, poleDir: Vector3, weight: number): void {
    worldPos(upper, pa)
    worldPos(mid, pb)
    worldPos(end, pc)
    worldQ(upper.parent as Bone, parentQ)
    worldQ(upper, upperQ)
    fkUpper.copy(upper.quaternion)
    fkMid.copy(mid.quaternion)
    solveTwoBone(pa, pb, pc, target, poleDir, rotA, rotB)
    // A' = P^-1 rotA P A ; B' = Ga^-1 rotB Ga B
    q1.copy(parentQ).invert().multiply(rotA).multiply(parentQ)
    upper.quaternion.premultiply(q1)
    q2.copy(upperQ).invert().multiply(rotB).multiply(upperQ)
    mid.quaternion.premultiply(q2)
    if (weight < 0.999) {
      upper.quaternion.slerpQuaternions(fkUpper, upper.quaternion, weight)
      mid.quaternion.slerpQuaternions(fkMid, mid.quaternion, weight)
    }
    // mid world rotation after the solve
    midQ.copy(parentQ).multiply(upper.quaternion).multiply(mid.quaternion)
  }

  function setFingers(side: 'L' | 'R', curl: number, spread: number, thumb: number): void {
    const ax = side === 'R' ? curlAxR : curlAxL
    for (let i = 0; i < 4; i++) {
      const f = FINGERS[i]
      const c = curl * (0.92 + i * 0.06)
      Bn[`${f}1${side}` as BoneName].quaternion.setFromAxisAngle(ax, c)
      q1.setFromAxisAngle(side === 'R' ? armDirR : armDirL, (i - 1.5) * spread * (side === 'R' ? 1 : -1))
      Bn[`${f}1${side}` as BoneName].quaternion.multiply(q1)
      Bn[`${f}2${side}` as BoneName].quaternion.setFromAxisAngle(ax, c * 1.15)
    }
    const tax = side === 'R' ? thumbAxR : thumbAxL
    Bn[`thumb1${side}` as BoneName].quaternion.setFromAxisAngle(tax, thumb)
    Bn[`thumb2${side}` as BoneName].quaternion.setFromAxisAngle(ax, thumb * 0.8)
  }

  function emitStep(i: 0 | 1, strength: number, type: 'step' | 'scuff', time: number): void {
    if (cs.gender !== rig.gender) return
    const t = footTarget[i]
    characterEvents.emit(type, time, t.x, t.y - ankleH, t.z, strength, i)
  }

  function update(dtIn: number, time: number): void {
    const dt = clamp(dtIn, 0, 0.1)
    const pose = startup.charPose
    const active = cs.gender === rig.gender
    if (wantHelper && !helper && rig.root.parent) {
      helper = new SkeletonHelper(rig.root)
      rig.root.parent.add(helper)
    }
    if (pose?.name === 'bind') {
      resetBind()
      rig.root.updateMatrixWorld(true)
      if (active) writeOutputs()
      return
    }
    rootPos.copy(rig.root.position)
    rootQ.setFromAxisAngle(Y, rig.root.rotation.y)
    if (lastTime < 0 || time - lastTime > 0.3 || time < lastTime) snapState()
    lastTime = time
    const heading = rig.root.rotation.y

    // ---- events from the controller -----------------------------------------------
    evCursor = characterEvents.read(evCursor, (e) => {
      if (e.type === 'jump') jumpT = 0
      else if (e.type === 'land') {
        landT = 0
        landStrength = clamp(e.strength, 0, 1.6)
        landComp.v += landStrength * 1.25
      }
    })
    jumpT += dt
    landT += dt

    // ---- inputs (debug pose overrides) -------------------------------------------
    let speed = cs.speed
    let grounded = cs.grounded
    let vy = cs.velocity.y
    let moving = cs.moveInput > 0.05 || speed > 0.12
    let idleTime = cs.idleTime
    let frozenPhase = -1
    let forcedAction = ''
    let forcedSword: '' | 'draw' | 'sheathe' = ''
    let lookAround = false
    if (pose) {
      const n = pose.name
      if (n in GAIT_SPEED) {
        speed = GAIT_SPEED[n]
        moving = true
        grounded = true
        if (pose.phase !== undefined) frozenPhase = pose.phase
      } else if (n === 'jump' || n === 'fall') {
        grounded = false
        vy = n === 'jump' ? 3.5 : -6
        speed = 0
        moving = false
        if (n === 'jump' && jumpT > 0.6) jumpT = (pose.phase ?? 0.12) * 0.6
      } else if (n === 'land') {
        speed = 0
        moving = false
        grounded = true
        if (landT > 1.6) {
          landT = 0
          landStrength = 1
          landComp.x = 0.16 * (1 - (pose.phase ?? 0.15))
          landComp.v = 0
        }
      } else if (n === 'draw' || n === 'sheathe') {
        speed = 0
        moving = false
        forcedSword = n
      } else if (n === 'look') {
        lookAround = true
        speed = 0
        moving = false
      } else if (ALL_ACTIONS.includes(n)) {
        forcedAction = n
        speed = 0
        moving = false
        idleTime = 100
      } else {
        speed = 0
        moving = false
      }
      if (n !== 'jump' && n !== 'fall') grounded = true
    }
    const airborne = !grounded && (cs.airTime > 0.05 || jumpT < 0.3 || pose !== undefined)
    const corrupt = corruptS.update(clamp(cs.corrupt, 0, 1), 6, dt)
    const heavy = corrupt
    const night = environmentState.dayFactor < 0.35
    const inverted = corrupt > 0.5

    // ---- gait weights ---------------------------------------------------------------
    speedS.update(speed, 14, dt)
    const sp = Math.max(0, speedS.x)
    moveW.update(moving ? 1 : 0, moving ? 9 : 7, dt)
    runW.update(runWeight(sp), 6, dt)
    sprintW.update(sprintWeight(sp), 6, dt)
    airW.update(airborne ? 1 : 0, airborne ? 14 : 18, dt)
    const mw = clamp(moveW.x, 0, 1)
    const rw = clamp(runW.x, 0, 1)
    const sw = clamp(sprintW.x, 0, 1)
    const aw = clamp(airW.x, 0, 1)
    const accel = dt > 0 ? (sp - prevSpeed) / dt : 0
    prevSpeed = sp
    accelLean.update(clamp(accel * 0.035, -0.18, 0.22), 6, dt)
    bank.update(clamp(cs.headingVelocity * sp * 0.025, -0.2, 0.2) * (pose ? 0 : 1), 6, dt)
    landComp.update(0, 13, 0.45, dt)
    const comp = clamp(landComp.x, -0.03, 0.3)

    // ---- phase ------------------------------------------------------------------------
    const scale = (legLen / 0.845) * (female ? 0.93 : 1)
    const stride = strideLength(Math.max(sp, 0.05), scale, heavy)
    const cadence = sp / stride
    // P4: distance-matched phase. The controller integrates up to 0.25 s per frame while dt is
    // clamped to 0.1 here, so on a slow frame a speed-driven phase lagged the root and the stance
    // foot slid forward (measured 5-27 cm per step under load). Driving the phase by the root's
    // real displacement keeps the stance foot locked; debug poses (static root) keep cadence * dt.
    const movedX = rootPos.x - prevRootX
    const movedZ = rootPos.z - prevRootZ
    const moved = prevRootValid ? Math.sqrt(movedX * movedX + movedZ * movedZ) : 0
    prevRootX = rootPos.x
    prevRootZ = rootPos.z
    prevRootValid = true
    const advance = pose || moved > 2.5 ? cadence * dt : Math.max(moved / stride, cadence * dt * 0.25)
    if (frozenPhase >= 0) phase = frozenPhase
    else if (aw < 0.5) phase = fract(phase + advance * (mw > 0.02 ? 1 : 0))
    const duty = dutyFactor(sp)
    const travel = duty * stride * mw
    const peak = lerp(0.46, 0.3, rw)
    const liftH = (lerp(0.085, lerp(0.22, 0.3, sw), rw) * (1 + 0.15 * heavy) * H) * smoothstep(0.05, 0.7, sp) * mw
    const width = female ? lerp(0.075, 0.05, rw) : lerp(0.095, 0.07, rw)
    const strikePitch = lerp(0.28, 0.14, rw)
    const offPitch = lerp(-0.55, -0.85, rw)

    // ---- idle foot lock (world-locked feet + pivot steps) ------------------------------
    const lockWanted = !moving && !airborne
    if (lockWanted && !lockActive) {
      lockActive = true
      for (let i = 0; i < 2; i++) {
        const L = lock[i]
        const t = footTarget[i]
        L.x = t.x
        L.z = t.z
        L.yaw = heading + footYaw[i]
        L.stepping = false
        if (!planted[i]) startStep(i as 0 | 1, false)
      }
    } else if (!lockWanted) lockActive = false
    if (lockActive) {
      let worst = -1
      let worstErr = 0
      let anyStepping = false
      for (let i = 0; i < 2; i++) {
        const L = lock[i]
        if (L.stepping) {
          anyStepping = true
          L.t += dt
          const s = clamp(L.t / L.dur, 0, 1)
          const e = s * s * (3 - 2 * s)
          L.x = lerp(L.fx, L.tx, e)
          L.z = lerp(L.fz, L.tz, e)
          L.yaw = L.fyaw + angleDiff(L.tyaw, L.fyaw) * e
          if (s >= 1) {
            L.stepping = false
            emitStep(i as 0 | 1, 0.22 + 0.15 * heavy, 'step', time)
          }
          continue
        }
        idleSpot(i as 0 | 1, v1)
        const err = Math.hypot(L.x - v1.x, L.z - v1.z) / 0.13 + Math.abs(angleDiff(L.yaw, heading + idleToe(i))) / 0.4
        if (err > 1 && err > worstErr) {
          worstErr = err
          worst = i
        }
      }
      if (!anyStepping && worst >= 0) startStep(worst as 0 | 1, true)
    }

    // ---- foot targets (world) ---------------------------------------------------------
    for (let i = 0; i < 2; i++) {
      const side = i === 1 ? 1 : -1
      footCycle(phase + (i === 0 ? 0.5 : 0), duty, peak, sample)
      // model-space cycle position
      const mz = sample.u * travel * 0.5 + travel * 0.06
      const mx = side * lerp(female ? 0.085 : 0.1, width, mw) * H
      let lift = sample.lift * liftH
      let pitch = 0
      if (sample.stance) {
        pitch += strikePitch * Math.pow(1 - smoothstep(0, 0.16, sample.s), 2)
        pitch += offPitch * Math.pow(smoothstep(0.55, 1, sample.s), 1.6)
      } else {
        pitch += offPitch * (1 - smoothstep(0, 0.35, sample.s)) * 0.7 + strikePitch * smoothstep(0.7, 1, sample.s)
      }
      pitch *= smoothstep(0.1, 0.8, sp) * mw
      const inStance = sample.stance || mw < 0.3
      // cycle world position
      toWorld(mx, 0, mz, v1)
      let wx = v1.x
      let wz = v1.z
      let yaw = (side > 0 ? -1 : 1) * 0.07
      // idle lock blend
      if (lockActive || mw < 0.999) {
        const L = lock[i]
        const lx = lockActive ? L.x : wx
        const lz = lockActive ? L.z : wz
        const w = 1 - mw
        wx = lerp(wx, lx, w)
        wz = lerp(wz, lz, w)
        if (lockActive) {
          yaw = lerp(yaw, angleDiff(L.yaw, heading), w)
          if (L.stepping) {
            const s = clamp(L.t / L.dur, 0, 1)
            lift = Math.max(lift, Math.sin(Math.PI * s) * 0.07 * H)
            pitch += Math.sin(Math.PI * s) * -0.25
          }
        }
      }
      if (!lockActive) {
        lock[i].x = wx
        lock[i].z = wz
        lock[i].yaw = heading + yaw
      }
      footYaw[i] = yaw
      // terrain
      const g = terrainHeight(wx, wz)
      const fx = -Math.sin(heading + yaw) * 0.12
      const fz = -Math.cos(heading + yaw) * 0.12
      const slopeP = clamp(Math.atan2(terrainHeight(wx + fx, wz + fz) - terrainHeight(wx - fx, wz - fz), 0.24), -0.45, 0.45)
      const slopeR = clamp(Math.atan2(terrainHeight(wx - fz * 0.7, wz + fx * 0.7) - terrainHeight(wx + fz * 0.7, wz - fx * 0.7), 0.17), -0.35, 0.35)
      // pivot about the heel (toes up) or the ball (heel up)
      let ay = ankleH
      let az = 0
      if (pitch > 0) {
        // ankle relative to the heel (0, ankleH, -heelBack) rotated about X
        ay = ankleH * Math.cos(pitch) + heelBack * Math.sin(pitch)
        az = heelBack + ankleH * Math.sin(pitch) - heelBack * Math.cos(pitch)
      } else if (pitch < 0) {
        const ry = ballUp
        const rz = ballFwd
        ay = ankleH - ballUp + ry * Math.cos(pitch) - rz * Math.sin(pitch)
        az = -ballFwd + ry * Math.sin(pitch) + rz * Math.cos(pitch)
      }
      v2.set(0, 0, az).applyQuaternion(rootQ)
      footTarget[i].set(wx + v2.x, g + ay + lift, wz + v2.z)
      footPitch[i] = pitch + slopeP * (1 - aw)
      footRoll[i] = slopeR * (1 - aw) * (inStance ? 1 : 0.4)
      toeBend[i] = pitch < 0 && inStance ? -pitch * 0.9 : 0
      planted[i] = inStance && !airborne && !(lockActive && lock[i].stepping)
      // contact events (cycle)
      if (active && mw > 0.4 && !airborne && sample.stance && !prevStance[i] && frozenPhase < 0) {
        emitStep(i as 0 | 1, lerp(lerp(0.45, 0.8, rw), 1.05, sw) * (1 + 0.35 * heavy), 'step', time)
      }
      prevStance[i] = sample.stance
    }

    // ---- sword state machine ------------------------------------------------------------
    const SW_DUR = lerp(1.05, 1.25, heavy)
    const want = forcedSword ? forcedSword === 'draw' : useGardenStore.getState().swordDrawn
    if (forcedSword) {
      if (!swordAction) {
        swordAction = forcedSword
        swordActT = pose?.phase !== undefined ? pose.phase * SW_DUR : 0
        swordInHand = forcedSword === 'sheathe'
        swordSocketDone = false
      }
      if (pose?.phase !== undefined) swordActT = pose.phase * SW_DUR
    } else if (!swordAction && want !== swordInHand) {
      swordAction = want ? 'draw' : 'sheathe'
      swordActT = 0
      swordSocketDone = false
      if (active) characterEvents.emit(want ? 'swordDraw' : 'swordSheathe', time, 0, 0, 0, 1, 0, '')
    }
    let reach = 0
    if (swordAction) {
      // only a pinned draw/sheathe pose freezes the action (P4: a phased gait pose such as
      // walk:0.25 used to freeze a running draw with the hand at the hilt)
      if (!(forcedSword && pose?.phase !== undefined)) swordActT += dt
      const u = clamp(swordActT / SW_DUR, 0, 1)
      reach = smoothstep(0.0, 0.42, u) * (1 - smoothstep(0.55, 1, u))
      if (u >= 0.48 && !swordSocketDone) {
        swordSocketDone = true
        swordInHand = swordAction === 'draw'
        if (active) characterEvents.emit('swordSocket', time, 0, 0, 0, 1, 0, swordInHand ? 'hand' : 'back')
      }
      swordT = swordAction === 'draw' ? smoothstep(0.35, 1, u) : 1 - smoothstep(0.0, 0.6, u)
      if (u >= 1) {
        if (forcedSword) swordActT = 0
        else swordAction = ''
        if (forcedSword) swordSocketDone = false
        if (forcedSword) swordInHand = forcedSword === 'sheathe'
      }
    } else swordT = swordInHand ? 1 : 0
    reachW.update(reach, 18, dt)
    swordHold.update(swordInHand ? 1 : 0, 8, dt)
    const hold = clamp(swordHold.x, 0, 1)

    // ---- idle actions -------------------------------------------------------------------
    const calm = !moving && !airborne && !swordAction && mw < 0.2
    if (forcedAction) {
      if (action !== forcedAction) {
        action = forcedAction
        actionT = pose?.phase !== undefined ? pose.phase * 4.5 : 0
        actionDur = 4.5
      }
      actionT = pose?.phase !== undefined ? pose.phase * 4.5 : (actionT + dt) % actionDur
    } else if (!calm) {
      action = ''
      nextActionAt = idleTime + 7 + rand() * 4
    } else {
      if (idleTime < wasIdleTime - 0.5) nextActionAt = 7 + rand() * 4
      if (!action && idleTime > nextActionAt) {
        action = pickAction(inverted, night)
        lastAction = action
        actionT = 0
        actionDur = 3.2 + rand() * 2.6
        if (active) {
          cs.idleAction = action
          characterEvents.emit('idleAction', time, 0, 0, 0, 1, 0, action)
        }
      }
      if (action) {
        actionT += dt
        if (actionT >= actionDur) {
          action = ''
          nextActionAt = idleTime + 4 + rand() * 6
        }
      }
    }
    wasIdleTime = idleTime
    if (action) shownAction = action
    if (active) cs.idleAction = action
    actionW.update(action ? 1 : 0, action ? 3.2 : 12, dt)
    if (!action && actionW.x < 0.005) shownAction = ''
    const env = shownAction ? smoothstep(0, 0.9, actionT) * (1 - smoothstep(actionDur - 0.9, actionDur, actionT)) : 0
    const actW = clamp(actionW.x, 0, 1) * env
    // action pose channels
    let aLookYaw = 0
    let aLookPitch = 0
    let aLookW = 0
    let aCrouch = 0
    let aLean = 0
    let aHeadRoll = 0
    let aChestUp = 0
    let aArmsOut = 0
    let aHandR = 0
    let aHandL = 0
    let aFistL = 0
    let aFistR = 0
    let aTwistR = 0
    let aPalmUpL = 0
    const at = actionT
    const hR = handTarget
    const hL = lookPoint
    if (shownAction) {
      switch (shownAction) {
        case 'skyGaze':
          aLookPitch = 0.75
          aLookYaw = 0.15 * Math.sin(at * 0.5)
          aLookW = 1
          aChestUp = 0.5
          break
        case 'butterfly': {
          const bx = Math.sin(at * 1.1) * 0.7
          const by = 1.35 + Math.sin(at * 1.9 + 1) * 0.3
          const bz = -1.1 + Math.cos(at * 0.8) * 0.3
          aLookYaw = Math.atan2(-bx, -bz)
          aLookPitch = Math.atan2(by - 1.62 * H, Math.hypot(bx, bz))
          aLookW = 1
          break
        }
        case 'examineSword':
        case 'examineCorruptSword': {
          const k = shownAction === 'examineSword' ? 1 : 0.7
          hR.set(0.14 * H, (shownAction === 'examineSword' ? 1.18 : 1.26) * H, -0.34 * H)
          aHandR = 1
          aTwistR = Math.sin(at * 1.2 * k) * 0.7
          aLookYaw = -0.3
          aLookPitch = -0.35
          aLookW = 1
          aHeadRoll = shownAction === 'examineCorruptSword' ? 0.12 : 0.05
          break
        }
        case 'touchFlower':
          aCrouch = 0.3 * H
          aLean = 0.42
          hL.set(-0.2 * H, 0.32 * H, -0.48 * H)
          aHandL = 1
          aLookYaw = 0.25
          aLookPitch = -0.75
          aLookW = 1
          break
        case 'fireflies':
          hL.set(-0.16 * H, 1.2 * H, -0.42 * H)
          aHandL = 1
          aPalmUpL = 1
          aLookYaw = 0.2 + Math.sin(at * 0.9) * 0.25
          aLookPitch = -0.15 + Math.sin(at * 0.7) * 0.25
          aLookW = 1
          break
        case 'adjustClothing': {
          const tug = Math.sin(at * 3.2) * 0.025
          hL.set(-0.07 * H, (1.36 + tug) * H, -0.14 * H)
          aHandL = 1
          aFistL = 0.6
          if (!swordInHand) {
            hR.set(0.07 * H, (1.36 + tug) * H, -0.14 * H)
            aHandR = 1
          }
          aLookPitch = -0.35
          aLookW = 1
          break
        }
        case 'moonGaze':
        case 'crimsonMoon': {
          const d = shownAction === 'moonGaze' ? environmentState.moonDirection : environmentState.bloodMoonDirection
          dirToLook(d.x, Math.max(d.y, 0.15), d.z, look)
          aLookYaw = clamp(look.yaw, -1.3, 1.3)
          aLookPitch = clamp(look.pitch, -0.2, 0.8)
          aLookW = 1
          aChestUp = shownAction === 'crimsonMoon' ? 1 : 0.4
          break
        }
        case 'glowingHand':
          hL.set(-0.12 * H, 1.24 * H, -0.36 * H)
          aHandL = 1
          aFistL = 0.5 + 0.5 * Math.sin(at * 1.4 - 1.2)
          aPalmUpL = 0.6
          aLookYaw = 0.3
          aLookPitch = -0.3
          aLookW = 1
          break
        case 'headTilt':
          aHeadRoll = 0.28 * Math.sin(Math.min(at, 2.5) * 0.63)
          aLookYaw = 0.2
          aLookW = 1
          break
        case 'watchShadows':
          aLookYaw = Math.sin(at * 0.45) * 1.0
          aLookPitch = -0.08
          aLookW = 1
          break
        case 'energyPulse': {
          const p = Math.exp(-Math.pow((at - 1.6) * 2.2, 2))
          aChestUp = 0.6 + p
          aArmsOut = 0.35 + p * 0.4
          aFistL = 0.7 + 0.3 * p
          aFistR = 0.7 + 0.3 * p
          aLookPitch = 0.12 + p * 0.15
          aLookW = 1
          break
        }
      }
    }

    // ---- look target ------------------------------------------------------------------
    nextGlance -= dt
    if (nextGlance <= 0) {
      nextGlance = 1.8 + rand() * 3.5
      const range = lookAround ? 1.1 : calm ? 0.7 : 0.25
      glanceYaw = (rand() * 2 - 1) * range
      glancePitch = (rand() * 2 - 1) * 0.25 * range
      blinkT = 0
    }
    let tYaw = glanceYaw
    let tPitch = glancePitch
    if (!lookAround && cameraState.initialized && !startup.charCam) {
      // follow the camera's view direction when it looks roughly the same way as the body
      const cy = cameraState.yaw
      const rel = angleDiff(cy, heading)
      if (Math.abs(rel) < 1.6) {
        const w = 1 - smoothstep(1.0, 1.6, Math.abs(rel))
        tYaw = lerp(tYaw, rel * 0.65, w * 0.8)
        tPitch = lerp(tPitch, clamp(cameraState.pitch * 0.6, -0.4, 0.4), w * 0.6)
      }
    }
    // looking into a turn
    tYaw += clamp(cs.headingVelocity * 0.18, -0.4, 0.4) * (pose ? 0 : 1)
    tYaw = lerp(tYaw, aLookYaw, aLookW * actW)
    tPitch = lerp(tPitch, aLookPitch, aLookW * actW)
    tYaw = clamp(tYaw, -1.35, 1.35)
    tPitch = clamp(tPitch, -0.85, 0.85)
    const headOmega = lerp(5, 3.4, heavy)
    lookYaw.update(tYaw, headOmega, dt)
    lookPitch.update(tPitch, headOmega, dt)
    eyeYaw.update(tYaw, 22, dt)
    eyePitch.update(tPitch, 22, dt)

    // ---- hips --------------------------------------------------------------------------
    const pR = phase
    const c2 = Math.cos(Math.PI * 2 * pR)
    const sway = (female ? 1.7 : 1) * (1 - 0.5 * heavy)
    const bobPhase = lerp(0.06, duty * 0.5, rw)
    const bobAmp = lerp(0.022, lerp(0.045, 0.055, sw), rw) * mw * smoothstep(0.1, 0.9, sp) * (1 + 0.2 * heavy)
    const bob = bobAmp * (-0.5 + 0.5 * Math.cos(Math.PI * 4 * (pR - bobPhase))) * -1
    const breathRate = lerp(lerp(0.22, 0.18, heavy), 0.55, rw * mw)
    const breath = Math.sin(time * Math.PI * 2 * breathRate)
    // idle weight shift (contrapposto for the maiden)
    swayS.update(Math.sin(time * 0.53) * (1 - mw), 1.5, dt)
    const idleShift = swayS.x * (female ? 0.022 : 0.012) + (female ? 0.012 : 0) * (1 - mw)
    const baseDrop = lerp(0.008, lerp(0.05, 0.075, sw), rw) * mw + aCrouch * actW
    // required drop so both planted feet are reachable (slopes, long strides)
    let need = 0
    for (let i = 0; i < 2; i++) {
      v1.copy(hipOff[i]).add(R.hips)
      v1.y -= baseDrop
      toWorld(v1.x, v1.y, v1.z, v2)
      const dx = v2.x - footTarget[i].x
      const dz = v2.z - footTarget[i].z
      const dv = v2.y - footTarget[i].y
      const reachLen = legLen * 0.985
      const d = dv - Math.sqrt(Math.max(reachLen * reachLen - dx * dx - dz * dz, 0.01))
      need = Math.max(need, d * (planted[i] ? 1 : 0.6))
    }
    hipsDrop.update(clamp(need, 0, 0.35), need > hipsDrop.x ? 22 : 9, dt)
    // lateral weight shift toward the stance leg (right stance centred at phase duty / 2)
    const stanceSide = Math.cos(Math.PI * 2 * (pR - duty * 0.5))
    const swayX = (stanceSide * lerp(0.022, 0.008, rw) * sway * mw + idleShift) * H
    const airTuck = aw * (vy > 0 ? 0.06 : 0.02)
    hipsPos.set(swayX, R.hips.y - baseDrop - hipsDrop.x * (1 - aw) - comp + bob + airTuck + breath * 0.002, -accelLean.x * 0.1)
    const pelvisYaw = c2 * lerp(0.08, 0.13, rw) * mw * (1 - 0.3 * heavy)
    // stance hip rises (+Z lifts the +X side): the maiden's hip sway
    const pelvisRoll = stanceSide * lerp(0.045, 0.03, rw) * sway * mw + swayS.x * (female ? 0.05 : 0.025)
    const pelvisPitch = -lerp(0.02, 0.12, rw) * mw - aCrouch * actW * 0.6 - comp * 0.8
    euler.set(pelvisPitch, pelvisYaw, pelvisRoll + bank.x * 0.3, 'YXZ')
    hipsQ.setFromEuler(euler)
    Bn.hips.position.copy(hipsPos)
    Bn.hips.quaternion.copy(hipsQ)

    // ---- spine / chest / neck / head ------------------------------------------------------
    const lean = (lerp(0.03, lerp(0.16, 0.3, sw), rw) * mw + accelLean.x) * (1 - 0.35 * heavy) + aLean * actW + comp * 1.6 + aw * (vy > 0 ? -0.05 : 0.12)
    const chestUp = heavy * 0.06 + aChestUp * actW * 0.08
    const counter = -pelvisYaw * lerp(1.25, 1.6, rw)
    rot('spine', -lean * 0.35 + chestUp * 0.3 + -pelvisPitch * 0.5, counter * 0.3, -pelvisRoll * 0.6 + bank.x * 0.4)
    rot('chest', -lean * 0.35 + chestUp * 0.4 + breath * 0.012, counter * 0.35, -pelvisRoll * 0.3)
    rot('upperChest', -lean * 0.3 + chestUp * 0.3 + breath * 0.01, counter * 0.35 + lookYaw.x * 0.08, 0)
    const torsoPitch = -lean + chestUp + -pelvisPitch * 0.5 + pelvisPitch
    const headYaw = lookYaw.x - counter * 0.9
    const headPitch = lookPitch.x - torsoPitch * 0.75 + heavy * 0.04 + comp * 0.5
    const headRoll = -(pelvisRoll * 0.1 + bank.x * 0.5) + aHeadRoll * actW
    rot('neck', headPitch * 0.4, headYaw * 0.4, headRoll * 0.4)
    rot('head', headPitch * 0.6, headYaw * 0.6, headRoll * 0.6)
    Bn.jaw.quaternion.identity()
    Bn.eyeL.quaternion.identity()
    Bn.eyeR.quaternion.identity()

    // ---- shoulders + arms (FK) -------------------------------------------------------------
    const shrug = breath * 0.018 + aChestUp * actW * 0.02
    rot('shoulderR', 0, -0.03 * heavy, shrug - 0.04 * heavy)
    rot('shoulderL', 0, 0.03 * heavy, -shrug + 0.04 * heavy)
    const swingAmp = lerp(lerp(0.32, 0.62, rw), 0.85, sw) * mw * smoothstep(0.05, 0.8, sp) * (female ? 0.85 : 1) * (1 - 0.35 * heavy)
    const swingPhase = Math.PI * 2 * (pR - 0.04 - 0.05 * heavy)
    const down = (female ? 0.47 : 0.5) - aw * (vy > 0 ? 0.95 : 1.15) - aArmsOut * actW
    for (let s = 0; s < 2; s++) {
      const right = s === 1
      const sgn = right ? 1 : -1
      const swing = (right ? -1 : 1) * Math.cos(swingPhase) * swingAmp
      const isSword = right && hold > 0.01
      // sword arm: slightly out and forward, blade clear of the leg; trails when running
      const sOut = isSword ? hold * (0.12 + 0.06 * rw) : 0
      const sFwd = isSword ? hold * lerp(0.12, -0.05, rw) : 0
      const swingK = isSword ? lerp(1, 0.6, hold) : 1
      const air = aw * (vy > 0 ? 0.35 : -0.15)
      const flail = aw * Math.sin(time * 4.3 + s * 1.7) * 0.12
      const ax = swing * swingK + sFwd + air + flail + (female ? 0.04 : 0.06) * (1 - mw) + heavy * -0.05
      const az = sgn * (-(down - sOut))
      const up = Bn[right ? 'upperArmR' : 'upperArmL']
      q1.setFromAxisAngle(right ? armDirR : armDirL, sgn * (0.25 + 0.15 * rw * mw) * (right ? 1 : 1))
      q2.setFromAxisAngle(Z, az)
      q3.setFromAxisAngle(X, ax)
      up.quaternion.copy(q3).multiply(q2).multiply(q1)
      const elbowBase = female ? 0.32 : 0.22
      const elbow = lerp(elbowBase + Math.max(0, swing) * 0.5, lerp(1.35, 1.55, sw) + Math.max(0, swing) * 0.25, rw * mw) + (isSword ? hold * 0.25 : 0) + aw * 0.45 + comp * 1.5 + heavy * 0.05
      const lo = Bn[right ? 'lowerArmR' : 'lowerArmL']
      lo.quaternion.setFromAxisAngle(right ? elbowAxR : elbowAxL, elbow)
      q1.setFromAxisAngle(right ? armDirR : armDirL, sgn * (0.35 + (female ? 0.15 : 0)))
      lo.quaternion.multiply(q1)
      const hand = Bn[right ? 'handR' : 'handL']
      const wristFlex = isSword ? hold * -0.15 : female ? 0.22 : 0.12
      hand.quaternion.setFromAxisAngle(right ? curlAxR : curlAxL, wristFlex)
      if (isSword) {
        // tilt the grip axis (thumb side) so the blade points down-forward alongside the leg
        q1.setFromAxisAngle(X, -hold * lerp(0.75, 0.95, rw))
        hand.quaternion.premultiply(q1)
        // P4: ulnar wrist deviation (~26 deg idle, less when running): the blade hung almost
        // horizontally forward (Phase 3 sword report: the socket needs ~30 deg for the idle hang)
        q2.setFromAxisAngle(palmNR, hold * (0.45 - 0.33 * mw) * lerp(1, 0.7, rw) * (female ? 0.9 : 1))
        hand.quaternion.multiply(q2)
      }
    }
    // fingers
    const relax = female ? 0.32 : 0.38
    setFingers('L', lerp(relax + 0.25 * rw * mw, 1.25, clamp(aFistL * actW + heavy * 0.15, 0, 1)), female ? 0.06 : 0.04, 0.25)
    setFingers('R', lerp(lerp(relax + 0.25 * rw * mw, 1.25, aFistR * actW), 1.32, hold), lerp(0.04, 0, hold), lerp(0.25, 0.75, hold))

    // ---- legs (FK base: airborne pose; IK on the ground) ----------------------------------
    for (let i = 0; i < 2; i++) {
      const right = i === 1
      const rising = vy > 0 ? 1 : 0
      const tuck = jumpT < 0.12 ? smoothstep(0, 0.12, jumpT) : 1
      const hipF = aw * (right ? lerp(0.15, 0.75, rising * tuck) : lerp(0.05, 0.35, rising * tuck)) + 0.02
      const knee = -(aw * (right ? lerp(0.35, 1.25, rising * tuck) : lerp(0.55, 0.85, rising * tuck)) + 0.12)
      rot(right ? 'upperLegR' : 'upperLegL', hipF, 0, (right ? -1 : 1) * 0.04 * aw)
      rot(right ? 'lowerLegR' : 'lowerLegL', knee, 0, 0)
      rot(right ? 'footR' : 'footL', -0.25 * aw, 0, 0)
      rot(right ? 'toesR' : 'toesL', 0, 0, 0)
    }

    rig.root.updateMatrixWorld(true)

    // ---- leg IK ------------------------------------------------------------------------
    const legW = 1 - aw
    if (legW > 0.001) {
      for (let i = 0; i < 2; i++) {
        const right = i === 1
        const up = Bn[right ? 'upperLegR' : 'upperLegL']
        const lo = Bn[right ? 'lowerLegR' : 'lowerLegL']
        const ft = Bn[right ? 'footR' : 'footL']
        const yaw = heading + footYaw[i] * 0.6 + (right ? -0.06 : 0.06)
        pole.set(-Math.sin(yaw), 0, -Math.cos(yaw))
        ik(up, lo, ft, footTarget[i], pole, legW)
        // foot orientation: world = rootQ * Ry(yaw) * Rx(pitch) * Rz(roll)
        euler.set(footPitch[i], footYaw[i], footRoll[i], 'YXZ')
        footQ.setFromEuler(euler).premultiply(rootQ)
        q1.copy(midQ).invert().multiply(footQ)
        ft.quaternion.slerp(q1, legW)
        rot(right ? 'toesR' : 'toesL', toeBend[i] * legW, 0, 0)
      }
      rig.root.updateMatrixWorld(true)
    }

    // ---- arm IK: sword draw / sheathe, idle-action reaches -------------------------------------
    const rw2 = clamp(reachW.x, 0, 1)
    const handRW = Math.max(rw2, aHandR * actW)
    if (handRW > 0.001) {
      if (rw2 >= aHandR * actW) {
        // over the right shoulder to the hilt on the back
        const u = swordAction ? clamp(swordActT / SW_DUR, 0, 1) : 0.5
        const lift = Math.sin(Math.PI * clamp(u * 1.1, 0, 1))
        toWorld(0.13 * H, (1.6 + 0.04 * lift) * H, 0.09 * H, handTarget)
        toWorld(0.9, 0.5, 0.35, pole).sub(rootPos)
      } else {
        toWorld(hR.x, hR.y, hR.z, v1)
        handTarget.copy(v1)
        toWorld(0.6, -0.4, 0.5, pole).sub(rootPos)
      }
      fkHand.copy(Bn.handR.quaternion)
      ik(Bn.upperArmR, Bn.lowerArmR, Bn.handR, handTarget, pole, handRW)
      if (aHandR * actW > rw2) {
        q1.setFromAxisAngle(armDirR, aTwistR - 0.6)
        q2.setFromAxisAngle(curlAxR, -0.35)
        Bn.handR.quaternion.copy(fkHand).slerp(q3.copy(q1).multiply(q2), aHandR * actW)
      } else {
        q1.setFromAxisAngle(curlAxR, -0.5)
        Bn.handR.quaternion.slerp(q1, rw2 * 0.7)
      }
    }
    const handLW = aHandL * actW
    if (handLW > 0.001) {
      toWorld(hL.x, hL.y, hL.z, handTarget)
      toWorld(-0.6, -0.4, 0.5, pole).sub(rootPos)
      fkHand.copy(Bn.handL.quaternion)
      ik(Bn.upperArmL, Bn.lowerArmL, Bn.handL, handTarget, pole, handLW)
      q1.setFromAxisAngle(armDirL, -aPalmUpL * 1.4)
      q2.setFromAxisAngle(curlAxL, -0.25)
      Bn.handL.quaternion.copy(fkHand).slerp(q3.copy(q1).multiply(q2), handLW)
    }
    rig.root.updateMatrixWorld(true)

    // ---- face ------------------------------------------------------------------------------
    nextBlink -= dt
    if (nextBlink <= 0) {
      blinkT = 0
      doubleBlink = rand() < 0.18
      nextBlink = 2 + rand() * 4
    }
    blinkT += dt
    let blink = blinkT < 0.07 ? blinkT / 0.07 : blinkT < 0.19 ? 1 - (blinkT - 0.07) / 0.12 : 0
    if (doubleBlink && blinkT > 0.24) {
      const t2 = blinkT - 0.24
      blink = Math.max(blink, t2 < 0.07 ? t2 / 0.07 : t2 < 0.19 ? 1 - (t2 - 0.07) / 0.12 : 0)
      if (t2 > 0.2) doubleBlink = false
    }
    nextSaccade -= dt
    if (nextSaccade <= 0) {
      nextSaccade = 0.4 + rand() * 1.6
      saccadeX = (rand() * 2 - 1) * 0.12
      saccadeY = (rand() * 2 - 1) * 0.08
    }
    const f = rig.face
    f.blink = clamp(blink * blink * (3 - 2 * blink), 0, 1)
    f.gazeX = clamp(-(eyeYaw.x - lookYaw.x) / 0.45 + saccadeX, -1, 1)
    f.gazeY = clamp((eyePitch.x - lookPitch.x) / 0.4 + saccadeY - 0.05 * heavy, -1, 1)
    f.stern = corrupt
    f.smile = lerp(lerp(0.28, 0.4, actW * (aLookPitch > 0.3 ? 1 : 0.5)), 0.02, corrupt)
    f.browRaise = clamp(Math.max(0, lookPitch.x) * 0.5 * (1 - corrupt) + aw * 0.3, 0, 1)
    f.mouthOpen = clamp(rw * mw * (0.18 + 0.08 * Math.max(0, breath)) + comp * 1.2 + aw * 0.1, 0, 0.6)

    if (active) {
      cs.swordInHand = swordInHand
      cs.swordT = swordT
      cs.footPlanted[0] = planted[0]
      cs.footPlanted[1] = planted[1]
      writeOutputs()
    }
  }

  function idleToe(i: number): number {
    return i === 1 ? -0.07 : 0.07
  }
  /** world position of foot i's idle stance spot */
  function idleSpot(i: 0 | 1, out: Vector3): Vector3 {
    const side = i === 1 ? 1 : -1
    const stagger = female ? (i === 1 ? -0.04 : 0.02) : i === 1 ? -0.015 : 0.01
    return toWorld(side * (female ? 0.085 : 0.1) * H, 0, stagger * H, out)
  }
  function startStep(i: 0 | 1, pivot: boolean): void {
    const L = lock[i]
    idleSpot(i, v3)
    L.fx = L.x
    L.fz = L.z
    L.fyaw = L.yaw
    L.tx = v3.x
    L.tz = v3.z
    L.tyaw = rig.root.rotation.y + idleToe(i)
    L.t = 0
    L.dur = lerp(0.32, 0.42, clamp(cs.corrupt, 0, 1))
    L.stepping = true
    L.scuff = pivot
    if (pivot && Math.abs(angleDiff(L.tyaw, L.fyaw)) > 0.3) {
      if (cs.gender === rig.gender) characterEvents.emit('scuff', lastTime, L.x, footTarget[i].y - ankleH, L.z, 0.35, i)
    }
  }

  function writeOutputs(): void {
    worldPos(Bn.footL, cs.leftFoot)
    worldPos(Bn.footR, cs.rightFoot)
    // palm centres
    palm(Bn.handR, armDirR, 1, cs.handR)
    palm(Bn.handL, armDirL, -1, cs.handL)
    v1.set(0, 0.09 * H, -0.02)
    cs.head.copy(v1).applyMatrix4(Bn.head.matrixWorld)
    worldPos(Bn.upperChest, cs.chest)
    v1.set(0, -0.02 * H, -0.13 * H)
    cs.pendant.copy(v1).applyMatrix4(Bn.upperChest.matrixWorld)
  }
  function palm(hand: Bone, dir: Vector3, sgn: number, out: Vector3): void {
    // bone frames are bind-model axes: offset along the fingers and toward the palm
    out.copy(dir).multiplyScalar(0.055 * H)
    out.x += -sgn * 0.015
    out.y -= 0.012
    out.applyMatrix4(hand.matrixWorld)
  }

  return {
    update,
    dispose() {
      if (helper) {
        helper.removeFromParent()
        helper.dispose()
        helper = null
      }
    },
  }
}
