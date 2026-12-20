import { useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { FRAME_PRIORITY } from '../../config/frame'
import { gardenStore } from '../../stores/useGardenStore'
import { sharedUniforms } from '../../systems/lighting/sharedUniforms'
import { worldState } from '../../systems/world/worldState'
import { characterEvents, characterState, type CharacterEvent } from '../../systems/character/characterState'
import { interactionUniforms } from '../../systems/character/interaction/interactionUniforms'
import { PushField, runFactor, smooth, type PushInput } from '../../systems/character/interaction/pushField'
import { createStepParticles, KIND, type StepParticles } from '../../systems/character/interaction/stepParticles'
import { characterAudio, type CharacterAudioFrame } from '../../systems/audio/character'
import { compileForComposer } from '../../utils/warmup'

/**
 * Character <-> environment (characterFx priority, after the pose):
 *   vegetation push   body / feet / decaying trail / running ripple -> uChPush* (wind.glsl egBend)
 *   presence          fireflies keep away (uChAvoid), petals scatter while running (uChScatter)
 *   footstep puffs    one preallocated particle system fed by 'step' / 'land' / 'jump' events
 *   character audio   events + continuous cues -> systems/audio/character (Soundscape lifecycle)
 * Hidden character (first-person view, not drawn): every strength fades to exactly 0, so
 * the garden shaders skip the push and look exactly as without a character.
 */
const MAX_PARTICLE_LIFE = 2.8

function rr(a: number, b: number): number {
  return a + Math.random() * (b - a)
}

function puff(fx: StepParticles, time: number, x: number, y: number, z: number, s: number, run: number, inverted: boolean, land: boolean): void {
  const vx = characterState.velocity.x
  const vz = characterState.velocity.z
  if (!inverted) {
    // garden: pollen glints, a little dust, the odd petal fleck
    const n = Math.round((land ? 6 : 2) + s * (2 + 3 * run))
    for (let i = 0; i < n; i++) {
      const r = Math.random()
      const kind = r < 0.4 ? KIND.pollen : r < 0.75 ? KIND.dust : KIND.petal
      const a = Math.random() * Math.PI * 2
      const sp = (0.12 + Math.random() * 0.3) * (0.6 + 0.6 * s)
      const life = kind === KIND.pollen ? rr(1.4, 2.6) : kind === KIND.dust ? rr(0.7, 1.2) : rr(1.0, 1.8)
      const size = kind === KIND.pollen ? rr(0.008, 0.014) : kind === KIND.dust ? rr(0.04, 0.075) : rr(0.012, 0.02)
      const up = kind === KIND.dust ? rr(0.08, 0.25) : rr(0.2, 0.55)
      fx.spawn(time, x + Math.cos(a) * 0.06, y + 0.03 + Math.random() * 0.06, z + Math.sin(a) * 0.06,
        Math.cos(a) * sp + vx * 0.12, up, Math.sin(a) * sp + vz * 0.12, life, kind, size, kind === KIND.dust ? 1.6 : 0)
    }
    return
  }
  // Inverted World: crimson embers rising
  const n = Math.round((land ? 7 : 3) + s * (2 + 3 * run))
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2
    const sp = rr(0.06, 0.22)
    fx.spawn(time, x + Math.cos(a) * 0.07, y + 0.02 + Math.random() * 0.05, z + Math.sin(a) * 0.07,
      Math.cos(a) * sp + vx * 0.08, rr(0.25, 0.7), Math.sin(a) * sp + vz * 0.08, rr(1.2, 2.2), KIND.ember, rr(0.008, 0.016), 0)
  }
  // a shadow spreading beneath the foot
  fx.spawn(time, x, y + 0.015, z, 0, 0, 0, land ? 1.6 : rr(0.9, 1.2), KIND.shadow, land ? 0.32 : 0.18, land ? 2.6 : 1.9)
  // dark smoke left behind
  const m = land ? 3 : run > 0.2 ? 2 : 1
  for (let i = 0; i < m; i++) {
    fx.spawn(time, x + rr(-0.08, 0.08), y + rr(0.04, 0.16), z + rr(-0.08, 0.08),
      -vx * 0.22 + rr(-0.08, 0.08), rr(0.08, 0.22), -vz * 0.22 + rr(-0.08, 0.08), rr(0.9, 1.4), KIND.smoke, rr(0.07, 0.12), 1.8)
  }
}

