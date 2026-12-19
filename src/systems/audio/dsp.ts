/**
 * Offline sample generators for the soundscape (pure, unit-tested). Everything is
 * synthesized: noise beds, the reverb impulse response, grass-rustle grains, cricket
 * chirps and choruses, evening insect shimmer. Loops are seamless (circular rendering
 * or an equal-power crossfade of the seam).
 */
export type Rng = () => number

export function whiteNoise(out: Float32Array, rng: Rng): Float32Array {
  for (let i = 0; i < out.length; i++) out[i] = rng() * 2 - 1
  return out
}

/** Pink noise (Paul Kellet's refined filter), roughly unit peak. */
export function pinkNoise(out: Float32Array, rng: Rng): Float32Array {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0
  for (let i = 0; i < out.length; i++) {
    const w = rng() * 2 - 1
    b0 = 0.99886 * b0 + w * 0.0555179
    b1 = 0.99332 * b1 + w * 0.0750759
    b2 = 0.969 * b2 + w * 0.153852
    b3 = 0.8665 * b3 + w * 0.3104856
    b4 = 0.55 * b4 + w * 0.5329522
    b5 = -0.7616 * b5 - w * 0.016898
    out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11
    b6 = w * 0.115926
  }
  return out
}

/** Brown (red) noise: leaky integrated white noise. */
export function brownNoise(out: Float32Array, rng: Rng): Float32Array {
  let last = 0
  for (let i = 0; i < out.length; i++) {
    const w = rng() * 2 - 1
    last = (last + 0.02 * w) / 1.02
    out[i] = last * 3.5
  }
  return out
}

/**
 * Makes a buffer loop seamlessly: renders `length + fade` samples with `gen`, then
 * folds the tail onto the head with an equal-power crossfade.
 */
export function seamlessLoop(length: number, fade: number, gen: (buf: Float32Array) => void): Float32Array {
  const src = new Float32Array(length + fade)
  gen(src)
  const out = src.slice(0, length)
  for (let i = 0; i < fade; i++) {
    const t = i / fade
    out[i] = src[i] * Math.sqrt(t) + src[length + i] * Math.sqrt(1 - t)
  }
  return out
}

export function peak(buf: Float32Array): number {
  let p = 0
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i])
    if (a > p) p = a
  }
  return p
}

export function rms(buf: Float32Array, from = 0, to = buf.length): number {
  let s = 0
  for (let i = from; i < to; i++) s += buf[i] * buf[i]
  return Math.sqrt(s / Math.max(1, to - from))
}

export function normalize(buf: Float32Array, target = 0.9): Float32Array {
  const p = peak(buf)
  if (p > 0) {
    const k = target / p
    for (let i = 0; i < buf.length; i++) buf[i] *= k
  }
  return buf
}

/** One-pole high-pass in place (cutoff in Hz). `circular`: the buffer is a loop, so the
 *  filter state is warmed up on the loop's tail first (no cold start at the seam). */
export function highPass(buf: Float32Array, cutoff: number, sampleRate: number, circular = false): Float32Array {
  const rc = 1 / (2 * Math.PI * cutoff)
  const a = rc / (rc + 1 / sampleRate)
  let prevIn = 0
  let prevOut = 0
  if (circular) {
    for (let i = buf.length - warmupLength(buf.length, cutoff, sampleRate); i < buf.length; i++) {
      const x = buf[i]
      prevOut = a * (prevOut + x - prevIn)
      prevIn = x
    }
  }
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i]
    const y = a * (prevOut + x - prevIn)
    prevIn = x
    prevOut = y
    buf[i] = y
  }
  return buf
}

/** One-pole low-pass in place (cutoff in Hz). `circular`: see highPass. */
export function lowPass(buf: Float32Array, cutoff: number, sampleRate: number, circular = false): Float32Array {
  const a = 1 - Math.exp((-2 * Math.PI * cutoff) / sampleRate)
  let y = 0
  if (circular) {
    for (let i = buf.length - warmupLength(buf.length, cutoff, sampleRate); i < buf.length; i++) y += a * (buf[i] - y)
  }
  for (let i = 0; i < buf.length; i++) {
    y += a * (buf[i] - y)
    buf[i] = y
  }
  return buf
}

/** Samples needed for a one-pole state to forget its initial condition (≈ 40 time constants). */
function warmupLength(n: number, cutoff: number, sampleRate: number): number {
  return Math.min(n, Math.ceil((40 * sampleRate) / (2 * Math.PI * Math.max(1, cutoff))) + 16)
}

/**
 * Outdoor reverb impulse response: short pre-delay, a few sparse early reflections
 * (ground, distant tree lines) and a soft, darkening exponential tail.
 */
