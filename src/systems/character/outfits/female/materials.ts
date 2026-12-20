import { DoubleSide, type MeshStandardMaterial } from 'three'
import type { GardenMaterialSet } from '../../../../shaders/materials/gardenMaterial'
import { createCharacterMaterial } from '../../characterMaterial'
import type { PartContext } from '../../types'

/**
 * Female outfit materials (built once; both forms come from the character uniforms).
 *
 * fabric  aFab = (kind 0 ivory dress | 1 pale-blue layer | 2 silver sheer (cape) | 3 boot leather,
 *                 distance to the embroidered edge (m), position along that edge (m), random)
 *         aFx  = (s along the piece (m), visible length celestial, visible length fallen, taper (0 = static))
 *         aOff = collapse offset (vertex - centre line): pieces shorten by collapsing their width
 *                (works identically in the shadow pass)
 * metal   aFab = (kind 0 gold ornament | 1 dark armour (fallen only) | 2 silver trim | 3 boot/glove plate, seed)
 *         aFx  = (pivot xyz, appear threshold: < 0 always, 0..1 grows in with uChArmor, >= 2 celestial only)
 * gem     aFab = (kind 0 small gem | 1 pendant crystal | 2 star ornament, seed); aFx as metal
 * hair    aFab = (s along strand (m), full length, across -1..1, random); aFx as fabric
 */

const GROW_VERTEX_PARS = /* glsl */ `
attribute vec4 aFab;
attribute vec4 aFx;
attribute vec3 aOff;
varying vec4 vFab;
varying vec4 vFx;
`

const GROW_VERTEX = /* glsl */ `
  vFab = aFab;
  vFx = aFx;
  if (aFx.w > 0.0) {
    float fgL = mix(aFx.y, aFx.z, uChGrow);
    float fgK = sqrt(clamp((fgL - aFx.x) / aFx.w, 0.0, 1.0));
    transformed -= aOff * (1.0 - fgK);
  }
`

const APPEAR_VERTEX_PARS = /* glsl */ `
attribute vec4 aFab;
attribute vec4 aFx;
attribute vec3 aOff;
varying vec4 vFab;
varying float vAppear;
`

const APPEAR_VERTEX = /* glsl */ `
  vFab = aFab;
  vAppear = 1.0;
  if (aFx.w > -0.5) {
    float fmTh = aFx.w >= 1.5 ? aFx.w - 2.0 : aFx.w;
    float fmS = smoothstep(fmTh, fmTh + 0.28, uChArmor);
    if (aFx.w >= 1.5) fmS = 1.0 - fmS;
    vAppear = fmS;
    transformed = mix(aFx.xyz, transformed, fmS);
  }
`

const FABRIC_PARS = /* glsl */ `
varying vec4 vFab;
varying vec4 vFx;
float fgMetal = 0.0;
float fgRough = 0.8;
float fgStar(vec2 p) {
  p = abs(p);
  float d = sqrt(p.x) + sqrt(p.y);
  return 1.0 - smoothstep(0.5, 0.62, d);
}
`

