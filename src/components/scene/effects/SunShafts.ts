import { BlendFunction, GodRaysEffect, KernelSize } from 'postprocessing'
import { AdditiveBlending, Camera, Mesh, PlaneGeometry, ShaderMaterial, Vector3 } from 'three'
import { glslCommon } from '../../../shaders/common'
import { withSharedUniforms } from '../../../systems/lighting/sharedUniforms'
import type { EnvironmentState } from '../../../systems/lighting/environment'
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
varying vec2 vUv;
varying vec3 vDir;
void main() {
  float r = length(vUv - 0.5) * 2.0;
  float core = exp(-r * r * 10.0);
  float halo = exp(-r * r * 3.0) * 0.35;
  float a = (core + halo) * (1.0 - smoothstep(0.85, 1.0, r));
  a *= egCloudTransmittance(normalize(vDir));
  gl_FragColor = vec4(uShaftColor * a, a);
}
`

function makeBillboard(): Mesh<PlaneGeometry, ShaderMaterial> {
  const material = new ShaderMaterial({
    uniforms: withSharedUniforms({ uShaftColor: { value: new Vector3(1, 0.9, 0.7) } }),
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

  constructor(camera: Camera) {
    this.source = makeBillboard()
    this.effect = new GodRaysEffect(camera, this.source, {
      blendFunction: BlendFunction.ADD,
      samples: 48,
      density: 0.94,
      decay: 0.93,
      weight: 0.32,
      exposure: 0.42,
      clampMax: 1,
      blur: true,
      kernelSize: KernelSize.SMALL,
      resolutionScale: 0.5,
    })
  }

  /** Per-frame update; returns the current shaft strength (0..1). */
  update(camera: Camera, env: EnvironmentState, scale = 1): number {
    const sun = env.sunDirection
    this.tmp.copy(sun).multiplyScalar(DISTANCE).add(camera.position)
    this.source.position.copy(this.tmp)
    this.source.quaternion.copy(camera.quaternion)
    this.source.updateMatrixWorld()

    // strongest when the sun is low (golden hour, sunrise/sunset), subtle at noon
    const elev = sun.y
    const visible = smoothstep(-0.03, 0.03, elev)
    const low = 1 - smoothstep(0.12, 0.6, elev)
    const strength = visible * (0.25 + 0.75 * low) * scale
    const c = env.sunColor
    const u = this.source.material.uniforms.uShaftColor.value as Vector3
    const k = 0.55 + 0.45 * low
    u.set(Math.min(1, c.r * k), Math.min(1, c.g * k), Math.min(1, c.b * k))
    this.effect.blendMode.opacity.value = strength
    return strength
  }

  dispose(): void {
    this.effect.dispose()
    this.source.geometry.dispose()
    this.source.material.dispose()
  }
}
