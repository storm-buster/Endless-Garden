import { SkinnedMesh, Vector3 } from 'three'
import type { CharacterPart, PartContext } from '../types'
import { computeSpread } from '../rig'
import { characterEvents, characterState } from '../characterState'
import { buildHeadGeometry, faceFrame, MORPHS } from './head'
import { buildLimbGeometry } from './limbs'
import { mergePieces } from './mesh'
import { createFaceUniforms, createSkinMaterial } from './materials'

const QUALITY: Record<string, number> = { low: 0.55, medium: 0.75, high: 1, ultra: 1.15 }

/**
 * Body part: one continuous skinned skin (torso, neck, anime head with ears, arms,
 * hands with five fingers, legs, feet). All facial features are painted in the skin
 * shader (materials.ts); update() maps the animator's face controls (rig.face) plus
 * subtle extras (saccades, breathing, reactions, the colder fallen expression) to the
 * face uniforms and the head's morph targets.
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
  // anime faces: no blotchy cascaded self-shadows on the skin (cloud shadows still apply)
  skin.userData.receiveShadow = false

  const face = ctx.rig.face
  const headBone = ctx.rig.bones.head
  // head centre relative to the head bone (bind pose: identity rest rotations)
  const headOffset = f.c.clone().sub(ctx.rig.rest.head)
  const headW = faceU.uBdHeadW.value
  const headInv = faceU.uBdHeadInv.value
  const tmp = new Vector3()
  const infl = skin.morphTargetInfluences ?? []
  const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
  const damp = (a: number, b: number, rate: number, dt: number) => a + (b - a) * (1 - Math.exp(-rate * dt))

  // expression state (smoothed)
  const st = { sinister: 0, widen: 0, brow: 0, gx: 0, gy: 0, sx: 0, sy: 0, nextSaccade: 0, cursor: characterEvents.seq, seed: f.female ? 3.1 : 1.7 }
  let rnd = f.female ? 0.61 : 0.27
  const random = () => {
    rnd = (rnd * 9301 + 49297) % 233280
    return rnd / 233280
  }

  return {
    name: 'body',
    objects: [skin],
    update(dt: number, time: number) {
      // reactions: eyes widen and brows lift briefly on landings, switches, the inversion stages
      st.cursor = characterEvents.read(st.cursor, (e) => {
        if (e.type === 'land') st.widen = Math.max(st.widen, Math.min(1, 0.35 + e.strength))
        else if (e.type === 'switchStart' || e.type === 'awaken') st.widen = 1
        else if (e.type === 'corruptStage') st.widen = Math.max(st.widen, 0.7)
      })
      st.widen = damp(st.widen, 0, 1.6, dt)
      // micro saccades
      if (time > st.nextSaccade) {
        st.sx = (random() - 0.5) * 0.22
        st.sy = (random() - 0.5) * 0.12
        st.nextSaccade = time + 0.6 + random() * 1.8
      }
      st.gx = damp(st.gx, Math.max(-1, Math.min(1, face.gazeX)) + st.sx, 18, dt)
      st.gy = damp(st.gy, Math.max(-1, Math.min(1, face.gazeY)) + st.sy, 18, dt)
      // colder, slightly sinister expression in the fallen form
      const corrupt = clamp01(characterState.corrupt)
      st.sinister = damp(st.sinister, corrupt * 0.9, 2.2, dt)
      const breath = Math.sin(time * 1.35 + st.seed) * 0.5 + 0.5
      st.brow = damp(st.brow, clamp01(face.browRaise) + st.widen * 0.5 + breath * 0.06, 6, dt)

      const blink = clamp01(face.blink)
      const smile = clamp01(face.smile * (1 - corrupt * 0.6) + st.sinister * 0.15)
      const stern = clamp01(Math.max(face.stern, corrupt * 0.75))
      const mouth = clamp01(face.mouthOpen + st.widen * 0.08)
      infl[0] = blink
      infl[1] = smile
      infl[2] = stern
      infl[3] = clamp01(st.brow)
      infl[4] = mouth
      faceU.uBdFace.value.set(blink, smile, stern, mouth)
      faceU.uBdGaze.value.set(st.gx, st.gy)
      faceU.uBdExpr.value.set(st.sinister, st.widen, st.brow, breath)

      // head centre (world) and inverse head rotation for the face shading / iris parallax
      headBone.updateWorldMatrix(true, false)
      tmp.copy(headOffset).applyMatrix4(headBone.matrixWorld)
      headW.copy(tmp)
      headInv.setFromMatrix4(headBone.matrixWorld).transpose()
    },
    dispose() {
      skinGeo.dispose()
      skinSet.dispose()
    },
  }
}
