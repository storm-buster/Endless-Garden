import { BufferAttribute, Matrix4, Mesh, Object3D, Vector3 } from 'three'
import { gardenStore } from '../../../stores/useGardenStore'
import { characterState } from '../characterState'
import { ARM_DIR_R, PALM_NORMAL_R, THUMB_DIR_R, computeSpread, type CharacterRig } from '../rig'
import type { CharacterPart, PartContext } from '../types'
import { createSwordFx } from './fx'
import { buildScabbardGeometry, buildSwordGeometry, swordLayout } from './geometry'
import { createSwordMaterial } from './material'

/**
 * Celestial sword (both forms) + its scabbard.
 *
 * SOCKETS (rigid, not skinned; sword-local frame: blade +Y, grip centre at the origin,
 * edges +-X, flats +-Z - see geometry.ts):
 *  - hand: child of bones.handR. Position (handR-local = model axes at bind):
 *      ARM_DIR_R * 0.074 k + PALM_NORMAL_R * 0.030 k   (k = |middle1R - handR| / 0.097)
 *    i.e. across the palm just short of the knuckles, one handle radius off the palm.
 *    Orientation: blade Y = normalize(THUMB_DIR_R cos 18deg + ARM_DIR_R sin 18deg) (the blade
 *    leaves the thumb / index side, tilted 18 deg toward the fingers like a real diagonal fist
 *    grip), edge X = ARM_DIR_R orthogonalised, flat Z = X x Y (away from the palm).
 *  - back: child of bones.upperChest, diagonal: hilt above the right shoulder, blade toward
 *    the left hip, flats against the back (see backSocketMatrix).
 * Two mesh instances (hand / back) share geometry + material and are toggled by
 * characterState.swordInHand (no re-parenting, no allocation). The scabbard is always on
 * the back. Writes characterState.swordTip (world) every frame for the active character.
 */
const GRIP_TILT = (18 * Math.PI) / 180

export function handSocketMatrix(rig: CharacterRig, out: Matrix4): Matrix4 {
  const k = rig.rest.middle1R.distanceTo(rig.rest.handR) / 0.097
  const Y = new Vector3().copy(THUMB_DIR_R).multiplyScalar(Math.cos(GRIP_TILT)).addScaledVector(ARM_DIR_R, Math.sin(GRIP_TILT)).normalize()
  const X = new Vector3().copy(ARM_DIR_R).addScaledVector(Y, -ARM_DIR_R.dot(Y)).normalize()
  const Z = new Vector3().crossVectors(X, Y)
  const p = new Vector3().addScaledVector(ARM_DIR_R, 0.074 * k).addScaledVector(PALM_NORMAL_R, 0.03 * k)
  return out.makeBasis(X, Y, Z).setPosition(p)
}

/** Back socket in upperChest-local space (bind rotation = identity). */
export function backSocketMatrix(rig: CharacterRig, out: Matrix4): Matrix4 {
  const female = rig.gender === 'female'
  // P4 (female): the cape hangs from y 1.34 and flares back 0.2 m per metre of drop; the old blade
  // direction only left the back at 0.085 m/m, so the lower scabbard ran under the cape and the
  // hair. Matching (slightly exceeding) the cape slope keeps the scabbard on top of cape + hair.
  const g = new Vector3(rig.rest.upperArmR.x * 0.86, rig.rest.neck.y + (female ? 0.115 : 0.12), female ? 0.165 : 0.166)
  const Y = new Vector3(-0.47, -0.88, female ? 0.19 : 0.055).normalize()
  const zr = new Vector3(0, 0, 1)
  const Z = zr.addScaledVector(Y, -zr.dot(Y)).normalize()
  const X = new Vector3().crossVectors(Y, Z)
  return out.makeBasis(X, Y, Z).setPosition(g.sub(rig.rest.upperChest))
}

export function buildSword(ctx: PartContext): CharacterPart {
  const { rig } = ctx
  const hs = ctx.gender === 'female' ? 0.9 : 1
  const L = swordLayout(hs)

  // sword geometry: own negative spread (tip -1 .. grip centre 0; pommel slightly positive)
  const geo = buildSwordGeometry(L, ctx.quality)
  const pos = geo.getAttribute('position')
  const spread = new Float32Array(pos.count)
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i)
    spread[i] = y >= 0 ? -Math.min(1, y / L.tipY) : Math.min(0.06, -y * 0.4)
  }
  geo.setAttribute('aChSpread', new BufferAttribute(spread, 1))

  const set = createSwordMaterial(ctx)

  const handSocket = new Object3D()
  handSocket.name = 'sword-socket-hand'
  handSocketMatrix(rig, handSocket.matrix)
  handSocket.matrix.decompose(handSocket.position, handSocket.quaternion, handSocket.scale)
  rig.bones.handR.add(handSocket)

  const backSocket = new Object3D()
  backSocket.name = 'sword-socket-back'
  backSocketMatrix(rig, backSocket.matrix)
  backSocket.matrix.decompose(backSocket.position, backSocket.quaternion, backSocket.scale)
  rig.bones.upperChest.add(backSocket)

  const swordHand = new Mesh(geo, set.material)
  swordHand.name = 'sword-hand'
  swordHand.customDepthMaterial = set.depthMaterial
  handSocket.add(swordHand)
  const swordBack = new Mesh(geo, set.material)
  swordBack.name = 'sword-back'
  swordBack.customDepthMaterial = set.depthMaterial
  backSocket.add(swordBack)

  // scabbard: rigid on the back socket; spread from its bind position on the body
  const sGeo = buildScabbardGeometry(L, ctx.quality)
  {
    const tmp = sGeo.clone()
    rig.root.updateMatrixWorld(true)
    const m = new Matrix4().copy(rig.root.matrixWorld).invert().multiply(backSocket.matrixWorld)
    tmp.applyMatrix4(m)
    computeSpread(tmp, rig)
    sGeo.setAttribute('aChSpread', tmp.getAttribute('aChSpread'))
    tmp.dispose()
  }
  const scabbard = new Mesh(sGeo, set.material)
  scabbard.name = 'sword-scabbard'
  scabbard.customDepthMaterial = set.depthMaterial
  backSocket.add(scabbard)

  // initial state follows the startup request (the animator owns the field afterwards)
  if (!gardenStore.getState().swordDrawn) {
    characterState.swordInHand = false
    characterState.swordT = 0
  }

  const fx = createSwordFx(L, ctx.quality, ctx.instance)
  const tip = new Vector3()

  return {
    name: 'sword',
    objects: fx.objects,
    update(dt, time) {
      const inHand = characterState.swordInHand
      swordHand.visible = inHand
      swordBack.visible = !inHand
      const active = inHand ? swordHand : swordBack
      const isActive = characterState.gender === ctx.gender
      tip.set(0, L.tipY, 0).applyMatrix4(active.matrixWorld)
      if (isActive) characterState.swordTip.copy(tip)
      fx.update(dt, time, active.matrixWorld, inHand, ctx.instance.uChFade.value > 0.01)
    },
    dispose() {
      handSocket.removeFromParent()
      backSocket.removeFromParent()
      geo.dispose()
      sGeo.dispose()
      set.dispose()
      fx.dispose()
    },
  }
}
