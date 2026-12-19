import { normalize, type Rng } from '../dsp'

/** Renderers are generators that yield every few thousand samples, so a lazy build can be
 * spread over many update() calls (no main-thread chunk above a few ms). */
export type Gen<T> = Generator<void, T, void>

/** Runs a renderer generator to completion (synchronous use, tests). */
export function drain<T>(g: Gen<T>): T {
  let r = g.next()
  while (!r.done) r = g.next()
  return r.value
}

const CHUNK = 4095

/**
 * Offline renderers of the Inverted World score (pure, unit-tested). Every buffer is
 * rendered once, lazily, at a reduced sample rate where the content allows it (the
 * AudioBufferSourceNode resamples), and every one-shot starts and ends at exactly 0.
 * Partials use recursive (rotation) oscillators: no Math.sin per sample.
 */

/** Raised-cosine fades at both ends: the first and the last sample become exactly 0. */
export function fadeEdges(buf: Float32Array, sr: number, fadeIn: number, fadeOut: number): Float32Array {
  const n = buf.length
  const a = Math.min(n >> 1, Math.max(1, Math.floor(fadeIn * sr)))
  const b = Math.min(n >> 1, Math.max(1, Math.floor(fadeOut * sr)))
  for (let i = 0; i < a; i++) buf[i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / a)
  for (let i = 0; i < b; i++) buf[n - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / b)
  return buf
}

/** Adds an exponentially decaying sine partial with a raised-cosine attack. */
export function addPartial(out: Float32Array, sr: number, freq: number, amp: number, decay: number, attack: number, start = 0, phase = 0): void {
  drain(partial(out, sr, freq, amp, decay, attack, start, phase))
}

export function* partial(out: Float32Array, sr: number, freq: number, amp: number, decay: number, attack: number, start = 0, phase = 0): Gen<void> {
  if (freq <= 0 || freq >= sr * 0.45 || amp === 0) return
  const w = (2 * Math.PI * freq) / sr
  const c = Math.cos(w)
  const s = Math.sin(w)
  let x = Math.cos(phase)
  let y = Math.sin(phase)
  const k = decay > 0 ? Math.exp(-1 / (decay * sr)) : 1
  const atk = Math.max(1, Math.floor(attack * sr))
  const floor = Math.abs(amp) * 2e-4
  let env = amp
  for (let i = Math.max(0, start); i < out.length; i++) {
    const n = i - start
    const a = n < atk ? 0.5 - 0.5 * Math.cos((Math.PI * n) / atk) : 1
    out[i] += env * a * y
    const nx = x * c - y * s
    y = x * s + y * c
    x = nx
    env *= k
    if (n > atk && Math.abs(env) < floor) break
    if ((n & CHUNK) === CHUNK) yield
  }
}

/** Reversed copy (the decay becomes a swell that ends on the attack), soft edges. */
export function reversed(src: Float32Array, sr: number, endFade = 0.012): Float32Array {
  const n = src.length
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = src[n - 1 - i]
  return fadeEdges(out, sr, 0.25, endFade)
}

/** Direct-form biquad (RBJ), coefficients settable per sample block. */
class Biquad {
  private b0 = 0
  private b1 = 0
  private b2 = 0
  private a1 = 0
  private a2 = 0
  private x1 = 0
  private x2 = 0
  private y1 = 0
  private y2 = 0

  bandpass(freq: number, q: number, sr: number): this {
    const w = (2 * Math.PI * Math.min(freq, sr * 0.45)) / sr
    const alpha = Math.sin(w) / (2 * q)
    const a0 = 1 + alpha
    this.b0 = alpha / a0
    this.b1 = 0
    this.b2 = -alpha / a0
    this.a1 = (-2 * Math.cos(w)) / a0
    this.a2 = (1 - alpha) / a0
    return this
  }