export function CharacterInteraction() {
  const gl = useThree((s) => s.gl)
  const scene = useThree((s) => s.scene)
  const camera = useThree((s) => s.camera)

  const sys = useMemo(() => {
    const fx = createStepParticles()
    const field = new PushField()
    const input: PushInput = {
      active: false, x: 0, y: 0, z: 0, groundHeight: 0, speed: 0, grounded: true,
      leftX: 0, leftY: 0, leftZ: 0, rightX: 0, rightY: 0, rightZ: 0, leftPlanted: true, rightPlanted: true, inverted: 0,
    }
    const audioFrame: CharacterAudioFrame = { speed: 0, headingVelocity: 0, grounded: true, visible: false, blend: 0, cameraDistance: 3.4 }
    const st = { cursor: characterEvents.seq, lastSpawn: -100, smokeT: 0, time: 0, active: false }
    const onEvent = (e: CharacterEvent) => {
      if (st.active) {
        const run = runFactor(characterState.speed)
        const inverted = Math.random() < worldState.blend
        if (e.type === 'step' || e.type === 'land') {
          const land = e.type === 'land'
          const s = Math.min(1.3, Math.max(0.15, e.strength))
          field.footprint(e.x, e.z, land ? 1.1 : 0.85 * s + 0.15, land ? 0.5 : 0.3 + 0.08 * run)
          puff(fx, st.time, e.x, e.y, e.z, s, run, inverted, land)
          st.lastSpawn = st.time
        } else if (e.type === 'jump') {
          puff(fx, st.time, e.x, e.y, e.z, 0.6, run, inverted, false)
          st.lastSpawn = st.time
        }
      }
      characterAudio.onEvent(e, characterState.speed, characterState.swordInHand)
    }
    return { fx, field, input, audioFrame, st, onEvent }
  }, [])

  useEffect(() => {
    compileForComposer(gl, sys.fx.mesh, camera, scene)
  }, [sys, gl, camera, scene])

  useEffect(
    () => () => {
      // leave the garden exactly as without a character
      const u = interactionUniforms
      for (const s of u.uChPush.value) s.w = 0
      u.uChPushBound.value.w = 0
      u.uChRipple.value.w = 0
      u.uChAvoid.value.w = 0
      u.uChScatter.value.w = 0
      sys.field.reset()
      sys.fx.dispose()
    },
    [sys],
  )

  useFrame((_, delta) => {
    const dt = Math.min(Math.max(delta, 0), 0.1)
    const cs = characterState
    const time = sharedUniforms.uTime.value
    const { field, input, st, fx } = sys
    st.time = time
    st.active = cs.visible && gardenStore.getState().viewMode !== 'first'

    // events (steps, landings, sword, switch) -> footprints, puffs, sounds
    st.cursor = characterEvents.read(st.cursor, sys.onEvent)

    // vegetation push
    const p = cs.position
    input.active = st.active
    input.x = p.x
    input.y = p.y
    input.z = p.z
    input.groundHeight = cs.groundHeight
    input.speed = cs.speed
    input.grounded = cs.grounded
    input.leftX = cs.leftFoot.x
    input.leftY = cs.leftFoot.y
    input.leftZ = cs.leftFoot.z
    input.rightX = cs.rightFoot.x
    input.rightY = cs.rightFoot.y
    input.rightZ = cs.rightFoot.z
    input.leftPlanted = cs.footPlanted[0]
    input.rightPlanted = cs.footPlanted[1]
    input.inverted = worldState.blend
    const u = interactionUniforms
    field.update(dt, input, u.uChPush.value, u.uChPushBound.value, u.uChRipple.value)

    // presence: fireflies keep away, petals scatter while running
    const g = field.gate
    u.uChAvoid.value.set(p.x, p.y + 1.0, p.z, g)
    u.uChScatter.value.set(p.x, p.y + 0.55, p.z, g * smooth(1.4, 4.5, cs.speed))

    // Inverted World: dark smoke trailing momentarily behind fast movement
    if (st.active && worldState.blend > 0.25 && cs.speed > 2.2) {
      st.smokeT -= dt
      if (st.smokeT <= 0) {
        st.smokeT = rr(0.07, 0.13) / worldState.blend
        const v = cs.velocity
        fx.spawn(time, p.x - v.x * 0.06 + rr(-0.12, 0.12), p.y + rr(0.25, 0.85), p.z - v.z * 0.06 + rr(-0.12, 0.12),
          -v.x * 0.18, rr(0.05, 0.18), -v.z * 0.18, rr(0.7, 1.1), KIND.smoke, rr(0.09, 0.15), 1.6)
        st.lastSpawn = time
      }
    }
    fx.flush()
    fx.mesh.visible = time - st.lastSpawn < MAX_PARTICLE_LIFE

    // continuous character sounds
    const af = sys.audioFrame
    af.speed = cs.speed
    af.headingVelocity = cs.headingVelocity
    af.grounded = cs.grounded
    af.visible = st.active
    af.blend = worldState.blend
    af.cameraDistance = cs.cameraDistance
    characterAudio.frame(dt, af)
  }, FRAME_PRIORITY.characterFx)

  return <primitive object={sys.fx.mesh} />
}
