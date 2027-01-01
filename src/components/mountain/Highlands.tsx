import { useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import {
  BoxGeometry,
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  Euler,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  Quaternion,
  Points,
  ShaderMaterial,
  Shape,
  Sphere,
  Vector2,
  Vector3,
  Vector4,
  type Camera,
  type WebGLRenderer,
} from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { useSubsystemReady } from '../../hooks/useSubsystemReady'
import { FRAME_PRIORITY } from '../../config/frame'
import { glslCommon } from '../../shaders/common'
import { withSharedUniforms } from '../../systems/lighting/sharedUniforms'
import { waterDetailTexture } from '../../systems/mountain/groundDetail'
import { createGardenMaterial } from '../../shaders/materials/gardenMaterial'
import { RIVER, RIVER_DEPTH, RIVER_FALL_INDEX, riverBedAt } from '../../systems/terrain/landscape'
import { terrainHeight } from '../../systems/terrain/heightField'
import { hash2, hashToUnit } from '../../systems/terrain/noise'
import { BRIDGE, COTTAGES, ELDERVALE, WELL, setBridgeDeck, type Cottage } from '../../systems/mountain/highlandsLayout'
import { compileForComposer } from '../../utils/warmup'
import { buildWater } from '../../systems/mountain/waterGeometry'

/**
 * Phase 7B — Eldervale (three alpine cottages, well, lanterns, fences, firewood), the
 * bridge over the river, and the river / Veil Falls water surface. All buildings and
 * props are one merged mesh with one material (vertex colours + a per-vertex kind / glow
 * attribute); the water is one ribbon mesh built from the same bed data that carves the
 * terrain channel, so the water always sits in its bed and never runs uphill.
 */

type RGB = readonly [number, number, number]
const STONE: RGB = [0.42, 0.4, 0.37]
const PLASTER: RGB = [0.86, 0.8, 0.68]
const TIMBER: RGB = [0.2, 0.13, 0.085]
const SLATE: RGB = [0.24, 0.27, 0.31]
const SHINGLE: RGB = [0.3, 0.22, 0.16]
const GLASS: RGB = [0.18, 0.2, 0.22]
const DOOR: RGB = [0.26, 0.16, 0.09]
const FLOWER: RGB = [0.72, 0.36, 0.52]
const LEAF: RGB = [0.16, 0.3, 0.12]
const WOOD: RGB = [0.36, 0.25, 0.15]

// kinds (aEv.y): 0 stone, 1 plaster, 2 timber, 3 roof, 4 glass, 5 lantern, 6 plants
class Builder {
  parts: BufferGeometry[] = []
  private seed = 1
  private m = new Matrix4()
  private q = new Quaternion()
  private e = new Euler()
  private add(g: BufferGeometry, col: RGB, kind: number, glow: number) {
    const geo = g.index ? g.toNonIndexed() : g
    if (geo !== g) g.dispose()
    const n = geo.attributes.position!.count
    const c = new Float32Array(n * 3)
    const ev = new Float32Array(n * 2)
    const j = 0.9 + 0.2 * hashToUnit(hash2(this.seed++, 99))
    for (let i = 0; i < n; i++) {
      c[i * 3] = col[0] * j
      c[i * 3 + 1] = col[1] * j
      c[i * 3 + 2] = col[2] * j
      ev[i * 2] = glow
      ev[i * 2 + 1] = kind
    }
    geo.setAttribute('color', new Float32BufferAttribute(c, 3))
    geo.setAttribute('aEv', new Float32BufferAttribute(ev, 2))
    if (!geo.attributes.uv) geo.setAttribute('uv', new Float32BufferAttribute(new Float32Array(n * 2), 2))
    this.parts.push(geo)
  }
  /** a box centred at (x, y, z) world, rotated (yaw, then tilt about local x / z) */
  box(x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw: number, col: RGB, kind: number, glow = 0, tx = 0, tz = 0) {
    const g = new BoxGeometry(sx, sy, sz)
    g.applyMatrix4(this.m.compose(new Vector3(x, y, z), this.q.setFromEuler(this.e.set(tx, yaw, tz, 'YXZ')), new Vector3(1, 1, 1)))
    this.add(g, col, kind, glow)
  }
  cyl(x: number, y: number, z: number, r0: number, r1: number, h: number, seg: number, col: RGB, kind: number, glow = 0) {
    const g = new CylinderGeometry(r1, r0, h, seg)
    g.translate(x, y, z)
    this.add(g, col, kind, glow)
  }
  /** a gable triangle (width w, height h, thickness t), in a cottage frame */
  gable(x: number, y: number, z: number, w: number, h: number, t: number, yaw: number, col: RGB, kind: number) {
    const s = new Shape()
    s.moveTo(-w / 2, 0)
    s.lineTo(w / 2, 0)
    s.lineTo(0, h)
    s.closePath()
    const g = new ExtrudeGeometry(s, { depth: t, bevelEnabled: false })
    g.translate(0, 0, -t / 2)
    g.applyMatrix4(this.m.compose(new Vector3(x, y, z), this.q.setFromEuler(this.e.set(0, yaw, 0)), new Vector3(1, 1, 1)))
    this.add(g, col, kind, 0)
  }
}

/** local cottage frame -> world */
function frame(c: Cottage, base: number) {
  const cs = Math.cos(c.yaw)
  const sn = Math.sin(c.yaw)
  return (lx: number, ly: number, lz: number): [number, number, number] => [c.x + cs * lx + sn * lz, base + ly, c.z - sn * lx + cs * lz]
}

function buildCottage(b: Builder, c: Cottage) {
  // ground: the lowest corner; the stone plinth absorbs any slope
  const cs = Math.cos(c.yaw)
  const sn = Math.sin(c.yaw)
  let lo = Infinity
  let hi = -Infinity
  for (const [ax, az] of [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 0]] as const) {
    const lx = ax * (c.hx + 0.6)
    const lz = az * (c.hz + 0.6)
    const y = terrainHeight(c.x + cs * lx + sn * lz, c.z - sn * lx + cs * lz)
    lo = Math.min(lo, y)
    hi = Math.max(hi, y)
  }
  const base = lo - 0.35
  const P = frame(c, base)
  const yaw = c.yaw
  const plinth = hi - lo + 0.95
  const two = c.kind === 0
  const wallH = two ? 5.6 : 3.2
  const { hx, hz } = c
  // stone foundation and (kind 2) stone walls
  b.box(...P(0, plinth / 2, 0), hx * 2 + 0.5, plinth, hz * 2 + 0.5, yaw, STONE, 0)
  const y0 = plinth
  const stoneWalls = c.kind === 2
  b.box(...P(0, y0 + wallH / 2, 0), hx * 2, wallH, hz * 2, yaw, stoneWalls ? STONE : PLASTER, stoneWalls ? 0 : 1)
  if (two) {
    // stone ground floor, timber-clad upper floor, floor beam
    b.box(...P(0, y0 + 1.4, 0), hx * 2 + 0.08, 2.8, hz * 2 + 0.08, yaw, STONE, 0)
    b.box(...P(0, y0 + 2.9, 0), hx * 2 + 0.22, 0.24, hz * 2 + 0.22, yaw, TIMBER, 2)
  }
  // timber frame: corner posts, top plate, braces (plaster walls)
  if (!stoneWalls) {
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) b.box(...P(sx * (hx + 0.02), y0 + wallH / 2, sz * (hz + 0.02)), 0.24, wallH, 0.24, yaw, TIMBER, 2)
    b.box(...P(0, y0 + wallH - 0.1, 0), hx * 2 + 0.3, 0.2, hz * 2 + 0.3, yaw, TIMBER, 2)
    const by = two ? y0 + 4.3 : y0 + wallH / 2
    const bh = two ? 2.4 : wallH * 0.8
    for (const sx of [-1, 1]) {
      b.box(...P(sx * hx * 0.55, by, hz + 0.03), 0.14, bh * 1.15, 0.06, yaw, TIMBER, 2, 0, 0, sx * 0.55)
      b.box(...P(sx * hx * 0.55, by, -hz - 0.03), 0.14, bh * 1.15, 0.06, yaw, TIMBER, 2, 0, 0, -sx * 0.55)
    }
  }
  // door (recessed, framed) on the front (+z), with steps and a small porch roof
  const dx = c.kind === 1 ? -hx * 0.35 : 0
  b.box(...P(dx, y0 + 1.05, hz - 0.02), 1.05, 2.1, 0.12, yaw, DOOR, 2)
  b.box(...P(dx, y0 + 2.2, hz + 0.05), 1.45, 0.18, 0.16, yaw, TIMBER, 2)
  for (const s of [-1, 1]) b.box(...P(dx + s * 0.62, y0 + 1.1, hz + 0.05), 0.16, 2.2, 0.16, yaw, TIMBER, 2)
  for (let k = 0; k < 3; k++) b.box(...P(dx, y0 - 0.15 - k * 0.28, hz + 0.45 + k * 0.32), 1.6, 0.28, 0.5, yaw, STONE, 0)
  if (c.kind !== 0) {
    b.box(...P(dx, y0 + 2.75, hz + 0.75), 2.2, 0.12, 1.6, yaw, c.kind === 1 ? SHINGLE : SLATE, 3, 0, 0.35)
    for (const s of [-1, 1]) b.box(...P(dx + s * 0.95, y0 + 1.3, hz + 1.35), 0.16, 2.6, 0.16, yaw, TIMBER, 2)
  }
  // windows: glass (warm at night), frame, sill, flower box
  const rows = two ? [y0 + 1.5, y0 + 4.3] : [y0 + 1.55]
  for (const wy of rows) {
    for (const wx of two ? [-hx * 0.6, hx * 0.6] : [hx * 0.45]) {
      if (Math.abs(wx - dx) < 1.1 && wy < y0 + 2.5) continue
      for (const side of [1, -1]) {
        const zf = side * (hz + 0.03)
        b.box(...P(wx, wy, zf), 0.9, 1.0, 0.06, yaw, GLASS, 4, 1)
        b.box(...P(wx, wy + 0.56, zf + side * 0.04), 1.15, 0.12, 0.1, yaw, TIMBER, 2)
        b.box(...P(wx, wy - 0.56, zf + side * 0.08), 1.2, 0.1, 0.22, yaw, TIMBER, 2)
        for (const s of [-1, 1]) b.box(...P(wx + s * 0.5, wy, zf + side * 0.04), 0.1, 1.15, 0.1, yaw, TIMBER, 2)
        b.box(...P(wx, wy, zf + side * 0.045), 0.06, 1.0, 0.05, yaw, TIMBER, 2)
        if (side === 1) {
          b.box(...P(wx, wy - 0.76, zf + 0.2), 1.1, 0.26, 0.3, yaw, WOOD, 2)
          b.box(...P(wx, wy - 0.58, zf + 0.2), 1.0, 0.14, 0.24, yaw, FLOWER, 6)
        }
      }
    }
  }
  // side windows
  for (const sx of [-1, 1]) b.box(...P(sx * (hx + 0.03), y0 + (two ? 4.3 : 1.55), 0), 0.06, 0.9, 0.8, yaw, GLASS, 4, 1)
  // balcony (large home)
  if (two) {
    b.box(...P(0, y0 + 3.05, hz + 0.75), hx * 1.3, 0.16, 1.4, yaw, WOOD, 2)
    for (let k = -3; k <= 3; k++) b.box(...P((k / 3) * hx * 0.62, y0 + 3.55, hz + 1.4), 0.08, 0.9, 0.08, yaw, TIMBER, 2)
    b.box(...P(0, y0 + 4.02, hz + 1.4), hx * 1.3, 0.1, 0.12, yaw, TIMBER, 2)
    for (const s of [-1, 1]) b.box(...P(s * hx * 0.62, y0 + 2.5, hz + 1.4), 0.16, 1.2, 0.16, yaw, TIMBER, 2, 0, 0.5 * s)
  }
  // roof: two thick slabs with deep eaves, ridge cap, gables (asymmetric on the woodland cottage)
  const pitch = c.kind === 1 ? 0.78 : 0.7
  const eave = 0.75
  const yT = y0 + wallH
  const rise = hz * Math.tan(pitch)
  for (const s of [-1, 1]) {
    const reach = c.kind === 1 && s === -1 ? 1.25 : 1
    const run = hz * reach + eave
    const L = run / Math.cos(pitch)
    const cz = s * (run / 2 - eave * 0.0) * 1
    const cy = yT + rise - (run / 2) * Math.tan(pitch) + 0.12
    b.box(...P(0, cy, cz * 1), hx * 2 + eave * 2, 0.26, L, yaw, c.kind === 1 ? SHINGLE : SLATE, 3, 0, -s * pitch)
  }
  b.box(...P(0, yT + rise + 0.22, 0), hx * 2 + eave * 2 + 0.1, 0.2, 0.34, yaw, TIMBER, 2)
  for (const s of [-1, 1]) b.gable(...P(s * (hx - 0.05), yT, 0), hz * 2, rise, 0.16, yaw + Math.PI / 2, stoneWalls ? STONE : two ? WOOD : PLASTER, stoneWalls ? 0 : 1)
  // dormer (stone cottage)
  if (c.kind === 2) {
    b.box(...P(0, yT + rise * 0.45, hz * 0.55), 1.4, 1.1, 1.2, yaw, PLASTER, 1)
    b.box(...P(0, yT + rise * 0.45, hz * 0.55 + 0.61), 0.7, 0.6, 0.05, yaw, GLASS, 4, 1)
    b.box(...P(0, yT + rise * 0.45 + 0.7, hz * 0.55), 1.7, 0.14, 1.5, yaw, SLATE, 3, 0, 0.25)
  }
  // chimney (irregular stone stack)
  const chx = c.kind === 1 ? hx * 0.85 : -hx * 0.55
  b.box(...P(chx, yT + rise * 0.6, -hz * 0.35), 0.9, rise * 1.2 + 1.4, 0.8, yaw, STONE, 0)
  b.box(...P(chx + 0.05, yT + rise * 1.2 + 0.78, -hz * 0.35), 1.05, 0.18, 0.95, yaw + 0.08, STONE, 0)
  // attached shed + firewood (stone cottage), firewood under the eaves elsewhere
  if (c.kind === 2) {
    b.box(...P(hx + 1.3, y0 + 1.0, -0.4), 2.4, 2.0, 2.6, yaw, WOOD, 2)
    b.box(...P(hx + 1.45, y0 + 2.15, -0.4), 2.9, 0.14, 3.0, yaw, SHINGLE, 3, 0, 0, -0.22)
  }
  b.box(...P(-hx - 0.55, y0 + 0.55, 0.4), 0.8, 1.1, 2.2, yaw, [0.42, 0.3, 0.19], 2)
  for (let k = 0; k < 4; k++) b.box(...P(-hx - 0.96, y0 + 0.15 + k * 0.26, 0.4), 0.02, 0.2, 2.1, yaw, [0.62, 0.48, 0.32], 2)
  // shrubs by the walls
  for (let k = 0; k < 4; k++) {
    const r = hashToUnit(hash2(k + 17, Math.floor(c.x)))
    b.box(...P(-hx + r * hx * 2, y0 + 0.2, hz + 0.9), 0.9, 0.7, 0.7, yaw + r * 2, LEAF, 6)
  }
}

