import { Color, Matrix3, Vector2, Vector3, Vector4 } from 'three'
import type { PartContext } from '../types'
import { createCharacterMaterial } from '../characterMaterial'
import type { FaceFrame } from './head'

/**
 * Anime face rendering (Phase 4, references: public/assets/references/).
 *
 * Every facial feature - eyes (gemstone irises, star catchlights, lids, liner, lashes),
 * brows, nose strokes, mouth line, lips, blush hatching, the beauty mark (Aelira) and the
 * gold dots (Kaien) - is PAINTED procedurally in the skin shader in face coordinates
 * derived from the bind-pose position (vChLocal) and the face landmarks of head.ts, so
 * it follows the skinned head exactly, animates with uniforms (blink, gaze, expressions)
 * and corrupts continuously with the character uniforms. The irises are drawn recessed
 * (parallax against the real view direction) so the eyes keep depth from every angle.
 * The skin uses a soft toon ramp with a head-sphere normal on the face (clean anime
 * shading: no dark sockets, no blotchy shadows) on top of the garden lighting.
 */
interface FacePalette {
  irisTop: Color
  irisMid: Color
  irisLow: Color
  irisGlow: Color
  fallCore: Color
  fallOuter: Color
  fallViolet: Color
  liner: Color
  brow: Color
  /** upper lid height, lower lid height, tilt, liner thickness scale (eye-half-width units) */
  lid: [number, number, number, number]
  /** iris radii x/y, parallax depth, lash amount */
  iris: [number, number, number, number]
  /** brow inner x offset, length, arch, half thickness (normalised head units) */
  brow4: [number, number, number, number]
  /** brow base height above the eye centre, slope toward the outer end */
  browY: [number, number]
  /** wing slope, wing length */
  wing: [number, number]
}

const KAIEN: FacePalette = {
  irisTop: new Color(0.3, 0.015, 0.045),
  irisMid: new Color(0.78, 0.06, 0.08),
  irisLow: new Color(1.0, 0.42, 0.08),
  irisGlow: new Color(1.0, 0.78, 0.28),
  fallCore: new Color(1.0, 0.06, 0.04),
  fallOuter: new Color(0.025, 0.004, 0.01),
  fallViolet: new Color(0.35, 0.02, 0.05),
  liner: new Color(0.075, 0.025, 0.035),
  brow: new Color(0.09, 0.03, 0.04),
  lid: [0.42, 0.27, 0.09, 1.75],
  iris: [0.55, 0.68, 0.2, 0.3],
  brow4: [0.005, 0.037, 0.0018, 0.0043],
  browY: [0.0175, 0.0042],
  wing: [0.32, 0.22],
}

const AELIRA: FacePalette = {
  irisTop: new Color(0.008, 0.045, 0.2),
  irisMid: new Color(0.02, 0.34, 0.4),
  irisLow: new Color(0.03, 0.4, 0.17),
  irisGlow: new Color(0.96, 0.86, 0.42),
  fallCore: new Color(0.95, 0.04, 0.12),
  fallOuter: new Color(0.03, 0.0, 0.04),
  fallViolet: new Color(0.42, 0.06, 0.55),
  liner: new Color(0.09, 0.04, 0.09),
  brow: new Color(0.11, 0.05, 0.12),
  lid: [0.54, 0.32, 0.11, 1.65],
  iris: [0.57, 0.7, 0.2, 1.0],
  brow4: [0.006, 0.034, 0.0038, 0.0021],
  browY: [0.0188, 0.0012],
  wing: [0.42, 0.36],
}

