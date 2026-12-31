import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Mesh,
  NormalBlending,
  Points,
  ShaderMaterial,
  Vector2,
  Vector3,
  type Matrix4,
  type Object3D,
  type WebGLRenderer,
} from 'three'
import { sharedUniforms } from '../../lighting/sharedUniforms'
import { characterUniforms, type CharacterInstanceUniforms } from '../characterUniforms'
import { bladeHalfWidth, type SwordLayout } from './geometry'

/**
 * World-space sword effects (preallocated, CPU-integrated, zero allocations per frame):
 *  - motes: celestial blue-white sparkles drifting around the blade; where the blade is
 *    corrupted they spawn as rising red embers (additive)
 *  - smoke: dark wisps leaving the corrupted blade (normal blending, uChEnergy)
 *  - trail: a faint ribbon from the blade's recent sweep (tip history), pale light in the
 *    garden, a dark shadow trail in the fallen form; only visible while the blade moves fast
 * The objects keep an identity world matrix (positions are world space).
 */
const MOTE_VS = /* glsl */ `
attribute vec4 aData;
uniform float uPx;
varying vec4 vData;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  vData = aData;
  gl_PointSize = aData.x < 0.999 ? clamp(aData.y * uPx / max(-mv.z, 0.05), 0.0, 48.0) : 0.0;
}
`

const MOTE_FS = /* glsl */ `
uniform float uTime;
uniform float uFade;
varying vec4 vData;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float r2 = dot(c, c) * 4.0;
  if (r2 > 1.0) discard;
  float core = exp(-r2 * 5.0);
  float age = vData.x;
  float life = smoothstep(0.0, 0.18, age) * (1.0 - smoothstep(0.55, 1.0, age));
  float tw = 0.6 + 0.4 * sin(uTime * (7.0 + vData.z * 6.0) + vData.z * 40.0);
  vec3 cel = mix(vec3(0.45, 0.68, 1.0), vec3(1.0, 0.95, 0.86), step(0.72, fract(vData.z * 7.3)));
  vec3 ember = mix(vec3(0.9, 0.05, 0.02), vec3(1.0, 0.3, 0.06), core * core * 0.5);
  vec3 col = mix(cel * 1.1 * tw, ember * (0.5 + 0.35 * tw), vData.w);
  gl_FragColor = vec4(col, core * life * uFade);
}
`

const SMOKE_FS = /* glsl */ `
uniform float uFade;
varying vec4 vData;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float r2 = dot(c, c) * 4.0;
  if (r2 > 1.0) discard;
  float soft = (1.0 - r2) * (1.0 - r2);
  float age = vData.x;
  float life = smoothstep(0.0, 0.2, age) * (1.0 - smoothstep(0.4, 1.0, age));
  float wisp = 0.75 + 0.25 * sin(vData.z * 60.0 + c.x * 9.0 + c.y * 7.0);
  gl_FragColor = vec4(vec3(0.03, 0.012, 0.022), soft * life * wisp * 0.34 * uFade);
}
`

const TRAIL_VS = /* glsl */ `
attribute vec2 aTr;
varying vec2 vTr;
void main() {
  vTr = aTr;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const TRAIL_FS = /* glsl */ `