  lowpass(freq: number, q: number, sr: number): this {
    const w = (2 * Math.PI * Math.min(freq, sr * 0.45)) / sr
    const alpha = Math.sin(w) / (2 * q)
    const cw = Math.cos(w)
    const a0 = 1 + alpha
    this.b0 = (1 - cw) / 2 / a0
    this.b1 = (1 - cw) / a0
    this.b2 = (1 - cw) / 2 / a0
    this.a1 = (-2 * cw) / a0
    this.a2 = (1 - alpha) / a0
    return this
  }

  highpass(freq: number, q: number, sr: number): this {
    const w = (2 * Math.PI * Math.min(freq, sr * 0.45)) / sr
    const alpha = Math.sin(w) / (2 * q)
    const cw = Math.cos(w)
    const a0 = 1 + alpha
    this.b0 = (1 + cw) / 2 / a0
    this.b1 = -(1 + cw) / a0
    this.b2 = (1 + cw) / 2 / a0
    this.a1 = (-2 * cw) / a0
    this.a2 = (1 - alpha) / a0
    return this
  }

  process(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2
    this.x2 = this.x1
    this.x1 = x
    this.y2 = this.y1
    this.y1 = y
    return y
  }
}

function peakNormalize(buf: Float32Array, target: number): Float32Array {
  for (let i = 0; i < buf.length; i++) if (!Number.isFinite(buf[i])) buf[i] = 0
  return normalize(buf, target)
}

// ---------------------------------------------------------------- tonal sources

/** Music-box tine (reference pitch f0): cantilever partials, 4 ms soft pluck, long ring. */
export const renderMusicBox = (sr: number, f0: number, seconds = 3.2): Float32Array => drain(musicBoxGen(sr, f0, seconds))
export function* musicBoxGen(sr: number, f0: number, seconds = 3.2): Gen<Float32Array> {
  const out = new Float32Array(Math.floor(sr * seconds))
  const partials: [number, number, number][] = [
    [1, 1, 2.6],
    [1.0042, 0.16, 2.1], // a second, slightly bent tine: slow beating
    [2, 0.05, 0.9],
    [5.404, 0.2, 0.5],
    [8.93, 0.05, 0.28],
    [13.34, 0.03, 0.16],
  ]
  for (const [r, a, d] of partials) yield* partial(out, sr, f0 * r, a, d, 0.004)
  fadeEdges(out, sr, 0.001, 0.12)
  return peakNormalize(out, 0.9)
}

/** Piano-like hammered string (two strings per partial, slight inharmonicity). */
export const renderPiano = (sr: number, f0: number, seconds = 3.4): Float32Array => drain(pianoGen(sr, f0, seconds))
export function* pianoGen(sr: number, f0: number, seconds = 3.4): Gen<Float32Array> {
  const out = new Float32Array(Math.floor(sr * seconds))
  const B = 0.00038
  for (let n = 1; n <= 8; n++) {
    const f = n * f0 * Math.sqrt(1 + B * n * n)
    const amp = Math.pow(n, -1.15) * (0.35 + 0.65 * Math.abs(Math.sin(Math.PI * n * 0.13)))
    const decay = 3.6 / (1 + 0.45 * (n - 1))
    yield* partial(out, sr, f, amp * 0.55, decay, 0.005)
    yield* partial(out, sr, f * (n % 2 ? 1.0007 : 0.99935), amp * 0.45, decay * 0.8, 0.005, 0, 1.1)
  }
  fadeEdges(out, sr, 0.001, 0.35)
  return peakNormalize(out, 0.9)
}

