/**
 * Pure keyboard mapping and focus rules (unit-tested, no DOM access).
 *
 * Movement uses physical key codes (WASD stays under the left hand on AZERTY/QWERTZ);
 * letter shortcuts use the printed key so "C", "V", "H", "K", "U", "F", "I" match the keycap.
 */
export type MoveAction = 'forward' | 'back' | 'left' | 'right' | 'run' | 'jump'
export type ShortcutAction = 'cinematic' | 'fullscreen' | 'toggleUi' | 'world' | 'character' | 'view' | 'sword' | 'escape'

const MOVE_CODES: Record<string, MoveAction> = {
  KeyW: 'forward',
  ArrowUp: 'forward',
  KeyS: 'back',
  ArrowDown: 'back',
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
  ShiftLeft: 'run',
  ShiftRight: 'run',
  Space: 'jump',
}

export function moveActionFor(code: string): MoveAction | undefined {
  return MOVE_CODES[code]
}

export function shortcutFor(key: string, code: string): ShortcutAction | undefined {
  const k = key.length === 1 ? key.toLowerCase() : key
  if (k === 'Escape') return 'escape'
  const is = (letter: string, keyCode: string) => k === letter || (k === 'Unidentified' && code === keyCode)
  if (is('c', 'KeyC')) return 'character'
  if (is('v', 'KeyV')) return 'view'
  if (is('h', 'KeyH')) return 'sword'
  if (is('k', 'KeyK')) return 'cinematic'
  if (is('u', 'KeyU')) return 'toggleUi'
  if (is('f', 'KeyF')) return 'fullscreen'
  if (is('i', 'KeyI')) return 'world'
  return undefined
}

/** Minimal description of the focused element (keeps the rule testable without a DOM). */
export interface KeyTargetInfo {
  tag: string
  role?: string | null
  type?: string | null
  editable?: boolean
}

const SLIDER_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])
const BUTTON_KEYS = new Set(['Space', 'Enter', 'NumpadEnter'])

/**
 * True when the focused control needs this key itself (so the garden must not react).
 * Everything else always reaches the garden, so a click on the bar never "steals"
 * the movement keys or shortcuts.
 */
export function controlOwnsKey(target: KeyTargetInfo | null, code: string): boolean {
  if (!target) return false
  const tag = target.tag.toLowerCase()
  if (target.editable || tag === 'textarea') return true
  if (tag === 'select') return SLIDER_KEYS.has(code) || BUTTON_KEYS.has(code)
  if (tag === 'input') {
    const type = (target.type ?? 'text').toLowerCase()
    if (type === 'range') return SLIDER_KEYS.has(code)
    if (type === 'checkbox' || type === 'radio' || type === 'button') return BUTTON_KEYS.has(code)
    return true // text-like inputs own every key
  }
  const role = target.role ?? ''
  if (role === 'slider') return SLIDER_KEYS.has(code)
  if (role === 'radio') return SLIDER_KEYS.has(code) || BUTTON_KEYS.has(code)
  if (tag === 'button' || role === 'button' || role === 'switch') return BUTTON_KEYS.has(code)
  return false
}
