import { useEffect, useId, useRef, type ChangeEvent, type RefObject } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useGardenStore } from '../../stores/useGardenStore'
import { QUALITY_LEVELS, QUALITY_PRESETS } from '../../config/quality'
import { DAY_LENGTH_STOPS, daySpeedForMinutes, formatDayLength, nearestDayLengthIndex } from './timeline'

/**
 * The small settings popover above the bar: quality, day length, volume, look
 * sensitivity, and four switches. Closes on Esc (global key handler), on a click
 * outside, or with the settings button.
 */
interface SwitchProps {
  label: string
  checked: boolean
  onChange: (value: boolean) => void
}

function Switch({ label, checked, onChange }: SwitchProps) {
  return (
    <button type="button" role="switch" aria-checked={checked} className="eg-switch" onClick={() => onChange(!checked)}>
      <span className="eg-switch__label">{label}</span>
      <span className="eg-switch__track" aria-hidden="true">
        <span className="eg-switch__knob" />
      </span>
    </button>
  )
}

interface RangeRowProps {
  label: string
  min: number
  max: number
  step: number
  value: number
  display: string
  onChange: (value: number) => void
}

function RangeRow({ label, min, max, step, value, display, onChange }: RangeRowProps) {
  const id = useId()
  const pct = ((value - min) / (max - min)) * 100
  return (
    <div className="eg-pop__row">
      <label className="eg-pop__label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="eg-range"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={display}
        style={{ ['--fill' as string]: `${pct}%` }}
        onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(Number(e.target.value))}
      />
      <output className="eg-pop__value" htmlFor={id}>
        {display}
      </output>
    </div>
  )
}

export function SettingsPopover({ id, onClose, anchorRef }: { id: string; onClose: () => void; anchorRef: RefObject<HTMLElement | null> }) {
  // only the settings fields: the throttled time updates must not re-render the popover
  const s = useGardenStore(
    useShallow((st) => ({
      quality: st.quality,
      daySpeed: st.daySpeed,
      volume: st.volume,
      mouseSensitivity: st.mouseSensitivity,
      cameraDistance: st.cameraDistance,
      headBob: st.headBob,
      invertY: st.invertY,
      petals: st.petals,
      reducedEffects: st.reducedEffects,
      showStats: st.showStats,
      inputMode: st.inputMode,
      setQuality: st.setQuality,
      setDaySpeed: st.setDaySpeed,
      setVolume: st.setVolume,
      setMouseSensitivity: st.setMouseSensitivity,
      setCameraDistance: st.setCameraDistance,
      setHeadBob: st.setHeadBob,
      setInvertY: st.setInvertY,
      setPetals: st.setPetals,
      setReducedEffects: st.setReducedEffects,
      setShowStats: st.setShowStats,
    })),
  )
  const ref = useRef<HTMLDivElement>(null)

  // close on outside pointer (the canvas handler also closes it)
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null
      if (!t) return
      if (ref.current?.contains(t) || anchorRef.current?.contains(t)) return
      onClose()
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [onClose, anchorRef])

  const dayIndex = nearestDayLengthIndex(s.daySpeed)
  const touch = s.inputMode === 'touch'

  return (
    <div className="eg-pop" id={id} role="dialog" aria-label="Settings" ref={ref}>
      <div className="eg-pop__row eg-pop__row--stack">
        <span className="eg-pop__label" id={`${id}-quality`}>
          Quality
        </span>
        <div className="eg-seg" role="radiogroup" aria-labelledby={`${id}-quality`}>
          {QUALITY_LEVELS.map((q) => (
            <button
              key={q}
              type="button"
              role="radio"
              aria-checked={s.quality === q}
              className="eg-seg__item"
              onClick={() => s.setQuality(q)}
            >
              {QUALITY_PRESETS[q].label}
            </button>
          ))}
        </div>
      </div>

      <RangeRow
        label="Day length"
        min={0}
        max={DAY_LENGTH_STOPS.length - 1}
        step={1}
        value={dayIndex}
        display={formatDayLength(DAY_LENGTH_STOPS[dayIndex])}
        onChange={(i) => s.setDaySpeed(daySpeedForMinutes(DAY_LENGTH_STOPS[i]))}
      />
      <RangeRow
        label="Volume"
        min={0}
        max={1}
        step={0.01}
        value={s.volume}
        display={`${Math.round(s.volume * 100)}%`}
        onChange={s.setVolume}
      />
      <RangeRow
        label={touch ? 'Look speed' : 'Mouse speed'}
        min={0.25}
        max={3}
        step={0.05}
        value={Math.min(3, Math.max(0.25, s.mouseSensitivity))}
        display={`${s.mouseSensitivity.toFixed(2)}×`}
        onChange={s.setMouseSensitivity}
      />
      <RangeRow
        label="Camera distance"
        min={1.2}
        max={8}
        step={0.1}
        value={Math.min(8, Math.max(1.2, s.cameraDistance))}
        display={`${s.cameraDistance.toFixed(1)} m`}
        onChange={s.setCameraDistance}
      />

      <div className="eg-pop__switches">
        <Switch label="Head bob" checked={s.headBob} onChange={s.setHeadBob} />
        <Switch label="Invert look" checked={s.invertY} onChange={s.setInvertY} />
        <Switch label="Drifting petals" checked={s.petals} onChange={s.setPetals} />
        <Switch label="Reduced effects" checked={s.reducedEffects} onChange={s.setReducedEffects} />
        <Switch label="Show stats" checked={s.showStats} onChange={s.setShowStats} />
      </div>
    </div>
  )
}