const FABRIC_COLOR = /* glsl */ `
  {
    float fgKind = vFab.x;
    float fgC = chSpreadMask(vChSpread, vChLocal);
    float fgE = chSpreadEdge(vChSpread, vChLocal);
    vec3 fgBlue = vec3(0.3, 0.56, 0.56);
    vec3 fgTeal = vec3(0.035, 0.17, 0.19);
    vec3 fgCel = fgKind < 0.5 ? vec3(0.93, 0.9, 0.83) : (fgKind < 1.5 ? fgBlue : (fgKind < 2.5 ? vec3(0.9, 0.9, 0.87) : (fgKind < 3.5 ? vec3(0.86, 0.84, 0.8) : vec3(0.95, 0.94, 0.9))));
    vec3 fgFal = fgKind < 0.5 ? vec3(0.02, 0.018, 0.022) : (fgKind < 1.5 ? vec3(0.3, 0.012, 0.028) : (fgKind < 2.5 ? vec3(0.07, 0.004, 0.012) : vec3(0.022, 0.02, 0.026)));
    if (!gl_FrontFacing) {
      fgCel = mix(fgCel, fgTeal * 2.2, 0.55);
      fgFal = vec3(0.2, 0.008, 0.02);
    }
    float fgN = chFbm(vChLocal * vec3(18.0, 5.0, 18.0) + vFab.w * 13.0);
    fgCel *= 0.9 + 0.16 * fgN;
    fgFal *= 0.75 + 0.5 * fgN;
    float fgBand = smoothstep(0.55, 0.78, chNoise(vec3(vChLocal.x * 6.0, vChLocal.y * 20.0, vChLocal.z * 6.0) + vFab.w * 5.0));
    fgFal = mix(fgFal, vec3(0.3, 0.012, 0.03), fgBand * 0.45 * step(fgKind, 0.5));
    // embroidered border: two gold rules, a scroll wave and star motifs
    float fgEmb = 0.0;
    float fgTealM = 0.0;
    float fgD = vFab.y;
    if (vFx.w > 0.0) fgD = min(fgD, mix(vFx.y, vFx.z, uChGrow) - vFx.x);
    if (fgKind > 3.5) {
      // collar: dark teal edging + a gold trim line inside it
      fgTealM = 1.0 - smoothstep(0.0056, 0.0068, fgD);
      fgEmb = 1.0 - smoothstep(0.0006, 0.0013, abs(fgD - 0.0079));
    } else if (fgD < 0.07) {
      float fgL1 = 1.0 - smoothstep(0.0012, 0.003, abs(fgD - 0.01));
      float fgL2 = 1.0 - smoothstep(0.001, 0.0025, abs(fgD - 0.052));
      float fgPh = vFab.z * 6.2831853 * 16.0;
      float fgWv = 1.0 - smoothstep(0.0009, 0.0026, abs(fgD - (0.031 + 0.011 * sin(fgPh))));
      vec2 fgSc = vec2(fract(vFab.z * 16.0 + 0.25) - 0.5, (fgD - 0.031) / 0.026);
      float fgSt = fgStar(fgSc * 1.7);
      fgEmb = max(max(fgL1, fgL2), max(fgWv * 0.85, fgSt));
    }
    // constellations: scattered stars of different sizes
    vec3 fgCp = vChLocal * 15.0 + vFab.w * 3.1;
    vec3 fgCell = floor(fgCp);
    float fgH = chHash(fgCell);
    vec3 fgF = fract(fgCp) - 0.5;
    float fgDot = step(0.8, fgH) * (1.0 - smoothstep(0.015, 0.05 + 0.06 * fract(fgH * 13.0), length(fgF)));
    fgEmb = max(fgEmb, fgDot * step(fgKind, 1.5));
    vec3 fgGold = vec3(1.0, 0.76, 0.34);
    vec3 fgCol = mix(fgCel, fgFal, fgC);
    fgCol = mix(fgCol, mix(fgTeal, vec3(0.07, 0.008, 0.03), fgC), fgTealM);
    fgCol = mix(fgCol, mix(fgGold, vec3(0.13, 0.085, 0.04), fgC), fgEmb);
    diffuseColor.rgb = fgCol;
    fgMetal = fgEmb * 0.35;
    fgRough = mix(mix(0.8, 0.5, fgC), 0.3, fgEmb);
    float fgR = 1.0 - abs(chNoise(vChLocal * vec3(20.0, 30.0, 20.0) + 3.0) * 2.0 - 1.0);
    float fgCrack = smoothstep(0.968, 0.992, fgR) * smoothstep(0.42, 0.72, chNoise(vChLocal * 3.3 + 7.0));
    float fgPulse = 0.7 + 0.3 * sin(uChTime * 1.7 + vChLocal.y * 6.0);
    vec3 fgCrim = vec3(1.0, 0.08, 0.05);
    totalEmissiveRadiance += fgCrim * (fgCrack * 0.9 + fgEmb * 0.18 + fgBand * 0.03) * uChCracks * fgC * fgPulse;
    totalEmissiveRadiance += fgCrim * fgE * 2.2;
    totalEmissiveRadiance += fgGold * fgDot * (1.0 - fgC) * 0.3 * (0.6 + 0.4 * sin(uChTime * 2.0 + fgH * 40.0));
    if (vFx.w > 0.0) {
      float fgLen = mix(vFx.y, vFx.z, uChGrow);
      float fgRag = chNoise(vChLocal * 30.0 + vFab.w * 9.0) * mix(0.025, 0.12, uChGrow);
      if (vFx.x > fgLen - fgRag) discard;
    }
  }
`

