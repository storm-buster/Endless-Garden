import { CHAPEL_FLOOR } from '../terrain/heightField'
import { CH, CHAPEL } from './chapelLayout'

/**
 * GLSL for the Chapel of Eternal Silence (included in every shader through glslCommon()).
 * Placement is compile-time constant, so the terrain pad and the vegetation clearing are
 * right in every material, bound or not.
 */
const f = (v: number): string => `(${v.toFixed(4)})`
const P = CH.pad

/** building pad — twin of chapelTerrainShape() in heightField.ts (needed by egTerrainHeight) */
export const CHAPEL_TERRAIN_GLSL = /* glsl */ `
#ifndef EG_CP_TERRAIN
#define EG_CP_TERRAIN
#define EG_CP_X ${f(CHAPEL.x)}
#define EG_CP_Z ${f(CHAPEL.z)}
#define EG_CP_AXIS vec2(${CHAPEL.ax.toFixed(6)}, ${CHAPEL.az.toFixed(6)})
#define EG_CP_PERP vec2(${CHAPEL.px.toFixed(6)}, ${CHAPEL.pz.toFixed(6)})
#define EG_CP_FLOOR ${f(CHAPEL_FLOOR)}
vec2 egCpLocal(vec2 xz) {
  vec2 d = xz - vec2(EG_CP_X, EG_CP_Z);
  return vec2(dot(d, EG_CP_AXIS), dot(d, EG_CP_PERP));
}
float egCpPadDist(vec2 l) {
  vec2 q = abs(l - vec2(${f((P.u0 + P.u1) * 0.5)}, ${f((P.v0 + P.v1) * 0.5)})) - vec2(${f((P.u1 - P.u0) * 0.5)}, ${f((P.v1 - P.v0) * 0.5)});
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
}
float egChapelTerrainShape(vec2 xz, float h) {
  vec2 dd = xz - vec2(EG_CP_X, EG_CP_Z);
  if (dot(dd, dd) > 4900.0) return h;
  float d = egCpPadDist(egCpLocal(xz));
  if (d >= 7.0) return h;
  float m = 1.0 - smoothstep(0.0, 7.0, d);
  return max(h, mix(h, EG_CP_FLOOR, m));
}
#endif
`

