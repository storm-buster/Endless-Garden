import { glslCommon } from '../../../shaders/common'

/**
 * Character FX particles (see CharacterFX.tsx): one point-sprite draw for every kind.
 * Each particle is written once by the CPU when it spawns (start position, velocity,
 * drag, birth, life, size, kind, wind response, buoyancy, growth); the motion is then
 * analytic on the GPU (drag-integrated velocity + buoyancy + the wind as an
 * acceleration + a flutter). Output is premultiplied: rgb = colour x alpha (+ emission),
 * a = alpha (0 = additive), blended ONE / ONE_MINUS_SRC_ALPHA. Fog-aware: alpha
 * particles fade toward the fog colour, emissive ones lose their light in the fog.
 *
 * Kinds:
 *   0 golden mote      warm light (garden switch, silhouette, return "into light")
 *   1 petal            luminous petal sprite rising from the dissolve, then down the wind
 *   2 smoke            dark soft puff growing as it rises (inverted switch, energy aura)
 *   3 spark            crimson-orange ember (inverted switch, spreading front, awakening)
 *   4 shadow mote      small dark particle (gathering darkness, body dissolving to shadow)
 *   5 shard            dark angular shard breaking off, turning into light as it dies
 *   6 ground wave      dark particle racing along the terrain from the character's feet
 */
export const FX_KIND = { mote: 0, petal: 1, smoke: 2, spark: 3, shadow: 4, shard: 5, ground: 6 } as const

const commonVertex = glslCommon({ terrain: true, atmosphere: true, wind: false, lighting: false })

export const characterFxVertexShader = /* glsl */ `
${commonVertex}
uniform float uFxTime;
uniform vec3 uFxWind;        // xz direction (unit) in .xy, acceleration (m/s^2) in .z
uniform float uFxPixelScale; // px per metre at 1 m
uniform float uFxMaxPx;
uniform float uFxSoft;       // 1 normal, < 1 reduced effects (softer, dimmer)
attribute vec4 aVel;   // start velocity (m/s), drag (1/s)
attribute vec4 aLife;  // birth (s), life (s), size (m), seed
attribute vec4 aKind;  // kind, wind response, buoyancy (m/s^2), growth over life
varying vec4 vColor;   // premultiplied colour, alpha
varying vec4 vShape;   // kind, angle, squash, seed

void main() {
  float age = uFxTime - aLife.x;
  float life = aLife.y;
  if (life <= 0.0 || age < 0.0 || age > life) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  float u = age / life;
  float kind = aKind.x;
  float seed = aLife.w;
  float k = max(aVel.w, 0.001);
  vec3 pos = position + aVel.xyz * ((1.0 - exp(-k * age)) / k);
  pos.y += 0.5 * aKind.z * age * age;
  float windT = max(age - 0.15, 0.0);
  pos.xz += uFxWind.xy * (uFxWind.z * aKind.y * 0.5 * windT * windT);
  float w = 1.4 + 2.2 * fract(seed * 7.31);
  vec2 flutter = vec2(sin(age * w + seed * 6.2831), cos(age * w * 0.83 + seed * 4.1));
  pos.xz += flutter * (0.1 * aKind.y * min(age, 1.0));
  if (kind > 5.5) {
    // ground wave: skims the terrain (over the flower heads)
    pos.y = egTerrainHeight(pos.xz) + 0.06 + 0.5 * fract(seed * 3.17) * sin(3.14159 * u);
  }

  vec4 mv = viewMatrix * vec4(pos, 1.0);
  float dist = max(-mv.z, 0.05);
  float fadeIn = smoothstep(0.0, 0.12, u);
  float fadeOut = 1.0 - smoothstep(0.55, 1.0, u);
  float env = fadeIn * fadeOut * smoothstep(0.25, 0.8, dist); // never through the lens
  vec4 fog = egAtmosphereFog(pos);
  vec3 light = min(uAmbientSky * 0.9 + uAmbientGround * 0.3 + uKeyLightColor * 0.25, vec3(0.6));

  vec4 col;
  float size = aLife.z * (1.0 + aKind.w * u);
  float ang = seed * 6.2831 + age * (0.8 + 2.4 * fract(seed * 5.7)) * (fract(seed * 11.3) < 0.5 ? -1.0 : 1.0);
  float squash = 1.0;
  if (kind < 0.5) {
    // golden mote: warm light, a gentle twinkle
    float tw = 0.75 + 0.25 * sin(age * (6.0 + 5.0 * fract(seed * 3.3)) + seed * 30.0);
    vec3 c = mix(vec3(1.0, 0.74, 0.32), vec3(1.0, 0.92, 0.7), fract(seed * 2.9)) * (2.2 * tw);
    col = vec4(c * (1.0 - fog.a) * uFxSoft, 0.0);
  } else if (kind < 1.5) {
    // petal: pale luminous gold / blush, lit + self-glow, tumbling (squash)
    squash = 0.35 + 0.65 * abs(cos(age * (1.6 + 1.8 * fract(seed * 2.1)) + seed * 3.0));
    vec3 tint = mix(vec3(1.0, 0.86, 0.6), vec3(1.0, 0.78, 0.84), fract(seed * 4.7));
    vec3 c = tint * (light * 1.6 + vec3(0.55, 0.42, 0.24) * (1.0 - u * 0.6));
    c = mix(c, fog.rgb, fog.a);
    float a = 0.8;
    col = vec4(c * a + tint * 0.9 * (1.0 - u) * (1.0 - fog.a) * uFxSoft, a);
  } else if (kind < 2.5) {
    // smoke: dark, a faint crimson glow inside when aKind.w is large (energy aura)
    vec3 c = vec3(0.016, 0.011, 0.02) + uBloodMoonLight * 0.08 + light * 0.05;
    c = mix(c, fog.rgb, fog.a);
    float a = 0.42 * uFxSoft * sin(3.14159 * u);
    col = vec4(c * a + vec3(0.25, 0.015, 0.01) * a * 0.35 * (1.0 - fog.a), a);
    env = smoothstep(0.25, 0.8, dist);
  } else if (kind < 3.5) {
    // crimson spark: hot core, flicker, never strobing
    float fl = 0.65 + 0.35 * sin(age * (17.0 + 9.0 * fract(seed * 9.1)) + seed * 20.0);
    vec3 hot = mix(vec3(1.0, 0.1, 0.03), vec3(1.0, 0.38, 0.08), fract(seed * 4.3));
    col = vec4(hot * (2.6 * fl) * (1.0 - fog.a) * uFxSoft, 0.0);
  } else if (kind < 4.5) {
    // shadow mote: dark, crimson edge glint
    vec3 c = vec3(0.012, 0.008, 0.014) + uBloodMoonLight * 0.15;
    c = mix(c, fog.rgb, fog.a);
    float a = 0.78 * uFxSoft;
    col = vec4(c * a + vec3(0.3, 0.02, 0.012) * 0.12 * (1.0 - fog.a), a);
  } else if (kind < 5.5) {
    // shard: dark crystal breaking off, then dissolving into golden light
    float lit = smoothstep(0.2, 0.75, u);
    squash = 0.4 + 0.6 * abs(cos(age * 3.0 + seed * 5.0));
    vec3 dark = vec3(0.02, 0.012, 0.022) + light * 0.08;
    dark = mix(dark, fog.rgb, fog.a);
    float a = 0.9 * (1.0 - lit);
    vec3 glow = vec3(1.0, 0.82, 0.5) * 2.0 * lit * (1.0 - u) * (1.0 - fog.a) * uFxSoft;
    col = vec4(dark * a + glow, a);
  } else {
    // ground wave: dark ripple with a crimson glint
    vec3 c = vec3(0.02, 0.01, 0.016) + uBloodMoonLight * 0.25;
    c = mix(c, fog.rgb, fog.a);
    float a = 0.7 * uFxSoft;
    col = vec4(c * a + vec3(0.5, 0.03, 0.015) * 0.25 * (1.0 - u) * (1.0 - fog.a) * uFxSoft, a);
  }

  float px = size * uFxPixelScale / dist;
  float sizePx = max(px, 1.5);
  float energy = min(1.0, (px * px) / (sizePx * sizePx));
  vColor = col * (env * energy);
  vShape = vec4(kind, ang, squash, fract(seed * 13.7) * 6.2831);
  gl_PointSize = min(sizePx, uFxMaxPx);
  gl_Position = projectionMatrix * mv;
}
`