const FABRIC_NORMAL = /* glsl */ `
  metalnessFactor = fgMetal;
  roughnessFactor = fgRough;
`

const METAL_PARS = /* glsl */ `
varying vec4 vFab;
varying float vAppear;
float fmRough = 0.3;
float fmMetal = 0.5;
`

const METAL_COLOR = /* glsl */ `
  {
    float fmK = vFab.x;
    float fmC = chSpreadMask(vChSpread, vChLocal);
    float fmE = chSpreadEdge(vChSpread, vChLocal);
    float fmFil = 1.0 - abs(chNoise(vChLocal * 55.0 + vFab.y * 7.0) * 2.0 - 1.0);
    float fmEng = smoothstep(0.8, 0.94, fmFil);
    vec3 fmGold = vec3(1.0, 0.77, 0.36);
    vec3 fmSilver = vec3(0.86, 0.88, 0.94);
    vec3 fmDarkSilver = vec3(0.4, 0.41, 0.47);
    vec3 fmBlack = vec3(0.045, 0.045, 0.055);
    // kinds: 0 gold (fallen: blackened gold), 1 dark armour, 2 silver trim, 3 plate, 4 flower gold (fallen: black metal)
    vec3 fmCel = fmK < 0.5 ? fmGold : (fmK < 1.5 ? fmBlack : (fmK < 2.5 ? fmSilver : (fmK < 3.5 ? mix(fmSilver, fmGold, 0.35) : fmGold)));
    vec3 fmFal = fmK < 0.5 ? vec3(0.15, 0.1, 0.055) : (fmK > 3.5 ? vec3(0.03, 0.026, 0.036) : fmBlack * 1.3);
    fmFal = mix(fmFal, fmDarkSilver, fmEng * step(0.5, fmK) * 0.8);
    fmCel = mix(fmCel, fmCel * 0.7, fmEng * 0.5);
    float fmMix = (fmK > 0.5 && fmK < 1.5) ? 1.0 : fmC;
    diffuseColor.rgb = mix(fmCel, fmFal, fmMix);
    fmRough = mix(0.3, 0.36, fmMix) + fmEng * 0.12;
    fmMetal = mix(0.5, 0.72, fmMix);
    float fmCrack = smoothstep(0.97, 0.993, 1.0 - abs(chNoise(vChLocal * vec3(22.0, 32.0, 22.0) + 1.3) * 2.0 - 1.0)) * smoothstep(0.4, 0.7, chNoise(vChLocal * 4.0 + 2.0));
    vec3 fmCrim = vec3(1.0, 0.07, 0.04);
    totalEmissiveRadiance += fmCrim * (fmCrack * 1.1 + fmEng * 0.08) * uChCracks * fmMix * (0.7 + 0.3 * sin(uChTime * 2.3 + vChLocal.y * 9.0));
    totalEmissiveRadiance += fmCrim * fmE * 2.0;
    totalEmissiveRadiance += fmCrim * (1.0 - vAppear) * 3.0 * step(0.001, vAppear);
  }
`

const METAL_NORMAL = /* glsl */ `
  metalnessFactor = fmMetal;
  roughnessFactor = fmRough;
`

const GEM_PARS = /* glsl */ `
varying vec4 vFab;
varying float vAppear;
`

