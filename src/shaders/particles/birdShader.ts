import { glslCommon } from '../common'
import { MAX_FLOCKS } from '../../systems/effects/birdFlocks'

/**
 * Distant birds: dark silhouettes with flapping wings, animated entirely in the vertex
 * shader. Per flock (uniforms, see systems/effects/birdFlocks.ts): a gently meandering
 * straight-ish path. Per bird (instance seed): its place in the flock (loose group or
 * ragged V), a slow wander, its own wing-beat rhythm with glides. Birds are scaled up
 * with distance so they stay readable (≥ ~13 px wingspan) and fade into the haze.
 */
const common = glslCommon({ terrain: false, atmosphere: true, wind: false, lighting: false })

export const birdVertexShader = /* glsl */ `
${common}
#define EG_MAX_FLOCKS ${MAX_FLOCKS}
attribute vec4 aBird;   // flock index, bird index, seed, size jitter
attribute vec3 aWing;   // side (-1 left, 0 body, 1 right), span fraction, unused
uniform vec4 uFlockA[EG_MAX_FLOCKS];   // start x, start z, start time, duration
uniform vec4 uFlockB[EG_MAX_FLOCKS];   // velocity x, velocity z, altitude (world y), count
uniform vec4 uFlockC[EG_MAX_FLOCKS];   // type (0 loose, 1 V), seed, spacing, wingspan
uniform float uBirdVisibility;
uniform float uBirdScatter;             // 0..1 Inverted World stage 1: the flocks burst apart and flee
uniform float uBirdPixelScale;          // px per metre at 1 m
varying vec3 vBirdNormal;
varying vec3 vBirdWorld;

void main() {
  int f = int(aBird.x + 0.5);
  vec4 A = uFlockA[f];
  vec4 B = uFlockB[f];
  vec4 C = uFlockC[f];
  float age = uTime - A.z;
  float life = age / A.w;
  if (life <= 0.0 || life >= 1.0 || aBird.y >= B.w || uBirdVisibility <= 0.001) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  float seed = aBird.z;
  bool isV = C.x > 0.5;

  // flock path: straight with a slow meander
  vec2 v = B.xy;
  float speed = length(v);
  vec2 fwd2 = v / max(speed, 1e-3);
  vec2 side2 = vec2(-fwd2.y, fwd2.x);
  float mw = 0.045 + 0.02 * fract(C.y * 0.37);
  vec2 centre = A.xy + v * age + side2 * (28.0 * sin(age * mw + C.y));
  vec2 vel = v + side2 * (28.0 * mw * cos(age * mw + C.y));
  fwd2 = normalize(vel);
  vec3 F = vec3(fwd2.x, 0.0, fwd2.y);
  vec3 U = vec3(0.0, 1.0, 0.0);
  vec3 R = vec3(-F.z, 0.0, F.x);

  // place in the flock
  float k = aBird.y;
  float t = uTime;
  vec3 off;
  vec3 wander = vec3(
    egNoise(vec2(t * 0.11 + seed * 7.1, seed)),
    egNoise(vec2(t * 0.09 + seed * 3.3, seed + 4.7)),
    egNoise(vec2(t * 0.1 + seed * 5.9, seed + 9.2))
  );
  if (isV) {
    float rank = floor((k + 1.0) * 0.5);
    float s = mod(k, 2.0) < 0.5 ? -1.0 : 1.0;
    off = vec3(s * rank * 0.95, -0.12 * rank, -rank * 0.7) + wander * vec3(0.35, 0.25, 0.3);
  } else {
    float h1 = fract(sin(seed * 12.9898) * 43758.5453);
    float h2 = fract(sin(seed * 78.233) * 24634.6345);
    float h3 = fract(sin(seed * 39.425) * 12345.6789);
    float spread = 0.8 + 0.25 * sqrt(B.w);
    off = vec3(h1 * 2.0 - 1.0, (h2 - 0.5) * 0.55, h3 * 2.0 - 1.0) * vec3(1.4, 1.0, 1.1) * spread + wander * vec3(1.0, 0.45, 0.9);
  }
  off *= C.z;
  vec3 base = vec3(centre.x, B.z, centre.y) + R * off.x + U * (off.y + 1.2 * sin(t * 0.37 + seed * 4.0)) + F * off.z;

  // Inverted World, stage 1 (hush): the flock bursts apart, every bird fleeing outward,
  // upward and ahead, wings beating hard (uBirdScatter = 0 in the garden: no change)
  float sc = uBirdScatter;
  if (sc > 0.0) {
    float hs1 = fract(sin(seed * 91.7) * 4375.85);
    float hs2 = fract(sin(seed * 27.3) * 2631.7);
    vec3 dirOut = normalize(R * (off.x + hs1 - 0.5) + U * (abs(off.y) + 0.5 + hs2) + F * (off.z + hs2 - 0.5) + vec3(0.0, 0.3, 0.0));
    base += (dirOut * (40.0 + 45.0 * hs1) + F * 30.0 + U * 18.0) * (sc * sc);
  }

  // wing beat: V birds beat slowly and glide often; small birds beat fast in bursts
  float freq = isV ? 2.6 + 0.6 * fract(seed * 0.73) : 5.2 + 1.6 * fract(seed * 0.73);
  float burst = isV ? smoothstep(-0.35, 0.35, sin(t * 0.45 + seed * 3.0)) : smoothstep(-0.7, 0.1, sin(t * 1.3 + seed * 5.0));
  float amp = mix(mix(0.12, 1.0, burst), 1.0, sc);
  float theta = amp * 0.62 * sin(t * freq * 6.2831853 + seed * 6.2831853) + (1.0 - amp) * 0.08;

  // size: real wingspan, scaled up with distance to stay readable
  float dist = distance(cameraPosition, base);
  float span = C.w * (0.85 + 0.3 * aBird.w);
  float minSpan = 13.0 * dist / max(uBirdPixelScale, 1.0);
  float vis = smoothstep(0.0, 0.05, life) * (1.0 - smoothstep(0.95, 1.0, life)) * uBirdVisibility;
  float size = max(span, minSpan) * vis;

  vec3 p = position;
  vec3 n = vec3(0.0, 1.0, 0.0);
  if (abs(aWing.x) > 0.5) {
    float sx = abs(p.x) - 0.04;
    float ang = theta * (1.0 + 0.55 * aWing.y);
    p.x = aWing.x * (0.04 + sx * cos(ang));
    p.y += sx * sin(ang);
    n = vec3(-aWing.x * sin(ang), cos(ang), 0.0);
  }
  vec3 world = base + (R * p.x + U * p.y + F * p.z) * size;
  vBirdWorld = world;
  vBirdNormal = R * n.x + U * n.y + F * n.z;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`

export const birdFragmentShader = /* glsl */ `
${common}
varying vec3 vBirdNormal;
varying vec3 vBirdWorld;

void main() {
  vec3 n = normalize(vBirdNormal) * (gl_FrontFacing ? 1.0 : -1.0);
  float ndl = max(dot(n, uKeyLightDirection), 0.0);
  // dark silhouettes: seen from below, mostly their shaded undersides
  vec3 albedo = vec3(0.018, 0.017, 0.016);
  vec3 col = albedo * (uAmbientSky * 0.7 + uKeyLightColor * ndl * 0.2);
  gl_FragColor = vec4(egApplyFog(col, vBirdWorld), 1.0);
}
`
