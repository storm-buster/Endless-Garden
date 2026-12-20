import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import {
  AdditiveBlending,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  Points,
  PointsMaterial,
  ShaderMaterial,
  Vector2,
  Vector3,
  Vector4,
} from 'three'
import { FRAME_PRIORITY } from '../../config/frame'
import { useQuality } from '../../hooks/useQuality'
import { useSubsystemReady } from '../../hooks/useSubsystemReady'
import { sharedUniforms, withSharedUniforms } from '../../systems/lighting/sharedUniforms'
import { activeCount, createFireflyData, effectiveActivity, ffWorld, type FireflyData } from '../../systems/effects/fireflyModel'
import { FireflyLightPicker } from '../../systems/effects/fireflyLights'
import { fireflyFragmentShader, fireflyVertexShader } from '../../shaders/particles/fireflyShaders'
import { worldUniforms } from '../../systems/world/worldUniforms'
import { worldState } from '../../systems/world/worldState'
import { interactionUniforms } from '../../systems/character/interaction/interactionUniforms'
import { avoidLights } from '../../systems/character/interaction/avoid'
import { srgb } from '../../utils/color'
import { compileForComposer } from '../../utils/warmup'

/**
 * Fireflies — the signature of the garden at night.
 *
 * GPU: one instanced billboard per firefly; flight, blink, clustering, emergence and
 * wind drift are evaluated in the vertex shader from static seeds + uTime (see
 * shaders/particles/fireflyModel.glsl). The field wraps around the camera in nested
 * layers (dense near tile + progressively larger, sparser far tiles), so it never ends.
 * Particles are sorted by emergence threshold: only the first `activeCount(activity)`
 * instances are drawn, none by day.
 *
 * CPU: the light picker evaluates the same model (systems/effects/fireflyModel.ts) for
 * nearby candidates and feeds the brightest ones to `uFireflyLights`, so flowers glow
 * softly around them.
 *
 * Debug: `?fxdebug=1` draws magenta markers at the light proxies and logs the picker cost;
 * add `&fxgpu=1` (GPU time of the draw), `&fxab=all|mesh|lights` (in-session A/B frame
 * cost), `&fxlightgain=N` (light proxy gain) or `&fxcount=N` (cap the drawn instances).
 *
 * Inverted World (see the second half of fireflyModel.glsl): dim crimson fireflies and pale
 * floating lights, irregular blinking, lockstep groups, vanishing groups, watching pairs,
 * gatherings round the viewer and the mass freeze. The model runs on `uFfClock`, a clock that
 * equals uTime until a freeze happens, stands still while frozen and resumes without a jump.
 * Freezes come from the event manager (uInvFlies.x, uInvGaze.z) and from a rare schedule of
 * our own in the settled Inverted World; the transition's hush slows the clock as well.
 * Debug: `?flyfreeze=1` freezes 3 s after load for 5 s (`?flyfreeze=start,duration` in s),
 * `?flygather=1` gathers the lights round the viewer 3 s after load for 12 s (same syntax);
 * console: `window.__fireflies.{freeze(s), gather(s), state()}`.
 */
const PALETTE = [srgb('#d4ff60'), srgb('#f2e27a'), srgb('#ffbe55')] as const
/** Inverted World sprite colours: crimson, pale cold white, muted burgundy */
const INV_PALETTE = [srgb('#ff2244'), srgb('#dfe6f4'), srgb('#a3123a')] as const
/** their light on the flowers (crimson lifted so the red stays readable on dark petals) */
const INV_LIGHT_PALETTE = [srgb('#ff2a48'), srgb('#e4ecff'), srgb('#c01a3c')] as const

const QUERY = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null

function parseWindow(key: string, start: number, duration: number): [number, number] | null {
  const v = QUERY?.get(key)
  if (!v || v === '0') return null
  const parts = v.split(',').map(Number)
  if (parts.length === 2 && parts.every(Number.isFinite)) return [parts[0], parts[1]]
  return [start, duration]
}
/** debug: `?flyfreeze=1` (3 s after load, for 5 s) or `?flyfreeze=start,duration` */
const DEBUG_FREEZE = parseWindow('flyfreeze', 3, 5)
/** debug: `?flygather=1` (3 s after load, for 12 s) or `?flygather=start,duration` */
const DEBUG_GATHER = parseWindow('flygather', 3, 12)

