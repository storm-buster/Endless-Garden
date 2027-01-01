import { glslCommon } from '../../shaders/common'

/**
 * Chapel shaders. Corruption (uCpState.x) follows the character's corruption timeline:
 *   0.00-0.20 silence (flames still, gold weakens)    0.20-0.45 stone darkens, gold tarnishes
 *   0.45-0.70 cracks, broken glass, damage, crimson    0.70-1.00 the Forsaken Chapel settles
 * All values finite (guarded divisions, clamped emission).
 */

// ---- stone / wood / metal: one garden 'standard' material for the whole building --------
export const STONE_VERTEX_PARS = /* glsl */ `
attribute vec4 aCp;   // x = kind, y = visibility (0 always, 1 intact-only, 2 Forsaken-only), z = seed, w = spare
varying vec4 vCpA;
varying vec3 vCpN;
`

export const STONE_VERTEX_OBJECT = /* glsl */ `
  vCpA = aCp;
  vCpN = normal;
  {
    float cpOn = step(0.55 + 0.15 * fract(aCp.z * 7.31), uCpState.x);
    float cpHide = aCp.y > 1.5 ? 1.0 - cpOn : (aCp.y > 0.5 ? cpOn : 0.0);
    transformed = mix(transformed, vec3(0.0, -60.0, 0.0), cpHide);
  }
`

export const STONE_FRAGMENT_PARS = /* glsl */ `
varying vec4 vCpA;
float cpMetal = 0.0;
float cpRough = 0.8;
varying vec3 vCpN;
float cpHgt = 0.0;
// limestone masonry on a surface (q = along the wall, height; metres): staggered courses of
// slightly irregular blocks. x = mortar 0..1, y = block tone, z = block hash
vec3 cpMasonry(vec2 q) {
  float H = 0.42;
  float row = floor(q.y / H);
  float rh = egHash2D(vec2(row, 7.0));
  float W = 0.78 + 0.3 * rh;
  float x = q.x / W + row * 0.5 + rh * 0.37;
  float col = floor(x);
  vec2 f = vec2(fract(x) * W, fract(q.y / H) * H);
  float e = min(min(f.x, W - f.x), min(f.y, H - f.y));
  return vec3(1.0 - smoothstep(0.006, 0.02, e), egHash2D(vec2(col, row) + 3.1), egHash2D(vec2(col * 1.7, row * 2.3)));
}
// overlapping slate rows: x = seam 0..1, y = tile tone, z = height within the tile row
vec3 cpSlate(vec2 q) {
  float row = floor(q.y / 0.26);
  float x = q.x / 0.34 + row * 0.5;
  float fx = fract(x);
  float fy = fract(q.y / 0.26);
  float seam = max(1.0 - smoothstep(0.0, 0.06, fy), 1.0 - smoothstep(0.0, 0.05, min(fx, 1.0 - fx)));
  return vec3(seam, egHash2D(vec2(floor(x), row) + 11.0), fy);
}
// surface-gradient bump from a procedural height (view space, NaN-safe)
vec3 cpBump(vec3 n, vec3 pos, float h) {
  vec3 dpx = dFdx(pos);
  vec3 dpy = dFdy(pos);
  float hx = dFdx(h);
  float hy = dFdy(h);
  vec3 r1 = cross(dpy, n);
  vec3 r2 = cross(n, dpx);
  float det = dot(dpx, r1);
  vec3 g = sign(det) * (hx * r1 + hy * r2);
  vec3 o = abs(det) * n - g;
  float l2 = dot(o, o);
  return (l2 > 1e-24 && abs(det) > 1e-14) ? o * inversesqrt(l2) : n;
}
`

