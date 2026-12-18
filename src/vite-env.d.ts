/// <reference types="vite/client" />

declare module '*.glsl?raw' {
  const source: string
  export default source
}

interface GardenDebugBridge {
  /** true once every mounted subsystem reported ready and a few frames were rendered */
  ready: boolean
  frame: number
  systems: Record<string, boolean>
  info: Record<string, unknown>
  setTime: (hour: number) => void
  setPlaying: (playing: boolean) => void
  getState: () => unknown
}

interface Window {
  __garden?: GardenDebugBridge
}
