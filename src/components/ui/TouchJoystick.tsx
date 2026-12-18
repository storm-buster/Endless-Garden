import { useEffect, useRef } from 'react'
import { inputState } from '../../systems/input/inputState'
import { STICK_RADIUS } from '../../systems/input/pointer'
import { addUiFrame } from './uiLoop'

/**
 * Visual for the floating touch joystick (input handling lives in systems/input).
 * Appears where the left thumb lands; the knob follows it, glowing when running.
 */
export function TouchJoystick() {
  const ringRef = useRef<HTMLDivElement>(null)
  const knobRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let wasActive = false
    return addUiFrame(() => {
      const ring = ringRef.current
      const knob = knobRef.current
      if (!ring || !knob) return
      const active = inputState.stickActive
      if (active !== wasActive) {
        wasActive = active
        ring.dataset.active = active ? 'true' : 'false'
      }
      if (!active) return
      ring.style.transform = `translate3d(${inputState.stickOriginX - STICK_RADIUS}px, ${inputState.stickOriginY - STICK_RADIUS}px, 0)`
      knob.style.transform = `translate3d(${inputState.stickKnobX}px, ${inputState.stickKnobY}px, 0)`
      ring.dataset.run = inputState.stickRun ? 'true' : 'false'
    })
  }, [])

  return (
    <div className="eg-stick" ref={ringRef} data-active="false" aria-hidden="true" style={{ width: STICK_RADIUS * 2, height: STICK_RADIUS * 2 }}>
      <div className="eg-stick__knob" ref={knobRef} />
    </div>
  )
}
