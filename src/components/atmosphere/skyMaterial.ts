import { BackSide, ShaderMaterial, type Texture } from 'three'
import type { QualityPreset } from '../../config/quality'
import { glslCommon } from '../../shaders/common'
import skySrc from '../../shaders/atmosphere/sky.glsl?raw'
import { withSharedUniforms } from '../../systems/lighting/sharedUniforms'
import { GALAXY_CENTER, GALAXY_POLE } from '../../systems/lighting/atmosphereUniforms'
import { CLOUD_MAP_SIZE } from './cloudMap'
import { createMoonPlaceholder, MOON_MAP_SIZE_HIGH, MOON_MAP_SIZE_LOW } from './moonTexture'

const moonPlaceholder = createMoonPlaceholder()

/**
 * The dome is drawn *after* all opaque geometry (high renderOrder) with a depth test
 * against the far plane, so its per-pixel work only runs where the sky is visible.
 * Anything that must appear in front of the sky either writes depth or is transparent.
 */
export const SKY_RENDER_ORDER = 1_000_000

const vertexShader = /* glsl */ `
varying vec3 vSkyWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vSkyWorld = world.xyz;
  vec4 clip = projectionMatrix * viewMatrix * world;
  gl_Position = clip.xyww; // on the far plane
}
`

const fragmentMain = /* glsl */ `
varying vec3 vSkyWorld;

void main() {
  vec3 dir = normalize(vSkyWorld - cameraPosition);
  float pixAngle = max(length(fwidth(dir)), 1e-5);
  vec3 col = egSkyGradient(dir);

#if EG_SKY_DEBUG > 0
  {
    vec2 pd = dir.xz / max(dir.y, 0.02);
    vec4 nd = textureLod(uCloudMap, pd * 0.25, 0.0);
    float v = EG_SKY_DEBUG == 1 ? nd.r : EG_SKY_DEBUG == 2 ? nd.g : EG_SKY_DEBUG == 3 ? nd.b : EG_SKY_DEBUG == 4 ? nd.a
      : egCloudShape(cameraPosition.xz + pd * (EG_CLOUD_CORE - cameraPosition.y), 0.0);
    vec3 dc = vec3(v);
    if (abs(fract(v * 10.0 + 0.5) - 0.5) < 0.04) dc = vec3(1.0, 0.25, 0.1); // iso-lines every 0.1
    gl_FragColor = vec4(dc * dc, 1.0);
    return;
  }
#endif

  vec4 moon = egMoonDisc(dir, pixAngle);
  vec3 skyBase = col;

  // night sky: stars and the Milky Way, turning with the celestial sphere
  if (uStarVisibility > 0.002 && dir.y > 0.0) {
    vec3 cel = uStarRotation * dir;
    float ext = smoothstep(0.0, 0.32, dir.y);
    // the bright moon washes out the stars around it
    float wash = 1.0 - 0.85 * exp((dot(dir, uMoonDirection) - 1.0) * 30.0) * smoothstep(-0.05, 0.1, uMoonDirection.y);
    float twinkle = 0.08 + 0.4 * (1.0 - smoothstep(0.0, 0.55, dir.y));
    float band = 0.0;
    vec3 night = vec3(0.0);
#if EG_STAR_DETAIL == 1
    night += egMilkyWay(cel, band) * 0.0055;
#endif
    night += egStarLayer(cel, 150.0, 0.12 * (1.0 + 2.0 * band), 0.01, 0.62, pixAngle, twinkle, 11u);
    night += egStarLayer(cel, 46.0, 0.3, 0.028, 0.85, pixAngle, twinkle, 23u);
    vec3 redden = mix(vec3(1.0, 0.78, 0.6), vec3(1.0), smoothstep(0.02, 0.3, dir.y));
    col += night * redden * (uStarVisibility * ext * wash * (1.0 - moon.a));
  }

  vec4 sun = egSunDisc(dir, pixAngle);
  if (uWorldState.z > 0.0) {
    // Inverted World: the eclipsed garden discs darken the sky behind them
    float ecl = smoothstep(0.0, 0.32, uWorldState.z) * (1.0 - smoothstep(0.3, 0.72, uWorldState.z));
    col *= (1.0 - moon.a * ecl * 0.85) * (1.0 - sun.a);
  }
  col += moon.rgb;
  col += sun.rgb;

  // the crimson blood moon (Inverted World): hides the sky behind it, except the haze
  if (uBloodMoon.x > 0.001) {
    vec4 bm = egBloodMoonDisc(dir, pixAngle);
    col = col * (1.0 - bm.a * 0.93) + bm.rgb;
  }

  // clouds in front of everything else: the high cirrus veil, then the cumulus layer
  vec3 ro = cameraPosition;
  vec4 cirrus = egCirrus(ro, dir, pixAngle);
  col = col * cirrus.a + cirrus.rgb;
  vec4 cumulus = egCumulus(ro, dir, egSkyIgn(gl_FragCoord.xy), pixAngle);
  if (uWorldState.z > 0.0) {
    // the upside-down garden, above the clouds (only where they leave a gap)
    if (cumulus.a > 0.03) {
      vec4 land = egInvertedLand(ro, dir, skyBase);
      col = mix(col, land.rgb, land.a);
    }
    // lightning: a faint glow in the open sky round the flash (the clouds light up far more)
    if (uInvLightning.w > 0.001) {
      float muF = dot(dir, uInvLightning.xyz);
      col += EG_FLASH_COLOR * (uInvLightning.w * 0.035 * exp((muF - 1.0) * 9.0) * (1.0 - 0.6 * uWorldFx.w));
    }
  }
  col = col * cumulus.a + cumulus.rgb;

  // event: a vast dark mass suggested inside the distant clouds
  float mass = egSkyMass(dir);
  if (mass > 0.0) {
    float inCloud = max(1.0 - cumulus.a, 1.0 - smoothstep(0.0, 0.12, dir.y));
    col = mix(col, col * 0.3 + vec3(0.004, 0.002, 0.004), mass * inCloud * 0.6);
  }

  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`

