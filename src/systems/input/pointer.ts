import { gardenStore } from '../../stores/useGardenStore'
import { inputState, resetStick } from './inputState'
import { requestPointerLock, setPointerLockTarget } from './pointerLock'

/**
 * Mouse look (pointer lock, with click-and-drag as fallback) and touch controls on
 * the canvas element:
 *  - touch starting on the left 45 % of the screen → floating virtual joystick
 *  - touch starting elsewhere → drag to look
 * Pointer events on the interface never reach the canvas, so the bar can't lock.
 */
export const MOUSE_RADIANS_PER_PX = 0.0022
/** Touch: a full-width swipe turns ~160°. */
const TOUCH_TURN_PER_WIDTH = Math.PI * 0.9
export const STICK_RADIUS = 56
const STICK_DEAD_ZONE = 0.12
const STICK_RUN_DISTANCE = 1.55 // × radius
const MAX_MOUSE_STEP = 220 // px, guards against the first-event spike after locking
const JOYSTICK_ZONE = 0.45

export function stickResponse(dx: number, dy: number, radius: number): { x: number; y: number; run: boolean } {
  const dist = Math.hypot(dx, dy)
  if (dist < 1e-6) return { x: 0, y: 0, run: false }
  const m = Math.min(1, dist / radius)
  // dead zone, then a soft curve so small pushes give slow, precise walking
  const t = m <= STICK_DEAD_ZONE ? 0 : (m - STICK_DEAD_ZONE) / (1 - STICK_DEAD_ZONE)
  const shaped = t * (0.55 + 0.45 * t)
  return { x: (dx / dist) * shaped, y: (-dy / dist) * shaped, run: dist > radius * STICK_RUN_DISTANCE }
}

function addLook(dxPx: number, dyPx: number, radiansPerPx: number): void {
  const s = gardenStore.getState()
  const k = radiansPerPx * s.mouseSensitivity
  inputState.lookYaw -= dxPx * k
  inputState.lookPitch -= dyPx * k * (s.invertY ? -1 : 1)
  inputState.lastLookAt = performance.now()
}

export function attachPointerControls(canvas: HTMLElement): () => void {
  let dragId = -1 // mouse drag-to-look fallback when pointer lock is unavailable
  let stickId = -1
  let lookId = -1
  let lookX = 0
  let lookY = 0

  setPointerLockTarget(canvas)
  canvas.style.touchAction = 'none'

  const onLockChange = () => {
    const locked = document.pointerLockElement === canvas
    gardenStore.getState().setPointerLocked(locked)
  }

  const onPointerDown = (e: PointerEvent) => {
    const store = gardenStore.getState()
    if (!store.hasEntered) return
    if (e.pointerType === 'touch') {
      store.setInputMode('touch')
      if (store.settingsOpen) store.setSettingsOpen(false)
      const rect = canvas.getBoundingClientRect()
      const zoneX = (e.clientX - rect.left) / Math.max(1, rect.width)
      if (stickId < 0 && zoneX < JOYSTICK_ZONE) {
        stickId = e.pointerId
        inputState.stickActive = true
        inputState.stickOriginX = e.clientX
        inputState.stickOriginY = e.clientY
        inputState.stickKnobX = inputState.stickKnobY = 0
        inputState.stickX = inputState.stickY = 0
      } else if (lookId < 0) {
        lookId = e.pointerId
        lookX = e.clientX
        lookY = e.clientY
      }
      canvas.setPointerCapture?.(e.pointerId)
      e.preventDefault()
      return
    }
    // mouse / pen
    store.setInputMode('pointer')
    if (e.button !== 0) return
    if (store.settingsOpen) {
      store.setSettingsOpen(false)
      return
    }
    requestPointerLock()
    dragId = e.pointerId
  }

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') {
      if (e.pointerId === stickId) {
        const dx = e.clientX - inputState.stickOriginX
        const dy = e.clientY - inputState.stickOriginY
        const r = stickResponse(dx, dy, STICK_RADIUS)
        inputState.stickX = r.x
        inputState.stickY = r.y
        inputState.stickRun = r.run
        const d = Math.hypot(dx, dy)
        const k = d > STICK_RADIUS ? STICK_RADIUS / d : 1
        inputState.stickKnobX = dx * k
        inputState.stickKnobY = dy * k
        inputState.lastMoveAt = performance.now()
      } else if (e.pointerId === lookId) {
        const width = Math.max(320, canvas.clientWidth)
        addLook(e.clientX - lookX, e.clientY - lookY, TOUCH_TURN_PER_WIDTH / width)
        lookX = e.clientX
        lookY = e.clientY
      }
      return
    }
    const locked = document.pointerLockElement === canvas
    if (!locked && (dragId < 0 || (e.buttons & 1) === 0)) return
    const mx = Math.max(-MAX_MOUSE_STEP, Math.min(MAX_MOUSE_STEP, e.movementX || 0))
    const my = Math.max(-MAX_MOUSE_STEP, Math.min(MAX_MOUSE_STEP, e.movementY || 0))
    addLook(mx, my, MOUSE_RADIANS_PER_PX)
  }

  const endPointer = (e: PointerEvent) => {
    if (e.pointerId === stickId) {
      stickId = -1
      resetStick(inputState)
    }
    if (e.pointerId === lookId) lookId = -1
    if (e.pointerId === dragId) dragId = -1
  }

  const onContextMenu = (e: Event) => e.preventDefault()

  // mouse wheel: third-person zoom (notches; pixel / line / page deltas normalised)
  const onWheel = (e: WheelEvent) => {
    if (!gardenStore.getState().hasEntered || e.ctrlKey) return
    const unit = e.deltaMode === 1 ? 3 : e.deltaMode === 2 ? 1 : 100
    inputState.zoom += Math.max(-4, Math.min(4, e.deltaY / unit))
    e.preventDefault()
  }

  canvas.addEventListener('wheel', onWheel, { passive: false })
  canvas.addEventListener('pointerdown', onPointerDown)
  // move events are listened on window so pointer-locked movement and captured
  // touches are never lost at the canvas edges
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', endPointer)
  window.addEventListener('pointercancel', endPointer)
  canvas.addEventListener('contextmenu', onContextMenu)
  document.addEventListener('pointerlockchange', onLockChange)

  return () => {
    canvas.removeEventListener('pointerdown', onPointerDown)
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', endPointer)
    window.removeEventListener('pointercancel', endPointer)
    canvas.removeEventListener('contextmenu', onContextMenu)
    canvas.removeEventListener('wheel', onWheel)
    document.removeEventListener('pointerlockchange', onLockChange)
    resetStick(inputState)
    setPointerLockTarget(null)
    if (document.pointerLockElement === canvas) document.exitPointerLock()
    gardenStore.getState().setPointerLocked(false)
  }
}
