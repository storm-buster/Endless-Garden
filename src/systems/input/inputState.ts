/**
 * Live user input (mutable singleton). Written by DOM listeners (keyboard, mouse,
 * touch), consumed once per frame by the CameraRig. Look deltas are accumulated in
 * radians (sensitivity and invert already applied) and reset when consumed.
 */
export interface InputState {
  forward: boolean
  back: boolean
  left: boolean
  right: boolean
  run: boolean
  /** jump key currently held */
  jump: boolean
  /** jump presses not consumed yet (edge-triggered) */
  jumpPresses: number

  /** virtual joystick (touch): x = strafe right, y = forward, both in [-1, 1] */
  stickActive: boolean
  stickX: number
  stickY: number
  /** finger pushed well beyond the ring → run */
  stickRun: boolean
  /** screen-space joystick origin and knob offset (px), for the visual */
  stickOriginX: number
  stickOriginY: number
  stickKnobX: number
  stickKnobY: number

  /** accumulated look rotation (radians) since the last frame */
  lookYaw: number
  lookPitch: number
  /** accumulated wheel notches since the last frame (+ = zoom out) */
  zoom: number
  /** performance.now() of the last look input */
  lastLookAt: number
  /** performance.now() of the last movement input */
  lastMoveAt: number
}

export const inputState: InputState = {
  forward: false,
  back: false,
  left: false,
  right: false,
  run: false,
  jump: false,
  jumpPresses: 0,
  stickActive: false,
  stickX: 0,
  stickY: 0,
  stickRun: false,
  stickOriginX: 0,
  stickOriginY: 0,
  stickKnobX: 0,
  stickKnobY: 0,
  lookYaw: 0,
  lookPitch: 0,
  zoom: 0,
  lastLookAt: 0,
  lastMoveAt: 0,
}

export interface MoveIntent {
  /** strafe, +1 = right */
  x: number
  /** forward, +1 = forward */
  y: number
  run: boolean
}

/** Combines keyboard and joystick into one intent whose magnitude never exceeds 1. */
export function readMoveIntent(s: InputState, out: MoveIntent): MoveIntent {
  let x = (s.right ? 1 : 0) - (s.left ? 1 : 0)
  let y = (s.forward ? 1 : 0) - (s.back ? 1 : 0)
  if (s.stickActive) {
    x += s.stickX
    y += s.stickY
  }
  const m = Math.hypot(x, y)
  if (m > 1) {
    x /= m
    y /= m
  }
  out.x = x
  out.y = y
  out.run = s.run || (s.stickActive && s.stickRun)
  return out
}

export function hasMoveInput(s: InputState): boolean {
  return s.forward || s.back || s.left || s.right || (s.stickActive && Math.hypot(s.stickX, s.stickY) > 0.2)
}

/** Clears held keys (window blur, pointer-lock loss) so nothing stays stuck. */
export function releaseAllKeys(s: InputState): void {
  s.forward = s.back = s.left = s.right = s.run = s.jump = false
  s.jumpPresses = 0
}

export function resetStick(s: InputState): void {
  s.stickActive = false
  s.stickX = s.stickY = 0
  s.stickRun = false
  s.stickKnobX = s.stickKnobY = 0
}
