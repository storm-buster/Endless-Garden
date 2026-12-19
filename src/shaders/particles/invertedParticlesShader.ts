import { glslCommon } from '../common'

/**
 * Inverted World atmospheric particles (see components/effects/InvertedParticles.tsx).
 *
 * MOTES — one point sprite per particle, one draw call for four kinds (sorted by kind):
 *   0 ash     grey flakes tumbling and rising, as if gravity were wrong
 *   1 spore   soft dark motes, slow
 *   2 ember   rare, rising, crimson-orange, gently flickering (additive, bloom-safe)
 *   3 dust    tiny motes sparkling silver in the moonlight (additive)
 * WISPS — large, very transparent cylindrical billboards of smoke drifting between the
 * flowers, faded analytically against the terrain plane (no hard intersections).
 *
 * Both are stateless: every particle lives in a camera-following wrapped volume, its
 * motion is a function of its seeds and the particle clock (uInvClock / uInvDrift are
 * integrated on the CPU and stop while the world holds still). A particle exists where
 * the Inverted World is (egWorldBlendAt at the particle) and, for an emergence-key
 * minority, during the fracture stage. Output is premultiplied: rgb = colour × alpha
 * (+ emission), a = alpha, blended ONE / ONE_MINUS_SRC_ALPHA (alpha 0 = additive).
 */
const commonVertex = glslCommon({ terrain: true, atmosphere: true, wind: true, lighting: false })
const commonFragment = glslCommon({ terrain: false, atmosphere: false, wind: false, lighting: false })

const SHARED_PARS = /* glsl */ `
uniform float uInvClock;      // particle clock (s): frozen while the world holds still
uniform vec2 uInvDrift;       // wind advection (m) accumulated while not still
uniform float uInvMotion;     // 1 - stillness: scales the live wind displacement
uniform float uInvPixelScale; // px per metre at 1 m
uniform float uInvMaxPx;      // largest point sprite (px)

// cold silver light of the scene + the crimson moon (capped: the particles never glare by day)
vec3 egInvLight(vec3 pos, out float moonFwd) {
  vec3 v = normalize(pos - cameraPosition);
  moonFwd = pow(max(dot(v, uBloodMoonDir), 0.0), 5.0);
  vec3 l = uAmbientSky * 0.9 + uAmbientGround * 0.3 + uKeyLightColor * 0.2 + uBloodMoonLight * 0.45;
  return min(l, vec3(0.5));
}
`

