import { Vector3, type BufferGeometry } from 'three'
import { SPECIES, SPECIES_INDEX } from '../../../systems/terrain/species'
import { TAU, lerp } from '../../../utils/math'
import { GeoBuilder, PART_CENTRE, PART_PETAL, PART_STEM, blob, lin, strip, tube } from './kit'
import { Rand, branch, curve, domeB, endDir, needle, perp, petalB, pointAt, refHeightOf, seedFor, shade } from './partsB'

/**
 * Chamomile (Matricaria chamomilla), 0.2–0.35 m.
 *
 * LOD0: bushy branching plant with seven heads at slightly different heights. Each head
 *       has 13 short white rays, drooping/reflexed by varying amounts (older heads
 *       droop more), around a tall conical golden disc. Fine thread-like foliage: thin
 *       rachis ribbons with needle segments along the stems.
 * LOD1: six heads with seven rays each and a small cone, no foliage.
 * LOD2: stem line + two flattened white heads.
 */
const SP = SPECIES[SPECIES_INDEX.chamomile]
const H = refHeightOf(SP.height)

const STEM = lin(SP.stem)
const LEAF = lin(SP.leaf)
const DISC_TOP = lin('#e4d052')
const DISC_RIM = lin(SP.centre)
const RAY_BASE = lin('#e6e0bc')
const WHITE = lin('#ffffff')
const HEAD_SWAY = 0.42

interface Head {
  path: Vector3[]
  sway0: number
  /** ray length (m) */
  size: number
  /** ray droop below the head plane (radians) */
  reflex: number
  terminal: boolean
}

interface Leaf {
  at: Vector3
  sway: number
  yaw: number
  length: number
  elev: number
}

interface Layout {
  stem: Vector3[]
  heads: Head[]
  leaves: Leaf[]
}

const stemSway = (t: number) => HEAD_SWAY * t ** 1.4

function layout(): Layout {
  const r = new Rand(seedFor('chamomile-layout', 0))
  const top = new Vector3(r.sym(0.01), H * 0.95, r.sym(0.01))
  const stem = curve(new Vector3(0, 0, 0), top, new Vector3(r.sym(0.015), 0, r.sym(0.015)), 6, r, 0.0012)
  const heads: Head[] = [{ path: stem, sway0: 0, size: 0.0068, reflex: 0.3, terminal: true }]
  const leaves: Leaf[] = []
  const yaw0 = r.next() * TAU
  for (let i = 0; i < 6; i++) {
    const t = 0.24 + i * 0.1 + r.sym(0.025)
    const yaw = yaw0 + i * 2.4 + r.sym(0.3)
    const from = pointAt(stem, t)
    const horiz = lerp(0.085, 0.035, i / 5) + r.sym(0.01)
    const y = H * lerp(0.8, 0.9, i / 5) + r.sym(0.018)
    const to = new Vector3(from.x + Math.cos(yaw) * horiz, y, from.z + Math.sin(yaw) * horiz)
    heads.push({ path: branch(from, to, 3, 0.25, r, 0.001), sway0: stemSway(t), size: 0.0058 + r.next() * 0.0014, reflex: r.range(0.05, 0.7), terminal: false })
    // a feathery leaf in the axil of each branch
    leaves.push({ at: from, sway: stemSway(t), yaw: yaw + r.sym(0.6) + 0.9, length: 0.022 + r.next() * 0.012, elev: r.range(0.3, 0.8) })
  }
  for (let i = 0; i < 4; i++) {
    const t = 0.06 + i * 0.07 + r.sym(0.02)
    leaves.push({ at: pointAt(stem, t), sway: stemSway(t), yaw: yaw0 + i * 2.2 + r.sym(0.4), length: 0.03 + r.next() * 0.015, elev: r.range(0.15, 0.55) })
  }
  return { stem, heads, leaves }
}

function rayColor(t: number) {
  const k = Math.min(1, t / 0.45)
  return RAY_BASE.clone()
    .lerp(WHITE, k)
    .multiplyScalar(0.8 + 0.2 * k)
}

function rayProfile(t: number): number {
  return (0.55 + 0.45 * Math.sin(Math.PI * 0.5 * Math.min(1, t / 0.35))) * (t > 0.85 ? 0.88 : 1)
}