export const STONE_FRAGMENT_COLOR = /* glsl */ `
  {
    float k = vCpA.x;
    vec2 l = egCpLocal(vEgWorldPos.xz);
    float y = vEgWorldPos.y - EG_CP_FLOOR;
    float p = uCpState.x;
    float c2 = smoothstep(0.2, 0.45, p);
    float c3 = smoothstep(0.45, 0.7, p);
    float n1 = egNoise(vEgWorldPos.xz * 0.35 + vEgWorldPos.y * 0.21 + vCpA.z * 9.0);
    float n2 = egNoise(vec2(l.x * 1.7 + vEgWorldPos.y * 0.6, l.y * 1.7 - vEgWorldPos.y * 0.9) + 3.0);
    vec3 life = vec3(0.8);
    vec3 death = vec3(0.05);
    float em = 0.0;
    vec3 cn = vCpN / max(length(vCpN), 1e-4);
    vec2 sq = abs(cn.y) > 0.75 ? l : (abs(cn.x) > abs(cn.z) ? vec2(l.y, y) : vec2(l.x, y));
    // fine detail (mortar, grout, seams and their bump) fades with distance AND with the pixel
    // footprint: sub-pixel mortar lines fed to the derivative bump flipped normals pixel to pixel
    // (black/white diagonal speckle that crawled with every camera move)
    float cpAA = 1.0 - smoothstep(0.006, 0.025, length(fwidth(vEgWorldPos)));
    float detail = (1.0 - smoothstep(35.0, 110.0, distance(cameraPosition, vEgWorldPos))) * cpAA;
    if (k < 0.5 || (k > 1.5 && k < 2.5 && cn.y < -0.3)) {
      // aged ivory limestone masonry (walls, tower, pillars, the vault seen from below)
      vec2 mq = k > 1.5 ? vec2(l.x, abs(l.y) + y) : sq;
      vec3 ms = cpMasonry(mq);
      float grain = egNoise(mq * 9.0 + vCpA.z) * 0.5 + egNoise(mq * 23.0) * 0.5;
      vec3 stone = mix(vec3(0.8, 0.76, 0.67), vec3(0.88, 0.85, 0.78), ms.y);
      stone = mix(stone, vec3(0.72, 0.69, 0.64), step(0.82, ms.z) * 0.6);
      stone *= 0.94 + 0.06 * grain;
      float weather = smoothstep(-0.2, 0.9, egNoise(mq * vec2(0.15, 0.06) + 2.0));
      float streak = smoothstep(0.35, 0.9, egNoise(vec2(mq.x * 3.5, mq.y * 0.25) + 9.0)) * (1.0 - smoothstep(4.0, 16.0, y));
      stone *= 1.0 - 0.08 * weather - 0.07 * streak;
      // painterly light: warm ivory on upward faces, cooler blue-grey on shaded ones
      stone *= mix(vec3(0.93, 0.96, 1.03), vec3(1.03, 1.0, 0.95), 0.5 + 0.5 * cn.y);
      life = mix(stone, stone * 0.72, ms.x * detail);
      life = mix(life, vec3(0.32, 0.42, 0.25), (1.0 - smoothstep(0.0, 1.6, y)) * smoothstep(0.1, 0.7, n2) * 0.6);
      death = mix(vec3(0.05, 0.048, 0.05), vec3(0.11, 0.1, 0.105), ms.y) * (1.0 - 0.45 * ms.x * detail);
      cpHgt = (grain * 0.0012 - ms.x * 0.006) * detail;
      cpRough = 0.84 + 0.08 * ms.y;
      if (k > 1.5 && egNoise(vEgWorldPos.xz * 0.09 + vec2(5.1, 2.7)) > mix(2.0, 0.42, c3)) discard;
    } else if (k < 1.5) {
      // gold trim → tarnished silver
      life = vec3(1.0, 0.76, 0.36);
      death = vec3(0.2, 0.2, 0.22);
      cpMetal = mix(1.0, 0.7, c2);
      cpRough = mix(0.32, 0.6, c2);
    } else if (k < 2.5) {
      // blue-grey slate: overlapping staggered rows; holes open in the Forsaken Chapel
      vec3 sl = cpSlate(vec2(l.x + l.y * 0.3, y * 1.27));
      vec3 slate = mix(vec3(0.16, 0.18, 0.24), vec3(0.26, 0.25, 0.33), sl.y) * mix(0.72, 1.0, sl.z);
      slate *= 1.0 + 0.18 * (1.0 - smoothstep(0.0, 0.12, sl.z));
      life = mix(slate, slate * 0.55, sl.x * detail);
      death = vec3(0.035, 0.03, 0.04) * mix(0.7, 1.0, sl.z);
      if (egNoise(vEgWorldPos.xz * 0.09 + vec2(5.1, 2.7)) > mix(2.0, 0.42, c3)) discard;
      cpHgt = (sl.z * 0.01 - sl.x * 0.006) * detail;
      cpRough = 0.6 + 0.2 * sl.y;
    } else if (k < 3.5) {
      // patterned marble floor / cracked dark marble, the hidden symbol before the altar
      vec2 tl = floor(l / 1.5);
      float chk = mod(tl.x + tl.y, 2.0);
      vec2 tf = fract(l / 1.5) - 0.5;
      float inlay = 1.0 - smoothstep(0.08, 0.12, abs(abs(tf.x) + abs(tf.y) - 0.35));
      life = mix(mix(vec3(0.86, 0.84, 0.8), vec3(0.42, 0.4, 0.46), chk), vec3(0.85, 0.66, 0.3), inlay * 0.7);
      // veins, per-tile variation, fine grout lines
      float vein = 1.0 - smoothstep(0.0, 0.05, abs(egNoise(l * 0.55 + egNoise(l * 0.21) * 1.6)));
      float grout = smoothstep(0.472, 0.494, max(abs(tf.x), abs(tf.y)));
      life *= 0.93 + 0.1 * egHash2D(tl + 5.0);
      life = mix(life, vec3(0.5, 0.48, 0.5), vein * 0.3);
      life = mix(life, vec3(0.33, 0.31, 0.3), grout * detail);
      life *= mix(0.72, 1.0, smoothstep(0.0, 0.7, 8.8 - abs(l.y)));
      cpHgt = -grout * 0.003 * detail;
      death = mix(vec3(0.03, 0.03, 0.035), vec3(0.09, 0.08, 0.09), chk);
      cpRough = 0.35;
      vec2 eq = l - vec2(12.4, 0.0);
      float er = length(eq);
      float ring = (1.0 - smoothstep(0.05, 0.12, abs(er - 2.0))) + (1.0 - smoothstep(0.04, 0.09, abs(er - 1.3)));
      float rays = (1.0 - smoothstep(0.1, 0.25, abs(sin(atan(eq.y, eq.x + 1e-5) * 6.0)) * er)) * step(er, 2.0);
      em = uCpState.w * (ring + rays * 0.6) * 2.0;
    } else if (k < 4.5) {
      // deep blue ceremonial carpet with gold borders / torn burgundy
      life = mix(vec3(0.07, 0.1, 0.32) * (0.85 + 0.15 * n1), vec3(0.8, 0.6, 0.25), step(1.05, abs(l.y)));
      death = vec3(0.12, 0.03, 0.04) * (0.7 + 0.3 * n1);
      if (egNoise(l * vec2(0.8, 2.0) + 7.0) > mix(2.0, 0.35, c3)) discard;
      cpRough = 0.95;
    } else if (k < 5.5) {
      // polished wood grain (vertical on the doors, along the benches), slatted seats / burned wood
      vec2 gq = y > 1.3 ? vec2(l.y * 12.0, y * 0.4) : (abs(cn.y) > 0.6 ? vec2(l.x * 12.0, l.y * 0.4) : vec2(y * 12.0, l.y * 0.4));
      float grain = egNoise(gq + vCpA.z * 13.0) * 0.6 + egNoise(gq * vec2(3.1, 1.3)) * 0.4;
      float ring = smoothstep(0.2, 0.9, abs(fract(grain * 2.5) - 0.5) * 2.0);
      vec3 wood = mix(vec3(0.13, 0.07, 0.035), vec3(0.24, 0.13, 0.065), ring) * (0.85 + 0.3 * egHash2D(vec2(vCpA.z * 91.0, 1.0)));
      float slat = (abs(cn.y) > 0.6 && y < 1.3) ? smoothstep(0.058, 0.066, abs(fract(l.x / 0.14) - 0.5) * 0.14) : 0.0;
      life = mix(wood, wood * 0.4, slat);
      death = mix(vec3(0.025, 0.02, 0.018), vec3(0.07, 0.045, 0.03), ring);
      cpHgt = (grain * 0.002 - slat * 0.004) * detail;
      cpRough = mix(0.5, 0.82, c2) + 0.08 * ring;
    } else if (k < 6.5) {
      // black lacquer (the grand piano)
      life = vec3(0.012, 0.012, 0.014);
      death = vec3(0.03, 0.025, 0.025);
      cpRough = mix(0.12, 0.55, c2);
    } else if (k < 7.5) {
      // ivory keys, candle wax
      life = vec3(0.9, 0.87, 0.8);
      death = vec3(0.45, 0.4, 0.33);
      cpRough = 0.4;
    } else if (k < 8.5) {
      // bronze bell with an aged verdigris patina / blackened bronze
      float pat = smoothstep(0.1, 0.7, egNoise(sq * 2.3 + 4.0)) * 0.5;
      life = mix(vec3(0.62, 0.4, 0.17), vec3(0.2, 0.38, 0.3), pat * 0.55);
      death = vec3(0.07, 0.05, 0.04);
      cpMetal = mix(1.0, 0.35, pat);
      cpRough = mix(0.3 + 0.35 * pat + 0.08 * egNoise(sq * 11.0), 0.7, c2);
    } else if (k < 9.5) {
      // lantern glass: warm light → unnatural crimson
      life = vec3(1.0, 0.8, 0.45);
      death = vec3(0.9, 0.08, 0.04);
      em = (0.6 + 1.6 * uNight) * max(uCpState.y, 0.0);
    } else if (k > 12.5) {
      // Bible pages: warm ivory parchment with two columns of fine print, aged in the Forsaken Chapel
      float ay = abs(l.y);
      float colm = step(0.03, ay) * step(ay, 0.29) * step(fract((ay - 0.03) / 0.13), 0.86);
      float print = colm * step(0.5, fract(l.x * 58.0)) * step(abs(l.x - 18.35), 0.15) * detail;
      life = mix(vec3(0.93, 0.88, 0.76), vec3(0.32, 0.26, 0.22), print * 0.55);
      death = mix(vec3(0.62, 0.55, 0.42), vec3(0.2, 0.16, 0.13), print * 0.55);
      cpRough = 0.9;
    } else if (k > 11.5) {
      // the sculpture of Christ: warm ivory alabaster; only gently aged in the Forsaken Chapel
      float vein = 1.0 - smoothstep(0.0, 0.06, abs(egNoise(vEgWorldPos.xy * 3.0 + vEgWorldPos.z * 2.0)));
      life = mix(vec3(0.93, 0.88, 0.8), vec3(0.86, 0.8, 0.72), vein * 0.4);
      death = life * vec3(0.62, 0.6, 0.58);
      cpRough = 0.42;
    } else if (k > 10.5) {
      // antique burgundy leather
      life = vec3(0.3, 0.05, 0.06) * (0.85 + 0.15 * n1);
      death = vec3(0.12, 0.03, 0.03);
      cpRough = 0.6;
    } else {
      // path stones: weathered grey with moss
      life = mix(vec3(0.5, 0.49, 0.46), vec3(0.3, 0.38, 0.24), smoothstep(0.2, 0.8, n2) * 0.7);
      death = vec3(0.07, 0.065, 0.07);
      cpRough = 0.9;
    }
    bool lantern = k > 8.5 && k < 9.5;
    vec3 base = mix(life, death, lantern ? c3 : c2);
    diffuseColor.rgb = base;
    totalEmissiveRadiance += (lantern ? base : mix(vec3(1.0, 0.75, 0.35), vec3(0.95, 0.05, 0.03), c3)) * min(em, 4.0);
    if (k < 0.5 || (k > 2.5 && k < 3.5) || (k > 9.5 && k < 10.5)) {
      // crimson cracks across walls, pillars and floors
      float crack = (1.0 - smoothstep(0.0, 0.05, abs(n2))) * smoothstep(-0.2, 0.4, n1);
      totalEmissiveRadiance += vec3(0.85, 0.05, 0.025) * (crack * c3 * (0.6 + 0.4 * sin(uTime * 1.3 + n1 * 6.0)));
      diffuseColor.rgb *= 1.0 - 0.6 * crack * c2;
    }
    // contact shading: darker where walls, pillars and benches meet the floor, under the eaves
    if (k < 0.5 || (k > 4.5 && k < 5.5)) diffuseColor.rgb *= mix(0.62, 1.0, smoothstep(0.0, 0.7, y));
    if (k < 0.5 && y > 15.5 && y < 18.5 && abs(l.y) > 9.9) diffuseColor.rgb *= 0.8;
  }
`

