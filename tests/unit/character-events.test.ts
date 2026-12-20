import { describe, expect, it } from 'vitest'
import { characterEvents, characterState, type CharacterEvent } from '../../src/systems/character/characterState'

const RING = characterEvents.ring.length

function collect(cursor: number): { events: CharacterEvent[]; cursor: number } {
  const events: CharacterEvent[] = []
  // copy: the ring slots are reused by later emits
  const next = characterEvents.read(cursor, (e) => events.push({ ...e }))
  return { events, cursor: next }
}

describe('characterEvents ring', () => {
  it('is a fixed ring of 64 preallocated slots', () => {
    expect(RING).toBe(64)
    const slots = [...characterEvents.ring]
    for (let i = 0; i < RING * 2 + 5; i++) characterEvents.emit('step', i)
    expect(characterEvents.ring.length).toBe(RING)
    characterEvents.ring.forEach((e, i) => expect(e).toBe(slots[i])) // no new objects
  })

  it('delivers new events oldest first with all fields, and advances the cursor', () => {
    let cursor = characterEvents.seq
    expect(collect(cursor).events).toEqual([])
    characterEvents.emit('jump', 1.5, 1, 2, 3)
    characterEvents.emit('land', 2.5, 4, 5, 6, 0.75, 1, 'soft')
    characterEvents.emit('switchStart', 3, 0, 0, 0, 1, 0, 'female')
    const r = collect(cursor)
    expect(r.cursor).toBe(cursor + 3)
    expect(r.events.map((e) => e.type)).toEqual(['jump', 'land', 'switchStart'])
    expect(r.events.map((e) => e.seq)).toEqual([cursor, cursor + 1, cursor + 2])
    expect(r.events[0]).toMatchObject({ time: 1.5, x: 1, y: 2, z: 3, strength: 1, foot: 0, tag: '' })
    expect(r.events[1]).toMatchObject({ time: 2.5, x: 4, y: 5, z: 6, strength: 0.75, foot: 1, tag: 'soft' })
    expect(r.events[2].tag).toBe('female')
    cursor = r.cursor
    expect(collect(cursor).events.length).toBe(0)
    // two independent consumers each see everything
    characterEvents.emit('swordDraw', 4)
    expect(collect(cursor).events.map((e) => e.type)).toEqual(['swordDraw'])
    expect(collect(cursor).events.map((e) => e.type)).toEqual(['swordDraw'])
  })

  it('wraps around: a slow consumer gets the newest 64 events in order, never stale slots', () => {
    const cursor = characterEvents.seq
    const N = 150
    for (let i = 0; i < N; i++) characterEvents.emit(i % 2 ? 'step' : 'scuff', i, i, 0, 0, i, (i % 2) as 0 | 1)
    const r = collect(cursor)
    expect(r.cursor).toBe(cursor + N)
    expect(r.events.length).toBe(RING)
    r.events.forEach((e, k) => {
      const i = N - RING + k
      expect(e.seq).toBe(cursor + i)
      expect(e.strength).toBe(i)
      expect(e.type).toBe(i % 2 ? 'step' : 'scuff')
      expect(e.foot).toBe(i % 2)
    })
  })

  it('a consumer that is up to date after a wrap only sees what follows', () => {
    for (let i = 0; i < 70; i++) characterEvents.emit('step', i)
    const cursor = characterEvents.seq
    characterEvents.emit('awaken', 9, 0, 0, 0, 1)
    characterEvents.emit('corruptStage', 9.5, 0, 0, 0, 2, 0, 'in')
    const r = collect(cursor)
    expect(r.events.map((e) => e.type)).toEqual(['awaken', 'corruptStage'])
    expect(r.events[1]).toMatchObject({ strength: 2, tag: 'in' })
  })

  it('a cursor from the future (or a fresh consumer at seq) reads nothing', () => {
    const r = collect(characterEvents.seq + 10)
    expect(r.events.length).toBe(0)
    expect(r.cursor).toBe(characterEvents.seq)
  })
})

describe('characterState defaults', () => {
  it('starts as a celestial male, drawn sword, third person, visible', () => {
    expect(characterState.gender).toBe('male')
    expect(characterState.switching).toBe(false)
    expect(characterState.switchT).toBe(1)
    expect(characterState.corrupt).toBe(0)
    expect(characterState.swordInHand).toBe(true)
    expect(characterState.swordT).toBe(1)
    expect(characterState.view).toBe('third')
    expect(characterState.visible).toBe(true)
    expect(characterState.footPlanted).toEqual([true, true])
  })
})