/** Distant bell / iron gate: inharmonic bell partials, each split into a slowly beating pair. */
export const renderBell = (sr: number, prime: number, seconds: number, rng: Rng): Float32Array => drain(bellGen(sr, prime, seconds, rng))
export function* bellGen(sr: number, prime: number, seconds: number, rng: Rng): Gen<Float32Array> {
  const out = new Float32Array(Math.floor(sr * seconds))
  const partials: [number, number, number][] = [
    [0.5, 0.45, 7.5],
    [1, 0.8, 5.5],
    [1.183, 0.5, 4.2],
    [1.506, 0.32, 3.2],
    [2, 0.55, 3],
    [2.514, 0.22, 2],
    [2.662, 0.28, 1.8],
    [3.011, 0.16, 1.4],
    [4.166, 0.1, 0.9],
  ]
  for (const [r, a, d] of partials) {
    const f = prime * r * (1 + (rng() - 0.5) * 0.012)
    const beat = 0.35 + rng() * 1.1
    yield* partial(out, sr, f - beat / 2, a * 0.5, d, 0.012, 0, rng() * 6.28)
    yield* partial(out, sr, f + beat / 2, a * 0.5, d * 0.9, 0.012, 0, rng() * 6.28)
  }
  fadeEdges(out, sr, 0.001, 0.6)
  return peakNormalize(out, 0.9)
}

/**
 * Metallic shimmer loop: high inharmonic partials, each breathing on its own. Every
 * frequency and modulation completes an integer number of cycles → seamless loop.
 */
export const renderShimmer = (sr: number, seconds: number, rng: Rng): Float32Array => drain(shimmerGen(sr, seconds, rng))
export function* shimmerGen(sr: number, seconds: number, rng: Rng): Gen<Float32Array> {
  const n = Math.floor(sr * seconds)
  const L = n / sr
  const out = new Float32Array(n)
  const ratios = [1, 1.183, 1.506, 2.0, 2.662, 3.011]
  const base = 880 + rng() * 120
  for (const r of ratios) {
    const f = Math.round(base * r * L) / L
    const m = 1 + Math.floor(rng() * 3)
    const fm = m / L
    const w = (2 * Math.PI * f) / sr
    const wm = (2 * Math.PI * fm) / sr
    const c = Math.cos(w)
    const s = Math.sin(w)
    const cm = Math.cos(wm)
    const sm = Math.sin(wm)
    const p0 = rng() * 6.28
    const pm = rng() * 6.28
    let x = Math.cos(p0)
    let y = Math.sin(p0)
    let xm = Math.cos(pm)
    let ym = Math.sin(pm)
    const amp = 0.4 / r
    for (let i = 0; i < n; i++) {
      const am = 0.5 + 0.5 * ym
      out[i] += amp * am * am * am * y
      const nx = x * c - y * s
      y = x * s + y * c
      x = nx
      const nxm = xm * cm - ym * sm
      ym = xm * sm + ym * cm
      xm = nxm
      if ((i & CHUNK) === CHUNK) yield
    }
  }
  return peakNormalize(out, 0.85)
}

// ---------------------------------------------------------------- noise textures

/** Brown (red) noise, same filter as dsp.brownNoise, chunked. */
export function* brownGen(n: number, rng: Rng): Gen<Float32Array> {
  const out = new Float32Array(n)
  let last = 0
  for (let i = 0; i < n; i++) {
    last = (last + 0.02 * (rng() * 2 - 1)) / 1.02
    out[i] = last * 3.5
    if ((i & CHUNK) === CHUNK) yield
  }
  return out
}

/** Pink noise (Paul Kellet's refined filter, as dsp.pinkNoise), chunked. */
export function* pinkGen(n: number, rng: Rng): Gen<Float32Array> {
  const out = new Float32Array(n)
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0
  for (let i = 0; i < n; i++) {
    const w = rng() * 2 - 1
    b0 = 0.99886 * b0 + w * 0.0555179
    b1 = 0.99332 * b1 + w * 0.0750759
    b2 = 0.969 * b2 + w * 0.153852
    b3 = 0.8665 * b3 + w * 0.3104856
    b4 = 0.55 * b4 + w * 0.5329522
    b5 = -0.7616 * b5 - w * 0.016898
    out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11
    b6 = w * 0.115926
    if ((i & CHUNK) === CHUNK) yield
  }
  return out
}

/** Folds `fade` extra samples onto the head with an equal-power crossfade (seamless loop). */
function fold(src: Float32Array, length: number, fade: number): Float32Array {
  const out = src.slice(0, length)
  for (let i = 0; i < fade; i++) {
    const t = i / fade
    out[i] = src[i] * Math.sqrt(t) + src[length + i] * Math.sqrt(1 - t)
  }
  return out
}

