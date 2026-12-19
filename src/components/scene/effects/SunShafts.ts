import { BlendFunction, GodRaysEffect, KernelSize } from 'postprocessing'
import { AdditiveBlending, Camera, Mesh, PlaneGeometry, ShaderMaterial, Vector3 } from 'three'
import { glslCommon } from '../../../shaders/common'
import { withSharedUniforms } from '../../../systems/lighting/sharedUniforms'
import type { EnvironmentState } from '../../../systems/lighting/environment'
import { worldUniforms } from '../../../systems/world/worldUniforms'
import { smoothstep } from '../../../utils/math'

/**
 * Crepuscular rays ("god rays") streaming through flower silhouettes when looking
 * toward a low sun.
 *
 * A soft, camera-facing glow billboard is placed far along the sun direction. The
 * postprocessing GodRaysEffect renders it against the scene depth (so stems, petals and
 * hills occlude it), radially blurs the result at half resolution and adds it to the HDR
 * image before bloom and tone mapping. The billboard fades behind clouds
 * (`egCloudTransmittance`, provided by the atmosphere chunk) and with the sun's
 * elevation: rays are strongest at golden hour, sunrise and sunset, subtle at noon and
 * absent at night.
 */
const DISTANCE = 1500
const RADIUS = 150

/** God-ray shape of the garden sun (unchanged garden values). */
const GARDEN_RAYS = { density: 0.94, decay: 0.93, weight: 0.32, exposure: 0.42 } as const

/**
 * Inverted World: the blood moon is the source. A larger billboard shaped as a ring hugging
 * the moon's limb (the disc stays crisp) and longer, fainter rays: crimson beams through the
 * storm clouds (egCloudTransmittance) and the flower silhouettes (scene depth). Subtle: the
 * night sky is ~50× darker than a sunset sky, so the source is a few % of the sun's.
 */
const MOON_RAYS = {
  density: 0.97,
  decay: 0.955,
  weight: 0.3,
  exposure: 0.45,
  /** billboard scale (× RADIUS) */
  size: 1.7,
  /** overall shaft opacity at night */
  strength: 0.6,
  /** fraction of the night strength by day */
  day: 0.5,
  /** extra strength with the moon's pulse (uBloodMoon.w) */
  pulse: 0.6,
  /** colour scale (× the moon light's hue) and floor of the minor channels */
  color: 0.035,
  minGreen: 0.1,
  minBlue: 0.08,
} as const

const vertexShader = /* glsl */ `
varying vec2 vUv;
varying vec3 vDir;
void main() {
  vUv = uv;
  vec4 world = modelMatrix * vec4(position, 1.0);
  vDir = normalize(world.xyz - cameraPosition);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`

const fragmentShader = /* glsl */ `
${glslCommon({ terrain: false, wind: false, lighting: false })}
#ifndef EG_HAS_CLOUD_TRANSMITTANCE
float egCloudTransmittanceFallback(vec3 d) { return 1.0; }
#define egCloudTransmittance egCloudTransmittanceFallback
#endif
uniform vec3 uShaftColor;
// 0 = garden sun (soft disc); > 0 = blood moon: radius of its limb in billboard units — the
// source becomes a ring hugging the limb, so the crimson disc itself stays crisp
uniform float uShaftRing;
varying vec2 vUv;
varying vec3 vDir;
void main() {
  float r = length(vUv - 0.5) * 2.0;
  float a;
  if (uShaftRing > 0.0) {
    float e = (r - uShaftRing * 1.04) / 0.07;
    a = (exp(-e * e) + 0.22 * exp(-r * r * 3.0)) * smoothstep(uShaftRing * 0.92, uShaftRing * 1.04, r);
  } else {
    float core = exp(-r * r * 10.0);
    float halo = exp(-r * r * 3.0) * 0.35;
    a = core + halo;
  }
  a *= (1.0 - smoothstep(0.85, 1.0, r));
  a *= egCloudTransmittance(normalize(vDir));
  gl_FragColor = vec4(uShaftColor * a, a);
}
`

function makeBillboard(): Mesh<PlaneGeometry, ShaderMaterial> {
  const material = new ShaderMaterial({
    uniforms: withSharedUniforms({ uShaftColor: { value: new Vector3(1, 0.9, 0.7) }, uShaftRing: { value: 0 } }),
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: AdditiveBlending,
  })
  const mesh = new Mesh(new PlaneGeometry(RADIUS * 2, RADIUS * 2), material)
  mesh.frustumCulled = false
  mesh.name = 'sun-shaft-source'
  return mesh
}

