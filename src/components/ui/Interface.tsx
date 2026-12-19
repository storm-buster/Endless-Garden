import '@fontsource/cormorant-garamond/300.css'
import '@fontsource/cormorant-garamond/400-italic.css'
import '@fontsource-variable/inter'
import '../../styles/interface.css'
import { useCallback, useEffect, useRef, useState } from 'react'
import { gardenStore, useGardenStore } from '../../stores/useGardenStore'
import { startup } from '../../config/startup'
import { environmentState } from '../../systems/lighting/environment'
import { acquireKeyboard } from '../../systems/input/keyboard'
import { moveActionFor } from '../../systems/input/keys'
import { addUiFrame } from './uiLoop'
import { applyPalette, uiPalette } from './uiTheme'
import { ControlBar } from './ControlBar'
import { IntroOverlay } from './IntroOverlay'
import { Hints } from './Hints'
import { TouchJoystick } from './TouchJoystick'

/**
 * The minimal DOM interface over the garden: intro title card, fading control hints,
 * the translucent control bar (+ settings popover) and the touch joystick visual.
 *
 *  - Colours follow `environmentState.uiDarkness` through CSS variables, written from
 *    the shared rAF loop only when they change (no React re-render).
 *  - The bar fades after 3 s without activity and returns on mouse move, touch or key
 *    (mouse-look while the pointer is locked does not count). H hides it entirely.
 *  - Pointer clicks never leave focus on a control, so Space / arrows keep moving the
 *    camera; keyboard (Tab) focus stays fully accessible.
 */
const IDLE_MS = 3000

export default function Interface() {
  const rootRef = useRef<HTMLDivElement>(null)
  const hasEntered = useGardenStore((s) => s.hasEntered)
  const uiVisible = useGardenStore((s) => s.uiVisible)
  const touch = useGardenStore((s) => s.inputMode === 'touch')
  const world = useGardenStore((s) => s.world)
  // the intro stays mounted while it fades out
  const [introMounted, setIntroMounted] = useState(() => !gardenStore.getState().hasEntered)
  const onIntroDone = useCallback(() => setIntroMounted(false), [])

  useEffect(() => acquireKeyboard(), [])

  // adaptive colours
  useEffect(() => {
    let last = -1
    return addUiFrame(() => {
      const d = environmentState.uiDarkness
      if (Math.abs(d - last) < 0.004 || !rootRef.current) return
      last = d
      applyPalette(rootRef.current, uiPalette(d))
    })
  }, [])

  // activity → idle fading
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    let lastActive = performance.now()
    let hovering = false
    let idle = false
    const setIdle = (v: boolean) => {
      if (v === idle) return
      idle = v
      root.dataset.idle = v ? 'true' : 'false'
    }
    const wake = () => {
      lastActive = performance.now()
      setIdle(false)
    }
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && document.pointerLockElement) return // looking around
      if (e.pointerType === 'mouse') gardenStore.getState().setInputMode('pointer')
      wake()
    }
    const onKey = (e: KeyboardEvent) => {
      const move = moveActionFor(e.code)
      if (move && document.pointerLockElement) return
      wake()
    }
    const onLockChange = () => {
      if (!document.pointerLockElement) wake()
    }
    const bar = () => root.querySelector('.eg-bar')
    const onOver = (e: PointerEvent) => {
      hovering = !!bar()?.contains(e.target as Node)
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    window.addEventListener('pointerdown', wake, { passive: true })
    window.addEventListener('keydown', onKey)
    window.addEventListener('wheel', wake, { passive: true })
    window.addEventListener('pointerover', onOver, { passive: true })
    document.addEventListener('pointerlockchange', onLockChange)
    const timer = window.setInterval(() => {
      const s = gardenStore.getState()
      const busy =
        startup.capture ||
        !s.hasEntered ||
        s.settingsOpen ||
        hovering ||
        !!root.querySelector('[data-dragging]') ||
        !!bar()?.contains(document.activeElement)
      if (busy) lastActive = performance.now()
      const locked = !!document.pointerLockElement
      setIdle(performance.now() - lastActive > (locked ? IDLE_MS * 0.5 : IDLE_MS))
    }, 250)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerdown', wake)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('wheel', wake)
      window.removeEventListener('pointerover', onOver)
      document.removeEventListener('pointerlockchange', onLockChange)
      window.clearInterval(timer)
    }
  }, [])

  // a pointer click must not leave focus on a control (keeps Space/arrows for the garden)
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const onUp = (e: PointerEvent) => {
      if (!root.contains(e.target as Node)) return
      window.setTimeout(() => {
        const el = document.activeElement
        if (el instanceof HTMLElement && root.contains(el) && !el.classList.contains('eg-intro__enter')) el.blur()
      }, 0)
    }
    window.addEventListener('pointerup', onUp, true)
    return () => window.removeEventListener('pointerup', onUp, true)
  }, [])

  return (
    <div
      ref={rootRef}
      className="eg-ui"
      data-entered={hasEntered || undefined}
      data-visible={uiVisible ? 'true' : 'false'}
      data-idle="false"
      data-capture={startup.capture || undefined}
      data-touch={touch || undefined}
      data-world={world}
    >
      {introMounted && <IntroOverlay onEntered={onIntroDone} />}
      {hasEntered && uiVisible && !startup.capture && <Hints entered={hasEntered} />}
      {hasEntered && touch && <TouchJoystick />}
      {hasEntered && (
        <div className="eg-bar-wrap" aria-hidden={!uiVisible} inert={!uiVisible || undefined}>
          <ControlBar />
        </div>
      )}
    </div>
  )
}
