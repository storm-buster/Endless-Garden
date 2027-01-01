import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RGBAFormat,
  RepeatWrapping,
  SRGBColorSpace,
  TextureLoader,
  UnsignedByteType,
  type Texture,
} from 'three'
import { hash2, hashToUnit } from '../terrain/noise'

/**
 * Phase 7B: the downloaded CC0 Poly Haven maps (public/assets/environment/textures), loaded
 * once and shared. Colour maps are sRGB; tiled, mipmapped, anisotropic.
 */
const envCache = new Map<string, Texture>()
const loader = new TextureLoader()
export function envTexture(path: string, srgb = true): Texture {
  let t = envCache.get(path)
  if (!t) {
    t = loader.load(`/assets/environment/textures/${path}`)
    t.wrapS = RepeatWrapping
    t.wrapT = RepeatWrapping
    t.anisotropy = 4
    if (srgb) t.colorSpace = SRGBColorSpace
    envCache.set(path, t)
  }
  return t
}

/**
 * A small tileable, mipmapped detail texture generated once in memory (no noise per pixel,
 * stable under camera motion):
 *   r  fine soil / mineral grain      g  pebbles and gravel
 *   b  cracks (1 on a crack)          a  medium blotches (moss, weathering)
 */
let tex: DataTexture | null = null

function lattice(i: number, j: number, p: number, salt: number): number {
  const a = ((i % p) + p) % p
  const b = ((j % p) + p) % p
  return hashToUnit(hash2(a + salt * 1013, b + salt * 7919))
}

function vnoise(x: number, y: number, p: number, salt: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  let fx = x - ix
  let fy = y - iy
  fx = fx * fx * (3 - 2 * fx)
  fy = fy * fy * (3 - 2 * fy)
  const a = lattice(ix, iy, p, salt)
  const b = lattice(ix + 1, iy, p, salt)
  const c = lattice(ix, iy + 1, p, salt)
  const d = lattice(ix + 1, iy + 1, p, salt)
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy
}

const sm = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export function groundDetailTexture(): DataTexture {
  if (tex) return tex
  const N = 256
  const data = new Uint8Array(N * N * 4)
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N
      const v = y / N
      const grain = 0.55 * vnoise(u * 64, v * 64, 64, 1) + 0.3 * vnoise(u * 32, v * 32, 32, 2) + 0.15 * vnoise(u * 128, v * 128, 128, 3)
      const peb = 0.7 * sm(0.55, 0.8, vnoise(u * 24, v * 24, 24, 4)) + 0.3 * vnoise(u * 48, v * 48, 48, 5)
      const cr = vnoise(u * 8, v * 8, 8, 6) * 0.7 + vnoise(u * 16, v * 16, 16, 7) * 0.3
      const crack = 1 - sm(0.0, 0.05, Math.abs(cr - 0.5))
      const blot = 0.6 * vnoise(u * 4, v * 4, 4, 8) + 0.4 * vnoise(u * 8, v * 8, 8, 9)
      const k = (y * N + x) * 4
      data[k] = Math.round(grain * 255)
      data[k + 1] = Math.round(peb * 255)
      data[k + 2] = Math.round(crack * 255)
      data[k + 3] = Math.round(blot * 255)
    }
  }
  tex = new DataTexture(data, N, N, RGBAFormat, UnsignedByteType)
  tex.wrapS = RepeatWrapping
  tex.wrapT = RepeatWrapping
  tex.generateMipmaps = true
  tex.minFilter = LinearMipmapLinearFilter
  tex.magFilter = LinearFilter
  tex.anisotropy = 4
  tex.needsUpdate = true
  return tex
}

/**
 * Tileable water detail (generated once, mipmapped, linear data):
 *   r, g  ripple normal (x, z) · b foam / whitewater mask · a vertically stretched streaks
 */
let wtex: DataTexture | null = null
export function waterDetailTexture(): DataTexture {
  if (wtex) return wtex
  const N = 256
  const h = new Float32Array(N * N)
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const u = x / N
      const v = y / N
      h[y * N + x] = 0.55 * vnoise(u * 8, v * 8, 8, 21) + 0.3 * vnoise(u * 16, v * 16, 16, 22) + 0.15 * vnoise(u * 32, v * 32, 32, 23)
    }
  const data = new Uint8Array(N * N * 4)
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const u = x / N
      const v = y / N
      const gx = h[y * N + ((x + 1) % N)]! - h[y * N + ((x + N - 1) % N)]!
      const gz = h[((y + 1) % N) * N + x]! - h[((y + N - 1) % N) * N + x]!
      const foam = sm(0.5, 0.78, 0.6 * vnoise(u * 12, v * 12, 12, 24) + 0.4 * vnoise(u * 28, v * 28, 28, 25))
      let st = 0
      for (let k = 0; k < 3; k++) st += vnoise(u * (8 << k), v * (8 << k), 8 << k, 30 + k) / (1 + k)
      const k = (y * N + x) * 4
      data[k] = Math.round(Math.min(1, Math.max(0, 0.5 + gx * 6)) * 255)
      data[k + 1] = Math.round(Math.min(1, Math.max(0, 0.5 + gz * 6)) * 255)
      data[k + 2] = Math.round(foam * 255)
      data[k + 3] = Math.round(Math.min(1, st / 1.83) * 255)
    }
  wtex = new DataTexture(data, N, N, RGBAFormat, UnsignedByteType)
  wtex.wrapS = RepeatWrapping
  wtex.wrapT = RepeatWrapping
  wtex.generateMipmaps = true
  wtex.minFilter = LinearMipmapLinearFilter
  wtex.magFilter = LinearFilter
  wtex.needsUpdate = true
  return wtex
}