export const moteVertexShader = /* glsl */ `
${commonVertex}
${SHARED_PARS}
attribute vec4 aMoteA;   // tile u, tile v, height phase, size (m)
attribute vec4 aMoteB;   // rise speed (m/s), wander rate (rad/s), seed, kind
attribute vec4 aMoteC;   // tile size (m), layer base (m above ground), layer height (m), emergence key
varying vec4 vMoteColor; // premultiplied colour, alpha (0 = additive)
varying vec4 vMoteShape; // kind, flake angle, flake squash, edge seed

void main() {
  float kind = aMoteB.w;
  float seed = aMoteB.z;
  float t = uInvClock;
  float tile = aMoteC.x;
  vec2 base = aMoteA.xy * tile + uInvDrift * (0.3 + 0.35 * fract(seed * 3.7));
  vec2 rel = mod(base - cameraPosition.xz + 0.5 * tile, tile) - 0.5 * tile;
  vec2 xz = cameraPosition.xz + rel;
  // present where the Inverted World is; a minority already floats up while reality fractures
  float amount = max(egWorldBlendAt(xz), smoothstep(aMoteC.w, aMoteC.w + 0.12, uWorldFx.x * 0.55));
  float edge = (1.0 - smoothstep(0.36, 0.5, length(rel) / tile));
  if (amount * edge < 0.003) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  // rising through a terrain-relative layer, with a slow wander and the (cold, heavy) wind
  float H = aMoteC.z;
  float y01 = fract(aMoteA.z + t * aMoteB.x / H);
  float w = aMoteB.y;
  xz += vec2(sin(t * w + seed * 6.2831), cos(t * w * 0.77 + seed * 4.1)) * (0.2 + 0.45 * fract(seed * 1.9));
  xz += egWindVector(xz, fract(seed * 5.3)) * (0.9 * uInvMotion);
  vec3 pos = vec3(xz.x, egTerrainHeight(xz) + aMoteC.y + y01 * H, xz.y);
  float fade = edge * smoothstep(0.0, 0.08, y01) * (1.0 - smoothstep(0.82, 1.0, y01)) * amount;

  vec4 mv = viewMatrix * vec4(pos, 1.0);
  float dist = max(-mv.z, 0.05);
  fade *= smoothstep(0.35, 0.9, dist);   // never drift through the lens
  float px = aMoteA.w * uInvPixelScale / dist;

  float moonFwd;
  vec3 light = egInvLight(pos, moonFwd);
  vec4 fog = egAtmosphereFog(pos);
  vec4 col;
  float spritePx;
  float ang = 0.0;
  float squash = 1.0;
  if (kind < 0.5) {
    // ash: cold grey flake, silvered / reddened when it turns toward the light
    ang = t * (0.6 + 1.4 * fract(seed * 7.7)) + seed * 6.2831;
    float tumble = cos(t * (1.1 + 1.9 * fract(seed * 2.3)) + seed * 3.1);
    squash = abs(tumble);
    float glint = pow(1.0 - squash, 6.0);
    vec3 rim = min(uKeyLightColor * 0.3, vec3(0.25)) + uBloodMoonLight * 0.8;
    vec3 c = vec3(0.12, 0.115, 0.13) * light * 3.0 + rim * (0.2 * moonFwd + 0.35 * glint);
    c = mix(c, fog.rgb, fog.a);
    float a = 0.85;
    spritePx = px;
    col = vec4(c * a, a);
  } else if (kind < 1.5) {
    // spore: soft dark mote (a silhouette against the sky, a faint crimson edge)
    vec3 c = vec3(0.018, 0.012, 0.02) + uBloodMoonLight * (0.06 + 0.25 * moonFwd);
    c = mix(c, fog.rgb, fog.a);
    float a = 0.6;
    spritePx = px * 1.6;
    col = vec4(c * a, a);
  } else if (kind < 2.5) {
    // ember: hot crimson-orange core, gentle flicker, never strobing
    float fl = 0.62 + 0.24 * sin(t * (5.0 + 3.0 * fract(seed * 9.1)) + seed * 20.0) + 0.14 * sin(t * 13.7 + seed * 41.0);
    float life = sin(3.14159265 * y01);
    vec3 hot = mix(vec3(1.0, 0.11, 0.025), vec3(1.0, 0.36, 0.07), fract(seed * 4.3));
    col = vec4(hot * (2.4 * fl * life) * (1.0 - fog.a), 0.0);
    spritePx = px * 5.0;
  } else {
    // dust: tiny motes catching the moonlight (sparkle), brightest looking toward the moon
    float sp = pow(0.5 + 0.5 * sin(t * (2.0 + 3.0 * fract(seed * 6.1)) + seed * 37.0), 14.0);
    vec3 silver = vec3(0.72, 0.76, 0.86) * min(0.08 + dot(uKeyLightColor, vec3(0.3333)) * 0.6 + length(uBloodMoonLight) * 0.4, 0.45);
    vec3 c = silver * (0.06 + 0.9 * moonFwd + 1.3 * sp) + uBloodMoonLight * 0.3 * moonFwd;
    col = vec4(c * (1.0 - fog.a), 0.0);
    spritePx = px * 2.0;
  }
  // sub-pixel sprites keep a minimum size but lose energy (no shimmer)
  float minPx = kind > 1.5 ? 1.6 : 1.8;
  float sizePx = max(spritePx, minPx);
  float energy = min(1.0, (spritePx * spritePx) / (sizePx * sizePx));
  sizePx = min(sizePx, uInvMaxPx);
  vMoteColor = col * (fade * energy);
  vMoteShape = vec4(kind, ang, squash, fract(seed * 13.7) * 6.2831);
  gl_PointSize = sizePx;
  gl_Position = projectionMatrix * mv;
}
`

export const moteFragmentShader = /* glsl */ `
varying vec4 vMoteColor;
varying vec4 vMoteShape;

void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float kind = vMoteShape.x;
  float m;
  if (kind < 0.5) {
    // tumbling, irregular flake: rotated, squashed edge-on, ragged outline
    float c = cos(vMoteShape.y);
    float s = sin(vMoteShape.y);
    p = mat2(c, -s, s, c) * p;
    p.y /= max(vMoteShape.z, 0.14);
    float r = length(p);
    float a = atan(p.y, p.x);
    float e = 0.66 + 0.16 * sin(a * 3.0 + vMoteShape.w) + 0.1 * sin(a * 5.0 + vMoteShape.w * 2.0);
    m = 1.0 - smoothstep(e - 0.22, e, r);
  } else {
    float r2 = dot(p, p);
    if (kind < 1.5) m = exp(-r2 * 3.2) * max(1.0 - r2, 0.0);
    else if (kind < 2.5) m = (exp(-r2 * 22.0) + 0.22 * exp(-r2 * 4.5)) * max(1.0 - r2, 0.0);
    else m = exp(-r2 * 5.0) * max(1.0 - r2, 0.0);
  }
  if (m < 0.003) discard;
  gl_FragColor = vMoteColor * m;
}
`