function buildVillage(b: Builder) {
  for (const c of COTTAGES) buildCottage(b, c)
  // the well: stone ring, posts, little roof
  const wy = terrainHeight(WELL.x, WELL.z)
  b.cyl(WELL.x, wy + 0.45, WELL.z, 1.05, 1.0, 0.9, 10, STONE, 0)
  b.cyl(WELL.x, wy + 0.86, WELL.z, 0.82, 0.82, 0.06, 10, [0.05, 0.08, 0.1], 0)
  for (const s of [-1, 1]) b.box(WELL.x + s * 0.9, wy + 1.4, WELL.z, 0.14, 2.0, 0.14, 0, TIMBER, 2)
  b.box(WELL.x, wy + 2.45, WELL.z, 2.3, 0.1, 1.5, 0, SHINGLE, 3, 0, 0.35)
  // lantern posts along the trail through the village, fences, barrels
  const lamps: [number, number][] = [
    [878, -1468],
    [890, -1540],
    [845, -1612],
    [932, -1505],
  ]
  for (const [x, z] of lamps) {
    const y = terrainHeight(x, z)
    b.box(x, y + 1.3, z, 0.14, 2.6, 0.14, 0, TIMBER, 2)
    b.box(x + 0.25, y + 2.5, z, 0.55, 0.08, 0.08, 0, TIMBER, 2)
    b.box(x + 0.48, y + 2.25, z, 0.24, 0.34, 0.24, 0, [0.95, 0.75, 0.45], 5, 1)
  }
  for (let k = 0; k < 14; k++) {
    const a = -0.6 + k * 0.16
    const x = ELDERVALE.x + Math.cos(a) * 78
    const z = ELDERVALE.z + Math.sin(a) * 78
    const y = terrainHeight(x, z)
    b.box(x, y + 0.55, z, 0.12, 1.1, 0.12, 0, WOOD, 2)
    if (k < 13) {
      const x2 = ELDERVALE.x + Math.cos(a + 0.16) * 78
      const z2 = ELDERVALE.z + Math.sin(a + 0.16) * 78
      const y2 = terrainHeight(x2, z2)
      const yaw = -Math.atan2(z2 - z, x2 - x)
      const len = Math.hypot(x2 - x, z2 - z)
      for (const hy of [0.45, 0.9]) b.box((x + x2) / 2, (y + y2) / 2 + hy, (z + z2) / 2, len, 0.07, 0.06, yaw, WOOD, 2, 0, 0, Math.atan2(y2 - y, len))
    }
  }
  for (const [x, z] of [
    [884, -1481],
    [885.2, -1482.4],
    [950, -1551],
  ] as const) {
    const y = terrainHeight(x, z)
    b.cyl(x, y + 0.45, z, 0.32, 0.36, 0.9, 8, WOOD, 2)
  }
  // vegetable garden beds behind the large home
  for (let k = 0; k < 3; k++) {
    const x = 858 + k * 1.6
    const z = -1482
    const y = terrainHeight(x, z)
    b.box(x, y + 0.1, z, 1.1, 0.3, 4, 0.35, [0.2, 0.14, 0.09], 2)
    b.box(x, y + 0.35, z, 0.8, 0.25, 3.6, 0.35, LEAF, 6)
  }
}

