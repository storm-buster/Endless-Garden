import { glslCommon } from '../common'
import { fireflyDefines } from '../../systems/effects/fireflyModel'
import fireflyModelSrc from './fireflyModel.glsl?raw'

/**
 * Firefly billboards: one camera-facing quad per firefly (instanced), everything
 * computed in the vertex shader from per-particle seeds + uTime (no per-frame buffer
 * uploads). Soft gaussian core + faint wide halo, additive HDR so the bloom makes them
 * glow, depth-tested against the meadow, faded by the atmosphere.
 */
export const fireflyVertexShader = /* glsl */ `
${glslCommon({ terrain: true, atmosphere: true, wind: true, lighting: false })}
${fireflyDefines()}
${fireflyModelSrc}

attribute vec4 aFfA;
attribute vec4 aFfB;
attribute vec4 aFfC;
attribute vec4 aFfD;
attribute vec4 aFfE;

uniform float uFfPixelScale;   // projection[1][1] * 0.5 * render height (px per metre at 1 m)
uniform float uFfGain;         // HDR emission gain
uniform float uFfCoreMinPx;    // smallest core radius (px) — distant ones still twinkle
uniform float uFfMaxPx;        // largest sprite radius (px)
uniform vec3 uFfColorA;        // yellow-green
uniform vec3 uFfColorB;        // warm yellow
uniform vec3 uFfColorC;        // amber
uniform vec3 uFfInvColorA;     // Inverted World: crimson
uniform vec3 uFfInvColorB;     // Inverted World: pale cold white
uniform vec3 uFfInvColorC;     // Inverted World: muted burgundy

varying vec2 vFfUv;
varying vec3 vFfColor;
varying float vFfCoreK;
varying float vFfSep;

vec3 ffColor(float key) {
  return key < FF_AMBER_KEY ? mix(uFfColorA, uFfColorB, pow(key / FF_AMBER_KEY, 1.3)) : uFfColorC;
}

vec3 ffInvColor(float key, float pale) {
  return pale > 0.5 ? uFfInvColorB : mix(uFfInvColorA, uFfInvColorC, key * key);
}

void main() {
  vec3 pos;
  float flash;
  float ib;
  float pair;
  float bright = ffEvaluate(aFfA, aFfB, aFfC, aFfD, aFfE, cameraPosition.xz, uFfClock, pos, flash, ib, pair);
  if (bright < 0.002) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0); // degenerate: culled
    vFfSep = 0.0;
    return;
  }
  // keep away from the playable character (twin: systems/character/interaction/avoid.ts)
  pos = egCharAvoid(pos, uChAvoid, 2.4, 1.3);
  vec4 mv = viewMatrix * vec4(pos, 1.0);
  float dist = max(-mv.z, 0.05);
  float pxPerM = uFfPixelScale / dist;

  float size = aFfD.y;
  float corePx = FF_CORE_RADIUS * size * (0.85 + 0.3 * flash) * pxPerM;
  float coreC = max(corePx, uFfCoreMinPx);
  // sub-pixel cores keep a minimum size but lose energy (distance attenuation)
  float dim = pow(corePx / coreC, FF_DIM_EXP);
  float haloPx = min(max(FF_HALO_RADIUS * size * pxPerM, coreC * 2.5), uFfMaxPx);
  coreC = min(coreC, haloPx * 0.5);

  float fogT = 1.0 - egAtmosphereFog(pos).a;
  float nearFade = smoothstep(0.15, 0.55, dist);
  vec3 col = ffColor(aFfD.x);
  float sepPx = 0.0;
  if (ib > 0.0) {
    col = mix(col, ffInvColor(aFfD.x, ffInvIsPale(ffInvHash(aFfE.w))), ib);
    // watching pairs: two lights side by side (the quad widens, the fragment mirrors the core)
    sepPx = pair * ib * max(FF_INV_EYE_SEP * pxPerM, FF_INV_EYE_SEP_PX * coreC);
  }
  vFfColor = col * (bright * dim * fogT * nearFade * uFfGain);
  float k = haloPx / coreC;
  vFfCoreK = 2.0 * k * k;
  float s = sepPx / haloPx;
  vFfSep = s;
  vFfUv = vec2(position.x * (1.0 + s), position.y);

  mv.xy += position.xy * (vec2(haloPx + sepPx, haloPx) / pxPerM);
  gl_Position = projectionMatrix * mv;
}
`

export const fireflyFragmentShader = /* glsl */ `
${fireflyDefines()}
varying vec2 vFfUv;
varying vec3 vFfColor;
varying float vFfCoreK;
varying float vFfSep;

void main() {
  // mirrored about the centre: a single light when vFfSep == 0, two side by side otherwise
  vec2 uv = vec2(abs(vFfUv.x) - vFfSep, vFfUv.y);
  float r2 = dot(uv, uv);
  float core = exp(-r2 * vFfCoreK);
  // glow concentrated toward the lantern with a faint wide skirt
  float halo = (0.62 * exp(-r2 * 10.0) + 0.38 * exp(-r2 * 2.6)) * max(1.0 - r2, 0.0);
  gl_FragColor = vec4(vFfColor * (core + FF_HALO_AMP * halo), 1.0);
}
`
