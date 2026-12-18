import { gardenStore } from '../../stores/useGardenStore'
import { startup } from '../../config/startup'

/**
 * Pointer-lock target registry. The CameraRig registers its canvas; DOM code (the
 * intro overlay) can then request the lock from inside its own user gesture.
 */
let target: HTMLElement | null = null

export function setPointerLockTarget(el: HTMLElement | null): void {
  target = el
}

export function getPointerLockTarget(): HTMLElement | null {
  return target
}

export function isPointerLocked(): boolean {
  return typeof document !== 'undefined' && !!target && document.pointerLockElement === target
}

/** Requests mouse-look. Must run inside a user gesture; failures are silent. */
export function requestPointerLock(): void {
  if (startup.capture || !target || typeof document === 'undefined') return
  if (document.pointerLockElement === target) return
  if (gardenStore.getState().inputMode === 'touch') return
  try {
    const r = target.requestPointerLock() as unknown
    if (r && typeof (r as Promise<void>).catch === 'function') (r as Promise<void>).catch(() => {})
  } catch {
    // locked out (e.g. re-lock cooldown after Esc): the drag-to-look fallback still works
  }
}

export function exitPointerLock(): void {
  if (typeof document !== 'undefined' && document.pointerLockElement) document.exitPointerLock()
}