/** the bridge: deck planks over two beams, posts and railings; returns the deck height */
function buildBridge(b: Builder): number {
  const { x, z, ax, az, len, half } = BRIDGE
  const y0 = terrainHeight(x + (ax * len) / 2, z + (az * len) / 2)
  const y1 = terrainHeight(x - (ax * len) / 2, z - (az * len) / 2)
  const deck = Math.max(y0, y1) + 0.25
  const yaw = -Math.atan2(az, ax)
  const n = Math.round(len / 0.5)
  for (let i = 0; i < n; i++) {
    const u = -len / 2 + (i + 0.5) * (len / n)
    const arch = 0.35 * (1 - (2 * u / len) ** 2)
    const j = hashToUnit(hash2(i, 5))
    b.box(x + ax * u, deck + arch, z + az * u, 0.44, 0.1, half * 2 + (j - 0.5) * 0.2, yaw, [WOOD[0] * (0.85 + 0.3 * j), WOOD[1] * (0.85 + 0.3 * j), WOOD[2] * (0.85 + 0.3 * j)], 2)
  }
  for (const s of [-1, 1]) {
    const ox = -az * s * (half - 0.1)
    const oz = ax * s * (half - 0.1)
    b.box(x + ox, deck - 0.2, z + oz, len, 0.3, 0.25, yaw, TIMBER, 2)
    const rx = -az * s * half
    const rz = ax * s * half
    b.box(x + rx, deck + 1.25, z + rz, len, 0.1, 0.1, yaw, WOOD, 2)
    for (let k = 0; k <= 6; k++) {
      const u = -len / 2 + (k / 6) * len
      const arch = 0.35 * (1 - (2 * u / len) ** 2)
      b.box(x + ax * u + rx, deck + arch + 0.6, z + az * u + rz, 0.14, 1.3, 0.14, yaw, TIMBER, 2)
    }
  }
  // supports down to the banks / the river bed
  for (const u of [-len / 2 + 1, -len / 6, len / 6, len / 2 - 1]) {
    const px = x + ax * u
    const pz = z + az * u
    const g = terrainHeight(px, pz)
    const h = deck - g + 0.6
    if (h > 0.4) b.box(px, g + h / 2 - 0.6, pz, 0.35, h, half * 2, yaw, TIMBER, 2)
  }
  return deck
}

