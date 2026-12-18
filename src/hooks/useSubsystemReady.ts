import { useEffect } from 'react'
import { reportReady } from '../systems/debug/debugBridge'

/**
 * Every scene subsystem entry component must call this. Pass `true` once the
 * subsystem's initial content is on screen (e.g. chunks around the camera exist),
 * so automated captures wait for a fully built frame.
 */
export function useSubsystemReady(name: string, ready: boolean): void {
  useEffect(() => {
    reportReady(name, ready)
  }, [name, ready])
}
