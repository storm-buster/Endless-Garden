import {
  BufferGeometry,
  ClampToEdgeWrapping,
  Float32BufferAttribute,
  LinearFilter,
  Mesh,
  NearestFilter,
  OrthographicCamera,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  UnsignedByteType,
  Vector4,
  WebGLRenderTarget,
  type IUniform,
  type MagnificationTextureFilter,
  type Texture,
  type WebGLRenderer,
} from 'three'
import { glslCommon } from '../../shaders/common'
import { MEADOW_GLSL } from '../../shaders/vegetation/meadowGlsl'

/**
 * The meadow maps: the meadow field around the camera rendered into two small
 * textures, so the grass (per vertex) and the painted terrain (per pixel) read it with
 * one texture fetch instead of evaluating the whole field (Voronoi colonies + ≈ 13
 * noise calls) again and again.
 *
 *  species map (nearest): which flower grows on each 0.625 m patch of ground. Each
 *    texel draws one species exactly like the scatter worker draws a candidate — the
 *    colony species (or its neighbour across a soft border), or, in mixed areas, the
 *    regional mix coherent over 1.5 m clusters — so the grass-borne blooms show the
 *    same colonies, borders and mixes as the real flowers.
 *    r = species / 8, g = bloom coverage of that species × meadow density (the chance
 *    that a flower stands here), b = meadow density.
 *  paint map (linear): the painted bloom of the terrain (`vgMeadowBloom`),
 *    rgb = sqrt(linear bloom colour) (8-bit precision for dark tones), a = coverage.
 *
 * 256² texels over 160 m. The window snaps to 8-texel steps and is re-rendered only
 * when the camera crosses a step (every 5 m), which costs well under a millisecond.
 */
export const MEADOW_MAP_TEXELS = 256
export const MEADOW_MAP_EXTENT = 160
const SNAP_TEXELS = 8

export const meadowMapUniforms: {
  uMeadowMap: IUniform<Texture | null>
  uMeadowPaint: IUniform<Texture | null>
  uMeadowMapRect: IUniform<Vector4>
} = {
  uMeadowMap: { value: null },
  uMeadowPaint: { value: null },
  // xy: world xz of the maps' corner, z: 1 / extent, w: 1 once the maps hold data
  uMeadowMapRect: { value: new Vector4(0, 0, 1 / MEADOW_MAP_EXTENT, 0) },
}

/**
 * GLSL: species map lookup. Returns (species, coverage, density, valid); valid = 0
 * outside the map or before the first render.
 */
export const MEADOW_MAP_GLSL = /* glsl */ `
#ifndef VG_MEADOW_MAP
#define VG_MEADOW_MAP
uniform sampler2D uMeadowMap;
#ifndef VG_MEADOW_RECT
#define VG_MEADOW_RECT
uniform vec4 uMeadowMapRect;
#endif
vec4 vgMeadowMapAt(vec2 xz) {
  vec2 uv = (xz - uMeadowMapRect.xy) * uMeadowMapRect.z;
  vec4 t = textureLod(uMeadowMap, uv, 0.0);
  vec2 inside = step(vec2(0.0), uv) * step(uv, vec2(1.0));
  return vec4(floor(t.r * 8.0 + 0.5), t.g, t.b, inside.x * inside.y * uMeadowMapRect.w);
}
#endif
`

/**
 * GLSL: paint map lookup. Returns false outside the map (keep a margin of two texels
 * so bilinear filtering never reads past the edge); `bloom` = (linear colour, coverage).
 */
export const MEADOW_PAINT_GLSL = /* glsl */ `
#ifndef VG_MEADOW_PAINT
#define VG_MEADOW_PAINT
uniform sampler2D uMeadowPaint;
#ifndef VG_MEADOW_RECT
#define VG_MEADOW_RECT
uniform vec4 uMeadowMapRect;
#endif
bool vgMeadowPaintAt(vec2 xz, out vec4 bloom) {
  vec2 uv = (xz - uMeadowMapRect.xy) * uMeadowMapRect.z;
  const float m = ${(2 / MEADOW_MAP_TEXELS).toFixed(6)};
  if (uMeadowMapRect.w < 0.5 || any(lessThan(uv, vec2(m))) || any(greaterThan(uv, vec2(1.0 - m)))) return false;
  vec4 t = textureLod(uMeadowPaint, uv, 0.0);
  bloom = vec4(t.rgb * t.rgb, t.a);
  return true;
}
#endif
`