const BUILD_HOOKS = {
  vertexPars: /* glsl */ `
    attribute vec2 aEv;
    varying vec2 vEv;
  `,
  vertexObject: /* glsl */ `
    vEv = aEv;
  `,
  fragmentPars: /* glsl */ `
    varying vec2 vEv;
  `,
  fragmentColor: /* glsl */ `
    {
      float hlWb = egWorldBlendAt(vEgWorldPos.xz);
      // subtle weathering: grime low on the walls, variation along the stones
      float hlN = egNoise(vEgWorldPos.xz * 1.7 + vec2(vEgWorldPos.y * 1.3, 0.0));
      diffuseColor.rgb *= 0.9 + 0.12 * hlN;
      // Inverted World: abandoned — tarnished timber, darkened stone and plaster
      if (hlWb > 0.0) diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.3, 0.28, 0.28), hlWb);
      // warm windows and lanterns at dusk and night, a faint crimson in the Inverted World
      if (vEv.x > 0.0) {
        vec3 hlGlow = mix(vec3(1.0, 0.66, 0.3) * (0.06 + 1.5 * uNight), vec3(0.55, 0.05, 0.04) * (0.2 + 0.5 * uNight), hlWb);
        totalEmissiveRadiance += hlGlow * (vEv.y > 4.5 ? 1.6 : 1.0);
      }
    }
  `,
}

