import { glslCommon } from '../../shaders/common'

/**
 * Shaders of the Tree of Eternity. Every value stays finite: no pow() of a possibly negative
 * base, guarded normalisations and divisions, clamped emission (bloom spreads any NaN).
 * Corruption (uTreeState.x) runs 0 → 1 with the character's corruption timeline:
 *   0.00-0.18 silence (glow fades, heart flickers)   0.16-0.32 roots corrupt (tips first)
 *   0.18-0.42 crystal cracks, pond darkens          0.34-0.58 corruption climbs the trunk
 *   0.55-0.76 canopy dies, ash                      0.79 awakening heartbeat
 */

// ---- bark: trunk, limbs, twigs and roots (garden 'standard' material hooks) -------------
export const WOOD_VERTEX_PARS = /* glsl */ `
attribute vec4 aTree;   // x = corruption order, y = kind (0 trunk, 1 limb, 2 twig, 3 root), z = heartbeat flow (m), w = seed
attribute vec2 aBark;   // bark coordinates (m): around, along
varying vec4 vTrA;
varying vec2 vTrB;
varying vec3 vTrN;
`

export const WOOD_VERTEX_OBJECT = /* glsl */ `
  vTrA = aTree;
  vTrB = aBark;
  vTrN = normal;
  {
    // the Tree of Death breathes: the trunk swells, the roots throb with the heartbeat
    float trCor = smoothstep(0.5, 0.9, uTreeState.x);
    float trSwell = (aTree.y < 0.5 ? uTreeState.w * 0.7 : 0.0) + (aTree.y > 2.5 ? min(uTreeState.z, 1.5) * 0.45 * trCor : 0.0);
    transformed += normal * trSwell;
  }
`

export const WOOD_VERTEX_WORLD = /* glsl */ `
  if (aTree.y > 0.5 && aTree.y < 2.5) {
    float trFlex = aTree.y > 1.5 ? 0.35 : 0.06;
    float trH = clamp((egWorld.y - EG_TREE_GROUND - 150.0) / 250.0, 0.0, 1.0);
    vec2 trW = egWindVector(egWorld.xz, aTree.w);
    float trInv = smoothstep(0.5, 0.85, uTreeState.x);
    // the Tree of Death: a few twigs creak against the wind, the rest stand stiff
    float trAgainst = trInv * step(0.6, fract(aTree.w * 7.13));
    egWorld.xz += trW * (trFlex * trH * (1.0 - 2.0 * trAgainst) * (1.0 - 0.6 * trInv * (1.0 - trAgainst)));
    egWorld.xz += vec2(sin(uTime * 0.31 + aTree.w * 40.0), cos(uTime * 0.27 + aTree.w * 23.0)) * (uTreeState.w * 0.5 * trH);
  }
`