export function impulseResponse(sampleRate: number, seconds: number, rt60: number, rng: Rng): [Float32Array, Float32Array] {
  const n = Math.max(1, Math.floor(sampleRate * seconds))
  const pre = Math.floor(sampleRate * 0.018)
  const tau = rt60 / Math.log(1000)
  const channels: [Float32Array, Float32Array] = [new Float32Array(n), new Float32Array(n)]
  for (let c = 0; c < 2; c++) {
    const ch = channels[c]
    let lp = 0
    for (let i = pre; i < n; i++) {
      const t = (i - pre) / sampleRate
      const env = Math.exp(-t / tau) * Math.min(1, t / 0.012)
      // high frequencies die faster: the one-pole cutoff falls from ~7 kHz to ~1.2 kHz
      const cutoff = 1200 + 5800 * Math.exp(-t / 0.45)
      const a = 1 - Math.exp((-2 * Math.PI * cutoff) / sampleRate)
      lp += a * (rng() * 2 - 1 - lp)
      ch[i] = lp * env
    }
    for (let k = 0; k < 5; k++) {
      const at = pre + Math.floor(sampleRate * (0.028 + rng() * 0.09 + k * 0.015))
      if (at < n) ch[at] += (0.5 - k * 0.08) * (rng() < 0.5 ? -1 : 1)
    }
  }
  const p = Math.max(peak(channels[0]), peak(channels[1]))
  if (p > 0) for (const ch of channels) for (let i = 0; i < n; i++) ch[i] /= p
  return channels
}

/**
 * Grass rustle texture: pink noise shaped by dense, randomly placed micro-grains whose
 * density breathes slowly, high-passed so it sounds like blades brushing together.
 */
export function rustleTexture(sampleRate: number, seconds: number, rng: Rng): Float32Array {
  const n = Math.floor(sampleRate * seconds)
  const noise = pinkNoise(new Float32Array(n), rng)
  const env = new Float32Array(n)
  let t = 0
  while (t < n) {
    const phase = t / n
    const density = 45 + 70 * (0.5 + 0.5 * Math.sin(phase * Math.PI * 2 * 3 + 1.3)) // grains/s
    t += Math.floor((-Math.log(1 - rng()) / density) * sampleRate)
    const len = Math.floor(sampleRate * (0.006 + rng() * 0.03))
    const amp = 0.25 + rng() * 0.75
    for (let i = 0; i < len; i++) {
      const k = (t + i) % n // circular → seamless loop
      const x = i / len
      env[k] += amp * Math.sin(Math.PI * x) * (1 - x * 0.5)
    }
  }
  for (let i = 0; i < n; i++) noise[i] *= 0.18 + Math.min(1.6, env[i])
  // circular: a cold filter start at sample 0 was a tick at every loop wrap (7 s, and
  // 3.5 s later on the half-rotated right channel)
  highPass(noise, 1400, sampleRate, true)
  return normalize(noise, 0.9)
}

export interface ChirpShape {
  /** carrier frequency (Hz) */
  carrier: number
  pulses: number
  /** pulse and gap durations (s) */
  pulse: number
  gap: number
  /** relative frequency drop within a pulse (e.g. 0.03) */
  drop: number
  harmonic: number
}

/** One cricket chirp: a few sine pulses with a fast attack and a slight pitch drop. */
export function renderChirp(sampleRate: number, shape: ChirpShape): Float32Array {
  const pulseN = Math.max(8, Math.floor(shape.pulse * sampleRate))
  const gapN = Math.floor(shape.gap * sampleRate)
  const n = shape.pulses * pulseN + (shape.pulses - 1) * gapN + Math.floor(sampleRate * 0.004)
  const out = new Float32Array(n)
  for (let p = 0; p < shape.pulses; p++) {
    const start = p * (pulseN + gapN)
    const level = p === 0 ? 0.8 : p === shape.pulses - 1 ? 0.85 : 1
    let phase = 0
    for (let i = 0; i < pulseN; i++) {
      const x = i / pulseN
      const f = shape.carrier * (1 - shape.drop * x)
      phase += (2 * Math.PI * f) / sampleRate
      const env = Math.min(1, x / 0.12) * Math.pow(1 - x, 1.4)
      out[start + i] = level * env * (Math.sin(phase) + shape.harmonic * Math.sin(2 * phase))
    }
  }
  return normalize(out, 0.95)
}