const FALL_LIP = RIVER[RIVER_FALL_INDEX]!
const FALL_FOOT = RIVER[RIVER_FALL_INDEX + 1]!
const POOL_Y = riverBedAt(FALL_FOOT.x, FALL_FOOT.z) + RIVER_DEPTH
const FALL_L = Math.hypot(FALL_FOOT.x - FALL_LIP.x, FALL_FOOT.z - FALL_LIP.z)
const FALL_U = [(FALL_FOOT.x - FALL_LIP.x) / FALL_L, (FALL_FOOT.z - FALL_LIP.z) / FALL_L] as const
const WATER_HOOKS = {
  vertexPars: /* glsl */ `
    attribute vec2 aWUv;
    attribute vec4 aWa;
    varying vec2 vWUv;
    varying vec4 vWa;
  `,
  vertexObject: /* glsl */ `
    vWUv = aWUv;
    vWa = aWa;
    // far rivers only: the coarse far terrain mesh cannot resolve the channel (lake, falls: never)
    if (aWa.w < 0.5) transformed.y += 1.2 * smoothstep(260.0, 800.0, distance(transformed.xz, cameraPosition.xz));
    // the falls: gentle lateral sway growing toward the bottom, different per stream
    if (aWa.w > 0.5 && aWa.w < 1.5) {
      float sw = sin(uTime * 1.3 + aWa.x * 4.0 + aWa.z * 9.0) * 0.22 * aWa.x * aWa.x;
      transformed.xz += vec2(${(-FALL_U[1]).toFixed(4)}, ${FALL_U[0].toFixed(4)}) * sw;
    }
  `,
  fragmentPars: /* glsl */ `
    uniform sampler2D uWaterTex;
    uniform vec4 uFallHits[3];
    varying vec2 vWUv;
    varying vec4 vWa;
    vec2 wNrm = vec2(0.0);
    float wWbG = 0.0;
  `,
  fragmentColor: /* glsl */ `
    {
      vec3 wP = vEgWorldPos;
      vec3 wV = normalize(cameraPosition - wP);
      float wWb = egWorldBlendAt(wP.xz);
      wWbG = wWb;
      float wKind = vWa.w;
      if (wKind > 0.5 && wKind < 1.5) {
        // Veil Falls: streaks sampled in time of flight travel with the water (it visibly
        // accelerates, nothing stretches over time); ragged edges; thin strands break up
        float s = vWa.x;
        float ph = vWa.z;
        float q = vWUv.x;
        float tf = vWUv.y - uTime;
        float st = texture(uWaterTex, vec2(q * 0.55 + ph, tf * 0.33)).a;
        float st2 = texture(uWaterTex, vec2(q * 1.3 - ph * 2.0, tf * 0.9 + 0.5)).a;
        float eN = texture(uWaterTex, vec2(ph * 3.0 + q * 0.1, tf * 0.5 + 0.2)).b;
        float ex = abs(q - 0.5) * 2.0;
        float thin = 1.0 - smoothstep(0.2, 0.7, vWa.y);
        float edge = 0.62 + 0.38 * eN - (0.2 + 0.35 * s) * (1.0 - st) - thin * s * 0.55 * (1.0 - st2);
        if (ex > edge) discard;
        float aer = clamp(0.06 + 0.85 * s * s + 0.55 * (st * st2 - 0.3) + 0.3 * ex + 0.25 * thin, 0.0, 1.0);
        vec3 wc = mix(vec3(0.1, 0.38, 0.4), vec3(0.42, 0.72, 0.72), st);
        wc = mix(wc, vec3(0.94, 0.97, 0.97), smoothstep(0.3, 0.9, aer + 0.3 * (st2 - 0.5)));
        wc = mix(wc, mix(vec3(0.12, 0.01, 0.015), vec3(0.3, 0.045, 0.04), aer), wWb);
        diffuseColor.rgb = wc;
        float wa = mix(0.5, 0.93, aer) * (1.0 - 0.5 * smoothstep(0.55, 1.0, ex));
        // feathered into the pool: no hard line where the water meets the surface
        diffuseColor.a = wa * smoothstep(-0.4, 2.2, wP.y - ${POOL_Y.toFixed(2)});
        wNrm = vec2(0.0);
      } else {
        float depth = vWa.x;
        float sp = vWa.y * (0.35 + 0.65 * smoothstep(0.0, 0.6, depth));
        // dual-phase flow along the river (no stretching, no visible resets)
        float T = 1.7;
        float p0 = fract(uTime / T);
        float p1 = fract(uTime / T + 0.5);
        float k0 = 1.0 - abs(1.0 - 2.0 * p0);
        vec2 m = vWUv;
        vec2 o0 = vec2(0.0, -sp * p0 * T);
        vec2 o1 = vec2(0.31, -sp * p1 * T + 0.23);
        vec4 tA = texture(uWaterTex, (m + o0) * 0.09) * k0 + texture(uWaterTex, (m + o1) * 0.09 + 0.5) * (1.0 - k0);
        vec4 tB = texture(uWaterTex, (m + o0 * 1.5) * 0.31 + vec2(0.13, 0.7)) * k0 + texture(uWaterTex, (m + o1 * 1.5) * 0.31 + vec2(0.61, 0.29)) * (1.0 - k0);
        if (wKind > 1.5) {
          // the tarn: slow wind ripples only
          tA = texture(uWaterTex, m * 0.06 + vec2(uTime * 0.004, uTime * 0.003));
          tB = texture(uWaterTex, m * 0.2 + vec2(-uTime * 0.007, uTime * 0.005));
        }
        float fN = tA.b * 0.55 + tB.b * 0.45;
        // the impact zone under each stream: dense churning foam, broken expanding ripples
        float imp = 0.0;
        float rip = 0.0;
        for (int i = 0; i < 3; i++) {
          vec4 hh = uFallHits[i];
          float d = distance(wP.xz, hh.xy) + (fN - 0.5) * 2.2;
          imp = max(imp, 1.0 - smoothstep(hh.z * 0.5, hh.z * 2.4 + 1.5, d));
          float rp = fract(d * 0.16 - uTime * 0.5 + float(i) * 0.37);
          float ring = smoothstep(0.0, 0.07, rp) * (1.0 - smoothstep(0.07, 0.2, rp));
          rip = max(rip, ring * (1.0 - smoothstep(hh.z * 1.5, hh.z * 6.0 + 6.0, d)) * (0.35 + 0.65 * fN));
        }
        wNrm = ((tA.rg - 0.5) * 0.55 + (tB.rg - 0.5) * 0.35) * (1.0 + 2.5 * imp);
        // colour by depth: pale aqua shallows, turquoise, teal deeps (darker tarn centre)
        vec3 wc = mix(vec3(0.36, 0.66, 0.6), vec3(0.08, 0.36, 0.36), smoothstep(0.05, 0.9, depth));
        wc = mix(wc, vec3(0.025, 0.15, 0.18), smoothstep(1.0, 3.5, depth) * (wKind > 1.5 ? 1.0 : 0.6));
        wc = mix(wc, vec3(0.34, 0.72, 0.7), imp * 0.6);
        wc = mix(wc, wc * vec3(0.5, 0.65, 1.0), uNight * 0.5);
        // foam: broken shore lines, rapids, the lip, the pool outlet, the impact zone
        float fo = (1.0 - smoothstep(0.02, 0.3, depth)) * 0.55 + vWa.z;
        float foam = smoothstep(1.0 - 0.75 * fo, 1.08 - 0.55 * fo, fN);
        foam = max(foam, smoothstep(0.2, 0.75, imp + 0.4 * (fN - 0.5)));
        foam = max(foam, smoothstep(0.3, 0.7, rip) * 0.85);
        foam = clamp(foam, 0.0, 1.0);
        wc = mix(wc, vec3(0.9, 0.94, 0.94), foam * 0.88);
        // Inverted World: deep crimson, black pools, muted dark-scarlet foam
        wc = mix(wc, mix(mix(vec3(0.16, 0.015, 0.02), vec3(0.02, 0.004, 0.006), smoothstep(0.4, 2.5, depth)), vec3(0.3, 0.06, 0.05), foam), wWb);
        // Fresnel sky reflection (existing sky gradient), restrained; much less when inverted
        vec3 wN = normalize(vec3(-wNrm.x * 0.4, 1.0, -wNrm.y * 0.4));
        float fr = 0.02 + 0.98 * pow(1.0 - clamp(dot(wN, wV), 0.0, 1.0), 5.0);
        vec3 wR = reflect(-wV, wN);
        wR.y = abs(wR.y);
        totalEmissiveRadiance += egSkyGradient(wR) * fr * (1.0 - foam) * 0.8 * (1.0 - 0.85 * wWb);
        diffuseColor.rgb = wc * (1.0 - fr * (1.0 - foam));
        diffuseColor.a = mix(mix(0.5, 0.93, smoothstep(0.05, 1.3, depth)), 0.96, foam);
      }
    }
  `,
  fragmentNormal: /* glsl */ `
    if (vWa.w < 0.5 || vWa.w > 1.5) {
      vec3 wN2 = normalize(vec3(-wNrm.x, 1.0, -wNrm.y));
      normal = normalize(mix(normal, normalize((viewMatrix * vec4(wN2, 0.0)).xyz), 0.85));
    }
  `,
  fragmentRoughness: /* glsl */ `
    // matte foam and falls, and no metallic glare in the Inverted World
    roughnessFactor = mix(roughnessFactor, 0.55, wWbG);
    if (vWa.w > 0.5 && vWa.w < 1.5) roughnessFactor = max(roughnessFactor, 0.5);
  `,
}

