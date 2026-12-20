import { describe, expect, it } from 'vitest'
import { BODY_PROFILES, bodyProfile, limbAt, torsoAt, torsoPoint, type LimbName } from '../../src/systems/character/bodyProfile'
import { createRig } from '../../src/systems/character/rig'

const FIELDS = ['hx', 'hz', 'cz', 'front', 'back'] as const

describe('character body profile', () => {
  for (const gender of ['male', 'female'] as const) {
    describe(gender, () => {
      const prof = bodyProfile(gender)

      it('is the registered profile with rising torso rings', () => {
        expect(prof).toBe(BODY_PROFILES[gender])
        expect(prof.gender).toBe(gender)
        for (let i = 1; i < prof.torso.length; i++) expect(prof.torso[i].y).toBeGreaterThan(prof.torso[i - 1].y)
      })

      it('torsoAt hits every ring exactly and is continuous between them', () => {
        for (const ring of prof.torso) {
          const r = torsoAt(prof, ring.y)
          for (const k of FIELDS) expect(r[k]).toBeCloseTo(ring[k], 9)
        }
        const lo = prof.torso[0].y - 0.05
        const hi = prof.torso[prof.torso.length - 1].y + 0.05
        let prev = torsoAt(prof, lo)
        let prevCopy = { ...prev }
        const out = { y: 0, hx: 0, hz: 0, cz: 0, front: 0, back: 0 }
        for (let y = lo + 0.0005; y <= hi; y += 0.0005) {
          const r = torsoAt(prof, y, out)
          expect(r).toBe(out) // writes into the caller's object (no allocation)
          expect(r.y).toBe(y)
          for (const k of FIELDS) {
            expect(Number.isFinite(r[k])).toBe(true)
            // steepest ring step (neck base) changes ~3.5 mm per mm with the smoothstep
            expect(Math.abs(r[k] - prevCopy[k]), `${k} at y=${y.toFixed(4)}`).toBeLessThan(0.0025)
          }
          expect(r.hx).toBeGreaterThan(0.03)
          expect(r.hz).toBeGreaterThan(0.03)
          prevCopy = { ...r }
        }
        void prev
        prev = torsoAt(prof, -1)
        expect(prev.hx).toBe(prof.torso[0].hx)
        expect(torsoAt(prof, 5).hx).toBe(prof.torso[prof.torso.length - 1].hx)
      })

      it('torsoPoint follows the angle convention and pushes garments outward', () => {
        const y = prof.torso[6].y
        const r = torsoAt(prof, y)
        const p = { x: 0, y: 0, z: 0 }
        torsoPoint(prof, y, 0, 0, p)
        expect(p.x).toBeCloseTo(r.hx, 9) // +X side
        expect(p.z).toBeCloseTo(r.cz, 9)
        torsoPoint(prof, y, Math.PI / 2, 0, p)
        expect(p.z).toBeCloseTo(r.cz - r.hz - r.front, 9) // front = -Z
        torsoPoint(prof, y, Math.PI, 0, p)
        expect(p.x).toBeCloseTo(-r.hx, 9)
        torsoPoint(prof, y, (3 * Math.PI) / 2, 0, p)
        expect(p.z).toBeCloseTo(r.cz + r.hz + r.back, 9) // back = +Z
        for (let a = 0; a < Math.PI * 2; a += 0.3) {
          const inner = torsoPoint(prof, y, a, 0, { x: 0, y: 0, z: 0 })
          const outer = torsoPoint(prof, y, a, 0.01, { x: 0, y: 0, z: 0 })
          const di = Math.hypot(inner.x, inner.z - r.cz)
          const dout = Math.hypot(outer.x, outer.z - r.cz)
          expect(dout - di).toBeGreaterThan(0.009)
          expect(dout - di).toBeLessThan(0.0101)
        }
      })

      it('limbAt interpolates the rings linearly and clamps the ends', () => {
        for (const limb of Object.keys(prof.limbs) as LimbName[]) {
          const rings = prof.limbs[limb]
          expect(rings[0].t).toBe(0)
          expect(rings[rings.length - 1].t).toBe(1)
          for (const ring of rings) {
            const r = limbAt(prof, limb, ring.t)
            expect(r.rx).toBeCloseTo(ring.rx, 9)
            expect(r.rz).toBeCloseTo(ring.rz, 9)
          }
          for (let i = 1; i < rings.length; i++) {
            const a = rings[i - 1]
            const b = rings[i]
            const r = limbAt(prof, limb, (a.t + b.t) / 2)
            expect(r.rx).toBeCloseTo((a.rx + b.rx) / 2, 9)
            expect(r.rz).toBeCloseTo((a.rz + b.rz) / 2, 9)
          }
          expect(limbAt(prof, limb, -0.5).rx).toBe(rings[0].rx)
          expect(limbAt(prof, limb, 1.5).rz).toBe(rings[rings.length - 1].rz)
          for (let t = 0; t <= 1; t += 0.01) {
            const r = limbAt(prof, limb, t)
            expect(r.rx).toBeGreaterThan(0.005)
            expect(r.rz).toBeGreaterThan(0.005)
          }
        }
        expect(prof.limbBones.upperArm).toBe('upperArmR')
        expect(prof.limbBones.lowerLeg).toBe('lowerLegR')
      })

      it('agrees with the rig: head top = height, eyes inside the head, hips inside the torso', () => {
        const rig = createRig(gender)
        const h = prof.head
        expect(h.center[1] + h.radii[1]).toBeCloseTo(prof.height, 3)
        for (const eye of [rig.rest.eyeL, rig.rest.eyeR]) {
          const q = ((eye.x - h.center[0]) / h.radii[0]) ** 2 + ((eye.y - h.center[1]) / h.radii[1]) ** 2 + ((eye.z - h.center[2]) / h.radii[2]) ** 2
          expect(q).toBeLessThan(1)
        }
        const hips = torsoAt(prof, rig.rest.hips.y)
        expect(Math.abs(rig.rest.hips.z - hips.cz)).toBeLessThan(hips.hz)
        // the legs start inside the pelvis ring, the shoulders at the torso's edge
        const pelvis = torsoAt(prof, rig.rest.upperLegR.y)
        expect(rig.rest.upperLegR.x).toBeLessThan(pelvis.hx)
        const top = torsoAt(prof, rig.rest.upperArmR.y)
        expect(Math.abs(rig.rest.upperArmR.x - top.hx)).toBeLessThan(0.05)
        expect(prof.torso[prof.torso.length - 1].y).toBeGreaterThan(rig.rest.neck.y)
      })
    })
  }

  it('female volumes: slimmer limbs, smaller head, shorter', () => {
    const m = bodyProfile('male')
    const f = bodyProfile('female')
    expect(f.height).toBeLessThan(m.height)
    expect(limbAt(f, 'upperArm', 0.5).rx).toBeLessThan(limbAt(m, 'upperArm', 0.5).rx)
    expect(f.head.radii[1]).toBeLessThan(m.head.radii[1])
  })
})
