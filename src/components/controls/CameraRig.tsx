import { useEffect, useLayoutEffect } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import type { PerspectiveCamera } from 'three'
import { FRAME_PRIORITY } from '../../config/frame'
import { WORLD } from '../../config/world'
import { startup } from '../../config/startup'
import { gardenStore, type GardenState } from '../../stores/useGardenStore'
import { cameraState } from '../../systems/camera/cameraState'
import { terrainHeight } from '../../systems/terrain/heightField'
import { environmentState } from '../../systems/lighting/environment'
import { worldState } from '../../systems/world/worldState'
import { sharedUniforms } from '../../systems/lighting/sharedUniforms'
import { characterEvents, characterState } from '../../systems/character/characterState'
import { useSubsystemReady } from '../../hooks/useSubsystemReady'
import { DEG2RAD, clamp, smootherstep } from '../../utils/math'
import { hasMoveInput, inputState, readMoveIntent, type MoveIntent } from '../../systems/input/inputState'
import { acquireKeyboard } from '../../systems/input/keyboard'
import { attachPointerControls } from '../../systems/input/pointer'
import { CameraController, type CameraPoseOut, type ControllerInput } from './cameraController'
import { ORBIT, PlayerController, createPlayerInput } from './playerController'
import { angleDelta, lerpAngle, wrapAngle } from './angles'
import { collideTree, pushCameraOutOfTree } from '../../systems/tree/treeSkeleton'
import { collideChapel, pushCameraForChapel } from '../../systems/chapel/chapelCollision'
import { collideForest } from '../../systems/mountain/forestCollision'

/**
 * Camera & player (subsystem "controls").
 *
 * Default ('third'): the PlayerController moves the character (W A S D relative to the
 * camera, Shift run / sprint, Space jump) and an orbit camera follows it (mouse orbit,
 * wheel zoom, terrain collision). V switches to the original first-person explorer
 * (CameraController, head bob; the body is hidden), K to the cinematic camera (the
 * body is hidden while it glides; on exit the character stands under the camera).
 * Every hand-off starts from the current camera pose and eases into the new one.
 * The camera pose is published to `cameraState` and the body to `characterState`
 * every frame; both controllers are module-level singletons (survive canvas remounts).
 */
type Active = 'third' | 'first' | 'cine'

let controller: CameraController | null = null
let player: PlayerController | null = null
let active: Active | null = null

function createController(): CameraController {
  if (cameraState.initialized) {
    const p = cameraState.position
    const c = new CameraController(p.x, p.z, cameraState.yaw, cameraState.pitch, WORLD.eyeHeight, terrainHeight, 7)
    c.walk.y = p.y
    return c
  }
  const pose = startup.cam ?? WORLD.spawn
  const seed = startup.capture ? 7 : 1 + Math.floor(Math.random() * 990)
  const c = new CameraController(pose.x, pose.z, pose.yawDeg * DEG2RAD, pose.pitchDeg * DEG2RAD, WORLD.eyeHeight, terrainHeight, seed)
  const h = startup.cam?.height
  if (h !== undefined && Number.isFinite(h)) {
    // explicit startup height: hold it until the visitor moves (deterministic captures)
    c.hover = Math.max(0.35, h) - WORLD.eyeHeight
    c.walk.y = c.walk.ground + WORLD.eyeHeight + c.hover
  }
  return c
}

function getController(): CameraController {
  if (!controller) controller = createController()
  return controller
}

function getPlayer(aspect: number): PlayerController {
  if (player) return player
  const p = new PlayerController(gardenStore.getState().cameraDistance)
  const pose = startup.cam ?? WORLD.spawn
  const yaw = pose.yawDeg * DEG2RAD
  // ?cam pitch tilts the default third-person pitch (deep links keep their intent)
  const pitch = startup.cam ? ORBIT.pitch + pose.pitchDeg * DEG2RAD : ORBIT.pitch
  p.place(pose.x, pose.z, yaw, terrainHeight, yaw, pitch, aspect)
  player = p
  return p
}

function resolveActive(s: GardenState): Active {
  if (s.cameraMode === 'cinematic') return 'cine'
  return s.viewMode === 'first' ? 'first' : 'third'
}

const intent: MoveIntent = { x: 0, y: 0, run: false }
const frameInput: ControllerInput = { moveX: 0, moveY: 0, run: false, jumpPressed: false, jumpHeld: false, lookYaw: 0, lookPitch: 0 }
const playerInput = createPlayerInput()
const settings = { headBob: true, aspect: 16 / 9 }

/** Eased hand-off from the last published pose into the active driver's pose. */
const handoff = { t: 1, duration: 0, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, fov: 60 }
const out: CameraPoseOut = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, fov: 60, focusDistance: 12, speed: 0, groundHeight: 0 }

