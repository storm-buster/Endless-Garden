import { Color, Vector3, Vector4 } from 'three'
import type { PartContext } from '../types'
import { createCharacterMaterial } from '../characterMaterial'
import type { FaceFrame } from './head'

/** per-character face uniforms (written by the body part's update) */
export function createFaceUniforms(f: FaceFrame) {
  return {
    uBdFace: { value: new Vector4(0, 0.25, 0, 0) }, // blink, smile, stern, mouthOpen
    uBdHeadC: { value: f.c.clone() },
    uBdHeadS: { value: f.s },
    uBdEye: { value: new Vector4(f.eye.x, f.eye.y, f.eye.z, f.r) },
    uBdAlm: { value: new Vector4(f.w, f.hu, f.hl, f.tilt) },
    uBdFem: { value: f.female ? 1 : 0 },
  }
}
export type FaceUniforms = ReturnType<typeof createFaceUniforms>

const FACE_PARS = /* glsl */ `
uniform vec4 uBdFace;
uniform vec3 uBdHeadC;
uniform float uBdHeadS;
uniform vec4 uBdEye;
uniform vec4 uBdAlm;
uniform float uBdFem;
float bdG(vec2 p) { return exp(-dot(p, p)); }
`

const SKIN_COLOR = /* glsl */ `
{
  vec3 hp = (vChLocal - uBdHeadC) / uBdHeadS;
  float X = abs(hp.x);
  float onHead = step(-0.12, hp.y) * step(length(hp), 0.16);
  float front = smoothstep(-0.035, -0.068, hp.z) * onHead;
  vec3 skin = diffuseColor.rgb;
  // fallen: paler, cooler complexion
  float lum = dot(skin, vec3(0.3, 0.55, 0.15));
  skin = mix(skin, vec3(0.86, 0.85, 0.9) * lum * 1.08, uChCorrupt * 0.5);
  // blush, nose, lips
  float blush = bdG(vec2((X - 0.036) / 0.013, (hp.y + 0.027) / 0.01)) * front;
  skin = mix(skin, skin * vec3(1.06, 0.88, 0.88) + vec3(0.03, 0.0, 0.01), blush * mix(0.28, 0.38, uBdFem) * (1.0 - uChCorrupt * 0.8));
  float noseSide = bdG(vec2((X - 0.0075) / 0.0035, (hp.y + 0.02) / 0.013)) * front;
  float noseTip = bdG(vec2(X / 0.006, (hp.y + 0.031) / 0.005)) * front;
  skin *= 1.0 - 0.07 * noseSide;
  skin = mix(skin, skin * vec3(1.03, 0.86, 0.84), noseTip * 0.35);
  float upL = 1.0 - smoothstep(0.75, 1.05, length(vec2(X / 0.0195, (hp.y + 0.0508) / mix(0.0056, 0.0062, uBdFem))));
  float loL = 1.0 - smoothstep(0.75, 1.05, length(vec2(X / 0.0165, (hp.y + 0.0615) / mix(0.0062, 0.007, uBdFem))));
  float lips = max(upL, loL) * front;
  vec3 lipCol = mix(vec3(0.78, 0.42, 0.42), vec3(0.86, 0.38, 0.45), uBdFem);
  lipCol = mix(lipCol, vec3(0.38, 0.1, 0.16), uChCorrupt * 0.7);
  skin = mix(skin, skin * lipCol / max(0.4, lum) * 0.85, lips * mix(0.3, 0.6, uBdFem));
  float mline = (1.0 - smoothstep(0.0003, 0.0009 + uBdFace.w * 0.0018, abs(hp.y + 0.0562))) * (1.0 - smoothstep(0.016, 0.021, X)) * front;
  skin = mix(skin, vec3(0.28, 0.09, 0.1), mline * (0.55 + 0.45 * uBdFace.w));
  // eyes: liner / lashes along the almond, lid interior
  float u = (X - uBdEye.x) / uBdAlm.x;
  float uc = clamp(u, -1.0, 1.0);
  float bb = max(1.0 - uc * uc, 0.0);
  float up = uBdAlm.w * uc + uBdAlm.y * pow(bb, 0.55) * (1.0 - 0.15 * uc);
  float lo = uBdAlm.w * uc - uBdAlm.z * pow(bb, 0.8) * (1.0 + 0.1 * uc);
  float v = hp.y - uBdEye.y;
  float eyeZone = front * step(abs(u), 1.6) * step(abs(v), 0.02);
  float inside = step(lo, v) * step(v, up) * step(abs(u), 1.0);
  vec3 liner = mix(vec3(0.13, 0.12, 0.17), vec3(0.05, 0.02, 0.03), uChCorrupt);
  float th = mix(0.0006, 0.0016, smoothstep(-0.6, 1.0, u)) * mix(1.0, 1.35, uBdFem);
  float dv = v - up;
  float wing = uBdFem * smoothstep(0.85, 1.0, u) * (1.0 - smoothstep(1.0, 1.32, u)) * (1.0 - smoothstep(0.0, 0.0011, abs(v - (up + (u - 0.9) * 0.0055))));
  float upperLine = (1.0 - smoothstep(th * 0.55, th, dv)) * step(-0.00005, dv) * (1.0 - smoothstep(1.0, 1.12, abs(u)));
  float lowerLine = (1.0 - smoothstep(0.0, 0.0006, lo - v)) * step(v, lo) * smoothstep(-0.6, 0.9, u) * (1.0 - smoothstep(0.95, 1.05, abs(u)));
  float crease = bdG(vec2(u * 0.9, (dv - 0.0034) / 0.0006)) * (1.0 - smoothstep(0.8, 1.1, abs(u)));
  vec3 lid = skin * vec3(0.95, 0.9, 0.92);
  float closedLash = 1.0 - smoothstep(0.0006, 0.0016, v - lo);
  float topWall = 1.0 - smoothstep(0.0, 0.0016, up - v);
  vec3 inCol = mix(lid, liner, max(closedLash * smoothstep(-0.9, 0.2, u), topWall));
  vec3 eyeCol = mix(skin, inCol, inside);
  eyeCol = mix(eyeCol, liner, max(upperLine, wing) * (1.0 - inside));
  eyeCol = mix(eyeCol, liner * 1.6 + 0.05, lowerLine * 0.45 * (1.0 - inside));
  eyeCol *= 1.0 - crease * 0.12 * (1.0 - inside);
  skin = mix(skin, eyeCol, eyeZone);
  // eyebrows: silver-white (midnight in the fallen form)
  float ub = (X - 0.011) / 0.038;
  float arch = mix(0.0042, 0.0062, uBdFem);
  float yb = uBdEye.y + mix(0.0165, 0.0185, uBdFem) + arch * sin(clamp(ub, 0.0, 1.0) * 2.7) - 0.003 * ub;
  float bth = mix(0.0034, 0.0022, uBdFem) * mix(1.0, 0.45, smoothstep(0.2, 1.0, ub));
  float strands = 0.75 + 0.25 * sin((hp.x * 900.0 + hp.y * 2200.0));
  float brow = (1.0 - smoothstep(bth * 0.45, bth, abs(hp.y - yb))) * smoothstep(-0.05, 0.1, ub) * (1.0 - smoothstep(0.9, 1.04, ub)) * front * strands;
  vec3 browCol = mix(vec3(0.74, 0.76, 0.86), vec3(0.05, 0.02, 0.04), uChHair);
  float browSh = (1.0 - smoothstep(bth * 0.5, bth * 2.2, abs(hp.y - yb + bth * 0.6))) * smoothstep(-0.05, 0.1, ub) * (1.0 - smoothstep(0.9, 1.04, ub)) * front;
  skin *= 1.0 - 0.06 * browSh;
  skin = mix(skin, browCol, brow * 0.85);
  // fallen: veins (corruption front), dark markings + fine veins on the right side of the face, cracks around the eyes
  float bdSm = chSpreadMask(vChSpread, vChLocal);
  float vn = 1.0 - smoothstep(0.0, 0.03, abs(chFbm(vChLocal * 34.0) - 0.5));
  float vn2 = 1.0 - smoothstep(0.0, 0.025, abs(chFbm(vChLocal * 71.0 + 3.1) - 0.5));
  float side = smoothstep(-0.004, 0.02, hp.x);
  float faceSide = side * onHead * smoothstep(-0.02, -0.05, hp.z);
  float veins = bdSm * (vn * 0.35 + faceSide * (vn * 0.6 + vn2 * 0.5)) * uChCorrupt;
  vec3 veinCol = vec3(0.17, 0.03, 0.09);
  skin = mix(skin, veinCol, clamp(veins, 0.0, 0.85));
  float streak = 0.0;
  for (int i = 0; i < 2; i++) {
    float u0 = 0.15 + float(i) * 0.45;
    float dvl = lo - v;
    streak += (1.0 - smoothstep(0.0, 0.07, abs(u - u0 - dvl * 9.0))) * smoothstep(0.0, 0.002, dvl) * (1.0 - smoothstep(0.006, 0.022, dvl));
  }
  float marks = streak * faceSide * bdSm * uChCorrupt * front;
  skin = mix(skin, vec3(0.1, 0.02, 0.06), clamp(marks, 0.0, 0.8));
  float re = length(vec2(X - uBdEye.x, (hp.y - uBdEye.y) * 1.25));
  float ring = smoothstep(0.012, 0.0155, re) * (1.0 - smoothstep(0.017, 0.03, re)) * front;
  float ck = 1.0 - smoothstep(0.0, 0.05, abs(chNoise(hp * 520.0 + uChSeed) - 0.5));
  float cracks = ck * ring * uChEyes * mix(0.45, 1.0, side) * (1.0 - inside);
  skin = mix(skin, vec3(0.2, 0.02, 0.03), cracks * 0.6);
  float bdPulse = 0.75 + 0.25 * sin(uChTime * 2.3 + hp.x * 40.0);
  totalEmissiveRadiance += vec3(1.0, 0.1, 0.06) * cracks * 1.4 * bdPulse;
  totalEmissiveRadiance += vec3(0.6, 0.03, 0.05) * veins * 0.12 * uChEyes;
  diffuseColor.rgb = skin;
}
`