export const WOOD_FRAGMENT_PARS = /* glsl */ `
varying vec4 vTrA;
varying vec2 vTrB;
varying vec3 vTrN;
float trC = 0.0;
float trHgt = 0.0;
// surface-gradient bump from a procedural height (view space, NaN-safe)
vec3 trBump(vec3 n, vec3 pos, float h) {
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

export const WOOD_FRAGMENT_COLOR = /* glsl */ `
  {
    vec2 bk = vTrB;
    float sd = vTrA.w * 17.0;
    float n1 = egNoise(vec2(bk.x * 0.42, bk.y * 0.05) + vec2(sd, 0.0));
    float n2 = egNoise(vec2(bk.x * 1.6, bk.y * 0.19) + vec2(3.1, sd));
    float n3 = egNoise(bk * vec2(0.11, 0.013) + vec2(-sd, 5.0));
    trHgt = n1 * 0.65 + n2 * 0.35;
    float ridge = smoothstep(-0.45, 0.55, trHgt);
    float groove = 1.0 - smoothstep(0.0, 0.2, abs(trHgt));
    vec3 trN = vTrN / max(length(vTrN), 1e-4);
    float above = vEgWorldPos.y - EG_TREE_GROUND;
    // Tree of Life: warm brown bark aged to ivory, moss on the upper faces and low down
    vec3 bark = mix(vec3(0.2, 0.13, 0.085), vec3(0.6, 0.53, 0.43), ridge * (0.55 + 0.45 * smoothstep(-0.4, 0.6, n3)));
    float low = 1.0 - smoothstep(4.0, 34.0, above);
    float moss = smoothstep(0.35, 0.85, trN.y) * smoothstep(-0.2, 0.6, n3) + (vTrA.y > 2.5 ? 0.35 * smoothstep(0.0, 0.7, n2) : 0.0);
    moss = clamp(moss + low * 0.45 * smoothstep(-0.3, 0.5, n1), 0.0, 1.0) * (vTrA.y > 1.5 && vTrA.y < 2.5 ? 0.3 : 1.0);
    vec3 life = mix(bark, vec3(0.11, 0.2, 0.06) * (0.8 + 0.4 * n2), moss * 0.8);
    life *= mix(0.55, 1.0, ridge);
    // the corruption front (sorted by order, organic edge) — reverses on the way back
    float trP = uTreeState.x + n3 * 0.03;
    trC = smoothstep(vTrA.x - 0.03, vTrA.x + 0.03, trP);
    float trEdge = trC * (1.0 - trC) * 4.0;
    vec3 death = mix(vec3(0.022, 0.018, 0.02), vec3(0.065, 0.048, 0.047), ridge);
    diffuseColor.rgb = mix(life, death, trC);
    // the heartbeat's energy travelling from the heart through the trunk, limbs and roots
    float fu = (vTrA.z - uTreePulse.x * 1.1) / 9.0;
    float flowRing = exp(-fu * fu) * uTreePulse.y;
    // luminous golden veins (they turn red while the crystal cracks)
    float vein = (1.0 - smoothstep(0.0, 0.045, abs(n1 + 0.25 * n3))) * smoothstep(-0.2, 0.4, n3);
    float lifeGlow = (0.12 + 1.1 * uNight) * (1.0 - smoothstep(0.0, 0.18, uTreeState.x));
    vec3 veinCol = mix(vec3(1.0, 0.7, 0.28), vec3(1.0, 0.1, 0.04), smoothstep(0.15, 0.35, uTreeState.x));
    totalEmissiveRadiance += veinCol * vein * (lifeGlow + 2.2 * flowRing + 0.6 * smoothstep(0.12, 0.3, uTreeState.x)) * (1.0 - trC);
    // small flowers growing from the cracks near the ground and along the roots
    vec2 fcg = bk * vec2(0.9, 0.45);
    float fh = egHash2D(floor(fcg) + vec2(sd));
    vec2 ff = fract(fcg) - 0.5;
    float flw = (1.0 - smoothstep(0.08, 0.16, length(ff))) * step(0.9, fh) * groove * max(low, vTrA.y > 2.5 ? 1.0 : 0.0) * (1.0 - trC);
    diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(1.0, 0.75, 0.85), vec3(0.95, 0.95, 1.0), fract(fh * 7.0)), flw);
    totalEmissiveRadiance += vec3(0.6, 0.5, 0.9) * flw * uNight * 0.4;
    // the Tree of Death: crimson cracks throbbing with the heartbeat, a glowing front
    float crack = (1.0 - smoothstep(0.0, 0.06, abs(n2 + 0.3 * n1))) * smoothstep(-0.3, 0.3, n3);
    float throb = 0.55 + 0.45 * sin(uTime * 1.7 + vTrA.z * 0.05);
    totalEmissiveRadiance += vec3(0.95, 0.05, 0.025) * crack * trC * (0.35 + 0.5 * throb + 2.4 * flowRing + 1.5 * uTreeState.w);
    totalEmissiveRadiance += vec3(1.0, 0.18, 0.05) * trEdge * 1.2;
  }
`

export const WOOD_FRAGMENT_NORMAL = /* glsl */ `
  normal = trBump(normal, -vViewPosition, trHgt * 0.35);
  roughnessFactor = mix(0.92, 0.55, trC);
  metalnessFactor = mix(0.0, 0.3, trC);
`

// ---- blossoms (instanced sprig cards, garden 'lambert' material hooks) ----------------
export const BLOSSOM_VERTEX_PARS = /* glsl */ `
attribute vec4 aBlossom;   // x = seed, y = leaf (1) / blossom (0), z = height in the canopy, w = phase
uniform float uBlLod;      // instance scale compensating the distant LOD thinning
varying vec4 vBl;
varying vec2 vBlUv;
`

export const BLOSSOM_VERTEX_OBJECT = /* glsl */ `
  vBlUv = uv;
  vBl = aBlossom;