export const characterFxFragmentShader = /* glsl */ `
varying vec4 vColor;
varying vec4 vShape;

void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float kind = vShape.x;
  float m;
  if ((kind > 0.5 && kind < 1.5) || (kind > 4.5 && kind < 5.5)) {
    float c = cos(vShape.y);
    float s = sin(vShape.y);
    p = mat2(c, -s, s, c) * p;
    p.x /= max(vShape.z, 0.15);
    if (kind < 1.5) {
      // petal: rounded at the top, pointed at the base, a faint centre vein
      float y = p.y * 0.5 + 0.5;
      float wdt = 0.62 * sqrt(max(y, 0.0)) * (1.0 - 0.55 * y * y) + 0.02;
      float e = 1.0 - smoothstep(wdt - 0.12, wdt, abs(p.x));
      e *= smoothstep(-0.02, 0.1, y) * (1.0 - smoothstep(0.88, 1.0, y));
      m = e * (0.82 + 0.18 * smoothstep(0.0, 0.12, abs(p.x)));
    } else {
      // shard: a sharp, slightly irregular diamond
      float d = abs(p.x) * (1.15 + 0.3 * sin(vShape.w)) + abs(p.y) * 0.85;
      m = 1.0 - smoothstep(0.72, 0.8, d);
    }
  } else {
    float r2 = dot(p, p);
    if (kind < 0.5) m = (exp(-r2 * 14.0) + 0.3 * exp(-r2 * 3.5)) * max(1.0 - r2, 0.0);
    else if (kind < 2.5) m = exp(-r2 * 2.6) * max(1.0 - r2, 0.0);
    else if (kind < 3.5) m = (exp(-r2 * 20.0) + 0.2 * exp(-r2 * 4.0)) * max(1.0 - r2, 0.0);
    else m = exp(-r2 * 4.5) * max(1.0 - r2, 0.0);
  }
  if (m < 0.003) discard;
  gl_FragColor = vColor * m;
}
`
