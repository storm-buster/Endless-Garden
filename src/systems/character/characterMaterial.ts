import type { MeshDepthMaterial, MeshStandardMaterial, WebGLProgramParametersWithUniforms } from 'three'
import { createGardenMaterial, type GardenMaterialOptions, type GardenMaterialSet } from '../../shaders/materials/gardenMaterial'
import { characterUniforms, type CharacterInstanceUniforms } from './characterUniforms'

/**
 * Character material factory: the garden material (same sun/moon light, cascaded
 * shadows, hemisphere ambient, fog, cloud shadows, firefly light, crimson pulse) plus
 * the character contract:
 *
 *  - every character uniform (characterUniforms + the instance's) is declared and bound
 *  - vertex: `vChSpread` (from the REQUIRED `aChSpread` attribute, rig.computeSpread) and
 *    `vChLocal` (bind-pose model-space position: stable under animation, use it for
 *    patterns / noise) are available in the fragment hooks
 *  - fragment helpers: chNoise(vec3), chFbm(vec3), chSpreadMask(spread, p) (1 = corrupted),
 *    chSpreadEdge(spread, p) (glowing band at the front)
 *  - AFTER the part's own fragmentColor code: the switch dissolve (discard + glowing
 *    edge, also applied to the shadow pass) - parts must not implement their own
 *  - in the lighting block: a rim light from uChRimColor / uChRimDir
 *
 * Use it for every character surface (skin, cloth, hair, metal, sword) so lighting,
 * shadows, dissolve and the corruption front stay consistent. `opts.fog` defaults to
 * true; `fireflyLights` true; `wind` false (characters get wind via secondary motion).
 */
export const CH_UNIFORMS_GLSL = /* glsl */ `
uniform float uChCorrupt;
uniform float uChSpread;
uniform float uChHair;
uniform float uChGrow;
uniform float uChArmor;
uniform float uChEyes;
uniform float uChSparkle;
uniform float uChCracks;
uniform float uChEnergy;
uniform float uChPendant;
uniform float uChPulse;
uniform vec3 uChRimColor;
uniform vec3 uChRimDir;
uniform float uChTime;
uniform float uChFade;
uniform float uChFadeMode;
uniform float uChSeed;
`

export const CH_NOISE_GLSL = /* glsl */ `
float chHash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float chNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(chHash(i + vec3(0, 0, 0)), chHash(i + vec3(1, 0, 0)), f.x),
                 mix(chHash(i + vec3(0, 1, 0)), chHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(chHash(i + vec3(0, 0, 1)), chHash(i + vec3(1, 0, 1)), f.x),
                 mix(chHash(i + vec3(0, 1, 1)), chHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float chFbm(vec3 p) {
  float a = 0.5;
  float s = 0.0;
  for (int i = 0; i < 4; i++) {
    s += a * chNoise(p);
    p = p * 2.03 + vec3(1.7, 9.2, 3.1);
    a *= 0.5;
  }
  return s;
}
/** 1 where the corruption front has passed (organic, noisy edge), 0 untouched */
float chSpreadMask(float spread, vec3 p) {
  float n = (chFbm(p * 14.0) - 0.5) * 0.22;
  return 1.0 - smoothstep(uChSpread - 0.1, uChSpread + 0.02, spread + n);
}
/** thin band just behind the front (for crimson/dark glow along the spreading edge) */
float chSpreadEdge(float spread, vec3 p) {
  float n = (chFbm(p * 14.0) - 0.5) * 0.22;
  float d = uChSpread - (spread + n);
  return smoothstep(-0.02, 0.03, d) * (1.0 - smoothstep(0.04, 0.16, d)) * step(-1.15, uChSpread);
}
`

const VERTEX_PARS = /* glsl */ `
${CH_UNIFORMS_GLSL}
attribute float aChSpread;
varying float vChSpread;
varying vec3 vChLocal;
`

const VERTEX_OBJECT = /* glsl */ `
  vChSpread = aChSpread;
  vChLocal = position;
`