export const STONE_FRAGMENT_NORMAL = /* glsl */ `
  normal = cpBump(normal, -vViewPosition, cpHgt);
  metalnessFactor = cpMetal;
  roughnessFactor = cpRough;
`

// ---- stained glass (opaque, emissive; daylight through it, a magical glow at night) ----
const COMMON_FOG = glslCommon({ terrain: false, atmosphere: true, wind: false, lighting: false })

export const GLASS_VERTEX = /* glsl */ `
attribute vec2 aGl;   // x = type (0 side window, 1 Tree of Eternity window, 2 rose window), y = seed
varying vec2 vGlUv;
varying vec2 vGl;
varying vec3 vGlW;
void main() {
  vGlUv = uv;
  vGl = aGl;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vGlW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`

export const GLASS_FRAGMENT = /* glsl */ `
${COMMON_FOG}
varying vec2 vGlUv;
varying vec2 vGl;
varying vec3 vGlW;
void main() {
  vec2 q = vec2(vGlUv.x * 2.0 - 1.0, vGlUv.y);
  float cor = smoothstep(0.45, 0.7, uCpState.x);
  vec3 col;
  float lead;
  if (vGl.x < 0.5) {
    // lancet window: a diamond lattice of jewel tones round a star medallion
    vec2 dq = vec2(q.x * 2.2, q.y * 7.0);
    vec2 cg = vec2(dq.x + dq.y, dq.x - dq.y);
    vec2 cf = fract(cg) - 0.5;
    lead = smoothstep(0.4, 0.48, max(abs(cf.x), abs(cf.y)));
    col = egCpGlassTint(floor(cg) / vec2(3.0, 6.0), vGl.y * 17.0);
    vec2 mq = (q - vec2(0.0, 0.55)) / vec2(0.62, 0.17);
    float mr = length(mq);
    float star = step(mr, 0.6 + 0.3 * abs(cos(atan(mq.y, mq.x + 1e-5) * 4.0)));
    col = mix(col, mix(vec3(1.0, 0.78, 0.25), vec3(0.6, 0.03, 0.03), cor), star);
    lead = max(lead, 1.0 - smoothstep(0.03, 0.08, abs(mr - 1.0)));
  } else if (vGl.x < 1.5) {
    // the Great Window of Eternity: the Tree of Life / the Tree of Death
    vec2 cg = q * vec2(7.0, 12.0);
    vec2 cf = fract(cg) - 0.5;
    lead = smoothstep(0.42, 0.49, max(abs(cf.x), abs(cf.y)));
    float h = egHash2D(floor(cg) + 3.0);
    float tw1 = abs(q.x - 0.07 * sin(q.y * 18.0)) - (0.16 - 0.1 * q.y);
    float tw2 = abs(q.x + 0.07 * sin(q.y * 18.0 + 1.5)) - (0.14 - 0.09 * q.y);
    float trunk = step(min(tw1, tw2), 0.0) * step(q.y, 0.62);
    vec2 cq = (q - vec2(0.0, 0.76)) / vec2(0.92, 0.2);
    float canopy = step(dot(cq, cq), 1.0);
    float roots = step(q.y, 0.12) * step(abs(sin(q.x * 9.0 + q.y * 20.0)), 0.3);
    vec2 kq = (q - vec2(0.0, 0.17)) / vec2(0.07, 0.09);
    float crystal = step(abs(kq.x) + abs(kq.y), 1.0);
    float star = step(0.93, egHash2D(floor(q * vec2(30.0, 50.0)) + 9.0)) * step(0.62, q.y) * (1.0 - canopy);
    float lights = step(0.53, q.y) * step(q.y, 0.6) * step(0.8, egHash2D(floor(q * vec2(18.0, 40.0)) + 4.0));
    vec3 life = mix(vec3(0.05, 0.12, 0.45), vec3(0.15, 0.2, 0.6), h) + vec3(1.0, 0.9, 0.6) * star;
    life = mix(life, mix(vec3(1.0, 0.5, 0.7), vec3(0.7, 0.55, 1.0), h), canopy);
    life = mix(life, vec3(0.55, 0.32, 0.12), trunk);
    life = mix(life, vec3(1.0, 0.78, 0.3), roots);
    life += vec3(1.0, 0.85, 0.4) * lights * 1.5;
    life = mix(life, vec3(1.0, 0.95, 0.75) * 2.0, crystal);
    vec2 mq = (q - vec2(0.42, 0.86)) / vec2(0.2, 0.11);
    float moon = step(dot(mq, mq), 1.0);
    float branches = canopy * step(abs(sin(q.x * 14.0 + q.y * 9.0)), 0.12);
    vec3 death = mix(mix(vec3(0.06, 0.01, 0.06), vec3(0.12, 0.02, 0.05), h), vec3(0.8, 0.05, 0.03), moon);
    death = mix(death, vec3(0.02, 0.015, 0.02), max(trunk, branches));
    death += vec3(0.7, 0.03, 0.02) * trunk * step(abs(sin(q.y * 40.0 + q.x * 6.0)), 0.15);
    death = mix(death, vec3(0.9, 0.04, 0.03) * 1.6, crystal);
    col = mix(life, death, cor);
  } else {
    // rose window: twelve petals in three rings
    vec2 rq = vGlUv * 2.0 - 1.0;
    float r = length(rq);
    float a = atan(rq.y, rq.x + 1e-5) / 6.2831853 + 0.5;
    vec2 cell = vec2(floor(a * 12.0), floor(r * 4.0));
    lead = max(smoothstep(0.42, 0.5, abs(fract(a * 12.0) - 0.5)), smoothstep(0.42, 0.5, abs(fract(r * 4.0) - 0.5)));
    col = egCpGlassTint(cell / vec2(3.0, 6.0), 555.0 + cell.y * 13.0);
    col = mix(col, mix(vec3(1.0, 0.8, 0.3), vec3(0.6, 0.03, 0.03), cor), step(r, 0.22));
    col *= mix(1.0, 0.55, smoothstep(0.86, 1.0, r));
  }
  // fractures and missing pieces (the Forsaken Chapel)
  float fracture = (1.0 - smoothstep(0.0, 0.03, abs(egNoise(q * vec2(3.0, 5.0) + vGl.y * 7.0)))) * cor;
  float missing = step(0.55, egNoise(q * 2.3 + vGl.y * 3.1 + 11.0)) * smoothstep(0.55, 0.75, uCpState.x);
  vec3 light = uAmbientSky * 1.6 + uKeyLightColor * 0.45 + vec3(0.6 * uNight + 1.2 * uCpState.z + 0.9 * uCpState.w);
  vec3 e = col * light * (1.0 - max(lead, fracture));
  e = mix(e, vec3(0.004), missing);
  vec4 fog = egAtmosphereFog(vGlW);
  e = mix(e, fog.rgb, fog.a);
  gl_FragColor = vec4(min(e, vec3(8.0)), 1.0);
}
`

