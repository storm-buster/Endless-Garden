import {
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  DynamicDrawUsage,
  OneFactor,
  OneMinusSrcAlphaFactor,
  Points,
  ShaderMaterial,
  Vector3,
} from 'three'
import { withSharedUniforms } from '../../../systems/lighting/sharedUniforms'
import { characterFxFragmentShader, characterFxVertexShader } from './characterFxShader'

/**
 * Preallocated ring of GPU particles (one Points draw). spawn() writes one slot; flush()
 * uploads only the slots written this frame (update ranges). No per-frame allocation.
 */
export interface FxSpawn {
  kind: number
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  drag: number
  life: number
  size: number
  wind: number
  buoy: number
  grow: number
}

export class CharacterFxPool {
  readonly count: number
  readonly points: Points
  readonly material: ShaderMaterial
  readonly uniforms
  private readonly geometry: BufferGeometry
  private readonly pos: Float32Array
  private readonly vel: Float32Array
  private readonly life: Float32Array
  private readonly kind: Float32Array
  private readonly attrs: BufferAttribute[]
  private head = 0
  private first = 0
  private written = 0
  private seed = 1
  /** clock time at which the last particle dies */
  aliveUntil = -1

  constructor(count: number) {
    this.count = count
    this.pos = new Float32Array(count * 3)
    this.vel = new Float32Array(count * 4)
    this.life = new Float32Array(count * 4)
    this.kind = new Float32Array(count * 4)
    // every slot starts dead (life 0); BufferAttribute keeps these arrays (no copy)
    const g = new BufferGeometry()
    const ap = new BufferAttribute(this.pos, 3)
    const av = new BufferAttribute(this.vel, 4)
    const al = new BufferAttribute(this.life, 4)
    const ak = new BufferAttribute(this.kind, 4)
    for (const a of [ap, av, al, ak]) a.setUsage(DynamicDrawUsage)
    g.setAttribute('position', ap)
    g.setAttribute('aVel', av)
    g.setAttribute('aLife', al)
    g.setAttribute('aKind', ak)
    this.attrs = [ap, av, al, ak]
    this.geometry = g
    this.uniforms = withSharedUniforms({
      uFxTime: { value: 0 },
      uFxWind: { value: new Vector3(1, 0, 0) },
      uFxPixelScale: { value: 620 },
      uFxMaxPx: { value: 64 },
      uFxSoft: { value: 1 },
    })
    this.material = new ShaderMaterial({
      name: 'character-fx',
      uniforms: this.uniforms,
      vertexShader: characterFxVertexShader,
      fragmentShader: characterFxFragmentShader,
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      blendSrcAlpha: OneFactor,
      blendDstAlpha: OneMinusSrcAlphaFactor,
      transparent: false,
      depthWrite: false,
      depthTest: true,
    })
    this.points = new Points(g, this.material)
    this.points.name = 'character-fx'
    this.points.frustumCulled = false
    this.points.visible = false
  }

  /** deterministic 0..1 random (no Math.random: reproducible captures) */
  rand(): number {
    let t = (this.seed += 0x6d2b79f5)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  spawn(time: number, s: FxSpawn): void {
    if (this.written === 0) this.first = this.head
    const i = this.head
    this.head = (this.head + 1) % this.count
    if (this.written < this.count) this.written++
    this.pos[i * 3] = s.x
    this.pos[i * 3 + 1] = s.y
    this.pos[i * 3 + 2] = s.z
    this.vel[i * 4] = s.vx
    this.vel[i * 4 + 1] = s.vy
    this.vel[i * 4 + 2] = s.vz
    this.vel[i * 4 + 3] = s.drag
    this.life[i * 4] = time
    this.life[i * 4 + 1] = s.life
    this.life[i * 4 + 2] = s.size
    this.life[i * 4 + 3] = this.rand()
    this.kind[i * 4] = s.kind
    this.kind[i * 4 + 1] = s.wind
    this.kind[i * 4 + 2] = s.buoy
    this.kind[i * 4 + 3] = s.grow
    if (time + s.life > this.aliveUntil) this.aliveUntil = time + s.life
  }

  /** uploads the slots written since the last flush */
  flush(): void {
    const n = this.written
    if (n === 0) return
    const first = this.first
    for (const a of this.attrs) {
      const size = a.itemSize
      a.clearUpdateRanges()
      if (n >= this.count) a.addUpdateRange(0, this.count * size)
      else if (first + n <= this.count) a.addUpdateRange(first * size, n * size)
      else {
        a.addUpdateRange(first * size, (this.count - first) * size)
        a.addUpdateRange(0, (first + n - this.count) * size)
      }
      a.needsUpdate = true
    }
    this.written = 0
  }

  dispose(): void {
    this.geometry.dispose()
    this.material.dispose()
  }
}