function startHandoff(camera: PerspectiveCamera, duration: number): void {
  handoff.t = 0
  handoff.duration = duration
  handoff.x = camera.position.x
  handoff.y = camera.position.y
  handoff.z = camera.position.z
  handoff.yaw = cameraState.yaw
  handoff.pitch = cameraState.pitch
  handoff.roll = camera.rotation.z
  handoff.fov = camera.fov
}

function blendPose(src: CameraPoseOut, dt: number): CameraPoseOut {
  Object.assign(out, src)
  if (handoff.t >= 1) return out
  handoff.t = Math.min(1, handoff.t + dt / Math.max(1e-3, handoff.duration))
  const k = smootherstep(0, 1, handoff.t)
  out.x = handoff.x + (src.x - handoff.x) * k
  out.y = handoff.y + (src.y - handoff.y) * k
  out.z = handoff.z + (src.z - handoff.z) * k
  out.yaw = lerpAngle(handoff.yaw, src.yaw, k)
  out.pitch = handoff.pitch + (src.pitch - handoff.pitch) * k
  out.roll = handoff.roll + (src.roll - handoff.roll) * k
  out.fov = handoff.fov + (src.fov - handoff.fov) * k
  // never under the terrain while gliding between two poses
  out.y = Math.max(out.y, terrainHeight(out.x, out.z) + 0.25)
  return out
}

function publish(camera: PerspectiveCamera, p: CameraPoseOut): void {
  camera.position.set(p.x, p.y, p.z)
  camera.rotation.set(p.pitch, p.yaw, p.roll, 'YXZ')
  if (Math.abs(camera.fov - p.fov) > 0.01) {
    camera.fov = p.fov
    camera.updateProjectionMatrix()
  }
  cameraState.position.set(p.x, p.y, p.z)
  cameraState.yaw = wrapAngle(p.yaw)
  cameraState.pitch = p.pitch
  cameraState.groundHeight = p.groundHeight
  cameraState.speed = p.speed
  cameraState.focusDistance = p.focusDistance
  cameraState.initialized = true
}

/** Mode change: hand the pose (and the body) from one driver to the next. */
function switchActive(next: Active, prev: Active, camera: PerspectiveCamera): void {
  const c = getController()
  const p = getPlayer(settings.aspect)
  const store = gardenStore.getState()
  if (next === 'first') {
    c.setMode('explore')
    if (prev === 'third') {
      // the eye starts at the character's head, looking where the camera looked
      c.teleport(p.x, p.z, terrainHeight, p.yaw, clamp(p.pitch + 0.12, -1.2, 1.2))
      c.walk.vx = p.vx
      c.walk.vz = p.vz
      startHandoff(camera, 0.5)
    }
  } else if (next === 'third') {
    if (prev === 'first') {
      // the character stands where the eye was, facing the look direction
      const w = c.walk
      p.place(w.x, w.z, c.viewYaw, terrainHeight, c.viewYaw, ORBIT.pitch, settings.aspect)
      p.setVelocity(w.vx, w.vz)
      startHandoff(camera, 0.65)
    } else {
      // leaving the cinematic camera: the character appears under it
      const pose = c.pose
      p.place(pose.x, pose.z, pose.yaw, terrainHeight, pose.yaw, ORBIT.pitch, settings.aspect)
      startHandoff(camera, 1.1)
    }
    c.setMode('explore')
  } else {
    if (prev === 'third') {
      // the cinematic glide starts exactly at the third-person camera
      c.setMode('explore')
      c.teleport(camera.position.x, camera.position.z, terrainHeight, cameraState.yaw, cameraState.pitch)
      c.walk.y = camera.position.y
    }
    c.setMode(store.cameraMode)
  }
}

// ---- character body output ---------------------------------------------------------
const body = { airborne: false, airTime: 0, idle: 0, yaw: 0 }

function writeThird(p: PlayerController, visible: boolean, view: 'third' | 'first'): void {
  const s = characterState
  s.position.set(p.x, p.y, p.z)
  s.velocity.set(p.vx, p.vy, p.vz)
  s.heading = p.heading
  s.headingVelocity = p.headingVelocity
  s.speed = p.speed
  s.moveInput = p.moveInput
  s.moveDirX = p.moveDirX
  s.moveDirZ = p.moveDirZ
  s.gait = p.gait
  s.sprinting = p.sprinting
  s.grounded = p.grounded
  s.groundHeight = p.ground
  s.airTime = p.airTime
  s.idleTime = p.idleTime
  s.visible = visible
  s.view = view
  s.cameraDistance = p.headDistance
  s.initialized = true
}