const SKIN_LIGHT = /* glsl */ `
#if ( NUM_DIR_LIGHTS > 0 ) || ( NUM_SUN_LIGHTS > 0 )
{
  float bdNL = dot(geometryNormal, directLight.direction);
  float bdWrap = saturate((bdNL + 0.45) / 1.45) - saturate(bdNL);
  reflectedLight.directDiffuse += directLight.color * material.diffuseColor * vec3(0.62, 0.24, 0.16) * bdWrap * 0.3;
}
#endif
`

export function createSkinMaterial(ctx: PartContext, face: FaceUniforms) {
  const female = ctx.gender === 'female'
  return createCharacterMaterial(ctx, {
    name: 'ch-body-skin',
    params: { color: new Color(female ? '#f7e0d4' : '#f1d8c8'), roughness: 0.55, metalness: 0 },
    translucency: 0.12,
    uniforms: face,
    fragmentPars: FACE_PARS,
    fragmentColor: SKIN_COLOR,
    fragmentRoughness: /* glsl */ `
      {
        vec3 hpR = (vChLocal - uBdHeadC) / uBdHeadS;
        float lipsR = 1.0 - smoothstep(0.6, 1.1, length(vec2(abs(hpR.x) / 0.019, (hpR.y + 0.056) / 0.011)));
        roughnessFactor = mix(roughnessFactor, 0.36, lipsR * step(hpR.z, -0.06));
      }
    `,
    fragmentLight: SKIN_LIGHT,
  })
}

