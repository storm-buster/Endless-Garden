/**
 * Shared colour transforms of the Inverted World vegetation (flowers, grass blooms, the
 * painted far meadow, leaves, grass). One place, so near flowers, grass-borne blooms and
 * the distant painted meadow always agree.
 *
 * All inputs and outputs are linear RGB. `h` is a per-plant hash in [0, 1) that picks a
 * corrupted family; the shares below are mirrored by vgCorruptFar (coverage average).
 *
 *   ink    blackened petals with a deep crimson undertone      (45 %)
 *   blood  deep crimson / muted burgundy                        (30 %)
 *   bone   pale, cold, almost translucent silver-white          (15 %)
 *   bruise desaturated dark purple                              (10 %)
 *
 * Owner: Vegetation workstream (keep signatures stable; other materials include this).
 */
export const CORRUPT_GLSL = /* glsl */ `
#ifndef VG_CORRUPT
#define VG_CORRUPT

const vec3 VG_INK = vec3(0.010, 0.006, 0.009);
const vec3 VG_BLOOD = vec3(0.30, 0.012, 0.022);
const vec3 VG_BURGUNDY = vec3(0.13, 0.016, 0.035);
const vec3 VG_BONE = vec3(0.62, 0.64, 0.70);
const vec3 VG_BRUISE = vec3(0.085, 0.045, 0.11);

float vgLuma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

// Corrupted petal colour of a garden petal colour.
vec3 vgCorruptBloom(vec3 col, float h) {
  float l = clamp(vgLuma(col) * 1.6, 0.0, 1.0);
  if (h < 0.45) return mix(VG_INK, VG_BURGUNDY * 0.35, l * 0.6);
  if (h < 0.75) return mix(VG_BURGUNDY, VG_BLOOD, 0.35 + 0.65 * l);
  if (h < 0.90) return VG_BONE * (0.55 + 0.45 * l);
  return mix(VG_BRUISE * 0.6, VG_BRUISE, l);
}

// Coverage-weighted average of the families (the far painted meadow).
vec3 vgCorruptFar(vec3 col) {
  return vgCorruptBloom(col, 0.2) * 0.45 + vgCorruptBloom(col, 0.6) * 0.30
       + vgCorruptBloom(col, 0.8) * 0.15 + vgCorruptBloom(col, 0.95) * 0.10;
}

// Leaves and stems: desaturated, brittle charcoal-olive with a cold purple undertone.
vec3 vgCorruptLeaf(vec3 col) {
  float l = vgLuma(col);
  return mix(vec3(l), vec3(0.03, 0.028, 0.04), 0.55) * 0.7;
}

#endif
`
