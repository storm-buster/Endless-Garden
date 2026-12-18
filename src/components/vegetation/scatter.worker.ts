/// <reference lib="webworker" />
import { scatterChunk } from '../../systems/terrain/scatter'

/**
 * Off-main-thread flower placement. Receives chunk requests and returns the plant
 * buffers as transferables (no copies).
 */
interface ScatterRequest {
  type: 'scatter'
  id: number
  cx: number
  cz: number
  density: number
}

const ctx = self as unknown as DedicatedWorkerGlobalScope

ctx.onmessage = (ev: MessageEvent<ScatterRequest>) => {
  const msg = ev.data
  if (msg.type !== 'scatter') return
  const c = scatterChunk(msg.cx, msg.cz, msg.density)
  ctx.postMessage(
    {
      type: 'chunk',
      id: msg.id,
      cx: c.cx,
      cz: c.cz,
      count: c.count,
      species: c.species,
      matrices: c.matrices,
      colors: c.colors,
      seeds: c.seeds,
      cellStart: c.cellStart,
    },
    [c.species.buffer, c.matrices.buffer, c.colors.buffer, c.seeds.buffer, c.cellStart.buffer],
  )
}