const vertexShader = /* glsl */ `
uniform vec4 uRect;
varying vec2 vXZ;
void main() {
  // the quad spans the map window exactly: fragments sit at texel centres
  vXZ = uRect.xy + (position.xy * 0.5 + 0.5) * uRect.z;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

const common = `${glslCommon({ terrain: true, atmosphere: false, wind: false, lighting: false })}\n${MEADOW_GLSL}`

const speciesFragment = /* glsl */ `
${common}
varying vec2 vXZ;
// independent per-cell random streams
float vgMapRand(vec2 cell, uint salt) {
  return egHashToUnit(egHash2(uvec2(cell + 65536.0) ^ uvec2(salt * 0x9e3779b9u, salt * 0x85ebca6bu)));
}
void main() {
  VgMeadow m = vgMeadow(vXZ, egTerrainHeight(vXZ));
  vec2 texel = floor(vXZ * ${(MEADOW_MAP_TEXELS / MEADOW_MAP_EXTENT).toFixed(4)});
  int s;
  if (vgMapRand(texel, 1u) < m.mixed) {
    // regional mix, coherent over 1.5 m clusters (as in the scatter worker)
    float u = vgMapRand(floor(vXZ / 1.5), 2u) * 0.85 + vgMapRand(texel, 3u) * 0.15;
    s = vgPick(m.w0, m.w1, u);
  } else {
    s = vgMapRand(texel, 4u) < m.t ? m.b : m.a;
  }
  gl_FragColor = vec4(float(s) / 8.0, clamp(vgCover(s) * m.density, 0.0, 1.0), m.density, 1.0);
}
`

const paintFragment = /* glsl */ `
${common}
varying vec2 vXZ;
void main() {
  vec4 bloom = vgMeadowBloom(vgMeadow(vXZ, egTerrainHeight(vXZ)), 1.0);
  gl_FragColor = vec4(sqrt(clamp(bloom.rgb, 0.0, 1.0)), clamp(bloom.a, 0.0, 1.0));
}
`

interface Layer {
  target: WebGLRenderTarget
  scene: Scene
  material: ShaderMaterial
}

export class MeadowMap {
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private readonly geometry: BufferGeometry
  private readonly rect = new Vector4()
  private readonly species: Layer
  private readonly paint: Layer
  private cornerX = Number.NaN
  private cornerZ = Number.NaN

  constructor() {
    this.geometry = new BufferGeometry()
    this.geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3))
    this.geometry.setIndex([0, 1, 2, 2, 1, 3])
    this.species = this.layer('eg-meadow-species', speciesFragment, NearestFilter)
    this.paint = this.layer('eg-meadow-paint', paintFragment, LinearFilter)
    meadowMapUniforms.uMeadowMap.value = this.species.target.texture
    meadowMapUniforms.uMeadowPaint.value = this.paint.target.texture
  }

  private layer(name: string, fragmentShader: string, filter: MagnificationTextureFilter): Layer {
    const target = new WebGLRenderTarget(MEADOW_MAP_TEXELS, MEADOW_MAP_TEXELS, {
      type: UnsignedByteType,
      format: RGBAFormat,
      minFilter: filter,
      magFilter: filter,
      wrapS: ClampToEdgeWrapping,
      wrapT: ClampToEdgeWrapping,
      generateMipmaps: false,
      depthBuffer: false,
      stencilBuffer: false,
    })
    target.texture.name = name
    const material = new ShaderMaterial({
      name: `${name}-generator`,
      vertexShader,
      fragmentShader,
      uniforms: { uRect: { value: this.rect } },
      depthTest: false,
      depthWrite: false,
    })
    const mesh = new Mesh(this.geometry, material)
    mesh.frustumCulled = false
    const scene = new Scene()
    scene.add(mesh)
    return { target, scene, material }
  }

  /** Re-renders the maps when the camera left the current snap step. */
  update(gl: WebGLRenderer, x: number, z: number): void {
    const step = (MEADOW_MAP_EXTENT / MEADOW_MAP_TEXELS) * SNAP_TEXELS
    const cornerX = Math.round(x / step) * step - MEADOW_MAP_EXTENT / 2
    const cornerZ = Math.round(z / step) * step - MEADOW_MAP_EXTENT / 2
    if (cornerX === this.cornerX && cornerZ === this.cornerZ) return
    this.cornerX = cornerX
    this.cornerZ = cornerZ
    this.rect.set(cornerX, cornerZ, MEADOW_MAP_EXTENT, 0)
    const previous = gl.getRenderTarget()
    for (const l of [this.species, this.paint]) {
      gl.setRenderTarget(l.target)
      gl.render(l.scene, this.camera)
    }
    gl.setRenderTarget(previous)
    meadowMapUniforms.uMeadowMapRect.value.set(cornerX, cornerZ, 1 / MEADOW_MAP_EXTENT, 1)
  }

  dispose(): void {
    if (meadowMapUniforms.uMeadowMap.value === this.species.target.texture) {
      meadowMapUniforms.uMeadowMap.value = null
      meadowMapUniforms.uMeadowPaint.value = null
      meadowMapUniforms.uMeadowMapRect.value.w = 0
    }
    for (const l of [this.species, this.paint]) {
      l.target.dispose()
      l.material.dispose()
    }
    this.geometry.dispose()
  }
}
