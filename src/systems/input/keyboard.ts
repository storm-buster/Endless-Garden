import { gardenStore } from '../../stores/useGardenStore'
import { inputState, releaseAllKeys } from './inputState'
import { controlOwnsKey, moveActionFor, shortcutFor, type KeyTargetInfo } from './keys'
import { toggleFullscreen } from './fullscreen'

/**
 * Global keyboard handling (movement + shortcuts). Attached once on `window`
 * (reference counted, so both the CameraRig and the Interface can request it).
 *
 *   W A S D / arrows  move        Shift  run / sprint  Space  jump
 *   C  switch character           V  perspective       H  draw / sheathe the sword
 *   K  cinematic camera           U  hide / show the interface
 *   I  toggle the Inverted World  F  fullscreen
 *   Esc  closes the settings popover (the browser releases pointer lock itself)
 */
let refs = 0

function describeTarget(t: EventTarget | null): KeyTargetInfo | null {
  if (!(t instanceof HTMLElement) || t === document.body) return null
  return {
    tag: t.tagName,
    role: t.getAttribute('role'),
    type: t instanceof HTMLInputElement ? t.type : null,
    editable: t.isContentEditable,
  }
}

function onKeyDown(e: KeyboardEvent): void {
  const store = gardenStore.getState()
  if (!store.hasEntered) return
  if (e.ctrlKey || e.metaKey || e.altKey) return // never hijack browser/OS shortcuts
  if (controlOwnsKey(describeTarget(e.target), e.code)) return

  const move = moveActionFor(e.code)
  if (move) {
    if (move === 'jump') {
      if (!e.repeat) inputState.jumpPresses++
      inputState.jump = true
    } else {
      inputState[move] = true
    }
    if (move !== 'run') inputState.lastMoveAt = performance.now()
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault()
    return
  }
  if (e.repeat) return
  switch (shortcutFor(e.key, e.code)) {
    case 'cinematic':
      store.toggleCameraMode()
      break
    case 'fullscreen':
      toggleFullscreen()
      break
    case 'toggleUi':
      store.toggleUi()
      break
    case 'world':
      store.toggleWorld()
      break
    case 'character':
      store.toggleCharacter()
      break
    case 'view':
      store.toggleView()
      break
    case 'sword':
      store.toggleSword()
      break
    case 'escape':
      if (store.settingsOpen) store.setSettingsOpen(false)
      break
    default:
  }
}

function onKeyUp(e: KeyboardEvent): void {
  const move = moveActionFor(e.code)
  if (!move) return
  if (move === 'jump') inputState.jump = false
  else inputState[move] = false
}

function onBlur(): void {
  releaseAllKeys(inputState)
}

function onVisibility(): void {
  if (document.hidden) releaseAllKeys(inputState)
}

/** Starts listening (idempotent); returns the matching release function. */
export function acquireKeyboard(): () => void {
  if (refs++ === 0) {
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    document.addEventListener('visibilitychange', onVisibility)
  }
  let released = false
  return () => {
    if (released) return
    released = true
    if (--refs === 0) {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', onVisibility)
      releaseAllKeys(inputState)
    }
  }
}