export class SunShafts {
  readonly effect: GodRaysEffect
  readonly source: Mesh<PlaneGeometry, ShaderMaterial>
  private readonly tmp = new Vector3()
  /** true while the billboard sits on the blood moon (Inverted World) */
  private moonSource = false

  constructor(camera: Camera) {
    this.source = makeBillboard()
    this.effect = new GodRaysEffect(camera, this.source, {
      blendFunction: BlendFunction.ADD,
      samples: 48,
      density: GARDEN_RAYS.density,
      decay: GARDEN_RAYS.decay,
      weight: GARDEN_RAYS.weight,
      exposure: GARDEN_RAYS.exposure,
      clampMax: 1,
      blur: true,
      kernelSize: KernelSize.SMALL,
      resolutionScale: 0.5,
    })
  }

  /**
   * Per-frame update; returns the current shaft strength (0..1).
   *
   * `sunGate` / `moonGate` crossfade the source for the Inverted World (see invertedPost.ts):
   * the garden sun's shafts fade away first during the eclipse, then the billboard moves to
   * the blood moon (while both gates are 0) and crimson beams fade in. (1, 0) = garden.
   */
  update(camera: Camera, env: EnvironmentState, scale = 1, sunGate = 1, moonGate = 0): number {
    const moon = moonGate > 0
    if (moon !== this.moonSource) this.setRays(moon)
    const dir = moon ? worldUniforms.uBloodMoonDir.value : env.sunDirection
    this.tmp.copy(dir).multiplyScalar(DISTANCE).add(camera.position)
    this.source.position.copy(this.tmp)
    this.source.quaternion.copy(camera.quaternion)
    this.source.updateMatrixWorld()

    const u = this.source.material.uniforms.uShaftColor.value as Vector3
    if (moon) {
      const strength = this.updateMoon(env, u, moonGate) * scale
      this.effect.blendMode.opacity.value = strength
      return strength
    }

    // strongest when the sun is low (golden hour, sunrise/sunset), subtle at noon
    const sun = env.sunDirection
    const elev = sun.y
    const visible = smoothstep(-0.03, 0.03, elev)
    const low = 1 - smoothstep(0.12, 0.6, elev)
    const strength = visible * (0.25 + 0.75 * low) * scale * sunGate
    const c = env.sunColor
    const k = 0.55 + 0.45 * low
    u.set(Math.min(1, c.r * k), Math.min(1, c.g * k), Math.min(1, c.b * k))
    this.effect.blendMode.opacity.value = strength
    return strength
  }

  /** Crimson beams from the blood moon: subtle by day, stronger at night, pulsing with it. */
  private updateMoon(env: EnvironmentState, u: Vector3, gate: number): number {
    const bm = worldUniforms.uBloodMoon.value // x visibility, y angular radius, z reveal, w pulse
    const light = worldUniforms.uBloodMoonLight.value
    const peak = Math.max(light.r, light.g, light.b)
    if (peak > 1e-5) {
      // the moon's hue, with a little body in g/b so the beams read as light, not paint
      u.set(1, Math.max(light.g / peak, MOON_RAYS.minGreen), Math.max(light.b / peak, MOON_RAYS.minBlue))
    } else {
      u.set(1, MOON_RAYS.minGreen, MOON_RAYS.minBlue)
    }
    u.multiplyScalar(MOON_RAYS.color)
    // the ring hugs the limb: the moon's angular radius in billboard units
    this.source.material.uniforms.uShaftRing.value = Math.min(0.8, (Math.tan(bm.y) * DISTANCE) / (RADIUS * MOON_RAYS.size))
    const night = 1 - env.dayFactor
    const pulse = 1 + MOON_RAYS.pulse * bm.w
    return gate * bm.x * bm.z * MOON_RAYS.strength * (MOON_RAYS.day + (1 - MOON_RAYS.day) * night) * pulse
  }

  /** Switches the ray shape between the garden sun and the (larger, longer) blood moon. */
  private setRays(moon: boolean): void {
    this.moonSource = moon
    const r = moon ? MOON_RAYS : GARDEN_RAYS
    const m = this.effect.godRaysMaterial
    m.density = r.density
    m.decay = r.decay
    m.weight = r.weight
    m.exposure = r.exposure
    const k = moon ? MOON_RAYS.size : 1
    this.source.scale.set(k, k, k)
    if (!moon) this.source.material.uniforms.uShaftRing.value = 0
  }

  dispose(): void {
    this.effect.dispose()
    this.source.geometry.dispose()
    this.source.material.dispose()
  }
}
