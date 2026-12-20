import { useCallback, useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { gardenStore, useGardenStore } from '../../stores/useGardenStore'
import { fullscreenSupported, isFullscreen, onFullscreenChange, toggleFullscreen } from '../../systems/input/fullscreen'
import { unlockAudio } from '../../systems/audio/context'
import { TimeSlider } from './TimeSlider'
import { SettingsPopover } from './SettingsPopover'
import {
  CinematicIcon,
  ExitFullscreenIcon,
  FullscreenIcon,
  InvertedWorldIcon,
  MaidenIcon,
  PauseIcon,
  PlayIcon,
  SettingsIcon,
  SoundOffIcon,
  SoundOnIcon,
  ViewFirstIcon,
  ViewThirdIcon,
  WandererIcon,
} from './Icons'

/** The translucent bar: play/pause · HH:MM · 24 h slider · cinematic · sound · fullscreen · settings. */
export function ControlBar() {
  const { isPlaying, cameraMode, world, audioEnabled, settingsOpen, character, viewMode } = useGardenStore(
    useShallow((s) => ({
      isPlaying: s.isPlaying,
      cameraMode: s.cameraMode,
      world: s.world,
      audioEnabled: s.audioEnabled,
      settingsOpen: s.settingsOpen,
      character: s.character,
      viewMode: s.viewMode,
    })),
  )
  const [fullscreen, setFullscreen] = useState(isFullscreen)
  const [canFullscreen] = useState(fullscreenSupported)
  const settingsButton = useRef<HTMLButtonElement>(null)

  useEffect(() => onFullscreenChange(() => setFullscreen(isFullscreen())), [])

  const closeSettings = useCallback(() => gardenStore.getState().setSettingsOpen(false), [])

  const toggleAudio = () => {
    const s = gardenStore.getState()
    if (!s.audioEnabled) unlockAudio() // inside the click: allowed to start audio
    s.toggleAudio()
  }

  const cinematic = cameraMode === 'cinematic'
  const maiden = character === 'female'
  const travellerName = maiden ? 'Celestial Maiden' : 'Celestial Wanderer'
  const firstPerson = viewMode === 'first'

  return (
    <div className="eg-bar" role="group" aria-label="Garden controls">
      <button
        type="button"
        className="eg-btn"
        aria-label={isPlaying ? 'Pause the day' : 'Let the day flow'}
        title={isPlaying ? 'Pause time' : 'Play time'}
        onClick={() => gardenStore.getState().togglePlaying()}
      >
        {isPlaying ? <PauseIcon /> : <PlayIcon />}
      </button>

      <TimeSlider />

      <div className="eg-bar__actions">
        <button
          type="button"
          className="eg-btn eg-btn--traveller"
          data-traveller={character}
          aria-label="Switch character"
          title={`${travellerName}: switch character (C)`}
          onClick={() => gardenStore.getState().toggleCharacter()}
        >
          {maiden ? <MaidenIcon /> : <WandererIcon />}
        </button>
        <button
          type="button"
          className="eg-btn"
          aria-label="First-person view"
          aria-pressed={firstPerson}
          title={firstPerson ? 'Third-person view (V)' : 'First-person view (V)'}
          onClick={() => gardenStore.getState().toggleView()}
        >
          {firstPerson ? <ViewThirdIcon /> : <ViewFirstIcon />}
        </button>
        <button
          type="button"
          className="eg-btn"
          aria-label="Cinematic camera"
          aria-pressed={cinematic}
          title="Cinematic camera (K)"
          onClick={() => gardenStore.getState().toggleCameraMode()}
        >
          <CinematicIcon />
        </button>
        <button
          type="button"
          className="eg-btn eg-btn--world"
          aria-label="Inverted World"
          aria-pressed={world === 'inverted'}
          title={world === 'inverted' ? 'Return to the garden (I)' : 'Enter the Inverted World (I)'}
          onClick={() => gardenStore.getState().toggleWorld()}
        >
          <InvertedWorldIcon />
        </button>
        <button
          type="button"
          className="eg-btn"
          aria-label="Sound"
          aria-pressed={audioEnabled}
          title={audioEnabled ? 'Mute' : 'Sound on'}
          onClick={toggleAudio}
        >
          {audioEnabled ? <SoundOnIcon /> : <SoundOffIcon />}
        </button>
        {canFullscreen && (
          <button
            type="button"
            className="eg-btn"
            aria-label="Fullscreen"
            aria-pressed={fullscreen}
            title="Fullscreen (F)"
            onClick={toggleFullscreen}
          >
            {fullscreen ? <ExitFullscreenIcon /> : <FullscreenIcon />}
          </button>
        )}
        <div className="eg-bar__settings">
          <button
            ref={settingsButton}
            type="button"
            className="eg-btn"
            aria-label="Settings"
            aria-expanded={settingsOpen}
            aria-controls="eg-settings"
            aria-haspopup="dialog"
            title="Settings"
            onClick={() => gardenStore.getState().setSettingsOpen(!settingsOpen)}
          >
            <SettingsIcon />
          </button>
          {settingsOpen && <SettingsPopover id="eg-settings" onClose={closeSettings} anchorRef={settingsButton} />}
        </div>
      </div>
    </div>
  )
}
