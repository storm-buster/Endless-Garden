import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { detectDefaultQuality, isQualityLevel, type QualityLevel } from '../config/quality'
import { startup } from '../config/startup'
import type { WorldId } from '../systems/world/worldState'

/**
 * Application-level state shared between the 3D scene, the UI and the audio engine.
 *
 * Rule of thumb: put *user-facing* state here. Per-frame derived data (sky colours,
 * wind vectors, camera matrices…) lives in mutable singletons (`environmentState`,
 * `windState`, `cameraState`, `sharedUniforms`) to avoid React re-renders.
 */
export type CameraMode = 'explore' | 'cinematic'
export type CharacterId = 'male' | 'female'
export type ViewMode = 'third' | 'first'
/** How the visitor is interacting: mouse/keyboard ('pointer') or a touch screen. */
export type InputMode = 'pointer' | 'touch'

function detectInputMode(): InputMode {
  if (typeof window === 'undefined') return 'pointer'
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false
  const fine = window.matchMedia?.('(any-pointer: fine)').matches ?? true
  return coarse && !fine ? 'touch' : 'pointer'
}

export interface GardenSettings {
  quality: QualityLevel
  /** In-game hours advanced per real second while playing. */
  daySpeed: number
  volume: number
  headBob: boolean
  mouseSensitivity: number
  invertY: boolean
  showStats: boolean
  /** Small number of drifting petals (can be disabled). */
  petals: boolean
  /** Comfort option: no chromatic aberration / distortion, softer flashes and grain. */
  reducedEffects: boolean
  /** Playable character (remembered across sessions). */
  character: CharacterId
  /** Camera perspective: third-person (default) or the original first-person explorer. */
  viewMode: ViewMode
  /** Third-person camera distance (m, mouse wheel / settings). */
  cameraDistance: number
}

export interface GardenState extends GardenSettings {
  /** Hour of day in [0, 24). */
  timeOfDay: number
  /** The dimension the visitor asked for (the transition follows it, see worldState). */
  world: WorldId
  isPlaying: boolean
  cameraMode: CameraMode
  /** User toggled the interface with U. */
  uiVisible: boolean
  settingsOpen: boolean
  /** Audio requested by the user (audio graph starts only after a user gesture). */
  audioEnabled: boolean
  /** The intro overlay was dismissed through a user gesture. */
  hasEntered: boolean
  pointerLocked: boolean
  /** Last used input device family (drives "Click"/"Tap" wording, touch controls). */
  inputMode: InputMode

  setTimeOfDay: (hour: number) => void
  advanceTime: (deltaHours: number) => void
  setPlaying: (playing: boolean) => void
  togglePlaying: () => void
  setDaySpeed: (speed: number) => void
  setQuality: (quality: QualityLevel) => void
  setCameraMode: (mode: CameraMode) => void
  toggleCameraMode: () => void
  setUiVisible: (visible: boolean) => void
  toggleUi: () => void
  setSettingsOpen: (open: boolean) => void
  setAudioEnabled: (enabled: boolean) => void
  toggleAudio: () => void
  setVolume: (volume: number) => void
  setHeadBob: (enabled: boolean) => void
  setMouseSensitivity: (value: number) => void
  setInvertY: (value: boolean) => void
  setShowStats: (value: boolean) => void
  setPetals: (value: boolean) => void
  setReducedEffects: (value: boolean) => void
  setWorld: (world: WorldId) => void
  toggleWorld: () => void
  /** Sword in hand (true) or sheathed on the back. */
  swordDrawn: boolean
  setCharacter: (character: CharacterId) => void
  toggleCharacter: () => void
  setViewMode: (mode: ViewMode) => void
  toggleView: () => void
  setCameraDistance: (metres: number) => void
  setSwordDrawn: (drawn: boolean) => void
  toggleSword: () => void
  enter: () => void
  setPointerLocked: (locked: boolean) => void
  setInputMode: (mode: InputMode) => void
}

const wrapHour = (h: number) => ((h % 24) + 24) % 24
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))

/** Default start: late golden hour, so the first minutes flow into sunset and night. */
export const DEFAULT_START_HOUR = 17.4
/** 24 in-game hours in 20 real minutes. */
export const DEFAULT_DAY_SPEED = 24 / (20 * 60)
/** Third-person camera distance (m). */
export const DEFAULT_CAMERA_DISTANCE = 3.4