`

export const BLOSSOM_VERTEX_WORLD = /* glsl */ `
  {
    float blP = uTreeState.x;
    float blSeed = aBlossom.x;
    bool blSurvivor = blSeed > 0.88;
    // the death of the canopy: healthy blossoms fall and vanish, ~12 % remain withered
    float blDieAt = 0.55 + 0.2 * blSeed + 0.03 * (1.0 - aBlossom.z);
    float blDie = blSurvivor ? 0.0 : smoothstep(blDieAt - 0.02, blDieAt + 0.06, blP);
    float blScale = (1.0 - blDie) * (blSurvivor ? mix(1.0, 0.7, smoothstep(0.55, 0.75, blP)) : 1.0) * uBlLod;
    egWorld.xyz = egOrigin + (egWorld.xyz - egOrigin) * blScale;
    egWorld.y -= blDie * 30.0 * (0.6 + 0.4 * fract(blSeed * 7.3));
    // gentle wind; the canopy falls still while the world turns and hardly moves once dead
    vec2 blW = egWindVector(egOrigin.xz, aBlossom.w);
    float blFlex = mix(0.9, 0.2, smoothstep(0.0, 0.25, blP));
    egWorld.xz += blW * blFlex * 0.9;
    egWorld.y += sin(uTime * 1.3 + aBlossom.w * 6.2831) * 0.12 * blFlex;
  }
`

export const BLOSSOM_FRAGMENT_PARS = /* glsl */ `
varying vec4 vBl;
varying vec2 vBlUv;
`

export const BLOSSOM_FRAGMENT_COLOR = /* glsl */ `
  {
    // a sprig card: a 3 x 3 grid of jittered five-petal blossoms (or leaves), some cells empty
    vec2 bc = floor(vBlUv * 3.0);
    vec2 bf = fract(vBlUv * 3.0) - 0.5;
    float bh = egHash2D(bc + vBl.w * 91.0);
    vec2 bo = vec2(egHash2D(bc + 17.0 + vBl.w * 53.0), egHash2D(bc + 29.0 + vBl.w * 37.0)) - 0.5;
    vec2 bp = (bf - bo * 0.3) / (0.32 + 0.14 * bh);
    float br = length(bp);
    float blShape;
    if (vBl.y > 0.5) {
      float c = cos(bh * 6.2831);
      float s = sin(bh * 6.2831);
      vec2 lp = mat2(c, -s, s, c) * bp;
      blShape = 1.0 - smoothstep(0.8, 1.0, length(lp * vec2(1.0, 2.3)));
    } else {
      float ba = atan(bp.y, bp.x + 1e-5);
      float lobes = 0.58 + 0.42 * abs(cos(2.5 * ba));
      blShape = 1.0 - smoothstep(lobes - 0.12, lobes, br);
    }
    blShape *= step(0.18, bh);
    if (blShape < 0.5) discard;
    vec3 blCol = diffuseColor.rgb * mix(0.75, 1.08, smoothstep(0.0, 0.6, br));
    // the colour drains, the few survivors wither to black or dark crimson
    float blC = smoothstep(0.2, 0.55, uTreeState.x);
    vec3 blDead = vBl.x > 0.94 ? vec3(0.3, 0.012, 0.02) : vec3(0.025, 0.02, 0.024);
    diffuseColor.rgb = mix(blCol, blDead, blC);
    // bioluminescent at night: blue, violet and pink glow
    float blNight = uNight * (1.0 - smoothstep(0.0, 0.18, uTreeState.x));
    vec3 blGlow = mix(vec3(0.35, 0.45, 1.0), vec3(0.85, 0.45, 1.0), fract(vBl.w * 3.7));
    totalEmissiveRadiance += blGlow * blCol * blNight * (0.5 + 0.35 * min(uTreeState.z, 1.0));
    totalEmissiveRadiance += vec3(0.35, 0.012, 0.01) * step(0.94, vBl.x) * blC * (0.4 + 1.2 * min(uTreeState.z, 1.5));
  }
`

// soft, sky-lit sprigs (an upward-biased normal: no black undersides, translucent backlight)
export const BLOSSOM_FRAGMENT_NORMAL = /* glsl */ `
  normal = normalize(normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz) * 0.75 + normal * 0.25);