const SPRAY_VERT = /* glsl */ `
  attribute vec4 aSeed;
  uniform float uPixel;
  uniform vec3 uFallDir;
  varying float vA;
  varying float vType;
  varying vec3 vWp;
  void main() {
    float type = aSeed.w;
    vec3 p = position;
    bool mist = type > 0.5 && type < 1.5;
    float life = mist ? 6.0 + 4.0 * aSeed.y : 1.1 + 0.9 * aSeed.x;
    float t = fract(uTime / life + aSeed.z);
    float tt = t * life;
    if (type < 0.5) {
      // droplets: thrown outward and up from the impact, then gravity
      float ang = aSeed.x * 6.2831853 + aSeed.y * 3.0;
      vec2 d = normalize(vec2(cos(ang), sin(ang)) + uFallDir.xz * 0.9);
      float sp = 1.5 + 4.5 * aSeed.y;
      p.xz += d * (0.8 + 2.5 * aSeed.z + sp * tt);
      p.y += 0.2 + (2.5 + 4.5 * fract(aSeed.x * 7.13)) * tt - 4.9 * tt * tt;
      vA = smoothstep(0.0, 0.08, t) * (1.0 - t) * step(position.y - 0.3, p.y);
    } else if (mist) {
      // mist: rises gently and drifts with the wind
      vec2 wnd = egWindVector(position.xz, aSeed.x);
      p.xz += (vec2(aSeed.x, aSeed.y) - 0.5) * 12.0 + uFallDir.xz * (3.0 + 1.2 * tt) + wnd * tt * 0.8;
      p.y += 0.8 + 1.3 * tt;
      vA = smoothstep(0.0, 0.3, t) * (1.0 - smoothstep(0.55, 1.0, t)) * 0.26;
    } else {
      // droplets leaving the lower cascade
      p.xz += uFallDir.xz * (0.4 + (1.0 + 2.0 * aSeed.y) * tt) + (aSeed.x - 0.5) * 1.5 * vec2(-uFallDir.z, uFallDir.x);
      p.y += 0.6 * aSeed.z * tt - 4.9 * tt * tt;
      vA = smoothstep(0.0, 0.1, t) * (1.0 - t) * 0.8;
    }
    vec4 mv = viewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float dist = max(-mv.z, 0.5);
    float size = mist ? 6.0 + 6.0 * aSeed.x : 0.25 + 0.35 * aSeed.y;
    gl_PointSize = clamp(size * uPixel / dist, 1.0, 256.0);
    vA *= 1.0 - smoothstep(140.0, 200.0, dist);
    vType = type;
    vWp = p;
  }
`
const SPRAY_FRAG = /* glsl */ `
  varying float vA;
  varying float vType;
  varying vec3 vWp;
  void main() {
    vec2 c = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(c, c);
    if (r2 > 1.0 || vA < 0.002) discard;
    bool mist = vType > 0.5 && vType < 1.5;
    float a = mist ? (1.0 - r2) * (1.0 - r2) * (0.65 + 0.35 * sin(c.x * 2.7 + c.y * 3.1 + vWp.x * 0.7 + uTime * 0.2)) : (1.0 - r2);
    // lit by the sky and the key light, brighter when looking toward it (forward scattering)
    vec3 vd = normalize(vWp - cameraPosition);
    float fw = pow(max(dot(vd, normalize(uKeyLightDirection)), 0.0), 6.0);
    vec3 col = vec3(0.92, 0.95, 0.96) * (uAmbientSky + uKeyLightColor * (0.35 + 1.2 * fw));
    col = mix(col, vec3(0.32, 0.05, 0.04) * (uAmbientSky + uKeyLightColor * 0.5), egWorldBlendAt(vWp.xz));
    gl_FragColor = vec4(egApplyFog(col, vWp), a * vA);
  }
`