/** The firefly clock: freeze and gather state (CPU side of uFfClock / uFfInv). */
interface FlyClock {
  /** seconds the clock has stood still in total (clock = uTime - frozen) */
  frozen: number
  /** current freeze amount 0..1 (eased: a sudden stop, a gentler restart) */
  freeze: number
  /** own gather amount 0..1 (eased) */
  gather: number
  /** own schedule (settled Inverted World only): next freeze / gather start and their end */
  nextFreeze: number
  freezeEnd: number
  nextGather: number
  gatherEnd: number
  /** console overrides: end times (uTime) */
  manualFreezeEnd: number
  manualGatherEnd: number
  /** for the debug log */
  wasFrozen: boolean
}

function createFlyClock(): FlyClock {
  return {
    frozen: 0,
    freeze: 0,
    gather: 0,
    nextFreeze: -1,
    freezeEnd: -1,
    nextGather: -1,
    gatherEnd: -1,
    manualFreezeEnd: -1,
    manualGatherEnd: -1,
    wasFrozen: false,
  }
}

/** Own schedule in the settled Inverted World: rare mass freezes and gatherings. */
const FREEZE_GAP: [number, number] = [70, 160]
const FREEZE_LENGTH: [number, number] = [2.5, 5]
const GATHER_GAP: [number, number] = [110, 240]
const GATHER_LENGTH: [number, number] = [14, 22]
/** the transition's hush slows the lights down (life stops) */
const HUSH_SLOW = 0.55

