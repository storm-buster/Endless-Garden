// GPU wind field. Requires uniforms.glsl (incl. the effects extension uniforms), noise.glsl
// and world.glsl (Inverted World uniforms).
// CPU twin (particles, audio, tests): src/systems/wind/windField.ts — keep both identical.
//
// Model
//   breeze   rolling waves (long soft fronts across the wind) advected with the wind by
//            uWindOffset; the finer octave travels a little faster, so the pattern evolves.
//   gusts    up to four broad, curved, patchy bands (uWindGusts) drifting with the wind:
//            a gust is seen arriving across the meadow, passing and moving on.
//   plants   each plant meets the passing wave with its own small delay and flutters at
//            its own frequency: neighbours are interconnected but never synchronised.
//   inverted (global blend uWorldState.z) colder, heavier air: a slow deep sway and a stiff
//            cross-shiver (own oscillators, cross-faded: no phase jump while the blend moves).
//            Lulls, sudden veers, fewer heavier gusts and the stage-1 hush come from the CPU
//            (windSystem.ts) through uWindStrength / uWindDirection / uWindGusts.
//   events   uInvFront: a travelling front (w > 0 a massive gust front, w < 0 a windless
//            ghost wave); uInvStill (patch) and uInvGaze.z (global) freeze the response.
//            All behind uniform branches: no cost in the garden.
#ifndef EG_WIND
#define EG_WIND

// Fixed frame of the anisotropic patterns (the mean wind heading). The patterns are
// translated along the *current* wind direction, so a veering wind never spins them.
const vec2 EG_WIND_AXIS = vec2(0.940376, 0.340136);

// world xz -> (along-wind, across-wind) coordinates of the fixed frame
vec2 egWindFrame(vec2 p) {
  return vec2(dot(p, EG_WIND_AXIS), EG_WIND_AXIS.x * p.y - EG_WIND_AXIS.y * p.x);
}

// Rolling breeze waves in [0, 1] (≈18 m along × 45 m across the wind).
float egWindWave(vec2 xz) {
  vec2 q1 = egWindFrame(xz - uWindOffset);
  vec2 q2 = egWindFrame(xz - uWindOffset * 1.3);
  float n = egNoise(q1 * vec2(0.055, 0.022)) * 0.65 + egNoise(q2 * vec2(0.13, 0.07) + vec2(3.1, 7.7)) * 0.35;
  return smoothstep(-0.45, 0.75, n);
}

// Local gust strength in [0, 1] from the travelling gust bands.
//   uWindGusts[i] = (along-wind centre in pattern space, width m, amplitude, seed)
float egWindGustAt(vec2 xz) {
  vec2 q = egWindFrame(xz - uWindOffset);
  float g = 0.0;
  for (int i = 0; i < 4; i++) {
    vec4 b = uWindGusts[i];
    if (b.z <= 0.0) continue;
    // curved front, sharp leading edge (downwind, u > 0) and a long soft tail
    float u = (q.x - b.x - 24.0 * sin(q.y * 0.0071 + b.w)) / b.y;
    float prof = exp(-u * u * (u > 0.0 ? 2.6 : 0.55));
    // patchy along the front
    float across = 0.5 + 0.3 * sin(q.y * 0.021 + b.w * 1.7) + 0.2 * sin(q.y * 0.047 + b.w * 3.1);
    g += b.z * prof * smoothstep(0.15, 0.75, across);
  }
  return min(g, 1.0);
}

// Inverted World travelling front (uInvFront: xy origin, z front radius m, w amplitude).
// Signed profile at xz (0 without an event); `lag` (m) delays the plant's answer.
//   w > 0  gust front: sharp leading edge (outside the radius), ≈70 m soft tail, patchy
//   w < 0  ghost wave: a narrow symmetric swell (≈ ±9 m)
float egWindFrontAt(vec2 xz, float lag) {
  if (uInvFront.w == 0.0) return 0.0;
  float u = distance(xz, uInvFront.xy) - uInvFront.z + lag;
  if (uInvFront.w > 0.0) {
    float k = u / 18.0;
    float prof = exp(-k * k * (k > 0.0 ? 2.8 : 0.12));
    float patchy = 0.72 + 0.28 * egNoise(xz * 0.021 + vec2(4.1, -2.3));
    return uInvFront.w * prof * patchy;
  }
  float k = u / 6.5;
  return uInvFront.w * exp(-k * k);
}

