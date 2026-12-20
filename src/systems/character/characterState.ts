import { Vector3 } from 'three'
import type { CharacterId, ViewMode } from '../../stores/useGardenStore'

/**
 * Playable character: live runtime state (mutable singleton, no React).
 *
 * Writers (one owner per field group):
 *   controls   (CameraRig / player controller, FRAME_PRIORITY.controls)  body physics block
 *   animator   (character priority)                                       pose outputs block
 *   transform  (character priority, before the animator)                  selection + transformation block
 *   animator   sword block (draw / sheathe timing; the store holds the request)
 * Everyone may read everything.
 *
 * Conventions: world units are metres, Y up. `heading` uses the camera-yaw convention
 * (0 faces -Z, +PI/2 faces -X); the character root's rotation.y equals `heading`, so
 * the model is authored facing -Z with its right hand toward +X.
 */
export type Gender = CharacterId
export type { ViewMode }

export type Gait = 'idle' | 'walk' | 'run' | 'sprint'

export const characterState = {
  // ---- body physics (controls) -------------------------------------------------
  /** true once the controller has placed the character */
  initialized: false,
  /** ground contact point between the feet (world) */
  position: new Vector3(),
  /** world velocity (m/s); y is the vertical velocity */
  velocity: new Vector3(),
  heading: 0,
  /** rad/s, signed like heading */
  headingVelocity: 0,
  /** horizontal speed (m/s) */
  speed: 0,
  /** input magnitude 0..1 this frame (0 = no movement keys / stick) */
  moveInput: 0,
  /** world-space wished move direction (unit, xz) while moveInput > 0 */
  moveDirX: 0,
  moveDirZ: -1,
  gait: 'idle' as Gait,
  sprinting: false,
  grounded: true,
  /** terrain height under `position` */
  groundHeight: 0,
  /** seconds airborne (0 on the ground) */
  airTime: 0,
  /** seconds since the last movement / jump input (idle behaviours) */
  idleTime: 0,
  /** false when the body must not be drawn (first-person view, cinematic camera) */
  visible: true,
  view: 'third' as ViewMode,
  /** camera distance to the character's head (m); first-person = 0 */
  cameraDistance: 3.4,

  // ---- pose outputs (animator, world space, valid after the character update) ---
  leftFoot: new Vector3(),
  rightFoot: new Vector3(),
  /** foot on the ground and carrying weight (0 = left, 1 = right) */
  footPlanted: [true, true] as [boolean, boolean],
  handR: new Vector3(),
  handL: new Vector3(),
  head: new Vector3(),
  chest: new Vector3(),
  pendant: new Vector3(),
  swordTip: new Vector3(),
  /** current contextual idle behaviour ('' = none) */
  idleAction: '',

  // ---- selection + transformation (transform) ---------------------------------
  /** the character currently in control (switch target once the swap point passes) */
  gender: 'male' as Gender,
  /** switch dissolve in progress */
  switching: false,
  /** 0..1 progress of the current switch (1 when idle) */
  switchT: 1,
  /** overall dimensional transformation 0 (celestial) .. 1 (fallen), follows worldState */
  corrupt: 0,

  // ---- sword (animator; request = gardenStore.swordDrawn) ---------------------
  /** the sword is parented to the right hand (false = on the back) */
  swordInHand: true,
  /** 1 = held ready, 0 = fully sheathed; animates during draw/sheathe */
  swordT: 1,
}

export type CharacterState = typeof characterState

// ---------------------------------------------------------------------------------
// Events: a fixed ring (no allocations). Producers emit; consumers keep a cursor.

export type CharacterEventType =
  | 'step' // animator: a foot touched down (foot, x/y/z = contact point, strength 0..1+)
  | 'scuff' // animator: a foot pivots / slides on the spot (turn in place)
  | 'jump' // controls: take-off
  | 'land' // controls: touch-down (strength = impact speed / 6)
  | 'swordDraw' // animator: draw starts
  | 'swordSheathe' // animator: sheathe starts
  | 'swordSocket' // animator: the sword changed socket (tag 'hand' | 'back')
  | 'switchStart' // transform: character switch begins (tag = target gender)
  | 'switchSwap' // transform: control passes to the other character
  | 'switchEnd' // transform: switch finished
  | 'idleAction' // animator: a contextual idle behaviour starts (tag = name)
  | 'corruptStage' // transform: transformation stage reached (strength = stage 1..4, tag 'in' | 'out')
  | 'awaken' // transform: the corrupted sword's energy pulse (stage 4)

export interface CharacterEvent {
  seq: number
  type: CharacterEventType
  /** sharedUniforms.uTime at emission */
  time: number
  foot: 0 | 1
  x: number
  y: number
  z: number
  strength: number
  tag: string
}

const RING = 64

export const characterEvents = {
  /** sequence number of the next event (cursor value meaning "nothing new") */
  seq: 0,
  ring: Array.from({ length: RING }, (): CharacterEvent => ({ seq: -1, type: 'step', time: 0, foot: 0, x: 0, y: 0, z: 0, strength: 0, tag: '' })),
  emit(type: CharacterEventType, time: number, x = 0, y = 0, z = 0, strength = 1, foot: 0 | 1 = 0, tag = ''): void {
    const e = this.ring[this.seq % RING]
    e.seq = this.seq
    e.type = type
    e.time = time
    e.x = x
    e.y = y
    e.z = z
    e.strength = strength
    e.foot = foot
    e.tag = tag
    this.seq++
  },
  /** Calls `fn` for every event with seq >= cursor (oldest first); returns the new cursor. */
  read(cursor: number, fn: (e: CharacterEvent) => void): number {
    const from = Math.max(cursor, this.seq - RING)
    for (let s = from; s < this.seq; s++) fn(this.ring[s % RING])
    return this.seq
  },
}
