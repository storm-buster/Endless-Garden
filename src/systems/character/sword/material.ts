import type { MeshStandardMaterial } from 'three'
import type { GardenMaterialSet } from '../../../shaders/materials/gardenMaterial'
import { createCharacterMaterial } from '../characterMaterial'
import type { PartContext } from '../types'

/**
 * One material (one program) for every sword / scabbard piece; the piece is chosen per
 * vertex (aSwUV.x, geometry.ts SW_PART). Both forms come from the character uniforms:
 *  celestial: silver-white mirror blade, crystalline windows, blue core line, edge light,
 *             golden guard / pommel with filigree, silk grip, luminous blue gems
 *  fallen:    obsidian blade with dark reflections, crimson core / runes / cracks, black
 *             iron hilt, crimson gems, jagged shape + spikes (vertex, uChArmor)
 * The corruption front (chSpreadMask on aChSpread: tip -1 .. hilt 0) decides where the
 * fallen look applies; the blue glow fades with uChCorrupt (stage 1) and returns on reversal.
 * Environment reflection: a sky / ground gradient from the shared sky uniforms is fed
 * into three's IBL radiance, so the metal mirrors the current sky (garden or Inverted World).
 */
const VERTEX_PARS = /* glsl */ `
attribute vec3 aSwUV;
attribute vec3 aSwJag;
varying vec3 vSwUV;
`

const VERTEX_OBJECT = /* glsl */ `
  vSwUV = aSwUV;
  {
    float swVM = (1.0 - smoothstep(uChSpread - 0.08, uChSpread + 0.02, aChSpread)) * uChArmor;
    transformed += aSwJag * swVM;
  }
`

const FRAGMENT_PARS = /* glsl */ `
varying vec3 vSwUV;
float swSeg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
  return length(pa - ba * h);
}
float swH1(float n) { return fract(sin(n * 127.1 + 0.37) * 43758.5453); }
/** procedural rune: strokes between points of a 3x3 lattice, sometimes a ring */
float swRune(vec2 p, float id) {
  float d = 1e3;
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    vec2 a = floor(vec2(swH1(id + fi * 3.1), swH1(id + fi * 5.7 + 1.3)) * 2.999) * 0.5;
    vec2 b = floor(vec2(swH1(id + fi * 7.3 + 2.1), swH1(id + fi * 2.9 + 4.7)) * 2.999) * 0.5;
    if (length(a - b) < 0.1) b = vec2(1.0) - a;
    d = min(d, swSeg(p, a, b));
  }
  if (swH1(id + 9.1) > 0.62) d = min(d, abs(length(p - 0.5) - 0.3));
  return d;
}
float swCrack(vec3 p) {
  float n = chFbm(p);
  return 1.0 - smoothstep(0.0, 0.016, abs(n - 0.5));
}
`

