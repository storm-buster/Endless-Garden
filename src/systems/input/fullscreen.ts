/** Fullscreen helpers (standard API with the WebKit prefix as fallback). */
type WebkitDocument = Document & {
  webkitFullscreenEnabled?: boolean
  webkitFullscreenElement?: Element | null
  webkitExitFullscreen?: () => Promise<void> | void
}
type WebkitElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void }

export function fullscreenSupported(): boolean {
  if (typeof document === 'undefined') return false
  const d = document as WebkitDocument
  return !!(d.fullscreenEnabled || d.webkitFullscreenEnabled)
}

export function isFullscreen(): boolean {
  if (typeof document === 'undefined') return false
  const d = document as WebkitDocument
  return !!(d.fullscreenElement || d.webkitFullscreenElement)
}

/** Must be called from a user gesture (click, keydown). */
export function toggleFullscreen(): void {
  const d = document as WebkitDocument
  try {
    if (isFullscreen()) {
      const r = d.exitFullscreen ? d.exitFullscreen() : d.webkitExitFullscreen?.()
      if (r instanceof Promise) r.catch(() => {})
      return
    }
    const el = document.documentElement as WebkitElement
    const r = el.requestFullscreen
      ? el.requestFullscreen({ navigationUI: 'hide' })
      : el.webkitRequestFullscreen?.()
    if (r instanceof Promise) r.catch(() => {})
  } catch {
    // fullscreen refused (iframe policy, unsupported browser): nothing to do
  }
}

export function onFullscreenChange(cb: () => void): () => void {
  document.addEventListener('fullscreenchange', cb)
  document.addEventListener('webkitfullscreenchange', cb)
  return () => {
    document.removeEventListener('fullscreenchange', cb)
    document.removeEventListener('webkitfullscreenchange', cb)
  }
}
