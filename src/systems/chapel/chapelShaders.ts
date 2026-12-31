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
`

export const STONE_VERTEX_OBJECT = /* glsl */ `
  vCpA = aCp;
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
    if (k < 0.5) {
      // ivory marble, weathered, moss low down / blackened ancient stone
      life = mix(vec3(0.78, 0.74, 0.66), vec3(0.9, 0.88, 0.82), smoothstep(-0.5, 0.6, n1));
      life = mix(life, vec3(0.32, 0.42, 0.25), (1.0 - smoothstep(0.0, 1.6, y)) * smoothstep(0.1, 0.7, n2) * 0.6);
      death = mix(vec3(0.05, 0.048, 0.05), vec3(0.11, 0.1, 0.105), smoothstep(-0.5, 0.6, n1));
      cpRough = 0.75;
    } else if (k < 1.5) {
      // gold trim → tarnished silver
      life = vec3(1.0, 0.76, 0.36);
      death = vec3(0.2, 0.2, 0.22);
      cpMetal = mix(1.0, 0.7, c2);
      cpRough = mix(0.32, 0.6, c2);
    } else if (k < 2.5) {
      // lavender slate roof and the vault; holes open in the Forsaken Chapel
      life = mix(vec3(0.42, 0.38, 0.5), vec3(0.6, 0.55, 0.66), smoothstep(-0.4, 0.6, n1));
      death = vec3(0.035, 0.03, 0.04);
      if (egNoise(vEgWorldPos.xz * 0.09 + vec2(5.1, 2.7)) > mix(2.0, 0.42, c3)) discard;
      cpRough = 0.6;
    } else if (k < 3.5) {
      // patterned marble floor / cracked dark marble, the hidden symbol before the altar
      vec2 tl = floor(l / 1.5);
      float chk = mod(tl.x + tl.y, 2.0);
      vec2 tf = fract(l / 1.5) - 0.5;
      float inlay = 1.0 - smoothstep(0.08, 0.12, abs(abs(tf.x) + abs(tf.y) - 0.35));
      life = mix(mix(vec3(0.86, 0.84, 0.8), vec3(0.42, 0.4, 0.46), chk), vec3(0.85, 0.66, 0.3), inlay * 0.7);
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
      // dark polished wood / aged, cracked wood
      float grain = egNoise(vec2(vEgWorldPos.y * 0.6, (l.x + l.y) * 7.0));
      life = vec3(0.16, 0.085, 0.045) * (0.8 + 0.3 * grain);
      death = vec3(0.04, 0.03, 0.028) * (0.8 + 0.3 * grain);
      cpRough = mix(0.45, 0.8, c2);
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
      // bronze bell / blackened bronze
      life = vec3(0.6, 0.38, 0.16);
      death = vec3(0.07, 0.05, 0.04);
      cpMetal = 1.0;
      cpRough = mix(0.35, 0.7, c2);
    } else if (k < 9.5) {
      // lantern glass: warm light → unnatural crimson
      life = vec3(1.0, 0.8, 0.45);
      death = vec3(0.9, 0.08, 0.04);
      em = (0.6 + 1.6 * uNight) * max(uCpState.y, 0.0);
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
    if (k < 0.5 || (k > 2.5 && k < 3.5) || k > 9.5) {
      // crimson cracks across walls, pillars and floors
      float crack = (1.0 - smoothstep(0.0, 0.05, abs(n2))) * smoothstep(-0.2, 0.4, n1);
      totalEmissiveRadiance += vec3(0.85, 0.05, 0.025) * (crack * c3 * (0.6 + 0.4 * sin(uTime * 1.3 + n1 * 6.0)));
      diffuseColor.rgb *= 1.0 - 0.6 * crack * c2;
    }
  }
`

export const STONE_FRAGMENT_NORMAL = /* glsl */ `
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
  }
  // fractures and missing pieces (the Forsaken Chapel)
  float fracture = (1.0 - smoothstep(0.0, 0.03, abs(egNoise(q * vec2(3.0, 5.0) + vGl.y * 7.0)))) * cor;
  float missing = step(0.55, egNoise(q * 2.3 + vGl.y * 3.1 + 11.0)) * smoothstep(0.55, 0.75, uCpState.x);
  vec3 light = uAmbientSky * 1.6 + uKeyLightColor * 0.45 + vec3(0.35 * uNight + 1.2 * uCpState.z + 0.9 * uCpState.w);
  vec3 e = col * light * (1.0 - max(lead, fracture));
  e = mix(e, vec3(0.004), missing);
  vec4 fog = egAtmosphereFog(vGlW);
  e = mix(e, fog.rgb, fog.a);
  gl_FragColor = vec4(min(e, vec3(8.0)), 1.0);
}
`

// ---- candle flames (points): warm and flickering → crimson; still in the silence ----------
export const FLAME_VERTEX = /* glsl */ `
attribute vec2 aFl;   // x = seed, y = size (m)
uniform float uFlPixel;
varying vec4 vFl;
void main() {
  float p = uCpState.x;
  float still = max(smoothstep(0.02, 0.18, p) * (1.0 - smoothstep(0.5, 0.7, p)), uCpState.w);
  float s = aFl.x * 40.0;
  float fl = (sin(uTime * 13.0 + s) * 0.5 + sin(uTime * 7.3 + s * 1.7) * 0.3 + sin(uTime * 23.0 + s * 0.6) * 0.2) * (1.0 - still);
  vec3 pos = position + vec3(0.0, 0.02 * fl, 0.0);
  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  float dist = max(-mv.z, 0.05);
  float level = max(uCpState.y, 0.0);
  float size = aFl.y * (1.0 + 0.12 * fl);
  float px = size * uFlPixel / dist;
  float sizePx = max(px, 1.5);
  float energy = min(1.0, (px * px) / (sizePx * sizePx));
  vec3 col = mix(vec3(1.0, 0.62, 0.22), vec3(1.0, 0.07, 0.03), smoothstep(0.45, 0.65, p));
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