const GEM_COLOR = /* glsl */ `
  {
    float fjK = vFab.x;
    float fjC = chSpreadMask(vChSpread, vChLocal);
    // kinds: 0 small teal gem, 1 pendant crystal, 2 star ornament, 3 ruby, 4 teal (brooch)
    vec3 fjCel = fjK < 0.5 ? vec3(0.25, 0.75, 0.72) : (fjK < 1.5 ? vec3(0.72, 0.92, 1.0) : (fjK < 2.5 ? vec3(1.0, 0.86, 0.58) : (fjK < 3.5 ? vec3(0.95, 0.08, 0.14) : vec3(0.08, 0.62, 0.58))));
    float fjVein = chNoise(vChLocal * 90.0 + vFab.y * 11.0);
    vec3 fjFal = mix(vec3(0.05, 0.0, 0.01), vec3(0.95, 0.03, 0.06), smoothstep(0.35, 0.8, fjVein));
    diffuseColor.rgb = mix(fjCel * 0.55, fjFal * 0.4, fjC);
    float fjTw = 0.75 + 0.25 * sin(uChTime * 3.1 + vFab.y * 17.0);
    float fjGlow = fjK > 0.5 && fjK < 1.5 ? 1.1 * uChPendant : (fjK > 2.5 ? 0.55 : (fjK > 1.5 ? 0.9 : 0.75));
    totalEmissiveRadiance += mix(fjCel * fjGlow * fjTw, fjFal * (fjK > 0.5 && fjK < 1.5 ? 2.2 * max(uChPendant, 0.35) : 1.3) * (0.7 + 0.3 * sin(uChTime * 1.4)), fjC);
    totalEmissiveRadiance += vec3(1.0, 0.07, 0.04) * (1.0 - vAppear) * 2.5 * step(0.001, vAppear);
  }
`

const HAIR_PARS = /* glsl */ `
varying vec4 vFab;
varying vec4 vFx;
vec3 fhT = vec3(0.0, 1.0, 0.0);
`

const HAIR_COLOR = /* glsl */ `
  {
    float fhS = vFab.x;
    float fhRnd = vFab.w;
    float fhL = vFx.w > 0.0 ? mix(vFx.y, vFx.z, uChGrow) : vFab.y;
    float fhTip = clamp(fhS / max(fhL, 0.01), 0.0, 1.0);
    // static pieces (cap, braid): aFx.x = ambient occlusion
    float fhAO = vFx.w > 0.0 ? 0.0 : clamp(vFx.x, 0.0, 0.8);
    float fhStreak = chNoise(vec3(vFab.z * 7.0 + fhRnd * 40.0, fhS * 1.2, fhRnd * 7.0));
    float fhFine = chNoise(vec3(vFab.z * 34.0 + fhRnd * 17.0, fhS * 3.0, 1.0));
    // celestial: midnight purple, deep indigo roots / underside, soft lavender toward the wavy ends
    vec3 fhCel = mix(vec3(0.034, 0.016, 0.05), vec3(0.075, 0.036, 0.098), smoothstep(0.45, 0.85, fhStreak));
    float fhEnds = smoothstep(0.42, 0.95, fhTip) * smoothstep(0.28, 0.55, fhS);
    fhCel = mix(fhCel, vec3(0.25, 0.155, 0.37), fhEnds * (0.35 + 0.45 * fhStreak));
    fhCel = mix(vec3(0.016, 0.009, 0.03), fhCel, smoothstep(0.0, 0.12, fhS));
    fhCel *= 0.8 + 0.3 * fhFine;
    // fallen: black / midnight purple, violet undertone, crimson strands
    vec3 fhFal = mix(vec3(0.009, 0.006, 0.016), vec3(0.05, 0.02, 0.085), smoothstep(0.35, 0.8, fhStreak) * 0.7);
    fhFal = mix(fhFal, vec3(0.26, 0.012, 0.04), smoothstep(0.72, 0.92, fhStreak) * 0.32);
    fhFal *= 0.7 + 0.55 * fhFine;
    vec3 fhCol = mix(fhCel, fhFal, uChHair);
    if (!gl_FrontFacing) fhCol *= vec3(0.6, 0.5, 0.78);
    fhCol *= 1.0 - fhAO;
    float fhFade = smoothstep(fhL - 0.3, fhL, fhS) * uChHair * step(0.0001, vFx.w);
    fhCol = mix(fhCol, vec3(0.0), fhFade * 0.92);
    if (fhFade > 0.2) {
      float fhSm = chFbm(vChLocal * 10.0 + vec3(0.0, uChTime * 0.3, fhRnd));
      if (fhSm < fhFade * 0.8 - 0.1) discard;
    }
    diffuseColor.rgb = fhCol;
    totalEmissiveRadiance += vec3(0.5, 0.02, 0.05) * 0.25 * smoothstep(0.62, 0.92, fhStreak) * uChHair * (0.6 + 0.4 * sin(uChTime * 0.9 + fhRnd * 6.0));
    vec3 fhPx = dFdx(-vViewPosition);
    vec3 fhPy = dFdy(-vViewPosition);
    vec3 fhTv = fhPx * dFdx(fhS) + fhPy * dFdy(fhS);
    fhT = dot(fhTv, fhTv) > 1e-14 ? normalize(fhTv) : vec3(0.0, 1.0, 0.0);
  }
`

