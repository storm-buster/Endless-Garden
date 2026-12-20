import { useEffect, useState } from 'react'
import { useGardenStore } from '../../stores/useGardenStore'

/**
 * Brief control hints after entering (they fade away by themselves), and a gentle
 * "Click to look around" reminder when the mouse is released with Esc.
 */
const SHOW_MS = 7500
const RELOCK_HINT_MS = 4200

function Key({ children }: { children: string }) {
  return <kbd className="eg-key">{children}</kbd>
}

export function Hints({ entered }: { entered: boolean }) {
  const touch = useGardenStore((s) => s.inputMode === 'touch')
  const locked = useGardenStore((s) => s.pointerLocked)
  const cinematic = useGardenStore((s) => s.cameraMode === 'cinematic')
  const [intro, setIntro] = useState(false)
  const [relock, setRelock] = useState(false)
  const [wasLocked, setWasLocked] = useState(false)

  useEffect(() => {
    if (!entered) return
    const show = window.setTimeout(() => setIntro(true), 900)
    const hide = window.setTimeout(() => setIntro(false), 900 + SHOW_MS)
    return () => {
      window.clearTimeout(show)
      window.clearTimeout(hide)
    }
  }, [entered])

  // remember that the pointer was locked once, then remind after an unlock
  useEffect(() => {
    if (locked) {
      setWasLocked(true)
      setRelock(false)
      return
    }
    if (!wasLocked || touch) return
    setRelock(true)
    const id = window.setTimeout(() => setRelock(false), RELOCK_HINT_MS)
    return () => window.clearTimeout(id)
  }, [locked, wasLocked, touch])

  const showRelock = relock && !intro && !cinematic

  return (
    <>
      <div className="eg-hints" data-show={intro || undefined} aria-hidden={!intro}>
        {touch ? (
          <p className="eg-hints__line">
            <span>Left thumb · walk</span>
            <span>Drag · look around</span>
            <span>Camera button · drift through the garden</span>
          </p>
        ) : (
          <>
            <p className="eg-hints__line">
              <span>
                <Key>W</Key>
                <Key>A</Key>
                <Key>S</Key>
                <Key>D</Key> walk
              </span>
              <span>
                <Key>Shift</Key> run · sprint
              </span>
              <span>
                <Key>Space</Key> jump
              </span>
              <span>mouse · orbit</span>
              <span>wheel · zoom</span>
            </p>
            <p className="eg-hints__line eg-hints__line--soft">
              <span>
                <Key>C</Key> character
              </span>
              <span>
                <Key>V</Key> view
              </span>
              <span>
                <Key>H</Key> sword
              </span>
              <span>
                <Key>K</Key> cinematic
              </span>
              <span>
                <Key>I</Key> inverted world
              </span>
              <span>
                <Key>U</Key> hide interface
              </span>
              <span>
                <Key>F</Key> fullscreen
              </span>
              <span>
                <Key>Esc</Key> free the cursor
              </span>
            </p>
          </>
        )}
      </div>
      <div className="eg-hints eg-hints--relock" data-show={showRelock || undefined} aria-hidden={!showRelock}>
        <p className="eg-hints__line eg-hints__line--soft">
          <span>Click the garden to look around</span>
        </p>
      </div>
    </>
  )
}