/** First person: the (hidden) body follows the eye, so audio and interaction keep working. */
function writeFirst(c: CameraController, dt: number, moving: boolean, jumped: boolean): void {
  const s = characterState
  const w = c.walk
  const time = sharedUniforms.uTime.value
  const feet = w.airborne ? Math.max(w.ground, w.y - w.eye) : w.ground
  if (!body.airborne && w.airborne) characterEvents.emit('jump', time, w.x, feet, w.z, 1)
  if (body.airborne && !w.airborne) characterEvents.emit('land', time, w.x, feet, w.z, Math.min(1.5, body.airTime * 0.9))
  body.airTime = w.airborne ? body.airTime + dt : 0
  body.airborne = w.airborne
  const yaw = wrapAngle(c.viewYaw)
  const speed = Math.hypot(w.vx, w.vz)
  s.position.set(w.x, feet, w.z)
  s.velocity.set(w.vx, w.vy, w.vz)
  s.headingVelocity = dt > 0 ? angleDelta(body.yaw, yaw) / dt : 0
  s.heading = body.yaw = yaw
  s.speed = speed
  s.moveInput = moving ? 1 : 0
  if (speed > 0.05) {
    s.moveDirX = w.vx / speed
    s.moveDirZ = w.vz / speed
  }
  s.gait = speed < 0.12 ? 'idle' : speed < 3.1 ? 'walk' : speed < 5.6 ? 'run' : 'sprint'
  s.sprinting = false
  s.grounded = !w.airborne
  s.groundHeight = w.ground
  s.airTime = body.airTime
  body.idle = moving || jumped || w.airborne ? 0 : body.idle + dt
  s.idleTime = body.idle
  s.visible = !!startup.charCam
  s.view = 'first'
  s.cameraDistance = 0
  s.initialized = true
}

/** Cinematic: the body waits (hidden) where it was. */
function writeCine(camera: PerspectiveCamera, dt: number): void {
  const s = characterState
  s.velocity.set(0, 0, 0)
  s.speed = 0
  s.headingVelocity = 0
  s.moveInput = 0
  s.gait = 'idle'
  s.sprinting = false
  s.grounded = true
  s.airTime = 0
  s.idleTime += dt
  s.visible = !!startup.charCam
  s.view = gardenStore.getState().viewMode
  s.cameraDistance = camera.position.distanceTo(s.position)
  s.initialized = true
}

// wheel zoom is mirrored into the persisted setting once the wheel rests
let syncedDistance = Number.NaN
let zoomIdle = 0

