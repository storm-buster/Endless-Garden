import { describe, expect, it } from 'vitest'
import { BoxGeometry, BufferAttribute, BufferGeometry, Matrix4, MeshBasicMaterial, SkinnedMesh, Vector3 } from 'three'
import {
  ARM_DIR_R,
  BODY_BONES,
  autoSkin,
  computeSpread,
  createRig,
  rigidSkin,
  type BoneName,
  type CharacterRig,
} from '../../src/systems/character/rig'

/** geometry made of loose points (model space) */
function pointsGeometry(points: Vector3[]): BufferGeometry {
  const g = new BufferGeometry()
  const a = new Float32Array(points.length * 3)
  points.forEach((p, i) => p.toArray(a, i * 3))
  g.setAttribute('position', new BufferAttribute(a, 3))
  return g
}

/** midpoint of a body bone segment pushed out sideways (a point on the limb surface) */
function onSegment(rig: CharacterRig, head: BoneName, tail: BoneName, t: number, offset: Vector3): Vector3 {
  return rig.rest[head].clone().lerp(rig.rest[tail], t).add(offset)
}

function topBone(g: BufferGeometry, i: number): number {
  const idx = g.getAttribute('skinIndex')
  const w = g.getAttribute('skinWeight')
  let best = -1
  let bw = -1
  for (let k = 0; k < 4; k++) {
    const wk = w.getComponent(i, k)
    if (wk > bw) {
      bw = wk
      best = idx.getComponent(i, k)
    }
  }
  return best
}

