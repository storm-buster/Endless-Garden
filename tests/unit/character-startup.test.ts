import { beforeAll, describe, expect, it, vi } from 'vitest'
import { parseStartup } from '../../src/config/startup'

// in-memory localStorage so zustand's persist middleware is active under node
const storage = vi.hoisted(() => {
  const data = new Map<string, string>()
  const ls = {
    getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() {
      return data.size
    },
  }
  ;(globalThis as unknown as { localStorage: typeof ls }).localStorage = ls
  return { data, ls }
})

describe('startup: character debug parameters', () => {
  it('parses the full set', () => {
    const s = parseStartup('?char=female&view=first&charcam=180,10,3.5,1.4&charform=0.6&charpose=walk:0.3&charfade=0.5&sword=sheathed')
    expect(s.char).toBe('female')
    expect(s.view).toBe('first')
    expect(s.charCam).toEqual({ yawDeg: 180, pitchDeg: 10, dist: 3.5, height: 1.4 })
    expect(s.charForm).toBeCloseTo(0.6, 9)
    expect(s.charPose).toEqual({ name: 'walk', phase: 0.3 })
    expect(s.charFade).toBeCloseTo(0.5, 9)
    expect(s.sword).toBe('sheathed')
  })

  it('leaves everything undefined without parameters', () => {
    const s = parseStartup('')
    for (const k of ['char', 'view', 'charCam', 'charForm', 'charPose', 'charFade', 'sword'] as const) expect(s[k], k).toBeUndefined()
  })

  it('rejects unknown values and clamps ranges', () => {
    const s = parseStartup('?char=robot&view=side&charform=2&charfade=-1&sword=lost&charpose=')
    expect(s.char).toBeUndefined()
    expect(s.view).toBeUndefined()
    expect(s.charForm).toBe(1)
    expect(s.charFade).toBe(0)
    expect(s.sword).toBeUndefined()
    expect(s.charPose).toBeUndefined()
    expect(parseStartup('?charform=-3').charForm).toBe(0)
    expect(parseStartup('?charform=abc').charForm).toBeUndefined()
    expect(parseStartup('?charfade=7').charFade).toBe(1)
    expect(parseStartup('?sword=drawn').sword).toBe('drawn')
    expect(parseStartup('?char=male&view=third')).toMatchObject({ char: 'male', view: 'third' })
  })

  it('charcam: needs yaw,pitch,dist; defaults height; clamps the distance', () => {
    expect(parseStartup('?charcam=25,6,2.4,1.0').charCam).toEqual({ yawDeg: 25, pitchDeg: 6, dist: 2.4, height: 1 })
    expect(parseStartup('?charcam=25,6,2.4').charCam).toEqual({ yawDeg: 25, pitchDeg: 6, dist: 2.4, height: 1.2 })
    expect(parseStartup('?charcam=0,0,0.01,0.5').charCam?.dist).toBe(0.2)
    expect(parseStartup('?charcam=25,6').charCam).toBeUndefined()
    expect(parseStartup('?charcam=a,6,2').charCam).toBeUndefined()
    expect(parseStartup('?charcam=-170,-20,5,x').charCam).toEqual({ yawDeg: -170, pitchDeg: -20, dist: 5, height: 1.2 })
  })

  it('charpose: name with an optional phase', () => {
    expect(parseStartup('?charpose=bind').charPose).toEqual({ name: 'bind', phase: undefined })
    expect(parseStartup('?charpose=run:0.75').charPose).toEqual({ name: 'run', phase: 0.75 })
    expect(parseStartup('?charpose=walk:abc').charPose).toEqual({ name: 'walk', phase: undefined })
    expect(parseStartup('?charpose=look').charPose?.name).toBe('look')
  })

  it('character params coexist with the world / capture params', () => {
    const s = parseStartup('?capture=1&ui=0&audio=0&quality=high&time=17.5&world=inverted&worldt=4.2&char=female&view=first')
    expect(s).toMatchObject({ capture: true, ui: false, audio: false, quality: 'high', time: 17.5, world: 'inverted', worldT: 4.2, char: 'female', view: 'first' })
  })
})

describe('garden store: character settings', () => {
  type Store = typeof import('../../src/stores/useGardenStore').useGardenStore
  let store: Store

  beforeAll(async () => {
    store = (await import('../../src/stores/useGardenStore')).useGardenStore
  })

  it('defaults: male, third person, sword drawn', () => {
    const s = store.getState()
    expect(s.character).toBe('male')
    expect(s.viewMode).toBe('third')
    expect(s.swordDrawn).toBe(true)
  })

  it('toggleCharacter / toggleView / toggleSword flip and flip back', () => {
    const s = store.getState()
    s.toggleCharacter()
    expect(store.getState().character).toBe('female')
    store.getState().toggleCharacter()
    expect(store.getState().character).toBe('male')
    s.toggleView()
    expect(store.getState().viewMode).toBe('first')
    store.getState().toggleView()
    expect(store.getState().viewMode).toBe('third')
    s.toggleSword()
    expect(store.getState().swordDrawn).toBe(false)
    store.getState().toggleSword()
    expect(store.getState().swordDrawn).toBe(true)
    store.getState().setCharacter('female')
    store.getState().setViewMode('first')
    store.getState().setSwordDrawn(false)
    expect(store.getState()).toMatchObject({ character: 'female', viewMode: 'first', swordDrawn: false })
    store.getState().setCharacter('male')
    store.getState().setViewMode('third')
    store.getState().setSwordDrawn(true)
  })

  it('persists character and view mode (not the session sword state)', () => {
    const opts = store.persist.getOptions()
    const saved = opts.partialize!(store.getState()) as Record<string, unknown>
    expect(saved.character).toBe('male')
    expect(saved.viewMode).toBe('third')
    expect('swordDrawn' in saved).toBe(false)
    expect('world' in saved).toBe(false)
    store.getState().setCharacter('female')
    store.getState().setViewMode('first')
    const raw = storage.ls.getItem(opts.name!)
    expect(raw).toBeTruthy()
    const json = JSON.parse(raw!) as { state: Record<string, unknown> }
    expect(json.state.character).toBe('female')
    expect(json.state.viewMode).toBe('first')
    store.getState().setCharacter('male')
    store.getState().setViewMode('third')
  })

  it('merge restores a remembered choice and ignores garbage', () => {
    const merge = store.persist.getOptions().merge!
    const current = store.getState()
    const ok = merge({ character: 'female', viewMode: 'first' }, current) as typeof current
    expect(ok.character).toBe('female')
    expect(ok.viewMode).toBe('first')
    const bad = merge({ character: 'dragon', viewMode: 'top' }, current) as typeof current
    expect(bad.character).toBe(current.character)
    expect(bad.viewMode).toBe(current.viewMode)
  })
})
