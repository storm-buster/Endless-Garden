import {
  MeshDepthMaterial,
  MeshLambertMaterial,
  MeshStandardMaterial,
  type IUniform,
  type MeshLambertMaterialParameters,
  type MeshStandardMaterialParameters,
  type WebGLProgramParametersWithUniforms,
} from 'three'
import { glslCommon } from '../common'
import { globalUniforms } from '../../systems/lighting/sharedUniforms'

/**
 * Garden material factory.
 *
 * Wraps three's MeshStandardMaterial / MeshLambertMaterial (so shadows, instancing,
 * the hemisphere light and the SunLight cascades all work out of the box) and patches
 * them with:
 *   - the shared GLSL library (noise, terrain, wind, atmosphere, lighting)
 *   - world-space vertex hooks applied identically to the colour *and* shadow pass
 *   - atmospheric fog/mist that matches the sky dome (replaces three's fog)
 *   - thin-surface translucency (petals and grass glow when back-lit)
 *   - soft local illumination from nearby fireflies
 *   - optional dawn dew glints
 *
 * Vertex hook contract (all GLSL, inserted verbatim, no braces added — prefix your
 * local variable names to avoid collisions):
 *
 *   vertexPars    global scope: attributes, varyings, helper functions
 *   vertexNormal  after <beginnormal_vertex>: may modify `objectNormal` (object space).
 *                 Main pass only — must not be required by vertexObject/vertexWorld.
 *   vertexObject  after <begin_vertex>: may modify `transformed` (object space).
 *   vertexWorld   after the model/instance transform: may modify `egWorld` (vec4 world
 *                 position). `egOrigin` (vec3) is the instance origin in world space.
 *
 * Fragment hook contract:
 *
 *   fragmentPars  global scope
 *   fragmentColor after <color_fragment>: may modify `diffuseColor` (vec4) and add to
 *                 `totalEmissiveRadiance`. `vEgWorldPos` (vec3) is available.
 *   fragmentNormal after <normal_fragment_maps>: may modify 
ormal (view space, already
 *                 flipped toward the viewer on double-sided back faces; gl_FrontFacing
 *                 tells which side is drawn).
 *   fragmentRoughness after <roughnessmap_fragment> ('standard' lighting only): may
 *                 modify oughnessFactor (e.g. glossy petals on matte stems).
 *   fragmentLight inside the lighting block, after the built-in garden terms: may add to
 *                 `reflectedLight.directDiffuse/directSpecular/indirectDiffuse`;
 *                 `directLight` (key light incl. shadow), `geometryNormal`,
 *                 `geometryViewDir` (view space) and `material.diffuseColor` are available.
 *
 * Shared uniforms (sharedUniforms.ts) are always bound by reference. Extra uniforms can
 * be supplied through `uniforms`; keep a reference to update them later.
 */
export interface GardenShaderHooks {
  uniforms?: Record<string, IUniform>
  vertexPars?: string
  vertexNormal?: string
  vertexObject?: string
  vertexWorld?: string
  fragmentPars?: string
  fragmentColor?: string
  fragmentNormal?: string
  fragmentRoughness?: string
  fragmentLight?: string
}

export interface GardenMaterialOptions extends GardenShaderHooks {
  /** Used in the program cache key and for debugging. */
  name: string
  /** 'standard' (PBR, default) or 'lambert' (cheaper, diffuse only). */
  lighting?: 'standard' | 'lambert'
  params?: MeshStandardMaterialParameters & MeshLambertMaterialParameters
  /** Include the terrain height chunk (egTerrainHeight/egTerrainNormal). Default false. */
  terrain?: boolean
  /** Include the wind chunk (egWindVector/egBend…). Default true. */
  wind?: boolean
  /** Atmospheric fog + mist. Default true. */
  fog?: boolean
  /** Back-light translucency strength (0 disables). Default 0. */
  translucency?: number
  /** Soft light from nearby fireflies. Default true. */
  fireflyLights?: boolean
  /** Dawn dew glint strength (0 disables). Default 0. */
  dew?: number
}

export interface GardenMaterialSet<M extends MeshStandardMaterial | MeshLambertMaterial> {
  material: M
  /** Assign to `mesh.customDepthMaterial` so shadows follow the same vertex hooks. */
  depthMaterial: MeshDepthMaterial
  /** Material-specific uniforms (shared uniforms excluded). */
  uniforms: Record<string, IUniform>
  dispose: () => void
}