/** waterfall spray (droplets, side droplets) and mist: one Points draw, animated in the shader */
function buildSpray(hits: Vector4[], side: number[]) {
  const N_DROP = 90
  const N_MIST = 10
  const nSide = Math.min(24, side.length / 3)
  const n = N_DROP + N_MIST + nSide
  const p = new Float32Array(n * 3)
  const sd = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) {
    const r = (k: number) => hashToUnit(hash2(i + 401, k))
    let type = 0
    let h = hits[i % 3 === 0 ? 1 : 0]!
    if (i >= N_DROP && i < N_DROP + N_MIST) type = 1
    if (i >= N_DROP + N_MIST) type = 2
    if (type === 2) {
      const j = (i - N_DROP - N_MIST) % (side.length / 3)
      p[i * 3] = side[j * 3]!
      p[i * 3 + 1] = side[j * 3 + 1]!
      p[i * 3 + 2] = side[j * 3 + 2]!
    } else {
      if (type === 1) h = hits[0]!
      p[i * 3] = h.x
      p[i * 3 + 1] = POOL_Y
      p[i * 3 + 2] = h.y
    }
    sd.set([r(1), r(2), r(3), type], i * 4)
  }
  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(p, 3))
  geo.setAttribute('aSeed', new Float32BufferAttribute(sd, 4))
  geo.boundingSphere = new Sphere(new Vector3(FALL_FOOT.x, POOL_Y + 15, FALL_FOOT.z), 60)
  const uniforms = withSharedUniforms({ uPixel: { value: 600 }, uFallDir: { value: new Vector3(FALL_U[0], 0, FALL_U[1]) } })
  const common = glslCommon({ terrain: false, lighting: false })
  const mat = new ShaderMaterial({
    name: 'veil-spray',
    uniforms,
    vertexShader: `${common}\n${SPRAY_VERT}`,
    fragmentShader: `${common}\n${SPRAY_FRAG}`,
    transparent: true,
    depthWrite: false,
  })
  const pts = new Points(geo, mat)
  pts.name = 'veil-spray'
  pts.renderOrder = 3
  return { pts, geo, mat, uniforms }
}

