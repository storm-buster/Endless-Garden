import { BufferGeometry, Float32BufferAttribute, Vector4 } from 'three'
import { RIVER, RIVER_DEPTH, RIVER_FALL_INDEX, riverBedAt } from '../terrain/landscape'
import { terrainHeight } from '../terrain/heightField'

/**
 * The water (built once): river ribbon on the dense river path (edges where the terrain
 * actually rises, pulled back at drop-offs such as the falls lip), the tarn and the plunge
 * pool (shorelines found by marching the real terrain), and Veil Falls (ballistic streams
 * kept in front of the cliff). aWUv = metres across / along (falls: 0..1 across / time of
 * flight), aWa = (depth or fall progress, speed or stream half-width, foam or phase, kind:
 * 0 river / pool, 1 falls, 2 tarn).
 */
export interface WaterRow {
  x: number
  z: number
  y: number
  eL: number
  eR: number
  v: number
  seg: number
  tx: number
  tz: number
}

export function buildWater(): { geo: BufferGeometry; hits: Vector4[]; side: number[]; rows: WaterRow[]; poolR: number[]; pool: [number, number, number] } {
  const rows: WaterRow[] = []
  const discR: number[][] = []
  const pos: number[] = []
  const uvs: number[] = []
  const wa: number[] = []
  const idx: number[] = []
  const vert = (x: number, y: number, z: number, u: number, v: number, a: number, b: number, c: number, k: number) => {
    pos.push(x, y, z)
    uvs.push(u, v)
    wa.push(a, b, c, k)
    return pos.length / 3 - 1
  }
  const L = RIVER[RIVER_FALL_INDEX]!
  const F = RIVER[RIVER_FALL_INDEX + 1]!
  const yTop = riverBedAt(L.x, L.z) + RIVER_DEPTH
  const yBot = riverBedAt(F.x, F.z) + RIVER_DEPTH
  const POOL_R = F.w * 0.92
  // the shore on one side: where the terrain rises 0.3 m above the surface; at a drop-off
  // the water stops short of the edge instead of hanging over it
  const bank = (x: number, z: number, dx: number, dz: number, y: number, wmax: number, lip = false) => {
    for (let k = 0.5; k < wmax; k += 0.6) {
      const g = terrainHeight(x + dx * k, z + dz * k)
      if (g > y + 0.3) return Math.max(0.5, k)
      // a real drop-off (the falls edge) lies well below the channel bed; the submerged bed
      // itself (RIVER_DEPTH below the surface) must never count as one
      if (lip && g < y - RIVER_DEPTH - 1.0) return Math.max(0.5, k - 0.9)
    }
    return wmax
  }
  const disc = (cx: number, cz: number, y: number, rmax: number, speed: number, foam: number, kind: number, n: number) => {
    const c0 = vert(cx, y, cz, 0, 0, Math.max(0, y - terrainHeight(cx, cz)), speed, foam, kind)
    const mid: number[] = []
    const radii: number[] = []
    discR.push(radii)
    const ring: number[] = []
    for (let k = 0; k < n; k++) {
      const an = (k / n) * Math.PI * 2
      const dx = Math.cos(an)
      const dz = Math.sin(an)
      const r = bank(cx, cz, dx, dz, y, rmax)
      radii.push(r)
      const mx = cx + dx * r * 0.55
      const mz = cz + dz * r * 0.55
      mid.push(vert(mx, y, mz, mx - cx, mz - cz, Math.max(0, y - terrainHeight(mx, mz)), speed, foam, kind))
      ring.push(vert(cx + dx * r, y - 0.05, cz + dz * r, dx * r, dz * r, 0, speed, foam, kind))
    }
    for (let k = 0; k < n; k++) {
      const k1 = (k + 1) % n
      idx.push(c0, mid[k]!, mid[k1]!, mid[k]!, ring[k]!, mid[k1]!, mid[k1]!, ring[k]!, ring[k1]!)
    }
  }
  // river ribbon (the falls segment itself is left to the streams)
  let v = 0
  let prev: number[] | null = null
  for (let i = 0; i < RIVER.length - 1; i++) {
    const a = RIVER[i]!
    const b = RIVER[i + 1]!
    const l = Math.hypot(b.x - a.x, b.z - a.z)
    if (i === RIVER_FALL_INDEX) {
      prev = null
      v += 60
      continue
    }
    const tx = (b.x - a.x) / l
    const tz = (b.z - a.z) / l
    const slope = Math.max(0, a.bed - b.bed) / l
    const steps = Math.max(2, Math.ceil(l / 2.5))
    let t0 = i === 0 ? Math.min(0.9, (a.w * 0.84) / l) : 0
    if (i === RIVER_FALL_INDEX + 1) t0 = Math.min(0.9, (POOL_R * 0.8) / l)
    for (let k = 0; k <= steps; k++) {
      if (k === 0 && prev) continue
      const t = t0 + (1 - t0) * (k / steps)
      const x = a.x + (b.x - a.x) * t
      const z = a.z + (b.z - a.z) * t
      const w = a.w + (b.w - a.w) * t
      const y = riverBedAt(x, z) + RIVER_DEPTH
      const dLip = Math.hypot(x - L.x, z - L.z)
      const wmax = dLip < 6 ? w * 0.86 : w * 1.15
      const eL = bank(x, z, tz, -tx, y, wmax, dLip < 6)
      const eR = bank(x, z, -tz, tx, y, wmax, dLip < 6)
      rows.push({ x, z, y, eL, eR, v, seg: i, tx, tz })
      const speed = (0.9 + 9 * slope) * Math.sqrt(8 / Math.max(4, w)) * (w > 14 ? 0.5 : 1) * (dLip < 10 ? 1.8 : 1)
      const dF = Math.hypot(x - F.x, z - F.z)
      const foam =
        Math.min(1, slope * 7) * 0.8 + (dLip < 8 && i === RIVER_FALL_INDEX - 1 ? 0.7 * (1 - dLip / 8) : 0) + (dF < 34 ? 0.45 * (1 - dF / 34) : 0)
      const row: number[] = []
      for (const s of [-1, -0.5, 0, 0.5, 1]) {
        const off = s < 0 ? s * eL : s * eR
        const px = x + tz * -off
        const pz = z - tx * -off
        const depth = Math.max(0, y - terrainHeight(px, pz))
        row.push(vert(px, y - (Math.abs(s) === 1 ? 0.05 : 0), pz, off, v, depth, speed, foam, 0))
      }
      if (prev) for (let c = 0; c < 4; c++) idx.push(prev[c]!, row[c]!, prev[c + 1]!, prev[c + 1]!, row[c]!, row[c + 1]!)
      prev = row
      v += (l * (1 - t0)) / steps
    }
  }
  // the Skyglass tarn (still) and the plunge pool under the falls (level, churned by the shader)
  const S = RIVER[0]!
  disc(S.x, S.z, riverBedAt(S.x, S.z) + RIVER_DEPTH, S.w * 1.6, 0.04, 0, 2, 56)
  disc(F.x, F.z, yBot, POOL_R, 0.45, 0.2, 0, 40)
  // Veil Falls: a dominant cascade, secondary streams that drift, taper and merge, thin
  // strands that break up; ballistic paths (horizontal start, accelerating fall)
  const fl = Math.hypot(F.x - L.x, F.z - L.z)
  const ux = (F.x - L.x) / fl
  const uz = (F.z - L.z) / fl
  const lipW = L.w * 0.86
  const hits: Vector4[] = []
  const side: number[] = []
  const STREAMS: readonly (readonly [number, number, number, number, number, number, number, number])[] = [
    // lateral (x lip half-width), half-width, spread, outward speed, drift (m), start drop (m), phase, vertices across
    [-0.12, 3.1, 1.3, 3.9, 0.5, 0.0, 0.0, 5],
    [-0.7, 1.2, 0.8, 3.4, 1.7, 0.5, 0.37, 3],
    [0.56, 1.5, 1.05, 4.3, -0.9, 0.2, 0.61, 3],
    [0.24, 0.34, 0.55, 3.7, -0.6, 1.3, 0.19, 3],
    [-0.43, 0.27, 0.5, 3.3, 0.8, 2.1, 0.83, 3],
    [0.87, 0.3, 0.6, 4.6, 0.3, 0.9, 0.47, 3],
  ]
  for (const [o, hw, spread, v0, drift, drop0, ph, nx] of STREAMS) {
    const H = yTop - drop0 - yBot + 0.6
    const T = Math.sqrt((2 * H) / 9.81)
    const rows = 34
    let last: number[] | null = null
    let push = 0
    let ex = F.x
    let ez = F.z
    for (let r = 0; r <= rows; r++) {
      const s = r / rows
      const tau = s * T
      const y = yTop - drop0 + 0.05 - 0.5 * 9.81 * tau * tau
      let fwd = 0.3 + v0 * tau + push
      const lat = o * lipW + drift * s * s + 0.3 * Math.sin(s * 5 + ph * 11) * s
      for (let g = 0; g < 25 && terrainHeight(L.x + ux * fwd - uz * lat, L.z + uz * fwd + ux * lat) > y - 0.4; g++) {
        fwd += 0.35
        push += 0.35
      }
      const cx = L.x + ux * fwd - uz * lat
      const cz = L.z + uz * fwd + ux * lat
      const w = hw * (1 + (spread - 1) * Math.pow(s, 1.3)) * (1 + 0.15 * Math.sin(s * 7 + ph * 20))
      const row: number[] = []
      for (let c = 0; c < nx; c++) {
        const q = c / (nx - 1)
        const a = (q - 0.5) * 2
        const bul = 0.22 * w * (1 - a * a)
        row.push(vert(cx - uz * a * w + ux * bul, y, cz + ux * a * w + uz * bul, q, tau, s, hw, ph, 1))
      }
      if (last) for (let c = 0; c < nx - 1; c++) idx.push(last[c]!, row[c]!, last[c + 1]!, last[c + 1]!, row[c]!, row[c + 1]!)
      last = row
      ex = cx
      ez = cz
      if (hw > 3 && s > 0.55) side.push(cx, y, cz)
    }
    if (hw > 1) hits.push(new Vector4(ex, ez, hw * spread, 0))
  }
  while (hits.length < 3) hits.push(new Vector4(F.x, F.z, 2, 0))
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(pos, 3))
  g.setAttribute('aWUv', new Float32BufferAttribute(uvs, 2))
  g.setAttribute('aWa', new Float32BufferAttribute(wa, 4))
  g.setIndex(idx)
  g.computeVertexNormals()
  return { geo: g, hits, side, rows, poolR: discR[1] ?? [], pool: [F.x, yBot, F.z] }
}
