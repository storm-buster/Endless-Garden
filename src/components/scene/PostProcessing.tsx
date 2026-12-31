import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { Bloom, EffectComposer, N8AO } from '@react-three/postprocessing'
import { DepthOfFieldEffect, type BloomEffect } from 'postprocessing'
import { HalfFloatType } from 'three'
import { useQuality } from '../../hooks/useQuality'
import { FRAME_PRIORITY } from '../../config/frame'
import { useGardenStore } from '../../stores/useGardenStore'
import { environmentState as env } from '../../systems/lighting/environment'
import { cameraState } from '../../systems/camera/cameraState'
import { worldState } from '../../systems/world/worldState'
import { CinematicGradeEffect } from './effects/CinematicGradeEffect'
import { SunShafts } from './effects/SunShafts'
import { computeInvertedPost, createInvertedPostParams } from './effects/invertedPost'
import { damp, lerp } from '../../utils/math'

/**
 * Inverted World split toning (display space): colder, purple-blue shadows and
 * crimson-biased highlights. Blended by the world blend on the CPU (garden values at 0).
 */
const INV_SHADOW_TINT = [-0.006, -0.005, 0.024] as const
const INV_HIGHLIGHT_TINT = [0.018, -0.006, -0.003] as const
/** stage 2 white balance: the colour loses its warmth before the wave arrives (env.ts already
 *  cools it a little by the fracture; this finishes the drain in the grade) */
const DRAIN_WARMTH = -0.45
const DRAIN_WARMTH_AMOUNT = 0.85
/** QA: `?invpost=0` keeps the garden post chain in the Inverted World (A/B cost and look) */
const INV_POST_OFF = typeof location !== 'undefined' && new URLSearchParams(location.search).get('invpost') === '0'
const GARDEN_POST = createInvertedPostParams()

/**
 * Bloom safety net. The mipmap blur smears a single non-finite pixel (NaN / Inf: pow() of a
 * negative base, a highlight overflowing the half-float buffer) into a screen-sized black
 * block, so the bloom's bright pass ignores such texels. The test reads the exponent bits
 * (an isnan() check can be optimised away by the D3D shader compiler).
 */
const NON_FINITE_GLSL = 'bool egNonFinite(vec4 c){return any(equal(floatBitsToUint(c)&uvec4(0x7f800000u),uvec4(0x7f800000u)));}\n'
const BLOOM_READ = 'vec4 texel=texture2D(inputBuffer,vUv);'
const hardenedBloom = new WeakSet<BloomEffect>()

function hardenBloom(bloom: BloomEffect): void {
  hardenedBloom.add(bloom)
  const material = bloom.luminanceMaterial
  const src = material.fragmentShader
  // postprocessing 6.x bright-pass source; left untouched if a future version changes it
  if (!src.includes(BLOOM_READ) || !src.includes('void main(){')) return
  material.fragmentShader = src
    .replace('void main(){', `${NON_FINITE_GLSL}void main(){`)
    .replace(BLOOM_READ, `${BLOOM_READ}if(egNonFinite(texel))texel=vec4(0.0);`)
  material.needsUpdate = true
}

/**
 * Cinematic post-processing chain (HDR, half-float buffers):
 *
 *   scene ─► sun shafts (crepuscular rays through flower silhouettes, added in HDR;
 *            blood-moon beams in the Inverted World)
 *         ─► depth of field (cinematic mode only, subtle)
 *         ─► bloom (selective by luminance: fireflies, sun, dew glints)
 *         ─► cinematic grade (exposure, white balance, AgX, grading, vignette, dither;
 *            Inverted World grade, grain and transition lens — see invertedPost.ts)
 *
 * Every parameter follows `environmentState` (and `worldState`), so the look evolves
 * continuously with the time of day and the dimension.
 */
