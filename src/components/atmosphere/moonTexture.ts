import {
  BufferGeometry,
  ClampToEdgeWrapping,
  DataTexture,
  Float32BufferAttribute,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  OrthographicCamera,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  UnsignedByteType,
  WebGLRenderTarget,
  type Texture,
  type WebGLRenderer,
} from 'three'
import { glslCommon } from '../../shaders/common'

/**
 * The face of the crimson blood moon (Inverted World), generated once on the GPU.
 *
 * The texture is an orthographic image of the visible hemisphere (disc coordinates
 * q = uv * 2 - 1, |q| <= 1), so craters near the limb are foreshortened exactly like
 * on a real sphere and the sky shader samples it with the disc coordinates directly.
 *   r = albedo (highlands bright, maria dark, crater floors, bright rays)
 *   g = baked relief shading for the fixed moon light (0.5 = flat; crater walls, mountains)
 *   b = maria mask (1 = dark basin) — the crimson creeps over the highlands first
 *   a = fine height (umbral mottling, the "living" surface breathing)
 */
export const MOON_MAP_SIZE_HIGH = 1024
export const MOON_MAP_SIZE_LOW = 512

/** Direction the blood moon is lit from, in its disc frame (x right, y up, z toward the viewer). Mirrored in sky.glsl. */
export const MOON_LIGHT_DISC = [0.36, 0.3, 0.883] as const

const vertexShader = /* glsl */ `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

const generatorSrc = /* glsl */ `
uniform float uSize;
const vec3 EG_MOON_L = normalize(vec3(${MOON_LIGHT_DISC.join(', ')}));

uint egMHash(ivec3 c, uint salt) {
  uvec3 u = uvec3(c + 4096);
  return egHash2(uvec2(u.x * 73856093u ^ u.z * 83492791u, u.y * 19349663u + salt * 2654435761u));
}

float egMUnit(uint h) { return float(h >> 8u) * (1.0 / 16777216.0); }

vec3 egMRand3(uint h) {
  uint h2 = egHash2(uvec2(h, 0x9e3779b9u));
  uint h3 = egHash2(uvec2(h2, h));
  return vec3(egMUnit(h), egMUnit(h2), egMUnit(h3));
}

// trilinear value noise in [-1, 1]
float egMNoise(vec3 p, uint salt) {
  vec3 pf = floor(p);
  vec3 f = p - pf;
  ivec3 i = ivec3(pf);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = egMUnit(egMHash(i, salt));
  float n100 = egMUnit(egMHash(i + ivec3(1, 0, 0), salt));
  float n010 = egMUnit(egMHash(i + ivec3(0, 1, 0), salt));
  float n110 = egMUnit(egMHash(i + ivec3(1, 1, 0), salt));
  float n001 = egMUnit(egMHash(i + ivec3(0, 0, 1), salt));
  float n101 = egMUnit(egMHash(i + ivec3(1, 0, 1), salt));
  float n011 = egMUnit(egMHash(i + ivec3(0, 1, 1), salt));
  float n111 = egMUnit(egMHash(i + ivec3(1, 1, 1), salt));
  float a = mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y);
  float b = mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y);
  return mix(a, b, u.z) * 2.0 - 1.0;
}

float egMFbm(vec3 p, int octaves, uint salt) {
  float s = 0.0;
  float a = 0.5;
  float n = 0.0;
  for (int o = 0; o < 8; o++) {
    if (o >= octaves) break;
    s += a * egMNoise(p, salt + uint(o) * 131u);
    n += a;
    a *= 0.52;
    p = p * 2.03 + vec3(1.7, -3.1, 2.3);
  }
  return s / n;
}

// One scale of craters on the sphere (p on the unit sphere). Adds height, returns
// albedo changes through the inout terms.
void egMCraters(vec3 p, float freq, float prob, float depth, uint salt, inout float h, inout float fresh, inout float floorDark) {
  vec3 g = p * freq;
  vec3 gf = floor(g);
  ivec3 base = ivec3(gf);
  for (int z = -1; z <= 1; z++)
  for (int y = -1; y <= 1; y++)
  for (int x = -1; x <= 1; x++) {
    ivec3 c = base + ivec3(x, y, z);
    uint hh = egMHash(c, salt);
    if (egMUnit(hh) > prob) continue;
    vec3 rnd = egMRand3(hh ^ 0x51ed27u);
    vec3 centre = vec3(c) + rnd;
    float R = mix(0.16, 0.48, rnd.x * rnd.x);
    vec3 d = g - centre;
    float r = length(d) / R;
    if (r > 3.2) continue;
    float k = depth * R;
    // bowl, raised rim, ejecta blanket; large craters get flat floors and a central peak
    float bowl = r < 1.0 ? -(1.0 - r * r) : 0.0;
    float big = smoothstep(0.3, 0.45, R);
    bowl = mix(bowl, max(bowl, -0.55), big);
    float rim = exp(-((r - 1.0) * (r - 1.0)) * 28.0);
    float ejecta = r > 1.0 ? exp(-(r - 1.0) * 2.6) * 0.16 : 0.0;
    float peak = big * exp(-r * r * 40.0) * 0.45;
    h += k * (bowl * 0.9 + rim * 0.38 + ejecta + peak);
    // young craters: bright floors and rays
    float young = step(0.82, rnd.y);
    if (young > 0.0 && r > 0.9) {
      vec3 dn = normalize(d - p * dot(d, p) + 1e-5);
      float ang = egMNoise(dn * 9.0 + rnd * 31.0, salt + 7u);
      float rays = smoothstep(0.25, 0.85, ang) * exp(-(r - 1.0) * 0.9);
      fresh += rays * 0.55;
    }
    fresh += young * (r < 1.05 ? 0.35 * (1.0 - r * 0.5) : 0.0);
    floorDark += (1.0 - young) * big * (r < 0.85 ? 0.5 : 0.0);
  }
}

