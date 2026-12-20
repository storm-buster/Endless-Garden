import type { Gender } from './characterState'
import type { BoneName } from './rig'

/**
 * Body volume contract (bind pose, model space - see rig.ts). The skin AND every
 * garment are generated from these numbers: garments offset outward from them, so a
 * change here moves the clothes with the body and nothing clips.
 *
 * Torso: elliptical rings stacked along Y (crotch .. neck top). `hx` = half width (X),
 * `hz` = half depth (Z), `cz` = ring centre Z (negative = forward, the character faces -Z),
 * `front` = extra forward bulge of the front half (chest / bust), `back` = extra backward
 * bulge of the back half (shoulder blades / seat).
 * Limbs: rings along each bone segment (t = 0 at the bone head, 1 at its tail);
 * `rx` = radius across the limb's side-to-side axis, `rz` = front-to-back radius.
 * Head: an ellipsoid; the face is modelled by the body workstream inside it.
 *
 * The body workstream may refine the skin's surface detail (muscle, collarbones, face)
 * but must stay within ~6 mm of these volumes.
 */
export interface TorsoRing {
  y: number
  hx: number
  hz: number
  cz: number
  front: number
  back: number
}

export interface LimbRing {
  t: number
  rx: number
  rz: number
}

export type LimbName = 'upperArm' | 'lowerArm' | 'hand' | 'upperLeg' | 'lowerLeg' | 'foot' | 'neck'

export interface BodyProfile {
  gender: Gender
  torso: TorsoRing[]
  limbs: Record<LimbName, LimbRing[]>
  head: { center: [number, number, number]; radii: [number, number, number] }
  /** total height to the top of the skull (hair adds to it) */
  height: number
  /** bones of each limb (R side; L = mirrored) */
  limbBones: Record<LimbName, BoneName>
}

const MALE_TORSO: TorsoRing[] = [
  { y: 0.86, hx: 0.135, hz: 0.1, cz: 0.0, front: 0.0, back: 0.01 },
  { y: 0.9, hx: 0.162, hz: 0.112, cz: 0.0, front: 0.0, back: 0.02 },
  { y: 0.98, hx: 0.172, hz: 0.118, cz: 0.004, front: 0.0, back: 0.022 },
  { y: 1.06, hx: 0.152, hz: 0.104, cz: 0.0, front: 0.004, back: 0.006 },
  { y: 1.12, hx: 0.142, hz: 0.1, cz: -0.004, front: 0.006, back: 0.0 },
  { y: 1.22, hx: 0.155, hz: 0.108, cz: -0.008, front: 0.01, back: 0.004 },
  { y: 1.32, hx: 0.172, hz: 0.118, cz: -0.012, front: 0.016, back: 0.012 },
  { y: 1.4, hx: 0.182, hz: 0.112, cz: -0.006, front: 0.01, back: 0.014 },
  { y: 1.448, hx: 0.168, hz: 0.096, cz: 0.004, front: 0.0, back: 0.01 },
  { y: 1.49, hx: 0.07, hz: 0.062, cz: 0.006, front: 0.0, back: 0.0 },
  { y: 1.57, hx: 0.056, hz: 0.056, cz: -0.004, front: 0.0, back: 0.0 },
]

const FEMALE_TORSO: TorsoRing[] = [
  { y: 0.86, hx: 0.142, hz: 0.104, cz: 0.0, front: 0.0, back: 0.015 },
  { y: 0.9, hx: 0.168, hz: 0.114, cz: 0.002, front: 0.0, back: 0.03 },
  { y: 0.96, hx: 0.172, hz: 0.112, cz: 0.004, front: 0.0, back: 0.028 },
  { y: 1.02, hx: 0.142, hz: 0.094, cz: 0.0, front: 0.002, back: 0.008 },
  { y: 1.07, hx: 0.118, hz: 0.086, cz: -0.004, front: 0.004, back: 0.0 },
  { y: 1.15, hx: 0.13, hz: 0.092, cz: -0.006, front: 0.008, back: 0.002 },
  { y: 1.22, hx: 0.142, hz: 0.1, cz: -0.012, front: 0.034, back: 0.008 },
  { y: 1.27, hx: 0.146, hz: 0.102, cz: -0.012, front: 0.036, back: 0.01 },
  { y: 1.32, hx: 0.15, hz: 0.096, cz: -0.006, front: 0.012, back: 0.012 },
  { y: 1.356, hx: 0.142, hz: 0.086, cz: 0.004, front: 0.0, back: 0.008 },
  { y: 1.395, hx: 0.06, hz: 0.054, cz: 0.006, front: 0.0, back: 0.0 },
  { y: 1.47, hx: 0.048, hz: 0.048, cz: -0.004, front: 0.0, back: 0.0 },
]

