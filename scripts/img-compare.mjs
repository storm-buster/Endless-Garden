#!/usr/bin/env node
/**
 * Compares two screenshots (same size) region by region: mean absolute difference, share
 * of pixels differing by more than a threshold, and mean luma of each image.
 *
 *   node scripts/img-compare.mjs a.png b.png [--split 320,360] [--threshold 24]
 *
 * --split y0,y1 reports the sky (rows < y0) and the ground (rows >= y1) separately.
 * Animated content (wind, fireflies) always differs a little between captures; static
 * regions (sky, distant land) should match closely when nothing changed.
 */
import { decodePng } from './lib/png.mjs'

const [, , fileA, fileB, ...rest] = process.argv
if (!fileA || !fileB) {
  console.error('usage: node scripts/img-compare.mjs a.png b.png [--split 320,360] [--threshold 24]')
  process.exit(2)
}
const opt = {}
for (let i = 0; i < rest.length; i += 2) opt[rest[i].replace(/^--/, '')] = rest[i + 1]
const threshold = Number(opt.threshold ?? 24)
const A = decodePng(fileA)
const B = decodePng(fileB)
if (A.width !== B.width || A.height !== B.height) {
  console.error('size mismatch')
  process.exit(2)
}

function region(y0, y1) {
  let sum = 0
  let big = 0
  let n = 0
  let la = 0
  let lb = 0
  const ha = new Uint32Array(256)
  const hb = new Uint32Array(256)
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < A.width; x++) {
      const ia = (y * A.width + x) * A.channels
      const ib = (y * B.width + x) * B.channels
      let d = 0
      for (let c = 0; c < 3; c++) {
        const v = Math.abs(A.data[ia + c] - B.data[ib + c])
        sum += v
        if (v > d) d = v
      }
      const ya = A.data[ia] * 0.2126 + A.data[ia + 1] * 0.7152 + A.data[ia + 2] * 0.0722
      const yb = B.data[ib] * 0.2126 + B.data[ib + 1] * 0.7152 + B.data[ib + 2] * 0.0722
      la += ya
      lb += yb
      ha[Math.min(255, Math.round(ya))]++
      hb[Math.min(255, Math.round(yb))]++
      if (d > threshold) big++
      n++
    }
  }
  const pct = (h, p) => {
    let acc = 0
    for (let i = 0; i < 256; i++) {
      acc += h[i]
      if (acc >= n * p) return i
    }
    return 255
  }
  return `meanAbs ${(sum / (n * 3)).toFixed(2)}  >${threshold}: ${((100 * big) / n).toFixed(2)}%  luma ${(la / n).toFixed(1)} / ${(lb / n).toFixed(1)}  p50 ${pct(ha, 0.5)}/${pct(hb, 0.5)}  p90 ${pct(ha, 0.9)}/${pct(hb, 0.9)}`
}

if (opt.split) {
  const [s0, s1] = opt.split.split(',').map(Number)
  console.log(`sky    ${region(0, s0)}`)
  console.log(`ground ${region(s1, A.height)}`)
} else console.log(`all    ${region(0, A.height)}`)