function buildHighlands() {
  const root = new Group()
  root.name = 'celestial-highlands'
  const b = new Builder()
  buildVillage(b)
  const deck = buildBridge(b)
  const geo = mergeGeometries(b.parts, false)
  for (const p of b.parts) p.dispose()
  const mat = createGardenMaterial({ name: 'eldervale', lighting: 'lambert', params: { vertexColors: true }, ...BUILD_HOOKS })
  const village = new Mesh(geo ?? new BufferGeometry(), mat.material)
  village.name = 'eldervale'
  village.customDepthMaterial = mat.depthMaterial
  village.castShadow = true
  village.receiveShadow = true
  root.add(village)
  // the water finds its banks on the bare terrain (the bridge deck is not a bank)
  const { geo: wgeo, hits, side } = buildWater()
  setBridgeDeck(deck)
  const wmat = createGardenMaterial({
    name: 'highland-water',
    lighting: 'standard',
    params: { color: 0xffffff, roughness: 0.12, metalness: 0, transparent: true, depthWrite: false, side: DoubleSide },
    uniforms: { uWaterTex: { value: waterDetailTexture() }, uFallHits: { value: hits } },
    ...WATER_HOOKS,
  })
  const water = new Mesh(wgeo, wmat.material)
  water.name = 'highland-water'
  water.renderOrder = 2
  root.add(water)
  const spray = buildSpray(hits, side)
  root.add(spray.pts)
  const dbs = new Vector2()
  return {
    root,
    frame(camera: Camera, gl: WebGLRenderer) {
      gl.getDrawingBufferSize(dbs)
      spray.uniforms.uPixel.value = camera.projectionMatrix.elements[5] * 0.5 * dbs.y
    },
    dispose() {
      spray.geo.dispose()
      spray.mat.dispose()
      geo?.dispose()
      wgeo.dispose()
      mat.dispose()
      wmat.dispose()
      setBridgeDeck(Number.NaN)
    },
  }
}



export default function Highlands() {
  const gl = useThree((s) => s.gl)
  const camera = useThree((s) => s.camera)
  const scene = useThree((s) => s.scene)
  const hl = useMemo(() => buildHighlands(), [])
  useEffect(() => {
    compileForComposer(gl, hl.root, camera, scene)
    return () => hl.dispose()
  }, [hl, gl, camera, scene])
  useFrame(() => hl.frame(camera, gl), FRAME_PRIORITY.effects)
  useSubsystemReady('highlands', true)
  return <primitive object={hl.root} />
}