/** Seamless brown-noise loop (the low rumble; rendered at a low sample rate). */
export const renderRumbleLoop = (sr: number, seconds: number, rng: Rng): Float32Array => drain(rumbleGen(sr, seconds, rng))
export function* rumbleGen(sr: number, seconds: number, rng: Rng): Gen<Float32Array> {
  const n = Math.floor(sr * seconds)
  const fade = Math.floor(sr * 0.5)
  const src = yield* brownGen(n + fade, rng)
  return peakNormalize(fold(src, n, fade), 0.9)
}

/** Seamless pink-noise loop (the cold wind's body and whistles). */
export const renderWindLoop = (sr: number, seconds: number, rng: Rng): Float32Array => drain(windGen(sr, seconds, rng))
export function* windGen(sr: number, seconds: number, rng: Rng): Gen<Float32Array> {
  const n = Math.floor(sr * seconds)
  const fade = Math.floor(sr * 0.4)
  const src = yield* pinkGen(n + fade, rng)
  yield
  return peakNormalize(fold(src, n, fade), 0.9)
}

/**
 * Brittle dry vegetation: sparse ticks and rattles of high-passed noise, rendered
 * circularly (seamless loop), clustered so it rattles in little bursts.
 */
export const renderBrittle = (sr: number, seconds: number, rng: Rng): Float32Array => drain(brittleGen(sr, seconds, rng))
export function* brittleGen(sr: number, seconds: number, rng: Rng): Gen<Float32Array> {
  const n = Math.floor(sr * seconds)
  const out = new Float32Array(n)
  let t = 0
  while (t < n) {
    // clusters of 2..9 ticks, 0.15..1.2 s apart
    const count = 2 + Math.floor(rng() * 8)
    let at = t
    for (let k = 0; k < count; k++) {
      const len = Math.floor(sr * (0.0015 + rng() * 0.006))
      const amp = 0.25 + rng() * 0.75
      const k2 = Math.exp(-6 / len)
      let env = amp
      for (let i = 0; i < len; i++) {
        const a = i < 8 ? i / 8 : 1
        out[(at + i) % n] += (rng() * 2 - 1) * env * a
        env *= k2
      }
      at += Math.floor(sr * (0.008 + rng() * 0.05))
    }
    t = at + Math.floor(sr * (0.15 + rng() * 1.05))
  }
  // two one-pole high-passes (circular warm-up so the seam stays continuous)
  for (let pass = 0; pass < 2; pass++) {
    const rc = 1 / (2 * Math.PI * 2600)
    const a = rc / (rc + 1 / sr)
    let prevIn = out[n - 1]
    let prevOut = 0
    for (let warm = n - Math.min(n, 4096); warm < n; warm++) {
      const x = out[warm]
      prevOut = a * (prevOut + x - prevIn)
      prevIn = x
    }
    for (let i = 0; i < n; i++) {
      const x = out[i]
      const y = a * (prevOut + x - prevIn)
      prevIn = x
      prevOut = y
      out[i] = y
      if ((i & CHUNK) === CHUNK) yield
    }
  }
  return peakNormalize(out, 0.85)
}

const VOWELS: readonly [number, number, number][] = [
  [730, 1090, 2440],
  [530, 1840, 2480],
  [300, 2200, 2950],
  [570, 840, 2410],
  [320, 900, 2250],
  [450, 1300, 2500],
]