const FRAGMENT_PARS = /* glsl */ `
${CH_UNIFORMS_GLSL}
varying float vChSpread;
varying vec3 vChLocal;
${CH_NOISE_GLSL}
/** switch dissolve: < 0 = dissolved; also returns the glowing edge weight */
float chFadeField(out float edge) {
  if (uChFade >= 0.999) { edge = 0.0; return 1.0; }
  vec3 p = vChLocal + vec3(uChSeed * 7.13, 0.0, uChSeed * 3.7);
  // garden: petal-sized cells rising from the feet; Inverted World: smoky, from the ground up
  float cells = chNoise(p * mix(26.0, 11.0, uChFadeMode));
  float smoke = chFbm(p * 6.0 + vec3(0.0, -uChTime * 0.6, 0.0));
  float n = mix(cells * 0.7 + smoke * 0.3, smoke, uChFadeMode);
  float h = clamp(vChLocal.y / 1.85, 0.0, 1.0);
  float field = mix(n, 1.0 - h, 0.45);
  float threshold = uChFade * 1.25 - 0.12;
  float d = threshold - field;
  edge = 1.0 - smoothstep(0.0, 0.07, d);
  return d;
}
`

const FRAGMENT_COLOR_TAIL = /* glsl */ `
  {
    float chEdge;
    float chD = chFadeField(chEdge);
    if (chD < 0.0) discard;
    vec3 chEdgeCol = mix(vec3(1.0, 0.78, 0.38) * 3.2, vec3(0.85, 0.06, 0.03) * 2.6, uChFadeMode);
    totalEmissiveRadiance += chEdgeCol * chEdge * step(uChFade, 0.999);
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * mix(1.0, 0.25, uChFadeMode), chEdge * step(uChFade, 0.999));
  }
`

const FRAGMENT_LIGHT = /* glsl */ `
  {
    vec3 chN = inverseTransformDirection(geometryNormal, viewMatrix);
    vec3 chV = inverseTransformDirection(geometryViewDir, viewMatrix);
    float chRim = pow(1.0 - saturate(dot(chN, chV)), 3.0);
    float chToward = saturate(dot(chN, normalize(uChRimDir)) * 0.7 + 0.3);
    reflectedLight.directSpecular += uChRimColor * chRim * chToward;
  }
`

const DEPTH_FRAGMENT_PARS = FRAGMENT_PARS

function patchDepthFragment(src: string): string {
  const token = 'void main() {'
  const i = src.indexOf(token)
  if (i < 0) throw new Error('characterMaterial: depth fragment main() not found')
  return (
    src.slice(0, i) +
    DEPTH_FRAGMENT_PARS +
    '\n' +
    token +
    '\n  { float chEdgeD; if (chFadeField(chEdgeD) < 0.0) discard; }\n' +
    src.slice(i + token.length)
  )
}

export interface CharacterMaterialContext {
  instance: CharacterInstanceUniforms
}

export function createCharacterMaterial(
  ctx: CharacterMaterialContext,
  opts: GardenMaterialOptions,
): GardenMaterialSet<MeshStandardMaterial> {
  const set = createGardenMaterial({
    ...opts,
    lighting: 'standard',
    wind: opts.wind ?? false,
    uniforms: { ...characterUniforms, ...ctx.instance, ...(opts.uniforms ?? {}) },
    vertexPars: `${VERTEX_PARS}\n${opts.vertexPars ?? ''}`,
    vertexObject: `${VERTEX_OBJECT}\n${opts.vertexObject ?? ''}`,
    fragmentPars: `${FRAGMENT_PARS}\n${opts.fragmentPars ?? ''}`,
    fragmentColor: `${opts.fragmentColor ?? ''}\n${FRAGMENT_COLOR_TAIL}`,
    fragmentLight: `${opts.fragmentLight ?? ''}\n${FRAGMENT_LIGHT}`,
  }) as GardenMaterialSet<MeshStandardMaterial>
  const depth = set.depthMaterial as MeshDepthMaterial
  const base = depth.onBeforeCompile
  depth.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms, renderer) => {
    base.call(depth, shader, renderer)
    shader.fragmentShader = patchDepthFragment(shader.fragmentShader)
  }
  const baseKey = depth.customProgramCacheKey.bind(depth)
  depth.customProgramCacheKey = () => `${baseKey()}-ch`
  return set
}
