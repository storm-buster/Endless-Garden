/**
 * Shared colour transforms of the Inverted World vegetation (flowers, grass blooms, the
 * painted far meadow, leaves, grass). One place, so near flowers, grass-borne blooms and
 * the distant painted meadow always agree.
 *
 * All inputs and outputs are linear RGB. `h` is a per-plant hash in [0, 1) that picks a
 * corrupted family. The shares lean on the garden colour, so the corrupted meadow stays
 * recognisably the same meadow (white daisies mostly turn to bone, red poppies to blood,
 * purple lavender to bruise); vgCorruptFar mirrors the shares exactly (coverage average).
 *
 *   family   look                                              share (coloured / white)
 *   ink      blackened petals with a deep crimson undertone      42 % / 20 %
 *   blood    deep crimson / muted burgundy                       30 % / 18 %  (+12 % red)
 *   bone     pale, cold, almost translucent silver-white         14 % / 54 %
 *   bruise   desaturated dark purple                             remainder (purple +15 %)
 *
 * Signatures vgCorruptBloom / vgCorruptFar / vgCorruptLeaf are used by the grass and
 * terrain materials: keep them stable. The other functions are extras for the flowers.
 *
 * Owner: corrupt-flowers workstream (Inverted World).
 */
export const CORRUPT_GLSL = /* glsl */ `
#ifndef VG_CORRUPT
#define VG_CORRUPT

const vec3 VG_INK = vec3(0.010, 0.006, 0.009);
const vec3 VG_BLOOD = vec3(0.30, 0.012, 0.022);
const vec3 VG_BURGUNDY = vec3(0.13, 0.016, 0.035);
const vec3 VG_BONE = vec3(0.50, 0.53, 0.62);
const vec3 VG_BRUISE = vec3(0.085, 0.045, 0.11);
// light colours (emissive / rim): cold silver, supernatural red, pale silver-gold
const vec3 VG_SILVER = vec3(0.55, 0.60, 0.72);
const vec3 VG_EMBER = vec3(0.90, 0.035, 0.03);
const vec3 VG_GILT = vec3(0.78, 0.72, 0.56);

float vgLuma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

// Cumulative family thresholds (ink | blood | bone | bruise) for a garden colour.
vec3 vgCorruptShares(vec3 col) {
  float l = vgLuma(col);
  float white = smoothstep(0.42, 0.78, l) * (1.0 - smoothstep(0.18, 0.5, max(col.r, max(col.g, col.b)) - min(col.r, min(col.g, col.b))));
  float red = clamp((col.r - max(col.g, col.b)) * 2.0, 0.0, 1.0);
  float purple = clamp((col.b - col.g) * 1.5, 0.0, 1.0);
  float ink = 0.42 - 0.22 * white - 0.15 * purple;
  float blood = 0.30 + 0.12 * red - 0.12 * white;
  float bone = 0.14 + 0.40 * white;
  return vec3(ink, ink + blood, ink + blood + bone);
}

// Family index of a plant: 0 ink, 1 blood, 2 bone, 3 bruise.
float vgCorruptFamily(vec3 col, float h) {
  vec3 s = vgCorruptShares(col);
  return h < s.x ? 0.0 : h < s.y ? 1.0 : h < s.z ? 2.0 : 3.0;
}

// Corrupted colour of family f (see vgCorruptFamily) for a garden petal colour.
vec3 vgCorruptFamilyColor(vec3 col, float f) {
  float l = clamp(vgLuma(col) * 1.6, 0.0, 1.0);
  if (f < 0.5) return mix(VG_INK, VG_BURGUNDY * 0.35, l * 0.6);
  if (f < 1.5) return mix(VG_BURGUNDY, VG_BLOOD, 0.35 + 0.65 * l);
  if (f < 2.5) return VG_BONE * (0.55 + 0.45 * l);
  return mix(VG_BRUISE * 0.6, VG_BRUISE, l);
}

// Corrupted petal colour of a garden petal colour.
vec3 vgCorruptBloom(vec3 col, float h) {
  return vgCorruptFamilyColor(col, vgCorruptFamily(col, h));
}

// Coverage-weighted average of the families (the far painted meadow).
vec3 vgCorruptFar(vec3 col) {
  vec3 s = vgCorruptShares(col);
  return vgCorruptFamilyColor(col, 0.0) * s.x + vgCorruptFamilyColor(col, 1.0) * (s.y - s.x)
       + vgCorruptFamilyColor(col, 2.0) * (s.z - s.y) + vgCorruptFamilyColor(col, 3.0) * (1.0 - s.z);
}

// Leaves and stems: desaturated, brittle charcoal-olive with a cold purple undertone.
vec3 vgCorruptLeaf(vec3 col) {
  float l = vgLuma(col);
  return mix(vec3(l), vec3(0.03, 0.028, 0.04), 0.55) * 0.7;
}

// Flower centres, anthers and buds: dark burgundy-black hearts; bone flowers keep a
// dark bruised eye so their faces still read.
vec3 vgCorruptCentre(vec3 col, float f) {
  float l = clamp(vgLuma(col) * 1.4, 0.0, 1.0);
  vec3 c = f > 1.5 && f < 2.5 ? VG_BRUISE * 0.5 : mix(VG_INK, VG_BURGUNDY, 0.45);
  return c * (0.6 + 0.8 * l);
}

#endif
`