export function PostProcessing() {
  const quality = useQuality()
  const camera = useThree((s) => s.camera)
  const cinematic = useGardenStore((s) => s.cameraMode === 'cinematic')
  const bloomRef = useRef<BloomEffect>(null)

  const grade = useMemo(() => new CinematicGradeEffect('agx'), [])
  const inv = useMemo(() => createInvertedPostParams(), [])
  const shafts = useMemo(() => (quality.godRays ? new SunShafts(camera) : null), [quality.godRays, camera])
  const dofEnabled = quality.depthOfField && cinematic
  const dof = useMemo(
    () =>
      dofEnabled
        ? new DepthOfFieldEffect(camera, { focusDistance: 12, focusRange: 10, bokehScale: 0, resolutionScale: 0.5 })
        : null,
    [dofEnabled, camera],
  )
  const dofState = useRef({ focus: 12, scale: 0 })

  useEffect(() => () => grade.dispose(), [grade])
  useEffect(() => () => shafts?.dispose(), [shafts])
  useEffect(() => () => dof?.dispose(), [dof])

  useFrame((_, delta) => {
    const p = INV_POST_OFF ? GARDEN_POST : computeInvertedPost(worldState, inv)
    grade.setParam('uExposure', env.exposure)
    grade.setParam('uWarmth', p.drain > 0 ? lerp(env.warmth, DRAIN_WARMTH, p.drain * DRAIN_WARMTH_AMOUNT) : env.warmth)
    grade.setParam('uContrast', env.contrast)
    grade.setParam('uSaturation', env.saturation)
    grade.setParam('uVignette', p.vignette > 0 ? Math.min(1, env.vignette + p.vignette) : env.vignette)
    // cool shadows at night, warm highlights at golden hour
    const night = 1 - env.dayFactor
    const shadow = grade.vec('uShadowTint').set(lerp(0.0, -0.006, night), lerp(0.0, 0.002, night), lerp(0.0, 0.014, night))
    const high = grade.vec('uHighlightTint').set(0.012 * env.golden, 0.004 * env.golden, -0.008 * env.golden)
    if (p.look > 0) {
      // Inverted World: colder shadows, crimson-biased highlights
      const b = p.look
      shadow.set(lerp(shadow.x, INV_SHADOW_TINT[0], b), lerp(shadow.y, INV_SHADOW_TINT[1], b), lerp(shadow.z, INV_SHADOW_TINT[2], b))
      high.set(lerp(high.x, INV_HIGHLIGHT_TINT[0], b), lerp(high.y, INV_HIGHLIGHT_TINT[1], b), lerp(high.z, INV_HIGHLIGHT_TINT[2], b))
    }
    grade.vec4('uInvGrade').set(p.look, p.drain, p.grain, p.lift)
    grade.vec4('uInvLens').set(p.aberration, p.haze, p.rippleRadius, p.ripple)

    const bloom = bloomRef.current
    if (bloom) {
      if (!hardenedBloom.has(bloom)) hardenBloom(bloom)
      bloom.intensity = env.bloomIntensity * 0.9 * p.bloomScale
      // crimson lights (blood moon, embers, veins) must never blow out into blobs
      const lum = bloom.luminanceMaterial
      if (lum.threshold !== p.bloomThreshold) lum.threshold = p.bloomThreshold
    }

    shafts?.update(camera, env, 1, p.sunShafts, p.moonShafts)

    if (dof) {
      const s = dofState.current
      s.focus = damp(s.focus, Math.max(1.5, cameraState.focusDistance), 2.5, delta)
      s.scale = damp(s.scale, 1.6, 0.8, delta) // fade in after entering cinematic mode
      dof.cocMaterial.focusDistance = s.focus
      dof.cocMaterial.focusRange = Math.max(4, s.focus * 0.9)
      dof.bokehScale = s.scale
    }
  }, FRAME_PRIORITY.effects)

  return (
    <EffectComposer multisampling={quality.msaa} frameBufferType={HalfFloatType} enableNormalPass={false}>
      {quality.ambientOcclusion ? (
        <N8AO
          halfRes
          depthAwareUpsampling
          quality="performance"
          aoRadius={1.2}
          distanceFalloff={0.6}
          intensity={1.6}
          aoSamples={12}
          denoiseSamples={4}
          denoiseRadius={8}
          color="black"
        />
      ) : (
        <></>
      )}
      {shafts ? <primitive object={shafts.effect} /> : <></>}
      {dof ? <primitive object={dof} /> : <></>}
      {quality.bloom ? (
        <Bloom
          ref={bloomRef}
          mipmapBlur
          intensity={0.6}
          luminanceThreshold={0.95}
          luminanceSmoothing={0.35}
          radius={0.72}
          levels={7}
        />
      ) : (
        <></>
      )}
      <primitive object={grade} />
    </EffectComposer>
  )
}
