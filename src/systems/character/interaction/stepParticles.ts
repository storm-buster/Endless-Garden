import {
  CustomBlending,
  DynamicDrawUsage,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  ShaderMaterial,
  Sphere,
  Vector3,
} from 'three'
import { sharedUniforms } from '../../lighting/sharedUniforms'

/**
 * Footstep particles: ONE preallocated instanced system (ring buffer, GPU-animated from
 * spawn data; the CPU only writes a few slots when something spawns).
 *   garden    pollen glints (additive), dust puffs, petal flecks (lit, alpha)
 *   inverted  crimson embers rising (additive HDR), shadows spreading beneath the feet
 *             (flat ground decals, darkening), dark smoke trailing behind movement
 * Premultiplied blending (ONE, ONE_MINUS_SRC_ALPHA): additive kinds write alpha 0, dark
 * kinds darken. Not `transparent` (N8AO would switch to its costly transparency mode),
 * drawn late like the fireflies, depth-tested, no depth writes.
 */
export const STEP_PARTICLES = 192

export const KIND = { pollen: 0, dust: 1, petal: 2, ember: 3, smoke: 4, shadow: 5 } as const
export type ParticleKind = (typeof KIND)[keyof typeof KIND]

const VERT = /* glsl */ `
attribute vec4 aP0;   // spawn xyz, birth time
attribute vec4 aV;    // velocity xyz, life (s)
attribute vec4 aK;    // kind, size (m), seed, growth
uniform float uTime;
uniform vec3 uAmbientSky;
uniform vec3 uKeyLightColor;
varying vec2 vUv;
varying vec4 vCol;
varying float vKind;
varying float vSeed;

void main() {
  float age = uTime - aP0.w;
  float life = aV.w;
  vKind = aK.x;
  vSeed = aK.z;
  if (life <= 0.0 || age < 0.0 || age > life) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    vCol = vec4(0.0);
    vUv = vec2(0.0);
    return;
  }
  float u = age / life;
  int kind = int(aK.x + 0.5);
  float seed = aK.z;
  // per kind: drag (1/s) and vertical acceleration (m/s^2)
  float drag = kind == 0 ? 2.2 : (kind == 1 ? 3.2 : (kind == 2 ? 1.8 : (kind == 3 ? 0.7 : (kind == 4 ? 1.6 : 6.0))));
  float acc = kind == 0 ? 0.04 : (kind == 1 ? -0.05 : (kind == 2 ? -0.32 : (kind == 3 ? 0.42 : (kind == 4 ? 0.12 : 0.0))));
  float travel = (1.0 - exp(-drag * age)) / drag;
  vec3 p = aP0.xyz + aV.xyz * travel;
  p.y += 0.5 * acc * age * age;
  if (kind == 2) {
    // petal flecks flutter as they settle
    p.x += sin(age * 7.0 + seed * 30.0) * 0.03 * u;
    p.z += cos(age * 5.3 + seed * 17.0) * 0.03 * u;
    p.y = max(p.y, aP0.y);
  }
  if (kind == 3) {
    p.x += sin(age * 3.1 + seed * 20.0) * 0.05 * u;
    p.z += cos(age * 2.7 + seed * 11.0) * 0.05 * u;
  }
  float size = aK.y * (1.0 + aK.w * (1.0 - (1.0 - u) * (1.0 - u)));
  float fadeIn = smoothstep(0.0, kind == 5 ? 0.12 : 0.06, u);
  float fadeOut = 1.0 - smoothstep(kind == 3 ? 0.55 : 0.35, 1.0, u);
  float a = fadeIn * fadeOut;
  vec3 lit = uAmbientSky + uKeyLightColor * 0.55;
  if (kind == 0) {
    float tw = 0.65 + 0.35 * sin(age * 13.0 + seed * 50.0);
    vCol = vec4(vec3(1.0, 0.86, 0.5) * (0.35 + 0.4 * dot(lit, vec3(0.33))) * a * tw, 0.0);
  } else if (kind == 1) {
    vCol = vec4(vec3(0.66, 0.6, 0.47) * lit, 1.0) * (0.28 * a);
  } else if (kind == 2) {
    vCol = vec4(mix(vec3(0.96, 0.74, 0.8), vec3(0.99, 0.96, 0.92), step(0.5, seed)) * lit, 1.0) * (0.85 * a);
  } else if (kind == 3) {
    float fl = 0.6 + 0.4 * sin(age * 21.0 + seed * 40.0);
    vCol = vec4(vec3(1.0, 0.16, 0.05) * 2.6 * fl * a, 0.0);
  } else if (kind == 4) {
    vCol = vec4(vec3(0.03, 0.018, 0.035), 1.0) * (0.34 * a);
  } else {
    vCol = vec4(vec3(0.008, 0.0, 0.012), 1.0) * (0.62 * a);
  }
  vUv = position.xy;
  if (kind == 5) {
    // ground-hugging decal (flat quad, slowly turning)
    float r = seed * 6.2832 + age * 0.4;
    vec2 q = vec2(position.x * cos(r) - position.y * sin(r), position.x * sin(r) + position.y * cos(r));
    gl_Position = projectionMatrix * viewMatrix * vec4(p + vec3(q.x, 0.0, q.y) * size, 1.0);
    return;
  }
  vec4 mv = viewMatrix * vec4(p, 1.0);
  mv.xy += position.xy * size;
  gl_Position = projectionMatrix * mv;
}
`

