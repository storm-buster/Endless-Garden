import { beforeEach, describe, expect, it } from 'vitest'
import { Vector3 } from 'three'
import { createRig, type ChainParams, type CharacterRig } from '../../src/systems/character/rig'
import { createSecondarySolver, capsuleSurfaceDistance } from '../../src/systems/character/secondary'
import { windState } from '../../src/systems/wind/windState'
import { characterState } from '../../src/systems/character/characterState'
import { worldState, settleWorld } from '../../src/systems/world/worldState'

const DT = 1 / 60

function calm(): void {
  windState.strength = 0
  windState.gust = 0
  characterState.corrupt = 0
  settleWorld('garden', worldState)
}

function line(from: Vector3, dir: Vector3, seg: number, count: number): Vector3[] {
  const out: Vector3[] = []
  for (let i = 0; i <= count; i++) out.push(from.clone().addScaledVector(dir, seg * i))
  return out
}

function particle(x: Float64Array, i: number): Vector3 {
  return new Vector3(x[i * 3], x[i * 3 + 1], x[i * 3 + 2])
}

function run(rig: CharacterRig, solver: ReturnType<typeof createSecondarySolver>, seconds: number, dt = DT, each?: (t: number) => void): void {
  let t = 0
  while (t < seconds) {
    each?.(t)
    rig.root.updateMatrixWorld(true)
    solver.update(dt, t)
    t += dt
  }
}