const FRAGMENT_COLOR = /* glsl */ `
  float swPart = floor(vSwUV.x + 0.5);
  float swT = vSwUV.y;
  float swU = vSwUV.z;
  float swAU = abs(swU);
  vec3 swP = vChLocal;
  float swM = chSpreadMask(vChSpread, swP);
  float swFront = chSpreadEdge(vChSpread, swP);
  float swCel = 1.0 - smoothstep(0.03, 0.24, uChCorrupt);
  float swPulse = 1.0 + uChPulse * 1.6;
  float swFlick = 0.88 + 0.12 * sin(uChTime * 2.3 + swP.y * 9.0);
  vec3 swBlue = vec3(0.22, 0.5, 1.0);
  vec3 swRed = vec3(1.0, 0.06, 0.03);
  vec3 swColC = vec3(0.9);
  vec3 swColF = vec3(0.05);
  vec3 swEmC = vec3(0.0);
  vec3 swEmF = vec3(0.0);
  float swMetC = 1.0;
  float swMetF = 0.8;
  float swRouC = 0.2;
  float swRouF = 0.2;
  float swEnvGain = 1.0;
  float swCrk = swCrack(swP * vec3(46.0, 8.0, 46.0) + vec3(uChSeed * 3.0)) * uChCracks;
  if (swPart < 0.5) {
    // ---------------------------------------------------------------- blade
    float swEdge = smoothstep(0.74, 0.99, swAU);
    float swCore = 1.0 - smoothstep(0.0, 0.075, swAU);
    float swTipFade = 1.0 - smoothstep(0.9, 1.0, swT);
    float swBr = chNoise(vec3(swP.x * 700.0, swP.y * 9.0, swP.z * 700.0));
    swColC = vec3(0.93, 0.95, 0.99) * (0.9 + 0.1 * swBr);
    swRouC = 0.1 + 0.05 * swBr;
    swMetC = 0.88;
    swColF = vec3(0.05, 0.045, 0.055) * (0.85 + 0.3 * swBr);
    swMetF = 0.78;
    swRouF = 0.14 + 0.06 * swBr;
    // crystalline windows between ridge and edge bevel
    float swWt = swT * 5.0 - 0.5;
    float swCell = floor(swWt + 0.5);
    float swDd = abs((swWt - swCell) / 0.4) + abs((swAU - 0.38) / 0.2);
    float swWin = (1.0 - smoothstep(0.82, 1.0, swDd)) * step(0.5, swCell) * step(swCell, 3.5);
    float swSpark = pow(chNoise(swP * 520.0 + vec3(0.0, uChTime * 0.35, 0.0)), 10.0);
    swColC = mix(swColC, vec3(0.62, 0.8, 1.0), swWin);
    swMetC = mix(0.88, 0.15, swWin);
    swRouC = mix(swRouC, 0.04, swWin);
    swEmC += swBlue * swWin * (0.16 + 2.4 * swSpark) * swCel;
    swColF = mix(swColF, vec3(0.09, 0.0, 0.015), swWin);
    swEmF += swRed * swWin * (0.12 + 1.6 * swSpark) * 0.6;
    // engraved runes near the base, both sides of the ridge
    float swRuneZone = step(0.035, swT) * step(swT, 0.24) * step(0.22, swAU) * step(swAU, 0.62);
    vec2 swRq = vec2((swAU - 0.22) / 0.4, fract((swP.y - 0.1) / 0.014));
    float swRid = floor((swP.y - 0.1) / 0.014) + step(0.0, swU) * 17.0 + step(0.0, swP.z) * 31.0;
    float swRd = swRune((swRq - 0.16) / 0.68, swRid);
    float swRaa = fwidth(swRd) + 0.02;
    float swRuneM = (1.0 - smoothstep(0.07, 0.07 + swRaa, swRd)) * swRuneZone;
    swColC *= 1.0 - 0.45 * swRuneM;
    swEmC += mix(swBlue, vec3(1.0, 0.82, 0.5), 0.35) * swRuneM * 0.45 * (0.4 + 0.6 * swCel);
    swEmF += swRed * swRuneM * 1.15 * swFlick * swPulse;
    // celestial core line + edge light
    float swFlow = 0.82 + 0.18 * sin(swT * 26.0 - uChTime * 2.2);
    swEmC += swBlue * swCore * 1.15 * swFlow * swTipFade * swCel;
    swEmC += vec3(0.62, 0.8, 1.0) * swEdge * 0.26 * swCel;
    // fallen core, edges, cracks
    swEmF += swRed * swCore * 1.25 * swFlick * swPulse * swTipFade;
    swEmF += swRed * swEdge * 0.22 * swFlick;
    swEmF += swRed * swCrk * 1.15 * swPulse;
    swColF = mix(swColF, swRed * 0.2, swCrk);
  } else if (swPart < 1.5) {
    // ---------------------------------------------------------------- gold (guard, pommel, ferrules)
    float swFil = sin(swP.x * 430.0 + sin(swP.y * 310.0 + swP.z * 200.0) * 2.2) * sin(swP.z * 390.0 + swP.y * 260.0);
    float swGroove = smoothstep(0.8, 0.97, abs(swFil));
    swColC = vec3(1.0, 0.74, 0.33) * (1.0 - 0.35 * swGroove);
    swRouC = 0.24 + 0.12 * swGroove;
    swColF = vec3(0.075, 0.058, 0.055) * (1.0 - 0.4 * swGroove);
    swMetF = 0.9;
    swRouF = 0.32;
    swEmC += vec3(1.0, 0.8, 0.45) * swGroove * 0.04 * swCel;
    swEmF += swRed * swGroove * 0.55 * swFlick * swPulse + swRed * swCrk * 0.9;
  } else if (swPart < 2.5) {
    // ---------------------------------------------------------------- grip
    float swWrap = fract(swU * 10.0 + swP.y * 160.0);
    float swRidge = smoothstep(0.0, 0.2, swWrap) * (1.0 - smoothstep(0.8, 1.0, swWrap));
    float swWire = 1.0 - smoothstep(0.03, 0.09, abs(fract(swU * 2.0 - swP.y * 52.0) - 0.5));
    swColC = mix(vec3(0.8, 0.82, 0.9) * (0.7 + 0.3 * swRidge), vec3(1.0, 0.74, 0.33), swWire);
    swMetC = mix(0.05, 1.0, swWire);
    swRouC = mix(0.6, 0.25, swWire);
    swColF = mix(vec3(0.03, 0.025, 0.028) * (0.7 + 0.3 * swRidge), vec3(0.1, 0.02, 0.02), swWire);
    swMetF = mix(0.05, 0.9, swWire);
    swRouF = mix(0.7, 0.3, swWire);
    swEnvGain = mix(0.35, 1.0, swWire);
    swEmF += swRed * swWire * 0.35 * swFlick;
  } else if (swPart < 3.5) {
    // ---------------------------------------------------------------- gems
    float swFacet = pow(chNoise(swP * 900.0 + vec3(uChTime * 0.25)), 6.0);
    float swBreath = 0.88 + 0.12 * sin(uChTime * 1.7 + uChSeed * 6.0);
    swColC = vec3(0.3, 0.55, 1.0);
    swMetC = 0.0;
    swRouC = 0.05;
    swColF = vec3(0.3, 0.0, 0.02);
    swMetF = 0.0;
    swRouF = 0.06;
    swEmC += swBlue * (0.18 + (1.1 + 1.6 * swFacet) * swBreath * swCel);
    swEmF += swRed * (1.15 + 1.2 * swFacet) * swFlick * swPulse;
    swEnvGain = 0.6;
  } else if (swPart < 4.5) {
    // ---------------------------------------------------------------- scabbard
    float swGold = max(1.0 - step(0.07, swT), max(1.0 - step(0.012, abs(swT - 0.48)), step(0.9, swT)));
    float swInlay = (1.0 - smoothstep(0.06, 0.12, swAU)) * step(0.1, swT) * step(swT, 0.88) * (1.0 - swGold);
    float swStar = pow(chNoise(swP * 240.0), 8.0) * (1.0 - swGold);
    swColC = mix(vec3(0.76, 0.8, 0.9), vec3(1.0, 0.74, 0.33), swGold);
    swMetC = mix(0.35, 1.0, swGold);
    swRouC = mix(0.28, 0.24, swGold);
    swColF = mix(vec3(0.025, 0.02, 0.026), vec3(0.075, 0.058, 0.055), swGold);
    swMetF = mix(0.45, 0.9, swGold);
    swRouF = mix(0.22, 0.32, swGold);
    swEmC += swBlue * (swInlay * 0.55 + swStar * 0.8) * swCel;
    swEmF += swRed * (swInlay * 0.75 * swFlick * swPulse + swCrk * 1.2);
  } else {
    // ---------------------------------------------------------------- fallen spikes
    swColC = swColF = vec3(0.045, 0.04, 0.05);
    swMetC = swMetF = 0.8;
    swRouC = swRouF = 0.18;
    swEmF += swRed * smoothstep(0.45, 1.0, swT) * 0.8 * swFlick * swPulse;
    swEmC = swEmF;
  }
  diffuseColor.rgb = mix(swColC, swColF, swM);
  totalEmissiveRadiance += mix(swEmC, swEmF, swM) + swRed * swFront * 1.6;
  float swMetal = mix(swMetC, swMetF, swM);
  float swRough = mix(swRouC, swRouF, swM);
`

