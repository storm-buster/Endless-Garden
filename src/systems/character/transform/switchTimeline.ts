import type { Gender } from '../characterState'

/**
 * Character switch as one reversible scalar: `s` 0..1 = progress from `current` (fully
 * present at s = 0) to the other character (fully present at s = 1).
 *
 *   fade(current) = 1 - smoothstep(0, FADE_OUT_END, s)
 *   fade(other)   = smoothstep(FADE_IN_START, 1, s)
 *
 * The two dissolves overlap (both ~0.26 at s = 0.5) so a soft silhouette of light (or
 * shadow) stands between them; control passes at s = 0.5. Pressing C again mid-switch
 * simply runs s back (a little faster) toward the character that was leaving, so every
 * fade stays continuous, neither character is gone for more than a fraction of a second
 * and the switch can never stick. Pure (no three / store access): unit-tested.
 */
export const SWITCH_DURATION = 2.0
/** reversing toward the character that was leaving runs this much faster */
export const SWITCH_REVERSE_SPEED = 1.25
export const FADE_OUT_END = 0.72
export const FADE_IN_START = 0.28
export const SWAP_AT = 0.5

export type SwitchEventType = 'switchStart' | 'switchSwap' | 'switchEnd'

export interface SwitchState {
  /** the character fully present when s = 0 */
  current: Gender
  /** requested character */
  target: Gender
  /** 0..1 progress current -> other */
  s: number
  /** a switch (or its reversal) is running */
  active: boolean
}

export function otherGender(g: Gender): Gender {
  return g === 'male' ? 'female' : 'male'
}

export function createSwitchState(initial: Gender): SwitchState {
  return { current: initial, target: initial, s: 0, active: false }
}

function ss(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** dissolve value (uChFade) of `g` for the state */
export function switchFade(st: SwitchState, g: Gender): number {
  if (g === st.current) return st.s <= 0 ? 1 : 1 - ss(0, FADE_OUT_END, st.s)
  return st.s <= 0 ? 0 : ss(FADE_IN_START, 1, st.s)
}

/** the character in control (characterState.gender) */
export function controlGender(st: SwitchState): Gender {
  return st.s >= SWAP_AT ? otherGender(st.current) : st.current
}

/** 0..1 progress of the switch toward the requested character (1 when idle) */
export function switchProgress(st: SwitchState): number {
  if (!st.active) return 1
  return st.target === st.current ? 1 - st.s : st.s
}

/**
 * Advances the switch toward `target` by dt seconds. `emit(type, tag)` receives
 * switchStart (tag = requested character; also on every retarget), switchSwap (tag =
 * character taking control) and switchEnd (tag = character in control).
 */
export function stepSwitch(st: SwitchState, target: Gender, dt: number, emit?: (type: SwitchEventType, tag: Gender) => void): void {
  const step = Math.min(Math.max(dt, 0), 0.1)
  if (target !== st.target) {
    st.target = target
    // a fresh switch, or a retarget while one is running (reversal)
    if (target !== st.current || st.s > 0) emit?.('switchStart', target)
  }
  const goal = st.target === st.current ? 0 : 1
  if (goal === 0 && st.s <= 0) {
    st.s = 0
    st.active = false
    return
  }
  st.active = true
  const prev = st.s
  st.s = goal === 1 ? Math.min(1, st.s + step / SWITCH_DURATION) : Math.max(0, st.s - (step * SWITCH_REVERSE_SPEED) / SWITCH_DURATION)
  if (prev < SWAP_AT !== st.s < SWAP_AT) emit?.('switchSwap', st.s >= SWAP_AT ? otherGender(st.current) : st.current)
  if (st.s >= 1) {
    st.current = otherGender(st.current)
    st.s = 0
    st.active = false
    emit?.('switchEnd', st.current)
  } else if (goal === 0 && st.s <= 0) {
    st.s = 0
    st.active = false
    emit?.('switchEnd', st.current)
  }
}
