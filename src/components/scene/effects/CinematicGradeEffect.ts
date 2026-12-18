import { BlendFunction, Effect } from 'postprocessing'
import { Uniform, Vector3 } from 'three'

/**
 * Final cinematic image pipeline in one pass:
 *   exposure → white balance → filmic tone mapping (AgX / ACES / Neutral)
 *   → display-space contrast, saturation and split toning → vignette → dithering.
 *
 * Dithering matters: the night sky is a deep, smooth gradient that bands badly in 8 bit.
 * Output stays linear; postprocessing applies the sRGB encode afterwards.
 */
const fragmentShader = /* glsl */ `
uniform float uExposure;
uniform float uWarmth;
uniform float uContrast;
uniform float uSaturation;
uniform float uVignette;
uniform float uGrain;
uniform vec3 uShadowTint;
uniform vec3 uHighlightTint;

const mat3 EG_SRGB_TO_REC2020 = mat3(
  vec3(0.6274, 0.0691, 0.0164),
  vec3(0.3293, 0.9195, 0.0880),
  vec3(0.0433, 0.0113, 0.8956)
);
const mat3 EG_REC2020_TO_SRGB = mat3(
  vec3(1.6605, -0.1246, -0.0182),
  vec3(-0.5876, 1.1329, -0.1006),
  vec3(-0.0728, -0.0083, 1.1187)
);

vec3 egAgxContrast(vec3 x) {
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}

vec3 egAgX(vec3 color) {
  const mat3 inset = mat3(
    vec3(0.856627153315983, 0.137318972929847, 0.11189821299995),
    vec3(0.0951212405381588, 0.761241990602591, 0.0767994186031903),
    vec3(0.0482516061458583, 0.101439036467562, 0.811302368396859)
  );
  const mat3 outset = mat3(
    vec3(1.1271005818144368, -0.1413297634984383, -0.14132976349843826),
    vec3(-0.11060664309660323, 1.157823702216272, -0.11060664309660294),
    vec3(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405)
  );
  const float minEv = -12.47393;
  const float maxEv = 4.026069;
  color = EG_SRGB_TO_REC2020 * color;
  color = inset * color;
  color = max(color, 1e-10);
  color = log2(color);
  color = clamp((color - minEv) / (maxEv - minEv), 0.0, 1.0);
  color = egAgxContrast(color);
  color = outset * color;
  color = pow(max(vec3(0.0), color), vec3(2.2));
  color = EG_REC2020_TO_SRGB * color;
  return clamp(color, 0.0, 1.0);
}

vec3 egAces(vec3 color) {
  const mat3 inM = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 outM = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  color = inM * (color / 0.6);
  vec3 a = color * (color + 0.0245786) - 0.000090537;
  vec3 b = color * (0.983729 * color + 0.4329510) + 0.238081;
  color = outM * (a / b);
  return clamp(color, 0.0, 1.0);
}

vec3 egNeutral(vec3 color) {
  const float startCompression = 0.8 - 0.04;
  const float desaturation = 0.15;
  float x = min(color.r, min(color.g, color.b));
  float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  color -= offset;
  float peak = max(color.r, max(color.g, color.b));
  if (peak < startCompression) return color;
  float d = 1.0 - startCompression;
  float newPeak = 1.0 - d * d / (peak + d - startCompression);
  color *= newPeak / peak;
  float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
  return mix(color, vec3(newPeak), g);
}

float egHash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 c = max(inputColor.rgb, vec3(0.0)) * uExposure;

  // white balance: warm (golden hour) .. cool (moonlight)
  vec3 warm = vec3(1.07, 1.0, 0.86);
  vec3 cool = vec3(0.9, 0.97, 1.1);
  c *= mix(vec3(1.0), uWarmth >= 0.0 ? warm : cool, clamp(abs(uWarmth), 0.0, 1.0));

  #if EG_TONEMAP == 1
    c = egAces(c);
  #elif EG_TONEMAP == 2
    c = egNeutral(c);
  #else
    c = egAgX(c);
  #endif

  // display-space grading
  vec3 d = pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
  float l = dot(d, vec3(0.2126, 0.7152, 0.0722));
  d = mix(vec3(l), d, uSaturation);
  // soft S-curve contrast around mid grey
  vec3 s = d - 0.5;
  d = 0.5 + s * uContrast * (1.0 - 0.18 * (uContrast - 1.0) * abs(s) * 4.0);
  // split toning
  float shadowW = 1.0 - smoothstep(0.0, 0.55, l);
  float highW = smoothstep(0.45, 1.0, l);
  d += uShadowTint * shadowW + uHighlightTint * highW;

  // vignette (aspect-correct, soft)
  vec2 q = (uv - 0.5) * vec2(aspect, 1.0);
  float vig = 1.0 - smoothstep(0.35, 1.05, length(q));
  d *= mix(1.0, vig, uVignette);

  // triangular dither + whisper of film grain
  float n1 = egHash12(uv * resolution + fract(time * 13.37) * 117.0);
  float n2 = egHash12(uv * resolution * 1.37 + fract(time * 7.13) * 59.0);
  d += (n1 + n2 - 1.0) * (1.0 / 255.0 + uGrain);

  outputColor = vec4(pow(max(d, vec3(0.0)), vec3(2.2)), inputColor.a);
}
`

export type ToneMapOperator = 'agx' | 'aces' | 'neutral'

export class CinematicGradeEffect extends Effect {
  constructor(operator: ToneMapOperator = 'agx') {
    super('CinematicGradeEffect', fragmentShader, {
      blendFunction: BlendFunction.SRC,
      defines: new Map([['EG_TONEMAP', operator === 'aces' ? '1' : operator === 'neutral' ? '2' : '0']]),
      uniforms: new Map<string, Uniform>([
        ['uExposure', new Uniform(1)],
        ['uWarmth', new Uniform(0)],
        ['uContrast', new Uniform(1)],
        ['uSaturation', new Uniform(1)],
        ['uVignette', new Uniform(0.25)],
        ['uGrain', new Uniform(0.004)],
        ['uShadowTint', new Uniform(new Vector3())],
        ['uHighlightTint', new Uniform(new Vector3())],
      ]),
    })
  }

  setParam(name: string, value: number): void {
    const u = this.uniforms.get(name)
    if (u) u.value = value
  }

  vec(name: 'uShadowTint' | 'uHighlightTint'): Vector3 {
    return this.uniforms.get(name)!.value as Vector3
  }
}
