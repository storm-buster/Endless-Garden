/**
 * TEMPORARY development harness (Nature workstream): in-session A/B timing.
 * With `?vgab=<n>` the active variant cycles 0..n-1 every `period` seconds; average
 * frame times per variant are reported through console.warn (captured in the QA
 * report), so variants are compared under the same concurrent GPU load.
 */
const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null
export const AB_VARIANTS = Number(params?.get('vgab') ?? 0)

const PERIOD = 0.75
const sums: number[] = []
const counts: number[] = []
let clock = 0
let last = -1
let reported = 0

/** Call once per frame; returns the active variant index (0 when the harness is off). */
export function abTick(): number {
  if (AB_VARIANTS <= 1) return 0
  const now = performance.now()
  const dt = last < 0 ? 0 : (now - last) / 1000
  last = now
  clock += dt
  const v = Math.floor(clock / PERIOD) % AB_VARIANTS
  // skip the first frames after a switch (pipeline / compile effects)
  const phase = clock % PERIOD
  if (clock > 3 && phase > 0.15 && dt > 0 && dt < 0.5) {
    sums[v] = (sums[v] ?? 0) + dt
    counts[v] = (counts[v] ?? 0) + 1
  }
  if (clock - reported > 4 && clock > 6) {
    reported = clock
    const parts: string[] = []
    for (let i = 0; i < AB_VARIANTS; i++) {
      const ms = counts[i] ? (sums[i] / counts[i]) * 1000 : NaN
      parts.push(`v${i}=${ms.toFixed(2)}ms(${counts[i] ?? 0})`)
    }
    console.warn(`[vgab t=${clock.toFixed(0)}s] ${parts.join(' ')}`)
  }
  return v
}