/** A short tree-cricket trill ("treet"): many very fast pulses. */
export function renderTrill(sampleRate: number, carrier: number, seconds: number, pulseRate: number): Float32Array {
  const n = Math.floor(sampleRate * seconds)
  const out = new Float32Array(n)
  let phase = 0
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate
    phase += (2 * Math.PI * carrier) / sampleRate
    const am = Math.pow(Math.max(0, Math.sin(Math.PI * 2 * pulseRate * t)), 2)
    const env = Math.min(1, t / 0.02) * Math.min(1, (seconds - t) / 0.03)
    out[i] = Math.sin(phase) * am * env
  }
  return normalize(out, 0.9)
}

function addCircular(dst: Float32Array, src: Float32Array, at: number, gain: number): void {
  const n = dst.length
  for (let i = 0; i < src.length; i++) dst[(at + i) % n] += src[i] * gain
}

/**
 * Distant cricket chorus (stereo loop): dozens of faint individuals with their own
 * carrier, chirp rate and position, slightly dulled by distance. Rendered circularly
 * so the loop has no seam.
 */
export function cricketChorus(sampleRate: number, seconds: number, voices: number, rng: Rng): [Float32Array, Float32Array] {
  const n = Math.floor(sampleRate * seconds)
  const left = new Float32Array(n)
  const right = new Float32Array(n)
  for (let v = 0; v < voices; v++) {
    const chirp = renderChirp(sampleRate, {
      carrier: 4100 + rng() * 1300,
      pulses: 2 + Math.floor(rng() * 3),
      pulse: 0.012 + rng() * 0.008,
      gap: 0.009 + rng() * 0.008,
      drop: 0.02 + rng() * 0.03,
      harmonic: 0.08,
    })
    const rate = 1.4 + rng() * 1.9 // chirps per second
    const gain = 0.05 + rng() * 0.22
    const pan = rng() * 2 - 1
    const gl = gain * Math.cos(((pan + 1) * Math.PI) / 4)
    const gr = gain * Math.sin(((pan + 1) * Math.PI) / 4)
    // integer number of chirps per loop keeps each individual's rhythm seamless
    const count = Math.max(1, Math.round(seconds * rate))
    const period = n / count
    const offset = rng() * period
    for (let k = 0; k < count; k++) {
      const at = Math.floor(offset + k * period + (rng() - 0.5) * period * 0.06)
      addCircular(left, chirp, ((at % n) + n) % n, gl)
      addCircular(right, chirp, ((at % n) + n) % n, gr)
    }
  }
  lowPass(left, 7000, sampleRate, true)
  lowPass(right, 7000, sampleRate, true)
  const p = Math.max(peak(left), peak(right))
  if (p > 0) {
    for (let i = 0; i < n; i++) {
      left[i] *= 0.85 / p
      right[i] *= 0.85 / p
    }
  }
  return [left, right]
}

/**
 * Evening insect shimmer (stereo loop): a few bush-crickets / katydids singing soft,
 * high, buzzy phrases that come and go.
 */
export function insectShimmer(sampleRate: number, seconds: number, voices: number, rng: Rng): [Float32Array, Float32Array] {
  const n = Math.floor(sampleRate * seconds)
  const left = new Float32Array(n)
  const right = new Float32Array(n)
  for (let v = 0; v < voices; v++) {
    const carrier = 5600 + rng() * 2600
    const am = 38 + rng() * 34
    const pan = rng() * 1.6 - 0.8
    const gain = 0.25 + rng() * 0.5
    const gl = gain * Math.cos(((pan + 1) * Math.PI) / 4)
    const gr = gain * Math.sin(((pan + 1) * Math.PI) / 4)
    let t = rng() * seconds
    let remaining = seconds * 0.55
    while (remaining > 0) {
      const len = 0.5 + rng() * 2.2
      const start = Math.floor(t * sampleRate)
      const count = Math.floor(len * sampleRate)
      let phase = rng() * 6.28
      for (let i = 0; i < count; i++) {
        const x = i / count
        const tt = i / sampleRate
        phase += (2 * Math.PI * carrier * (1 + 0.004 * Math.sin(tt * 9))) / sampleRate
        const pulse = Math.pow(0.5 + 0.5 * Math.sin(2 * Math.PI * am * tt), 3)
        const env = Math.sin(Math.PI * x) ** 0.6
        const s = Math.sin(phase) * pulse * env
        const k = (start + i) % n
        left[k] += s * gl
        right[k] += s * gr
      }
      remaining -= len
      t += len + 0.6 + rng() * 2.6
    }
  }
  const p = Math.max(peak(left), peak(right))
  if (p > 0) {
    for (let i = 0; i < n; i++) {
      left[i] *= 0.8 / p
      right[i] *= 0.8 / p
    }
  }
  return [left, right]
}