// Stillness 0..1 at xz: global (uInvGaze.z) or inside the motionless patch (uInvStill).
float egWindStillAt(vec2 xz) {
  float s = uInvGaze.z;
  if (uInvStill.w > 0.0) {
    float d = distance(xz, uInvStill.xy);
    s = max(s, uInvStill.w * (1.0 - smoothstep(uInvStill.z * 0.6, uInvStill.z, d)));
  }
  return clamp(s, 0.0, 1.0);
}

// Applies the Inverted World events to the wind vector w of a plant at xz.
vec2 egWindEvents(vec2 w, vec2 xz, float phase, float f1) {
  float still = egWindStillAt(xz);
  float front = egWindFrontAt(xz, phase * 1.6);
  vec2 radial = normalize(xz - uInvFront.xy + vec2(1e-4, 0.0));
  if (uInvFront.w > 0.0) {
    // the gust front pushes away from its origin, shivering as it passes
    w += radial * front * (1.15 + 0.2 * f1);
    return w * (1.0 - still);
  }
  // windless ghost wave: the air falls dead while the swell bows the meadow (the swell
  // itself ignores stillness: it moves through a motionless world)
  w *= (1.0 - still) * max(0.0, 1.0 + 0.9 * uInvFront.w);
  return w - radial * front;
}

// Wind vector (world xz) acting on a plant rooted at xz. `phase` in [0, 1) de-synchronises
// neighbouring plants. Typical magnitude 0.1 .. 0.6, strong gusts up to ~1.5.
vec2 egWindVector(vec2 xz, float phase) {
  vec2 dir = uWindDirection;
  // each plant answers the passing wave with its own small lag (sampled slightly downwind)
  float wave = egWindWave(xz + dir * (phase * 1.6));
  float gust = egWindGustAt(xz);
  float s = uWindStrength * (0.22 + 0.78 * wave) + gust * (0.3 + 0.7 * wave * wave) * 0.9;
  float t = uTime;
  float f1 = sin(t * (1.7 + phase * 1.1) + phase * 6.2831 + wave * 3.0);
  float f2 = sin(t * (3.9 + phase * 2.3) + phase * 17.0);
  float flutter = 0.18 + 0.08 * gust;
  float inv = uWorldState.z;
  if (inv > 0.0) {
    // Inverted World: a slow, deep, heavy sway and a stiff cross-shiver
    float i1 = sin(t * (0.62 + phase * 0.38) + phase * 6.2831 + wave * 2.2);
    float i2 = sin(t * (2.3 + phase * 1.7) + phase * 23.0);
    f1 = mix(f1, i1, inv);
    f2 = mix(f2, i2, inv);
    flutter = mix(flutter, 0.3 + 0.1 * gust, inv);
  }
  vec2 perp = vec2(-dir.y, dir.x);
  vec2 w = dir * s * (1.0 - flutter + flutter * f1) + perp * s * (0.12 * f2 + 0.06 * f1);
  if (uInvFront.w != 0.0 || uInvStill.w > 0.0 || uInvGaze.z > 0.0) w = egWindEvents(w, xz, phase, f1);
  return w;
}

// Bend a plant vertex (world space) around its root.
//   h01    normalised height along the plant (0 root .. 1 tip)
//   height plant height in metres
//   flex   stem flexibility (0 rigid .. 1 very flexible)
//   wind   egWindVector() sampled at the root
vec3 egBend(vec3 worldPos, vec3 root, float h01, float height, float flex, vec2 wind) {
  float t = clamp(h01, 0.0, 1.0);
  float bend = t * t * flex;
  vec2 off = wind * bend * height * 0.45;
  worldPos.xz += off;
  // keep stem length roughly constant: a leaning vertex sinks a little
  worldPos.y -= dot(off, off) / max(2.0 * height * max(t, 0.05), 1e-3);
  return worldPos;
}

#endif