function between([lo, hi]: [number, number]): number {
  return lo + (hi - lo) * Math.random()
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/**
 * Advances the firefly clock by `dt` real seconds (uTime = `now`) and writes the inverted
 * inputs of the model: `ffWorld` (CPU twin) and `uFfInv` (GPU). Returns the model clock.
 */
function stepFlyClock(c: FlyClock, now: number, dt: number, inv: Vector4): number {
  const blend = worldState.blend
  const settled = blend >= 0.999 && !worldState.transitioning
  if (settled) {
    if (c.nextFreeze < 0) c.nextFreeze = now + between([25, 60])
    if (c.nextGather < 0) c.nextGather = now + between([45, 120])
    if (now >= c.nextFreeze) {
      c.freezeEnd = now + between(FREEZE_LENGTH)
      c.nextFreeze = c.freezeEnd + between(FREEZE_GAP)
    }
    if (now >= c.nextGather) {
      c.gatherEnd = now + between(GATHER_LENGTH)
      c.nextGather = c.gatherEnd + between(GATHER_GAP)
    }
  } else {
    c.nextFreeze = -1
    c.nextGather = -1
    c.freezeEnd = -1
    c.gatherEnd = -1
  }
  const inWindow = (w: [number, number] | null) => (w !== null && now >= w[0] && now < w[0] + w[1] ? 1 : 0)
  const fl = worldUniforms.uInvFlies.value
  const gaze = worldUniforms.uInvGaze.value
  // only where the Inverted World is: never freezes the garden
  const gate = smoothstep(0.5, 0.95, blend)
  const freezeTarget =
    gate *
    Math.max(
      Math.min(1, Math.max(0, fl.x)),
      Math.min(1, Math.max(0, gaze.z)),
      now < c.freezeEnd ? 1 : 0,
      now < c.manualFreezeEnd ? 1 : 0,
      inWindow(DEBUG_FREEZE),
    )
  // a sudden stop (~0.2 s), a slower restart (~0.7 s)
  const rate = freezeTarget > c.freeze ? 5 : 1.4
  c.freeze += Math.max(-rate * dt, Math.min(rate * dt, freezeTarget - c.freeze))
  const slow = Math.max(c.freeze, HUSH_SLOW * worldState.hush)
  c.frozen += dt * slow
  if (DEBUG_FREEZE && (c.freeze > 0.99) !== c.wasFrozen) {
    c.wasFrozen = c.freeze > 0.99
    console.warn(`[ff] mass freeze ${c.wasFrozen ? 'start' : 'end'} at ${now.toFixed(2)} s (clock ${(now - c.frozen).toFixed(2)} s)`)
  }

  const gatherTarget = Math.max(now < c.gatherEnd ? 1 : 0, now < c.manualGatherEnd ? 1 : 0, inWindow(DEBUG_GATHER))
  c.gather += Math.max(-dt / 5, Math.min(dt / 3.5, gatherTarget * gate - c.gather))
  const gather = blend > 0 ? Math.max(c.gather, Math.min(1, Math.max(0, fl.z))) : 0

  inv.set(gather, ffWorld.floor, c.freeze, 0)
  const ws = worldUniforms.uWorldState.value
  const wave = worldUniforms.uWorldWave.value
  const fx = worldUniforms.uWorldFx.value
  const at = worldUniforms.uInvFliesAt.value
  ffWorld.outer = ws.x
  ffWorld.inner = ws.y
  ffWorld.waveX = wave.x
  ffWorld.waveZ = wave.y
  ffWorld.waveR = wave.z
  ffWorld.waveW = wave.w
  ffWorld.fracture = fx.x
  ffWorld.reduced = fx.w
  ffWorld.day = sharedUniforms.uDayFactor.value
  ffWorld.gather = gather
  ffWorld.vanish = fl.y
  ffWorld.vanishX = at.x
  ffWorld.vanishZ = at.y
  ffWorld.vanishR = at.z
  return now - c.frozen
}

const DEBUG = QUERY?.get('fxdebug') === '1'
/** debug: `?fxdebug=1&fxlightgain=0` switches the light proxies off for A/B comparisons */
const DEBUG_LIGHT_GAIN = DEBUG && QUERY?.has('fxlightgain') ? Number(QUERY.get('fxlightgain')) : null
/**
 * debug: `?fxdebug=1&fxab=all|mesh|lights` hides and shows the fireflies (the particles, their
 * light on the garden, or both) every AB_PERIOD_MS and logs the frame rate of both states,
 * measured in the same session (cancels thermal / power drift). `fxab=1` = all.
 */
const DEBUG_AB = DEBUG ? (QUERY?.get('fxab') ?? '') : ''
const AB_HIDE_MESH = DEBUG_AB === '1' || DEBUG_AB === 'all' || DEBUG_AB === 'mesh'
const AB_HIDE_LIGHTS = DEBUG_AB === '1' || DEBUG_AB === 'all' || DEBUG_AB === 'lights'
const AB_PERIOD_MS = 1500
const AB_SKIP_MS = 300
/** debug: `?fxdebug=1&fxgpu=1` also times the firefly draw on the GPU (timer queries) */
const DEBUG_GPU = DEBUG && QUERY?.get('fxgpu') === '1'
/** debug: `?fxdebug=1&fxcount=N` caps the drawn instances (cost per draw vs per instance) */
const DEBUG_COUNT = DEBUG && QUERY?.has('fxcount') ? Number(QUERY.get('fxcount')) : null

/** HDR emission gain of a firefly at brightness 1. */
const GAIN = 4.2

function buildFireflies(data: FireflyData) {
  const geometry = new InstancedBufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3))
  geometry.setIndex([0, 1, 2, 0, 2, 3])
  geometry.setAttribute('aFfA', new InstancedBufferAttribute(data.a, 4))
  geometry.setAttribute('aFfB', new InstancedBufferAttribute(data.b, 4))
  geometry.setAttribute('aFfC', new InstancedBufferAttribute(data.c, 4))
  geometry.setAttribute('aFfD', new InstancedBufferAttribute(data.d, 4))
  geometry.setAttribute('aFfE', new InstancedBufferAttribute(data.e, 4))
  geometry.instanceCount = 0

  const material = new ShaderMaterial({
    name: 'fireflies',
    uniforms: withSharedUniforms({
      uFfPixelScale: { value: 620 },
      uFfGain: { value: GAIN },
      uFfCoreMinPx: { value: 0.85 },
      uFfMaxPx: { value: 90 },
      uFfColorA: { value: PALETTE[0] },
      uFfColorB: { value: PALETTE[1] },
      uFfColorC: { value: PALETTE[2] },
      uFfInvColorA: { value: INV_PALETTE[0] },
      uFfInvColorB: { value: INV_PALETTE[1] },
      uFfInvColorC: { value: INV_PALETTE[2] },
      uFfClock: { value: 0 },
      uFfInv: { value: new Vector4(0, ffWorld.floor, 0, 0) },
    }),
    vertexShader: fireflyVertexShader,
    fragmentShader: fireflyFragmentShader,
    // Additive glow drawn at the very end of the *opaque* list (renderOrder), depth-tested
    // but never writing depth. Deliberately not `transparent`: N8AO switches to its
    // transparency-aware mode for any transparent material and would re-render all the
    // fireflies into an extra full-resolution target every frame (~5 ms on an iGPU).
    transparent: false,
    depthWrite: false,
    depthTest: true,
    blending: AdditiveBlending,
  })

  const mesh = new Mesh(geometry, material)
  mesh.name = 'fireflies'
  mesh.frustumCulled = false
  mesh.renderOrder = 1000
  return { geometry, material, mesh }
}

