import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { CapsuleGeometry, SkinnedMesh, type Mesh, type PerspectiveCamera } from 'three'
import { autoSkin, computeSpread } from '../../systems/character/rig'
import { createCharacterMaterial } from '../../systems/character/characterMaterial'
import { FRAME_PRIORITY } from '../../config/frame'
import { startup } from '../../config/startup'
import { WORLD } from '../../config/world'
import type { QualityLevel } from '../../config/quality'
import { useSubsystemReady } from '../../hooks/useSubsystemReady'
import { useGardenStore } from '../../stores/useGardenStore'
import { sharedUniforms } from '../../systems/lighting/sharedUniforms'
import { cameraState } from '../../systems/camera/cameraState'
import { terrainHeight } from '../../systems/terrain/heightField'
import { bodyProfile } from '../../systems/character/bodyProfile'
import { characterEvents, characterState, type Gender } from '../../systems/character/characterState'
import { characterUniforms, createInstanceUniforms, type CharacterInstanceUniforms } from '../../systems/character/characterUniforms'
import { collectSkinned, createRig, type CharacterRig } from '../../systems/character/rig'
import type { Animator, CharacterPart, PartContext, SecondaryMotion } from '../../systems/character/types'
import { buildBody } from '../../systems/character/body'
import { buildMaleOutfit } from '../../systems/character/outfits/male'
import { buildFemaleOutfit } from '../../systems/character/outfits/female'
import { buildSword } from '../../systems/character/sword'
import { createAnimator } from '../../systems/character/animation'
import { createSecondaryMotion } from '../../systems/character/secondary'
import { updateTransformation } from '../../systems/character/transform'
import { compileForComposer } from '../../utils/warmup'
import { DEG2RAD } from '../../utils/math'
import { CharacterFX } from './CharacterFX'
import { CharacterInteraction } from './CharacterInteraction'

/**
 * Playable characters (subsystem "character"): assembles both celestial travellers
 * (male / female; each with its fallen form encoded in its materials and pieces) once,
 * keeps both alive (switching never builds or compiles anything) and drives them
 * every frame in the order documented in systems/character/types.ts.
 */
export interface CharacterBundle {
  gender: Gender
  rig: CharacterRig
  instance: CharacterInstanceUniforms
  parts: CharacterPart[]
  animator: Animator
  secondary: SecondaryMotion
  /** was drawn last frame (secondary motion resets when a character reappears) */
  shown: boolean
}

function buildCharacter(gender: Gender, quality: QualityLevel): CharacterBundle {
  const rig = createRig(gender)
  const instance = createInstanceUniforms(gender === 'male' ? 0.37 : 0.81)
  const ctx: PartContext = { gender, rig, profile: bodyProfile(gender), quality, instance }
  const parts: CharacterPart[] = [buildBody(ctx), gender === 'male' ? buildMaleOutfit(ctx) : buildFemaleOutfit(ctx), buildSword(ctx)]
  if (new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search).has('chartest')) parts.push(contractTestPart(ctx))
  for (const p of parts) for (const o of p.objects) rig.root.add(o)
  rig.finalize(collectSkinned([rig.root]))
  rig.root.traverse((o) => {
    const m = o as Mesh
    if (!m.isMesh) return
    m.castShadow = (m.userData.castShadow as boolean | undefined) ?? true
    m.receiveShadow = (m.userData.receiveShadow as boolean | undefined) ?? true
    m.frustumCulled = false
  })
  const animator = createAnimator(rig)
  const secondary = createSecondaryMotion(rig)
  return { gender, rig, instance, parts, animator, secondary, shown: false }
}

/** debug (?chartest=1): a skinned capsule torso exercising the material factory, skinning, spread and dissolve */
function contractTestPart(ctx: PartContext): CharacterPart {
  const g = new CapsuleGeometry(0.16, 0.5, 6, 16)
  g.translate(0, 1.2, 0)
  autoSkin(g, ctx.rig)
  computeSpread(g, ctx.rig)
  const set = createCharacterMaterial(ctx, {
    name: 'char-contract-test',
    params: { color: 0xeeeeff, roughness: 0.5 },
    fragmentColor: 'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.05), chSpreadMask(vChSpread, vChLocal)); totalEmissiveRadiance += vec3(1.0, 0.1, 0.05) * chSpreadEdge(vChSpread, vChLocal);',
  })
  const m = new SkinnedMesh(g, set.material)
  m.customDepthMaterial = set.depthMaterial
  return { name: 'contract-test', objects: [m], dispose: () => (g.dispose(), set.dispose()) }
}

