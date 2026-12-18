/**
 * One shared requestAnimationFrame loop for the DOM interface. Subscribers mutate the
 * DOM directly (time readout, slider thumb, CSS variables) so nothing re-renders per
 * frame. The loop stops by itself when nobody listens, and the browser pauses it in
 * hidden tabs.
 */
type UiFrame = (now: number) => void

const subscribers = new Set<UiFrame>()
let handle = 0

function tick(now: number): void {
  handle = 0
  for (const fn of subscribers) fn(now)
  if (subscribers.size > 0) handle = requestAnimationFrame(tick)
}

export function addUiFrame(fn: UiFrame): () => void {
  subscribers.add(fn)
  if (!handle) handle = requestAnimationFrame(tick)
  return () => {
    subscribers.delete(fn)
    if (subscribers.size === 0 && handle) {
      cancelAnimationFrame(handle)
      handle = 0
    }
  }
}