const MALE_LIMBS: Record<LimbName, LimbRing[]> = {
  upperArm: [
    { t: 0, rx: 0.056, rz: 0.054 },
    { t: 0.25, rx: 0.05, rz: 0.048 },
    { t: 0.6, rx: 0.043, rz: 0.044 },
    { t: 1, rx: 0.038, rz: 0.037 },
  ],
  lowerArm: [
    { t: 0, rx: 0.038, rz: 0.037 },
    { t: 0.3, rx: 0.039, rz: 0.035 },
    { t: 1, rx: 0.026, rz: 0.021 },
  ],
  hand: [
    { t: 0, rx: 0.028, rz: 0.017 },
    { t: 0.5, rx: 0.042, rz: 0.015 },
    { t: 1, rx: 0.044, rz: 0.012 },
  ],
  upperLeg: [
    { t: 0, rx: 0.088, rz: 0.09 },
    { t: 0.3, rx: 0.078, rz: 0.08 },
    { t: 0.75, rx: 0.062, rz: 0.062 },
    { t: 1, rx: 0.052, rz: 0.05 },
  ],
  lowerLeg: [
    { t: 0, rx: 0.05, rz: 0.05 },
    { t: 0.3, rx: 0.052, rz: 0.056 },
    { t: 0.8, rx: 0.036, rz: 0.036 },
    { t: 1, rx: 0.033, rz: 0.035 },
  ],
  foot: [
    { t: 0, rx: 0.036, rz: 0.045 },
    { t: 1, rx: 0.044, rz: 0.03 },
  ],
  neck: [
    { t: 0, rx: 0.062, rz: 0.06 },
    { t: 1, rx: 0.055, rz: 0.054 },
  ],
}

function scaleLimbs(src: Record<LimbName, LimbRing[]>, k: Partial<Record<LimbName, number>>): Record<LimbName, LimbRing[]> {
  const out = {} as Record<LimbName, LimbRing[]>
  for (const name of Object.keys(src) as LimbName[]) {
    const s = k[name] ?? 0.9
    out[name] = src[name].map((r) => ({ t: r.t, rx: r.rx * s, rz: r.rz * s }))
  }
  return out
}

const LIMB_BONES: Record<LimbName, BoneName> = {
  upperArm: 'upperArmR',
  lowerArm: 'lowerArmR',
  hand: 'handR',
  upperLeg: 'upperLegR',
  lowerLeg: 'lowerLegR',
  foot: 'footR',
  neck: 'neck',
}

export const BODY_PROFILES: Record<Gender, BodyProfile> = {
  male: {
    gender: 'male',
    torso: MALE_TORSO,
    limbs: MALE_LIMBS,
    head: { center: [0, 1.675, -0.012], radii: [0.079, 0.112, 0.098] },
    height: 1.787,
    limbBones: LIMB_BONES,
  },
  female: {
    gender: 'female',
    torso: FEMALE_TORSO,
    limbs: scaleLimbs(MALE_LIMBS, { upperArm: 0.84, lowerArm: 0.84, hand: 0.86, upperLeg: 0.95, lowerLeg: 0.9, foot: 0.88, neck: 0.84 }),
    head: { center: [0, 1.568, -0.011], radii: [0.075, 0.106, 0.093] },
    height: 1.674,
    limbBones: LIMB_BONES,
  },
}

export function bodyProfile(gender: Gender): BodyProfile {
  return BODY_PROFILES[gender]
}

/** Torso ring at height y (linear between rings, clamped). */
export function torsoAt(profile: BodyProfile, y: number, out: TorsoRing = { y: 0, hx: 0, hz: 0, cz: 0, front: 0, back: 0 }): TorsoRing {
  const r = profile.torso
  if (y <= r[0].y) return Object.assign(out, r[0], { y })
  for (let i = 1; i < r.length; i++) {
    if (y <= r[i].y) {
      const a = r[i - 1]
      const b = r[i]
      const t = (y - a.y) / (b.y - a.y)
      const s = t * t * (3 - 2 * t)
      out.y = y
      out.hx = a.hx + (b.hx - a.hx) * s
      out.hz = a.hz + (b.hz - a.hz) * s
      out.cz = a.cz + (b.cz - a.cz) * s
      out.front = a.front + (b.front - a.front) * s
      out.back = a.back + (b.back - a.back) * s
      return out
    }
  }
  return Object.assign(out, r[r.length - 1], { y })
}

/**
 * Point on the torso surface at height y and angle `a` (0 = +X side, PI/2 = front (-Z),
 * PI = -X side, 3PI/2 = back), pushed out by `offset` metres (garments).
 */
export function torsoPoint(profile: BodyProfile, y: number, a: number, offset: number, out: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  const r = torsoAt(profile, y)
  const c = Math.cos(a)
  const s = Math.sin(a)
  const bulge = s > 0 ? r.front * s * s : r.back * s * s
  out.x = c * (r.hx + offset)
  out.z = r.cz - s * (r.hz + offset + bulge)
  out.y = y
  return out
}

/** Limb radius at t along the limb (linear between rings). */
export function limbAt(profile: BodyProfile, limb: LimbName, t: number, out: LimbRing = { t: 0, rx: 0, rz: 0 }): LimbRing {
  const r = profile.limbs[limb]
  if (t <= r[0].t) return Object.assign(out, r[0], { t })
  for (let i = 1; i < r.length; i++) {
    if (t <= r[i].t) {
      const a = r[i - 1]
      const b = r[i]
      const k = (t - a.t) / (b.t - a.t)
      out.t = t
      out.rx = a.rx + (b.rx - a.rx) * k
      out.rz = a.rz + (b.rz - a.rz) * k
      return out
    }
  }
  return Object.assign(out, r[r.length - 1], { t })
}