function buildHead(b: GeoBuilder, d: Rand, h: Head, lod: 0 | 1): void {
  const pos = h.path[h.path.length - 1]
  const axis = endDir(h.path).lerp(new Vector3(0, 1, 0), 0.5).normalize()
  const { x: X, z: Z } = perp(axis)
  const nRays = lod === 0 ? 13 : 7
  const rot0 = d.next() * TAU
  const discR = h.size * 0.44
  for (let i = 0; i < nRays; i++) {
    const a = rot0 + (i / nRays) * TAU + d.sym(0.12)
    const radial = X.clone().multiplyScalar(Math.cos(a)).addScaledVector(Z, Math.sin(a))
    const el = -h.reflex + d.sym(0.14)
    const dir = radial.clone().multiplyScalar(Math.cos(el)).addScaledVector(axis, Math.sin(el))
    const len = h.size * d.jit(1, 0.1)
    petalB(b, {
      origin: pos.clone().addScaledVector(radial, discR * 0.85).addScaledVector(axis, 0.0006),
      dir,
      up: axis,
      length: len,
      width: lod === 0 ? len * 0.34 : len * 0.5,
      profile: rayProfile,
      cup: 0.25,
      curl: -0.18 - h.reflex * 0.25,
      segments: lod === 0 ? [2, 1] : [1, 1],
      color: rayColor,
      sway: (t) => HEAD_SWAY + 0.08 * t,
      rand: () => d.next(),
    })
  }
  const cone = (rr: number) => DISC_TOP.clone().lerp(DISC_RIM, Math.min(1, rr * 1.2)).multiplyScalar(1 - 0.18 * rr)
  if (lod === 0) domeB(b, pos.clone().addScaledVector(axis, 0.0004), axis, discR, 8, cone, PART_CENTRE, h.size * 0.55, 2, HEAD_SWAY)
  else domeB(b, pos.clone().addScaledVector(axis, 0.0004), axis, discR * 1.1, 5, cone, PART_CENTRE, h.size * 0.5, 1, HEAD_SWAY)
}

function buildLeaf(b: GeoBuilder, d: Rand, lf: Leaf): void {
  const out = new Vector3(Math.cos(lf.yaw) * Math.cos(lf.elev), Math.sin(lf.elev), Math.sin(lf.yaw) * Math.cos(lf.elev))
  const side = new Vector3(-Math.sin(lf.yaw), 0, Math.cos(lf.yaw))
  const p0 = lf.at.clone()
  const p1 = p0.clone().addScaledVector(out, lf.length * 0.5)
  const p2 = p0.clone().addScaledVector(out, lf.length).add(new Vector3(0, -lf.length * 0.18, 0))
  const sw1 = lf.sway + 0.22
  strip(b, { path: [p0, p1, p2], halfWidth: [0.0006, 0.0005, 0.0002], side, color: LEAF, across: 2, sway: (t) => lerp(lf.sway, sw1, t) })
  // thread-like segments in pairs along the rachis
  const pairs = [0.3, 0.55, 0.78]
  for (const t of pairs) {
    const base = t < 0.5 ? p0.clone().lerp(p1, t * 2) : p1.clone().lerp(p2, (t - 0.5) * 2)
    const sw = lerp(lf.sway, sw1, t)
    for (const s of [-1, 1]) {
      const dir = out.clone().addScaledVector(side, s * (0.9 + d.sym(0.3))).add(new Vector3(0, d.sym(0.4), 0))
      needle(b, base, dir, lf.length * (0.38 - t * 0.15) * d.jit(1, 0.2), 0.00055, out, LEAF, sw, sw + 0.1)
    }
  }
  const tipDir = new Vector3().subVectors(p2, p1)
  needle(b, p2, tipDir.clone().addScaledVector(side, 0.5), lf.length * 0.22, 0.0004, out, LEAF, sw1, sw1 + 0.1)
  needle(b, p2, tipDir.clone().addScaledVector(side, -0.5), lf.length * 0.2, 0.0004, out, LEAF, sw1, sw1 + 0.1)
}

export function buildChamomile(lod: 0 | 1 | 2): BufferGeometry {
  const L = layout()
  const b = new GeoBuilder()
  const d = new Rand(seedFor('chamomile', lod))
  if (lod === 2) {
    const top = L.stem[L.stem.length - 1]
    tube(b, [L.stem[0], top], 0.0018, 3, STEM, PART_STEM, (t) => HEAD_SWAY * t)
    blob(b, top.clone().add(new Vector3(0, 0.002, 0)), 0.026, lin('#fff6dc'), PART_PETAL, 0, new Vector3(1, 0.5, 1), HEAD_SWAY)
    const side = L.heads[1].path[L.heads[1].path.length - 1]
    blob(b, side.clone().add(new Vector3(0, 0.002, 0)), 0.024, lin('#fbf2d8'), PART_PETAL, 0, new Vector3(1, 0.5, 1), HEAD_SWAY)
    return b.build(H)
  }
  const stemPath = lod === 0 ? L.stem : [L.stem[0], L.stem[3], L.stem[6]]
  tube(b, stemPath, (t) => lerp(0.0016, 0.0009, t), 3, shade(STEM, 0.75, 1.05), PART_STEM, stemSway)
  const heads = lod === 0 ? L.heads : L.heads.slice(0, 6)
  for (const h of heads) {
    if (!h.terminal) {
      const path = lod === 0 ? h.path : [h.path[0], h.path[3]]
      tube(b, path, (t) => lerp(0.0009, 0.0007, t), 3, STEM, PART_STEM, (t) => lerp(h.sway0, HEAD_SWAY, t))
    }
    buildHead(b, d, h, lod)
  }
  if (lod === 0) for (const lf of L.leaves) buildLeaf(b, d, lf)
  return b.build(H)
}
