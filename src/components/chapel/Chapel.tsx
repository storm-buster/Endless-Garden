import { useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import {
  BackSide,
  BufferGeometry,
  CustomBlending,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  LatheGeometry,
  Matrix4,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  Points,
  ShaderMaterial,
  Vector2,
  Vector3,
  type Camera,
  type WebGLRenderer,
} from 'three'
import { FRAME_PRIORITY } from '../../config/frame'
import { useSubsystemReady } from '../../hooks/useSubsystemReady'
import { createGardenMaterial } from '../../shaders/materials/gardenMaterial'
import { gardenStore } from '../../stores/useGardenStore'
import { chapelNow, playBell, playDoor, playPianoNote, playResonance } from '../../systems/chapel/chapelAudio'
import { chapelState } from '../../systems/chapel/chapelCollision'
import { CH, CHAPEL, chapelPathOffset, chapelToWorld, worldToChapel } from '../../systems/chapel/chapelLayout'
import * as S from '../../systems/chapel/chapelShaders'
import { chapelUniforms, resetChapelUniforms } from '../../systems/chapel/chapelUniforms'
import { characterState } from '../../systems/character/characterState'
import { AWAKEN_AT, CORRUPT_DURATION, worldCorruptionTime } from '../../systems/character/transform/corruption'
import { environmentState } from '../../systems/lighting/environment'
import { withSharedUniforms } from '../../systems/lighting/sharedUniforms'
import { CHAPEL_FLOOR, terrainHeight } from '../../systems/terrain/heightField'
import { treeRandom } from '../../systems/tree/treeLayout'
import { treeRequests } from '../../systems/tree/treeUniforms'
import { worldState } from '../../systems/world/worldState'
import { compileForComposer } from '../../utils/warmup'
import { SKY_RENDER_ORDER } from '../atmosphere/skyMaterial'

/**
 * The Chapel of Eternal Silence — the Chapel of Light / the Forsaken Chapel (subsystem
 * "chapel"). One permanent building (systems/chapel/chapelLayout.ts), generated once:
 * the stone / wood / metal of the whole building is one merged mesh with one material
 * (kind per vertex), the glass another, the candle flames one point draw. Doors, piano
 * keys, the bell and the altar crystal are the only moving parts. The corruption follows
 * the character's corruption timeline, like the Tree of Eternity.
 * Interactions (E): the doors, the altar (Resonate), the piano, the bell rope.
 */
type V3 = [number, number, number]
type Action = 'door' | 'altar' | 'piano' | 'bell' | ''

// kinds (see chapelShaders.ts): 0 stone, 1 gold, 2 roof / vault, 3 floor, 4 carpet, 5 wood,
// 6 lacquer, 7 ivory / wax, 8 bronze, 9 lantern glass, 10 path stone
class Builder {
  pos: number[] = []
  nor: number[] = []
  cp: number[] = []
  idx: number[] = []
  kind = 0
  mode = 0
  seed = 0

  set(kind: number, mode = 0, seed = 0): this {
    this.kind = kind
    this.mode = mode
    this.seed = seed
    return this
  }

  private vert(p: V3, n: V3): number {
    this.pos.push(p[0], p[1], p[2])
    this.nor.push(n[0], n[1], n[2])
    this.cp.push(this.kind, this.mode, this.seed, 0)
    return this.pos.length / 3 - 1
  }

  /** one vertex with an explicit normal (smooth lofted shapes) */
  vertAt(p: V3, n: V3): number {
    return this.vert(p, n)
  }

  /** flat convex polygon, oriented away from (or toward) `ref` */
  face(pts: V3[], ref: V3, toward = false): void {
    if (pts.length < 3) return
    let nx = 0
    let ny = 0
    let nz = 0
    let cx = 0
    let cy = 0
    let cz = 0
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]
      const b = pts[(i + 1) % pts.length]
      nx += (a[1] - b[1]) * (a[2] + b[2])
      ny += (a[2] - b[2]) * (a[0] + b[0])
      nz += (a[0] - b[0]) * (a[1] + b[1])
      cx += a[0]
      cy += a[1]
      cz += a[2]
    }
    const len = Math.hypot(nx, ny, nz)
    if (len < 1e-9) return
    nx /= len
    ny /= len
    nz /= len
    const k = 1 / pts.length
    const out = (cx * k - ref[0]) * nx + (cy * k - ref[1]) * ny + (cz * k - ref[2]) * nz
    const flip = toward ? out > 0 : out < 0
    const order = flip ? [...pts].reverse() : pts
    const n: V3 = flip ? [-nx, -ny, -nz] : [nx, ny, nz]
    const base = this.vert(order[0], n)
    for (let i = 1; i < order.length; i++) this.vert(order[i], n)
    for (let i = 1; i < order.length - 1; i++) this.idx.push(base, base + i, base + i + 1)
  }

  /** hexahedron: c[0..3] bottom ring, c[4..7] top ring */
  hexa(c: V3[]): void {
    const ref: V3 = [0, 0, 0]
    for (const p of c) {
      ref[0] += p[0] / 8
      ref[1] += p[1] / 8
      ref[2] += p[2] / 8
    }
    this.face([c[0], c[1], c[2], c[3]], ref)
    this.face([c[4], c[5], c[6], c[7]], ref)
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4
      this.face([c[i], c[j], c[j + 4], c[i + 4]], ref)
    }
  }

  /** axis-aligned box in chapel-local (u, y, v) */
  box(u0: number, u1: number, y0: number, y1: number, v0: number, v1: number): void {
    this.hexa([
      [u0, y0, v0],
      [u1, y0, v0],
      [u1, y0, v1],
      [u0, y0, v1],
      [u0, y1, v0],
      [u1, y1, v0],
      [u1, y1, v1],
      [u0, y1, v1],
    ])
  }

  /** box turned by `yaw` round the vertical */
  obox(cu: number, cy: number, cv: number, hu: number, hy: number, hv: number, yaw: number): void {
    const c = Math.cos(yaw)
    const s = Math.sin(yaw)
    const pt = (du: number, dy: number, dv: number): V3 => [cu + du * c - dv * s, cy + dy, cv + du * s + dv * c]
    this.hexa([pt(-hu, -hy, -hv), pt(hu, -hy, -hv), pt(hu, -hy, hv), pt(-hu, -hy, hv), pt(-hu, hy, -hv), pt(hu, hy, -hv), pt(hu, hy, hv), pt(-hu, hy, hv)])
  }

  /** vertical faceted cylinder / cone (r1 = 0) */
  cyl(cu: number, cv: number, y0: number, y1: number, r0: number, r1: number, n: number, rot = 0): void {
    const ref: V3 = [cu, (y0 + y1) * 0.5, cv]
    const bot: V3[] = []
    const top: V3[] = []
    for (let i = 0; i < n; i++) {
      const a = rot + (i / n) * Math.PI * 2
      bot.push([cu + Math.cos(a) * r0, y0, cv + Math.sin(a) * r0])
      top.push([cu + Math.cos(a) * r1, y1, cv + Math.sin(a) * r1])
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      if (r1 > 1e-3) this.face([bot[i], bot[j], top[j], top[i]], ref)
      else this.face([bot[i], bot[j], top[0]], ref)
    }
    this.face(bot, ref)
    if (r1 > 1e-3) this.face(top, ref)
  }

  /** smooth (radial normals) cylinder / cone; `flute` > 0 carves shallow vertical grooves */
  scyl(cu: number, cv: number, y0: number, y1: number, r0: number, r1: number, n: number, flute = 0): void {
    const slope = (r0 - r1) / Math.max(1e-6, y1 - y0)
    const nl = Math.hypot(1, slope)
    const base = this.pos.length / 3
    const bot: V3[] = []
    const top: V3[] = []
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2
      const f = flute > 0 && i % 2 === 1 ? 1 - flute : 1
      const ca = Math.cos(a)
      const sa = Math.sin(a)
      const nrm: V3 = [ca / nl, slope / nl, sa / nl]
      const pb: V3 = [cu + ca * r0 * f, y0, cv + sa * r0 * f]
      const pt: V3 = [cu + ca * r1 * f, y1, cv + sa * r1 * f]
      this.vert(pb, nrm)
      this.vert(pt, nrm)
      if (i < n) {
        bot.push(pb)
        top.push(pt)
      }
    }
    for (let i = 0; i < n; i++) {
      const a = base + i * 2
      this.idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3)
    }
    const ref: V3 = [cu, (y0 + y1) * 0.5, cv]
    this.face(bot, ref)
    if (r1 > 1e-3) this.face(top, ref)
  }

  /** a pointed arch of small blocks (along u at fixed v, or along v at fixed u) */
  arch(alongU: boolean, a: number, b: number, fixed: number, yb: number, rise: number, th: number, depth: number): void {
    const mid = (a + b) * 0.5
    const pts: [number, number][] = []
    const N = 10
    for (let i = 0; i <= N; i++) pts.push([a + (mid - a) * (i / N), yb + rise * Math.sqrt(i / N)])
    for (let i = N - 1; i >= 0; i--) pts.push([b - (b - mid) * (i / N), yb + rise * Math.sqrt(i / N)])
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, y0] = pts[i]
      const [x1, y1] = pts[i + 1]
      const P = (x: number, y: number, o: number): V3 => (alongU ? [x, y, fixed + o] : [fixed + o, y, x])
      this.hexa([P(x0, y0 - depth, -th), P(x1, y1 - depth, -th), P(x1, y1 - depth, th), P(x0, y0 - depth, th), P(x0, y0, -th), P(x1, y1, -th), P(x1, y1, th), P(x0, y0, th)])
    }
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry()
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new Float32BufferAttribute(this.nor, 3))
    g.setAttribute('aCp', new Float32BufferAttribute(this.cp, 4))
    g.setIndex(this.idx)
    g.computeBoundingSphere()
    return g
  }
}

function archHalf(y: number): number {
  const k = Math.max(y - 0.62, 0) / 0.38
  return 1 - k * Math.sqrt(k)
}

/** stained-glass panels */
class GlassBuilder {
  pos: number[] = []
  uv: number[] = []
  gl: number[] = []
  idx: number[] = []

  lancet(type: number, seed: number, at: (x: number, y: number) => V3): void {
    const NX = 6
    const NY = 12
    const base = this.pos.length / 3
    for (let j = 0; j <= NY; j++) {
      const y = j / NY
      const half = archHalf(y)
      for (let i = 0; i <= NX; i++) {
        const x = (-1 + (2 * i) / NX) * half
        const p = at(x, y)
        this.pos.push(p[0], p[1], p[2])
        this.uv.push(0.5 + 0.5 * x, y)
        this.gl.push(type, seed)
      }
    }
    for (let j = 0; j < NY; j++) {
      for (let i = 0; i < NX; i++) {
        const a = base + j * (NX + 1) + i
        const c = a + NX + 1
        this.idx.push(a, a + 1, c + 1, a, c + 1, c)
      }
    }
  }

  disc(seed: number, at: (x: number, y: number) => V3): void {
    const SEG = 48
    const base = this.pos.length / 3
    const c = at(0, 0)
    this.pos.push(c[0], c[1], c[2])
    this.uv.push(0.5, 0.5)
    this.gl.push(2, seed)
    for (let i = 0; i <= SEG; i++) {
      const a = (i / SEG) * Math.PI * 2
      const p = at(Math.cos(a), Math.sin(a))
      this.pos.push(p[0], p[1], p[2])
      this.uv.push(0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a))
      this.gl.push(2, seed)
    }
    for (let i = 0; i < SEG; i++) this.idx.push(base, base + 1 + i, base + 2 + i)
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry()
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3))
    g.setAttribute('uv', new Float32BufferAttribute(this.uv, 2))
    g.setAttribute('aGl', new Float32BufferAttribute(this.gl, 2))
    g.setIndex(this.idx)
    g.computeBoundingSphere()
    return g
  }
}

