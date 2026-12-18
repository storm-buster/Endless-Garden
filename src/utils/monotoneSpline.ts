/**
 * Multi-channel monotone cubic Hermite interpolation (Fritsch–Carlson) over
 * non-uniform knots. C1-continuous, never overshoots between keys — ideal for
 * colour and lighting timelines where overshoot would produce visible flashes.
 */
export class MonotoneTrack {
  readonly knots: Float64Array
  readonly values: Float64Array // [knot][channel]
  readonly tangents: Float64Array
  readonly channels: number

  constructor(knots: number[], rows: number[][]) {
    if (knots.length !== rows.length || knots.length < 2) throw new Error('MonotoneTrack: bad input')
    const n = knots.length
    const c = rows[0].length
    this.channels = c
    this.knots = Float64Array.from(knots)
    this.values = new Float64Array(n * c)
    this.tangents = new Float64Array(n * c)
    for (let i = 0; i < n; i++) {
      if (rows[i].length !== c) throw new Error('MonotoneTrack: ragged rows')
      if (i > 0 && knots[i] <= knots[i - 1]) throw new Error('MonotoneTrack: knots must increase')
      for (let k = 0; k < c; k++) this.values[i * c + k] = rows[i][k]
    }
    const secant = new Float64Array(n - 1)
    for (let k = 0; k < c; k++) {
      for (let i = 0; i < n - 1; i++) {
        secant[i] = (this.values[(i + 1) * c + k] - this.values[i * c + k]) / (knots[i + 1] - knots[i])
      }
      for (let i = 0; i < n; i++) {
        let m: number
        if (i === 0) m = secant[0]
        else if (i === n - 1) m = secant[n - 2]
        else if (secant[i - 1] * secant[i] <= 0) m = 0
        else m = (secant[i - 1] + secant[i]) / 2
        this.tangents[i * c + k] = m
      }
      // Fritsch–Carlson limiter
      for (let i = 0; i < n - 1; i++) {
        const d = secant[i]
        if (d === 0) {
          this.tangents[i * c + k] = 0
          this.tangents[(i + 1) * c + k] = 0
          continue
        }
        const a = this.tangents[i * c + k] / d
        const b = this.tangents[(i + 1) * c + k] / d
        const s = a * a + b * b
        if (s > 9) {
          const t = 3 / Math.sqrt(s)
          this.tangents[i * c + k] = t * a * d
          this.tangents[(i + 1) * c + k] = t * b * d
        }
      }
    }
  }

  /** Evaluates all channels at x (clamped to the knot range) into `out`. */
  evaluate(x: number, out: Float64Array | Float32Array | number[]): void {
    const kn = this.knots
    const n = kn.length
    const c = this.channels
    if (x <= kn[0]) x = kn[0]
    if (x >= kn[n - 1]) x = kn[n - 1]
    let i = 0
    // knot lists are short (< 32), linear scan is fastest
    while (i < n - 2 && x > kn[i + 1]) i++
    const h = kn[i + 1] - kn[i]
    const t = (x - kn[i]) / h
    const t2 = t * t
    const t3 = t2 * t
    const h00 = 2 * t3 - 3 * t2 + 1
    const h10 = t3 - 2 * t2 + t
    const h01 = -2 * t3 + 3 * t2
    const h11 = t3 - t2
    const v = this.values
    const m = this.tangents
    for (let k = 0; k < c; k++) {
      out[k] =
        h00 * v[i * c + k] + h10 * h * m[i * c + k] + h01 * v[(i + 1) * c + k] + h11 * h * m[(i + 1) * c + k]
    }
  }
}