/** Whisper: noise through gliding formant band-passes, syllable bursts, a few sibilants. Unintelligible. */
export const renderWhisper = (sr: number, seconds: number, rng: Rng): Float32Array => drain(whisperGen(sr, seconds, rng))
export function* whisperGen(sr: number, seconds: number, rng: Rng): Gen<Float32Array> {
  const n = Math.floor(sr * seconds)
  const out = new Float32Array(n)
  const f1 = new Biquad()
  const f2 = new Biquad()
  const f3 = new Biquad()
  const sib = new Biquad().bandpass(5200, 1.4, sr)
  let v = VOWELS[Math.floor(rng() * VOWELS.length)]
  let c1 = v[0]
  let c2 = v[1]
  let c3 = v[2]
  let sylStart = Math.floor(sr * 0.05)
  let sylLen = Math.floor(sr * (0.12 + rng() * 0.18))
  let sylAmp = 0.6 + rng() * 0.4
  let sibAmp = 0
  const block = 32
  let env = 0
  for (let i = 0; i < n; i++) {
    if (i >= sylStart + sylLen) {
      sylStart = i + Math.floor(sr * rng() * 0.06)
      sylLen = Math.floor(sr * (0.1 + rng() * 0.2))
      sylAmp = rng() < 0.15 ? 0.15 : 0.45 + rng() * 0.55
      v = VOWELS[Math.floor(rng() * VOWELS.length)]
      sibAmp = rng() < 0.3 ? 0.5 + rng() * 0.5 : 0
    }
    if ((i & (block - 1)) === 0) {
      const g = 1 - Math.exp(-block / (sr * 0.045))
      c1 += (v[0] - c1) * g
      c2 += (v[1] - c2) * g
      c3 += (v[2] - c3) * g
      f1.bandpass(c1, 6, sr)
      f2.bandpass(c2, 9, sr)
      f3.bandpass(c3, 10, sr)
    }
    const x = (i - sylStart) / Math.max(1, sylLen)
    const syl = x >= 0 && x <= 1 ? Math.sin(Math.PI * x) ** 1.5 * sylAmp : 0
    env += (syl - env) * 0.004
    const w = rng() * 2 - 1
    let y = f1.process(w) * 1.0 + f2.process(w) * 0.7 + f3.process(w) * 0.35
    // sibilant at the start of some syllables
    const sx = x * 6
    if (sibAmp > 0 && sx >= 0 && sx < 1) y += sib.process(w) * sibAmp * Math.sin(Math.PI * sx) * 0.6
    out[i] = y * env
    if ((i & CHUNK) === CHUNK) yield
  }
  fadeEdges(out, sr, 0.08, 0.25)
  return peakNormalize(out, 0.85)
}

/** Distant thunder: brown noise through a rolling low-pass, several soft-attack rolls, long tail. */
export const renderThunder = (sr: number, seconds: number, rng: Rng): Float32Array => drain(thunderGen(sr, seconds, rng))
export function* thunderGen(sr: number, seconds: number, rng: Rng): Gen<Float32Array> {
  const n = Math.floor(sr * seconds)
  const noise = yield* brownGen(n, rng)
  const env = new Float32Array(n)
  const rolls = 4 + Math.floor(rng() * 4)
  for (let r = 0; r < rolls; r++) {
    const at = r === 0 ? 0 : rng() * seconds * 0.55
    const attack = 0.18 + rng() * 0.45
    const decay = 0.8 + rng() * 2.2
    const amp = r === 0 ? 1 : 0.35 + rng() * 0.65
    const s0 = Math.floor(at * sr)
    for (let i = s0; i < n; i++) {
      const t = (i - s0) / sr
      const a = t < attack ? 0.5 - 0.5 * Math.cos((Math.PI * t) / attack) : Math.exp(-(t - attack) / decay)
      env[i] += amp * a
      if (t > attack + decay * 7) break
      if ((i & CHUNK) === CHUNK) yield
    }
  }
  const lp1 = new Biquad()
  const lp2 = new Biquad()
  const hp = new Biquad().highpass(32, 0.7, sr)
  for (let i = 0; i < n; i++) {
    if ((i & 63) === 0) {
      const t = i / n
      const cutoff = 110 + 520 * Math.exp(-t * 3) * (0.6 + 0.4 * Math.sin(t * 17 + rolls))
      lp1.lowpass(cutoff, 0.6, sr)
      lp2.lowpass(cutoff * 1.4, 0.6, sr)
    }
    noise[i] = hp.process(lp2.process(lp1.process(noise[i]))) * env[i]
    if ((i & CHUNK) === CHUNK) yield
  }
  fadeEdges(noise, sr, 0.05, 1.2)
  return peakNormalize(noise, 0.9)
}

