import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { gardenStore, useGardenStore } from '../../stores/useGardenStore'
import { useSceneReady } from '../../hooks/useSceneReady'
import { unlockAudio } from '../../systems/audio/context'
import { requestPointerLock } from '../../systems/input/pointerLock'

/**
 * Title card. While the garden grows (shaders, first chunks) it shows a quiet
 * "Growing the garden…"; then "Click to enter" / "Tap to enter". Entering is the user
 * gesture that starts the audio and (on desktop) locks the pointer for mouse look.
 */
const FADE_MS = 1700

export function IntroOverlay({ onEntered }: { onEntered: () => void }) {
  const ready = useSceneReady()
  const touch = useGardenStore((s) => s.inputMode === 'touch')
  const [leaving, setLeaving] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const pointerType = useRef<string>('')

  useEffect(() => {
    if (ready) buttonRef.current?.focus({ preventScroll: true })
  }, [ready])

  useEffect(() => {
    if (!leaving) return
    const id = window.setTimeout(onEntered, FADE_MS)
    return () => window.clearTimeout(id)
  }, [leaving, onEntered])

  const enter = () => {
    if (!ready || leaving) return
    const store = gardenStore.getState()
    if (pointerType.current === 'touch') store.setInputMode('touch')
    else if (pointerType.current) store.setInputMode('pointer')
    if (store.audioEnabled) unlockAudio()
    store.enter()
    if (gardenStore.getState().inputMode !== 'touch') requestPointerLock()
    setLeaving(true)
  }

  const onPointerDown = (e: PointerEvent) => {
    pointerType.current = e.pointerType
  }

  return (
    <div
      className="eg-intro"
      data-ready={ready || undefined}
      data-leaving={leaving || undefined}
      onPointerDown={onPointerDown}
      onClick={enter}
    >
      <div className="eg-intro__inner">
        <h1 className="eg-intro__title">The Endless Garden</h1>
        <p className="eg-intro__subtitle">Wander a meadow without end, from first light to starlight.</p>
        <div className="eg-intro__cta">
          <span className="eg-intro__loading" aria-live="polite">
            {ready ? '' : 'Growing the garden…'}
          </span>
          <button
            ref={buttonRef}
            type="button"
            className="eg-intro__enter"
            disabled={!ready}
            aria-hidden={!ready}
            tabIndex={ready ? 0 : -1}
            onClick={(e) => {
              e.stopPropagation()
              if (e.detail === 0) pointerType.current = '' // keyboard activation
              enter()
            }}
          >
            {touch ? 'Tap to enter' : 'Click to enter'}
          </button>
        </div>
      </div>
    </div>
  )
}
