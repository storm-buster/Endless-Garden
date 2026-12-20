/** Minimal line icons (24 × 24 grid, currentColor). Decorative: always aria-hidden. */
import type { ReactNode } from 'react'

function Svg({ children, size = 20 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      className="eg-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  )
}

export function PlayIcon() {
  return (
    <Svg>
      <path d="M8.5 6.2v11.6a.6.6 0 0 0 .9.5l9-5.8a.6.6 0 0 0 0-1L9.4 5.7a.6.6 0 0 0-.9.5Z" fill="currentColor" stroke="none" />
    </Svg>
  )
}

export function PauseIcon() {
  return (
    <Svg>
      <rect x="7" y="6" width="3.2" height="12" rx="1.1" fill="currentColor" stroke="none" />
      <rect x="13.8" y="6" width="3.2" height="12" rx="1.1" fill="currentColor" stroke="none" />
    </Svg>
  )
}

export function SoundOnIcon() {
  return (
    <Svg>
      <path d="M4.5 9.5h3l4.5-3.8v12.6l-4.5-3.8h-3z" />
      <path d="M15.5 9.2a4 4 0 0 1 0 5.6" />
      <path d="M18 6.8a7.4 7.4 0 0 1 0 10.4" />
    </Svg>
  )
}

export function SoundOffIcon() {
  return (
    <Svg>
      <path d="M4.5 9.5h3l4.5-3.8v12.6l-4.5-3.8h-3z" />
      <path d="M16 9.5l5 5M21 9.5l-5 5" />
    </Svg>
  )
}

export function FullscreenIcon() {
  return (
    <Svg>
      <path d="M4.5 9V5.8c0-.7.6-1.3 1.3-1.3H9M15 4.5h3.2c.7 0 1.3.6 1.3 1.3V9M19.5 15v3.2c0 .7-.6 1.3-1.3 1.3H15M9 19.5H5.8c-.7 0-1.3-.6-1.3-1.3V15" />
    </Svg>
  )
}

export function ExitFullscreenIcon() {
  return (
    <Svg>
      <path d="M9 4.5V8c0 .6-.4 1-1 1H4.5M19.5 9H16c-.6 0-1-.4-1-1V4.5M15 19.5V16c0-.6.4-1 1-1h3.5M4.5 15H8c.6 0 1 .4 1 1v3.5" />
    </Svg>
  )
}

/** A gentle camera path: the cinematic glide. */
export function CinematicIcon() {
  return (
    <Svg>
      <rect x="3.5" y="7" width="11.5" height="10" rx="2.2" />
      <path d="M15 10.6l4.6-2.6c.4-.2.9.1.9.5v7c0 .4-.5.7-.9.5L15 13.4" />
    </Svg>
  )
}

/** A horizon with the land and its upside-down reflection: the Inverted World. */
export function InvertedWorldIcon() {
  return (
    <Svg>
      <path d="M3.5 12h17" />
      <path d="M5 12c1.6-3.4 3.6-5.2 6-5.2 2.1 0 3.6 1.3 4.6 2.7.7-.6 1.5-.9 2.4-.9" />
      <path d="M5 12c1.6 3.4 3.6 5.2 6 5.2 2.1 0 3.6-1.3 4.6-2.7.7.6 1.5.9 2.4.9" strokeDasharray="1.6 1.9" />
      <circle cx="16.6" cy="5.4" r="1.3" fill="currentColor" stroke="none" />
    </Svg>
  )
}

export function SettingsIcon() {
  return (
    <Svg>
      <path d="M4.5 7.5h9M17.5 7.5h2M4.5 16.5h2M10.5 16.5h9" />
      <circle cx="15.5" cy="7.5" r="2" />
      <circle cx="8.5" cy="16.5" r="2" />
    </Svg>
  )
}

/** Tiny timeline glyphs (12 px). */
export function MarkerGlyph({ kind }: { kind: 'moon' | 'sunrise' | 'noon' | 'golden' | 'sunset' }) {
  const common = {
    width: 12,
    height: 12,
    viewBox: '0 0 12 12',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.1,
    strokeLinecap: 'round' as const,
    'aria-hidden': true,
    focusable: false,
  }
  switch (kind) {
    case 'moon':
      return (
        <svg {...common}>
          <path d="M8.6 8.2A3.6 3.6 0 0 1 4.2 3a3.7 3.7 0 1 0 4.4 5.2Z" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'noon':
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="2" fill="currentColor" stroke="none" />
          <path d="M6 1.2v1.2M6 9.6v1.2M1.2 6h1.2M9.6 6h1.2M2.6 2.6l.8.8M8.6 8.6l.8.8M2.6 9.4l.8-.8M8.6 3.4l.8-.8" />
        </svg>
      )
    case 'golden':
      return (
        <svg {...common}>
          <circle cx="6" cy="7.4" r="2" fill="currentColor" stroke="none" />
          <path d="M1.2 10.2h9.6M6 2.4v1.3M2.7 4.1l.9.9M9.3 4.1l-.9.9" />
        </svg>
      )
    case 'sunrise':
    case 'sunset':
      return (
        <svg {...common}>
          <path d="M3 8.6a3 3 0 0 1 6 0" />
          <path d="M1.2 10.2h9.6" />
          {kind === 'sunrise' ? <path d="M6 1.4v2.8M4.8 2.6 6 1.4l1.2 1.2" /> : <path d="M6 1.4v2.8M4.8 3 6 4.2 7.2 3" />}
        </svg>
      )
  }
}

/** Celestial Wanderer: a four-pointed star inside a thin ring (sun emblem). */
export function WandererIcon() {
  return (
    <Svg>
      <circle cx="12" cy="12" r="8.6" strokeWidth={1.1} opacity={0.7} />
      <path d="M12 5.2c.5 3.6 1.7 5.6 5.4 6.8-3.7 1.2-4.9 3.2-5.4 6.8-.5-3.6-1.7-5.6-5.4-6.8 3.7-1.2 4.9-3.2 5.4-6.8Z" fill="currentColor" stroke="none" />
    </Svg>
  )
}

/** Celestial Maiden: a crescent moon cradling a small star. */
export function MaidenIcon() {
  return (
    <Svg>
      <path d="M15.6 4.6a7.8 7.8 0 1 0 3.8 12.2 6.4 6.4 0 0 1-3.8-12.2Z" fill="currentColor" stroke="none" opacity={0.92} />
      <path d="M17.2 7.2l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5.5-1.3Z" fill="currentColor" stroke="none" />
    </Svg>
  )
}

/** Third-person view: a small figure inside an orbit. */
export function ViewThirdIcon() {
  return (
    <Svg>
      <circle cx="12" cy="7.4" r="2" />
      <path d="M12 9.8v5.4M9.4 18.6l2.6-3.4 2.6 3.4M9.2 12h5.6" />
      <path d="M4.2 13.6c-.6 2.6 3.2 4.6 7.8 4.6s8.4-2 7.8-4.6" strokeWidth={1.1} opacity={0.65} />
    </Svg>
  )
}

/** First-person view: an eye. */
export function ViewFirstIcon() {
  return (
    <Svg>
      <path d="M2.8 12s3.4-6 9.2-6 9.2 6 9.2 6-3.4 6-9.2 6-9.2-6-9.2-6Z" />
      <circle cx="12" cy="12" r="2.6" />
    </Svg>
  )
}