uniform float uAlpha;
uniform float uCorrupt;
uniform float uFade;
varying vec2 vTr;
void main() {
  // clamp: interpolation can push vTr.x a hair past 1, and pow() of a negative base is NaN
  // (one NaN pixel is enough for the bloom blur to black out most of the screen)
  float a = pow(clamp(1.0 - vTr.x, 0.0, 1.0), 1.7) * smoothstep(0.0, 0.6, vTr.y) * uAlpha * uFade;
  vec3 col = mix(vec3(0.6, 0.78, 1.0), vec3(0.025, 0.0, 0.018), uCorrupt);
  gl_FragColor = vec4(col, a * mix(0.14, 0.4, uCorrupt));
}
`

interface ParticleSet {
  n: number
  pos: Float32Array
  data: Float32Array
  vel: Float32Array
  life: Float32Array
  geo: BufferGeometry
  points: Points
  acc: number
}

function makeSet(n: number, material: ShaderMaterial): ParticleSet {
  const pos = new Float32Array(n * 3)
  const data = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) data[i * 4] = 1
  const geo = new BufferGeometry()
  geo.setAttribute('position', new BufferAttribute(pos, 3))
  geo.setAttribute('aData', new BufferAttribute(data, 4))
  const points = new Points(geo, material)
  points.frustumCulled = false
  points.matrixAutoUpdate = false
  points.matrixWorldAutoUpdate = false
  points.renderOrder = 5
  return { n, pos, data, vel: new Float32Array(n * 3), life: new Float32Array(n).fill(1), geo, points, acc: 0 }
}

const MOTES = { low: 90, medium: 150, high: 240, ultra: 320 } as Record<string, number>
const SMOKES = { low: 18, medium: 28, high: 44, ultra: 60 } as Record<string, number>
const TRAIL_N = 18

export interface SwordFx {
  objects: Object3D[]
  update(dt: number, time: number, bladeMatrix: Matrix4, drawn: boolean, active: boolean): void
  dispose(): void
}

export function createSwordFx(L: SwordLayout, quality: string, instance: CharacterInstanceUniforms): SwordFx {
  const px = { value: 600 }
  const size = new Vector2()
  const onBefore = (renderer: WebGLRenderer) => {
    renderer.getDrawingBufferSize(size)
    // projection[1][1] ~ 1/tan(fov/2) (~2.1 for the 50 deg camera); half the buffer height
    px.value = size.y * 0.5 * 2.1
  }
  const moteMat = new ShaderMaterial({
    name: 'sword-motes',
    vertexShader: MOTE_VS,
    fragmentShader: MOTE_FS,
    uniforms: { uPx: px, uTime: characterUniforms.uChTime, uFade: instance.uChFade },
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  })
  const smokeMat = new ShaderMaterial({
    name: 'sword-smoke',
    vertexShader: MOTE_VS,
    fragmentShader: SMOKE_FS,
    uniforms: { uPx: px, uFade: instance.uChFade },
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
  })
  const motes = makeSet(MOTES[quality] ?? 200, moteMat)
  const smoke = makeSet(SMOKES[quality] ?? 36, smokeMat)
  motes.points.onBeforeRender = onBefore
  smoke.points.onBeforeRender = onBefore

  // trail ribbon
  const tPos = new Float32Array(TRAIL_N * 2 * 3)
  const tAttr = new Float32Array(TRAIL_N * 2 * 2)
  const tIdx: number[] = []
  for (let i = 0; i < TRAIL_N; i++) {
    tAttr[i * 4] = i / (TRAIL_N - 1)
    tAttr[i * 4 + 1] = 0
    tAttr[i * 4 + 2] = i / (TRAIL_N - 1)
    tAttr[i * 4 + 3] = 1
    if (i < TRAIL_N - 1) {
      const a = i * 2
      tIdx.push(a, a + 1, a + 3, a, a + 3, a + 2)
    }
  }
  const trailGeo = new BufferGeometry()
  const trailPosAttr = new BufferAttribute(tPos, 3)
  trailGeo.setAttribute('position', trailPosAttr)
  trailGeo.setAttribute('aTr', new BufferAttribute(tAttr, 2))
  trailGeo.setIndex(tIdx)
  const trailUniforms = { uAlpha: { value: 0 }, uCorrupt: { value: 0 }, uFade: instance.uChFade }
  const trailMat = new ShaderMaterial({
    name: 'sword-trail',
    vertexShader: TRAIL_VS,
    fragmentShader: TRAIL_FS,
    uniforms: trailUniforms,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: NormalBlending,
  })
  const trail = new Mesh(trailGeo, trailMat)
  trail.frustumCulled = false
  trail.matrixAutoUpdate = false
  trail.matrixWorldAutoUpdate = false
  trail.userData.castShadow = false
  trail.userData.receiveShadow = false
  trail.renderOrder = 4

  const v = new Vector3()
  const tip = new Vector3()
  const mid = new Vector3()
  const lastTip = new Vector3()
  let hasLast = false
  let trailAlpha = 0

  const spawnOnBlade = (set: ParticleSet, i: number, m: Matrix4, spread: number, out: { corrupted: boolean }) => {
    const t = Math.pow(Math.random(), 0.9) * 0.97
    const w = bladeHalfWidth(t)
    const y = L.bladeY0 + t * L.bladeLen
    v.set((Math.random() * 2 - 1) * w * 1.25, y, (Math.random() * 2 - 1) * 0.012).applyMatrix4(m)
    set.pos[i * 3] = v.x
    set.pos[i * 3 + 1] = v.y
    set.pos[i * 3 + 2] = v.z
    out.corrupted = -(y / L.tipY) < spread - 0.03
  }
  const flag = { corrupted: false }

  return {
    objects: [motes.points, smoke.points, trail],
    update(dt, time, m, drawn, active) {
      const u = characterUniforms
      const spread = u.uChSpread.value
      const cel = 1 - Math.min(1, Math.max(0, (u.uChCorrupt.value - 0.03) / 0.21))
      const energy = u.uChEnergy.value
      const wd = sharedUniforms.uWindDirection.value
      const ws = sharedUniforms.uWindStrength.value
      // ---- motes / embers
      motes.acc = Math.min(motes.acc + dt * (motes.n / 1.9) * (active && drawn ? 1 : 0), 8)
      for (let i = 0; i < motes.n; i++) {
        const d = i * 4
        if (motes.data[d] < 1) {
          motes.data[d] = Math.min(1, motes.data[d] + dt / motes.life[i])
          const ember = motes.data[d + 3] > 0.5
          const k = i * 3
          const sw = Math.sin(time * 1.3 + motes.data[d + 2] * 30)
          motes.vel[k] += (ember ? wd.x * ws * 0.25 : sw * 0.03) * dt
          motes.vel[k + 1] += (ember ? 0.06 : 0.004) * dt
          motes.vel[k + 2] += (ember ? wd.y * ws * 0.25 : Math.cos(time * 1.1 + motes.data[d + 2] * 25) * 0.03) * dt
          const damp = 1 - Math.min(1, dt * (ember ? 0.6 : 1.4))
          motes.vel[k] *= damp
          motes.vel[k + 1] *= damp
          motes.vel[k + 2] *= damp
          motes.pos[k] += motes.vel[k] * dt
          motes.pos[k + 1] += motes.vel[k + 1] * dt
          motes.pos[k + 2] += motes.vel[k + 2] * dt
        } else if (motes.acc >= 1) {
          motes.acc -= 1
          spawnOnBlade(motes, i, m, spread, flag)
          const ember = flag.corrupted
          // the celestial glow (and its sparkles) dims in stage 1; skip some spawns
          if (!ember && Math.random() > cel * 0.9 + 0.1) continue
          const k = i * 3
          motes.data[d] = 0
          motes.data[d + 1] = ember ? 0.009 + Math.random() * 0.011 : 0.006 + Math.random() * 0.008
          motes.data[d + 2] = Math.random()
          motes.data[d + 3] = ember ? 1 : 0
          motes.life[i] = ember ? 0.9 + Math.random() * 1.0 : 1.4 + Math.random() * 1.6
          motes.vel[k] = (Math.random() - 0.5) * (ember ? 0.08 : 0.04)
          motes.vel[k + 1] = ember ? 0.12 + Math.random() * 0.14 : 0.01 + Math.random() * 0.025
          motes.vel[k + 2] = (Math.random() - 0.5) * (ember ? 0.08 : 0.04)
        }
      }
      ;(motes.geo.getAttribute('position') as BufferAttribute).needsUpdate = true
      ;(motes.geo.getAttribute('aData') as BufferAttribute).needsUpdate = true
      // ---- smoke (corrupted blade only)
      const smokeRate = active && drawn ? energy * Math.min(1, Math.max(0, spread + 1)) : 0
      smoke.acc = Math.min(smoke.acc + dt * (smoke.n / 2.0) * smokeRate, 4)
      for (let i = 0; i < smoke.n; i++) {
        const d = i * 4
        const k = i * 3
        if (smoke.data[d] < 1) {
          const a = Math.min(1, smoke.data[d] + dt / smoke.life[i])
          smoke.data[d] = a
          smoke.data[d + 1] = 0.05 + a * 0.13
          smoke.vel[k] += wd.x * ws * 0.3 * dt
          smoke.vel[k + 2] += wd.y * ws * 0.3 * dt
          smoke.vel[k + 1] += 0.03 * dt
          smoke.pos[k] += smoke.vel[k] * dt
          smoke.pos[k + 1] += smoke.vel[k + 1] * dt
          smoke.pos[k + 2] += smoke.vel[k + 2] * dt
        } else if (smoke.acc >= 1) {
          smoke.acc -= 1
          spawnOnBlade(smoke, i, m, spread, flag)
          if (!flag.corrupted) continue
          smoke.data[d] = 0
          smoke.data[d + 1] = 0.05
          smoke.data[d + 2] = Math.random()
          smoke.data[d + 3] = 0
          smoke.life[i] = 1.5 + Math.random() * 1.2
          smoke.vel[k] = (Math.random() - 0.5) * 0.05
          smoke.vel[k + 1] = 0.05 + Math.random() * 0.06
          smoke.vel[k + 2] = (Math.random() - 0.5) * 0.05
        }
      }
      ;(smoke.geo.getAttribute('position') as BufferAttribute).needsUpdate = true
      ;(smoke.geo.getAttribute('aData') as BufferAttribute).needsUpdate = true
      // ---- trail from the tip history
      tip.set(0, L.tipY, 0).applyMatrix4(m)
      mid.set(0, L.bladeY0 + L.bladeLen * 0.32, 0).applyMatrix4(m)
      const jump = hasLast ? tip.distanceTo(lastTip) : 1e9
      if (jump > 1.5 || !drawn) {
        for (let i = 0; i < TRAIL_N; i++) {
          tPos[i * 6] = mid.x
          tPos[i * 6 + 1] = mid.y
          tPos[i * 6 + 2] = mid.z
          tPos[i * 6 + 3] = tip.x
          tPos[i * 6 + 4] = tip.y
          tPos[i * 6 + 5] = tip.z
        }
        trailAlpha = 0
      } else {
        tPos.copyWithin(6, 0, (TRAIL_N - 1) * 6)
        tPos[0] = mid.x
        tPos[1] = mid.y
        tPos[2] = mid.z
        tPos[3] = tip.x
        tPos[4] = tip.y
        tPos[5] = tip.z
        const speed = dt > 1e-4 ? jump / dt : 0
        const want = Math.min(1, Math.max(0, (speed - 1.2) / 3.5))
        trailAlpha += (want - trailAlpha) * Math.min(1, dt * 8)
      }
      lastTip.copy(tip)
      hasLast = true
      trailPosAttr.needsUpdate = true
      trailUniforms.uAlpha.value = trailAlpha
      trailUniforms.uCorrupt.value = Math.min(1, Math.max(0, spread + 1))
      trail.visible = trailAlpha > 0.004
    },
    dispose() {
      motes.geo.dispose()
      smoke.geo.dispose()
      trailGeo.dispose()
      moteMat.dispose()
      smokeMat.dispose()
      trailMat.dispose()
    },
  }
}