const FRAG = /* glsl */ `
varying vec2 vUv;
varying vec4 vCol;
varying float vKind;
varying float vSeed;

void main() {
  float r2 = dot(vUv, vUv);
  if (r2 >= 1.0) discard;
  float a;
  if (vKind > 4.5) {
    // shadow: dark core with tendrils creeping outward
    float ang = atan(vUv.y, vUv.x);
    float tend = 0.72 + 0.18 * sin(ang * 5.0 + vSeed * 20.0) + 0.1 * sin(ang * 11.0 + vSeed * 7.0);
    float r = sqrt(r2);
    a = 1.0 - smoothstep(tend * 0.45, tend, r);
  } else if (vKind > 1.5 && vKind < 2.5) {
    // petal fleck: small oval
    a = 1.0 - smoothstep(0.55, 1.0, length(vUv * vec2(1.0, 1.7)));
  } else {
    a = exp(-r2 * 3.2) * (1.0 - r2);
  }
  gl_FragColor = vCol * a;
}
`

export interface StepParticles {
  mesh: Mesh
  /** spawns one particle (world position, velocity, life s, kind, size m, growth factor) */
  spawn(time: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, kind: ParticleKind, size: number, grow: number): void
  /** uploads the slots written since the last flush (call once per frame) */
  flush(): void
  dispose(): void
}

export function createStepParticles(count = STEP_PARTICLES): StepParticles {
  const geometry = new InstancedBufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3))
  geometry.setIndex([0, 1, 2, 0, 2, 3])
  const p0 = new InstancedBufferAttribute(new Float32Array(count * 4), 4)
  const v = new InstancedBufferAttribute(new Float32Array(count * 4), 4)
  const k = new InstancedBufferAttribute(new Float32Array(count * 4), 4)
  for (const a of [p0, v, k]) a.setUsage(DynamicDrawUsage)
  geometry.setAttribute('aP0', p0)
  geometry.setAttribute('aV', v)
  geometry.setAttribute('aK', k)
  geometry.instanceCount = count
  geometry.boundingSphere = new Sphere(new Vector3(), 1e6)

  const material = new ShaderMaterial({
    name: 'character-step-particles',
    uniforms: {
      uTime: sharedUniforms.uTime,
      uAmbientSky: sharedUniforms.uAmbientSky,
      uKeyLightColor: sharedUniforms.uKeyLightColor,
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: false,
    depthWrite: false,
    depthTest: true,
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: OneFactor,
    blendDstAlpha: OneMinusSrcAlphaFactor,
  })

  const mesh = new Mesh(geometry, material)
  mesh.name = 'character-step-particles'
  mesh.frustumCulled = false
  mesh.renderOrder = 1001
  mesh.castShadow = false
  mesh.receiveShadow = false

  let head = 0
  let dirty = false
  const pa = p0.array as Float32Array
  const va = v.array as Float32Array
  const ka = k.array as Float32Array

  return {
    mesh,
    spawn(time, x, y, z, vx, vy, vz, life, kind, size, grow) {
      const o = head * 4
      pa[o] = x
      pa[o + 1] = y
      pa[o + 2] = z
      pa[o + 3] = time
      va[o] = vx
      va[o + 1] = vy
      va[o + 2] = vz
      va[o + 3] = life
      ka[o] = kind
      ka[o + 1] = size
      ka[o + 2] = Math.random()
      ka[o + 3] = grow
      head = (head + 1) % count
      dirty = true
    },
    flush() {
      if (!dirty) return
      dirty = false
      p0.needsUpdate = true
      v.needsUpdate = true
      k.needsUpdate = true
    },
    dispose() {
      geometry.dispose()
      material.dispose()
    },
  }
}
