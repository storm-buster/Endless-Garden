import { TREE_SITE } from '../terrain/heightField'
import { POND, TREE, TREE_OPEN } from './treeLayout'

/**
 * GLSL for the Tree of Eternity, included in every shader through glslCommon().
 * Positions and sizes are compile-time constants (the tree never moves), so materials that
 * do not bind the tree uniforms still get the right terrain and vegetation clearing.
 */
const f = (v: number): string => `(${v.toFixed(4)})`

/** Pond basin — twin of treeTerrainShape() in heightField.ts. Needed by egTerrainHeight. */
export const TREE_TERRAIN_GLSL = /* glsl */ `
#ifndef EG_TREE_TERRAIN
#define EG_TREE_TERRAIN
#define EG_POND_X ${f(POND.x)}
#define EG_POND_Z ${f(POND.z)}
#define EG_POND_R ${f(POND.radius)}
#define EG_POND_BED ${f(TREE_SITE.bed)}
#define EG_POND_WATER ${f(TREE_SITE.water)}
float egTreeTerrainShape(vec2 xz, float h) {
  float d = distance(xz, vec2(EG_POND_X, EG_POND_Z));
  if (d >= EG_POND_R) return h;
  float m = 1.0 - smoothstep(EG_POND_R * 0.42, EG_POND_R, d);
  return mix(h, EG_POND_BED, m);
}
#endif
`

/** Uniforms + helpers (needs the noise chunk and TREE_TERRAIN_GLSL). */
export const TREE_GLSL = /* glsl */ `
#ifndef EG_TREE
#define EG_TREE
#define EG_TREE_X ${f(TREE.x)}
#define EG_TREE_Z ${f(TREE.z)}
#define EG_TREE_GROUND ${f(TREE_SITE.ground)}
#define EG_TREE_TRUNK_R ${f(TREE.trunkRadius)}
#define EG_TREE_CANOPY_R ${f(TREE.canopyRadius)}
#define EG_TREE_CANOPY_Y ${f(TREE_SITE.ground + TREE.canopyHeight)}
#define EG_TREE_OPEN vec2(${TREE_OPEN.x.toFixed(5)}, ${TREE_OPEN.z.toFixed(5)})
// Values: src/systems/tree/treeUniforms.ts (writer: components/tree/TreeOfEternity.tsx)
uniform vec4 uTreeState;      // x = corruption 0 (Tree of Life) .. 1 (Tree of Death), y = canopy shade (0 = no tree), z = heartbeat 0..1.5, w = breath 0..1
uniform vec4 uTreePulse;      // heartbeat ring: x = radius (m), y = amplitude, z = width (m), w = darkening behind the front 0..1
uniform vec3 uTreePulseColor; // ring light (linear)
uniform vec4 uTreeHeart;      // xyz = heart (world), w = light intensity
uniform vec3 uTreeHeartColor;

// Vegetation clearing: 0 inside the trunk and the pond basin, 1 elsewhere.
float egTreeClear(vec2 xz) {
  float dp = distance(xz, vec2(EG_POND_X, EG_POND_Z));
  float dt = distance(xz, vec2(EG_TREE_X, EG_TREE_Z));
  return smoothstep(EG_POND_R * 0.86, EG_POND_R * 0.995, dp) * smoothstep(EG_TREE_TRUNK_R * 0.9, EG_TREE_TRUNK_R * 1.3, dt);
}

// Fraction of key light kept under the canopy (L = world direction toward the light). The
// canopy is a noisy disc at EG_TREE_CANOPY_Y projected along the light: long shadows at
// sunset, sunlight through the openings, far lighter once the canopy has died.
float egTreeCanopyShade(vec3 p, vec3 L) {
  if (uTreeState.y <= 0.001) return 1.0;
  float ly = max(L.y, 0.07);
  float t = (EG_TREE_CANOPY_Y - p.y) / ly;
  if (t <= 0.0) return 1.0;
  vec2 q = p.xz + L.xz * t - vec2(EG_TREE_X, EG_TREE_Z);
  float r = length(q) * (1.0 / EG_TREE_CANOPY_R);
  if (r >= 1.05) return 1.0;
  float cover = 1.0 - smoothstep(0.5, 1.05, r);
  float gaps = smoothstep(-0.35, 0.45, egNoise(q * 0.032 + vec2(3.7, 1.1)));
  return 1.0 - uTreeState.y * cover * (0.45 + 0.55 * gaps);
}

// Heartbeat ring sweeping the land: x = light, y = darkening (the Tree of Death's dark wave).
vec2 egTreePulseAt(vec3 p) {
  if (uTreePulse.y <= 0.001) return vec2(0.0);
  float d = distance(p.xz, vec2(EG_TREE_X, EG_TREE_Z));
  float u = (d - uTreePulse.x) / max(uTreePulse.z, 1.0);
  if (abs(u) > 7.0) return vec2(0.0);
  float ring = exp(-u * u) * uTreePulse.y;
  float b = u + 2.2;
  float dark = exp(-b * b * 0.35) * uTreePulse.y * uTreePulse.w;
  return vec2(ring, min(dark, 0.85));
}

// Glow of the heart crystal on nearby surfaces (the trunk shields its far side).
vec3 egTreeHeartLight(vec3 p, vec3 n) {
  if (uTreeHeart.w <= 0.001) return vec3(0.0);
  vec3 d = uTreeHeart.xyz - p;
  float d2 = dot(d, d);
  if (d2 > 19600.0) return vec3(0.0);
  float att = uTreeHeart.w / (1.0 + d2 * (1.0 / 220.0));
  att *= 1.0 - smoothstep(4900.0, 19600.0, d2);
  vec2 side = p.xz - vec2(EG_TREE_X, EG_TREE_Z);
  float sl = length(side);
  float facing = sl > 1e-3 ? dot(side / sl, EG_TREE_OPEN) : 1.0;
  att *= 0.15 + 0.85 * smoothstep(-0.35, 0.25, facing);
  float ndl = clamp(dot(n, d * inversesqrt(d2 + 1e-4)) * 0.6 + 0.4, 0.0, 1.0);
  return uTreeHeartColor * (att * ndl);
}
#endif
`