export function crystalGeometry(height: number, radius: number, sides: number, rnd: () => number): BufferGeometry {
  const top = new Vector3(0, height * 0.5, 0)
  const bot = new Vector3(0, -height * 0.5, 0)
  const ring: Vector3[] = []
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2
    const rr = radius * (0.85 + 0.3 * rnd())
    ring.push(new Vector3(Math.cos(a) * rr, (rnd() - 0.5) * height * 0.16, Math.sin(a) * rr))
  }
  const pos: number[] = []
  for (let i = 0; i < sides; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % sides]
    pos.push(top.x, top.y, top.z, b.x, b.y, b.z, a.x, a.y, a.z, bot.x, bot.y, bot.z, a.x, a.y, a.z, b.x, b.y, b.z)
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(pos, 3))
  g.computeVertexNormals()
  return g
}

function withKind(g: BufferGeometry, kind: number): BufferGeometry {
  const n = g.getAttribute('position').count
  const a = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) a[i * 4] = kind
  g.setAttribute('aCp', new Float32BufferAttribute(a, 4))
  return g
}

// an original, gentle piece: [beat, midi, duration (beats), velocity]
function composePiece(): [number, number, number, number][] {
  const notes: [number, number, number, number][] = []
  const chords = [
    [45, 52, 57, 60],
    [41, 48, 53, 57],
    [48, 55, 60, 64],
    [43, 50, 55, 59],
    [45, 52, 57, 60],
    [41, 48, 53, 57],
    [43, 50, 55, 59],
  ]
  const pattern = [0, 1, 2, 3, 2, 1, 2, 1]
  chords.forEach((c, bar) => pattern.forEach((k, i) => notes.push([bar * 4 + i * 0.5, c[k], 1.2, 0.42])))
  const melody: [number, number, number][] = [
    [0, 76, 1.5], [1.5, 74, 0.5], [2, 72, 1], [3, 71, 1],
    [4, 72, 1], [5, 69, 1], [6, 72, 2],
    [8, 79, 1.5], [9.5, 76, 0.5], [10, 74, 1], [11, 72, 1],
    [12, 71, 2], [14, 74, 2],
    [16, 76, 1], [17, 79, 1], [18, 81, 1.5], [19.5, 79, 0.5],
    [20, 77, 1], [21, 76, 1], [22, 72, 2],
    [24, 74, 1.5], [25.5, 72, 0.5], [26, 71, 2],
  ]
  for (const [b, m, d] of melody) notes.push([b, m, d, 0.8])
  for (const m of [45, 57, 60, 64, 69]) notes.push([28, m, 4, m < 50 ? 0.5 : 0.7])
  return notes.sort((a, b) => a[0] - b[0])
}

const PIECE = composePiece()
const PIECE_BEATS = 32

interface ChapelRuntime {
  root: Group
  update(dt: number, camera: Camera, gl: WebGLRenderer): void
  dispose(): void
}

