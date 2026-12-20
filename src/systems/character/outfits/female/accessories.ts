import {
  BufferAttribute,
  ConeGeometry,
  CylinderGeometry,
  Euler,
  Matrix4,
  OctahedronGeometry,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type BufferGeometry,
} from 'three'
import { torsoPoint } from '../../bodyProfile'
import { ARM_DIR_R, type BoneName } from '../../rig'
import type { PartContext } from '../../types'
import { finish, grid, primitive, setAppear, smooth, type SkinSpec, type V4 } from './geo'
import { limbFrame, limbPoint } from './garments'

/** chain names created here (for the report) */
export const FEMALE_ACCESSORY_CHAINS: string[] = []

const TAU = Math.PI * 2
const ALWAYS = -1

function place(g: BufferGeometry, pos: Vector3, rot: Euler | Quaternion | null, scale?: Vector3): BufferGeometry {
  const m = new Matrix4()
  const q = rot instanceof Quaternion ? rot : new Quaternion().setFromEuler(rot ?? new Euler())
  m.compose(pos, q, scale ?? new Vector3(1, 1, 1))
  g.applyMatrix4(m)
  return g
}

/** adds the inner side (flipped copy) so open shells read from both sides with a FrontSide material */
function twoSided(g: BufferGeometry, inset = 0.0015): BufferGeometry {
  const pos = g.getAttribute('position')
  const nor = g.getAttribute('normal')
  const n = pos.count
  const index = g.getIndex()!
  const names = Object.keys(g.attributes)
  for (const name of names) {
    const a = g.getAttribute(name) as BufferAttribute
    const arr = new (a.array.constructor as Float32ArrayConstructor)(a.array.length * 2)
    arr.set(a.array as Float32Array)
    arr.set(a.array as Float32Array, a.array.length)
    g.setAttribute(name, new BufferAttribute(arr, a.itemSize, a.normalized))
  }
  const p2 = g.getAttribute('position') as BufferAttribute
  const n2 = g.getAttribute('normal') as BufferAttribute
  for (let i = 0; i < n; i++) {
    const k = i + n
    p2.setXYZ(k, pos.getX(i) - nor.getX(i) * inset, pos.getY(i) - nor.getY(i) * inset, pos.getZ(i) - nor.getZ(i) * inset)
    n2.setXYZ(k, -nor.getX(i), -nor.getY(i), -nor.getZ(i))
  }
  const src = index.array
  const idx: number[] = Array.from(src as ArrayLike<number>)
  for (let i = 0; i < src.length; i += 3) idx.push(src[i] + n, src[i + 2] + n, src[i + 1] + n)
  g.setIndex(idx)
  return g
}

function piece(ctx: PartContext, g: BufferGeometry, skin: SkinSpec, appear: number, pivot?: Vector3): BufferGeometry {
  let pv = pivot
  if (!pv) {
    g.computeBoundingBox()
    pv = g.boundingBox!.getCenter(new Vector3())
  }
  setAppear(g, pv, appear)
  return finish(g, ctx.rig, skin)
}

const sb = (side: number, names: string[]): BoneName[] => names.map((n) => `${n}${side > 0 ? 'R' : 'L'}` as BoneName)

export interface AccessoryGeometry {
  metal: BufferGeometry[]
  gems: BufferGeometry[]
}

