import {
  BufferGeometry,
  Float32BufferAttribute,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  OrthographicCamera,
  RGBAFormat,
  RepeatWrapping,
  Scene,
  ShaderMaterial,
  UnsignedByteType,
  WebGLRenderTarget,
  type WebGLRenderer,
} from 'three'
import { glslCommon } from '../../shaders/common'
import cloudNoiseSrc from '../../shaders/atmosphere/cloudNoise.glsl?raw'

/** Resolution of the tileable sky noise texture (uCloudMap). */
export const CLOUD_MAP_SIZE = 512

const vertexShader = /* glsl */ `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

const fragmentShader = `${glslCommon({ terrain: false, atmosphere: false, wind: false, lighting: false })}\n${cloudNoiseSrc}`

/**
 * Renders the tileable sky noise (cloud shape, puffs, broad and fine fBm) once on the
 * GPU into a mipmapped, repeating RGBA8 render target. A few milliseconds at mount;
 * the caller owns (and disposes) the returned target.
 */
export function renderCloudMap(gl: WebGLRenderer, size = CLOUD_MAP_SIZE): WebGLRenderTarget {
  const target = new WebGLRenderTarget(size, size, {
    type: UnsignedByteType,
    format: RGBAFormat,
    minFilter: LinearMipmapLinearFilter,
    magFilter: LinearFilter,
    wrapS: RepeatWrapping,
    wrapT: RepeatWrapping,
    generateMipmaps: true,
    anisotropy: Math.min(4, gl.capabilities.getMaxAnisotropy()),
    depthBuffer: false,
    stencilBuffer: false,
  })
  target.texture.name = 'eg-cloud-map'

  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
  const material = new ShaderMaterial({
    name: 'eg-cloud-map-generator',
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
  gl.render(scene, camera) // mipmaps are generated when the target is released
  gl.setRenderTarget(previous)

  geometry.dispose()
  material.dispose()
  return target
}