export const wispVertexShader = /* glsl */ `
${commonVertex}
${SHARED_PARS}
attribute vec4 aWispA;   // tile u, tile v, seed, width (m)
attribute vec4 aWispB;   // height above ground (m), drift factor, opacity, aspect (width / height)
uniform float uWispTile;
varying vec2 vWispUv;
varying vec4 vWispColor;  // premultiplied
varying vec3 vWispWorld;
varying vec4 vWispGround; // terrain height at the centre, slope x, slope z, seed
varying vec2 vWispCentre;

void main() {
  float seed = aWispA.z;
  float t = uInvClock;
  float tile = uWispTile;
  vec2 base = aWispA.xy * tile + uInvDrift * aWispB.y;
  vec2 rel = mod(base - cameraPosition.xz + 0.5 * tile, tile) - 0.5 * tile;
  vec2 xz = cameraPosition.xz + rel;
  float amount = egWorldBlendAt(xz) * (1.0 - smoothstep(0.34, 0.5, length(rel) / tile));
  if (amount < 0.003) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  xz += vec2(sin(t * 0.045 + seed * 6.2831), cos(t * 0.037 + seed * 3.7)) * 3.0;
  float h0 = egTerrainHeight(xz);
  float hx = egTerrainHeight(xz + vec2(1.0, 0.0)) - h0;
  float hz = egTerrainHeight(xz + vec2(0.0, 1.0)) - h0;
  vec3 centre = vec3(xz.x, h0 + aWispB.x, xz.y);

  // cylindrical billboard: always upright, facing the viewer around the vertical
  vec3 toCam = cameraPosition - centre;
  vec2 f = toCam.xz / max(length(toCam.xz), 1e-3);
  vec3 right = vec3(f.y, 0.0, -f.x);
  float width = aWispA.w * (0.9 + 0.1 * sin(t * 0.21 + seed * 9.0));
  vec3 world = centre + right * (position.x * width * 0.5) + vec3(0.0, position.y * width * 0.5 / aWispB.w, 0.0);

  float dist = length(toCam);
  float near = smoothstep(1.2, 4.5, dist);
  float moonFwd;
  vec3 light = egInvLight(centre, moonFwd);
  vec3 c = vec3(0.2, 0.19, 0.23) * light * 3.0 + uBloodMoonLight * (0.12 + 0.35 * moonFwd);
  vec4 fog = egAtmosphereFog(centre);
  c = mix(c, fog.rgb, fog.a);
  float a = aWispB.z * amount * near;
  vWispColor = vec4(c * a, a);
  vWispUv = position.xy;
  vWispWorld = world;
  vWispGround = vec4(h0, hx, hz, seed);
  vWispCentre = xz;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`

export const wispFragmentShader = /* glsl */ `
${commonFragment}
uniform float uInvClock;
varying vec2 vWispUv;
varying vec4 vWispColor;
varying vec3 vWispWorld;
varying vec4 vWispGround;
varying vec2 vWispCentre;

void main() {
  vec2 p = vWispUv;
  float r2 = dot(p, p);
  if (r2 >= 1.0) discard;
  // drifting, uneven smoke: a soft blob broken up by slowly sliding noise
  float n = egNoise(p * vec2(1.7, 2.6) + vec2(vWispGround.w * 17.0 + uInvClock * 0.05, vWispGround.w * 5.0 - uInvClock * 0.02)) * 0.6
          + egNoise(p * vec2(3.9, 5.2) + vec2(uInvClock * 0.09, vWispGround.w * 11.0)) * 0.4;
  float m = exp(-r2 * 2.4) * (1.0 - r2) * smoothstep(-0.35, 0.65, n);
  // soft contact with the ground: fade toward the terrain plane under the wisp
  float ground = vWispGround.x + vWispGround.y * (vWispWorld.x - vWispCentre.x) + vWispGround.z * (vWispWorld.z - vWispCentre.y);
  m *= smoothstep(0.0, 0.55, vWispWorld.y - ground);
  if (m < 0.002) discard;
  gl_FragColor = vWispColor * m;
}
`