// ---- candle flames (points): warm and flickering → crimson; still in the silence ----------
export const FLAME_VERTEX = /* glsl */ `
attribute vec3 aFl;   // x = seed, y = size (m), z = 1 for the eternal candle (always warm and lit)
uniform float uFlPixel;
varying vec4 vFl;
void main() {
  float p = uCpState.x;
  bool eternal = aFl.z > 0.5;
  float still = eternal ? 0.0 : max(smoothstep(0.02, 0.18, p) * (1.0 - smoothstep(0.5, 0.7, p)), uCpState.w);
  float s = aFl.x * 40.0;
  float fl = (sin(uTime * 13.0 + s) * 0.5 + sin(uTime * 7.3 + s * 1.7) * 0.3 + sin(uTime * 23.0 + s * 0.6) * 0.2) * (1.0 - still);
  vec3 pos = position + vec3(0.0, 0.02 * fl, 0.0);
  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  float dist = max(-mv.z, 0.05);
  float level = eternal ? 1.0 : max(uCpState.y, 0.0);
  float size = aFl.y * (1.0 + 0.12 * fl);
  float px = size * uFlPixel / dist;
  float sizePx = max(px, 1.5);
  float energy = min(1.0, (px * px) / (sizePx * sizePx));
  vec3 col = eternal ? vec3(1.0, 0.7, 0.3) : mix(vec3(1.0, 0.62, 0.22), vec3(1.0, 0.07, 0.03), smoothstep(0.45, 0.65, p));
  vFl = vec4(col * level * (1.0 + 0.25 * fl) * energy, fl);
  gl_PointSize = min(sizePx, 64.0);
  gl_Position = projectionMatrix * mv;
}
`

export const FLAME_FRAGMENT = /* glsl */ `
varying vec4 vFl;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  q.y = -q.y;
  // teardrop flame with a soft halo
  vec2 f = vec2(q.x * (1.5 + 0.6 * q.y), q.y + 0.25);
  float flame = 1.0 - smoothstep(0.25, 0.42, length(f * vec2(1.0, 0.55)));
  float halo = exp(-dot(q, q) * 3.5) * 0.3;
  float m = flame * 1.6 + halo;
  if (m < 0.004) discard;
  gl_FragColor = vec4(min(vFl.rgb * m, vec3(6.0)), 0.0);
}
`
