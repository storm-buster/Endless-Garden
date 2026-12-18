import { useEffect, useMemo, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { gardenStore } from '../../stores/useGardenStore'
import { timeState } from '../../systems/time/timeState'
import { formatHour } from '../../utils/math'
import { addUiFrame } from './uiLoop'
import { MarkerGlyph } from './Icons'
import {
  TIMELINE_MARKERS,
  dayGradientCss,
  fractionToHour,
  hourToFraction,
  partOfDay,
  snapHour,
  stepHourForKey,
} from './timeline'

/**
 * Continuous 24-hour slider with sunrise / noon / sunset / midnight markers and the
 * HH:MM readout. Thumb and readout follow `timeState.hour` through the shared rAF
 * loop (no React re-render per frame). Dragging writes the store, which the
 * EnvironmentController adopts on the next frame, so the whole garden follows live.
 */
const SNAP_PX = 6

export function TimeSlider() {
  const trackRef = useRef<HTMLDivElement>(null)
  const railRef = useRef<HTMLDivElement>(null)
  const readoutRef = useRef<HTMLSpanElement>(null)
  const drag = useRef({ id: -1, hour: 0 })
  const gradient = useMemo(() => dayGradientCss(), [])

  useEffect(() => {
    let lastText = ''
    let lastFraction = -1
    return addUiFrame(() => {
      const hour = drag.current.id >= 0 ? drag.current.hour : timeState.hour
      const f = hourToFraction(hour)
      if (railRef.current && Math.abs(f - lastFraction) > 1e-5) {
        lastFraction = f
        railRef.current.style.transform = `translate3d(${(f * 100).toFixed(3)}%, 0, 0)`
      }
      const text = formatHour(hour)
      if (text !== lastText) {
        lastText = text
        if (readoutRef.current) readoutRef.current.textContent = text
        const track = trackRef.current
        if (track) {
          track.setAttribute('aria-valuenow', hour.toFixed(2))
          track.setAttribute('aria-valuetext', `${text}, ${partOfDay(hour)}`)
        }
      }
    })
  }, [])

  const hourAt = (clientX: number): number => {
    const el = trackRef.current
    if (!el) return timeState.hour
    const r = el.getBoundingClientRect()
    const width = Math.max(1, r.width)
    const hour = fractionToHour((clientX - r.left) / width)
    return snapHour(hour, (SNAP_PX / width) * 24)
  }

  const apply = (hour: number) => {
    drag.current.hour = hour
    gardenStore.getState().setTimeOfDay(hour)
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.stopPropagation()
    drag.current.id = e.pointerId
    e.currentTarget.setPointerCapture(e.pointerId)
    e.currentTarget.dataset.dragging = 'true'
    apply(hourAt(e.clientX))
  }

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current.id !== e.pointerId) return
    apply(hourAt(e.clientX))
  }

  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current.id !== e.pointerId) return
    drag.current.id = -1
    delete e.currentTarget.dataset.dragging
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = stepHourForKey(timeState.hour, e.key, e.shiftKey)
    if (next === undefined) return
    e.preventDefault()
    e.stopPropagation()
    timeState.hour = next
    gardenStore.getState().setTimeOfDay(next)
  }

  return (
    <div className="eg-timegroup">
      <span className="eg-time" ref={readoutRef} aria-hidden="true">
        {formatHour(timeState.hour)}
      </span>
      <div
        ref={trackRef}
        className="eg-timeline"
        role="slider"
        tabIndex={0}
        aria-label="Time of day"
        aria-valuemin={0}
        aria-valuemax={24}
        aria-valuenow={Number(timeState.hour.toFixed(2))}
        aria-valuetext={`${formatHour(timeState.hour)}, ${partOfDay(timeState.hour)}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onMouseDown={(e) => e.preventDefault()}
        onKeyDown={onKeyDown}
      >
        <div className="eg-timeline__track" style={{ backgroundImage: gradient }} />
        {TIMELINE_MARKERS.map((m, i) => (
          <span
            key={i}
            className={`eg-timeline__marker eg-timeline__marker--${m.kind}${i === 0 ? ' is-start' : ''}${i === TIMELINE_MARKERS.length - 1 ? ' is-end' : ''}`}
            style={{ left: `${(m.hour / 24) * 100}%` }}
            title={`${m.label} · ${formatHour(m.hour % 24)}`}
          >
            <MarkerGlyph kind={m.kind} />
          </span>
        ))}
        <div className="eg-timeline__rail" ref={railRef}>
          <span className="eg-timeline__thumb" />
        </div>
      </div>
    </div>
  )
}