describe('character rig', () => {
  for (const gender of ['male', 'female'] as const) {
    describe(gender, () => {
      const rig = createRig(gender)

      it('has every body bone once, in BODY_BONES order', () => {
        expect(rig.list.length).toBe(BODY_BONES.length)
        expect(BODY_BONES.length).toBe(45)
        expect(new Set(rig.list.map((b) => b.name)).size).toBe(BODY_BONES.length)
        BODY_BONES.forEach((name, i) => {
          expect(rig.list[i]).toBe(rig.bones[name])
          expect(rig.index(name)).toBe(i)
          expect(rig.index(rig.bones[name])).toBe(i)
        })
        expect(() => rig.index('nope' as BoneName)).toThrow()
      })

      it('builds the documented hierarchy under the root', () => {
        expect(rig.bones.hips.parent).toBe(rig.root)
        const expectParent: Array<[BoneName, BoneName]> = [
          ['spine', 'hips'], ['chest', 'spine'], ['upperChest', 'chest'], ['neck', 'upperChest'], ['head', 'neck'],
          ['jaw', 'head'], ['eyeL', 'head'], ['eyeR', 'head'],
          ['shoulderR', 'upperChest'], ['upperArmR', 'shoulderR'], ['lowerArmR', 'upperArmR'], ['handR', 'lowerArmR'],
          ['thumb1R', 'handR'], ['thumb2R', 'thumb1R'], ['index2L', 'index1L'], ['pinky1L', 'handL'],
          ['upperLegL', 'hips'], ['lowerLegL', 'upperLegL'], ['footL', 'lowerLegL'], ['toesL', 'footL'],
          ['upperLegR', 'hips'], ['toesR', 'footR'],
        ]
        for (const [child, parent] of expectParent) expect(rig.bones[child].parent, `${child} -> ${parent}`).toBe(rig.bones[parent])
        // every bone except hips hangs below another body bone
        for (const name of BODY_BONES) if (name !== 'hips') expect((rig.bones[name].parent as { isBone?: boolean })?.isBone, name).toBe(true)
      })

      it('rest pose = identity rotations, pure translations matching rest positions', () => {
        rig.root.updateMatrixWorld(true)
        const p = new Vector3()
        for (const name of BODY_BONES) {
          const b = rig.bones[name]
          expect(b.quaternion.x).toBe(0)
          expect(b.quaternion.y).toBe(0)
          expect(b.quaternion.z).toBe(0)
          expect(b.quaternion.w).toBe(1)
          expect(b.scale.x).toBe(1)
          p.setFromMatrixPosition(b.matrixWorld)
          expect(p.distanceTo(rig.rest[name]), name).toBeLessThan(1e-6)
          expect(rig.bindPosition(b, new Vector3()).distanceTo(rig.rest[name])).toBeLessThan(1e-9)
        }
      })

      it('model space conventions: feet at y~0, right = +X, faces -Z, mirrored sides, A-pose arms', () => {
        const r = rig.rest
        expect(r.toesR.y).toBeGreaterThan(0)
        expect(r.toesR.y).toBeLessThan(0.05)
        expect(r.toesR.z).toBeLessThan(r.footR.z) // toes point forward (-Z)
        expect(r.eyeR.z).toBeLessThan(r.head.z) // eyes at the front
        expect(r.handR.x).toBeGreaterThan(0.2)
        for (const name of BODY_BONES) {
          if (!name.endsWith('R')) continue
          const l = r[(name.slice(0, -1) + 'L') as BoneName]
          expect(l.x).toBeCloseTo(-r[name].x, 9)
          expect(l.y).toBeCloseTo(r[name].y, 9)
          expect(l.z).toBeCloseTo(r[name].z, 9)
        }
        const arm = r.lowerArmR.clone().sub(r.upperArmR).normalize()
        expect(arm.distanceTo(ARM_DIR_R)).toBeLessThan(1e-6)
        expect((Math.asin(-arm.y) * 180) / Math.PI).toBeCloseTo(52, 3)
      })
    })
  }

  it('female is shorter with narrower shoulders and wider legs', () => {
    const m = createRig('male').rest
    const f = createRig('female').rest
    expect(f.head.y).toBeLessThan(m.head.y)
    expect(f.head.y / m.head.y).toBeCloseTo(0.935, 3)
    expect(f.upperArmR.x).toBeLessThan(m.upperArmR.x)
    expect(f.upperLegR.x).toBeGreaterThan(m.upperLegR.x)
  })

  it('addChain appends bones with final indices, parents and bind positions', () => {
    const rig = createRig('female')
    const n = BODY_BONES.length
    const head = rig.rest.head
    const pts = [0, 1, 2, 3].map((i) => new Vector3(0, head.y + 0.1, head.z + 0.08 + i * 0.1))
    const a = rig.addChain('hairA', 'head', pts, { kind: 'hair', stiffness: 0.08 })
    expect(a.bones.length).toBe(3)
    expect(a.bones.map((b) => rig.index(b))).toEqual([n, n + 1, n + 2])
    expect(a.bones.map((b) => b.name)).toEqual(['hairA_0', 'hairA_1', 'hairA_2'])
    expect(a.bones[0].parent).toBe(rig.bones.head)
    expect(a.bones[1].parent).toBe(a.bones[0])
    expect(a.bones[2].parent).toBe(a.bones[1])
    expect(a.points.length).toBe(4)
    expect(a.points[0]).not.toBe(pts[0]) // copied
    a.bones.forEach((b, i) => expect(rig.bindPosition(b, new Vector3()).distanceTo(pts[i])).toBeLessThan(1e-9))
    expect(a.bones[0].position.distanceTo(pts[0].clone().sub(head))).toBeLessThan(1e-9)
    rig.root.updateMatrixWorld(true)
    const w = new Vector3().setFromMatrixPosition(a.bones[2].matrixWorld)
    expect(w.distanceTo(pts[2])).toBeLessThan(1e-6)
    // chains can hang from chain bones; indices continue
    const b = rig.addChain('charm', a.bones[1], [pts[1].clone(), pts[1].clone().add(new Vector3(0, -0.1, 0))], { kind: 'accessory' })
    expect(rig.index(b.bones[0])).toBe(n + 3)
    expect(b.bones[0].parent).toBe(a.bones[1])
    expect(rig.chains.length).toBe(2)
    expect(rig.chains[0]).toBe(a)
    expect(rig.chains[1]).toBe(b)
    expect(rig.list.length).toBe(n + 4)
    expect(() => rig.addChain('bad', 'head', [pts[0]], { kind: 'hair' })).toThrow()
  })

  it('finalize creates one skeleton for the whole list and binds every mesh (root anywhere)', () => {
    const rig = createRig('male')
    rig.addChain('tail', 'hips', [new Vector3(0, 0.98, 0.15), new Vector3(0, 0.7, 0.2), new Vector3(0, 0.4, 0.22)], { kind: 'cloth' })
    rig.root.position.set(12, 3, -7)
    rig.root.rotation.y = 1.1
    const g1 = new BoxGeometry(0.3, 0.3, 0.3).translate(0, 1.2, 0)
    autoSkin(g1, rig)
    const g2 = new BoxGeometry(0.05, 0.05, 0.05).translate(rig.rest.handR.x, rig.rest.handR.y, rig.rest.handR.z)
    rigidSkin(g2, rig, 'handR')
    const m1 = new SkinnedMesh(g1, new MeshBasicMaterial())
    const m2 = new SkinnedMesh(g2, new MeshBasicMaterial())
    rig.root.add(m1, m2)
    expect(rig.skeleton).toBeNull()
    const sk = rig.finalize([m1, m2])
    expect(rig.skeleton).toBe(sk)
    expect(sk.bones.length).toBe(rig.list.length)
    expect(sk.bones.length).toBe(BODY_BONES.length + 2)
    sk.bones.forEach((b, i) => expect(b).toBe(rig.list[i]))
    for (const m of [m1, m2]) {
      expect(m.skeleton).toBe(sk)
      expect(m.bindMatrix.equals(new Matrix4())).toBe(true)
      expect(m.frustumCulled).toBe(false)
    }
    // inverse bind matrices are in model space: they undo the bind (rest) position only
    const p = new Vector3()
    rig.list.forEach((b, i) => {
      rig.bindPosition(b, p).applyMatrix4(sk.boneInverses[i])
      expect(p.length(), b.name).toBeLessThan(1e-5)
    })
    expect(rig.finalize([m1])).toBe(sk) // idempotent
    expect(() => rig.addChain('late', 'head', [new Vector3(), new Vector3(0, 1, 0)], { kind: 'hair' })).toThrow()
  })
})