/** Optional calibration views: ?skydebug=1..4 shows a noise channel, 5 the cloud shape. */
function debugView(): number {
  if (typeof window === 'undefined') return 0
  const v = Number(new URLSearchParams(window.location.search).get('skydebug'))
  return Number.isInteger(v) && v >= 1 && v <= 5 ? v : 0
}

export function createSkyMaterial(quality: QualityPreset): ShaderMaterial {
  const steps = Math.max(0, Math.round(quality.cloudSteps))
  return new ShaderMaterial({
    name: 'eg-sky',
    defines: {
      // cloudSteps = shading steps through the cloud body; the surface search scales along
      EG_CLOUD_STEPS: steps,
      EG_CLOUD_SEARCH: Math.max(10, Math.round(steps * 1.5)),
      // step length (m): the march always covers ~900 m of cloud
      EG_CLOUD_DS: (900 / Math.max(steps, 1)).toFixed(1),
      EG_STAR_DETAIL: quality.starDetail,
      EG_MAP_SIZE: CLOUD_MAP_SIZE.toFixed(1),
      EG_SKY_DEBUG: debugView(),
    },
    uniforms: withSharedUniforms({
      uGalaxyPole: { value: GALAXY_POLE.clone() },
      uGalaxyCenter: { value: GALAXY_CENTER.clone() },
      // the blood-moon face; Atmosphere binds the generated map (moonTexture.ts)
      uMoonMap: { value: moonPlaceholder as Texture },
      uMoonMapSize: { value: 1 },
    }),
    vertexShader,
    fragmentShader: `${glslCommon({ terrain: true, wind: false, lighting: false })}\n${skySrc}\n${fragmentMain}`,
    side: BackSide,
    depthWrite: false,
    depthTest: true,
  })
}

/** Blood-moon face resolution for a preset (generated once at mount). */
export function moonMapSize(quality: QualityPreset): number {
  return quality.level === 'low' || quality.level === 'medium' ? MOON_MAP_SIZE_LOW : MOON_MAP_SIZE_HIGH
}
