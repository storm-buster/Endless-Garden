// One-time generator of the tileable sky noise texture (uCloudMap). Requires noise.glsl.
// Every function is periodic over the texture, so lookups wrap seamlessly (RepeatWrapping).
//   r = cloud shape   (cloud fields x Perlin-Worley heaps of varied size)
//   g = cloud detail  (billows: inverted Worley fBm)
//   b = broad fBm     (mist patches, Milky Way structure)
//   a = fine fBm      (cirrus streaks, Milky Way dust, wispy cloud erosion)
uniform float uSize;

uint egPHash(ivec2 c, int period, uint salt) {
  ivec2 w = (c + period * 4) % period; // c >= -1 here, so both operands stay positive
  return egHash2(uvec2(w) + uvec2(salt * 1013u + 17u, salt * 7919u + 3u));
}

vec2 egPGrad(uint h) {
  float a = float(h >> 8u) * (6.28318530718 / 16777216.0);
  return vec2(cos(a), sin(a));
}

// periodic gradient noise, roughly [-1, 1]; p in lattice cells, period in cells
float egPNoise(vec2 p, int period, uint salt) {
  vec2 pf = floor(p);
  vec2 f = p - pf;
  ivec2 i = ivec2(pf);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = dot(egPGrad(egPHash(i, period, salt)), f);
  float b = dot(egPGrad(egPHash(i + ivec2(1, 0), period, salt)), f - vec2(1.0, 0.0));
  float c = dot(egPGrad(egPHash(i + ivec2(0, 1), period, salt)), f - vec2(0.0, 1.0));
  float d = dot(egPGrad(egPHash(i + ivec2(1, 1), period, salt)), f - vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 1.4142135;
}

float egPFbm(vec2 uv, int period, int octaves, float gain, uint salt) {
  float sum = 0.0;
  float amp = 1.0;
  float norm = 0.0;
  int per = period;
  for (int o = 0; o < 8; o++) {
    if (o >= octaves) break;
    sum += amp * egPNoise(uv * float(per), per, salt + uint(o) * 101u);
    norm += amp;
    amp *= gain;
    per *= 2;
  }
  return sum / norm;
}

// periodic Worley F1 distance in cell units (0 .. ~1)
float egPWorley(vec2 uv, int period, uint salt) {
  vec2 p = uv * float(period);
  vec2 pf = floor(p);
  vec2 f = p - pf;
  ivec2 i = ivec2(pf);
  float best = 9.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      ivec2 c = i + ivec2(x, y);
      uint h = egPHash(c, period, salt);
      vec2 o = vec2(float(h & 0xffffu), float(h >> 16u)) * (1.0 / 65536.0);
      vec2 d = vec2(float(x), float(y)) + o - f;
      best = min(best, dot(d, d));
    }
  }
  return sqrt(best);
}

// periodic billow noise: inverted Worley fBm over three octaves (1 = lobe centre)
float egPBillow(vec2 uv, int period, uint salt) {
  return (1.0 - egPWorley(uv, period, salt)) * 0.57
    + (1.0 - egPWorley(uv, period * 2 + 1, salt + 1u)) * 0.29
    + (1.0 - egPWorley(uv, period * 4 + 3, salt + 2u)) * 0.14;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uSize;

  // r: cloud shape. Broad fields where clouds gather (low-frequency fBm) carrying
  // Perlin-Worley heaps: billow lobes of several sizes, broken up by fBm and a gentle
  // domain warp, so outlines are irregular and sizes vary (no round caps)
  vec2 warp = vec2(egPFbm(uv, 4, 3, 0.5, 61u), egPFbm(uv, 4, 3, 0.5, 67u)) * 0.04;
  vec2 wuv = uv + warp;
  float fields = smoothstep(-0.38, 0.4, egPFbm(uv, 3, 4, 0.5, 1u));
  float billow = egPBillow(wuv, 8, 5u);
  float perlin = egPFbm(wuv, 6, 5, 0.5, 9u);
  float heaps = clamp(billow + perlin * 0.32, 0.0, 1.0);
  float r = clamp(heaps * (0.3 + 0.7 * fields), 0.0, 1.0);

  // g: billowy puff detail for the cloud tops and sides (1 = puff centre)
  float g = clamp(egPBillow(uv, 12, 11u) * 1.15 - 0.08, 0.0, 1.0);

  float b = clamp(0.5 + 0.62 * egPFbm(uv, 2, 6, 0.5, 31u), 0.0, 1.0);
  float a = clamp(0.5 + 0.68 * egPFbm(uv, 8, 5, 0.56, 47u), 0.0, 1.0);
  gl_FragColor = vec4(r, g, b, a);
}