function disposeCharacter(c: CharacterBundle): void {
  c.animator.dispose()
  c.secondary.dispose()
  for (const p of c.parts) p.dispose()
  c.rig.skeleton?.dispose()
}

/** live characters (debug bridge / QA) */
export const characterBundles: { male: CharacterBundle | null; female: CharacterBundle | null } = { male: null, female: null }

export default function Character() {
  const quality = useGardenStore((s) => s.quality)
  const gl = useThree((s) => s.gl)
  const scene = useThree((s) => s.scene)
  const camera = useThree((s) => s.camera) as PerspectiveCamera
  const chars = useMemo(() => ({ male: buildCharacter('male', quality), female: buildCharacter('female', quality) }), [quality])
  // first frames: draw the hidden character too (out of sight, far below) so its colour AND
  // shadow-pass programs are compiled during loading, not at the first switch
  const warm = useRef(0)
  useEffect(() => {
    warm.current = 4
  }, [chars])

  useEffect(() => {
    const list = [chars.male, chars.female]
    for (const c of list) {
      scene.add(c.rig.root)
      c.rig.root.position.copy(characterState.position)
      c.rig.root.updateMatrixWorld(true)
      // both characters' programs exist before the first switch (no hitch at C / I)
      compileForComposer(gl, c.rig.root, camera, scene)
    }
    characterBundles.male = chars.male
    characterBundles.female = chars.female
    // debug / QA handle
    ;(window as unknown as { __character?: unknown }).__character = { state: characterState, events: characterEvents, uniforms: characterUniforms, bundles: characterBundles }
    return () => {
      for (const c of list) {
        scene.remove(c.rig.root)
        disposeCharacter(c)
      }
      characterBundles.male = characterBundles.female = null
    }
  }, [chars, gl, scene, camera])

  useFrame((_, delta) => {
    const dt = Math.min(Math.max(delta, 0), 0.1)
    const time = sharedUniforms.uTime.value
    characterUniforms.uChTime.value = time
    if (!characterState.initialized) {
      // no player controller mounted (debug ?only= lists): stand on the terrain where the
      // camera stands, or at the spawn point (debug cameras orbit the character)
      const c = cameraState.initialized ? cameraState.position : null
      const x = c ? c.x : (startup.cam?.x ?? WORLD.spawn.x)
      const z = c ? c.z : (startup.cam?.z ?? WORLD.spawn.z)
      characterState.position.set(x, terrainHeight(x, z), z)
      characterState.groundHeight = characterState.position.y
      characterState.heading = c ? cameraState.yaw : (startup.cam?.yawDeg ?? WORLD.spawn.yawDeg) * DEG2RAD
    }
    updateTransformation(dt, time, { male: chars.male.instance, female: chars.female.instance })
    for (const c of [chars.male, chars.female]) {
      const show = characterState.visible && c.instance.uChFade.value > 0.001
      c.rig.root.visible = show
      if (!show) {
        c.shown = false
        if (warm.current > 0) {
          c.rig.root.visible = true
          c.rig.root.position.set(characterState.position.x, characterState.position.y - 500, characterState.position.z)
          c.rig.root.updateMatrixWorld(true)
        }
        continue
      }
      const root = c.rig.root
      root.position.copy(characterState.position)
      root.rotation.set(0, characterState.heading, 0)
      c.animator.update(dt, time)
      root.updateMatrixWorld(true)
      if (!c.shown) c.secondary.reset()
      c.secondary.update(dt, time)
      for (const p of c.parts) p.update?.(dt, time)
      c.shown = true
    }

    if (warm.current > 0) warm.current--
    const cc = startup.charCam
    if (cc) {
      // debug / QA: orbit camera around the character (yaw 0 = in front, looking at it)
      const a = characterState.heading + cc.yawDeg * DEG2RAD
      const pitch = cc.pitchDeg * DEG2RAD
      const p = characterState.position
      const tx = p.x
      const ty = p.y + cc.height
      const tz = p.z
      camera.position.set(tx - Math.sin(a) * cc.dist * Math.cos(pitch), ty + Math.sin(pitch) * cc.dist, tz - Math.cos(a) * cc.dist * Math.cos(pitch))
      camera.lookAt(tx, ty, tz)
      camera.updateMatrixWorld()
    }
  }, FRAME_PRIORITY.character)

  useSubsystemReady('character', true)
  return (
    <>
      <CharacterFX />
      <CharacterInteraction />
    </>
  )
}
