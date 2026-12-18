// Deterministic 2D gradient noise — bit-exact twin of src/systems/terrain/noise.ts.
// Requires GLSL ES 3.00 (WebGL 2). EG_SEED_MIX is injected by src/shaders/common/index.ts.
// If you change anything here, change the TypeScript twin in exactly the same way.
#ifndef EG_NOISE
#define EG_NOISE

const vec2 EG_GRADS[8] = vec2[8](
  vec2(1.0, 0.0), vec2(-1.0, 0.0), vec2(0.0, 1.0), vec2(0.0, -1.0),
  vec2(0.70710678, 0.70710678), vec2(-0.70710678, 0.70710678),
  vec2(0.70710678, -0.70710678), vec2(-0.70710678, -0.70710678)
);

uint egHash2(uvec2 q) {
  uint h = (q.x * 0x8da6b343u) ^ (q.y * 0xd8163841u) ^ EG_SEED_MIX;
  h ^= h >> 16u;
  h *= 0x7feb352du;
  h ^= h >> 15u;
  h *= 0x846ca68bu;
  h ^= h >> 16u;
  return h;
}

// Hash -> [0, 1) using the top 24 bits.
float egHashToUnit(uint h) {
  return float(h >> 8u) * (1.0 / 16777216.0);
}

// Hash of the integer cell containing p -> [0, 1).
float egHash2D(vec2 p) {
  return egHashToUnit(egHash2(uvec2(floor(p) + 65536.0)));
}

float egGradDot(uint h, vec2 f) {
  return dot(EG_GRADS[(h >> 13u) & 7u], f);
}

// 2D gradient noise, roughly [-1, 1].
float egNoise(vec2 p) {
  vec2 pf = floor(p);
  vec2 f = p - pf;
  uvec2 i = uvec2(pf + 65536.0);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = egGradDot(egHash2(i), f);
  float b = egGradDot(egHash2(i + uvec2(1u, 0u)), f - vec2(1.0, 0.0));
  float c = egGradDot(egHash2(i + uvec2(0u, 1u)), f - vec2(0.0, 1.0));
  float d = egGradDot(egHash2(i + uvec2(1u, 1u)), f - vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 1.4142135;
}

// fBm with inter-octave rotation; normalised to roughly [-1, 1]. octaves <= 8.
float egFbm(vec2 p, int octaves) {
  float sum = 0.0;
  float amp = 0.5;
  float norm = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= octaves) break;
    sum += amp * egNoise(p);
    norm += amp;
    p = vec2(0.8 * p.x + 0.6 * p.y, -0.6 * p.x + 0.8 * p.y) * 2.02 + vec2(19.19, 7.37);
    amp *= 0.5;
  }
  return sum / norm;
}

#endif
