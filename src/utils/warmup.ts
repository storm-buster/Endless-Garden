import { HalfFloatType, WebGLRenderTarget, type Camera, type Object3D, type Scene, type WebGLRenderer } from 'three'

/**
 * Pre-compiles the shader programs of `object` (and its children, hidden or not) in the
 * variant the post-processing composer will actually draw them with.
 *
 * The composer renders the scene into a linear half-float render target, and three.js
 * keys programs by the output colour space of the current target: a plain
 * `renderer.compile()` from a React effect (no target bound → sRGB screen output)
 * compiles a variant that is never used, and the real one is then compiled on the
 * object's first visible frame — a multi-second hitch on ANGLE/D3D11 when objects that
 * are hidden in the garden (Inverted World particles, night petals) first appear.
 */
let warmTarget: WebGLRenderTarget | null = null

export function compileForComposer(gl: WebGLRenderer, object: Object3D, camera: Camera, scene?: Scene): void {
  warmTarget ??= new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: true })
  const hidden: Object3D[] = []
  object.traverse((o) => {
    if (!o.visible) {
      hidden.push(o)
      o.visible = true
    }
  })
  const previous = gl.getRenderTarget()
  try {
    gl.setRenderTarget(warmTarget)
    gl.compile(object, camera, scene)
  } finally {
    gl.setRenderTarget(previous)
    for (const o of hidden) o.visible = false
  }
}