/**
 * debug: GPU time of the firefly draw calls (EXT_disjoint_timer_query_webgl2), bracketed by
 * the mesh's onBeforeRender / onAfterRender. `take()` returns the summed time since the last call.
 */
function createGpuTimer(gl: WebGL2RenderingContext) {
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as {
    TIME_ELAPSED_EXT: number
    GPU_DISJOINT_EXT: number
  } | null
  if (!ext) return null
  const free: WebGLQuery[] = []
  const pending: WebGLQuery[] = []
  let active: WebGLQuery | null = null
  let sumMs = 0
  let draws = 0
  return {
    begin() {
      if (active) return
      active = free.pop() ?? gl.createQuery()
      gl.beginQuery(ext.TIME_ELAPSED_EXT, active)
    },
    end() {
      if (!active) return
      gl.endQuery(ext.TIME_ELAPSED_EXT)
      pending.push(active)
      active = null
    },
    poll() {
      const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean
      while (pending.length > 0 && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
        const q = pending.shift() as WebGLQuery
        if (!disjoint) {
          sumMs += (gl.getQueryParameter(q, gl.QUERY_RESULT) as number) / 1e6
          draws++
        }
        free.push(q)
      }
    },
    take() {
      const r = { ms: sumMs, draws }
      sumMs = 0
      draws = 0
      return r
    },
  }
}

function buildMarkers(count: number) {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(new Float32Array(count * 3), 3))
  const material = new PointsMaterial({ color: 0xff00ff, size: 7, sizeAttenuation: false, depthTest: false })
  const points = new Points(geometry, material)
  points.frustumCulled = false
  points.renderOrder = 20
  return { geometry, material, points }
}

const _size = new Vector2()
const _forward = new Vector3()