const EYE_PARS = /* glsl */ `
uniform vec4 uBdEyeM;
uniform vec3 uBdIrisA;
uniform vec3 uBdIrisB;
uniform float uBdIrisR;
float bdIris;
`

const EYE_COLOR = /* glsl */ `
{
  float sx = vChLocal.x < 0.0 ? -1.0 : 1.0;
  vec3 q = normalize(vChLocal - vec3(sx * uBdEyeM.x, uBdEyeM.y, uBdEyeM.z));
  float fr = -q.z;
  vec2 pp = vec2(q.x * sx, q.y);
  float r = length(pp) / sin(uBdIrisR);
  float iris = (1.0 - smoothstep(0.94, 1.0, r)) * step(0.0, fr);
  bdIris = iris;
  float ang = atan(pp.y, pp.x);
  // sclera with the soft shadow of the upper lid
  vec3 sclera = vec3(0.93, 0.94, 0.97);
  float lidSh = smoothstep(-0.15, 0.7, q.y);
  sclera = mix(sclera, vec3(0.62, 0.66, 0.8), lidSh * 0.55);
  sclera = mix(sclera, vec3(0.9, 0.78, 0.8), smoothstep(0.55, 0.9, abs(pp.x)) * 0.5);
  sclera = mix(sclera, vec3(0.45, 0.3, 0.32), uChEyes * 0.35);
  // iris: a small night sky
  float pupilR = mix(0.3, 0.38, uChEyes);
  float pupil = 1.0 - smoothstep(pupilR - 0.035, pupilR, r);
  float fib = chNoise(vec3(ang * 10.0, r * 3.0, 1.7)) * 0.55 + chNoise(vec3(ang * 27.0, r * 6.0, 4.1)) * 0.45;
  vec3 ic = mix(uBdIrisA, uBdIrisB, smoothstep(0.3, 0.98, r));
  ic *= 0.7 + 0.6 * fib;
  float neb = chFbm(vec3(pp * 6.0, uChSeed * 3.0 + uChTime * 0.05));
  ic = mix(ic, uBdIrisB * 0.6 + vec3(0.05, 0.02, 0.12), smoothstep(0.45, 0.75, neb) * smoothstep(0.45, 0.85, r) * 0.6);
  ic *= 1.0 - 0.8 * smoothstep(0.8, 0.98, r);
  ic *= 1.0 - 0.45 * lidSh;
  float haloX = (r - pupilR - 0.07) / 0.06;
  float halo = exp(-haloX * haloX);
  vec2 sc = vec2(ang / 6.2831853 * 28.0, r * 7.0);
  vec2 ci = floor(sc);
  vec2 cf = fract(sc);
  float h1 = chHash(vec3(ci, 3.0));
  float h2 = chHash(vec3(ci, 7.0));
  float h3 = chHash(vec3(ci, 11.0));
  float sd = length((cf - vec2(0.2 + 0.6 * h1, 0.2 + 0.6 * h2)) * vec2(1.0, 0.75));
  float tw = 0.5 + 0.5 * sin(uChTime * (1.6 + 3.2 * h3) + h1 * 6.2831);
  float star = step(0.5, h3) * (1.0 - smoothstep(0.0, 0.17, sd)) * tw * step(pupilR + 0.04, r) * step(r, 0.88);
  // fallen: darkened iris, black/red energy swirl, crimson pupil
  float sw = chNoise(vec3(ang * 3.0 + r * 7.0 - uChTime * 0.7, r * 5.0, 2.0));
  float swirl = smoothstep(0.5, 0.85, sw);
  vec3 fallen = vec3(0.03, 0.008, 0.015) + vec3(0.5, 0.02, 0.03) * swirl;
  vec3 irisCol = mix(ic, fallen, uChEyes);
  vec3 pupilCol = mix(vec3(0.01, 0.012, 0.03), vec3(0.6, 0.02, 0.02), uChEyes);
  vec3 col = mix(sclera, irisCol, iris);
  col = mix(col, pupilCol, pupil * iris);
  diffuseColor.rgb = col;
  float cel = (1.0 - uChEyes);
  totalEmissiveRadiance += ic * iris * (1.0 - pupil) * 0.22 * cel * (0.6 + 0.4 * uChSparkle);
  totalEmissiveRadiance += uBdIrisA * halo * iris * 0.5 * cel * uChSparkle;
  totalEmissiveRadiance += vec3(0.85, 0.93, 1.0) * star * iris * 2.4 * uChSparkle * cel;
  totalEmissiveRadiance += vec3(1.0, 0.05, 0.03) * (pupil * 2.6 + swirl * 0.9 * (1.0 - pupil)) * iris * uChEyes * (0.85 + 0.15 * sin(uChTime * 3.0));
  // corneal catchlights (view space)
  vec3 vn = normalize(vNormal);
  float cl = pow(max(dot(vn, normalize(vec3(-0.3, 0.42, 0.86))), 0.0), 700.0);
  float cl2 = pow(max(dot(vn, normalize(vec3(0.22, -0.18, 0.96))), 0.0), 1100.0) * 0.55;
  totalEmissiveRadiance += vec3(1.0) * (cl + cl2) * iris * 1.4;
}
`

export function createEyeMaterial(ctx: PartContext, f: FaceFrame) {
  const female = ctx.gender === 'female'
  const eyeM = new Vector3().copy(ctx.rig.rest.eyeR)
  return createCharacterMaterial(ctx, {
    name: 'ch-body-eye',
    params: { color: new Color('#ffffff'), roughness: 0.1, metalness: 0 },
    uniforms: {
      uBdEyeM: { value: new Vector4(Math.abs(eyeM.x), eyeM.y, eyeM.z, f.r * f.s) },
      uBdIrisA: { value: female ? new Color(0.35, 0.95, 1.0) : new Color(0.38, 0.7, 1.0) },
      uBdIrisB: { value: female ? new Color(0.02, 0.22, 0.42) : new Color(0.02, 0.07, 0.32) },
      uBdIrisR: { value: female ? 0.7 : 0.66 },
    },
    fragmentPars: EYE_PARS,
    fragmentColor: EYE_COLOR,
    fragmentRoughness: /* glsl */ `roughnessFactor = mix(0.28, 0.05, bdIris);`,
  })
}
