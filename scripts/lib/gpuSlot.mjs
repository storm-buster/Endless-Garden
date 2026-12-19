/**
 * Cross-process GPU slot lock for the QA scripts. Several agents/terminals may run
 * captures at the same time; a heavy WebGL page per run would exhaust video memory, so
 * only EG_GPU_SLOTS (default 2) headless browsers render at once. Others wait.
 *
 * Lock files live in .tmp/gpu-slots (inside the project). Stale locks (owner process
 * gone, or older than 15 minutes) are reclaimed automatically.
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const SLOTS = Math.max(1, Number(process.env.EG_GPU_SLOTS ?? 2) || 2)
const STALE_MS = 15 * 60_000

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e && e.code === 'EPERM'
  }
}

/** Waits for a free slot; returns a release function (also released on process exit). */
export async function acquireGpuSlot(root, label = 'qa', maxWaitMs = 20 * 60_000) {
  const dir = path.join(root, '.tmp', 'gpu-slots')
  fs.mkdirSync(dir, { recursive: true })
  const started = Date.now()
  let announced = false
  for (;;) {
    for (let i = 0; i < SLOTS; i++) {
      const file = path.join(dir, `slot-${i}.lock`)
      try {
        const fd = fs.openSync(file, 'wx')
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, label, at: Date.now() }))
        fs.closeSync(fd)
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
        return release
      } catch (e) {
        if (e.code !== 'EEXIST') throw e
        try {
          const cur = JSON.parse(fs.readFileSync(file, 'utf8'))
          if (!alive(cur.pid) || Date.now() - cur.at > STALE_MS) fs.unlinkSync(file)
        } catch {
          // being written right now: try again shortly
        }
      }
    }
    if (!announced) {
      announced = true
      console.log(`waiting for a GPU slot (${SLOTS} in use by other QA runs)…`)
    }
    if (Date.now() - started > maxWaitMs) throw new Error('timed out waiting for a GPU slot')
    await new Promise((r) => setTimeout(r, 700))
  }
}
