/**
 * Debug-only audio recorder (`?audiotap=1`, used by scripts/audio-check.mjs).
 *
 * An AudioWorklet (Blob URL, no extra files) records on the audio thread:
 *   input 0  the engine's final output (stereo, after the master stage), full rate
 *   input 1  the master bus before the master stage (per render-quantum RMS)
 *   input 2  the garden music bus (night pad + motif, per render-quantum RMS)
 * and posts chunks to the main thread, where a 20 Hz poll adds the control side
 * (limiter reduction, master gain, world mix, main-thread stalls). Never loaded unless
 * the query flag is present.
 */
export interface TapNodes {
  /** final output of the engine (what reaches the speakers) */
  post: AudioNode
  /** master bus before the dynamics stage */
  pre: AudioNode
  /** garden music bus (pad + motif) */
  music: AudioNode | null
}

export interface TapChunk {
  frame: number
  l: Float32Array
  r: Float32Array
  pre: Float32Array
  mus: Float32Array
}

export interface AudioTap {
  readonly sampleRate: number
  start(): void
  stop(): Promise<void>
  /** chunks recorded so far */
  count(): number
  /** chunk i as base64 little-endian float32 arrays */
  read(i: number): { frame: number; l: string; r: string; pre: string; mus: string } | null
  /** control-side poll log */
  log(): Record<string, number>[]
  mark(label: string): void
  marks(): { label: string; frame: number }[]
  dispose(): void
}

const CHUNK = 16384

const WORKLET = `
class EgTap extends AudioWorkletProcessor {
  constructor() {
    super()
    this.size = ${CHUNK}
    this.alloc()
    this.on = false
    this.port.onmessage = (e) => {
      if (e.data === 'start') { this.on = true; this.n = 0; this.b = 0; this.first = -1 }
      else if (e.data === 'stop') { this.flush(); this.on = false; this.port.postMessage({ stopped: true }) }
    }
  }
  alloc() {
    this.l = new Float32Array(this.size)
    this.r = new Float32Array(this.size)
    this.pre = new Float32Array(this.size / 128)
    this.mus = new Float32Array(this.size / 128)
    this.n = 0
    this.b = 0
  }
  flush() {
    if (this.n === 0) return
    const msg = { frame: this.first, l: this.l.subarray(0, this.n), r: this.r.subarray(0, this.n), pre: this.pre.subarray(0, this.b), mus: this.mus.subarray(0, this.b) }
    this.port.postMessage(msg, [this.l.buffer, this.r.buffer, this.pre.buffer, this.mus.buffer])
    this.alloc()
  }
  rmsOf(input, len) {
    if (!input || input.length === 0) return 0
    let s = 0
    for (let c = 0; c < input.length; c++) { const ch = input[c]; for (let i = 0; i < len; i++) s += ch[i] * ch[i] }
    return Math.sqrt(s / (len * input.length))
  }
  process(inputs) {
    if (!this.on) return true
    const post = inputs[0]
    const len = post && post[0] ? post[0].length : 128
    if (this.n === 0) this.first = currentFrame
    const L = post && post[0]
    const R = post && (post[1] || post[0])
    for (let i = 0; i < len; i++) { this.l[this.n + i] = L ? L[i] : 0; this.r[this.n + i] = R ? R[i] : 0 }
    this.pre[this.b] = this.rmsOf(inputs[1], len)
    this.mus[this.b] = this.rmsOf(inputs[2], len)
    this.n += len
    this.b++
    if (this.n + 128 > this.size) this.flush()
    return true
  }
}
registerProcessor('eg-tap', EgTap)
`

function toB64(a: Float32Array): string {
  const u8 = new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
  let s = ''
  for (let i = 0; i < u8.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, Array.from(u8.subarray(i, i + 0x8000)))
  }
  return btoa(s)
}

export async function createAudioTap(
  ctx: AudioContext,
  nodes: TapNodes,
  poll: () => Record<string, number>,
): Promise<AudioTap> {
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }))
  await ctx.audioWorklet.addModule(url)
  URL.revokeObjectURL(url)
  const node = new AudioWorkletNode(ctx, 'eg-tap', {
    numberOfInputs: 3,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    channelCount: 2,
    channelCountMode: 'explicit',
  })
  nodes.post.connect(node, 0, 0)
  nodes.pre.connect(node, 0, 1)
  nodes.music?.connect(node, 0, 2)
  // the (silent) output keeps the node pulled by the destination
  node.connect(ctx.destination)

  const chunks: TapChunk[] = []
  const pollLog: Record<string, number>[] = []
  const markList: { label: string; frame: number }[] = []
  let stopResolve: (() => void) | null = null
  node.port.onmessage = (e: MessageEvent) => {
    const d = e.data as TapChunk & { stopped?: boolean }
    if (d.stopped) {
      stopResolve?.()
      stopResolve = null
      return
    }
    chunks.push(d)
  }
  let timer = 0
  let lastPn = 0
  const tick = () => {
    const pn = performance.now()
    const row = poll()
    row.pn = pn
    row.gap = lastPn ? pn - lastPn : 0
    row.ct = ctx.currentTime
    lastPn = pn
    pollLog.push(row)
  }
  return {
    sampleRate: ctx.sampleRate,
    start() {
      chunks.length = 0
      pollLog.length = 0
      markList.length = 0
      node.port.postMessage('start')
      window.clearInterval(timer)
      lastPn = 0
      timer = window.setInterval(tick, 50)
    },
    stop() {
      window.clearInterval(timer)
      return new Promise<void>((resolve) => {
        stopResolve = resolve
        node.port.postMessage('stop')
        window.setTimeout(resolve, 1500)
      })
    },
    count: () => chunks.length,
    read(i) {
      const c = chunks[i]
      if (!c) return null
      return { frame: c.frame, l: toB64(c.l), r: toB64(c.r), pre: toB64(c.pre), mus: toB64(c.mus) }
    },
    log: () => pollLog,
    mark(label) {
      markList.push({ label, frame: Math.round(ctx.currentTime * ctx.sampleRate) })
    },
    marks: () => markList,
    dispose() {
      window.clearInterval(timer)
      node.disconnect()
      try {
        nodes.post.disconnect(node)
        nodes.pre.disconnect(node)
        nodes.music?.disconnect(node)
      } catch {
        // already gone
      }
    },
  }
}