export default function Fireflies() {
  const quality = useQuality()
  const gl = useThree((s) => s.gl)
  const camera = useThree((s) => s.camera)
  const scene = useThree((s) => s.scene)
  const [ready, setReady] = useState(false)

  const system = useMemo(() => {
    const data = createFireflyData(quality.fireflies)
    const picker = new FireflyLightPicker(data, { lights: quality.fireflyLights })
    if (DEBUG_LIGHT_GAIN !== null && Number.isFinite(DEBUG_LIGHT_GAIN)) picker.gain = DEBUG_LIGHT_GAIN
    return { data, picker, ...buildFireflies(data) }
  }, [quality.fireflies, quality.fireflyLights])

  const markers = useMemo(() => (DEBUG ? buildMarkers(sharedUniforms.uFireflyLights.value.length) : null), [])

  useEffect(() => {
    // compile up front: fireflies are invisible by day and must not hitch at dusk
    compileForComposer(gl, system.mesh, camera, scene)
    setReady(true)
    return () => {
      system.geometry.dispose()
      system.material.dispose()
      for (const l of sharedUniforms.uFireflyLights.value) l.set(0, -1000, 0, 0)
    }
  }, [system, gl, camera, scene])

  useEffect(
    () => () => {
      markers?.geometry.dispose()
      markers?.material.dispose()
    },
    [markers],
  )

  const gpuTimer = useMemo(() => {
    if (!DEBUG_GPU) return null
    const ctx = gl.getContext()
    return typeof WebGL2RenderingContext !== 'undefined' && ctx instanceof WebGL2RenderingContext ? createGpuTimer(ctx) : null
  }, [gl])
  useEffect(() => {
    if (!gpuTimer) return
    const mesh = system.mesh
    mesh.onBeforeRender = () => gpuTimer.begin()
    mesh.onAfterRender = () => gpuTimer.end()
    return () => {
      mesh.onBeforeRender = () => {}
      mesh.onAfterRender = () => {}
    }
  }, [gpuTimer, system])

  const debugStats = useRef({ timer: 0, frames: 0, sum: 0, max: 0, evaluated: 0, benchDone: false })
  const abStats = useRef({ hidden: false, flip: -1, last: -1, logAt: -1, frames: [0, 0], ms: [0, 0], windows: 0 })
  const flyClock = useMemo(createFlyClock, [])
  useEffect(() => {
    if (typeof window === 'undefined') return
    const w = window as Window & { __fireflies?: unknown }
    w.__fireflies = {
      /** freeze every Inverted World light for `s` seconds */
      freeze: (s = 4) => {
        flyClock.manualFreezeEnd = sharedUniforms.uTime.value + s
      },
      /** gather the lights round the viewer for `s` seconds */
      gather: (s = 15) => {
        flyClock.manualGatherEnd = sharedUniforms.uTime.value + s
      },
      state: () => ({ ...flyClock, clock: sharedUniforms.uTime.value - flyClock.frozen, world: { ...ffWorld } }),
    }
    return () => {
      delete w.__fireflies
    }
  }, [flyClock])
  useFrame((_, delta) => {
    const ab = abStats.current
    if (DEBUG_AB && debugStats.current.benchDone) {
      // index 0: fireflies shown, 1: hidden. Frames right after a flip are not counted.
      const now = performance.now()
      if (ab.flip < 0) {
        ab.flip = now
        ab.logAt = now + 10000
      } else {
        const k = ab.hidden ? 1 : 0
        if (now - ab.flip > AB_SKIP_MS && ab.last > ab.flip) {
          ab.frames[k]++
          ab.ms[k] += now - ab.last
        }
        if (now - ab.flip > AB_PERIOD_MS) {
          ab.hidden = !ab.hidden
          system.mesh.visible = !(ab.hidden && AB_HIDE_MESH)
          ab.flip = now
          ab.windows++
        }
        if (now > ab.logAt) {
          ab.logAt = now + 10000
          const fps = ab.frames.map((f, i) => (f > 0 ? (1000 * f) / ab.ms[i] : 0))
          console.warn(
            `[fx] A/B (${AB_HIDE_MESH ? 'particles' : ''}${AB_HIDE_MESH && AB_HIDE_LIGHTS ? ' + ' : ''}${AB_HIDE_LIGHTS ? 'garden light' : ''}): ` +
              `shown ${fps[0].toFixed(1)} fps, hidden ${fps[1].toFixed(1)} fps, ` +
              `cost ${(1000 / fps[0] - 1000 / fps[1]).toFixed(2)} ms/frame (${ab.windows} windows, ${ab.frames[0] + ab.frames[1]} frames)`,
          )
        }
      }
      ab.last = now
    }

    const u = system.material.uniforms
    gl.getDrawingBufferSize(_size)
    u.uFfPixelScale.value = camera.projectionMatrix.elements[5] * 0.5 * _size.y
    u.uFfCoreMinPx.value = 0.95 * Math.max(1, _size.y / 800)
    u.uFfMaxPx.value = Math.max(24, _size.y * 0.12)

    // the firefly clock (stands still during a mass freeze) and the Inverted World inputs
    const now = sharedUniforms.uTime.value
    const clock = stepFlyClock(flyClock, now, Math.min(Math.max(delta, 0), 0.25), u.uFfInv.value)
    u.uFfClock.value = clock

    const activity = sharedUniforms.uFireflyActivity.value
    system.geometry.instanceCount = activeCount(system.data, effectiveActivity(activity))
    if (DEBUG_COUNT !== null && Number.isFinite(DEBUG_COUNT)) {
      system.geometry.instanceCount = Math.min(system.geometry.instanceCount, DEBUG_COUNT)
    }

    _forward.set(0, 0, -1).applyQuaternion(camera.quaternion)
    system.picker.update(
      clock,
      activity,
      camera.position,
      _forward,
      sharedUniforms.uFireflyLights.value,
      sharedUniforms.uFireflyLightColor.value,
      PALETTE,
      INV_LIGHT_PALETTE,
      now,
    )
    // the lights follow the fireflies that keep away from the playable character
    avoidLights(sharedUniforms.uFireflyLights.value, interactionUniforms.uChAvoid.value)
    if (ab.hidden && AB_HIDE_LIGHTS) for (const l of sharedUniforms.uFireflyLights.value) l.w = 0

    if (markers) {
      const pos = markers.geometry.getAttribute('position') as Float32BufferAttribute
      const lights = sharedUniforms.uFireflyLights.value
      for (let i = 0; i < lights.length; i++) {
        const l = lights[i]
        if (l.w > 0) pos.setXYZ(i, l.x, l.y, l.z)
        else pos.setXYZ(i, 0, -1000, 0)
      }
      pos.needsUpdate = true
      const st = debugStats.current
      gpuTimer?.poll()
      st.timer += delta
      st.frames++
      st.sum += system.picker.lastMs
      st.max = Math.max(st.max, system.picker.lastMs)
      st.evaluated += system.picker.evaluated
      if (st.timer > 4) {
        if (!st.benchDone) {
          // steady-state cost, free of timer quantisation: 400 consecutive updates
          st.benchDone = true
          const bench = new FireflyLightPicker(system.data, { lights: system.picker.k })
          const outs = Array.from({ length: 8 }, () => new Vector4())
          const col = new Color()
          const t0 = sharedUniforms.uTime.value
          const p = camera.position.clone()
          for (let f = 0; f < 100; f++) bench.update(t0 + f / 60, activity, p, _forward, outs, col, PALETTE)
          const b0 = performance.now()
          for (let f = 0; f < 400; f++) {
            p.x += 0.02
            bench.update(t0 + (100 + f) / 60, activity, p, _forward, outs, col, PALETTE)
          }
          console.warn(`[fx] picker benchmark: ${((performance.now() - b0) / 400).toFixed(3)} ms per update (${system.data.count} fireflies, ${system.picker.k} lights)`)
        }
        const gpu = gpuTimer?.take()
        const gpuText = gpu
          ? `GPU ${(gpu.ms / Math.max(1, gpu.draws)).toFixed(3)} ms per draw (${(gpu.draws / st.frames).toFixed(2)} draws/frame)`
          : 'no GPU timer'
        console.warn(
          `[fx] fireflies: instances ${system.geometry.instanceCount}/${system.data.count}, lights ${system.picker.active}/${system.picker.k}, picker mean ${(st.sum / st.frames).toFixed(3)} ms over ${st.frames} frames (max ${st.max.toFixed(2)} ms, ${(st.evaluated / st.frames).toFixed(1)} exact evaluations/frame), ${gpuText}`,
        )
        st.timer = 0
        st.frames = 0
        st.sum = 0
        st.max = 0
        st.evaluated = 0
      }
    }
  }, FRAME_PRIORITY.effects)

  useSubsystemReady('fireflies', ready)
  return (
    <>
      <primitive object={system.mesh} />
      {markers ? <primitive object={markers.points} /> : null}
    </>
  )
}
