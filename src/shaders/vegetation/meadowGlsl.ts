import { Color } from 'three'
import { WORLD } from '../../config/world'
import { MEADOW, SPAWN_MIX } from '../../systems/terrain/meadowField'
import { GRASS_PALETTE, SPECIES, SPECIES_COUNT } from '../../systems/terrain/species'
import { FAST_NOISE_GLSL } from './fastNoise'

/**
 * GLSL twin of src/systems/terrain/meadowField.ts (keep in sync line by line), plus
 * the species / grass palettes in linear space. Requires the shared noise chunk
 * (egHash2 / egNoise / egFbm), which every garden material includes.
 *
 * The nine species weights are carried as vec4 + vec4 + float so the climate
 * Gaussians, the normalisation and the weighted pick are vectorised (no local arrays,
 * no dynamic indexing — both are slow after ANGLE's HLSL translation).
 *
 * `detail` (1 = exact twin of the JS field) fades the high-frequency layers toward
 * their mean when the field is sampled sparsely (far terrain vertices), so the
 * painted meadow never aliases or shimmers.
 */
if (SPECIES_COUNT !== 9) throw new Error('meadowGlsl assumes exactly 9 species')

const f = (v: number) => {
  const s = v.toFixed(6)
  return s.includes('.') ? s : `${s}.0`
}

export function linear(hex: string): Color {
  return new Color().setStyle(hex)
}

export const vec3Of = (c: Color) => `vec3(${f(c.r)}, ${f(c.g)}, ${f(c.b)})`
export const vec3Hex = (hex: string) => vec3Of(linear(hex))

const v4 = (vals: number[]) => `vec4(${vals.map(f).join(', ')})`
const pick = (k: (s: (typeof SPECIES)[number]) => number) => {
  const all = SPECIES.map(k)
  return { a: v4(all.slice(0, 4)), b: v4(all.slice(4, 8)), c: f(all[8]) }
}

function speciesConstants(): string {
  const moist = pick((s) => s.moist)
  const warm = pick((s) => s.warm)
  const inv = pick((s) => 1 / (s.spread * s.spread))
  const weight = pick((s) => s.weight)
  const cover = pick((s) => s.coverage)
  const far = SPECIES.map((s) => vec3Hex(s.far))
  return /* glsl */ `
const vec4 VG_MOIST0 = ${moist.a}; const vec4 VG_MOIST1 = ${moist.b}; const float VG_MOIST2 = ${moist.c};
const vec4 VG_WARM0 = ${warm.a}; const vec4 VG_WARM1 = ${warm.b}; const float VG_WARM2 = ${warm.c};
const vec4 VG_INVS0 = ${inv.a}; const vec4 VG_INVS1 = ${inv.b}; const float VG_INVS2 = ${inv.c};
const vec4 VG_WGT0 = ${weight.a}; const vec4 VG_WGT1 = ${weight.b}; const float VG_WGT2 = ${weight.c};
const vec4 VG_COV0 = ${cover.a}; const vec4 VG_COV1 = ${cover.b}; const float VG_COV2 = ${cover.c};
const vec3 VG_FAR_0 = ${far[0]}; const vec3 VG_FAR_1 = ${far[1]}; const vec3 VG_FAR_2 = ${far[2]};
const vec3 VG_FAR_3 = ${far[3]}; const vec3 VG_FAR_4 = ${far[4]}; const vec3 VG_FAR_5 = ${far[5]};
const vec3 VG_FAR_6 = ${far[6]}; const vec3 VG_FAR_7 = ${far[7]}; const vec3 VG_FAR_8 = ${far[8]};
const vec4 VG_SPAWN0 = ${v4(SPAWN_MIX.slice(0, 4))}; const vec4 VG_SPAWN1 = ${v4(SPAWN_MIX.slice(4, 8))}; const float VG_SPAWN2 = ${f(SPAWN_MIX[8])};
`
}