/** per-character face uniforms (written by the body part's update) */
export function createFaceUniforms(f: FaceFrame) {
  const p = f.female ? AELIRA : KAIEN
  return {
    uBdFace: { value: new Vector4(0, 0.25, 0, 0) }, // blink, smile, stern, mouthOpen
    uBdHeadC: { value: f.c.clone() },
    uBdHeadS: { value: f.s },
    uBdEye: { value: new Vector4(f.eye.x, f.eye.y, f.eye.z, f.r) },
    uBdAlm: { value: new Vector4(f.w, f.hu, f.hl, f.tilt) },
    uBdFem: { value: f.female ? 1 : 0 },
    uBdEyeW: { value: new Vector4(f.eyeHalfW, f.eyeSurfZ, f.browY, f.eyeYaw) },
    uBdNose: { value: f.noseTip.clone() },
    uBdMouth: { value: new Vector4(f.mouth.x, f.mouth.y, f.mouth.z, f.mouthHalfW) },
    uBdLid: { value: new Vector4(...p.lid) },
    uBdIris: { value: new Vector4(...p.iris) },
    uBdBrow: { value: new Vector4(...p.brow4) },
    uBdBrowY: { value: new Vector2(...p.browY) },
    uBdWing: { value: new Vector2(...p.wing) },
    uBdGaze: { value: new Vector2(0, 0) },
    /** x sinister half smile, y widen (reaction), z brow raise, w breathing */
    uBdExpr: { value: new Vector4(0, 0, 0, 0) },
    uBdIrisTop: { value: p.irisTop },
    uBdIrisMid: { value: p.irisMid },
    uBdIrisLow: { value: p.irisLow },
    uBdIrisGlow: { value: p.irisGlow },
    uBdFallCore: { value: p.fallCore },
    uBdFallOuter: { value: p.fallOuter },
    uBdFallViolet: { value: p.fallViolet },
    uBdLiner: { value: p.liner },
    uBdBrowCol: { value: p.brow },
    /** world position of the head centre and the inverse world rotation of the head */
    uBdHeadW: { value: new Vector3() },
    uBdHeadInv: { value: new Matrix3() },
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
uniform vec4 uBdEyeW;
uniform vec3 uBdNose;
uniform vec4 uBdMouth;
uniform vec4 uBdLid;
uniform vec4 uBdIris;
uniform vec4 uBdBrow;
uniform vec2 uBdBrowY;
uniform vec2 uBdWing;
uniform vec2 uBdGaze;
uniform vec4 uBdExpr;
uniform vec3 uBdIrisTop;
uniform vec3 uBdIrisMid;
uniform vec3 uBdIrisLow;
uniform vec3 uBdIrisGlow;
uniform vec3 uBdFallCore;
uniform vec3 uBdFallOuter;
uniform vec3 uBdFallViolet;
uniform vec3 uBdLiner;
uniform vec3 uBdBrowCol;
uniform vec3 uBdHeadW;
uniform mat3 uBdHeadInv;
float bdG(vec2 p) { return exp(-dot(p, p)); }
float bdFront(vec3 hp) {
  float onHead = step(-0.12, hp.y) * step(length(hp), 0.16);
  return smoothstep(-0.035, -0.068, hp.z) * onHead;
}
/** 4-point star (astroid), 1 inside */
float bdStar(vec2 p, float size) {
  vec2 q = abs(p) / size;
  float a = sqrt(q.x) + sqrt(q.y);
  return 1.0 - smoothstep(0.62, 1.0, a);
}
`

const SKIN_COLOR = /* glsl */ `
{
  vec3 hp = (vChLocal - uBdHeadC) / uBdHeadS;
  float sgn = hp.x < 0.0 ? -1.0 : 1.0;
  float X = abs(hp.x);
  float front = bdFront(hp);
  vec3 skin = diffuseColor.rgb;
  float lum = dot(skin, vec3(0.3, 0.55, 0.15));
  // fallen: a paler, cooler complexion
  skin = mix(skin, vec3(0.9, 0.87, 0.92) * lum * 1.04, uChCorrupt * 0.42);
  float corruptFace = uChCorrupt * chSpreadMask(vChSpread, vChLocal);

  // ---- blush (soft hatching), nose strokes
  vec2 bp = vec2((X - (uBdEye.x + 0.003)) / 0.017, (hp.y - (uBdEye.y - 0.025)) / 0.0085);
  float bl = bdG(bp) * front;
  float hatch = 0.55 + 0.45 * smoothstep(0.25, 0.75, fract((hp.x * sgn * 0.55 + hp.y) * 620.0));
  skin = mix(skin, skin * vec3(1.05, 0.8, 0.78), bl * hatch * mix(0.42, 0.5, uBdFem) * (1.0 - uChCorrupt * 0.85));
  float ny = hp.y - uBdNose.y;
  float noseSh = bdG(vec2((hp.x + 0.0012) / 0.0042, (ny + 0.0032) / 0.0013)) * front;
  skin *= 1.0 - 0.28 * noseSh;
  float bridge = smoothstep(0.0, 0.0012, hp.x) * (1.0 - smoothstep(0.0028, 0.0045, hp.x));
  bridge *= smoothstep(uBdNose.y + 0.001, uBdNose.y + 0.008, hp.y) * (1.0 - smoothstep(uBdEye.y - 0.012, uBdEye.y - 0.004, hp.y)) * front;
  skin = mix(skin, skin * 1.12 + 0.02, bridge * 0.5);

  // ---- mouth: anime line with a restrained (Kaien) / gentle (Aelira) smile, sinister in the fallen form
  float mx = hp.x / max(uBdMouth.w, 1e-4);
  float my = hp.y - uBdMouth.y;
  float smile = uBdFace.y;
  float curve = mx * mx * 0.0038 * smile - 0.0006 * smile;
  curve += uBdExpr.x * 0.0034 * smoothstep(0.05, 1.0, mx) - uBdExpr.x * 0.0008 * smoothstep(0.1, 1.0, -mx);
  float mth = mix(0.00075, 0.00045, abs(mx)) + uBdFace.w * 0.0016;
  float mline = (1.0 - smoothstep(mth * 0.5, mth, abs(my - curve))) * (1.0 - smoothstep(0.82, 1.0, abs(mx))) * front;
  vec3 mouthCol = mix(vec3(0.36, 0.13, 0.13), vec3(0.42, 0.15, 0.2), uBdFem);
  mouthCol = mix(mouthCol, vec3(0.2, 0.02, 0.05), uChCorrupt * 0.7);
  // lower lip (soft pink for Aelira, a faint shadow stroke for Kaien)
  float lipL = bdG(vec2(mx / 0.55, (my + 0.0034) / 0.0022)) * front;
  vec3 lipCol = mix(skin * vec3(0.97, 0.86, 0.84), vec3(0.93, 0.6, 0.6), uBdFem);
  lipCol = mix(lipCol, vec3(0.42, 0.08, 0.14), uChCorrupt * 0.6);
  skin = mix(skin, lipCol, lipL * mix(0.25, 0.55, uBdFem));
  float underLip = bdG(vec2(mx / 0.22, (my + 0.0078) / 0.0009)) * front * (1.0 - uBdFem);
  skin *= 1.0 - 0.16 * underLip;
  skin = mix(skin, mouthCol, mline * 0.9);

  // ---- eyes (painted, gemstone irises, star catchlights)
  float E = uBdEyeW.x;
  vec2 ep = vec2((X - uBdEye.x) / E, (hp.y - uBdEye.y) / E);
  float uu = clamp(ep.x, -1.0, 1.0);
  float bb = max(1.0 - uu * uu, 0.0);
  float tilt = uBdLid.z * ep.x;
  float upO = uBdLid.x * pow(bb, 0.5) * (1.0 + 0.14 * uBdExpr.y - 0.16 * uBdFace.z) + tilt;
  float lo = -uBdLid.y * pow(bb, 0.9) + tilt * 0.4;
  float up = mix(upO, lo + 0.03, uBdFace.x);
  float aa = 0.03;
  float eyeZone = front * step(abs(ep.x), 1.7) * step(abs(ep.y), 1.6);
  float inside = smoothstep(-aa, aa, up - ep.y) * smoothstep(-aa, aa, ep.y - lo) * (1.0 - smoothstep(0.95, 1.0, abs(ep.x)));
  // parallax: the iris sits behind the surface
  vec3 bdV = normalize(cameraPosition - vEgWorldPos);
  vec3 vdL = uBdHeadInv * bdV;
  vec2 par = -vdL.xy / max(0.35, -vdL.z) * uBdIris.z;
  par.x *= sgn;
  vec2 icn = vec2(-0.02, -0.06) + vec2(uBdGaze.x * 0.3 * sgn, uBdGaze.y * 0.16) + par;
  vec2 d = (ep - icn) / uBdIris.xy;
  float r = length(d);
  float irisM = 1.0 - smoothstep(0.95, 1.0, r);
  float gy = clamp(d.y, -1.0, 1.0);
  vec3 ic = mix(uBdIrisMid, uBdIrisTop, smoothstep(0.0, 0.7, gy));
  ic = mix(ic, uBdIrisLow, smoothstep(-0.05, -0.6, gy));
  ic = mix(ic, uBdIrisGlow, smoothstep(-0.5, -0.95, gy) * 0.85);
  float ang = atan(d.y, d.x);
  float ring = step(0.56, r);
  float fa = fract(ang / 6.2831853 * 9.0 + ring * 0.5);
  float fid = floor(ang / 6.2831853 * 9.0 + ring * 0.5);
  float facet = 0.8 + 0.42 * abs(fa - 0.5) + 0.16 * (chHash(vec3(fid, ring, uChSeed * 7.0)) - 0.5);
  facet *= 0.92 + 0.16 * smoothstep(0.3, 0.55, r) * (1.0 - smoothstep(0.55, 0.6, r));
  ic *= facet;
  ic *= 1.0 - 0.7 * smoothstep(0.8, 0.99, r);
  // fallen iris: blackened outside, glowing crimson core, fractured gem pattern
  float ce = uChEyes;
  vec3 fall = mix(uBdFallCore, uBdFallOuter, smoothstep(0.12, 0.72, r));
  fall = mix(fall, uBdFallViolet, uBdFem * smoothstep(0.35, 0.6, r) * (1.0 - smoothstep(0.6, 0.85, r)) * 0.6);
  float frac = 1.0 - smoothstep(0.0, 0.05, abs(chNoise(vec3(ang * 4.0, r * 9.0, 5.0)) - 0.5));
  fall += uBdFallCore * frac * 0.35 * (1.0 - smoothstep(0.4, 0.9, r));
  ic = mix(ic, fall * facet, ce);
  // pupil: round dark (garden) -> thin luminous slit (fallen)
  float pupR = length(vec2(d.x / 0.34, d.y / 0.4));
  float slitR = length(vec2(d.x / mix(0.34, 0.075, ce), d.y / mix(0.4, 0.52, ce)));
  float pupil = 1.0 - smoothstep(0.82, 1.0, mix(pupR, slitR, ce));
  vec3 pupilCol = mix(vec3(0.02, 0.008, 0.015), vec3(1.0, 0.3, 0.1), ce);
  vec3 scl = vec3(0.97, 0.96, 0.96);
  float topSh = smoothstep(up - 0.55, up - 0.02, ep.y);
  scl = mix(scl, vec3(0.7, 0.7, 0.82), topSh * 0.62);
  scl = mix(scl, vec3(0.92, 0.82, 0.82), smoothstep(0.7, 1.0, abs(ep.x)) * 0.5);
  scl = mix(scl, vec3(0.52, 0.42, 0.44), ce * 0.45);
  vec3 eyeCol = mix(scl, ic, irisM);
  eyeCol = mix(eyeCol, pupilCol, pupil * irisM);
  eyeCol *= 1.0 - 0.42 * topSh * irisM;
  // catchlights: a 4-point star on the same screen side for both eyes + small sparkles
  vec2 sc = ep - icn;
  float twk = 0.75 + 0.25 * sin(uChTime * 1.7 + uChSeed * 9.0);
  float star = bdStar(sc - vec2(0.17 * sgn, 0.2), 0.27 * mix(1.0, 0.75, ce));
  star *= mix(1.0, step(0.42, chNoise(vec3(sc * 16.0, 3.0 + floor(uChTime * 0.5)))), ce);
  float glint = sin(dot(vdL, vec3(23.0, 31.0, 7.0)));
  float dot1 = 1.0 - smoothstep(0.035, 0.06, length(sc - vec2(-0.21 * sgn, -0.27)));
  float dot2 = 1.0 - smoothstep(0.018, 0.034, length(sc - vec2(0.27 * sgn, -0.06)));
  float sparkle = (dot1 * (0.65 + 0.35 * glint) + dot2 * (0.5 + 0.5 * sin(uChTime * 3.1 + uChSeed * 5.0))) * uBdIris.w;
  float cat = clamp(star * twk + sparkle, 0.0, 1.0) * irisM * (0.25 + 0.75 * max(uChSparkle, ce * 0.8));
  vec3 catCol = mix(vec3(1.0), vec3(1.0, 0.72, 0.72), ce);
  eyeCol = mix(eyeCol, catCol, cat);
  // liner, wing, lashes, lower lid, crease
  float dU = ep.y - up;
  float th = mix(0.06, 0.17, smoothstep(-0.7, 1.0, ep.x)) * uBdLid.w;
  float upperLine = smoothstep(-aa, 0.005, dU) * (1.0 - smoothstep(th - aa, th, dU)) * (1.0 - smoothstep(1.0, 1.1, abs(ep.x)));
  float wx = ep.x - 0.9;
  float wl = uBdWing.y;
  float wingC = up + wx * uBdWing.x;
  float wth = 0.1 * (1.0 - clamp(wx / wl, 0.0, 1.0));
  float wing = step(0.0, wx) * step(wx, wl) * (1.0 - smoothstep(wth * 0.4, wth + 0.01, abs(ep.y - wingC - 0.05)));
  float lt = fract(ep.x * 6.5 + 0.35);
  float lashH = (dU - th) / 0.17;
  float lashes = (1.0 - smoothstep(0.0, 0.3 * (1.0 - clamp(lashH, 0.0, 1.0)) + 0.02, abs(lt - 0.5) * 2.0 - 0.6)) * step(0.0, lashH) * step(lashH, 1.0)
    * smoothstep(0.15, 0.5, ep.x) * (1.0 - smoothstep(1.0, 1.15, ep.x)) * uBdIris.w * (1.0 - uBdFace.x);
  float dL = lo - ep.y;
  float lowerLine = smoothstep(-aa, 0.0, dL) * (1.0 - smoothstep(0.03, 0.055, dL)) * smoothstep(-0.2, 0.55, ep.x) * (1.0 - smoothstep(0.93, 1.03, abs(ep.x)));
  float lowLt = fract(ep.x * 7.0);
  float lowLash = (1.0 - smoothstep(0.0, 0.12, abs(lowLt - 0.5) - 0.3)) * smoothstep(0.03, 0.05, dL) * (1.0 - smoothstep(0.05, 0.12, dL)) * smoothstep(0.3, 0.7, ep.x) * (1.0 - smoothstep(0.9, 1.0, ep.x)) * uBdIris.w * 0.6;
  float crease = bdG(vec2(ep.x * 0.95, (dU - th - 0.22) / 0.028)) * (1.0 - smoothstep(0.75, 1.0, abs(ep.x)));
  float lidSh = smoothstep(0.55, 0.0, dU - th) * step(0.0, dU) * (1.0 - smoothstep(0.95, 1.2, abs(ep.x)));
  vec3 eyeArea = mix(skin, eyeCol, inside);
  eyeArea = mix(eyeArea, eyeArea * vec3(0.9, 0.82, 0.84), lidSh * 0.35 * (1.0 - inside));
  eyeArea = mix(eyeArea, uBdLiner, clamp(max(max(upperLine, wing), lashes), 0.0, 1.0));
  eyeArea = mix(eyeArea, mix(uBdLiner, skin, 0.35), clamp(lowerLine * 0.75 + lowLash, 0.0, 1.0) * (1.0 - inside));
  eyeArea *= 1.0 - crease * 0.14 * (1.0 - inside);
  skin = mix(skin, eyeArea, eyeZone);
  float eyeEmit = inside * eyeZone;
  totalEmissiveRadiance += ic * irisM * (1.0 - pupil) * eyeEmit * mix(0.1, 0.0, ce);
  totalEmissiveRadiance += uBdIrisGlow * smoothstep(-0.35, -0.95, gy) * irisM * eyeEmit * 0.35 * (1.0 - ce);
  totalEmissiveRadiance += catCol * cat * eyeEmit * 0.85;
  totalEmissiveRadiance += (uBdFallCore * (1.0 - smoothstep(0.1, 0.62, r)) * 0.85 + pupilCol * pupil * 1.1) * irisM * eyeEmit * ce;
  // fallen: faint red glow along the lids
  totalEmissiveRadiance += uBdFallCore * (upperLine * 0.25 + lidSh * 0.12) * eyeZone * (1.0 - inside) * ce;

  // ---- brows
  float bu = (X - uBdBrow.x) / uBdBrow.y;
  float bIn = smoothstep(-0.04, 0.04, bu) * (1.0 - smoothstep(0.94, 1.03, bu));
  float by = uBdEye.y + uBdBrowY.x + uBdBrowY.y * bu + uBdBrow.z * sin(clamp(bu, 0.0, 1.0) * 2.6)
    + 0.0022 * (uBdExpr.z + uBdExpr.y * 0.6) - 0.0026 * uBdFace.z * (1.0 - bu) + 0.0016 * uBdExpr.x * bu;
  float bth = uBdBrow.w * mix(1.15, 0.32, smoothstep(0.25, 1.02, bu));
  float strands = 0.82 + 0.18 * sin(hp.x * 1700.0 + hp.y * 900.0);
  float brow = (1.0 - smoothstep(bth * 0.55, bth, abs(hp.y - by))) * bIn * front;
  vec3 browCol = mix(uBdBrowCol, vec3(0.03, 0.01, 0.02), uChHair * 0.6);
  skin = mix(skin, browCol * strands, brow * 0.95);

  // ---- beauty mark (Aelira) / gold dots (Kaien): under the LEFT eye (-X)
  float left = step(hp.x, 0.0);
  float bm = (1.0 - smoothstep(0.0011, 0.0018, length(vec2(X - (uBdEye.x + 0.0105), hp.y - (uBdEye.y - 0.0215))))) * left * uBdFem * front;
  skin = mix(skin, vec3(0.16, 0.07, 0.07), bm);
  float g1 = 1.0 - smoothstep(0.0008, 0.0013, length(vec2(X - (uBdEye.x + 0.009), hp.y - (uBdEye.y - 0.0178))));
  float g2 = 1.0 - smoothstep(0.0008, 0.0013, length(vec2(X - (uBdEye.x + 0.0128), hp.y - (uBdEye.y - 0.0186))));
  float g3 = 1.0 - smoothstep(0.0008, 0.0013, length(vec2(X - (uBdEye.x + 0.0165), hp.y - (uBdEye.y - 0.0172))));
  float gold = clamp(g1 + g2 + g3, 0.0, 1.0) * left * (1.0 - uBdFem) * front;
  vec3 goldCol = mix(vec3(1.0, 0.76, 0.32), vec3(0.32, 0.22, 0.16), uChCorrupt * 0.7);
  skin = mix(skin, goldCol, gold);
  totalEmissiveRadiance += goldCol * gold * 0.12;

  // ---- fallen: veins behind the corruption front, dark markings from the eyes
  float vn = 1.0 - smoothstep(0.0, 0.03, abs(chFbm(vChLocal * 34.0) - 0.5));
  float faceSide = smoothstep(-0.004, 0.02, hp.x) * front;
  float veins = (vn * 0.3 + faceSide * vn * 0.5) * corruptFace;
  skin = mix(skin, vec3(0.17, 0.03, 0.09), clamp(veins, 0.0, 0.7));
  float dl = lo - ep.y;
  float streak = 0.0;
  for (int i = 0; i < 2; i++) {
    float u0 = 0.2 + float(i) * 0.45;
    streak += (1.0 - smoothstep(0.0, 0.06, abs(ep.x - u0 - dl * 0.55))) * smoothstep(0.05, 0.12, dl) * (1.0 - smoothstep(0.5, 1.4, dl));
  }
  float marks = streak * uChEyes * eyeZone * mix(0.55, 1.0, faceSide);
  skin = mix(skin, vec3(0.1, 0.015, 0.05), clamp(marks, 0.0, 0.85));
  totalEmissiveRadiance += vec3(0.8, 0.04, 0.05) * marks * 0.18 * (0.75 + 0.25 * sin(uChTime * 2.3 + hp.x * 40.0));

  // readable faces at night: a small self-light floor on the face only
  totalEmissiveRadiance += skin * front * (0.012 + 0.03 * uNight);
  diffuseColor.rgb = skin;
}
`

const SKIN_LIGHT = /* glsl */ `
#if ( NUM_DIR_LIGHTS > 0 ) || ( NUM_SUN_LIGHTS > 0 )
{
  // soft anime toon ramp; on the face the normal leans toward the head sphere so the
  // light/shadow split is a clean curve instead of nose / socket shadows
  vec3 bdHp = (vChLocal - uBdHeadC) / uBdHeadS;
  float bdFm = bdFront(bdHp) + step(length(bdHp), 0.13) * 0.4;
  vec3 bdSph = normalize((viewMatrix * vec4(vEgWorldPos - uBdHeadW, 0.0)).xyz);
  vec3 bdN = normalize(mix(geometryNormal, bdSph, clamp(bdFm, 0.0, 1.0) * 0.7));
  float bdNL = dot(bdN, directLight.direction);
  float bdLam = saturate(dot(geometryNormal, directLight.direction));
  float bdRamp = mix(0.46, 1.0, smoothstep(-0.08, 0.2, bdNL));
  reflectedLight.directDiffuse += directLight.color * BRDF_Lambert(material.diffuseColor) * (bdRamp - bdLam);
  // warm transmitted light at the terminator (soft skin)
  float bdT = smoothstep(-0.25, 0.05, bdNL) * (1.0 - smoothstep(0.05, 0.3, bdNL));
  reflectedLight.directDiffuse += directLight.color * BRDF_Lambert(material.diffuseColor) * vec3(0.5, 0.18, 0.12) * bdT * 0.35;
}
#endif
`

export function createSkinMaterial(ctx: PartContext, face: FaceUniforms) {
  const female = ctx.gender === 'female'
  return createCharacterMaterial(ctx, {
    name: 'ch-body-skin',
    // Kaien: warm tan; Aelira: warm peach (reference portraits)
    params: { color: new Color(female ? '#f4c9ab' : '#e6b088'), roughness: 0.72, metalness: 0 },
    translucency: 0.1,
    uniforms: face,
    fragmentPars: FACE_PARS,
    fragmentColor: SKIN_COLOR,
    fragmentRoughness: /* glsl */ `
      {
        vec3 hpR = (vChLocal - uBdHeadC) / uBdHeadS;
        float frR = bdFront(hpR);
        float lipsR = bdG(vec2(hpR.x / max(uBdMouth.w * 0.6, 1e-4), (hpR.y - uBdMouth.y + 0.003) / 0.003)) * uBdFem;
        roughnessFactor = mix(roughnessFactor, 0.85, frR * 0.6);
        roughnessFactor = mix(roughnessFactor, 0.4, lipsR * frR);
      }
    `,
    fragmentLight: SKIN_LIGHT,
  })
}
