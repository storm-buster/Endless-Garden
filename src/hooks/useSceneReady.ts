import { useEffect, useState } from 'react'

/**
 * True once every mounted scene subsystem reported ready (same signal the capture tool
 * waits for). Polls at 4 Hz; safe to use from DOM components outside the canvas.
 * Falls back to `true` after `timeoutMs` so a slow device is never stuck on a loader.
 */
export function useSceneReady(timeoutMs = 20000): boolean {
  const [ready, setReady] = useState(() => !!window.__garden?.ready)
  useEffect(() => {
    if (ready) return
    const start = performance.now()
    const id = window.setInterval(() => {
      if (window.__garden?.ready || performance.now() - start > timeoutMs) {
        setReady(true)
        window.clearInterval(id)
      }
    }, 250)
    return () => window.clearInterval(id)
  }, [ready, timeoutMs])
  return ready
}