const HAIR_LIGHT = /* glsl */ `
  {
    vec3 fhH = normalize(directLight.direction + geometryViewDir);
    float fhD1 = dot(fhT, fhH);
    // crisp anime highlight band (thresholded Kajiya-Kay, no glossy lobe)
    float fhBand = smoothstep(0.45, 0.6, pow(sqrt(max(1.0 - fhD1 * fhD1, 0.0)), 60.0));
    vec3 fhT2 = normalize(fhT + geometryNormal * 0.3);
    float fhD2 = dot(fhT2, fhH);
    float fhSpec2 = pow(sqrt(max(1.0 - fhD2 * fhD2, 0.0)), 18.0);
    float fhAtt = saturate(dot(geometryNormal, directLight.direction) * 0.6 + 0.4);
    vec3 fhC1 = mix(vec3(0.7, 0.6, 0.95), vec3(0.32, 0.16, 0.42), uChHair) * 0.22;
    vec3 fhC2 = mix(vec3(0.4, 0.27, 0.75), vec3(0.34, 0.03, 0.12), uChHair) * 0.12;
    reflectedLight.directSpecular += directLight.color * (fhC1 * fhBand + fhC2 * fhSpec2) * fhAtt;
  }
`

export interface FemaleMaterials {
  fabric: GardenMaterialSet<MeshStandardMaterial>
  metal: GardenMaterialSet<MeshStandardMaterial>
  gem: GardenMaterialSet<MeshStandardMaterial>
  hair: GardenMaterialSet<MeshStandardMaterial>
  dispose(): void
}

export function createFemaleMaterials(ctx: PartContext): FemaleMaterials {
  const fabric = createCharacterMaterial(ctx, {
    name: 'ch-female-fabric',
    params: { color: 0xffffff, roughness: 0.8, metalness: 0, side: DoubleSide },
    vertexPars: GROW_VERTEX_PARS,
    vertexObject: GROW_VERTEX,
    fragmentPars: FABRIC_PARS,
    fragmentColor: FABRIC_COLOR,
    fragmentNormal: FABRIC_NORMAL,
    translucency: 0.35,
  })
  const metal = createCharacterMaterial(ctx, {
    name: 'ch-female-metal',
    params: { color: 0xffffff, roughness: 0.3, metalness: 1 },
    vertexPars: APPEAR_VERTEX_PARS,
    vertexObject: APPEAR_VERTEX,
    fragmentPars: METAL_PARS,
    fragmentColor: METAL_COLOR,
    fragmentNormal: METAL_NORMAL,
  })
  const gem = createCharacterMaterial(ctx, {
    name: 'ch-female-gem',
    params: { color: 0xffffff, roughness: 0.12, metalness: 0.1, flatShading: true },
    vertexPars: APPEAR_VERTEX_PARS,
    vertexObject: APPEAR_VERTEX,
    fragmentPars: GEM_PARS,
    fragmentColor: GEM_COLOR,
  })
  const hair = createCharacterMaterial(ctx, {
    name: 'ch-female-hair',
    params: { color: 0xffffff, roughness: 0.78, metalness: 0, side: DoubleSide },
    vertexPars: GROW_VERTEX_PARS,
    vertexObject: GROW_VERTEX,
    fragmentPars: HAIR_PARS,
    fragmentColor: HAIR_COLOR,
    fragmentLight: HAIR_LIGHT,
    translucency: 0.25,
  })
  return {
    fabric,
    metal,
    gem,
    hair,
    dispose() {
      fabric.dispose()
      metal.dispose()
      gem.dispose()
      hair.dispose()
    },
  }
}