/** uniforms + vegetation clearing + the interior lighting term (needs noise + terrain chunk) */
export const CHAPEL_GLSL = /* glsl */ `
#ifndef EG_CP
#define EG_CP
// Values: systems/chapel/chapelUniforms.ts (writer: components/chapel/Chapel.tsx)
uniform vec4 uCpState;        // x = corruption 0..1, y = candle level (-1 = chapel absent), z = resonance glow, w = midnight glow
uniform vec4 uCpPulse;        // floor pulse from the altar: x = radius (m), y = amplitude, z = crimson 0..1
uniform vec4 uCpCandles[6];   // candle clusters / altar crystal: xyz world, w intensity
uniform vec3 uCpCandleColor;

// distance (m) to the winding stone path's centre line
float egCpPathDist(vec2 l) {
  float s = ${f(CH.path.start)} - l.x;
  if (s < -2.0 || s > ${f(CH.path.length + 2)}) return 1e4;
  float k = ${(Math.PI * 2 / CH.path.wave).toFixed(6)};
  float r = clamp(s / 22.0, 0.0, 1.0);
  float ramp = r * r * (3.0 - 2.0 * r);
  float off = ${f(CH.path.amp)} * sin(s * k) * ramp;
  float slope = ${f(CH.path.amp)} * k * cos(s * k) * ramp;
  return abs(l.y - off) * inversesqrt(1.0 + slope * slope);
}

// Vegetation clearing: 0 under the chapel and on the path, 1 elsewhere.
float egCpClear(vec2 xz) {
  vec2 dd = xz - vec2(EG_CP_X, EG_CP_Z);
  if (dot(dd, dd) > 52900.0) return 1.0;
  vec2 l = egCpLocal(xz);
  return smoothstep(0.2, 1.6, egCpPadDist(l)) * smoothstep(${f(CH.path.halfWidth + 0.2)}, ${f(CH.path.halfWidth + 0.9)}, egCpPathDist(l));
}

// pointed (lancet) arch: half-width 0..1 at height y 0..1 of a window
float egCpArch(float y) {
  float k = max(y - 0.62, 0.0) / 0.38;
  return 1.0 - k * sqrt(k);
}

// stained-glass tint of a window cell (garden jewel tones → corrupted tones)
vec3 egCpGlassTint(vec2 w, float seed) {
  float h = egHash2D(floor(w * vec2(3.0, 6.0)) + seed);
  vec3 a = h < 0.25 ? vec3(0.1, 0.25, 0.95) : h < 0.45 ? vec3(0.9, 0.08, 0.12) : h < 0.62 ? vec3(0.6, 0.45, 0.9) : h < 0.8 ? vec3(0.1, 0.7, 0.3) : vec3(1.0, 0.75, 0.2);
  vec3 b = h < 0.25 ? vec3(0.22, 0.05, 0.3) : h < 0.45 ? vec3(0.6, 0.02, 0.03) : h < 0.62 ? vec3(0.25, 0.15, 0.3) : h < 0.8 ? vec3(0.22, 0.22, 0.24) : vec3(0.7, 0.04, 0.03);
  return mix(a, b, smoothstep(0.45, 0.7, uCpState.x));
}

// Interior lighting: xyz = added light (times albedo), w = sky-ambient factor (1 outside).
// Candle clusters, sun / moon light coloured by the stained glass, the altar's floor pulse.
vec4 egCpLight(vec3 p, vec3 n, vec3 L) {
  if (uCpState.y < -0.5) return vec4(0.0, 0.0, 0.0, 1.0);
  vec2 dd = p.xz - vec2(EG_CP_X, EG_CP_Z);
  if (dot(dd, dd) > 1600.0) return vec4(0.0, 0.0, 0.0, 1.0);
  vec2 l = egCpLocal(p.xz);
  float y = p.y - EG_CP_FLOOR;
  // A smooth interior volume reaching half-way into the walls and up to the vault. The inner
  // wall faces used to lie exactly on a hard inside/outside test, so rounding noise flipped
  // each pixel between candle-lit interior and full sky ambient (black/white speckle).
  float ceilY = 16.0 + 9.0 * sqrt(max(0.0, 1.0 - min(abs(l.y) / ${f(CH.inHalfW)}, 1.0)));
  float inside = (1.0 - smoothstep(${f(CH.inHalfW + 0.5)}, ${f(CH.inHalfW + 1.0)}, abs(l.y)))
    * smoothstep(${f(CH.inFront - 1.0)}, ${f(CH.inFront - 0.5)}, l.x)
    * (1.0 - smoothstep(${f(CH.inBack + 0.5)}, ${f(CH.inBack + 1.0)}, l.x))
    * smoothstep(-0.8, -0.4, y) * (1.0 - smoothstep(ceilY + 0.1, ceilY + 0.5, y));
  if (inside <= 0.0) return vec4(0.0, 0.0, 0.0, 1.0);
  vec3 add = vec3(0.0);
  for (int i = 0; i < 6; i++) {
    vec4 c = uCpCandles[i];
    if (c.w <= 0.0) continue;
    vec3 d = c.xyz - p;
    float d2 = dot(d, d);
    float att = c.w / (1.0 + d2 * 0.12) * (1.0 - smoothstep(150.0, 500.0, d2));
    float ndl = clamp(dot(n, d * inversesqrt(d2 + 1e-4)) * 0.6 + 0.4, 0.0, 1.0);
    add += (i == 5 ? vec3(1.0, 0.78, 0.45) : uCpCandleColor) * (att * ndl);
  }
  vec3 Ll = vec3(dot(L.xz, EG_CP_AXIS), L.y, dot(L.xz, EG_CP_PERP));
  if (Ll.y > 0.02) {
    // soft, desaturated coloured light through the glass: feathered window edges, fading
    // with the distance travelled from the window, dimmer under the moon
    vec3 glass = vec3(0.0);
    if (abs(Ll.z) > 0.02) {
      float s = Ll.z > 0.0 ? 1.0 : -1.0;
      float t = (s * ${f(CH.inHalfW)} - l.y) / Ll.z;
      float hu = l.x + Ll.x * t;
      float wc = clamp(floor(hu / 8.0 + 0.5), -2.0, 2.0) * 8.0;
      vec2 w = vec2((hu - wc) / 1.3, (y + Ll.y * t - 5.5) / 8.0);
      float m = smoothstep(0.0, 0.35, egCpArch(clamp(w.y, 0.0, 1.0)) - abs(w.x)) * smoothstep(0.0, 0.12, w.y) * smoothstep(0.0, 0.12, 1.0 - w.y);
      if (t > 0.0 && m > 0.0) glass += egCpGlassTint(w, wc + s * 50.0) * (m * exp(-t * 0.05));
    }
    if (Ll.x > 0.02) {
      float t = (${f(CH.inBack)} - l.x) / Ll.x;
      vec2 w = vec2((l.y + Ll.z * t) / 3.5, (y + Ll.y * t - 6.0) / 14.0);
      float m = smoothstep(0.0, 0.3, egCpArch(clamp(w.y, 0.0, 1.0)) - abs(w.x)) * smoothstep(0.0, 0.1, w.y) * smoothstep(0.0, 0.1, 1.0 - w.y);
      if (t > 0.0 && m > 0.0) glass += egCpGlassTint(w, 999.0) * (m * 1.2 * exp(-t * 0.04));
    }
    if (Ll.x < -0.02) {
      float t = (${f(CH.inFront)} - l.x) / Ll.x;
      vec2 w = vec2(l.y + Ll.z * t, y + Ll.y * t - 22.0);
      float m = 1.0 - smoothstep(2.7, 3.8, length(w));
      if (t > 0.0 && m > 0.0) glass += egCpGlassTint(w / 3.8, 555.0) * (m * exp(-t * 0.05));
    }
    float glum = dot(glass, vec3(0.3, 0.55, 0.15));
    glass = mix(vec3(glum), glass, 0.55);
    add += glass * uKeyLightColor * (0.16 * (0.3 + 0.7 * uDayFactor));
  }
  if (uCpPulse.y > 0.001) {
    float u = (distance(l, vec2(17.0, 0.0)) - uCpPulse.x) / 1.2;
    add += mix(vec3(1.0, 0.75, 0.35), vec3(0.9, 0.05, 0.03), uCpPulse.z) * (exp(-u * u) * uCpPulse.y * (1.0 - smoothstep(1.0, 5.0, y)));
  }
  return vec4(min(add, vec3(8.0)) * inside, mix(1.0, 0.38, inside));
}
#endif
`