export const MEADOW_GLSL = /* glsl */ `
${FAST_NOISE_GLSL}
#ifndef VG_MEADOW
#define VG_MEADOW
${speciesConstants()}
const vec3 VG_GRASS_FRESH = ${vec3Hex(GRASS_PALETTE.fresh)};
const vec3 VG_GRASS_DEEP = ${vec3Hex(GRASS_PALETTE.deep)};
const vec3 VG_GRASS_OLIVE = ${vec3Hex(GRASS_PALETTE.olive)};
const vec3 VG_GRASS_STRAW = ${vec3Hex(GRASS_PALETTE.straw)};
const vec3 VG_GRASS_BASE = ${vec3Hex(GRASS_PALETTE.base)};
const vec3 VG_SOIL = ${vec3Hex(GRASS_PALETTE.soil)};

struct VgMeadow {
  int a;          // species of the nearest colony
  int b;          // species of the second-nearest colony
  float t;        // probability of b (soft borders)
  float mixed;    // probability of the regional mix
  float density;  // 0..1
  float moist;
  float warm;
  float f1;       // distance to the colony centre (cell units)
  vec4 w0;        // normalised regional weights, species 0-3
  vec4 w1;        // species 4-7
  float w2;       // species 8
};

vec3 vgFarColor(int s) {
  vec3 c = VG_FAR_8;
  if (s == 0) c = VG_FAR_0;
  else if (s == 1) c = VG_FAR_1;
  else if (s == 2) c = VG_FAR_2;
  else if (s == 3) c = VG_FAR_3;
  else if (s == 4) c = VG_FAR_4;
  else if (s == 5) c = VG_FAR_5;
  else if (s == 6) c = VG_FAR_6;
  else if (s == 7) c = VG_FAR_7;
  return c;
}

float vgCover(int s) {
  vec4 a = VG_COV0;
  vec4 b = VG_COV1;
  if (s < 4) return s == 0 ? a.x : s == 1 ? a.y : s == 2 ? a.z : a.w;
  if (s < 8) return s == 4 ? b.x : s == 5 ? b.y : s == 6 ? b.z : b.w;
  return VG_COV2;
}

float vgSpawnBias(vec2 xz) {
  return 1.0 - smoothstep(${f(MEADOW.spawnInner)}, ${f(MEADOW.spawnOuter)}, length(xz - vec2(${f(WORLD.spawn.x)}, ${f(WORLD.spawn.z)})));
}

// climate moisture alone (valleys are moister); part of vgClimate
float vgMoist(vec2 xz, float h) {
  float moist = vgFbm2(xz * 0.0016 + vec2(5.3, -2.1)) * 1.3 - clamp(h * 0.03, -0.55, 0.55);
  return moist + (0.1 - moist) * vgSpawnBias(xz) * 0.75;
}

void vgClimate(vec2 xz, float h, out float moist, out float warm) {
  moist = vgMoist(xz, h);
  warm = vgFbm2(xz * 0.0013 + vec2(-7.7, 3.9)) * 1.3;
  float sb = vgSpawnBias(xz);
  warm += (0.32 - warm) * sb * 0.75;
}

void vgWeights(float moist, float warm, out vec4 w0, out vec4 w1, out float w2) {
  vec4 dm0 = moist - VG_MOIST0;
  vec4 dw0 = warm - VG_WARM0;
  vec4 dm1 = moist - VG_MOIST1;
  vec4 dw1 = warm - VG_WARM1;
  float dm2 = moist - VG_MOIST2;
  float dw2 = warm - VG_WARM2;
  w0 = VG_WGT0 * exp(-(dm0 * dm0 + dw0 * dw0) * VG_INVS0) + 0.004;
  w1 = VG_WGT1 * exp(-(dm1 * dm1 + dw1 * dw1) * VG_INVS1) + 0.004;
  w2 = VG_WGT2 * exp(-(dm2 * dm2 + dw2 * dw2) * VG_INVS2) + 0.004;
  float inv = 1.0 / (dot(w0, vec4(1.0)) + dot(w1, vec4(1.0)) + w2);
  w0 *= inv;
  w1 *= inv;
  w2 *= inv;
}

// Weighted pick (CDF), vectorised: index = number of cumulative weights <= u.
int vgPick(vec4 w0, vec4 w1, float u) {
  vec4 c0 = vec4(w0.x, w0.x + w0.y, w0.x + w0.y + w0.z, w0.x + w0.y + w0.z + w0.w);
  vec4 c1 = c0.w + vec4(w1.x, w1.x + w1.y, w1.x + w1.y + w1.z, w1.x + w1.y + w1.z + w1.w);
  return int(dot(step(c0, vec4(u)), vec4(1.0)) + dot(step(c1, vec4(u)), vec4(1.0)) + 0.5);
}

VgMeadow vgMeadowDetail(vec2 xz, float h, float detail) {
  VgMeadow m;
  vgClimate(xz, h, m.moist, m.warm);
  vgWeights(m.moist, m.warm, m.w0, m.w1, m.w2);
  float sbw = vgSpawnBias(xz) * ${f(MEADOW.spawnMix)};
  m.w0 = mix(m.w0, VG_SPAWN0, sbw);
  m.w1 = mix(m.w1, VG_SPAWN1, sbw);
  m.w2 = mix(m.w2, VG_SPAWN2, sbw);

  vec2 warp = vec2(
    vgNoise(xz * ${f(MEADOW.warpFreq)} + vec2(5.2, 1.3)),
    vgNoise(xz * ${f(MEADOW.warpFreq)} + vec2(-2.7, 9.1))
  ) * ${f(MEADOW.warpAmp)};
  vec2 p = (xz + warp) / ${f(MEADOW.cell)};
  vec2 c = floor(p);
  float f1 = 1e9;
  float f2 = 1e9;
  uint h1 = 0u;
  uint h2 = 0u;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 cell = c + vec2(float(i), float(j));
      uint hc = egHash2(uvec2(cell + 65536.0));
      vec2 o = cell + 0.15 + 0.7 * vec2(float(hc & 0xffffu), float(hc >> 16u)) / 65536.0;
      float d = length(o - p);
      if (d < f1) {
        f2 = f1; h2 = h1;
        f1 = d; h1 = hc;
      } else if (d < f2) {
        f2 = d; h2 = hc;
      }
    }
  }
  m.a = vgPick(m.w0, m.w1, egHashToUnit(egHash2(uvec2(h1 & 0xffffffu, 7919u))));
  m.b = vgPick(m.w0, m.w1, egHashToUnit(egHash2(uvec2(h2 & 0xffffffu, 7919u))));
  m.f1 = f1;

  float soft = vgNoise(xz * 0.006 + vec2(3.3, -8.8)) * 0.5 + 0.5;
  float border = 0.06 + 0.3 * soft;
  m.t = m.a == m.b ? 0.0 : 0.5 * (1.0 - smoothstep(0.0, border, f2 - f1));

  float sb = vgSpawnBias(xz);
  float mixed = smoothstep(0.42, 0.78, vgNoise(xz * 0.0045 + vec2(-1.7, 6.1)) * 0.5 + 0.5) * 0.85;
  m.mixed = max(mixed, sb * 0.3);

  float clearing = 0.25 + 0.75 * smoothstep(-0.5, 0.0, vgFbm2(xz * 0.031 + vec2(1.1, -4.4)));
  float region = 0.55 + 0.45 * smoothstep(-0.6, 0.2, vgFbm2(xz * 0.0032 + vec2(9.1, -3.3)));
  float rich = 0.55 + 0.45 * (float(h1 >> 24u) / 255.0);
  float core = 1.0 - 0.35 * smoothstep(0.25, 0.8, f1);
  float micro = 1.0 + 0.18 * vgNoise(xz * 0.21 + vec2(0.7, -3.1)) * detail;
  // sparse sampling: the per-colony and clearing layers relax toward their means
  clearing = mix(0.8, clearing, detail);
  rich = mix(0.78, rich, detail);
  core = mix(0.85, core, detail);
  float patchDensity = rich * core;
  float density = clearing * region * (patchDensity + (0.85 - patchDensity) * m.mixed) * micro;
  density = max(density, sb * (0.78 + 0.12 * micro));
  m.density = clamp(density, 0.0, 1.0);
  return m;
}

VgMeadow vgMeadow(vec2 xz, float h) {
  return vgMeadowDetail(xz, h, 1.0);
}

float vgGrassDryness(float moist, vec2 xz) {
  float n = vgNoise(xz * 0.045 + vec2(4.4, -1.9));
  return clamp(0.42 - moist * 0.45 + n * 0.22, 0.0, 1.0);
}

// Grass canopy colour (shared by blades and the painted terrain): fresh / deep / olive / straw.
vec3 vgGrassColor(float dry, float tone) {
  vec3 green = mix(VG_GRASS_DEEP, VG_GRASS_FRESH, tone);
  vec3 c = mix(green, VG_GRASS_OLIVE, smoothstep(0.25, 0.6, dry));
  return mix(c, VG_GRASS_STRAW, smoothstep(0.55, 0.95, dry));
}

// Bloom colour (rgb) + ground coverage (a) of the meadow seen from afar.
// patchK in [0, 1] fades the colony layer toward the regional mix (sparse sampling).
vec4 vgMeadowBloom(VgMeadow m, float patchK) {
  vec4 k0 = m.w0 * VG_COV0;
  vec4 k1 = m.w1 * VG_COV1;
  float k2 = m.w2 * VG_COV2;
  float mixCov = dot(k0, vec4(1.0)) + dot(k1, vec4(1.0)) + k2;
  vec3 mixCol = (VG_FAR_0 * k0.x + VG_FAR_1 * k0.y + VG_FAR_2 * k0.z + VG_FAR_3 * k0.w
               + VG_FAR_4 * k1.x + VG_FAR_5 * k1.y + VG_FAR_6 * k1.z + VG_FAR_7 * k1.w
               + VG_FAR_8 * k2) / max(mixCov, 1e-4);
  float ka = (1.0 - m.t) * vgCover(m.a);
  float kb = m.t * vgCover(m.b);
  vec3 patchCol = (vgFarColor(m.a) * ka + vgFarColor(m.b) * kb) / max(ka + kb, 1e-4);
  float patchCov = ka + kb;
  float pm = (1.0 - m.mixed) * patchK;
  vec3 col = mix(mixCol, patchCol, pm);
  float cov = mix(mixCov, patchCov, pm) * m.density;
  return vec4(col, cov);
}
#endif
`
