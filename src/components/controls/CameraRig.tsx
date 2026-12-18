import { useEffect, useLayoutEffect } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import type { PerspectiveCamera } from 'three'
import { FRAME_PRIORITY } from '../../config/frame'
import { WORLD } from '../../config/world'
import { startup } from '../../config/startup'
import { gardenStore } from '../../stores/useGardenStore'
import { cameraState } from '../../systems/camera/cameraState'
import { terrainHeight } from '../../systems/terrain/heightField'
import { environmentState } from '../../systems/lighting/environment'
import { useSubsystemReady } from '../../hooks/useSubsystemReady'
import { DEG2RAD } from '../../utils/math'
import { hasMoveInput, inputState, readMoveIntent, type MoveIntent } from '../../systems/input/inputState'
import { acquireKeyboard } from '../../systems/input/keyboard'
import { attachPointerControls } from '../../systems/input/pointer'
import { CameraController, type ControllerInput } from './cameraController'
import { wrapAngle } from './angles'

/**
 * Camera & exploration (subsystem "controls").
 *
 * Desktop: click the garden to look around with the mouse (pointer lock, Esc frees
 * the cursor), W A S D / arrows to walk, Shift to run, Space for a gentle rise.
 * Touch: left thumb = floating joystick, drag elsewhere = look.
 * C toggles the cinematic camera, which glides endlessly through the meadow; any
 * movement input hands control back. All motion is eased; the pose is published to
 * `cameraState` every frame and survives canvas remounts (the controller is a
 * module-level singleton).
 */
let controller: CameraController | null = null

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

const intent: MoveIntent = { x: 0, y: 0, run: false }
const frameInput: ControllerInput = { moveX: 0, moveY: 0, run: false, jumpPressed: false, jumpHeld: false, lookYaw: 0, lookPitch: 0 }
const settings = { headBob: true, aspect: 16 / 9 }

function publish(camera: PerspectiveCamera, c: CameraController): void {
  const p = c.pose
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

export default function CameraRig() {
  const camera = useThree((s) => s.camera) as PerspectiveCamera
  const canvas = useThree((s) => s.gl.domElement)

  useLayoutEffect(() => {
    const c = getController()
    c.setMode(gardenStore.getState().cameraMode)
    // first pose without advancing time: deterministic initial frame
    settings.aspect = camera.aspect || 16 / 9
    settings.headBob = gardenStore.getState().headBob
    c.syncPose()
    publish(camera, c)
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
    const store = gardenStore.getState()

    const tp = cameraState.teleportRequest
    if (tp) {
      cameraState.teleportRequest = null
      c.setMode(store.cameraMode)
      c.teleport(tp.x, tp.z, terrainHeight, tp.yaw, tp.pitch)
    }

    // taking the controls back from the cinematic camera
    if (store.cameraMode === 'cinematic' && store.hasEntered && hasMoveInput(inputState)) {
      store.setCameraMode('explore')
    }
    c.setMode(gardenStore.getState().cameraMode)

    if (store.hasEntered) {
      readMoveIntent(inputState, intent)
      frameInput.moveX = intent.x
      frameInput.moveY = intent.y
      frameInput.run = intent.run
      frameInput.jumpPressed = inputState.jumpPresses > 0
      frameInput.jumpHeld = inputState.jump
      frameInput.lookYaw = inputState.lookYaw
      frameInput.lookPitch = inputState.lookPitch
    } else {
      frameInput.moveX = frameInput.moveY = 0
      frameInput.run = frameInput.jumpPressed = frameInput.jumpHeld = false
      frameInput.lookYaw = frameInput.lookPitch = 0
    }
    inputState.jumpPresses = 0
    inputState.lookYaw = 0
    inputState.lookPitch = 0

    settings.headBob = store.headBob
    settings.aspect = camera.aspect || 16 / 9

    // large frame gaps (tab switch, shader compile) are split into stable sub-steps
    let remaining = Math.min(delta, 0.25)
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
    publish(camera, c)
  }, FRAME_PRIORITY.controls)

  useSubsystemReady('controls', true)
  return null
}