`

// ---- hanging vines (instanced crossed ribbons, garden 'lambert' hooks) ----------------
export const VINE_VERTEX_PARS = /* glsl */ `
attribute vec2 aVine;   // seed, phase
varying vec2 vVn;
`

export const VINE_VERTEX_WORLD = /* glsl */ `
  {
    float vnS = clamp(-position.y, 0.0, 1.0);
    float vnL = 1.0;
    #ifdef USE_INSTANCING
      vnL = length(instanceMatrix[1].xyz);
    #endif
    float vnP = uTreeState.x;
    float vnStill = 1.0 - 0.85 * smoothstep(0.02, 0.2, vnP);
    vec2 vnW = egWindVector(egOrigin.xz, aVine.x);
    float vnK = vnS * sqrt(vnS) * vnL;
    egWorld.xz += vnW * (vnK * 0.1 * vnStill);
    egWorld.xz += vec2(sin(uTime * 0.45 + aVine.y * 6.2831), cos(uTime * 0.38 + aVine.y * 5.1)) * (vnS * vnS * vnL * 0.025 * vnStill);
    // dead vines shrivel a little
    egWorld.y += vnS * vnL * 0.18 * smoothstep(0.45, 0.75, vnP);
    vVn = vec2(vnS, aVine.x);
  }
`

export const VINE_FRAGMENT_PARS = /* glsl */ `
varying vec2 vVn;
`

export const VINE_FRAGMENT_COLOR = /* glsl */ `
  {
    float vnS = vVn.x;
    float vnC = smoothstep(0.38, 0.7, uTreeState.x);
    diffuseColor.rgb = mix(mix(vec3(0.1, 0.22, 0.07), vec3(0.2, 0.34, 0.12), vnS), vec3(0.05, 0.04, 0.035), vnC);
    // luminous golden buds along the vine
    float vnB = fract(vnS * 26.0 + vVn.y * 7.0);
    float vnBud = (1.0 - smoothstep(0.0, 0.12, abs(vnB - 0.5))) * step(0.35, fract(vVn.y * 13.7 + floor(vnS * 26.0) * 0.618));
    float vnGlow = (0.25 + 1.6 * uNight) * (1.0 - smoothstep(0.0, 0.2, uTreeState.x));
    totalEmissiveRadiance += vec3(1.0, 0.72, 0.32) * vnBud * vnGlow;
    totalEmissiveRadiance += vec3(0.4, 0.02, 0.015) * vnBud * vnC * min(uTreeState.z, 1.5);
  }