const FRAGMENT_NORMAL = /* glsl */ `
  metalnessFactor = swMetal;
  roughnessFactor = swRough;
`

const FRAGMENT_LIGHT = /* glsl */ `
#if defined( RE_IndirectSpecular )
  {
    vec3 swWN = inverseTransformDirection( geometryNormal, viewMatrix );
    vec3 swWV = inverseTransformDirection( geometryViewDir, viewMatrix );
    vec3 swR = reflect( -swWV, swWN );
    float swRo = material.roughness;
    float swBlur = 0.06 + swRo * 0.9;
    float swSunSide = saturate( dot( normalize( swR.xz + 1e-4 ), normalize( uSunDirection.xz + 1e-4 ) ) * 0.5 + 0.5 );
    vec3 swHor = mix( uSkyHorizon, uSkyHorizonSun, swSunSide * swSunSide );
    vec3 swSky = mix( swHor, uSkyZenith, smoothstep( 0.0, 0.5 + swBlur, swR.y ) );
    vec3 swGround = uAmbientGround * 0.5 + uSkyGround * 0.3;
    vec3 swEnv = mix( swGround, swSky, smoothstep( -swBlur * 0.5, swBlur * 0.5 + 0.02, swR.y ) );
    swEnv += uSunGlow * pow( saturate( dot( swR, uSunDirection ) ), mix( 48.0, 4.0, swRo ) ) * 0.35;
    swEnv += uMoonGlow * pow( saturate( dot( swR, uMoonDirection ) ), mix( 48.0, 4.0, swRo ) ) * 0.35;
    radiance += swEnv * swEnvGain;
  }
#endif
`

export function createSwordMaterial(ctx: PartContext): GardenMaterialSet<MeshStandardMaterial> {
  return createCharacterMaterial(ctx, {
    name: 'character-sword',
    params: { color: 0xffffff, metalness: 1, roughness: 0.2 },
    vertexPars: VERTEX_PARS,
    vertexObject: VERTEX_OBJECT,
    fragmentPars: FRAGMENT_PARS,
    fragmentColor: FRAGMENT_COLOR,
    fragmentNormal: FRAGMENT_NORMAL,
    fragmentLight: FRAGMENT_LIGHT,
  })
}
