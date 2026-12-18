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
import { CinematicGradeEffect } from './effects/CinematicGradeEffect'
import { SunShafts } from './effects/SunShafts'
import { damp, lerp } from '../../utils/math'

/**
 * Cinematic post-processing chain (HDR, half-float buffers):
 *
 *   scene ─► sun shafts (crepuscular rays through flower silhouettes, added in HDR)
 *         ─► depth of field (cinematic mode only, subtle)
 *         ─► bloom (selective by luminance: fireflies, sun, dew glints)
 *         ─► cinematic grade (exposure, white balance, AgX, grading, vignette, dither)
 *
 * Every parameter follows `environmentState`, so the look evolves continuously with
 * the time of day.
 */
export function PostProcessing() {
  const quality = useQuality()
  const camera = useThree((s) => s.camera)
  const cinematic = useGardenStore((s) => s.cameraMode === 'cinematic')
  const bloomRef = useRef<BloomEffect>(null)

  const grade = useMemo(() => new CinematicGradeEffect('agx'), [])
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
    grade.setParam('uExposure', env.exposure)
    grade.setParam('uWarmth', env.warmth)
    grade.setParam('uContrast', env.contrast)
    grade.setParam('uSaturation', env.saturation)
    grade.setParam('uVignette', env.vignette)
    // cool shadows at night, warm highlights at golden hour
    const night = 1 - env.dayFactor
    grade.vec('uShadowTint').set(lerp(0.0, -0.006, night), lerp(0.0, 0.002, night), lerp(0.0, 0.014, night))
    grade.vec('uHighlightTint').set(0.012 * env.golden, 0.004 * env.golden, -0.008 * env.golden)

    const bloom = bloomRef.current
    if (bloom) bloom.intensity = env.bloomIntensity * 0.9

    shafts?.update(camera, env)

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