export function buildAccessories(ctx: PartContext, q: number): AccessoryGeometry {
  const rig = ctx.rig
  const R = rig.rest
  const metal: BufferGeometry[] = []
  const gems: BufferGeometry[] = []
  const seg = (n: number) => Math.max(6, Math.round(n * q))
  const gem = (size: number, kind: number, at: Vector3, stretch = new Vector3(1, 1.3, 0.6), rot: Euler | null = null) =>
    place(primitive(new OctahedronGeometry(size, 0), [kind, Math.random(), 0, 0] as V4), at, rot, stretch)

  // ---- shoulder ornaments: layered gold lames + gem; fallen spikes grow in
  for (const side of [1, -1]) {
    const base = R[side > 0 ? 'upperArmR' : 'upperArmL'].clone()
    const dir = new Vector3(ARM_DIR_R.x * side, ARM_DIR_R.y, 0)
    const skin: SkinSpec = { bones: ['upperChest', ...sb(side, ['shoulder', 'upperArm'])], power: 7 }
    for (let l = 0; l < 3; l++) {
      const c = base.clone().addScaledVector(dir, 0.012 + l * 0.034).add(new Vector3(0, 0.03 - l * 0.004, 0.004))
      const sc = 1 - l * 0.13
      const g = new SphereGeometry(1, seg(14), seg(6), 0, TAU, 0, Math.PI * 0.42)
      place(g, c, new Euler(0, 0, -side * (0.62 + l * 0.08)), new Vector3(0.072 * sc, 0.05 * sc, 0.074 * sc))
      metal.push(piece(ctx, twoSided(primitive(g, [0, l, 0, 0])), skin, ALWAYS))
      // fallen: dark spiked lame on top
      const sp = new ConeGeometry(0.011 - l * 0.002, 0.075 - l * 0.016, 6, 1)
      const tipDir = new Vector3(side * 0.55, 1, 0.15 + l * 0.1).normalize()
      place(sp, c.clone().add(new Vector3(side * 0.012, 0.04 * sc, 0.012 - l * 0.02)).addScaledVector(tipDir, 0.03), new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), tipDir))
      metal.push(piece(ctx, primitive(sp, [1, l, 0, 0]), skin, 0.2 + l * 0.08, c))
    }
    gems.push(piece(ctx, gem(0.011, 0, base.clone().add(new Vector3(side * 0.03, 0.083, -0.012))), skin, ALWAYS))
    // cape clasp (gold disc on the front of the shoulder)
    const clasp = new TorusGeometry(0.014, 0.0035, 6, seg(14))
    place(clasp, new Vector3(side * 0.12, 1.36, -0.053), new Euler(0.25, 0, 0))
    metal.push(piece(ctx, primitive(clasp, [0, 3, 0, 0]), { bones: ['upperChest', ...sb(side, ['shoulder'])] }, ALWAYS))
    gems.push(piece(ctx, gem(0.008, 0, new Vector3(side * 0.12, 1.36, -0.056)), { bones: ['upperChest'] }, ALWAYS))
  }

  // ---- bracers (lightweight armour; black gauntlets when fallen) + hand plates
  for (const side of [1, -1] as const) {
    const fr = limbFrame(ctx, 'lowerArm', side)
    const skin: SkinSpec = { bones: sb(side, ['upperArm', 'lowerArm', 'hand']) }
    const br = grid({
      rows: seg(10),
      cols: seg(12),
      point(u, v, o) {
        const th = -1.7 + u * 3.4
        const t = 0.42 + v * 0.55
        limbPoint(ctx, fr, 'lowerArm', t, th, 0.014 + 0.006 * smooth((v - 0.7) / 0.3) + 0.002 * Math.cos(th * 3), o)
      },
      fab: (_u, v) => [3, v * 3, 0, 0] as V4,
      outward: (p, o) => o.subVectors(p, fr.a).addScaledVector(fr.d, -o.dot(fr.d)),
    })
    metal.push(piece(ctx, twoSided(br), skin, ALWAYS))
    for (const t of [0.43, 0.96]) {
      const ring = grid({
        rows: 2,
        cols: seg(20),
        closed: true,
        point(u, v, o) {
          limbPoint(ctx, fr, 'lowerArm', t + v * 0.03, u * TAU, 0.012, o)
        },
        fab: () => [0, 1, 0, 0] as V4,
        outward: (p, o) => o.subVectors(p, fr.a).addScaledVector(fr.d, -o.dot(fr.d)),
      })
      metal.push(piece(ctx, ring, skin, ALWAYS))
    }
    const hf = limbFrame(ctx, 'hand', side)
    const plate = grid({
      rows: seg(6),
      cols: seg(8),
      point(u, v, o) {
        limbPoint(ctx, hf, 'hand', 0.04 + v * 0.55, -1.1 + u * 2.2, 0.009, o)
      },
      fab: () => [1, 2, 0, 0] as V4,
      outward: (p, o) => o.subVectors(p, hf.a).addScaledVector(hf.d, -o.dot(hf.d)),
    })
    metal.push(piece(ctx, twoSided(plate), { bones: sb(side, ['lowerArm', 'hand']) }, 0.3))
    const g1 = limbPoint(ctx, fr, 'lowerArm', 0.7, 0, 0.022, new Vector3())
    gems.push(piece(ctx, gem(0.009, 0, g1), skin, ALWAYS))
  }

  // ---- boots: silver cuffs, gem, fallen greaves + knee cops
  for (const side of [1, -1] as const) {
    const fr = limbFrame(ctx, 'lowerLeg', side)
    const skin: SkinSpec = { bones: sb(side, ['upperLeg', 'lowerLeg', 'foot']) }
    const cuff = grid({
      rows: 3,
      cols: seg(24),
      closed: true,
      point(u, v, o) {
        const th = u * TAU
        const front = Math.max(-Math.sin(th), 0)
        const t = 0.1 - 0.12 * Math.pow(front, 3) + v * 0.035
        limbPoint(ctx, fr, 'lowerLeg', t, th, 0.016 - v * 0.003, o)
      },
      fab: () => [2, 0, 0, 0] as V4,
      outward: (p, o) => o.subVectors(p, fr.a).addScaledVector(fr.d, -o.dot(fr.d)),
    })
    metal.push(piece(ctx, twoSided(cuff), skin, ALWAYS))
    const greave = grid({
      rows: seg(12),
      cols: seg(10),
      point(u, v, o) {
        const th = -Math.PI / 2 + (u * 2 - 1) * 1.05
        const t = 0.14 + v * 0.72
        limbPoint(ctx, fr, 'lowerLeg', t, th, 0.022 + 0.008 * (1 - (u * 2 - 1) ** 2), o)
      },
      fab: () => [1, 3, 0, 0] as V4,
      outward: (p, o) => o.subVectors(p, fr.a).addScaledVector(fr.d, -o.dot(fr.d)),
    })
    metal.push(piece(ctx, twoSided(greave), skin, 0.12))
    const knee = new SphereGeometry(1, seg(10), seg(6), 0, TAU, 0, Math.PI * 0.5)
    const kp = R[side > 0 ? 'lowerLegR' : 'lowerLegL'].clone().add(new Vector3(0, 0.005, -0.05))
    place(knee, kp, new Euler(-Math.PI / 2 + 0.15, 0, 0), new Vector3(0.05, 0.035, 0.05))
    metal.push(piece(ctx, twoSided(primitive(knee, [1, 4, 0, 0])), { bones: sb(side, ['upperLeg', 'lowerLeg']) }, 0.08))
    const gp = limbPoint(ctx, fr, 'lowerLeg', 0.075, -Math.PI / 2, 0.02, new Vector3())
    gems.push(piece(ctx, gem(0.01, 0, gp), skin, ALWAYS))
  }

  // ---- belt with a gem clasp and two hanging chains
  const belt = grid({
    rows: 3,
    cols: seg(56),
    closed: true,
    point(u, v, o) {
      const a = u * TAU
      const y = 0.982 - 0.02 * Math.max(Math.sin(a), 0) ** 2 + v * 0.012
      const p = torsoPoint(ctx.profile, y, a, 0.021, { x: 0, y: 0, z: 0 })
      o.set(p.x, p.y, p.z)
    },
    fab: () => [0, 5, 0, 0] as V4,
    outward: (p, o) => o.set(p.x, 0, p.z),
  })
  metal.push(piece(ctx, belt, { bones: ['hips', 'spine'] }, ALWAYS))
  const front = torsoPoint(ctx.profile, 0.968, Math.PI / 2, 0.026, { x: 0, y: 0, z: 0 })
  const claspAt = new Vector3(front.x, front.y, front.z)
  gems.push(piece(ctx, gem(0.016, 0, claspAt.clone(), new Vector3(1, 1.4, 0.5)), { bones: ['hips'] }, ALWAYS))
  const claspRing = new TorusGeometry(0.02, 0.004, 6, seg(18))
  place(claspRing, claspAt.clone().add(new Vector3(0, 0, 0.002)), null)
  metal.push(piece(ctx, primitive(claspRing, [0, 6, 0, 0]), { bones: ['hips'] }, ALWAYS))
  for (const sd of [1, -1]) {
    const start = torsoPoint(ctx.profile, 0.975, Math.PI / 2 - sd * 0.75, 0.026, { x: 0, y: 0, z: 0 })
    const pts: Vector3[] = []
    for (let i = 0; i < 5; i++) pts.push(new Vector3(start.x * (1 - i * 0.02), start.y - i * 0.05, start.z - 0.004 * i))
    const ch = rig.addChain(`fBeltChain${sd > 0 ? 'R' : 'L'}`, 'hips', pts, { kind: 'accessory', stiffness: 0.015, damping: 0.08, gravity: 1, wind: 0.3, drag: 0.4, radius: 0.012, collide: true })
    FEMALE_ACCESSORY_CHAINS.push(ch.name)
    for (let i = 0; i < ch.bones.length; i++) {
      const link = new TorusGeometry(0.008, 0.0018, 4, 8)
      const mid = pts[i].clone().lerp(pts[i + 1], 0.5)
      place(link, mid, new Euler(0, i % 2 ? Math.PI / 2 : 0, 0), new Vector3(1, 2.6, 1))
      metal.push(piece(ctx, primitive(link, [0, 7 + i, 0, 0]), { rigid: ch.bones[i] }, ALWAYS))
    }
    gems.push(piece(ctx, gem(0.011, 0, pts[4].clone().add(new Vector3(0, -0.012, 0))), { rigid: ch.bones[ch.bones.length - 1] }, ALWAYS))
  }

  // ---- necklace (band at the base of the neck, dipping at the front) + glowing crystal pendant (short chain)
  const tp = (y: number, a: number, off: number) => {
    const p = torsoPoint(ctx.profile, y, a, off, { x: 0, y: 0, z: 0 })
    return new Vector3(p.x, p.y, p.z)
  }
  const necklace = grid({
    rows: 2,
    cols: seg(40),
    closed: true,
    point(u, v, o) {
      const a = u * TAU
      const y = 1.386 - 0.05 * Math.max(Math.sin(a), 0) ** 2 + v * 0.005
      o.copy(tp(y, a, 0.008))
    },
    fab: () => [0, 8, 0, 0] as V4,
    outward: (p, o) => o.set(p.x, 0, p.z),
  })
  metal.push(piece(ctx, twoSided(necklace), { bones: ['neck', 'upperChest'] }, ALWAYS))
  const pendPts = [tp(1.334, Math.PI / 2, 0.012), tp(1.3, Math.PI / 2, 0.02), tp(1.262, Math.PI / 2, 0.024)]
  const pend = rig.addChain('fPendant', 'upperChest', pendPts, { kind: 'accessory', stiffness: 0.03, damping: 0.1, gravity: 1, wind: 0.1, drag: 0.3, radius: 0.012, collide: true })
  FEMALE_ACCESSORY_CHAINS.push(pend.name)
  const crystalAt = pendPts[1].clone().lerp(pendPts[2], 0.5)
  gems.push(piece(ctx, gem(0.016, 1, crystalAt, new Vector3(0.75, 1.9, 0.6)), { rigid: pend.bones[1] }, ALWAYS))
  const capG = new ConeGeometry(0.011, 0.016, 8, 1, true)
  place(capG, crystalAt.clone().add(new Vector3(0, 0.026, 0)), new Euler(Math.PI, 0, 0))
  metal.push(piece(ctx, twoSided(primitive(capG, [0, 9, 0, 0])), { rigid: pend.bones[1] }, ALWAYS))
  const bail = new TorusGeometry(0.006, 0.0016, 4, 10)
  place(bail, pendPts[0].clone().lerp(pendPts[1], 0.45), new Euler(0, Math.PI / 2, 0))
  metal.push(piece(ctx, primitive(bail, [0, 10, 0, 0]), { rigid: pend.bones[0] }, ALWAYS))

  // ---- circlet (gold -> dark silver), star gem; fallen: dark crown spikes
  const head = ctx.profile.head
  const hc = new Vector3(head.center[0], head.center[1] + 0.03, head.center[2])
  const circ = new TorusGeometry(0.1, 0.0032, 6, seg(48))
  place(circ, hc, new Euler(Math.PI / 2 - 0.2, 0, 0), new Vector3(1, 1.18, 1))
  metal.push(piece(ctx, primitive(circ, [0, 11, 0, 0]), { rigid: 'head' }, ALWAYS))
  const browAt = new Vector3(hc.x, hc.y - 0.021, hc.z - 0.121)
  gems.push(piece(ctx, gem(0.012, 2, browAt, new Vector3(0.8, 1.5, 0.45)), { rigid: 'head' }, ALWAYS))
  const nSp = 11
  for (let k = 0; k < nSp; k++) {
    const f = (k / (nSp - 1)) * 2 - 1
    const beta = f * 1.75
    const h = 0.03 + 0.07 * Math.pow(1 - Math.abs(f), 2.2)
    const base = new Vector3(Math.sin(beta) * 0.1, 0, -Math.cos(beta) * 0.1 * 1.18)
    base.applyEuler(new Euler(-0.2, 0, 0)).add(hc)
    const dir = new Vector3(Math.sin(beta) * 0.25, 1, -Math.cos(beta) * 0.3).normalize()
    const sp = new ConeGeometry(0.0065 + 0.004 * (1 - Math.abs(f)), h, 5, 1)
    place(sp, base.clone().addScaledVector(dir, h / 2), new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir))
    metal.push(piece(ctx, primitive(sp, [1, 12 + k, 0, 0]), { rigid: 'head' }, 0.42 + Math.abs(f) * 0.12, base))
  }
  gems.push(piece(ctx, gem(0.009, 0, browAt.clone().add(new Vector3(0, 0.045, 0.006)), new Vector3(0.8, 1.6, 0.45)), { rigid: 'head' }, 0.5))

  // ---- hair ornaments: gold stars (left), crescent with dangling gem chains (right)
  for (let k = 0; k < 3; k++) {
    const beta = -1.45 - k * 0.32
    const phi = 0.42 - k * 0.12
    const at = new Vector3(
      hc.x + Math.sin(beta) * Math.cos(phi) * 0.098,
      head.center[1] + Math.sin(phi) * 0.122,
      head.center[2] - Math.cos(beta) * Math.cos(phi) * 0.112,
    )
    gems.push(piece(ctx, gem(0.011 - k * 0.002, 2, at, new Vector3(1, 1, 0.45), new Euler(0, beta, 0.4)), { rigid: 'head' }, ALWAYS))
    const ring = new TorusGeometry(0.012 - k * 0.002, 0.0022, 4, 10)
    place(ring, at, new Euler(0, beta + Math.PI / 2, 0))
    metal.push(piece(ctx, primitive(ring, [0, 20 + k, 0, 0]), { rigid: 'head' }, ALWAYS))
  }
  const crescentAt = new Vector3(hc.x + 0.096, head.center[1] + 0.035, head.center[2] + 0.03)
  const cres = new TorusGeometry(0.022, 0.004, 5, seg(16), Math.PI * 1.25)
  place(cres, crescentAt, new Euler(0, Math.PI / 2 - 0.3, 0.9))
  metal.push(piece(ctx, primitive(cres, [0, 24, 0, 0]), { rigid: 'head' }, ALWAYS))
  for (let j = 0; j < 2; j++) {
    const s0 = crescentAt.clone().add(new Vector3(0.006, -0.02, j * 0.018 - 0.004))
    const pts = [s0, s0.clone().add(new Vector3(0.004, -0.035, 0.002)), s0.clone().add(new Vector3(0.007, -0.07, 0.004)), s0.clone().add(new Vector3(0.008, -0.1 - j * 0.02, 0.006))]
    const ch = rig.addChain(`fCharm${j}`, 'head', pts, { kind: 'accessory', stiffness: 0.02, damping: 0.08, gravity: 1, wind: 0.35, drag: 0.4, radius: 0.008, collide: true, supernatural: 0.5 })
    FEMALE_ACCESSORY_CHAINS.push(ch.name)
    for (let i = 0; i < ch.bones.length; i++) {
      const link = new CylinderGeometry(0.0013, 0.0013, pts[i].distanceTo(pts[i + 1]), 4, 1)
      const dir = pts[i + 1].clone().sub(pts[i]).normalize()
      place(link, pts[i].clone().lerp(pts[i + 1], 0.5), new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir))
      metal.push(piece(ctx, primitive(link, [0, 25 + i, 0, 0]), { rigid: ch.bones[i] }, ALWAYS))
    }
    gems.push(piece(ctx, gem(0.008, j === 0 ? 0 : 2, pts[3].clone(), new Vector3(0.8, 1.6, 0.8)), { rigid: ch.bones[ch.bones.length - 1] }, ALWAYS))
  }

  // ---- fallen: high ornamental collar (behind the neck) + corset armour
  const collar = grid({
    rows: seg(8),
    cols: seg(30),
    point(u, v, o) {
      const th = -2.3 + u * 4.6
      const spikes = 0.035 * Math.pow(Math.abs(Math.sin(u * Math.PI * 7)), 3) * v
      const r = 0.078 + v * 0.07
      const y = R.neck.y - 0.02 + v * (0.13 + 0.03 * Math.cos(th)) + spikes
      o.set(Math.sin(th) * r * 1.12, y, 0.012 + Math.cos(th) * r)
    },
    fab: () => [1, 30, 0, 0] as V4,
    outward: (p, o) => o.set(p.x, 0, p.z - 0.012),
  })
  metal.push(piece(ctx, twoSided(collar), { bones: ['neck', 'upperChest'] }, 0.32, new Vector3(0, R.neck.y - 0.02, 0.02)))
  const corset = grid({
    rows: seg(10),
    cols: seg(22),
    point(u, v, o) {
      const w = u * 2 - 1
      const a = Math.PI / 2 + w * 1.15
      const yb = 1.0 - 0.035 * (1 - w * w)
      const yt = 1.17 + 0.05 * (1 - Math.abs(w)) ** 3
      const p = torsoPoint(ctx.profile, yb + (yt - yb) * v, a, 0.026, { x: 0, y: 0, z: 0 })
      o.set(p.x, p.y, p.z)
    },
    fab: () => [1, 31, 0, 0] as V4,
    outward: (p, o) => o.set(p.x, 0, p.z),
  })
  metal.push(piece(ctx, twoSided(corset), { bones: ['hips', 'spine', 'chest'] }, 0.22))
  // neckline gem (bodice centre)
  const nl = torsoPoint(ctx.profile, 1.262, Math.PI / 2, 0.014, { x: 0, y: 0, z: 0 })
  gems.push(piece(ctx, gem(0.011, 0, new Vector3(nl.x, nl.y, nl.z)), { bones: ['chest', 'upperChest'] }, ALWAYS))
  return { metal, gems }
}
