/**
 * Cross-process GPU slot lock for the QA scripts. Several agents/terminals may run
 * captures at the same time; a heavy WebGL page per run would exhaust video memory and
 * RAM, so only a few headless browsers render at once. Others wait.
 *
 * Pools: 'dgpu' (discrete GPU, EG_DGPU_SLOTS, default 1) and 'igpu' (integrated GPU,
 * EG_IGPU_SLOTS, default 1). `acquireGpuSlot(root, label, ['dgpu', 'igpu'])` takes the
 * first free slot in the listed pools (in order) and reports which pool it got.
 *
 * Lock files live in .tmp/gpu-slots (inside the project). Stale locks (owner process
 * gone, or older than 15 minutes) are reclaimed automatically.
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const POOL_SLOTS = {
  dgpu: Math.max(1, Number(process.env.EG_DGPU_SLOTS ?? process.env.EG_GPU_SLOTS ?? 1) || 1),
  igpu: Math.max(0, Number(process.env.EG_IGPU_SLOTS ?? 1) || 0),
}
const STALE_MS = 15 * 60_000

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e && e.code === 'EPERM'
  }
}

function tryLock(file, label) {
  try {
    const fd = fs.openSync(file, 'wx')
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, label, at: Date.now() }))
    fs.closeSync(fd)
    return true
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    try {
      const cur = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!alive(cur.pid) || Date.now() - cur.at > STALE_MS) fs.unlinkSync(file)
    } catch {
      // being written right now: try again shortly
    }
    return false
  }
}

/**
 * Waits for a free slot in one of `pools` (in order of preference).
 * Returns { pool, release } (the slot is also released on process exit).
 */
export async function acquireGpuSlot(root, label = 'qa', pools = ['dgpu'], maxWaitMs = 25 * 60_000) {
  const dir = path.join(root, '.tmp', 'gpu-slots')
  fs.mkdirSync(dir, { recursive: true })
  const started = Date.now()
  let announced = false
  for (;;) {
    for (const pool of pools) {
      const n = POOL_SLOTS[pool] ?? 0
      for (let i = 0; i < n; i++) {
        const file = path.join(dir, `${pool}-${i}.lock`)
        if (!tryLock(file, label)) continue
        let released = false
        const release = () => {
          if (released) return
          released = true
          try {
            const cur = JSON.parse(fs.readFileSync(file, 'utf8'))
            if (cur.pid === process.pid) fs.unlinkSync(file)
          } catch {
            // already gone
          }
        }
        process.on('exit', release)
        return { pool, release }
      }
    }
    if (!announced) {
      announced = true
      console.log(`waiting for a GPU slot (${pools.join('/')} busy with other QA runs)…`)
    }
    if (Date.now() - started > maxWaitMs) throw new Error('timed out waiting for a GPU slot')
    await new Promise((r) => setTimeout(r, 700))
  }
}