// height (x), albedo (y), maria (z), fine (w) at a sphere point
vec4 egMoonSurface(vec3 p) {
  // dark basaltic maria: smooth, low-frequency basins
  float mBase = egMFbm(p * 1.6 + vec3(3.1, -1.7, 0.4), 4, 11u);
  float maria = smoothstep(0.02, 0.28, mBase + 0.12 * egMFbm(p * 5.0, 3, 23u));
  // highlands: rough, mountainous
  float rough = egMFbm(p * 9.0 + vec3(-2.3, 4.1, 1.9), 6, 37u);
  float h = 0.05 * rough * (1.0 - 0.7 * maria) - 0.03 * maria;
  float fresh = 0.0;
  float floorDark = 0.0;
  // craters at four scales: few large basins, many small pits (fewer inside the maria)
  egMCraters(p, 3.0, 0.30, 0.05, 101u, h, fresh, floorDark);
  egMCraters(p, 7.0, 0.42, 0.04, 211u, h, fresh, floorDark);
  egMCraters(p, 16.0, 0.55 - 0.25 * maria, 0.035, 307u, h, fresh, floorDark);
  egMCraters(p, 38.0, 0.6 - 0.3 * maria, 0.03, 401u, h, fresh, floorDark);
  float fine = egMFbm(p * 60.0, 3, 59u);
  h += 0.004 * fine;
  float albedo = mix(0.66, 0.3, maria);
  albedo *= 0.86 + 0.14 * egMFbm(p * 22.0 + vec3(5.0), 3, 71u);
  albedo += 0.24 * min(fresh, 1.2);
  albedo *= 1.0 - 0.2 * min(floorDark, 1.0);
  return vec4(h, clamp(albedo, 0.0, 1.0), maria, fine);
}

vec3 egMSphere(vec2 q) {
  float rr = dot(q, q);
  if (rr > 0.996) q *= sqrt(0.996 / rr);
  return vec3(q, sqrt(max(1.0 - dot(q, q), 0.0)));
}

void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec2 q = uv * 2.0 - 1.0;
  float e = 2.0 / uSize;
  vec3 p0 = egMSphere(q);
  vec3 px = egMSphere(q + vec2(e, 0.0));
  vec3 py = egMSphere(q + vec2(0.0, e));
  vec4 s0 = egMoonSurface(p0);
  float hx = egMoonSurface(px).x;
  float hy = egMoonSurface(py).x;
  // displaced surface -> perturbed normal; bake the relief against the smooth sphere
  const float exaggerate = 2.2;
  vec3 P0 = p0 * (1.0 + exaggerate * s0.x);
  vec3 PX = px * (1.0 + exaggerate * hx);
  vec3 PY = py * (1.0 + exaggerate * hy);
  vec3 n = normalize(cross(PX - P0, PY - P0));
  if (dot(n, p0) < 0.0) n = -n;
  float relief = dot(n, EG_MOON_L) - dot(p0, EG_MOON_L);
  gl_FragColor = vec4(s0.y, clamp(0.5 + relief * 1.1, 0.0, 1.0), s0.z, clamp(0.5 + s0.w * 0.9, 0.0, 1.0));
}
`

const fragmentShader = `${glslCommon({ terrain: false, atmosphere: false, wind: false, lighting: false })}\n${generatorSrc}`

/** 1x1 stand-in until the generated face exists (a plain mid-grey moon). */
export function createMoonPlaceholder(): DataTexture {
  const t = new DataTexture(new Uint8Array([150, 128, 64, 128]), 1, 1)
  t.wrapS = ClampToEdgeWrapping
  t.wrapT = ClampToEdgeWrapping
  t.needsUpdate = true
  return t
}

/**
 * Renders the blood-moon face once (a few to a few tens of milliseconds at mount).
 * The caller owns (and disposes) the returned target.
 */
export function renderMoonMap(gl: WebGLRenderer, size: number): WebGLRenderTarget {
  const target = new WebGLRenderTarget(size, size, {
    type: UnsignedByteType,
    format: RGBAFormat,
    minFilter: LinearMipmapLinearFilter,
    magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping,
    wrapT: ClampToEdgeWrapping,
    generateMipmaps: true,
    anisotropy: 1,
    depthBuffer: false,
    stencilBuffer: false,
  })
  target.texture.name = 'eg-blood-moon-map'

  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
  const material = new ShaderMaterial({
    name: 'eg-blood-moon-generator',
    vertexShader,
    fragmentShader,
    uniforms: { uSize: { value: size } },
    depthTest: false,
    depthWrite: false,
  })
  const mesh = new Mesh(geometry, material)
  mesh.frustumCulled = false
  const scene = new Scene()
  scene.add(mesh)
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)

  const previous = gl.getRenderTarget()
  gl.setRenderTarget(target)
  gl.render(scene, camera)
  gl.setRenderTarget(previous)

  geometry.dispose()
  material.dispose()
  return target
}

export type MoonMap = Texture