/** A distant knock: 2–4 hollow wooden knocks (resonant modes, 2 ms soft onset). */
export function renderKnock(sr: number, rng: Rng): Float32Array {
  const count = 2 + Math.floor(rng() * 3)
  const gap = 0.32 + rng() * 0.35
  const n = Math.floor(sr * (count * gap + 1.0))
  const out = new Float32Array(n)
  const base = 150 + rng() * 70
  for (let k = 0; k < count; k++) {
    const at = Math.floor(sr * (0.02 + k * gap * (0.9 + rng() * 0.2)))
    const amp = k === count - 1 ? 0.7 : 1
    addPartial(out, sr, base, amp, 0.14, 0.002, at)
    addPartial(out, sr, base * 2.31, amp * 0.55, 0.07, 0.002, at)
    addPartial(out, sr, base * 4.12, amp * 0.3, 0.035, 0.002, at)
    const burst = Math.floor(sr * 0.008)
    const rise = Math.floor(sr * 0.0015)
    for (let i = 0; i < burst; i++) {
      const a = i < rise ? 0.5 - 0.5 * Math.cos((Math.PI * i) / rise) : 1
      out[at + i] += (rng() * 2 - 1) * 0.25 * amp * a * (1 - i / burst)
    }
  }
  fadeEdges(out, sr, 0.002, 0.3)
  return peakNormalize(out, 0.9)
}

/** A long wooden groan: stick-slip friction tone gliding slowly, through body resonances. */
export const renderGroan = (sr: number, seconds: number, rng: Rng): Float32Array => drain(groanGen(sr, seconds, rng))
export function* groanGen(sr: number, seconds: number, rng: Rng): Gen<Float32Array> {
  const n = Math.floor(sr * seconds)
  const out = new Float32Array(n)
  const r1 = new Biquad().bandpass(260 + rng() * 80, 3.5, sr)
  const r2 = new Biquad().bandpass(620 + rng() * 160, 4.5, sr)
  const lp = new Biquad().lowpass(1300, 0.7, sr)
  let phase = 0
  let f0 = 58 + rng() * 14
  let drift = 0
  let rough = 0
  for (let i = 0; i < n; i++) {
    const t = i / n
    if ((i & 255) === 0) drift += (rng() - 0.5) * 0.08
    drift *= 0.9995
    const glide = 1 + 0.32 * Math.sin(Math.PI * t * (1.2 + 0.3 * Math.sin(t * 5))) + drift
    const f = f0 * glide
    phase += f / sr
    if (phase >= 1) {
      phase -= 1
      if (rng() < 0.05) f0 *= 0.995 + rng() * 0.01
    }
    rough += (rng() * 2 - 1 - rough) * 0.02
    const saw = 2 * phase - 1
    const x = saw * (0.75 + 0.5 * rough)
    const env = Math.sin(Math.PI * Math.min(1, t * 1.25)) ** 1.2 * (0.8 + 0.2 * Math.sin(t * 23))
    out[i] = lp.process(r1.process(x) * 0.9 + r2.process(x) * 0.6) * env
    if ((i & CHUNK) === CHUNK) yield
  }
  fadeEdges(out, sr, 0.4, 0.6)
  return peakNormalize(out, 0.85)
}