function hashString(s: string): string {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

function replaceOnce(src: string, token: string, replacement: string, label: string): string {
  const idx = src.indexOf(token)
  if (idx < 0) throw new Error(`gardenMaterial(${label}): shader token not found: ${token}`)
  return src.slice(0, idx) + replacement + src.slice(idx + token.length)
}

const PROJECT_VERTEX = /* glsl */ `
  vec4 egWorld = vec4(transformed, 1.0);
  vec4 egOrigin4 = vec4(0.0, 0.0, 0.0, 1.0);
  #ifdef USE_BATCHING
    egWorld = batchingMatrix * egWorld;
    egOrigin4 = batchingMatrix * egOrigin4;
  #endif
  #ifdef USE_INSTANCING
    egWorld = instanceMatrix * egWorld;
    egOrigin4 = instanceMatrix * egOrigin4;
  #endif
  egWorld = modelMatrix * egWorld;
  vec3 egOrigin = (modelMatrix * egOrigin4).xyz;
  /*__EG_VERTEX_WORLD__*/
  vEgWorldPos = egWorld.xyz;
  vec4 mvPosition = viewMatrix * egWorld;
  gl_Position = projectionMatrix * mvPosition;
`

const GARDEN_LIGHT_TERMS = /* glsl */ `
#if ( NUM_DIR_LIGHTS > 0 ) || ( NUM_SUN_LIGHTS > 0 )
  // drifting cloud shadows: the key light is the only direct light, so scaling the
  // accumulated direct terms is exact
  {
    float egCloudSh = egCloudShadow( vEgWorldPos );
    // the Tree of Eternity's canopy (1 away from it)
    egCloudSh *= egTreeCanopyShade( vEgWorldPos, inverseTransformDirection( directLight.direction, viewMatrix ) );
    // Inverted World event: a vast, slow shadow drifting across the garden
    if ( uInvShadow.w > 0.001 ) {
      float egShD = distance( vEgWorldPos.xz, uInvShadow.xy );
      egCloudSh *= 1.0 - uInvShadow.w * ( 1.0 - smoothstep( uInvShadow.z * 0.3, uInvShadow.z, egShD ) );
    }
    reflectedLight.directDiffuse *= egCloudSh;
    reflectedLight.directSpecular *= egCloudSh;
    directLight.color *= egCloudSh;
  }
  #ifdef EG_TRANSLUCENCY
  {
    vec3 egL = directLight.direction;
    float egBack = saturate( dot( -geometryNormal, egL ) );
    float egForward = pow( saturate( dot( geometryViewDir, -egL ) ), 5.0 );
    float egT = ( egBack * 0.55 + egForward * 1.3 ) * float( EG_TRANSLUCENCY ) * uTranslucency;
    reflectedLight.directDiffuse += material.diffuseColor * directLight.color * egT;
  }
  #endif
  #ifdef EG_DEW
  if ( uDew > 0.001 ) {
    vec3 egH = normalize( directLight.direction + geometryViewDir );
    float egSpec = pow( saturate( dot( geometryNormal, egH ) ), 60.0 );
    vec3 egCell = floor( vEgWorldPos * 90.0 );
    float egSeed = fract( sin( dot( egCell, vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 );
    float egGlint = smoothstep( 0.93, 1.0, egSeed );
    reflectedLight.directSpecular += directLight.color * egSpec * egGlint * uDew * float( EG_DEW ) * 6.0;
  }
  #endif
#endif
#ifdef EG_FIREFLY_LIGHTS
  if ( uFireflyActivity > 0.001 ) {
    vec3 egWN = transformNormalByInverseViewMatrix( geometryNormal, viewMatrix );
    reflectedLight.directDiffuse += material.diffuseColor * egFireflyIrradiance( vEgWorldPos, egWN );
  }
#endif
  // The Tree of Eternity (zero away from it): the heartbeat ring sweeping the land (a darker
  // wave trailing the crimson front in the Inverted World) and the heart crystal's glow.
  {
    vec2 egTP = egTreePulseAt( vEgWorldPos );
    if ( egTP.y > 0.0005 ) {
      float egTK = 1.0 - egTP.y;
      reflectedLight.directDiffuse *= egTK;
      reflectedLight.directSpecular *= egTK;
      material.diffuseColor *= egTK;
    }
    vec3 egTWN = inverseTransformDirection( geometryNormal, viewMatrix );
    reflectedLight.directDiffuse += material.diffuseColor * ( egTreeHeartLight( vEgWorldPos, egTWN ) + uTreePulseColor * egTP.x );
    // the Chapel of Eternal Silence: candlelight, light through the stained glass, a dimmer
    // sky inside (the albedo scale only reaches the indirect term computed after this)
    vec4 egCp = egCpLight( vEgWorldPos, egTWN, uKeyLightDirection );
    if ( egCp.w < 0.999 ) {
      #ifndef USE_SHADOWMAP
        float egCpIn = ( 1.0 - egCp.w ) / 0.62;
        reflectedLight.directDiffuse *= mix( 1.0, 0.2, egCpIn );
        reflectedLight.directSpecular *= mix( 1.0, 0.2, egCpIn );
      #endif
      reflectedLight.directDiffuse += material.diffuseColor * egCp.xyz;
      material.diffuseColor *= egCp.w;
    }
  }
  // Inverted World event: the crimson pulse, a ring of red light sweeping the land
  if ( uInvPulse.w > 0.001 ) {
    float egPr = distance( vEgWorldPos.xz, uInvPulse.xy ) - uInvPulse.z;
    float egPw = 5.0 + uInvPulse.z * 0.04;
    float egRing = exp( -egPr * egPr / ( egPw * egPw ) ) + 0.18 * smoothstep( -egPw * 6.0, 0.0, egPr ) * step( egPr, 0.0 );
    reflectedLight.directDiffuse += material.diffuseColor * vec3( 0.9, 0.05, 0.035 ) * egRing * uInvPulse.w * 1.6;
  }
`

const FOG_FRAGMENT = /* glsl */ `
#ifdef EG_FOG
  gl_FragColor.rgb = egApplyFog( gl_FragColor.rgb, vEgWorldPos );
#endif
`

function patchVertex(src: string, common: string, o: GardenShaderHooks, mainPass: boolean, label: string): string {
  let s = src
  s = replaceOnce(
    s,
    '#include <common>',
    `#include <common>\n${common}\nvarying vec3 vEgWorldPos;\n${o.vertexPars ?? ''}\n`,
    label,
  )
  if (mainPass && o.vertexNormal) {
    s = replaceOnce(s, '#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${o.vertexNormal}\n`, label)
  }
  s = replaceOnce(s, '#include <begin_vertex>', `#include <begin_vertex>\n${o.vertexObject ?? ''}\n`, label)
  s = replaceOnce(
    s,
    '#include <project_vertex>',
    PROJECT_VERTEX.replace('/*__EG_VERTEX_WORLD__*/', o.vertexWorld ?? ''),
    label,
  )
  if (s.includes('#include <worldpos_vertex>')) {
    s = s.replace('#include <worldpos_vertex>', 'vec4 worldPosition = egWorld;')
  }
  return s
}

function patchFragment(src: string, common: string, o: GardenShaderHooks, label: string): string {
  let s = src
  s = replaceOnce(
    s,
    '#include <common>',
    `#include <common>\n${common}\nvarying vec3 vEgWorldPos;\n${o.fragmentPars ?? ''}\n`,
    label,
  )
  s = replaceOnce(s, '#include <color_fragment>', `#include <color_fragment>\n${o.fragmentColor ?? ''}\n`, label)
  if (o.fragmentNormal) {
    s = replaceOnce(s, '#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${o.fragmentNormal}\n`, label)
  }
  if (o.fragmentRoughness && s.includes('#include <roughnessmap_fragment>')) {
    s = s.replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${o.fragmentRoughness}\n`)
  }
  s = replaceOnce(
    s,
    '#include <lights_fragment_begin>',
    `#include <lights_fragment_begin>\n${GARDEN_LIGHT_TERMS}\n${o.fragmentLight ?? ''}\n`,
    label,
  )
  s = replaceOnce(s, '#include <fog_fragment>', FOG_FRAGMENT, label)
  return s
}

export function createGardenMaterial(opts: GardenMaterialOptions & { lighting: 'lambert' }): GardenMaterialSet<MeshLambertMaterial>
export function createGardenMaterial(opts: GardenMaterialOptions): GardenMaterialSet<MeshStandardMaterial>
export function createGardenMaterial(
  opts: GardenMaterialOptions,
): GardenMaterialSet<MeshStandardMaterial | MeshLambertMaterial> {
  const lighting = opts.lighting ?? 'standard'
  const own = opts.uniforms ?? {}
  const bound: Record<string, IUniform> = { ...globalUniforms(), ...own }

  const defines: Record<string, string> = {}
  if (opts.fog !== false) defines.EG_FOG = ''
  if (opts.translucency && opts.translucency > 0) defines.EG_TRANSLUCENCY = opts.translucency.toFixed(4)
  if (opts.fireflyLights !== false) defines.EG_FIREFLY_LIGHTS = ''
  if (opts.dew && opts.dew > 0) defines.EG_DEW = opts.dew.toFixed(4)

  const common = glslCommon({ terrain: !!opts.terrain, wind: opts.wind !== false })
  const material =
    lighting === 'lambert' ? new MeshLambertMaterial(opts.params) : new MeshStandardMaterial(opts.params)
  material.name = opts.name
  material.defines = { ...(material.defines ?? {}), ...defines }

  const key = hashString(
    [
      lighting,
      JSON.stringify(defines),
      opts.terrain ? 't' : '',
      opts.wind === false ? 'nw' : 'w',
      opts.vertexPars,
      opts.vertexNormal,
      opts.vertexObject,
      opts.vertexWorld,
      opts.fragmentPars,
      opts.fragmentColor,
      opts.fragmentNormal,
      opts.fragmentRoughness,
      opts.fragmentLight,
    ].join('|'),
  )
  const label = opts.name

  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, bound)
    shader.vertexShader = patchVertex(shader.vertexShader, common, opts, true, label)
    shader.fragmentShader = patchFragment(shader.fragmentShader, common, opts, label)
  }
  material.customProgramCacheKey = () => `eg-${key}`

  const depthMaterial = new MeshDepthMaterial()
  depthMaterial.name = `${opts.name}-depth`
  depthMaterial.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, bound)
    shader.vertexShader = patchVertex(shader.vertexShader, common, opts, false, `${label}-depth`)
  }
  depthMaterial.customProgramCacheKey = () => `eg-${key}-depth`

  return {
    material,
    depthMaterial,
    uniforms: own,
    dispose: () => {
      material.dispose()
      depthMaterial.dispose()
    },
  }
}