export const useGardenStore = create<GardenState>()(
  persist(
    (set, get) => ({
      // persisted settings
      quality: detectDefaultQuality(),
      daySpeed: DEFAULT_DAY_SPEED,
      volume: 0.7,
      headBob: true,
      mouseSensitivity: 1,
      invertY: false,
      showStats: startup.debug,
      petals: true,
      reducedEffects: false,
      character: startup.char ?? 'male',
      viewMode: startup.view ?? 'third',
      cameraDistance: DEFAULT_CAMERA_DISTANCE,

      // session state
      swordDrawn: startup.sword !== 'sheathed',
      timeOfDay: startup.time ?? DEFAULT_START_HOUR,
      world: startup.world ?? 'garden',
      isPlaying: !startup.freeze,
      cameraMode: startup.mode ?? 'explore',
      uiVisible: startup.ui ?? true,
      settingsOpen: false,
      audioEnabled: startup.audio ?? true,
      hasEntered: startup.capture,
      pointerLocked: false,
      inputMode: detectInputMode(),

      setTimeOfDay: (hour) => set({ timeOfDay: wrapHour(hour) }),
      advanceTime: (deltaHours) => set({ timeOfDay: wrapHour(get().timeOfDay + deltaHours) }),
      setPlaying: (playing) => set({ isPlaying: playing }),
      togglePlaying: () => set({ isPlaying: !get().isPlaying }),
      setDaySpeed: (speed) => set({ daySpeed: clamp(speed, 0, 2) }),
      setQuality: (quality) => set({ quality }),
      setCameraMode: (mode) => set({ cameraMode: mode }),
      toggleCameraMode: () => set({ cameraMode: get().cameraMode === 'explore' ? 'cinematic' : 'explore' }),
      setUiVisible: (visible) => set({ uiVisible: visible }),
      toggleUi: () => set({ uiVisible: !get().uiVisible }),
      setSettingsOpen: (open) => set({ settingsOpen: open }),
      setAudioEnabled: (enabled) => set({ audioEnabled: enabled }),
      toggleAudio: () => set({ audioEnabled: !get().audioEnabled }),
      setVolume: (volume) => set({ volume: clamp(volume, 0, 1) }),
      setHeadBob: (enabled) => set({ headBob: enabled }),
      setMouseSensitivity: (value) => set({ mouseSensitivity: clamp(value, 0.1, 4) }),
      setInvertY: (value) => set({ invertY: value }),
      setShowStats: (value) => set({ showStats: value }),
      setPetals: (value) => set({ petals: value }),
      setReducedEffects: (value) => set({ reducedEffects: value }),
      setWorld: (world) => set({ world }),
      toggleWorld: () => set({ world: get().world === 'garden' ? 'inverted' : 'garden' }),
      setCharacter: (character) => set({ character }),
      toggleCharacter: () => set({ character: get().character === 'male' ? 'female' : 'male' }),
      setViewMode: (mode) => set({ viewMode: mode }),
      toggleView: () => set({ viewMode: get().viewMode === 'third' ? 'first' : 'third' }),
      setCameraDistance: (metres) => set({ cameraDistance: clamp(Number.isFinite(metres) ? metres : DEFAULT_CAMERA_DISTANCE, 1.2, 8) }),
      setSwordDrawn: (drawn) => set({ swordDrawn: drawn }),
      toggleSword: () => set({ swordDrawn: !get().swordDrawn }),
      enter: () => set({ hasEntered: true }),
      setPointerLocked: (locked) => set({ pointerLocked: locked }),
      setInputMode: (mode) => {
        if (get().inputMode !== mode) set({ inputMode: mode })
      },
    }),
    {
      name: 'endless-garden-settings',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s): Partial<GardenSettings> => ({
        quality: s.quality,
        daySpeed: s.daySpeed,
        volume: s.volume,
        headBob: s.headBob,
        mouseSensitivity: s.mouseSensitivity,
        invertY: s.invertY,
        petals: s.petals,
        reducedEffects: s.reducedEffects,
        character: s.character,
        viewMode: s.viewMode,
        cameraDistance: s.cameraDistance,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<GardenSettings>
        const merged = { ...current, ...p }
        if (!isQualityLevel(merged.quality)) merged.quality = current.quality
        // URL overrides always win over persisted settings (deep links, QA captures).
        if (startup.quality) merged.quality = startup.quality
        if (merged.character !== 'male' && merged.character !== 'female') merged.character = current.character
        if (merged.viewMode !== 'third' && merged.viewMode !== 'first') merged.viewMode = current.viewMode
        if (startup.char) merged.character = startup.char
        if (startup.view) merged.viewMode = startup.view
        // QA captures never inherit a remembered character/perspective
        if (startup.capture && !startup.char) merged.character = 'male'
        if (startup.capture && !startup.view) merged.viewMode = 'third'
        if (startup.capture) merged.showStats = startup.debug
        if (!Number.isFinite(merged.cameraDistance) || startup.capture) merged.cameraDistance = current.cameraDistance
        merged.cameraDistance = clamp(merged.cameraDistance, 1.2, 8)
        return merged
      },
    },
  ),
)

/** Non-reactive accessor for per-frame code. */
export const gardenStore = useGardenStore