/** A wooden creak: an accelerating then slowing stick-slip pulse train through wood resonances. */
export const renderCreak = (sr: number, seconds: number, rng: Rng): Float32Array => drain(creakGen(sr, seconds, rng))
export function* creakGen(sr: number, seconds: number, rng: Rng): Gen<Float32Array> {
  const n = Math.floor(sr * seconds)
  const out = new Float32Array(n)
  const r1 = new Biquad().bandpass(820 + rng() * 300, 9, sr)
  const r2 = new Biquad().bandpass(1800 + rng() * 500, 7, sr)
  const r3 = new Biquad().bandpass(380 + rng() * 120, 5, sr)
  const rate0 = 14 + rng() * 10
  const rate1 = 45 + rng() * 25
  let phase = 0
  for (let i = 0; i < n; i++) {
    const t = i / n
    const rate = rate0 + (rate1 - rate0) * Math.sin(Math.PI * t) ** 2
    phase += rate / sr
    let x = 0
    if (phase >= 1) {
      phase -= 1
      x = 0.6 + rng() * 0.4
    }
    const env = Math.sin(Math.PI * t) ** 0.8
    out[i] = (r1.process(x) + r2.process(x) * 0.6 + r3.process(x) * 0.5) * env
    if ((i & CHUNK) === CHUNK) yield
  }
  fadeEdges(out, sr, 0.05, 0.12)
  return peakNormalize(out, 0.85)
}

/** A breath: soft inhale, a pause, a long exhale (band-passed pink noise). */
export const renderBreath = (sr: number, seconds: number, rng: Rng): Float32Array => drain(breathGen(sr, seconds, rng))
export function* breathGen(sr: number, seconds: number, rng: Rng): Gen<Float32Array> {
  const n = Math.floor(sr * seconds)
  const noise = yield* pinkGen(n, rng)
  const bp = new Biquad()
  const inEnd = 0.38
  const outStart = 0.47
  for (let i = 0; i < n; i++) {
    const t = i / n
    if ((i & 63) === 0) bp.bandpass(t < outStart ? 1150 - 250 * t : 820 - 200 * (t - outStart), 1.1, sr)
    let env = 0
    if (t < inEnd) env = Math.sin(Math.PI * (t / inEnd)) ** 1.4 * 0.7
    else if (t > outStart) env = Math.sin(Math.PI * ((t - outStart) / (1 - outStart))) ** 1.1
    noise[i] = bp.process(noise[i]) * env
    if ((i & CHUNK) === CHUNK) yield
  }
  fadeEdges(noise, sr, 0.05, 0.1)
  return peakNormalize(noise, 0.85)
}

/**
 * Long, dark, cavernous impulse response (stereo, at the context rate): a slow diffuse
 * build-up and a tail whose brightness falls quickly. Normalised to unit peak.
 */
export const renderHallIR = (sr: number, seconds: number, rt60: number, rng: Rng): [Float32Array, Float32Array] => drain(hallGen(sr, seconds, rt60, rng))
export function* hallGen(sr: number, seconds: number, rt60: number, rng: Rng): Gen<[Float32Array, Float32Array]> {
  const n = Math.max(1, Math.floor(sr * seconds))
  const pre = Math.floor(sr * 0.03)
  const decayPerSample = Math.exp(-Math.log(1000) / (rt60 * sr))
  const chans: [Float32Array, Float32Array] = [new Float32Array(n), new Float32Array(n)]
  for (let c = 0; c < 2; c++) {
    const ch = chans[c]
    let env = 1
    let lp = 0
    let lp2 = 0
    let a = 0
    const build = sr * 0.09
    for (let i = pre; i < n; i++) {
      const k = i - pre
      if ((k & 63) === 0) {
        const cutoff = 900 + 4200 * Math.exp(-k / sr / 0.35)
        a = 1 - Math.exp((-2 * Math.PI * cutoff) / sr)
      }
      lp += a * (rng() * 2 - 1 - lp)
      lp2 += a * (lp - lp2)
      ch[i] = lp2 * env * (k < build ? k / build : 1)
      env *= decayPerSample
      if ((k & CHUNK) === CHUNK) yield
    }
  }
  let p = 0
  for (const ch of chans) for (let i = 0; i < n; i++) p = Math.max(p, Math.abs(ch[i]))
  if (p > 0) for (const ch of chans) for (let i = 0; i < n; i++) ch[i] /= p
  for (const ch of chans) fadeEdges(ch, sr, 0.0001, 0.2)
  return chans
}