describe('character secondary motion', () => {
  beforeEach(calm)

  it('stays at the rest shape without forces (no drift)', () => {
    const rig = createRig('female')
    const params: ChainParams = { kind: 'hair', gravity: 0, wind: 0, drag: 1, stiffness: 0.08 }
    rig.addChain('lockA', 'head', line(new Vector3(0.05, 1.62, 0.1), new Vector3(0.3, -1, 0.4).normalize(), 0.06, 5), params)
    rig.addChain('tail', 'hips', line(new Vector3(0, 0.95, 0.16), new Vector3(0, -1, 0.15).normalize(), 0.1, 4), { kind: 'cloth', gravity: 0, wind: 0 })
    rig.root.position.set(12, 3, -40)
    rig.root.rotation.y = 0.7
    rig.root.updateMatrixWorld(true)
    const solver = createSecondarySolver(rig)
    solver.reset()
    run(rig, solver, 5)
    for (let i = 0; i < solver.x.length; i++) expect(Math.abs(solver.x[i] - solver.rest[i])).toBeLessThan(1e-6)
    // bones stay at identity (bind pose follows the parent)
    for (const ch of rig.chains) for (const b of ch.bones) expect(Math.abs(b.quaternion.w)).toBeGreaterThan(0.99999)
  })

  it('hangs under gravity', () => {
    const rig = createRig('male')
    // a horizontal chain sticking out sideways from the hips, no stiffness: it must fall and hang
    rig.addChain('rope', 'hips', line(new Vector3(0.25, 1.0, 0.25), new Vector3(1, 0, 0), 0.08, 5), { kind: 'accessory', stiffness: 0, wind: 0, collide: false })
    rig.root.updateMatrixWorld(true)
    const solver = createSecondarySolver(rig)
    solver.reset()
    run(rig, solver, 6)
    const root = particle(solver.x, solver.chainStart[0])
    const tip = particle(solver.x, solver.chainStart[0] + solver.chainCount[0] - 1)
    expect(root.y - tip.y).toBeGreaterThan(0.4 * 0.97)
    expect(Math.hypot(tip.x - root.x, tip.z - root.z)).toBeLessThan(0.03)
    // the rendered bones point down as well
    rig.root.updateMatrixWorld(true)
    const last = rig.chains[0].bones[4]
    const p = new Vector3().setFromMatrixPosition(last.matrixWorld)
    expect(p.y).toBeLessThan(root.y - 0.28)
  })

  it('preserves segment lengths while the body moves violently', () => {
    const rig = createRig('male')
    const pts = line(new Vector3(0, 1.4, 0.14), new Vector3(0, -1, 0.1).normalize(), 0.11, 7)
    rig.addChain('cape0', 'upperChest', pts, { kind: 'cloth', collide: false, group: 'cape', groupIndex: 0 })
    rig.addChain('cape1', 'upperChest', pts.map((p) => p.clone().add(new Vector3(0.12, 0, 0))), { kind: 'cloth', collide: false, group: 'cape', groupIndex: 1 })
    rig.root.updateMatrixWorld(true)
    const solver = createSecondarySolver(rig)
    solver.reset()
    run(rig, solver, 3, DT, (t) => {
      rig.root.position.set(Math.sin(t * 7) * 0.8, Math.abs(Math.sin(t * 5)) * 0.6, t * 5)
      rig.root.rotation.y = Math.sin(t * 3) * 2
      rig.bones.spine.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), Math.sin(t * 9) * 0.5)
    })
    for (let c = 0; c < 2; c++) {
      const s = solver.chainStart[c]
      for (let j = 1; j < solver.chainCount[c]; j++) {
        const d = particle(solver.x, s + j).distanceTo(particle(solver.x, s + j - 1))
        expect(Math.abs(d - 0.11)).toBeLessThan(1e-6)
      }
    }
    // rendered bones keep their bind lengths too (rotation-only write back)
    rig.root.updateMatrixWorld(true)
    const b = rig.chains[0].bones
    const a = new Vector3().setFromMatrixPosition(b[2].matrixWorld)
    const c = new Vector3().setFromMatrixPosition(b[3].matrixWorld)
    expect(Math.abs(a.distanceTo(c) - 0.11)).toBeLessThan(1e-4)
    // the moving body made the cape swing (simulation is alive)
    const tip = particle(solver.x, solver.chainStart[0] + solver.chainCount[0] - 1)
    const rest = particle(solver.rest, solver.chainStart[0] + solver.chainCount[0] - 1)
    expect(tip.distanceTo(rest)).toBeGreaterThan(0.02)
  })

  it('keeps particles outside the body capsules', () => {
    const rig = createRig('female')
    // a panel hanging in front of the right thigh
    rig.addChain('panel', 'hips', line(new Vector3(0.1, 0.9, -0.14), new Vector3(0, -1, 0), 0.09, 5), { kind: 'cloth', radius: 0.015 })
    rig.root.updateMatrixWorld(true)
    const solver = createSecondarySolver(rig)
    solver.reset()
    const ci = solver.capsules.names.indexOf('upperLegR')
    expect(ci).toBeGreaterThanOrEqual(0)
    let worst = Infinity
    run(rig, solver, 2, DT, (t) => {
      // high knee: the thigh swings forward into the panel
      rig.bones.upperLegR.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), Math.min(1, t / 0.8) * 1.3)
      if (t > 0.3) {
        const caps = solver.capsules
        for (let j = 1; j < solver.chainCount[0]; j++) {
          const p = particle(solver.x, solver.chainStart[0] + j)
          worst = Math.min(worst, capsuleSurfaceDistance(caps.cur, ci * 6, caps.ra[ci], caps.rb[ci], p.x, p.y, p.z))
        }
      }
    })
    expect(worst).toBeGreaterThan(-1e-3)
    // and the panel was really pushed away from its rest shape by the raised thigh
    let moved = 0
    for (let j = 1; j < solver.chainCount[0]; j++) {
      const i = solver.chainStart[0] + j
      moved = Math.max(moved, particle(solver.x, i).distanceTo(particle(solver.rest, i)))
    }
    expect(moved).toBeGreaterThan(0.05)
  })

  it('survives dt spikes, zero and invalid dt without NaN', () => {
    const rig = createRig('male')
    rig.addChain('lock', 'head', line(new Vector3(0, 1.65, 0.09), new Vector3(0, -1, 0.3).normalize(), 0.05, 6), { kind: 'hair', supernatural: 1 })
    rig.addChain('tail', 'hips', line(new Vector3(0.1, 0.95, 0.15), new Vector3(0, -1, 0.1).normalize(), 0.12, 5), { kind: 'cloth', group: 'g', groupIndex: 0 })
    rig.addChain('tail2', 'hips', line(new Vector3(-0.1, 0.95, 0.15), new Vector3(0, -1, 0.1).normalize(), 0.12, 5), { kind: 'cloth', group: 'g', groupIndex: 1 })
    windState.strength = 1
    windState.gust = 1
    characterState.corrupt = 1
    rig.root.updateMatrixWorld(true)
    const solver = createSecondarySolver(rig)
    solver.reset()
    run(rig, solver, 0.5)
    rig.root.position.set(0.4, 0.2, -0.3)
    rig.root.updateMatrixWorld(true)
    solver.update(0.5, 1)
    solver.update(0, 1)
    solver.update(Number.NaN, 1)
    solver.update(-1, 1)
    solver.update(1e-7, 1)
    run(rig, solver, 0.3, 1 / 240)
    rig.root.position.set(500, 0, 500) // teleport -> snaps
    rig.root.updateMatrixWorld(true)
    solver.update(DT, 2)
    for (const v of solver.x) expect(Number.isFinite(v)).toBe(true)
    for (const ch of rig.chains)
      for (const b of ch.bones) {
        const q = b.quaternion
        expect(Number.isFinite(q.x + q.y + q.z + q.w)).toBe(true)
        expect(Math.abs(q.length() - 1)).toBeLessThan(1e-6)
      }
    expect(solver.x[0]).toBeGreaterThan(400)
  })

  it('Inverted World: hair tips float upward, the solver stays stable through the inversion swirl', () => {
    const rig = createRig('female')
    rig.addChain('lock', 'head', line(new Vector3(0.06, 1.58, 0.08), new Vector3(0, -1, 0), 0.05, 6), { kind: 'hair', supernatural: 1, collide: false })
    rig.root.updateMatrixWorld(true)
    const solver = createSecondarySolver(rig)
    solver.reset()
    const tipIndex = solver.chainStart[0] + solver.chainCount[0] - 1
    characterState.corrupt = 1
    let rise = 0
    run(rig, solver, 4, DT, () => {
      rise = Math.max(rise, solver.x[tipIndex * 3 + 1] - solver.rest[tipIndex * 3 + 1])
    })
    expect(rise).toBeGreaterThan(0.003)
    // first inversion stage: swirling gusts around the body
    characterState.corrupt = 0
    worldState.from = 'garden'
    worldState.target = 'inverted'
    worldState.transitioning = true
    worldState.t = 1.2
    windState.strength = 0.5
    run(rig, solver, 1, 1 / 30)
    for (const v of solver.x) expect(Number.isFinite(v)).toBe(true)
  })

  it('reports the CPU cost for ~150 chain bones', () => {
    windState.strength = 0.6
    windState.gust = 0.4
    const rig = createRig('female')
    for (let k = 0; k < 18; k++) {
      const a = (k / 18) * Math.PI * 2
      rig.addChain(`hair${k}`, 'head', line(new Vector3(Math.cos(a) * 0.08, 1.62, Math.sin(a) * 0.08 + 0.02), new Vector3(Math.cos(a) * 0.3, -1, Math.sin(a) * 0.3 + 0.2).normalize(), 0.05, 6), { kind: 'hair', supernatural: 1 })
    }
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * Math.PI * 2
      rig.addChain(`skirt${k}`, 'hips', line(new Vector3(Math.cos(a) * 0.18, 0.9, Math.sin(a) * 0.13), new Vector3(Math.cos(a) * 0.25, -1, Math.sin(a) * 0.25).normalize(), 0.1, 4), { kind: 'cloth', group: 'skirt', groupIndex: k })
    }
    for (let k = 0; k < 2; k++) rig.addChain(`tail${k}`, 'hips', line(new Vector3(k ? 0.08 : -0.08, 0.95, 0.16), new Vector3(0, -1, 0.2).normalize(), 0.1, 4), { kind: 'cloth' })
    const bones = rig.chains.reduce((n, c) => n + c.bones.length, 0)
    expect(bones).toBeGreaterThanOrEqual(150)
    rig.root.updateMatrixWorld(true)
    const solver = createSecondarySolver(rig)
    solver.reset()
    const frames = 600
    let solverMs = 0
    const t0 = performance.now()
    for (let f = 0; f < frames; f++) {
      const t = f * DT
      rig.root.position.set(0, 0, -t * 4)
      rig.bones.upperLegR.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), Math.sin(t * 9) * 0.6)
      rig.bones.upperLegL.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), -Math.sin(t * 9) * 0.6)
      rig.root.updateMatrixWorld(true)
      const s0 = performance.now()
      solver.update(DT, t)
      solverMs += performance.now() - s0
    }
    const ms = (performance.now() - t0) / frames
    console.log(`[secondary] ${bones} chain bones, ${solver.capsules.count} capsules, ${solver.lastSteps} substeps/frame @60 fps: solver ${(solverMs / frames).toFixed(3)} ms/frame (${ms.toFixed(3)} ms incl. test pose + root.updateMatrixWorld)`)
    for (const v of solver.x) expect(Number.isFinite(v)).toBe(true)
    expect(ms).toBeLessThan(4)
  })
})
