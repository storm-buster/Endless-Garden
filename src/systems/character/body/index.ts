import { Euler, Quaternion, SkinnedMesh } from 'three'
import type { CharacterPart, PartContext } from '../types'
import { computeSpread } from '../rig'
import { buildEyeGeometry, buildHeadGeometry, faceFrame, MORPHS } from './head'
import { buildLimbGeometry } from './limbs'
import { mergePieces } from './mesh'
import { createEyeMaterial, createFaceUniforms, createSkinMaterial } from './materials'

const QUALITY: Record<string, number> = { low: 0.55, medium: 0.75, high: 1, ultra: 1.15 }

/**
 * Body part: one continuous skinned skin (torso, neck, sculpted head with ears, arms,
 * hands with five fingers, legs, feet) plus the two eyeballs (rigid on eyeL / eyeR).
 * Face controls (rig.face) drive morph targets (blink, smile, stern, browRaise,
 * mouthOpen) and the eye bones (gaze) in update().
 */
export function buildBody(ctx: PartContext): CharacterPart {
  const q = QUALITY[ctx.quality] ?? 1
  const f = faceFrame(ctx)
  const head = buildHeadGeometry(ctx, f, q)
  const pieces = [...buildLimbGeometry(ctx, q), head]
  const skinGeo = mergePieces(pieces, MORPHS.length)
  computeSpread(skinGeo, ctx.rig)
  skinGeo.computeBoundingSphere()
  const faceU = createFaceUniforms(f)
  const skinSet = createSkinMaterial(ctx, faceU)
  const skin = new SkinnedMesh(skinGeo, skinSet.material)
  skin.name = 'body-skin'
  skin.customDepthMaterial = skinSet.depthMaterial
  skin.frustumCulled = false

  const eyeGeo = buildEyeGeometry(ctx, f, q)
  computeSpread(eyeGeo, ctx.rig)
  eyeGeo.computeBoundingSphere()
  const eyeSet = createEyeMaterial(ctx, f)
  const eyes = new SkinnedMesh(eyeGeo, eyeSet.material)
  eyes.name = 'body-eyes'
  eyes.customDepthMaterial = eyeSet.depthMaterial
  eyes.frustumCulled = false
  eyes.userData.castShadow = false
  eyes.userData.receiveShadow = false

  const face = ctx.rig.face
  const eyeL = ctx.rig.bones.eyeL
  const eyeR = ctx.rig.bones.eyeR
  const euler = new Euler(0, 0, 0, 'YXZ')
  const quat = new Quaternion()
  const infl = skin.morphTargetInfluences ?? []
  const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)

  return {
    name: 'body',
    objects: [skin, eyes],
    update() {
      const blink = clamp01(face.blink)
      infl[0] = blink
      infl[1] = clamp01(face.smile)
      infl[2] = clamp01(face.stern)
      infl[3] = clamp01(face.browRaise)
      infl[4] = clamp01(face.mouthOpen)
      faceU.uBdFace.value.set(blink, infl[1], infl[2], infl[4])
      // gaze: x+ toward the character's right (+X), y+ up; small angles
      const gx = Math.max(-1, Math.min(1, face.gazeX))
      const gy = Math.max(-1, Math.min(1, face.gazeY))
      euler.set(gy * 0.22 - blink * 0.08, -gx * 0.38, 0)
      quat.setFromEuler(euler)
      eyeL.quaternion.copy(quat)
      eyeR.quaternion.copy(quat)
    },
    dispose() {
      skinGeo.dispose()
      eyeGeo.dispose()
      skinSet.dispose()
      eyeSet.dispose()
    },
  }
}