describe('character skinning helpers', () => {
  const rig = createRig('male')
  const out = new Vector3(0, 0, 0.045) // behind the bone, like the limb surface

  it('autoSkin writes 4 normalised influences that follow the nearest limb', () => {
    const cases: Array<[Vector3, BoneName]> = [
      [onSegment(rig, 'upperArmR', 'lowerArmR', 0.5, out), 'upperArmR'],
      [onSegment(rig, 'lowerArmR', 'handR', 0.5, out), 'lowerArmR'],
      [onSegment(rig, 'upperArmL', 'lowerArmL', 0.5, out), 'upperArmL'],
      [onSegment(rig, 'lowerArmL', 'handL', 0.5, out), 'lowerArmL'],
      [onSegment(rig, 'upperLegR', 'lowerLegR', 0.5, new Vector3(0.05, 0, 0)), 'upperLegR'],
      [onSegment(rig, 'lowerLegL', 'footL', 0.5, new Vector3(0, 0, -0.04)), 'lowerLegL'],
      [rig.rest.head.clone().add(new Vector3(0, 0.1, -0.05)), 'head'],
      [rig.rest.handR.clone().addScaledVector(ARM_DIR_R, 0.05), 'handR'],
    ]
    const g = pointsGeometry(cases.map((c) => c[0]))
    autoSkin(g, rig)
    const idx = g.getAttribute('skinIndex')
    const w = g.getAttribute('skinWeight')
    expect(idx.itemSize).toBe(4)
    expect(w.itemSize).toBe(4)
    cases.forEach(([, bone], i) => {
      const sum = w.getX(i) + w.getY(i) + w.getZ(i) + w.getW(i)
      expect(sum).toBeCloseTo(1, 5)
      expect(rig.list[topBone(g, i)].name, `point ${i}`).toBe(bone)
    })
  })

  it('autoSkin weights sum to 1 on a whole mesh and never cross the mid-plane', () => {
    const g = new BoxGeometry(0.6, 1.6, 0.3, 12, 32, 6).translate(0, 0.9, 0)
    autoSkin(g, rig)
    const pos = g.getAttribute('position')
    const idx = g.getAttribute('skinIndex')
    const w = g.getAttribute('skinWeight')
    for (let i = 0; i < pos.count; i++) {
      let sum = 0
      for (let k = 0; k < 4; k++) {
        const wk = w.getComponent(i, k)
        expect(wk).toBeGreaterThanOrEqual(0)
        sum += wk
        if (wk > 0) {
          const name = rig.list[idx.getComponent(i, k)].name
          if (pos.getX(i) > 0.021) expect(name.endsWith('L'), `${name} at x=${pos.getX(i)}`).toBe(false)
          if (pos.getX(i) < -0.021) expect(name.endsWith('R'), `${name} at x=${pos.getX(i)}`).toBe(false)
        }
      }
      expect(Math.abs(sum - 1)).toBeLessThan(1e-5)
    }
  })

  it('autoSkin can include chain bones (extra segments)', () => {
    const r = createRig('female')
    const pts = [new Vector3(0, 1.3, 0.12), new Vector3(0, 1.0, 0.2), new Vector3(0, 0.7, 0.25)]
    const cape = r.addChain('cape', 'upperChest', pts, { kind: 'cloth' })
    const g = pointsGeometry([pts[0].clone().lerp(pts[1], 0.5).add(new Vector3(0, 0, 0.01)), pts[1].clone().lerp(pts[2], 0.6)])
    autoSkin(g, r, { extra: [[cape.bones[0], pts[0], pts[1]], [cape.bones[1], pts[1], pts[2]]] })
    expect(topBone(g, 0)).toBe(r.index(cape.bones[0]))
    expect(topBone(g, 1)).toBe(r.index(cape.bones[1]))
  })

  it('rigidSkin binds every vertex fully to one bone', () => {
    const g = new BoxGeometry(0.1, 0.1, 0.1)
    rigidSkin(g, rig, 'handR')
    const idx = g.getAttribute('skinIndex')
    const w = g.getAttribute('skinWeight')
    const hand = rig.index('handR')
    for (let i = 0; i < idx.count; i++) {
      expect(idx.getX(i)).toBe(hand)
      expect([w.getX(i), w.getY(i), w.getZ(i), w.getW(i)]).toEqual([1, 0, 0, 0])
    }
  })

  for (const gender of ['male', 'female'] as const) {
    it(`computeSpread grows along the body from the sword hand (${gender})`, () => {
      const r = createRig(gender)
      const R = r.rest
      const pts = {
        palm: R.handR.clone().addScaledVector(ARM_DIR_R, 0.05),
        elbow: R.lowerArmR.clone().add(new Vector3(0, 0, 0.03)),
        shoulder: R.upperArmR.clone().add(new Vector3(0, 0.03, 0)),
        chest: R.chest.clone().add(new Vector3(0, 0.02, -0.1)),
        head: R.head.clone().add(new Vector3(0, 0.12, 0)),
        hips: R.hips.clone().add(new Vector3(0, 0, 0.1)),
        handL: R.handL.clone().add(new Vector3(0, 0, 0.01)),
        footR: R.footR.clone().add(new Vector3(0, -0.04, 0)),
        footL: R.footL.clone().add(new Vector3(0, -0.04, 0)),
      }
      const names = Object.keys(pts) as Array<keyof typeof pts>
      const g = pointsGeometry(names.map((n) => pts[n]))
      computeSpread(g, r)
      const a = g.getAttribute('aChSpread')
      expect(a.itemSize).toBe(1)
      expect(a.count).toBe(names.length)
      const v = Object.fromEntries(names.map((n, i) => [n, a.getX(i)])) as Record<keyof typeof pts, number>
      expect(v.palm).toBeLessThan(0.12)
      expect(v.palm).toBeGreaterThanOrEqual(0)
      expect(v.elbow).toBeGreaterThan(v.palm)
      expect(v.shoulder).toBeGreaterThan(v.elbow)
      expect(v.chest).toBeGreaterThan(v.shoulder)
      expect(v.chest).toBeGreaterThan(0.6)
      expect(v.chest).toBeLessThan(1.4)
      expect(v.head).toBeGreaterThan(v.chest)
      expect(v.hips).toBeGreaterThan(v.chest)
      expect(v.handL).toBeGreaterThan(v.chest)
      expect(v.footR).toBeGreaterThan(Math.max(v.head, v.hips) + 0.5)
      expect(v.footL).toBeGreaterThan(1.7)
      expect(v.footL).toBeLessThan(2.8) // uChSpread 2.8 must cover everything
      // offset shifts every value (sword geometry uses its own range)
      const g2 = pointsGeometry(names.map((n) => pts[n]))
      computeSpread(g2, r, -0.5)
      names.forEach((_, i) => expect(g2.getAttribute('aChSpread').getX(i)).toBeCloseTo(a.getX(i) - 0.5, 5))
    })
  }

  it('computeSpread covers a whole body-sized mesh within the documented range', () => {
    const g = new BoxGeometry(0.5, 1.75, 0.3, 8, 30, 4).translate(0, 0.88, 0)
    computeSpread(g, rig)
    const a = g.getAttribute('aChSpread')
    let lo = Infinity
    let hi = -Infinity
    for (let i = 0; i < a.count; i++) {
      lo = Math.min(lo, a.getX(i))
      hi = Math.max(hi, a.getX(i))
    }
    expect(lo).toBeGreaterThan(-1.2) // uChSpread -1.2 = nothing corrupted
    expect(hi).toBeLessThan(2.8) // 2.8 = everything corrupted
  })
})
