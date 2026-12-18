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

varying vec2 vFfUv;
varying vec3 vFfColor;
varying float vFfCoreK;

vec3 ffColor(float key) {
  return key < FF_AMBER_KEY ? mix(uFfColorA, uFfColorB, pow(key / FF_AMBER_KEY, 1.3)) : uFfColorC;
}

void main() {
  float fade;
  vec2 home = ffHome(aFfA, cameraPosition.xz, fade);
  vec2 cl = ffCluster(home, aFfE.x);
  float flash;
  float bright = ffBrightness(aFfC, aFfD, aFfE, aFfB.z, home, cl.x * fade, cl.y, uFireflyActivity, uTime, flash);
  if (bright < 0.002) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0); // degenerate: culled
    return;
  }
  vec3 pos = ffPosition(aFfA, aFfB, aFfE, home, flash, uFireflyActivity, uTime);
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
  vFfColor = ffColor(aFfD.x) * (bright * dim * fogT * nearFade * uFfGain);
  float k = haloPx / coreC;
  vFfCoreK = 2.0 * k * k;
  vFfUv = position.xy;

  mv.xy += position.xy * (haloPx / pxPerM);
  gl_Position = projectionMatrix * mv;
}
`

export const fireflyFragmentShader = /* glsl */ `
${fireflyDefines()}
varying vec2 vFfUv;
varying vec3 vFfColor;
varying float vFfCoreK;

void main() {
  float r2 = dot(vFfUv, vFfUv);
  float core = exp(-r2 * vFfCoreK);
  // glow concentrated toward the lantern with a faint wide skirt
  float halo = (0.62 * exp(-r2 * 10.0) + 0.38 * exp(-r2 * 2.6)) * max(1.0 - r2, 0.0);
  gl_FragColor = vec4(vFfColor * (core + FF_HALO_AMP * halo), 1.0);
}
`