`

// ---- custom shader materials (premultiplied output, finite values) --------------------
const COMMON_FOG = glslCommon({ terrain: false, atmosphere: true, wind: false, lighting: false })
const COMMON_TERRAIN = glslCommon({ terrain: true, atmosphere: true, wind: false, lighting: false })

export const HEART_VERTEX = /* glsl */ `
varying vec3 vHtN;
varying vec3 vHtW;
varying vec3 vHtO;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vHtW = w.xyz;
  vHtN = mat3(modelMatrix) * normal;
  vHtO = position;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`

export const HEART_FRAGMENT = /* glsl */ `
${COMMON_FOG}
uniform float uHtBeat;
uniform float uHtFlicker;
varying vec3 vHtN;
varying vec3 vHtW;
varying vec3 vHtO;
void main() {
  vec3 N = vHtN / max(length(vHtN), 1e-4);
  vec3 V = normalize(cameraPosition - vHtW + vec3(0.0, 1e-4, 0.0));
  float fr = 1.0 - clamp(abs(dot(N, V)), 0.0, 1.0);
  float p = uTreeState.x;
  float beat = clamp(uHtBeat, 0.0, 1.5);
  // Heart of Life: a golden-white core through translucent facets, celestial blue edges
  float facet = 0.5 + 0.5 * sin(dot(N, vec3(13.0, 7.0, 11.0)) + uTime * 0.6);
  vec3 lifeC = mix(vec3(1.0, 0.86, 0.58) * (1.4 + 0.6 * facet), vec3(0.7, 0.85, 1.0) * 1.1, fr * fr);
  lifeC *= (0.8 + 0.6 * uNight + 1.6 * beat) * (1.0 - 0.7 * clamp(uHtFlicker, 0.0, 1.0));
  // crimson cracks emerge, then the obsidian Heart of Death takes over
  float crackN = egNoise(vHtO.xz * 0.55 + vHtO.y * 0.4) + 0.5 * egNoise(vHtO.xy * 1.3 + 7.0);
  float crack = 1.0 - smoothstep(0.0, 0.09, abs(crackN));
  float cracksIn = smoothstep(0.18, 0.45, p);
  float obs = smoothstep(0.55, 0.78, p);
  vec3 crimson = vec3(1.0, 0.07, 0.035) * (1.4 + 2.4 * beat);
  vec3 col = mix(lifeC, lifeC * 0.35, cracksIn * (1.0 - obs)) + crimson * crack * cracksIn;
  vec3 deathC = vec3(0.012, 0.008, 0.012) + vec3(0.55, 0.02, 0.02) * (fr * fr * fr) * (0.6 + 1.5 * beat) + crimson * crack;
  col = mix(col, deathC, obs);
  vec4 fog = egAtmosphereFog(vHtW);
  col = mix(col, fog.rgb, fog.a);
  gl_FragColor = vec4(min(col, vec3(12.0)), 1.0);
}
`

export const RING_VERTEX = /* glsl */ `
varying vec2 vRgUv;
varying vec3 vRgW;
void main() {
  vRgUv = uv;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vRgW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`

export const RING_FRAGMENT = /* glsl */ `
${COMMON_FOG}
uniform float uHtBeat;
varying vec2 vRgUv;
varying vec3 vRgW;
void main() {
  float p = uTreeState.x;
  // fractured rings in the Tree of Death
  if (fract(vRgUv.x * 9.0) < smoothstep(0.5, 0.78, p) * 0.45) discard;
  float glyph = step(0.7, fract(vRgUv.x * 72.0)) * step(0.4, fract(vRgUv.x * 9.0 + 0.3));
  float beat = clamp(uHtBeat, 0.0, 1.5);
  vec3 gold = vec3(1.0, 0.78, 0.4) * (1.0 + 0.8 * glyph + 1.5 * beat);
  vec3 red = vec3(0.9, 0.05, 0.03) * (0.9 + 0.8 * glyph + 2.0 * beat);
  vec3 col = mix(gold, red, smoothstep(0.3, 0.6, p));
  col *= 1.0 - egAtmosphereFog(vRgW).a;
  gl_FragColor = vec4(min(col, vec3(8.0)), 0.0);
}
`

export const WATER_VERTEX = /* glsl */ `
varying vec3 vPdW;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vPdW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`

export const WATER_FRAGMENT = /* glsl */ `
${COMMON_TERRAIN}
uniform vec4 uPdRipple[4];   // footsteps: xz, start time (uTime), amplitude
varying vec3 vPdW;

vec2 pdWave(vec2 xz, vec2 dir, float k, float speed, float amp, float t) {
  return dir * (cos(dot(xz, dir) * k + t * speed) * k * amp);
}

void main() {
  vec2 xz = vPdW.xz;
  float t = uTime;
  float dark = smoothstep(0.18, 0.42, uTreeState.x);
  float depth = max(EG_POND_WATER - egTerrainHeight(xz), 0.0);
  // gentle ripples (surface slopes)
  vec2 g = pdWave(xz, vec2(0.8, 0.6), 1.9, 1.4, 0.012, t);
  g += pdWave(xz, vec2(-0.447, 0.894), 3.1, 1.9, 0.006, t);
  g += pdWave(xz, vec2(0.97, -0.243), 5.3, 2.6, 0.003, t);
  g += pdWave(xz, uWindDirection, 7.7, 3.4, 0.0016 * (0.5 + uWindStrength), t);
  // heartbeat rings travelling outward from the tree
  vec2 toT = xz - vec2(EG_TREE_X, EG_TREE_Z);
  float dT = length(toT);
  vec2 nT = toT / max(dT, 1e-3);
  float uP = (dT - uTreePulse.x) / 2.5;
  float ringK = exp(-uP * uP) * uTreePulse.y;
  g += nT * (sin(uP * 3.0) * ringK * 0.06);
  // the black mirror: rings creeping inward toward the pond's centre
  vec2 toC = xz - vec2(EG_POND_X, EG_POND_Z);
  float dC = length(toC);
  vec2 nC = toC / max(dC, 1e-3);
  float uI = (dC - EG_POND_R * (1.0 - fract(t * 0.11))) / 1.6;
  g += nC * (sin(uI * 3.0) * exp(-uI * uI) * 0.035 * dark);
  // footsteps in the shallows
  for (int i = 0; i < 4; i++) {
    vec4 r = uPdRipple[i];
    float age = t - r.z;
    if (r.w <= 0.0 || age < 0.0 || age > 4.0) continue;
    vec2 dv = xz - r.xy;
    float dl = length(dv);
    float u = (dl - age * 1.3) / 0.22;
    g += (dv / max(dl, 1e-3)) * (sin(u * 2.5) * exp(-u * u) * r.w * 0.05 * exp(-age * 1.1));
  }
  vec3 N = normalize(vec3(-g.x, 1.0, -g.y));
  vec3 V = normalize(cameraPosition - vPdW + vec3(0.0, 1e-4, 0.0));
  float f1 = 1.0 - clamp(dot(N, V), 0.0, 1.0);
  float fres = 0.02 + 0.98 * f1 * f1 * f1 * f1 * f1;
  vec3 R = reflect(-V, N);
  R.y = abs(R.y) + 0.01;
  R = normalize(R);
  vec3 refl = egSkyGradient(R);
  float sunUp = smoothstep(-0.04, 0.06, uSunDirection.y);
  refl += min(uSunColor, vec3(40.0)) * pow(max(dot(R, uSunDirection), 0.0), 320.0) * 4.0 * sunUp;
  refl += uMoonColor * pow(max(dot(R, uMoonDirection), 0.0), 260.0) * 2.0 * (1.0 - sunUp);
  refl += uBloodMoonLight * pow(max(dot(R, uBloodMoonDir), 0.0), 120.0) * 14.0 * uBloodMoon.x * dark;
  // the tree's mirror image (analytic): the canopy overhead, the trunk toward the tree
  float hd = max(length(R.xz), 1e-3);
  vec2 hit = xz + R.xz * ((EG_TREE_CANOPY_Y - EG_POND_WATER) / R.y);
  float rc = distance(hit, vec2(EG_TREE_X, EG_TREE_Z)) * (1.0 / EG_TREE_CANOPY_R);
  float inCanopy = (1.0 - smoothstep(0.6, 1.0, rc)) * smoothstep(-0.3, 0.5, egNoise(hit * 0.03));
  vec2 rd = R.xz / hd;
  vec2 toAxis = -toT;
  float along = dot(toAxis, rd);
  float perp = abs(rd.x * toAxis.y - rd.y * toAxis.x);
  float hy = EG_POND_WATER + (R.y / hd) * max(along, 0.0) - EG_TREE_GROUND;
  float inTrunk = step(0.0, along) * (1.0 - smoothstep(EG_TREE_TRUNK_R * 0.9, EG_TREE_TRUNK_R * 1.15, perp)) * (1.0 - smoothstep(190.0, 215.0, hy));
  float treeM = max(inTrunk, inCanopy * 0.85);
  vec3 lit = uAmbientSky * 1.5 + uKeyLightColor * 0.25;
  vec3 lifeTree = mix(vec3(0.16, 0.11, 0.08), vec3(0.62, 0.42, 0.5), inCanopy) * lit + vec3(0.2, 0.3, 0.85) * (uNight * inCanopy * 0.35);
  vec3 deathTree = vec3(0.006, 0.004, 0.005) + vec3(0.3, 0.01, 0.01) * (min(uTreeState.z, 1.5) * inTrunk);
  refl = mix(refl, mix(lifeTree, deathTree, dark), treeM * 0.85);
  // the water body: crystal turquoise / obsidian with a red glow beneath
  float dk = 1.0 - exp(-depth * 1.3);
  vec3 body = mix(vec3(0.1, 0.34, 0.31), vec3(0.015, 0.11, 0.12), dk) * (uAmbientSky * 1.2 + uKeyLightColor * 0.35);
  body += vec3(0.05, 0.22, 0.2) * (uNight * 0.25 * (1.0 - dark));
  vec3 bodyD = vec3(0.003, 0.002, 0.003) + vec3(0.12, 0.0, 0.004) * ((0.25 + min(uTreeState.z, 1.5)) * dk);
  body = mix(body, bodyD, dark);
  float bodyA = mix(mix(0.3, 0.88, dk), 0.97, dark);
  float shore = smoothstep(0.0, 0.2, depth);
  vec3 rgb = body * (bodyA * (1.0 - fres)) + refl * (fres * mix(1.0, 0.75, dark)) + uTreePulseColor * (ringK * 0.6);
  float a = (bodyA * (1.0 - fres) + fres) * shore;
  rgb *= shore;
  vec4 fog = egAtmosphereFog(vPdW);
  rgb = mix(rgb, fog.rgb * a, fog.a);
  gl_FragColor = vec4(min(rgb, vec3(30.0)), clamp(a, 0.0, 1.0));
}
`

export const MIST_VERTEX = /* glsl */ `
attribute float aMs;   // 0 inner edge .. 1 outer edge
varying vec3 vMsW;
varying float vMsR;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vMsW = w.xyz;
  vMsR = aMs;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`

export const MIST_FRAGMENT = /* glsl */ `
${COMMON_FOG}
uniform float uMsPush;   // the heartbeat pushes the fog outward (m)
varying vec3 vMsW;
varying float vMsR;
void main() {
  vec2 xz = vMsW.xz;
  vec2 toT = xz - vec2(EG_TREE_X, EG_TREE_Z);
  vec2 nT = toT / max(length(toT), 1e-3);
  float dark = smoothstep(0.45, 0.8, uTreeState.x);
  vec2 q = xz - nT * uMsPush + uWindDirection * (uTime * 0.6);
  float n = egNoise(q * 0.022) * 0.6 + egNoise(q * 0.061 + vec2(4.1, 1.7)) * 0.4;
  float dens = smoothstep(-0.25, 0.65, n);
  float radial = smoothstep(0.0, 0.15, vMsR) * (1.0 - smoothstep(0.55, 1.0, vMsR));
  float amount = mix(0.05 + 0.3 * uMist + 0.07 * uNight, 0.42, dark) * dens * radial;
  amount *= smoothstep(2.0, 22.0, distance(cameraPosition, vMsW));
  vec4 fog = egAtmosphereFog(vMsW);
  vec3 lifeCol = mix(fog.rgb, vec3(0.95, 0.86, 0.66) * (uAmbientSky * 1.4 + uKeyLightColor * 0.3), 0.55);
  vec3 deathCol = vec3(0.016, 0.01, 0.016) + uBloodMoonLight * 0.05 + vec3(0.2, 0.01, 0.005) * (min(uTreeState.z, 1.5) * 0.3);
  vec3 col = mix(mix(lifeCol, deathCol, dark), fog.rgb, fog.a * 0.6);
  amount = clamp(amount, 0.0, 0.9);
  gl_FragColor = vec4(min(col, vec3(4.0)) * amount, amount);
}
`

export const PETAL_VERTEX = /* glsl */ `
${COMMON_TERRAIN}
attribute vec4 aSeed;
uniform vec3 uTpCam;
uniform vec2 uTpDrift;   // integrated wind drift (m)
uniform float uTpFall;   // integrated fall clock (m): petals fall (+), ash rises (-)
uniform float uTpPixel;  // px per metre at 1 m
uniform float uTpCount;  // live fraction 0..1 (quality)
varying vec4 vTpColor;   // premultiplied
varying vec3 vTpShape;   // kind, angle, squash

const float TP_BOX = 110.0;
const float TP_SPAN = 72.0;

void main() {
  vTpColor = vec4(0.0);
  vTpShape = vec3(0.0, 0.0, 1.0);
  gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
  gl_PointSize = 0.0;
  if (aSeed.w > uTpCount) return;
  vec3 s = fract(aSeed.xyz * vec3(7.31, 3.17, 5.43) + aSeed.w * 1.7);
  float kind = aSeed.x < 0.72 ? 0.0 : (aSeed.x < 0.9 ? 1.0 : 2.0);
  float speed = kind < 0.5 ? 0.55 + 0.6 * s.z : 0.18 + 0.25 * s.z;
  // horizontal: wind drift and a slow personal swirl, wrapped round the camera
  float sw = uTime * (0.15 + 0.2 * s.x) + aSeed.y * 6.2831;
  vec2 xz0 = s.xy * TP_BOX + uTpDrift * (0.7 + 0.6 * s.z) + vec2(cos(sw), sin(sw)) * (1.5 + 3.0 * s.y);
  vec2 xz = uTpCam.xz + mod(xz0 - uTpCam.xz + TP_BOX * 0.5, TP_BOX) - TP_BOX * 0.5;
  // only beneath the canopy
  float under = 1.0 - smoothstep(EG_TREE_CANOPY_R * 0.75, EG_TREE_CANOPY_R * 1.1, distance(xz, vec2(EG_TREE_X, EG_TREE_Z)));
  if (under <= 0.0) return;
  float ground = egTerrainHeight(xz);
  bool inPond = distance(xz, vec2(EG_POND_X, EG_POND_Z)) < EG_POND_R * 0.9;
  float floorY = inPond ? max(ground, EG_POND_WATER) : ground;
  float p = uTreeState.x;
  // the fall clock wraps each particle through a column above the ground; petals rest on
  // the ground (and float on the pond) for a moment before fading
  float yr = mod(aSeed.z * TP_SPAN - uTpFall * speed, TP_SPAN);
  float rest = kind < 0.5 ? 6.0 * (1.0 - smoothstep(0.3, 0.6, p)) : 0.0;
  float fade;
  float y;
  if (yr < rest) {
    y = floorY + 0.04;
    fade = yr / max(rest, 1e-3);
  } else {
    y = floorY + (yr - rest) + 0.3;
    fade = smoothstep(0.0, 2.5, yr - rest);
  }
  fade *= 1.0 - smoothstep(TP_SPAN - 10.0, TP_SPAN, yr);
  vec3 pos = vec3(xz.x, y, xz.y);
  vec4 mv = viewMatrix * vec4(pos, 1.0);
  float dist = max(-mv.z, 0.05);
  float env = fade * under * smoothstep(0.4, 1.5, dist);
  float c = smoothstep(0.35, 0.62, p);
  vec3 light = min(uAmbientSky + uKeyLightColor * 0.35, vec3(1.2));
  vec4 fog = egAtmosphereFog(pos);
  vec3 col;
  float a;
  float size;
  if (kind < 0.5) {
    // sakura petals (garden) / black ash (Tree of Death)
    vec3 pink = mix(vec3(1.0, 0.72, 0.82), vec3(1.0, 0.95, 0.97), step(0.6, s.x));
    pink = mix(pink, vec3(0.82, 0.76, 1.0), step(0.85, s.y));
    vec3 lit = pink * light + pink * vec3(0.25, 0.3, 0.55) * (uNight * 0.9);
    vec3 ash = vec3(0.03, 0.028, 0.03) * (light * 0.6 + 0.2) + vec3(0.18, 0.02, 0.01) * step(0.92, s.z);
    col = mix(mix(lit, ash, c), fog.rgb, fog.a);
    a = 0.92;
    size = 0.075 + 0.05 * s.x;
  } else if (kind < 1.5) {
    // golden dust (garden) / crimson embers (Tree of Death), additive
    col = mix(vec3(1.0, 0.78, 0.38) * (0.25 + 1.4 * uNight), vec3(1.0, 0.16, 0.05) * (0.8 + 1.6 * min(uTreeState.z, 1.5)), c) * (1.0 - fog.a);
    a = 0.0;
    size = 0.035 + 0.02 * s.y;
  } else {
    // pollen glints / dark spores
    col = mix(vec3(1.0, 0.93, 0.7) * (0.2 + 0.8 * uNight) * (1.0 - fog.a), mix(vec3(0.02, 0.015, 0.025), fog.rgb, fog.a), c);
    a = 0.8 * c;
    size = 0.05;
  }
  float px = size * uTpPixel / dist;
  float sizePx = max(px, 1.5);
  float energy = min(1.0, (px * px) / (sizePx * sizePx));
  float k = env * energy;
  vTpColor = vec4(min(col, vec3(6.0)) * (a > 0.0 ? a : 1.0) * k, a * k);
  float ang = uTime * (0.8 + 1.5 * s.y) * (s.x < 0.5 ? -1.0 : 1.0) + s.z * 6.2831;
  vTpShape = vec3(kind, ang, 0.35 + 0.65 * abs(cos(uTime * (1.2 + s.x) + s.y * 5.0)));
  gl_PointSize = min(sizePx, 48.0);
  gl_Position = projectionMatrix * mv;
}
`

export const PETAL_FRAGMENT = /* glsl */ `
varying vec4 vTpColor;
varying vec3 vTpShape;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float m;
  if (vTpShape.x < 0.5) {
    float c = cos(vTpShape.y);
    float s = sin(vTpShape.y);
    q = mat2(c, -s, s, c) * q;
    q.x /= max(vTpShape.z, 0.2);
    float y = q.y * 0.5 + 0.5;
    float w = 0.55 * sqrt(max(y, 0.0)) * (1.0 - 0.5 * y * y) + 0.03;
    m = (1.0 - smoothstep(w - 0.1, w, abs(q.x))) * smoothstep(-0.02, 0.08, y) * (1.0 - smoothstep(0.86, 1.0, y));
  } else {
    float r2 = dot(q, q);
    m = (exp(-r2 * 9.0) + 0.25 * exp(-r2 * 2.5)) * max(1.0 - r2, 0.0);
  }
  if (m < 0.004) discard;
  gl_FragColor = vTpColor * m;
}
`