function buildChapel(): ChapelRuntime {
  const rnd = treeRandom(4127)
  const root = new Group()
  root.name = 'chapel-of-eternal-silence'
  root.position.set(CHAPEL.x, CHAPEL_FLOOR, CHAPEL.z)
  root.rotation.y = CHAPEL.rotY
  const geometries: BufferGeometry[] = []
  const flames: number[] = []
  const flameData: number[] = []
  const candle = (b: Builder, u: number, y: number, v: number, h = 0.32) => {
    b.set(7).cyl(u, v, y, y + h, 0.05, 0.045, 6)
    flames.push(u, y + h + 0.07, v)
    flameData.push(rnd(), 0.11 + rnd() * 0.05, 0)
  }

  // ---- the building (one merged mesh) -------------------------------------------------
  const b = new Builder()
  const { front, back, halfW, inHalfW, inFront, inBack, wallH, ridge, vaultBase, vaultTop } = CH
  // foundation and floors
  b.set(0).box(front - 0.4, back + 0.4, -6, 0, -halfW - 0.4, halfW + 0.4)
  b.set(0).box(CH.tower.u0 - 0.4, CH.tower.u1 + 0.4, -6, 0, CH.tower.v0 - 0.4, CH.tower.v1 + 0.4)
  b.set(3).box(inFront, inBack, 0, 0.02, -inHalfW, inHalfW)
  b.set(3).box(CH.tower.u0 + 1, CH.tower.u1 - 1, 0, 0.02, CH.tower.v0 + 1, CH.tower.v1 - 1)
  b.set(3).box(front, inFront, 0, 0.02, -CH.doorHalf, CH.doorHalf)
  b.set(3).box(CH.towerDoor[0], CH.towerDoor[1], 0, 0.02, inHalfW, halfW)
  b.set(4).box(inFront + 0.4, 13.0, 0.02, 0.045, -1.25, 1.25)
  // walls (the doorways are real openings)
  b.set(0).box(front, back, 0, wallH, -halfW, -inHalfW)
  b.set(0).box(front, CH.towerDoor[0], 0, wallH, inHalfW, halfW)
  b.set(0).box(CH.towerDoor[1], back, 0, wallH, inHalfW, halfW)
  b.set(0).box(CH.towerDoor[0], CH.towerDoor[1], 4, wallH, inHalfW, halfW)
  b.set(0).box(inBack, back, 0, wallH, -halfW, halfW)
  b.set(0).box(front, inFront, 0, wallH, -halfW, -CH.doorHalf)
  b.set(0).box(front, inFront, 0, wallH, CH.doorHalf, halfW)
  b.set(0).box(front, inFront, CH.doorH, wallH, -CH.doorHalf, CH.doorHalf)
  for (const [u0, u1] of [
    [front, inFront],
    [inBack, back],
  ]) {
    b.set(0).hexa([
      [u0, wallH, -halfW],
      [u1, wallH, -halfW],
      [u1, wallH, halfW],
      [u0, wallH, halfW],
      [u0, ridge, -0.01],
      [u1, ridge, -0.01],
      [u1, ridge, 0.01],
      [u0, ridge, 0.01],
    ])
  }
  // the entrance: nested pointed arches with colonettes, a deep stone threshold, steps, statues
  b.set(1).box(front - 0.2, front, 0, CH.doorH, -CH.doorHalf - 0.35, -CH.doorHalf)
  b.set(1).box(front - 0.2, front, 0, CH.doorH, CH.doorHalf, CH.doorHalf + 0.35)
  b.set(1).arch(false, -CH.doorHalf - 0.35, CH.doorHalf + 0.35, front - 0.1, CH.doorH, 2.4, 0.12, 0.35)
  for (const [k, o] of [
    [1, 0.9],
    [2, 1.55],
  ]) {
    const uf = front - 0.25 * k
    b.set(0).arch(false, -CH.doorHalf - o, CH.doorHalf + o, uf - 0.15, CH.doorH, 2.4 + o * 0.7, 0.3, 0.5)
    for (const s of [-1, 1]) {
      const cv = s * (CH.doorHalf + o - 0.22)
      b.set(0).box(uf - 0.5, uf + 0.2, 0, 0.5, cv - 0.35, cv + 0.35)
      b.set(0).scyl(uf - 0.15, cv, 0.5, CH.doorH - 0.4, 0.2, 0.2, 20)
      b.set(1).scyl(uf - 0.15, cv, CH.doorH - 0.4, CH.doorH, 0.2, 0.32, 20)
    }
  }
  b.set(0).box(front - 1.0, inFront, -0.12, 0.05, -CH.doorHalf - 0.6, CH.doorHalf + 0.6)
  // rose window: a deep stone surround, concentric moldings and radial tracery
  for (const [r0, r1, du] of [
    [3.8, 4.15, 0.35],
    [4.15, 4.55, 0.22],
    [4.55, 5.05, 0.1],
  ]) {
    const SEG = 48
    for (let i = 0; i < SEG; i++) {
      const a0 = (i / SEG) * Math.PI * 2
      const a1 = ((i + 1) / SEG) * Math.PI * 2
      const P0 = (a: number, r: number, u: number): V3 => [u, 22 + Math.sin(a) * r, Math.cos(a) * r]
      b.set(0).hexa([P0(a0, r0, front), P0(a1, r0, front), P0(a1, r1, front), P0(a0, r1, front), P0(a0, r0, front - du), P0(a1, r0, front - du), P0(a1, r1, front - du), P0(a0, r1, front - du)])
    }
  }
  for (let i = 0; i < 12; i += 2) {
    const a = (i / 12) * Math.PI * 2
    const c = Math.cos(a)
    const s = Math.sin(a)
    b.set(0).hexa([
      [front - 0.05, 22 + s * 0.45 - c * 0.05, c * 0.45 + s * 0.05],
      [front - 0.05, 22 + s * 3.8 - c * 0.05, c * 3.8 + s * 0.05],
      [front - 0.05, 22 + s * 3.8 + c * 0.05, c * 3.8 - s * 0.05],
      [front - 0.05, 22 + s * 0.45 + c * 0.05, c * 0.45 - s * 0.05],
      [front - 0.16, 22 + s * 0.45 - c * 0.05, c * 0.45 + s * 0.05],
      [front - 0.16, 22 + s * 3.8 - c * 0.05, c * 3.8 + s * 0.05],
      [front - 0.16, 22 + s * 3.8 + c * 0.05, c * 3.8 - s * 0.05],
      [front - 0.16, 22 + s * 0.45 + c * 0.05, c * 0.45 - s * 0.05],
    ])
  }
  b.set(0).scyl(front - 0.1, 0, 21.55, 22.45, 0.45, 0.45, 24)
  // roof: eave molding and dark metal flashing along the ridge
  for (const s of [-1, 1]) b.set(0).box(front - 0.6, back + 0.6, wallH - 0.75, wallH - 0.35, s * halfW - 0.35, s * halfW + 0.35)
  b.set(6).box(front - 0.6, back + 0.6, ridge + 0.38, ridge + 0.44, -0.55, 0.55)
  for (let k = 0; k < 4; k++) b.set(0).box(front - 0.8 * (k + 1), front, -3 - k * 0.3, -0.25 * k, -4.5, 4.5)
  for (const s of [-1, 1]) {
    const v = s * 5.5
    b.set(0).box(-28.3, -26.7, -2, 1.4, v - 0.8, v + 0.8)
    b.set(0, 1, rnd()).cyl(-27.5, v, 1.4, 3.6, 0.55, 0.3, 8)
    b.set(0, 1, rnd()).cyl(-27.5, v, 3.6, 4.1, 0.22, 0.2, 8)
    b.set(0, 1, rnd()).hexa([
      [-27.7, 2.6, v - s * 0.2],
      [-27.3, 2.6, v - s * 0.2],
      [-27.3, 2.4, v + s * 1.6],
      [-27.7, 2.4, v + s * 1.6],
      [-27.7, 4.4, v - s * 0.2],
      [-27.3, 4.4, v - s * 0.2],
      [-27.3, 3.6, v + s * 1.9],
      [-27.7, 3.6, v + s * 1.9],
    ])
    b.set(0, 2, rnd()).cyl(-27.5, v, 1.4, 2.9, 0.55, 0.35, 7, 0.4)
    // entrance lanterns
    b.set(5).cyl(-25.2, s * 3.4, -0.4, 2.0, 0.08, 0.07, 6)
    b.set(9).box(-25.35, -25.05, 2.0, 2.45, s * 3.4 - 0.15, s * 3.4 + 0.15)
    b.set(1).cyl(-25.2, s * 3.4, 2.45, 2.75, 0.25, 0, 4, Math.PI / 4)
  }
  // roof, ridge, vault and ribs
  for (const s of [-1, 1]) {
    const lo = s * (halfW + 0.8)
    b.set(2).hexa([
      [front - 0.6, wallH - 0.4, lo],
      [back + 0.6, wallH - 0.4, lo],
      [back + 0.6, ridge, 0],
      [front - 0.6, ridge, 0],
      [front - 0.6, wallH + 0.05, lo],
      [back + 0.6, wallH + 0.05, lo],
      [back + 0.6, ridge + 0.45, 0],
      [front - 0.6, ridge + 0.45, 0],
    ])
  }
  b.set(1).box(front - 0.6, back + 0.6, ridge + 0.4, ridge + 0.7, -0.25, 0.25)
  const prof: [number, number][] = []
  for (let i = 0; i <= 18; i++) {
    const v = -inHalfW + (2 * inHalfW * i) / 18
    prof.push([v, vaultBase + (vaultTop - vaultBase) * Math.sqrt(Math.max(0, 1 - Math.abs(v) / inHalfW))])
  }
  for (let i = 0; i < prof.length - 1; i++) {
    const [v0, y0] = prof[i]
    const [v1, y1] = prof[i + 1]
    b.set(2).face(
      [
        [inFront, y0, v0],
        [inBack, y0, v0],
        [inBack, y1, v1],
        [inFront, y1, v1],
      ],
      [0, 0, 0],
      true,
    )
  }
  for (const u of [...CH.pillarsU, inFront + 0.3, inBack - 0.3]) {
    for (let i = 0; i < prof.length - 1; i++) {
      const [v0, y0] = prof[i]
      const [v1, y1] = prof[i + 1]
      b.set(1).hexa([
        [u - 0.22, y0 - 0.35, v0],
        [u + 0.22, y0 - 0.35, v0],
        [u + 0.22, y1 - 0.35, v1],
        [u - 0.22, y1 - 0.35, v1],
        [u - 0.22, y0 - 0.02, v0],
        [u + 0.22, y0 - 0.02, v0],
        [u + 0.22, y1 - 0.02, v1],
        [u - 0.22, y1 - 0.02, v1],
      ])
    }
  }
  // pillars, capitals, arcades between them
  for (const s of [-1, 1]) {
    const v = s * CH.pillarV
    for (const u of CH.pillarsU) {
      // layered base, fluted shaft with stone bands, gold capital under a stone abacus
      b.set(0).box(u - 0.75, u + 0.75, 0, 0.45, v - 0.75, v + 0.75)
      b.set(0).scyl(u, v, 0.45, 0.62, 0.74, 0.68, 32)
      b.set(0).scyl(u, v, 0.62, 0.76, 0.64, 0.58, 32)
      b.set(0).scyl(u, v, 0.76, 20.6, 0.55, 0.5, 32, 0.05)
      for (const by of [7, 14]) b.set(0).scyl(u, v, by, by + 0.14, 0.6, 0.6, 32)
      b.set(1).scyl(u, v, 20.6, 21.4, 0.5, 0.8, 32)
      b.set(0).box(u - 0.88, u + 0.88, 21.4, 21.7, v - 0.88, v + 0.88)
    }
    for (let i = 0; i < CH.pillarsU.length - 1; i++) b.set(0).arch(true, CH.pillarsU[i], CH.pillarsU[i + 1], v, 12, 3.2, 0.32, 0.6)
  }
  // buttresses with pinnacles (some break away in the Forsaken Chapel)
  for (const s of [-1, 1]) {
    for (const u of [-20, -12, -4, 4, 12, 20]) {
      if (s > 0 && u < -16) continue
      const w0 = s * halfW
      const w1 = s * (halfW + 2.4)
      b.set(0).box(u - 0.8, u + 0.8, 0, 14, Math.min(w0, w1), Math.max(w0, w1))
      if (Math.abs(u) > 14) {
        const seed = rnd()
        b.set(0, 1, seed).cyl(u, w1 - s * 0.5, 14, 18, 0.5, 0, 4, Math.PI / 4)
        b.set(0, 2, seed).cyl(u, w1 - s * 0.5, 14, 15.2, 0.5, 0.25, 4, Math.PI / 4)
      }
    }
  }
  // gable spires and the cross-shaped finial
  for (const v of [halfW]) {
    const seed = rnd()
    b.set(0, 1, seed).cyl(front, v, wallH, wallH + 8, 0.7, 0, 6)
    b.set(0, 2, seed).cyl(front, v, wallH, wallH + 2.5, 0.7, 0.45, 6)
  }
  b.set(1).cyl(front - 0.2, 0, ridge, ridge + 5, 0.35, 0, 6)
  b.set(1).cyl(back + 0.2, 0, ridge, ridge + 3, 0.3, 0, 6)
  // the bell tower: shaft, belfry, roof, spire, beam and rope
  {
    const T = CH.tower
    b.set(0).box(T.u0, T.u0 + 1, 0, 40, T.v0, T.v1)
    b.set(0).box(T.u1 - 1, T.u1, 0, 40, T.v0, T.v1)
    b.set(0).box(T.u0, T.u1, 0, 40, T.v1 - 1, T.v1)
    b.set(0).box(T.u0, T.u1, wallH, 40, T.v0, T.v0 + 1)
    b.set(0).box(T.u0 - 0.2, T.u1 + 0.2, 39.6, 40.2, T.v0 - 0.2, T.v1 + 0.2)
    for (const [cu, cv] of [
      [T.u0 + 0.7, T.v0 + 0.7],
      [T.u1 - 0.7, T.v0 + 0.7],
      [T.u1 - 0.7, T.v1 - 0.7],
      [T.u0 + 0.7, T.v1 - 0.7],
    ]) {
      b.set(0).box(cu - 0.7, cu + 0.7, 40, 50, cv - 0.7, cv + 0.7)
      b.set(0).cyl(cu, cv, 50.6, 55, 0.5, 0, 4, Math.PI / 4)
    }
    for (const [u0, u1, v0, v1] of [
      [T.u0, T.u1, T.v0 - 0.1, T.v0 + 0.1],
      [T.u0, T.u1, T.v1 - 0.1, T.v1 + 0.1],
      [T.u0 - 0.1, T.u0 + 0.1, T.v0, T.v1],
      [T.u1 - 0.1, T.u1 + 0.1, T.v0, T.v1],
    ]) {
      b.set(1).box(u0, u1, 41.0, 41.15, v0, v1)
    }
    for (const side of [0, 1, 2, 3]) {
      const fixed = side === 0 ? T.v0 : side === 1 ? T.v1 : side === 2 ? T.u0 : T.u1
      if (side < 2) b.set(0).arch(true, T.u0 + 1.4, T.u1 - 1.4, fixed, 46.5, 2.6, 0.5, 0.6)
      else b.set(0).arch(false, T.v0 + 1.4, T.v1 - 1.4, fixed, 46.5, 2.6, 0.5, 0.6)
    }
    b.set(0).box(T.u0 - 0.3, T.u1 + 0.3, 50, 50.6, T.v0 - 0.3, T.v1 + 0.3)
    b.set(0).box(T.u0 - 0.6, T.u1 + 0.6, 50.4, 50.75, T.v0 - 0.6, T.v1 + 0.6)
    // tower depth: wider base, projecting corner quoins, string courses, cornice under the belfry
    b.set(0).box(T.u0 - 0.45, T.u0 + 1, 0, 2.6, T.v0 - 0.45, T.v1 + 0.45)
    b.set(0).box(T.u1 - 1, T.u1 + 0.45, 0, 2.6, T.v0 - 0.45, T.v1 + 0.45)
    b.set(0).box(T.u0 - 0.45, T.u1 + 0.45, 0, 2.6, T.v1 - 1, T.v1 + 0.45)
    for (const [cu, cv] of [
      [T.u0, T.v0],
      [T.u1, T.v0],
      [T.u1, T.v1],
      [T.u0, T.v1],
    ]) {
      for (let y = 2.6; y < 39.5; y += 0.9) {
        const w = Math.floor(y / 0.9) % 2 === 0 ? 0.55 : 0.4
        b.set(0).box(cu - w, cu + w, y, y + 0.86, cv - w, cv + w)
      }
    }
    for (const by of [14, 27, 39.2]) b.set(0).box(T.u0 - 0.3, T.u1 + 0.3, by, by + (by > 39 ? 0.8 : 0.5), T.v0 - 0.3, T.v1 + 0.3)
    // narrow lancet windows with stone frames on the outer faces
    for (const yb of [18.5, 30]) {
      const mu = (T.u0 + T.u1) / 2
      b.set(0).box(mu - 0.75, mu + 0.75, yb - 0.25, yb, T.v1 - 0.05, T.v1 + 0.2)
      b.set(0).arch(true, mu - 0.7, mu + 0.7, T.v1 + 0.08, yb + 4.2, 1.1, 0.14, 0.2)
      b.set(0).box(T.u0 - 0.2, T.u0 + 0.05, yb - 0.25, yb, T.v0 + 3.25, T.v0 + 4.75)
      b.set(0).arch(false, T.v0 + 3.3, T.v0 + 4.7, T.u0 - 0.08, yb + 4.2, 1.1, 0.14, 0.2)
    }
    b.set(0).cyl((T.u0 + T.u1) / 2, (T.v0 + T.v1) / 2, 50.75, 53.0, 3.9, 3.8, 8, Math.PI / 8)
    b.set(1).cyl((T.u0 + T.u1) / 2, (T.v0 + T.v1) / 2, 53.0, 53.25, 4.05, 4.05, 8, Math.PI / 8)
    b.set(2).cyl((T.u0 + T.u1) / 2, (T.v0 + T.v1) / 2, 53.25, 63, 3.95, 0, 8, Math.PI / 8)
    b.set(1).cyl((T.u0 + T.u1) / 2, (T.v0 + T.v1) / 2, 62.5, 65.5, 0.25, 0, 6)
    b.set(5).box(T.u0 + 1, T.u1 - 1, 47.6, 48.1, CH.rope.v - 0.25, CH.rope.v + 0.25)
    b.set(5).box(CH.rope.u - 0.04, CH.rope.u + 0.04, 1.2, 45.5, CH.rope.v - 0.04, CH.rope.v + 0.04)
  }
  // benches (a few lie overturned in the Forsaken Chapel)
  for (const u of CH.benchesU) {
    for (const s of [-1, 1]) {
      const v0 = s > 0 ? CH.benchV[0] : -CH.benchV[1]
      const v1 = s > 0 ? CH.benchV[1] : -CH.benchV[0]
      const seed = rnd()
      const mode = seed > 0.62 ? 1 : 0
      b.set(5, mode, seed).box(u - 0.28, u + 0.28, 0.45, 0.52, v0, v1)
      b.set(5, mode, seed).box(u + 0.24, u + 0.32, 0.52, 1.05, v0, v1)
      for (const lv of [v0 + 0.1, (v0 + v1) / 2, v1 - 0.1]) b.set(5, mode, seed).box(u - 0.25, u + 0.25, 0, 0.45, lv - 0.05, lv + 0.05)
      if (mode === 1) {
        b.set(5, 2, seed).box(u + 0.42, u + 0.5, 0, 0.56, v0, v1)
        b.set(5, 2, seed).box(u + 0.5, u + 1.05, 0, 0.08, v0, v1)
        for (const lv of [v0 + 0.1, (v0 + v1) / 2, v1 - 0.1]) b.set(5, 2, seed).box(u - 0.03, u + 0.45, 0.25, 0.75, lv - 0.05, lv + 0.05)
      }
    }
  }
  // altar platform, altar, emblem, candelabra
  {
    const a = CH.altar.u0
    b.set(0).box(a, inBack, 0, 0.3, -CH.altar.v, CH.altar.v)
    b.set(0).box(a + 0.8, inBack, 0.3, 0.6, -CH.altar.v, CH.altar.v)
    b.set(0).box(a + 1.6, inBack, 0.6, 0.9, -CH.altar.v, CH.altar.v)
    b.set(0).box(17.9, 19.1, 0.9, 2.0, -1.6, 1.6)
    b.set(1).box(17.8, 19.2, 2.0, 2.12, -1.7, 1.7)
    b.set(1).box(17.85, 17.9, 1.1, 1.9, -1.4, 1.4)
    for (let i = 0; i < 24; i++) {
      const t0 = (i / 24) * Math.PI * 2
      const t1 = ((i + 1) / 24) * Math.PI * 2
      b.set(1).hexa([
        [inBack - 0.05, 6.55 + Math.sin(t0) * 1.6, Math.cos(t0) * 1.6],
        [inBack - 0.05, 6.55 + Math.sin(t1) * 1.6, Math.cos(t1) * 1.6],
        [inBack - 0.05, 6.55 + Math.sin(t1) * 1.75, Math.cos(t1) * 1.75],
        [inBack - 0.05, 6.55 + Math.sin(t0) * 1.75, Math.cos(t0) * 1.75],
        [inBack - 0.15, 6.55 + Math.sin(t0) * 1.6, Math.cos(t0) * 1.6],
        [inBack - 0.15, 6.55 + Math.sin(t1) * 1.6, Math.cos(t1) * 1.6],
        [inBack - 0.15, 6.55 + Math.sin(t1) * 1.75, Math.cos(t1) * 1.75],
        [inBack - 0.15, 6.55 + Math.sin(t0) * 1.75, Math.cos(t0) * 1.75],
      ])
    }
    for (const dv of [-1.55, -1.3, -1.05, 1.05, 1.3, 1.55]) candle(b, 18.5, 2.12, dv, 0.24 + Math.abs(dv) * 0.05)
    for (const s of [-1, 1]) {
      b.set(1).cyl(18.5, s * 3.2, 0.9, 2.5, 0.07, 0.05, 6)
      for (let i = 0; i < 5; i++) candle(b, 18.5, 2.5, s * 3.2 + (i - 2) * 0.22, 0.3)
    }
    for (let row = 0; row < 3; row++) {
      for (let i = 0; i < 14; i++) candle(b, a + 0.25 + row * 0.8, 0.3 * (row + 1), -6.5 + i, 0.18 + (i % 3) * 0.06)
    }
  }
  // candles: wall holders, aisle stands, window sills; chandeliers with chains
  for (const s of [-1, 1]) {
    for (let u = -20; u <= 18; u += 4) {
      b.set(1).box(u - 0.1, u + 0.1, 3.3, 3.42, s * (inHalfW - 0.35), s * inHalfW)
      candle(b, u, 3.42, s * (inHalfW - 0.2))
    }
    for (let i = 0; i < CH.benchesU.length; i += 2) {
      const u = CH.benchesU[i] - 0.6
      b.set(1).cyl(u, s * 1.35, 0.045, 1.1, 0.06, 0.04, 6)
      candle(b, u, 1.1, s * 1.35)
    }
    for (const wu of CH.windowsU) {
      for (let i = 0; i < 3; i++) candle(b, wu - 0.6 + i * 0.6, 5.4, s * (inHalfW - 0.15), 0.2)
    }
  }
  for (const cu of [-10, 4]) {
    const SEG = 40
    for (let i = 0; i < SEG; i++) {
      const a0 = (i / SEG) * Math.PI * 2
      const a1 = ((i + 1) / SEG) * Math.PI * 2
      b.set(1).hexa([
        [cu + Math.cos(a0) * 1.6, 12.9, Math.sin(a0) * 1.6],
        [cu + Math.cos(a1) * 1.6, 12.9, Math.sin(a1) * 1.6],
        [cu + Math.cos(a1) * 1.75, 12.9, Math.sin(a1) * 1.75],
        [cu + Math.cos(a0) * 1.75, 12.9, Math.sin(a0) * 1.75],
        [cu + Math.cos(a0) * 1.6, 13.05, Math.sin(a0) * 1.6],
        [cu + Math.cos(a1) * 1.6, 13.05, Math.sin(a1) * 1.6],
        [cu + Math.cos(a1) * 1.75, 13.05, Math.sin(a1) * 1.75],
        [cu + Math.cos(a0) * 1.75, 13.05, Math.sin(a0) * 1.75],
      ])
    }
    b.set(1).scyl(cu, 0, 12.5, 13.0, 0.08, 0.32, 24)
    for (let i = 0; i < 12; i++) {
      const a0 = (i / 12) * Math.PI * 2
      const hu = cu + Math.cos(a0) * 1.68
      const hv = Math.sin(a0) * 1.68
      b.set(1).scyl(hu, hv, 13.05, 13.12, 0.09, 0.07, 12)
      candle(b, hu, 13.12, hv, 0.22)
    }
    for (const [du, dv] of [
      [1.6, 0],
      [-1.6, 0],
      [0, 1.6],
      [0, -1.6],
    ]) {
      b.set(1).hexa([
        [cu + du - 0.03, 13, dv - 0.03],
        [cu + du + 0.03, 13, dv - 0.03],
        [cu + du + 0.03, 13, dv + 0.03],
        [cu + du - 0.03, 13, dv + 0.03],
        [cu - 0.03, 24.6, -0.03],
        [cu + 0.03, 24.6, -0.03],
        [cu + 0.03, 24.6, 0.03],
        [cu - 0.03, 24.6, 0.03],
      ])
    }
  }
  // hanging chains (the Forsaken Chapel only)
  for (let i = 0; i < 10; i++) {
    const u = -18 + i * 3.6 + rnd()
    const v = (rnd() - 0.5) * 12
    b.set(1, 2, rnd()).box(u - 0.04, u + 0.04, 6 + rnd() * 6, 23, v - 0.04, v + 0.04)
  }
  // window frames (gold, inside and out)
  for (const s of [-1, 1]) {
    for (const wu of CH.windowsU) {
      for (const face of [s * (inHalfW - 0.05), s * (halfW + 0.05)]) {
        b.set(1).box(wu - 1.45, wu - 1.3, 5.4, 10.5, face - 0.06, face + 0.06)
        b.set(1).box(wu + 1.3, wu + 1.45, 5.4, 10.5, face - 0.06, face + 0.06)
        b.set(1).box(wu - 1.45, wu + 1.45, 5.3, 5.45, face - 0.06, face + 0.06)
        b.set(1).arch(true, wu - 1.45, wu + 1.45, face, 10.4, 3.2, 0.06, 0.15)
      }
    }
  }
  // the piano (piano-local x across the keys → v, z along the body → u)
  const pu0 = CH.piano.u - 1.1
  const pv0 = CH.piano.v - 0.75
  const P = (x: number, y: number, z: number): V3 => [pu0 + z, y, pv0 + x]
  {
    const outline: [number, number][] = [
      [0, 0], [1.5, 0], [1.5, 0.6], [1.35, 1.1], [1.0, 1.6], [0.7, 2.05], [0.45, 2.2], [0, 2.2],
    ]
    const prism = (y0: number, y1: number, lift: (x: number, y: number) => number) => {
      const bot = outline.map(([x, z]) => P(x, y0 + lift(x, y0), z))
      const top = outline.map(([x, z]) => P(x, y1 + lift(x, y1), z))
      const ref: V3 = P(0.7, (y0 + y1) / 2 + lift(0.7, (y0 + y1) / 2), 1.0)
      b.face(bot, ref)
      b.face(top, ref)
      for (let i = 0; i < outline.length; i++) {
        const j = (i + 1) % outline.length
        b.face([bot[i], bot[j], top[j], top[i]], ref)
      }
    }
    b.set(6)
    prism(0.62, 0.95, () => 0)
    b.set(6)
    prism(0.96, 1.0, (x) => x * 0.55)
    b.set(6).hexa([P(1.2, 0.95, 0.9), P(1.25, 0.95, 0.9), P(1.25, 0.95, 0.95), P(1.2, 0.95, 0.95), P(1.2, 1.62, 0.9), P(1.25, 1.62, 0.9), P(1.25, 1.62, 0.95), P(1.2, 1.62, 0.95)])
    for (let i = 0; i < 7; i++) {
      const x = 0.25 + i * 0.15
      b.set(1).hexa([P(x, 0.94, 0.15), P(x + 0.015, 0.94, 0.15), P(x + 0.015, 0.94, 1.9 - i * 0.14), P(x, 0.94, 1.9 - i * 0.14), P(x, 0.955, 0.15), P(x + 0.015, 0.955, 0.15), P(x + 0.015, 0.955, 1.9 - i * 0.14), P(x, 0.955, 1.9 - i * 0.14)])
    }
    for (const [x, z] of [
      [0.15, 0.15],
      [1.35, 0.15],
      [0.35, 1.9],
    ]) {
      const c = P(x, 0, z)
      b.set(6).cyl(c[0], c[2], 0, 0.62, 0.07, 0.09, 8)
    }
    b.set(1).hexa([P(0.6, 0.05, -0.05), P(0.9, 0.05, -0.05), P(0.9, 0.05, 0.05), P(0.6, 0.05, 0.05), P(0.6, 0.45, -0.05), P(0.9, 0.45, -0.05), P(0.9, 0.45, 0.05), P(0.6, 0.45, 0.05)])
    b.set(6).hexa([P(0.02, 0.62, -0.38), P(1.48, 0.62, -0.38), P(1.48, 0.62, 0), P(0.02, 0.62, 0), P(0.02, 0.72, -0.38), P(1.48, 0.72, -0.38), P(1.48, 0.72, 0), P(0.02, 0.72, 0)])
    b.set(6).hexa([P(0.35, 0.45, -1.1), P(1.15, 0.45, -1.1), P(1.15, 0.45, -0.75), P(0.35, 0.45, -0.75), P(0.35, 0.52, -1.1), P(1.15, 0.52, -1.1), P(1.15, 0.52, -0.75), P(0.35, 0.52, -0.75)])
    for (const [x, z] of [
      [0.4, -1.05],
      [1.1, -1.05],
      [0.4, -0.8],
      [1.1, -0.8],
    ]) {
      const c = P(x, 0, z)
      b.set(6).cyl(c[0], c[2], 0, 0.45, 0.03, 0.03, 5)
    }
    for (const x of [0.1, 1.4]) {
      const c = P(x, 0, 0.3)
      candle(b, c[0], 0.95, c[2], 0.22)
    }
  }
  // the winding stone path toward the Tree of Eternity, lanterns and pillars along it
  {
    let lantern = 0
    for (let s = 0; s < CH.path.length; s += 1.05) {
      const u = CH.path.start - s
      const off = chapelPathOffset(s)
      for (let k = 0; k < 3; k++) {
        if (rnd() < 0.25) continue
        const v = off + (k - 1) * 1.05 + (rnd() - 0.5) * 0.3
        const w = chapelToWorld(u, v)
        const y = terrainHeight(w.x, w.z) - CHAPEL_FLOOR + 0.02
        b.set(10, 0, rnd()).obox(u + (rnd() - 0.5) * 0.2, y, v, 0.25 + rnd() * 0.2, 0.06, 0.22 + rnd() * 0.15, rnd() * Math.PI)
      }
      if (s > 8 && s - lantern > 16) {
        lantern = s
        const side = Math.round(s / 16) % 2 === 0 ? 1 : -1
        const v = off + side * 2.4
        const w = chapelToWorld(u, v)
        const y = terrainHeight(w.x, w.z) - CHAPEL_FLOOR
        if (Math.round(s / 16) % 3 === 0) {
          b.set(0).cyl(u, v, y - 0.3, y + 2.4, 0.38, 0.32, 8)
          b.set(1).cyl(u, v, y + 2.4, y + 2.7, 0.45, 0.2, 8)
        } else {
          b.set(5).cyl(u, v, y - 0.3, y + 1.9, 0.07, 0.06, 6)
          b.set(9).box(u - 0.15, u + 0.15, y + 1.9, y + 2.3, v - 0.15, v + 0.15)
          b.set(1).cyl(u, v, y + 2.3, y + 2.55, 0.24, 0, 4, Math.PI / 4)
        }
      }
    }
  }

  // ==== layered Gothic architecture: flyers, turrets, a richer tower, porch, roofs, vaults ====
  {
    const vaultY = (v: number) => vaultBase + (vaultTop - vaultBase) * Math.sqrt(Math.max(0, 1 - Math.abs(v) / inHalfW))
    // flying buttresses: outer piers on stepped footings, quarter-arch flyers to the upper wall
    for (const s of [-1, 1]) {
      for (const u of [-12, -4, 4, 12]) {
        const p0 = s * (halfW + 4.2)
        const p1 = s * (halfW + 5.8)
        const lo = Math.min(p0, p1)
        const hi = Math.max(p0, p1)
        b.set(0).box(u - 1.1, u + 1.1, -1, 1.2, lo - 0.35, hi + 0.35)
        b.set(0).box(u - 0.8, u + 0.8, 1.2, 9, lo, hi)
        b.set(0).box(u - 0.62, u + 0.62, 9, 15, lo + 0.15, hi - 0.15)
        b.set(0).box(u - 0.8, u + 0.8, 15, 15.45, lo - 0.1, hi + 0.1)
        const seed = rnd()
        const pc = (p0 + p1) / 2
        b.set(0, 1, seed).scyl(u, pc, 15.45, 20.8, 0.5, 0, 12)
        b.set(1, 1, seed).scyl(u, pc, 20.6, 21.6, 0.07, 0, 8)
        b.set(0, 2, seed).scyl(u, pc, 15.45, 16.6, 0.5, 0.32, 12)
        const N = 12
        for (let i = 0; i < N; i++) {
          const t0 = i / N
          const t1 = (i + 1) / N
          const vA = p0 + (s * halfW - p0) * t0
          const vB = p0 + (s * halfW - p0) * t1
          const topA = 14.6 + 2.9 * t0
          const topB = 14.6 + 2.9 * t1
          const botA = 11.2 + 5.4 * Math.pow(Math.sin(t0 * Math.PI * 0.5), 0.7)
          const botB = 11.2 + 5.4 * Math.pow(Math.sin(t1 * Math.PI * 0.5), 0.7)
          b.set(0).hexa([
            [u - 0.35, botA, vA],
            [u + 0.35, botA, vA],
            [u + 0.35, botB, vB],
            [u - 0.35, botB, vB],
            [u - 0.35, topA, vA],
            [u + 0.35, topA, vA],
            [u + 0.35, topB, vB],
            [u - 0.35, topB, vB],
          ])
        }
      }
    }
    // secondary turrets: octagonal, collared, tapering into slate spires with gold finials
    const turret = (cu: number, cv: number, h: number) => {
      b.set(0).cyl(cu, cv, -1, 1.0, 2.1, 2.0, 8, Math.PI / 8)
      b.set(0).cyl(cu, cv, 1.0, h * 0.68, 1.65, 1.5, 8, Math.PI / 8)
      for (const f of [0.3, 0.5, 0.68]) b.set(0).cyl(cu, cv, h * f - 0.2, h * f + 0.15, 1.85, 1.8, 8, Math.PI / 8)
      b.set(0).cyl(cu, cv, h * 0.68 + 0.15, h * 0.78, 1.45, 1.3, 8, Math.PI / 8)
      b.set(1).cyl(cu, cv, h * 0.78, h * 0.79, 1.55, 1.55, 8, Math.PI / 8)
      b.set(2).cyl(cu, cv, h * 0.79, h, 1.5, 0, 8, Math.PI / 8)
      b.set(1).scyl(cu, cv, h - 0.3, h + 1.8, 0.1, 0, 8)
    }
    turret(front - 0.4, -halfW - 0.4, 30)
    turret(back + 0.4, -halfW - 0.4, 24)
    turret(back + 0.4, halfW + 0.4, 21)
    // the bell tower: clustered corner shafts, pilaster bays, a balcony on corbels with a
    // balustrade, slender pinnacles round the belfry
    const T = CH.tower
    const tu = (T.u0 + T.u1) / 2
    const tv = (T.v0 + T.v1) / 2
    for (const [cu, cv] of [
      [T.u0, T.v0],
      [T.u1, T.v0],
      [T.u1, T.v1],
      [T.u0, T.v1],
    ]) {
      const du = cu < tu ? -1 : 1
      const dv = cv < tv ? -1 : 1
      b.set(0).scyl(cu + du * 0.75, cv - dv * 0.1, 2.6, 39.0, 0.17, 0.17, 12)
      b.set(0).scyl(cu - du * 0.1, cv + dv * 0.75, 2.6, 39.0, 0.17, 0.17, 12)
      const seed = rnd()
      b.set(0, 1, seed).scyl(cu, cv, 50.75, 57.5, 0.5, 0, 12)
      b.set(1, 1, seed).scyl(cu, cv, 57.2, 58.4, 0.08, 0, 8)
      b.set(0, 2, seed).scyl(cu, cv, 50.75, 52.2, 0.5, 0.3, 12)
    }
    for (const x of [T.u0 + 2.6, T.u1 - 2.6]) b.set(0).box(x - 0.18, x + 0.18, 2.6, 39.0, T.v1, T.v1 + 0.22)
    for (const w of [T.v0 + 2.6, T.v1 - 2.6]) {
      b.set(0).box(T.u0 - 0.22, T.u0, 2.6, 39.0, w - 0.18, w + 0.18)
      b.set(0).box(T.u1, T.u1 + 0.22, 2.6, 39.0, w - 0.18, w + 0.18)
    }
    b.set(0).box(T.u0 - 1, T.u1 + 1, 39.0, 39.35, T.v0 - 1, T.v1 + 1)
    for (let x = T.u0 - 0.6; x <= T.u1 + 0.6; x += 1.2) {
      b.set(0).box(x - 0.15, x + 0.15, 38.4, 39.0, T.v1, T.v1 + 0.8)
      b.set(0).box(x - 0.15, x + 0.15, 38.4, 39.0, T.v0 - 0.8, T.v0)
    }
    for (let w = T.v0 - 0.6; w <= T.v1 + 0.6; w += 1.2) {
      b.set(0).box(T.u0 - 0.8, T.u0, 38.4, 39.0, w - 0.15, w + 0.15)
      b.set(0).box(T.u1, T.u1 + 0.8, 38.4, 39.0, w - 0.15, w + 0.15)
    }
    for (let x = T.u0 - 0.9; x <= T.u1 + 0.9; x += 0.5) {
      b.set(0).box(x - 0.06, x + 0.06, 39.35, 40.1, T.v1 + 0.84, T.v1 + 0.96)
      b.set(0).box(x - 0.06, x + 0.06, 39.35, 40.1, T.v0 - 0.96, T.v0 - 0.84)
    }
    for (let w = T.v0 - 0.9; w <= T.v1 + 0.9; w += 0.5) {
      b.set(0).box(T.u0 - 0.96, T.u0 - 0.84, 39.35, 40.1, w - 0.06, w + 0.06)
      b.set(0).box(T.u1 + 0.84, T.u1 + 0.96, 39.35, 40.1, w - 0.06, w + 0.06)
    }
    b.set(0).box(T.u0 - 1, T.u1 + 1, 40.1, 40.25, T.v1 + 0.8, T.v1 + 1)
    b.set(0).box(T.u0 - 1, T.u1 + 1, 40.1, 40.25, T.v0 - 1, T.v0 - 0.8)
    b.set(0).box(T.u0 - 1, T.u0 - 0.8, 40.1, 40.25, T.v0 - 1, T.v1 + 1)
    b.set(0).box(T.u1 + 0.8, T.u1 + 1, 40.1, 40.25, T.v0 - 1, T.v1 + 1)
    // the projecting porch: piers with clustered colonettes, layered archivolts, a tympanum and
    // gable with a celestial emblem, small corner pinnacles, a slate roof
    const pf = front - 2.6
    for (const s of [-1, 1]) {
      const a0 = Math.min(s * 4.0, s * 5.2)
      const a1 = Math.max(s * 4.0, s * 5.2)
      b.set(0).box(pf, front, -0.2, 10.5, a0, a1)
      b.set(0).box(pf - 0.3, pf + 0.5, -0.2, 0.9, a0 - 0.2, a1 + 0.2)
      for (const du of [0.35, 1.1]) {
        b.set(0).scyl(pf + du, s * 3.82, 0.9, 7.3, 0.18, 0.18, 14)
        b.set(1).scyl(pf + du, s * 3.82, 7.3, 7.7, 0.18, 0.3, 14)
      }
      const seed = rnd()
      b.set(0, 1, seed).scyl(pf + 0.3, s * 4.6, 10.5, 14.2, 0.42, 0, 12)
      b.set(1, 1, seed).scyl(pf + 0.3, s * 4.6, 14.0, 15.0, 0.06, 0, 8)
      b.set(0, 2, seed).scyl(pf + 0.3, s * 4.6, 10.5, 11.6, 0.42, 0.25, 12)
      b.set(2).hexa([
        [pf - 0.2, 10.3, s * 5.5],
        [front, 10.3, s * 5.5],
        [front, 15.6, 0],
        [pf - 0.2, 15.6, 0],
        [pf - 0.2, 10.7, s * 5.5],
        [front, 10.7, s * 5.5],
        [front, 16.0, 0],
        [pf - 0.2, 16.0, 0],
      ])
    }
    b.set(0).arch(false, -4.0, 4.0, pf + 0.15, 7.6, 3.6, 0.38, 0.7)
    b.set(0).arch(false, -3.55, 3.55, pf + 0.75, 7.6, 3.2, 0.28, 0.5)
    b.set(0).box(pf + 0.2, pf + 0.55, 7.9, 10.5, -5.2, 5.2)
    b.set(0).hexa([
      [pf + 0.2, 10.5, -5.2],
      [pf + 0.55, 10.5, -5.2],
      [pf + 0.55, 10.5, 5.2],
      [pf + 0.2, 10.5, 5.2],
      [pf + 0.2, 15.4, -0.01],
      [pf + 0.55, 15.4, -0.01],
      [pf + 0.55, 15.4, 0.01],
      [pf + 0.2, 15.4, 0.01],
    ])
    for (let i = 0; i < 24; i++) {
      const a0 = (i / 24) * Math.PI * 2
      const a1 = ((i + 1) / 24) * Math.PI * 2
      const E = (a: number, r: number, du: number): V3 => [pf + du, 12.4 + Math.sin(a) * r, Math.cos(a) * r]
      b.set(1).hexa([E(a0, 0.95, 0.12), E(a1, 0.95, 0.12), E(a1, 1.08, 0.12), E(a0, 1.08, 0.12), E(a0, 0.95, 0.2), E(a1, 0.95, 0.2), E(a1, 1.08, 0.2), E(a0, 1.08, 0.2)])
    }
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2
      const c = Math.cos(a)
      const sn = Math.sin(a)
      const P2 = (r: number, t: number, du: number): V3 => [pf + du, 12.4 + sn * r + c * t, c * r - sn * t]
      b.set(1).hexa([P2(0.15, -0.1, 0.1), P2(0.8, -0.05, 0.1), P2(0.8, 0.05, 0.1), P2(0.15, 0.1, 0.1), P2(0.15, -0.1, 0.2), P2(0.8, -0.05, 0.2), P2(0.8, 0.05, 0.2), P2(0.15, 0.1, 0.2)])
    }
    // wall rhythm: a foundation course, a string course under the windows, sills on brackets,
    // projecting hood molds over every window
    for (const s of [-1, 1]) {
      const w0 = s * halfW
      const w1 = s * (halfW + 0.28)
      const w2 = s * (halfW + 0.45)
      b.set(0).box(front, back, 4.95, 5.3, Math.min(w0, w1), Math.max(w0, w1))
      b.set(0).box(front - 0.3, back + 0.3, -0.4, 0.85, Math.min(w0, w2), Math.max(w0, w2))
      for (const wu of CH.windowsU) {
        const w3 = s * (halfW + 0.42)
        b.set(0).box(wu - 1.7, wu + 1.7, 5.3, 5.55, Math.min(w0, w3), Math.max(w0, w3))
        for (const bu of [wu - 1.1, wu + 1.1]) b.set(0).box(bu - 0.14, bu + 0.14, 4.7, 5.3, Math.min(w0, w1 + s * 0.1), Math.max(w0, w1 + s * 0.1))
        b.set(0).arch(true, wu - 1.75, wu + 1.75, s * (halfW + 0.2), 10.3, 3.6, 0.2, 0.32)
      }
    }
    // roofs: dormers with little gables, ridge finials, brackets under the eaves
    for (const s of [-1, 1]) {
      for (const du of [-6, 8]) {
        b.set(0).box(du - 1.0, du + 1.0, 22.8, 24.6, Math.min(s * 4.6, s * 6.6), Math.max(s * 4.6, s * 6.6))
        b.set(0).box(du - 1.0, du + 1.0, 22.0, 24.6, Math.min(s * 6.6, s * 7.2), Math.max(s * 6.6, s * 7.2))
        for (const side of [-1, 1]) {
          b.set(2).hexa([
            [du + side * 1.3, 24.4, s * 4.4],
            [du, 26.2, s * 4.4],
            [du, 26.2, s * 7.5],
            [du + side * 1.3, 24.4, s * 7.5],
            [du + side * 1.3, 24.7, s * 4.4],
            [du, 26.5, s * 4.4],
            [du, 26.5, s * 7.5],
            [du + side * 1.3, 24.7, s * 7.5],
          ])
        }
      }
      for (let u = front + 1; u < back; u += 2.2) b.set(0).box(u - 0.15, u + 0.15, 16.9, 17.5, Math.min(s * halfW, s * (halfW + 0.6)), Math.max(s * halfW, s * (halfW + 0.6)))
    }
    for (const u of [-14, 0, 14]) b.set(1).scyl(u, 0, ridge + 0.6, ridge + 2.6, 0.16, 0, 10)
    // rose window: lobed petal tracery (after the Tree's blossoms) and a gold floral centre
    const RC = (r: number, a: number, du: number): V3 => [front - du, 22 + Math.sin(a) * r, Math.cos(a) * r]
    for (let i = 0; i < 12; i++) {
      const a0 = (i / 12) * Math.PI * 2
      const a1 = ((i + 1) / 12) * Math.PI * 2
      const M = 8
      for (let k = 0; k < M; k++) {
        const t0 = k / M
        const t1 = (k + 1) / M
        const r0 = 1.05 + 2.5 * Math.sin(Math.PI * t0)
        const r1 = 1.05 + 2.5 * Math.sin(Math.PI * t1)
        const aA = a0 + (a1 - a0) * t0
        const aB = a0 + (a1 - a0) * t1
        b.set(0).hexa([RC(r0 - 0.06, aA, 0.05), RC(r1 - 0.06, aB, 0.05), RC(r1 + 0.06, aB, 0.05), RC(r0 + 0.06, aA, 0.05), RC(r0 - 0.06, aA, 0.15), RC(r1 - 0.06, aB, 0.15), RC(r1 + 0.06, aB, 0.15), RC(r0 + 0.06, aA, 0.15)])
      }
    }
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2
      b.set(1).hexa([RC(0.12, a - 0.18, 0.18), RC(0.55, a - 0.08, 0.18), RC(0.55, a + 0.08, 0.18), RC(0.12, a + 0.18, 0.18), RC(0.12, a - 0.18, 0.3), RC(0.55, a - 0.08, 0.3), RC(0.55, a + 0.08, 0.3), RC(0.12, a + 0.18, 0.3)])
    }
    // interior ribbed vaulting: diagonal ribs across each bay, gold keystones, a ridge rib
    const bays = CH.pillarsU
    for (let i = 0; i < bays.length - 1; i++) {
      const ua = bays[i]
      const ub = bays[i + 1]
      for (const dir of [-1, 1]) {
        const N = 14
        for (let k = 0; k < N; k++) {
          const t0 = k / N
          const t1 = (k + 1) / N
          const uA = ua + (ub - ua) * t0
          const uB = ua + (ub - ua) * t1
          const vA = dir * CH.pillarV * (1 - 2 * t0)
          const vB = dir * CH.pillarV * (1 - 2 * t1)
          const yA = vaultY(vA) - 0.04
          const yB = vaultY(vB) - 0.04
          b.set(0).hexa([
            [uA - 0.16, yA - 0.3, vA],
            [uA + 0.16, yA - 0.3, vA],
            [uB + 0.16, yB - 0.3, vB],
            [uB - 0.16, yB - 0.3, vB],
            [uA - 0.16, yA, vA],
            [uA + 0.16, yA, vA],
            [uB + 0.16, yB, vB],
            [uB - 0.16, yB, vB],
          ])
        }
      }
      const um = (ua + ub) / 2
      b.set(1).box(um - 0.32, um + 0.32, vaultTop - 0.55, vaultTop - 0.02, -0.32, 0.32)
    }
    b.set(0).box(inFront + 0.3, inBack - 0.3, vaultTop - 0.32, vaultTop - 0.02, -0.15, 0.15)
  }

  const stone = createGardenMaterial({
    name: 'chapel-stone',
    params: { color: 0xffffff, roughness: 0.75, metalness: 0, side: DoubleSide },
    vertexPars: S.STONE_VERTEX_PARS,
    vertexObject: S.STONE_VERTEX_OBJECT,
    fragmentPars: S.STONE_FRAGMENT_PARS,
    fragmentColor: S.STONE_FRAGMENT_COLOR,
    fragmentNormal: S.STONE_FRAGMENT_NORMAL,
  })
  const buildingGeo = b.geometry()
  // the stone material is double-sided; casting shadows from back faces only removes the
  // self-shadowing speckle (shadow acne) that showed on lit surfaces such as the altar wall
  stone.material.shadowSide = BackSide
  geometries.push(buildingGeo)
  const building = new Mesh(buildingGeo, stone.material)
  building.name = 'chapel-building'
  building.customDepthMaterial = stone.depthMaterial
  building.castShadow = true
  building.receiveShadow = true
  root.add(building)

  // ---- doors (hinged), bell (swinging), piano keys, altar crystal -------------------------
  const doorPivots: Group[] = []
  for (const s of [-1, 1]) {
    const d = new Builder()
    const z0 = s < 0 ? 0.02 : -2.38
    const z1 = s < 0 ? 2.38 : -0.02
    d.set(5).box(-0.1, 0.1, 0, CH.doorH - 0.05, z0, z1)
    for (const y of [1.2, 3.6, 6.0]) d.set(1).box(-0.13, 0.13, y, y + 0.12, z0, z1)
    const ez = s < 0 ? 1.6 : -1.6
    d.set(1).box(-0.14, 0.14, 2.2, 4.6, ez - 0.12, ez + 0.12)
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2
      d.set(1).obox(0, 4.9 + Math.sin(a) * 0.6, ez + Math.cos(a) * 0.6, 0.14, 0.09, 0.09, 0)
    }
    for (const y of [1.0, 6.2]) d.set(1).box(-0.14, 0.14, y, y + 0.25, s < 0 ? 0.02 : -0.9, s < 0 ? 0.9 : -0.02)
    d.set(1).box(-0.2, 0.2, 3.3, 3.7, s < 0 ? 2.05 : -2.25, s < 0 ? 2.25 : -2.05)
    const g = d.geometry()
    geometries.push(g)
    const door = new Mesh(g, stone.material)
    door.customDepthMaterial = stone.depthMaterial
    door.castShadow = true
    door.receiveShadow = true
    const pivot = new Group()
    pivot.position.set(front + 0.6, 0, s * CH.doorHalf)
    pivot.add(door)
    root.add(pivot)
    doorPivots.push(pivot)
  }

  const bellPivot = new Group()
  bellPivot.position.set(CH.rope.u, 48, CH.rope.v)
  const bellGeo = withKind(
    new LatheGeometry(
      [
        new Vector2(0.001, 2.2),
        new Vector2(0.6, 2.2),
        new Vector2(0.95, 2.0),
        new Vector2(1.05, 1.5),
        new Vector2(1.15, 0.9),
        new Vector2(1.4, 0.35),
        new Vector2(1.75, 0.05),
        new Vector2(1.7, 0.0),
      ],
      24,
    ),
    8,
  )
  geometries.push(bellGeo)
  const bell = new Mesh(bellGeo, stone.material)
  bell.position.y = -2.5
  bell.customDepthMaterial = stone.depthMaterial
  bell.castShadow = true
  bellPivot.add(bell)
  root.add(bellPivot)

  const keyWhite = new Builder().set(7)
  keyWhite.box(-0.16, 0.16, -0.011, 0.011, -0.028, 0.028)
  const keyBlack = new Builder().set(6)
  keyBlack.box(-0.095, 0.095, -0.017, 0.017, -0.016, 0.016)
  const whiteGeo = keyWhite.geometry()
  const blackGeo = keyBlack.geometry()
  geometries.push(whiteGeo, blackGeo)
  const whites = new InstancedMesh(whiteGeo, stone.material, 21)
  const blacks = new InstancedMesh(blackGeo, stone.material, 15)
  const keyOf = new Map<number, { mesh: InstancedMesh; index: number; pos: Vector3 }>()
  {
    const W = 1.34 / 21
    let wi = 0
    let bi = 0
    const m = new Matrix4()
    for (let midi = 48; midi < 84; midi++) {
      const pc = midi % 12
      const black = pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10
      if (!black) {
        const p = P(0.08 + W * (wi + 0.5), 0.73, -0.18)
        const pos = new Vector3(p[0], p[1], p[2])
        whites.setMatrixAt(wi, m.makeTranslation(pos))
        keyOf.set(midi, { mesh: whites, index: wi, pos })
        wi++
      } else {
        const p = P(0.08 + W * wi, 0.75, -0.11)
        const pos = new Vector3(p[0], p[1], p[2])
        blacks.setMatrixAt(bi, m.makeTranslation(pos))
        keyOf.set(midi, { mesh: blacks, index: bi, pos })
        bi++
      }
    }
  }
  whites.instanceMatrix.needsUpdate = true
  blacks.instanceMatrix.needsUpdate = true
  root.add(whites, blacks)

  // ---- the sacred altar: the open Holy Bible on its stand, the crucifix --------------------
  {
    const b = new Builder()
    // lectern on the altar top, inclined ~25° toward the nave
    const ax = 18.35
    const ay = 2.12
    b.set(5).box(ax - 0.18, ax + 0.18, ay, ay + 0.05, -0.32, 0.32)
    b.set(5).box(ax - 0.05, ax + 0.05, ay + 0.05, ay + 0.2, -0.05, 0.05)
    const tilt = 0.44
    const L = (du: number, dy: number, dv: number): V3 => [ax + du * Math.cos(tilt) + dy * Math.sin(tilt), ay + 0.24 + dy * Math.cos(tilt) - du * Math.sin(tilt), dv]
    b.set(5).hexa([L(-0.24, -0.02, -0.38), L(0.24, -0.02, -0.38), L(0.24, -0.02, 0.38), L(-0.24, -0.02, 0.38), L(-0.24, 0.02, -0.38), L(0.24, 0.02, -0.38), L(0.24, 0.02, 0.38), L(-0.24, 0.02, 0.38)])
    b.set(1).hexa([L(-0.27, 0.0, -0.38), L(-0.24, 0.0, -0.38), L(-0.24, 0.0, 0.38), L(-0.27, 0.0, 0.38), L(-0.27, 0.07, -0.38), L(-0.24, 0.07, -0.38), L(-0.24, 0.07, 0.38), L(-0.27, 0.07, 0.38)])
    b.set(1).hexa([L(0.05, -0.025, -0.02), L(0.17, -0.025, -0.02), L(0.17, -0.025, 0.02), L(0.05, -0.025, 0.02), L(0.05, -0.02, -0.02), L(0.17, -0.02, -0.02), L(0.17, -0.02, 0.02), L(0.05, -0.02, 0.02)])
    // the open Bible: burgundy cover, curved page blocks with gold edges, a red ribbon
    b.set(11).hexa([L(-0.2, 0.02, -0.33), L(0.2, 0.02, -0.33), L(0.2, 0.02, 0.33), L(-0.2, 0.02, 0.33), L(-0.2, 0.035, -0.33), L(0.2, 0.035, -0.33), L(0.2, 0.035, 0.33), L(-0.2, 0.035, 0.33)])
    const NSEG = 8
    for (const side of [-1, 1]) {
      for (let i = 0; i < NSEG; i++) {
        const x0 = 0.012 + (0.3 * i) / NSEG
        const x1 = 0.012 + (0.3 * (i + 1)) / NSEG
        const h0 = 0.035 + 0.045 * Math.pow(Math.sin(Math.PI * (0.15 + (0.85 * i) / NSEG)), 0.6)
        const h1 = 0.035 + 0.045 * Math.pow(Math.sin(Math.PI * (0.15 + (0.85 * (i + 1)) / NSEG)), 0.6)
        const v0 = side * x0
        const v1 = side * x1
        b.set(13).hexa([L(-0.18, 0.035, v0), L(0.18, 0.035, v0), L(0.18, 0.035, v1), L(-0.18, 0.035, v1), L(-0.18, h0, v0), L(0.18, h0, v0), L(0.18, h1, v1), L(-0.18, h1, v1)])
      }
      b.set(1).hexa([L(-0.185, 0.035, side * 0.31), L(0.185, 0.035, side * 0.31), L(0.185, 0.035, side * 0.318), L(-0.185, 0.035, side * 0.318), L(-0.185, 0.05, side * 0.31), L(0.185, 0.05, side * 0.31), L(0.185, 0.05, side * 0.318), L(-0.185, 0.05, side * 0.318)])
    }
    b.set(4).hexa([L(-0.3, 0.06, -0.012), L(0.19, 0.085, -0.012), L(0.19, 0.085, 0.012), L(-0.3, 0.06, 0.012), L(-0.3, 0.064, -0.012), L(0.19, 0.089, -0.012), L(0.19, 0.089, 0.012), L(-0.3, 0.064, 0.012)])
    // the eternal candle beside the Bible, two symmetric candle groups
    b.set(1).scyl(ax - 0.05, 0.62, ay, ay + 0.05, 0.09, 0.07, 14)
    b.set(7).scyl(ax - 0.05, 0.62, ay + 0.05, ay + 0.33, 0.045, 0.042, 14)
    flames.push(ax - 0.05, ay + 0.4, 0.62)
    flameData.push(0.37, 0.15, 1)
    // the cross: a plain dark oak Latin cross behind the altar
    const cu = 20.15
    b.set(5).box(cu - 0.17, cu + 0.17, 0.9, 8.3, -0.17, 0.17)
    b.set(5).box(cu - 0.17, cu + 0.17, 6.0, 6.34, -1.6, 1.6)
    const altarGeo = b.geometry()
    geometries.push(altarGeo)
    const altar = new Mesh(altarGeo, stone.material)
    altar.customDepthMaterial = stone.depthMaterial
    altar.castShadow = true
    altar.receiveShadow = true
    root.add(altar)
  }

  // ---- stained glass -----------------------------------------------------------------
  const gb = new GlassBuilder()
  CH.windowsU.forEach((wu, i) => {
    for (const s of [-1, 1]) {
      for (const face of [s * (inHalfW - 0.03), s * (halfW + 0.03)]) gb.lancet(0, i * 2 + (s > 0 ? 1 : 0), (x, y) => [wu + x * 1.3, 5.5 + y * 8, face])
    }
  })
  for (const face of [inBack - 0.03, back + 0.03]) gb.lancet(1, 99, (x, y) => [face, 6 + y * 14, x * 3.5])
  for (const face of [inFront + 0.03, front - 0.03]) gb.disc(55, (x, y) => [face, 22 + y * 3.8, x * 3.8])
  {
    const T = CH.tower
    const mu = (T.u0 + T.u1) / 2
    for (const yb of [18.5, 30]) {
      gb.lancet(0, 71, (x, y) => [mu + x * 0.7, yb + y * 5.3, T.v1 + 0.03])
      gb.lancet(0, 73, (x, y) => [T.u0 - 0.03, yb + y * 5.3, T.v0 + 4 + x * 0.7])
    }
  }
  // turret openings and dormer windows
  {
    const ap = 1.65 * Math.cos(Math.PI / 8) + 0.03
    for (const [cu, cv, h, fu, fv] of [
      [front - 0.4, -halfW - 0.4, 30, -1, 0],
      [front - 0.4, -halfW - 0.4, 30, 0, -1],
      [back + 0.4, -halfW - 0.4, 24, 1, 0],
      [back + 0.4, halfW + 0.4, 21, 1, 0],
    ]) {
      gb.lancet(0, 90, (x, y) => (fu !== 0 ? [cu + fu * ap, h * 0.48 + y * h * 0.14, cv + x * 0.34] : [cu + x * 0.34, h * 0.48 + y * h * 0.14, cv + fv * ap]))
    }
    for (const s of [-1, 1]) for (const du of [-6, 8]) gb.lancet(0, 91, (x, y) => [du + x * 0.5, 22.3 + y * 2.0, s * 7.23])
  }
  const glassGeo = gb.geometry()
  geometries.push(glassGeo)
  const glassMat = new ShaderMaterial({ name: 'chapel-glass', vertexShader: S.GLASS_VERTEX, fragmentShader: S.GLASS_FRAGMENT, uniforms: withSharedUniforms({}), side: DoubleSide })
  const glass = new Mesh(glassGeo, glassMat)
  glass.name = 'chapel-glass'
  root.add(glass)

  // ---- candle flames -----------------------------------------------------------------
  const flameGeo = new BufferGeometry()
  flameGeo.setAttribute('position', new Float32BufferAttribute(flames, 3))
  flameGeo.setAttribute('aFl', new Float32BufferAttribute(flameData, 3))
  geometries.push(flameGeo)
  const flameU = { uFlPixel: { value: 600 } }
  const flameMat = new ShaderMaterial({
    name: 'chapel-flames',
    vertexShader: S.FLAME_VERTEX,
    fragmentShader: S.FLAME_FRAGMENT,
    uniforms: withSharedUniforms(flameU),
    transparent: false,
    depthWrite: false,
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: OneFactor,
    blendDstAlpha: OneMinusSrcAlphaFactor,
  })
  const flamePoints = new Points(flameGeo, flameMat)
  flamePoints.frustumCulled = false
  flamePoints.renderOrder = SKY_RENDER_ORDER + 20
  root.add(flamePoints)

  // ---- interaction prompt (one small DOM label, updated only when it changes) ------------
  const prompt = document.createElement('div')
  prompt.style.cssText =
    'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);padding:6px 14px;border-radius:999px;' +
    'background:rgba(12,14,24,0.45);color:#f6f1e8;font:500 12px/1.4 system-ui,sans-serif;letter-spacing:0.08em;' +
    'pointer-events:none;z-index:30;display:none;backdrop-filter:blur(8px)'
  document.body.appendChild(prompt)
  let promptText = ''
  // the open Bible's passage (E or Escape closes it)
  const passage = document.createElement('div')
  passage.style.cssText =
    'position:fixed;left:50%;top:38%;transform:translate(-50%,-50%);max-width:520px;padding:22px 30px;border-radius:14px;' +
    'background:rgba(24,18,12,0.62);color:#fff0cc;font:italic 400 20px/1.6 Georgia,serif;text-align:center;' +
    'pointer-events:none;z-index:31;display:none;backdrop-filter:blur(10px);box-shadow:0 10px 40px rgba(0,0,0,0.35)'
  passage.innerHTML = '\u201CThe LORD is my shepherd; I shall not want.\u201D<div style="margin-top:10px;font:500 12px/1.4 system-ui,sans-serif;letter-spacing:0.18em;opacity:0.75">PSALM 23:1 \u00B7 KING JAMES VERSION</div>'
  document.body.appendChild(passage)
  let reading = false

  // ---- director state ------------------------------------------------------------------
  let clock = 0
  let doorTarget = 0
  let doorOpen = 0
  let resT0 = -100
  let bellT0 = -100
  let bellKick = 0
  let pianoStart = -1
  let pianoAudio0 = 0
  let pianoNext = 0
  let pianoCorrupt = 0
  let ghostNext = 40
  let ghostKey = -1
  let ghostT = -100
  let prevP = -1
  let prevHour = gardenStore.getState().timeOfDay
  let lastMidnight = -1000
  let midT0 = -100
  let midStrikes = 0
  let action: Action = ''
  const size = new Vector2()
  const keyM = new Matrix4()
  const pressed = new Set<number>()
  const AWAKEN_P = AWAKEN_AT / CORRUPT_DURATION
  const tempo = () => 60 / (pianoCorrupt > 0.5 ? 64 : 76)

  const playerPos = (camera: Camera): Vector3 => (characterState.visible ? characterState.position : camera.position)
  const distTo = (camera: Camera, u: number, y: number, v: number) => {
    const w = chapelToWorld(u, v)
    const p = playerPos(camera)
    return Math.hypot(p.x - w.x, p.y - (CHAPEL_FLOOR + y), p.z - w.z)
  }

  const stopPiano = () => {
    pianoStart = -1
  }

  const act = (camera: Camera) => {
    const p = Math.min(1, Math.max(0, worldCorruptionTime(worldState.from, worldState.t) / CORRUPT_DURATION))
    if (action === 'door') {
      doorTarget = doorTarget > 0.5 ? 0 : 1
      playDoor(distTo(camera, front, 2, 0))
    } else if (action === 'altar') {
      reading = !reading
      passage.style.display = reading ? 'block' : 'none'
      if (reading) playResonance(0)
    } else if (action === 'piano') {
      if (pianoStart >= 0) stopPiano()
      else {
        pianoStart = clock
        pianoAudio0 = chapelNow() + 0.15
        pianoNext = 0
        pianoCorrupt = p
      }
    } else if (action === 'bell') {
      if (clock - bellT0 > 4) {
        bellT0 = clock
        bellKick = 1
        playBell(distTo(camera, CH.rope.u, 46, CH.rope.v), p)
        treeRequests.beat = 0.8
      }
    }
  }

  let cameraRef: Camera | null = null
  const onKey = (e: KeyboardEvent) => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || !cameraRef) return
    const t = e.target as HTMLElement | null
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
    if (!gardenStore.getState().hasEntered) return
    if (e.code === 'Escape' && pianoStart >= 0) stopPiano()
    if (e.code === 'Escape' && reading) {
      reading = false
      passage.style.display = 'none'
    }
    if (e.code === 'KeyE' && action) act(cameraRef)
  }
  window.addEventListener('keydown', onKey)

  const pressKey = (midi: number, down: boolean) => {
    let m = midi
    while (m < 48) m += 12
    while (m > 83) m -= 12
    const k = keyOf.get(m)
    if (!k) return
    keyM.makeTranslation(k.pos.x, k.pos.y - (down ? 0.012 : 0), k.pos.z)
    k.mesh.setMatrixAt(k.index, keyM)
    k.mesh.instanceMatrix.needsUpdate = true
  }

  const update = (delta: number, camera: Camera, gl: WebGLRenderer) => {
    cameraRef = camera
    const dt = Math.min(Math.max(delta, 0), 0.1)
    clock += dt
    const p = Math.min(1, Math.max(0, worldCorruptionTime(worldState.from, worldState.t) / CORRUPT_DURATION))
    const night = 1 - environmentState.dayFactor
    const pp = playerPos(camera)
    const l = worldToChapel(pp.x, pp.z)
    const near = Math.hypot(l.u, l.v) < 300

    // doors
    doorOpen += Math.sign(doorTarget - doorOpen) * Math.min(Math.abs(doorTarget - doorOpen), dt * 0.7)
    chapelState.doorOpen = doorOpen
    const ang = 1.65 * doorOpen * doorOpen * (3 - 2 * doorOpen)
    doorPivots[0].rotation.y = ang
    doorPivots[1].rotation.y = -ang

    // nearest interaction
    let found: Action = ''
    let best = 1e9
    const cands: [Action, number, number][] = near
      ? [
          ['door', Math.hypot(l.u - front, l.v), 4.5],
          ['altar', Math.hypot(l.u - 16.2, l.v), 3.2],
          ['piano', Math.hypot(l.u - (CH.piano.u - 1.8), l.v - CH.piano.v), 1.9],
          ['bell', Math.hypot(l.u - CH.rope.u, l.v - CH.rope.v), 2.4],
        ]
      : []
    for (const [a, d, range] of cands) {
      if (d < range && d < best) {
        best = d
        found = a
      }
    }
    action = found
    if (reading && found !== 'altar') {
      reading = false
      passage.style.display = 'none'
    }
    const text =
      found === 'door' ? (doorTarget > 0.5 ? '[E]  Close the doors' : '[E]  Open the doors')
      : found === 'altar' ? (reading ? '[E]  Close the Holy Bible' : '[E]  Read the Holy Bible')
      : found === 'piano' ? (pianoStart >= 0 ? '[E]  Stop playing' : '[E]  Play the piano')
      : found === 'bell' ? '[E]  Ring the bell'
      : ''
    if (text !== promptText) {
      promptText = text
      prompt.textContent = text
      prompt.style.display = text ? 'block' : 'none'
    }

    // the piano: a short original piece, keys moving with the notes; movement or I stops it
    if (pianoStart >= 0) {
      const beat = tempo()
      const elapsed = clock - pianoStart
      if (worldState.transitioning || characterState.speed > 0.8 || elapsed > PIECE_BEATS * beat + 2) stopPiano()
      else {
        while (pianoNext < PIECE.length && PIECE[pianoNext][0] * beat < elapsed + 0.4) {
          const [bt, midi, dur, vel] = PIECE[pianoNext]
          playPianoNote(pianoAudio0 + bt * beat, pianoCorrupt > 0.5 ? midi - 12 : midi, dur * beat, vel, pianoCorrupt)
          pianoNext++
        }
      }
    }
    const nowPressed = new Set<number>()
    if (pianoStart >= 0) {
      const beat = tempo()
      const e = clock - pianoStart - 0.15
      for (const [bt, midi, dur] of PIECE) {
        if (e >= bt * beat && e < bt * beat + Math.min(dur * beat, 0.35)) nowPressed.add(pianoCorrupt > 0.5 ? midi - 12 : midi)
      }
    }
    // the Forsaken Chapel: now and then a single key goes down by itself
    if (p > 0.95 && !worldState.transitioning && Math.hypot(l.u - CH.piano.u, l.v - CH.piano.v) < 14) {
      if (clock > ghostNext && pianoStart < 0) {
        ghostNext = clock + 35 + rnd() * 45
        ghostKey = 48 + Math.floor(rnd() * 12)
        ghostT = clock
        playPianoNote(chapelNow() + 0.05, ghostKey - 12, 2.5, 0.55, 1)
      }
    }
    if (clock - ghostT < 0.6 && ghostKey > 0) nowPressed.add(ghostKey)
    for (const m of pressed) if (!nowPressed.has(m)) pressKey(m, false)
    for (const m of nowPressed) if (!pressed.has(m)) pressKey(m, true)
    pressed.clear()
    for (const m of nowPressed) pressed.add(m)

    // the midnight bell: twelve strikes when the clock crosses midnight on its own
    const st = gardenStore.getState()
    const hour = st.timeOfDay
    const step = (hour - prevHour + 24) % 24
    if (prevHour > 23 && hour < 1 && step > 0 && step < 0.25 && st.isPlaying && clock - lastMidnight > 90) {
      lastMidnight = clock
      midT0 = clock
      midStrikes = 0
    }
    prevHour = hour
    let midGlow = 0
    if (clock - midT0 < 50) {
      const t = clock - midT0
      while (midStrikes < 12 && t >= midStrikes * 3.4) {
        midStrikes++
        bellKick = 1
        playBell(distTo(camera, CH.rope.u, 46, CH.rope.v), p, 0.9)
        if (midStrikes === 6 && p > 0.5) playPianoNote(chapelNow() + 0.1, 37, 3, 0.6, 1)
        if (midStrikes === 12) treeRequests.beat = 1.2
      }
      midGlow = Math.min(1, t / 6) * (1 - Math.min(1, Math.max(0, (t - 40) / 10)))
    }

    // the bell swings (rung, at midnight, or stirring on its own in the Forsaken Chapel)
    if (bellKick > 0) {
      bellKick = 0
      bellT0 = Math.max(bellT0, clock - 0.01)
    }
    const tb = clock - bellT0
    const swing = tb < 20 ? 0.42 * Math.exp(-tb * 0.25) * Math.sin(tb * 2.1) : 0
    bellPivot.rotation.x = swing + p * 0.03 * Math.sin(clock * 0.7)

    // transformation beats: the crimson pulse at the awakening, the golden one on return
    if (prevP >= 0 && prevP < AWAKEN_P && p >= AWAKEN_P) {
      resT0 = clock
      if (near) playBell(distTo(camera, CH.rope.u, 46, CH.rope.v), 1, 0.5)
    }
    if (prevP > 0.2 && p <= 0.2 && worldState.transitioning) resT0 = clock
    prevP = p

    // resonance / pulse envelope
    const tr = clock - resT0
    const res = tr < 9 ? (tr < 1.5 ? tr / 1.5 : Math.exp(-(tr - 1.5) * 0.45)) : 0
    const pulseR = tr > 0.6 && tr < 9 ? (tr - 0.6) * 6 : 0
    chapelUniforms.uCpPulse.value.set(pulseR, res * 1.2, p > 0.5 ? 1 : 0, 0)

    // candles: brighter at night, still in the silence; dimmed by the dark resonance
    const dim = p > 0.5 ? 1 - 0.6 * res : 1 + 0.6 * res
    const midDim = p > 0.5 ? 1 - 0.55 * midGlow : 1
    const ringDip = tb < 1.5 ? 1 - 0.3 * Math.sin(tb * 12) * (1 - tb / 1.5) : 1
    const level = (0.55 + 0.9 * night) * dim * midDim * ringDip * (1 - 0.3 * p)
    chapelUniforms.uCpState.value.set(p, Math.max(0, level), res, midGlow)
    chapelUniforms.uCpCandleColor.value.setRGB(1.0, 0.62 - 0.55 * Math.min(1, Math.max(0, (p - 0.45) / 0.2)), 0.28 - 0.25 * p)
    const lights = chapelUniforms.uCpCandles.value
    const cl = (i: number, u: number, y: number, v: number, w: number) => {
      const wp = chapelToWorld(u, v)
      lights[i].set(wp.x, CHAPEL_FLOOR + y, wp.z, near ? Math.max(0, w) : 0)
    }
    cl(0, 18.0, 2.8, 0, level * 1.6 + res * 2.5 + midGlow * 2)
    cl(1, 18.2, 2.6, -3.2, level * 0.9)
    cl(2, 18.2, 2.6, 3.2, level * 0.9)
    cl(3, -10, 12.6, 0, level * 1.1)
    cl(4, 4, 12.6, 0, level * 1.1)
    cl(5, CH.piano.u - 1.0, 1.4, CH.piano.v, level * 0.5)

    // the eternal candle beside the Bible: a warm light in both worlds
    cl(5, 18.3, 2.55, 0.62, 0.7)

    // distance LOD: the flames only nearby (the windows keep glowing from afar)
    flamePoints.visible = near && Math.hypot(l.u, l.v) < 260
    gl.getDrawingBufferSize(size)
    flameU.uFlPixel.value = camera.projectionMatrix.elements[5] * 0.5 * size.y
  }

  const stoneDispose = stone.dispose
  return {
    root,
    update,
    dispose() {
      window.removeEventListener('keydown', onKey)
      prompt.remove()
      for (const g of geometries) g.dispose()
      stoneDispose()
      glassMat.dispose()
      flameMat.dispose()
      passage.remove()
      chapelState.doorOpen = 0
      resetChapelUniforms()
    },
  }
}

export default function Chapel() {
  const gl = useThree((s) => s.gl)
  const camera = useThree((s) => s.camera)
  const scene = useThree((s) => s.scene)
  const chapel = useMemo(() => buildChapel(), [])

  useEffect(() => {
    compileForComposer(gl, chapel.root, camera, scene)
    return () => chapel.dispose()
  }, [chapel, gl, camera, scene])

  useFrame((_, delta) => chapel.update(delta, camera, gl), FRAME_PRIORITY.effects)

  useSubsystemReady('chapel', true)
  return <primitive object={chapel.root} />
}