export default function CameraRig() {
  const camera = useThree((s) => s.camera) as PerspectiveCamera
  const canvas = useThree((s) => s.gl.domElement)

  useLayoutEffect(() => {
    const store = gardenStore.getState()
    settings.aspect = camera.aspect || 16 / 9
    settings.headBob = store.headBob
    const c = getController()
    c.setMode(store.cameraMode)
    const p = getPlayer(settings.aspect)
    if (Number.isNaN(syncedDistance)) syncedDistance = store.cameraDistance
    const next = resolveActive(store)
    if (active === null) active = next
    else if (next !== active) {
      switchActive(next, active, camera)
      active = next
    }
    // first pose without advancing time: deterministic initial frame
    handoff.t = 1
    if (active === 'third') {
      publish(camera, p.snapCamera(terrainHeight, settings.aspect))
      writeThird(p, p.bodyVisible || !!startup.charCam, 'third')
    } else {
      c.syncPose()
      publish(camera, c.pose)
      if (active === 'first') writeFirst(c, 0, false, false)
      else writeCine(camera, 0)
    }
  }, [camera])

  useEffect(() => {
    const releaseKeys = acquireKeyboard()
    const detachPointer = attachPointerControls(canvas)
    return () => {
      releaseKeys()
      detachPointer()
    }
  }, [canvas])

  useFrame((_, delta) => {
    const c = getController()
    settings.aspect = camera.aspect || 16 / 9
    const p = getPlayer(settings.aspect)
    let store = gardenStore.getState()

    // taking the controls back from the cinematic camera
    if (store.cameraMode === 'cinematic' && store.hasEntered && hasMoveInput(inputState)) {
      store.setCameraMode('explore')
      store = gardenStore.getState()
    }
    const next = resolveActive(store)
    if (active === null) active = next
    if (next !== active) {
      switchActive(next, active, camera)
      active = next
    }
    if (active !== 'third') c.setMode(store.cameraMode)

    const tp = cameraState.teleportRequest
    if (tp) {
      cameraState.teleportRequest = null
      c.setMode(store.cameraMode)
      c.teleport(tp.x, tp.z, terrainHeight, tp.yaw, tp.pitch)
      const yaw = tp.yaw ?? p.heading
      p.place(tp.x, tp.z, yaw, terrainHeight, tp.yaw ?? p.yaw, tp.pitch !== undefined ? ORBIT.pitch + tp.pitch : p.pitch, settings.aspect)
      handoff.t = 1
    }

    // the settings slider moves the third-person camera
    if (store.cameraDistance !== syncedDistance) {
      syncedDistance = store.cameraDistance
      p.targetDistance = clamp(store.cameraDistance, ORBIT.minDistance, ORBIT.maxDistance)
    }

    let zoom = 0
    if (store.hasEntered) {
      readMoveIntent(inputState, intent)
      frameInput.moveX = intent.x
      frameInput.moveY = intent.y
      frameInput.run = intent.run
      frameInput.jumpPressed = inputState.jumpPresses > 0
      frameInput.jumpHeld = inputState.jump
      frameInput.lookYaw = inputState.lookYaw
      frameInput.lookPitch = inputState.lookPitch
      zoom = inputState.zoom
    } else {
      frameInput.moveX = frameInput.moveY = 0
      frameInput.run = frameInput.jumpPressed = frameInput.jumpHeld = false
      frameInput.lookYaw = frameInput.lookPitch = 0
    }
    inputState.jumpPresses = 0
    inputState.lookYaw = 0
    inputState.lookPitch = 0
    inputState.zoom = 0
    const moving = frameInput.moveX !== 0 || frameInput.moveY !== 0
    const jumped = frameInput.jumpPressed

    settings.headBob = store.headBob
    const frameDt = Math.min(Math.max(delta, 0), 0.25)

    if (active === 'third') {
      p.heavy = worldState.blend
      playerInput.moveX = frameInput.moveX
      playerInput.moveY = frameInput.moveY
      playerInput.run = frameInput.run
      playerInput.jumpPressed = frameInput.jumpPressed
      playerInput.lookYaw = frameInput.lookYaw
      playerInput.lookPitch = frameInput.lookPitch
      playerInput.zoom = zoom
      const time = sharedUniforms.uTime.value
      let remaining = frameDt
      let pose = p.pose
      while (remaining > 1e-6) {
        const dt = Math.min(remaining, 1 / 30)
        remaining -= dt
        pose = p.update(dt, playerInput, terrainHeight, settings.aspect)
        if (p.jumped) characterEvents.emit('jump', time, p.x, p.y, p.z, Math.min(1.5, 0.6 + p.speed / 7))
        if (p.landed >= 0) characterEvents.emit('land', time, p.x, p.y, p.z, p.landed)
        playerInput.lookYaw = playerInput.lookPitch = playerInput.zoom = 0
        playerInput.jumpPressed = false
      }
      // the Tree of Eternity's trunk and roots are solid
      collideTree(p)
      collideChapel(p)
      collideForest(p)
      if (zoom !== 0) zoomIdle = 0
      else zoomIdle += frameDt
      if (zoomIdle > 0.6 && Math.abs(p.targetDistance - store.cameraDistance) > 0.01) {
        store.setCameraDistance(Math.round(p.targetDistance * 100) / 100)
        syncedDistance = gardenStore.getState().cameraDistance
      }
      const shown = blendPose(pose, frameDt)
      pushCameraOutOfTree(shown)
      pushCameraForChapel(shown, p.x, p.z)
      publish(camera, shown)
      // hide the body when the (blended) camera is against the head
      const hx = shown.x - p.x
      const hy = shown.y - (p.y + ORBIT.headHeight)
      const hz = shown.z - p.z
      const near = Math.hypot(hx, hy, hz) < ORBIT.hideDistance + 0.1
      writeThird(p, (!near && p.bodyVisible) || !!startup.charCam, 'third')
      characterState.cameraDistance = Math.hypot(hx, hy, hz)
      return
    }

    // first person / cinematic: the original camera brain
    // large frame gaps (tab switch, shader compile) are split into stable sub-steps
    let remaining = frameDt
    let first = true
    while (remaining > 1e-6) {
      const dt = Math.min(remaining, 1 / 30)
      remaining -= dt
      c.update(dt, frameInput, environmentState, settings, terrainHeight)
      if (first) {
        first = false
        frameInput.lookYaw = frameInput.lookPitch = 0
        frameInput.jumpPressed = false
      }
    }
    if (active === 'first') {
      collideTree(c.walk)
      collideChapel(c.walk)
      collideForest(c.walk)
    }
    publish(camera, blendPose(c.pose, frameDt))
    if (active === 'first') writeFirst(c, frameDt, moving, jumped)
    else writeCine(camera, frameDt)
  }, FRAME_PRIORITY.controls)

  useSubsystemReady('controls', true)
  return null
}
