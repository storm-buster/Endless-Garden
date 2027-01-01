import { landscapeGlsl } from '../../systems/terrain/landscape'

/**
 * Bit-exact twins of egNoise / egFbm (src/shaders/common/noise.glsl) that select the
 * gradient with bit arithmetic instead of indexing the EG_GRADS constant array.
 *
 * Why: ANGLE (D3D11) translates dynamically indexed GLSL const arrays into local
 * arrays in scratch memory; four such lookups per noise call made the painted
 * meadow several times slower than its arithmetic. The gradient values are
 * identical to EG_GRADS ((h >> 13) & 7 → ±x, ±y, diagonals), so results match the
 * shared noise and its JS twin.
 */
export const FAST_NOISE_GLSL = /* glsl */ `
#ifndef VG_FAST_NOISE
#define VG_FAST_NOISE

float vgGradDot(uint h, vec2 f) {
  uint g = (h >> 13u) & 7u;
  float sx = (g & 1u) != 0u ? -1.0 : 1.0;
  float sy = (g & 2u) != 0u ? -1.0 : 1.0;
  if (g >= 4u) return (sx * f.x + sy * f.y) * 0.70710678;
  return (g & 2u) == 0u ? sx * f.x : sx * f.y;
}

float vgNoise(vec2 p) {
  vec2 pf = floor(p);
  vec2 f = p - pf;
  uvec2 i = uvec2(pf + 65536.0);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = vgGradDot(egHash2(i), f);
  float b = vgGradDot(egHash2(i + uvec2(1u, 0u)), f - vec2(1.0, 0.0));
  float c = vgGradDot(egHash2(i + uvec2(0u, 1u)), f - vec2(0.0, 1.0));
  float d = vgGradDot(egHash2(i + uvec2(1u, 1u)), f - vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 1.4142135;
}

// fixed 2-octave fBm (same rotation / lacunarity as egFbm)
float vgFbm2(vec2 p) {
  float s = 0.5 * vgNoise(p);
  p = vec2(0.8 * p.x + 0.6 * p.y, -0.6 * p.x + 0.8 * p.y) * 2.02 + vec2(19.19, 7.37);
  s += 0.25 * vgNoise(p);
  return s / 0.75;
}

// fixed 3-octave fBm
float vgFbm3(vec2 p) {
  float s = 0.5 * vgNoise(p);
  p = vec2(0.8 * p.x + 0.6 * p.y, -0.6 * p.x + 0.8 * p.y) * 2.02 + vec2(19.19, 7.37);
  s += 0.25 * vgNoise(p);
  p = vec2(0.8 * p.x + 0.6 * p.y, -0.6 * p.x + 0.8 * p.y) * 2.02 + vec2(19.19, 7.37);
  s += 0.125 * vgNoise(p);
  return s / 0.875;
}

${landscapeGlsl('vg', 'vgNoise')}

// Same as egTerrainHeight (terrain.glsl) built on the array-free noise.
float vgTerrainHeight(vec2 xz) {
  float h = 0.0;
  h += 30.0 * vgFbm3(xz * 0.0011 + vec2(11.3, -7.1));
  h += 10.0 * vgFbm3(xz * 0.0048 + vec2(-3.7, 5.9));
  h += 1.4 * vgFbm2(xz * 0.021 + vec2(8.1, 2.3));
  h += 0.16 * vgNoise(xz * 0.13 + vec2(1.7, -4.2));
  h += vgLandscape(xz, h);
  return h;
}

#endif
`
