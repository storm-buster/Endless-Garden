// Dimension helpers. Requires world.glsl (uniforms) and noise.glsl.
#ifndef EG_WORLD_FNS
#define EG_WORLD_FNS

// Global blend 0 = garden .. 1 = Inverted World (sky, lighting, grade; eased).
float egWorldBlend() {
  return uWorldState.z;
}

// Distance from xz to the travelling front (m, negative inside), with an organic, noisy
// edge so the front reads as a living tide rather than a perfect circle.
float egWorldFrontDistance(vec2 xz) {
  float d = length(xz - uWorldWave.xy);
  float n = egNoise(xz * 0.035 + vec2(3.7, 1.9)) * 0.65 + egNoise(xz * 0.13 + vec2(-2.1, 5.3)) * 0.35;
  return d + n * uWorldWave.w * 1.2 - uWorldWave.z;
}

// Per-point blend: 0 = garden .. 1 = inverted at world position xz. Equal to the global
// state when no transition runs (a uniform branch: no cost when settled).
float egWorldBlendAt(vec2 xz) {
  if (uWorldState.x == uWorldState.y) return uWorldState.x;
  float inside = 1.0 - smoothstep(-uWorldWave.w, uWorldWave.w, egWorldFrontDistance(xz));
  return mix(uWorldState.x, uWorldState.y, inside);
}

// 1 on the travelling front, 0 away from it and whenever no transition runs.
float egWorldFrontAt(vec2 xz) {
  if (uWorldState.x == uWorldState.y) return 0.0;
  float u = egWorldFrontDistance(xz) / max(uWorldWave.w, 1e-3);
  return exp(-u * u);
}

// +1 while entering the Inverted World, -1 while returning to the garden, 0 settled.
float egWorldDirection() {
  return uWorldState.y - uWorldState.x;
}

#endif
