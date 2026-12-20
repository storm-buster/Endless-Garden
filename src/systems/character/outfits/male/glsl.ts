/**
 * GLSL hooks of the male outfit materials (all built once, both forms driven by the
 * character uniforms). Attribute contract of every outfit geometry (geo.ts):
 *   aM      vec4 generic params (per material, documented below)
 *   aCenter vec3 collapse anchor (growth / materialisation), = position when unused
 */

export const M_VERTEX_PARS = /* glsl */ `
attribute vec4 aM;
attribute vec3 aCenter;
varying vec4 vM;
`

export const M_VERTEX_BASE = /* glsl */ `
  vM = aM;
`

/** hair: aM = (around 0..1, lock id, t along FULL lock, celestial visible fraction) */
export const M_VERTEX_HAIR = /* glsl */ `
  vM = aM;
  {
    float hVis = mix(aM.w, 1.0, smoothstep(0.0, 1.0, uChGrow));
    float hTaper = 1.0 - smoothstep(hVis - 0.2 * hVis - 0.02, hVis, aM.z);
    transformed = aCenter + (transformed - aCenter) * hTaper;
  }
`

/** armour pieces: aM.w = stagger 0..1; collapse to aCenter while uChArmor = 0 */
export const M_VERTEX_ARMOR = /* glsl */ `
  vM = aM;
  {
    float aK = clamp(uChArmor * 1.3 - aM.w * 0.3, 0.0, 1.0);
    aK = aK * aK * (3.0 - 2.0 * aK);
    transformed = aCenter + (transformed - aCenter) * (0.02 + 0.98 * aK) * step(0.001, aK);
  }
`

/** cape: aM = (u across, v down, 0, kind: 0 = growing fallen cape, 1 = half cape) */
export const M_VERTEX_CAPE = /* glsl */ `
  vM = aM;
  {
    float g = smoothstep(0.0, 1.0, uChGrow);
    float k = mix(clamp(g * 1.25 - aM.y * 0.25, 0.0, 1.0), 1.0, step(0.5, aM.w));
    transformed = aCenter + (transformed - aCenter) * k;
  }
`

export const M_FRAGMENT_PARS = /* glsl */ `
varying vec4 vM;
float gBump;
float gMetal;
float gRough;
vec3 mPerturb(vec3 n, float h) {
  vec3 p = -vViewPosition;
  vec3 dpx = dFdx(p);
  vec3 dpy = dFdy(p);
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
float mStar(vec2 q, float r) {
  q = abs(q) / r;
  return 1.0 - smoothstep(0.8, 1.0, pow(q.x, 0.6667) + pow(q.y, 0.6667));
}
float mSeg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
  return length(pa - ba * h);
}
vec2 mStarPos(vec2 c, float seed) {
  return c + 0.2 + 0.6 * vec2(chHash(vec3(c, seed + 1.0)), chHash(vec3(c, seed + 2.0)));
}
/** constellation field in fabric space (m): x = stars, y = connecting lines */
vec2 mConstellation(vec2 f, float cell, float seed, float density) {
  vec2 g = f / cell;
  vec2 id = floor(g);
  float star = 0.0;
  float line = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 c = id + vec2(float(x), float(y));
      float on = step(chHash(vec3(c, seed)), density);
      vec2 sp = mStarPos(c, seed);
      float r = 0.07 + 0.12 * chHash(vec3(c, seed + 3.0));
      star = max(star, mStar(g - sp, r) * on);
      vec2 c2 = c + (chHash(vec3(c, seed + 4.0)) > 0.5 ? vec2(1.0, 0.0) : vec2(1.0, 1.0));
      float on2 = step(chHash(vec3(c2, seed)), density) * step(chHash(vec3(c, seed + 5.0)), 0.7);
      float d = mSeg(g, sp, mStarPos(c2, seed)) * cell;
      line = max(line, (1.0 - smoothstep(0.0009, 0.0022, d)) * on * on2);
    }
  }
  return vec2(star, line);
}
/** angular corrupted glyph inside a unit cell (q in -0.5..0.5) */
float mRune(vec2 q, float h) {
  float w = 0.06;
  float r = 0.0;
  r = max(r, (1.0 - smoothstep(w * 0.6, w, abs(q.x))) * step(abs(q.y), 0.42));
  float a = h * 6.2831;
  vec2 d = vec2(cos(a), sin(a));
  r = max(r, (1.0 - smoothstep(w * 0.6, w, abs(dot(q, vec2(-d.y, d.x))))) * step(length(q), 0.4));
  r = max(r, (1.0 - smoothstep(w * 0.6, w, abs(q.y - 0.3 * (h - 0.5)))) * step(abs(q.x), 0.3 * (0.5 + h)));
  return r;
}
float mCrack(vec3 p) {
  float n = chNoise(p) * 0.6 + chNoise(p * 2.7 + 4.1) * 0.4;
  float d = abs(n - 0.5);
  float w = fwidth(n) * 1.2 + 0.004;
  float line = 1.0 - smoothstep(0.0, w, d);
  float mask = smoothstep(0.52, 0.72, chNoise(p * 0.31 + 7.3));
  return line * mask;
}
`

const CORRUPT_HEAD = /* glsl */ `
  float mCorr = chSpreadMask(vChSpread, vChLocal);
  float mEdge = chSpreadEdge(vChSpread, vChLocal);
  gBump = 0.0;
  gMetal = 0.0;
  gRough = -1.0;
`

const CRACKS = /* glsl */ `
  {
    float cr = mCrack(vChLocal * 16.0 + vec3(0.0, uChSeed, 0.0));
    float flick = 0.75 + 0.25 * sin(uChTime * 3.1 + vChLocal.y * 9.0);
    totalEmissiveRadiance += vec3(1.0, 0.07, 0.04) * cr * uChCracks * mCorr * 2.0 * flick;
    totalEmissiveRadiance += vec3(1.0, 0.16, 0.06) * mEdge * 1.8;
  }
`

/** normal / metal / roughness application (fragmentNormal hook) */
export const M_FRAGMENT_NORMAL = /* glsl */ `
  normal = mPerturb(normal, gBump);
  metalnessFactor = mix(metalnessFactor, 0.9, gMetal);
  if (gRough >= 0.0) roughnessFactor = gRough;
`

/** cheap environment reflection for metals (no env map on characters) */
export const M_METAL_LIGHT = /* glsl */ `
  {
    float mSky = 0.55 + 0.45 * geometryNormal.y;
    vec3 mSpecC = mix(vec3(0.04), diffuseColor.rgb, gMetal);
    reflectedLight.indirectSpecular += mSpecC * (directLight.color * 0.16 + vec3(0.1, 0.11, 0.13)) * mSky * gMetal;
  }
`

/**
 * Coat: aM = (u around 0 left front edge .. 1 right front edge, v down 0 collar .. 1 hem,
 * row circumference (m), column length (m)). Back faces = lining.
 */
export const M_COAT_COLOR = /* glsl */ `
${CORRUPT_HEAD}
  {
    vec2 uv = vM.xy;
    float circ = max(vM.z, 0.01);
    float colLen = max(vM.w, 0.01);
    vec2 fab = vec2(uv.x * circ, uv.y * colLen);
    bool outer = gl_FrontFacing;
    float du = min(uv.x, 1.0 - uv.x) * circ;
    float dv = (1.0 - uv.y) * colLen;
    float dB = min(du, dv);
    float along = du < dv ? fab.y : fab.x;
    // fabric weave + base
    float weave = chNoise(vec3(fab * 420.0, 0.0)) * 0.5 + chNoise(vec3(fab.x * 900.0, fab.y * 60.0, 2.0)) * 0.5;
    vec3 ivory = vec3(0.93, 0.9, 0.82) * (0.94 + 0.08 * weave);
    vec3 royal = vec3(0.022, 0.019, 0.026) * (0.85 + 0.3 * weave);
    vec3 paleBlue = vec3(0.56, 0.71, 0.92) * (0.92 + 0.1 * weave);
    vec3 crimson = vec3(0.3, 0.012, 0.03) * (0.85 + 0.3 * weave);
    vec3 base = outer ? mix(ivory, royal, mCorr) : mix(paleBlue, crimson, mCorr);
    // embroidery: border bands + star motifs + constellations
    float lines = (1.0 - smoothstep(0.0012, 0.0026, abs(dB - 0.008))) + (1.0 - smoothstep(0.001, 0.0022, abs(dB - 0.046)));
    vec2 q = vec2((fract(along / 0.05) - 0.5) * 0.05, dB - 0.027);
    float cellH = chHash(vec3(floor(along / 0.05), 3.0, 1.0));
    float motif = mix(mStar(q, 0.014), mRune(q / 0.036, cellH), mCorr);
    motif *= step(dB, 0.05);
    vec2 cons = mConstellation(fab + vec2(0.0, 0.3), 0.085, 7.0, 0.42);
    float backZone = smoothstep(0.2, 0.32, uv.x) * (1.0 - smoothstep(0.68, 0.8, uv.x));
    float field = max(cons.x * 0.9, cons.y * mix(0.35, 1.0, backZone)) * step(0.06, dB);
    // corrupted symbols over the body of the coat
    vec2 rq = fract(fab / 0.11) - 0.5;
    float rh = chHash(vec3(floor(fab / 0.11), 9.0));
    float runes = mRune(rq / 0.7, rh) * step(rh, 0.16) * mCorr * step(0.06, dB);
    float emb = clamp(lines + motif + field * (1.0 - mCorr * 0.6) + runes, 0.0, 1.0);
    emb *= outer ? 1.0 : step(dB, 0.012);
    vec3 gold = vec3(1.0, 0.75, 0.33);
    vec3 darkSilver = vec3(0.34, 0.35, 0.39);
    vec3 embCol = mix(gold, darkSilver, mCorr);
    diffuseColor.rgb = mix(base, embCol, emb);
    gMetal = emb * 0.85;
    gRough = mix(mix(0.82, 0.62, mCorr), 0.32, emb);
    // folds: vertical drape on the skirt, soft wrinkles everywhere
    float skirt = smoothstep(0.42, 0.6, uv.y);
    float fold = sin(fab.x * 46.0 + chNoise(vChLocal * 5.0) * 4.0) * (0.0003 + 0.0055 * skirt);
    float wr = (chNoise(vChLocal * 38.0) - 0.5) * 0.0012;
    gBump = fold + wr + emb * 0.0006;
    // celestial: faint stellar shimmer in the gold; fallen: crimson veins
    totalEmissiveRadiance += gold * emb * (1.0 - mCorr) * 0.06;
  }
${CRACKS}
`

/** inner tunic: aM = (u around, v down, 0, 0) */
export const M_INNER_COLOR = /* glsl */ `
${CORRUPT_HEAD}
  {
    float weave = chNoise(vChLocal * vec3(700.0, 90.0, 700.0));
    vec3 cel = vec3(0.6, 0.74, 0.93) * (0.9 + 0.12 * weave);
    vec3 fal = vec3(0.2, 0.01, 0.025) * (0.85 + 0.3 * weave);
    // silver thread pinstripes
    float stripe = 1.0 - smoothstep(0.08, 0.16, abs(fract(vChLocal.x * 38.0) - 0.5));
    diffuseColor.rgb = mix(cel, fal, mCorr);
    diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.85, 0.9, 1.0), vec3(0.35, 0.36, 0.4), mCorr), stripe * 0.25);
    gRough = mix(0.62, 0.5, mCorr);
    gBump = (chNoise(vChLocal * vec3(60.0, 14.0, 60.0)) - 0.5) * 0.002;
  }
${CRACKS}
`

/** trousers */
export const M_TROUSER_COLOR = /* glsl */ `
${CORRUPT_HEAD}
  {
    float weave = chNoise(vChLocal * 600.0);
    vec3 cel = vec3(0.075, 0.085, 0.12) * (0.9 + 0.2 * weave);
    vec3 fal = vec3(0.016, 0.014, 0.018) * (0.9 + 0.2 * weave);
    diffuseColor.rgb = mix(cel, fal, mCorr);
    // side seam piping (silver -> crimson)
    float seam = 1.0 - smoothstep(0.002, 0.004, abs(abs(vM.x - 0.5) - 0.25) * 0.5);
    diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.7, 0.72, 0.78), vec3(0.4, 0.02, 0.03), mCorr), seam * 0.6);
    gRough = mix(0.74, 0.6, mCorr);
    gBump = sin(vChLocal.y * 90.0 + chNoise(vChLocal * 12.0) * 6.0) * 0.0006 + (chNoise(vChLocal * 50.0) - 0.5) * 0.001;
  }
${CRACKS}
`

/** leather / gloves: aM = (0 boot | 1 glove, along, 0, trim 0..1) */
export const M_LEATHER_COLOR = /* glsl */ `
${CORRUPT_HEAD}
  {
    float grain = chNoise(vChLocal * 260.0);
    float glove = step(0.5, vM.x);
    vec3 cel = mix(vec3(0.86, 0.83, 0.77), vec3(0.94, 0.94, 0.96), glove) * (0.92 + 0.1 * grain);
    vec3 fal = mix(vec3(0.028, 0.025, 0.027), vec3(0.04, 0.03, 0.03), glove) * (0.85 + 0.3 * grain);
    vec3 base = mix(cel, fal, mCorr);
    // filigree on the glove backs / boot shafts
    float fil = sin(vChLocal.x * 260.0 + sin(vChLocal.y * 180.0) * 2.0) * sin(vChLocal.z * 240.0 + vChLocal.y * 120.0);
    fil = (1.0 - smoothstep(0.0, 0.25, abs(fil))) * 0.45 * (1.0 - mCorr * 0.5) * glove;
    float trim = clamp(vM.w + fil, 0.0, 1.0);
    vec3 metal = mix(vec3(1.0, 0.75, 0.33), vec3(0.34, 0.35, 0.39), mCorr);
    diffuseColor.rgb = mix(base, metal, trim);
    gMetal = trim * 0.9;
    gRough = mix(mix(mix(0.55, 0.7, glove), 0.36, mCorr), 0.3, trim);
    gBump = (grain - 0.5) * 0.0005;
  }
${CRACKS}
`

/** metal accessories: aM.w = 0 gold, 1 silver */
export const M_METAL_COLOR = /* glsl */ `
${CORRUPT_HEAD}
  {
    vec3 gold = vec3(1.0, 0.76, 0.34);
    vec3 silver = vec3(0.88, 0.9, 0.94);
    vec3 cel = mix(gold, silver, vM.w);
    // engraved filigree (gold inlay on silver)
    float fil = sin(vChLocal.x * 300.0 + sin(vChLocal.y * 210.0) * 2.5) * sin(vChLocal.y * 280.0 + vChLocal.z * 150.0);
    fil = (1.0 - smoothstep(0.0, 0.3, abs(fil))) * vM.w;
    cel = mix(cel, gold, fil * 0.8);
    vec3 dark = vec3(0.3, 0.31, 0.35);
    diffuseColor.rgb = mix(cel, dark, mCorr);
    gMetal = 1.0;
    gRough = mix(0.26, 0.36, mCorr);
    gBump = fil * 0.0004;
    totalEmissiveRadiance += cel * 0.02 * (1.0 - mCorr);
  }
${CRACKS}
`

/** armour (fallen only): aM.w = stagger, aM.x = 1 black lacquer plate */
export const M_ARMOR_COLOR = /* glsl */ `
${CORRUPT_HEAD}
  {
    float aK = clamp(uChArmor * 1.3 - vM.w * 0.3, 0.0, 1.0);
    float dn = chNoise(vChLocal * 46.0);
    float dEdge = aK * 1.15 - dn;
    if (dEdge < 0.0) discard;
    vec3 silver = vec3(0.32, 0.33, 0.37);
    vec3 lacquer = vec3(0.02, 0.018, 0.022);
    float eng = sin(vChLocal.x * 220.0 + sin(vChLocal.y * 160.0) * 3.0) * sin(vChLocal.y * 200.0 + vChLocal.z * 170.0);
    eng = 1.0 - smoothstep(0.0, 0.28, abs(eng));
    float lac = clamp(vM.x - eng * 0.8, 0.0, 1.0);
    diffuseColor.rgb = mix(silver, lacquer, lac);
    gMetal = mix(1.0, 0.6, lac);
    gRough = mix(0.3, 0.22, lac);
    gBump = eng * 0.0005;
    totalEmissiveRadiance += vec3(1.0, 0.12, 0.05) * (1.0 - smoothstep(0.0, 0.08, dEdge)) * 3.0;
    mCorr = 1.0;
  }
${CRACKS}
`

/** cape: aM = (u across, v down, 0, kind) */
export const M_CAPE_COLOR = /* glsl */ `
${CORRUPT_HEAD}
  {
    vec2 uv = vM.xy;
    float half_ = step(0.5, vM.w);
    // torn edge + holes (fallen)
    float tearAmt = mix(1.0, uChCorrupt, half_);
    float jag = chNoise(vec3(uv.x * 34.0, 0.0, vM.w * 5.0)) * 0.6 + chNoise(vec3(uv.x * 90.0, 1.0, 2.0)) * 0.4;
    float tear = 1.0 - (0.06 + 0.16 * jag) * tearAmt;
    float holes = chFbm(vec3(uv * vec2(9.0, 6.0), 4.0 + vM.w)) * smoothstep(0.55, 1.0, uv.y) * tearAmt;
    if (uv.y > tear || holes > 0.52) discard;
    float edgeD = min(min(uv.x, 1.0 - uv.x) * 1.2, tear - uv.y);
    bool outer = gl_FrontFacing;
    float weave = chNoise(vChLocal * 520.0);
    vec3 cel = outer ? vec3(0.92, 0.9, 0.84) : vec3(0.6, 0.74, 0.93);
    vec3 fal = outer ? vec3(0.02, 0.017, 0.022) : vec3(0.26, 0.01, 0.025);
    vec3 base = mix(cel, fal, mCorr) * (0.9 + 0.15 * weave);
    float band = (1.0 - smoothstep(0.012, 0.02, abs(edgeD - 0.03))) * (outer ? 1.0 : 0.6);
    vec2 cons = mConstellation(vChLocal.xy * vec2(1.0, 1.0) + vec2(vM.w), 0.09, 11.0, 0.35);
    float emb = clamp(band + max(cons.x, cons.y * 0.6) * (1.0 - mCorr) * float(outer), 0.0, 1.0);
    vec3 embCol = mix(vec3(1.0, 0.75, 0.33), vec3(0.34, 0.35, 0.39), mCorr);
    diffuseColor.rgb = mix(base, embCol, emb);
    gMetal = emb * 0.8;
    gRough = mix(mix(0.8, 0.6, mCorr), 0.32, emb);
    gBump = sin(uv.x * 70.0 + chNoise(vChLocal * 4.0) * 5.0) * 0.003 * (0.4 + uv.y);
    totalEmissiveRadiance += vec3(0.9, 0.08, 0.04) * (1.0 - smoothstep(0.0, 0.025, tear - uv.y)) * mCorr * uChCracks * 1.5;
  }
${CRACKS}
`

/** hair: aM = (around, lock id, t along full lock, celestial fraction) */
export const M_HAIR_COLOR = /* glsl */ `
${CORRUPT_HEAD}
  {
    float hVis = mix(vM.w, 1.0, smoothstep(0.0, 1.0, uChGrow));
    float t = vM.z / max(hVis, 0.05);
    float strand = chNoise(vec3(vM.x * 52.0, vM.z * 3.0, vM.y * 13.7));
    float fine = chNoise(vec3(vM.x * 140.0, vM.z * 9.0, vM.y * 5.1));
    vec3 cel = mix(vec3(0.62, 0.65, 0.71), vec3(0.93, 0.95, 0.99), smoothstep(0.0, 0.7, t)) * (0.8 + 0.18 * strand + 0.1 * fine);
    vec3 blk = mix(vec3(0.014, 0.012, 0.02), vec3(0.05, 0.008, 0.014), smoothstep(0.2, 1.0, t) * strand) * (0.7 + 0.5 * fine);
    float h = smoothstep(0.0, 1.0, uChHair);
    diffuseColor.rgb = mix(cel, blk, h);
    float tipN = chNoise(vec3(vM.x * 29.0, vM.y * 7.0, vM.z * 11.0));
    float cut = smoothstep(0.8, 1.0, t);
    if (tipN < cut * mix(0.6, 0.95, h) && vM.y >= 0.0) discard;
    // fallen: shadow-like dissolve at the tips
    diffuseColor.rgb *= 1.0 - cut * h * 0.6;
    totalEmissiveRadiance += vec3(0.35, 0.015, 0.03) * h * cut * strand * 0.5;
    gRough = mix(0.42, 0.36, h);
    gBump = (strand - 0.5) * 0.0006 + fine * 0.0003;
  }
`

export const M_HAIR_LIGHT = /* glsl */ `
  {
    vec3 hp = -vViewPosition;
    vec3 hT = dFdx(hp) * dFdx(vM.z) + dFdy(hp) * dFdy(vM.z);
    hT = dot(hT, hT) > 1e-20 ? normalize(hT) : vec3(0.0, 1.0, 0.0);
    vec3 hL = normalize(directLight.direction);
    vec3 hV = normalize(geometryViewDir);
    vec3 hH = normalize(hL + hV + vec3(0.0, 1e-4, 0.0));
    float th1 = dot(normalize(hT + geometryNormal * 0.1), hH);
    float th2 = dot(normalize(hT - geometryNormal * 0.15), hH);
    float s1 = pow(sqrt(max(0.0, 1.0 - th1 * th1)), 110.0);
    float s2 = pow(sqrt(max(0.0, 1.0 - th2 * th2)), 26.0);
    float hh = smoothstep(0.0, 1.0, uChHair);
    vec3 c1 = mix(vec3(0.9, 0.95, 1.0), vec3(0.42, 0.4, 0.48), hh);
    vec3 c2 = mix(vec3(0.5, 0.68, 1.0), vec3(0.6, 0.04, 0.07), hh);
    float wrap = saturate(dot(geometryNormal, hL) * 0.6 + 0.4);
    reflectedLight.directSpecular += directLight.color * (c1 * s1 * 0.5 + c2 * s2 * 0.3) * wrap;
  }
`

/** pendant crystal */
export const M_CRYSTAL_COLOR = /* glsl */ `
${CORRUPT_HEAD}
  {
    float c = max(mCorr, smoothstep(0.3, 0.9, uChCorrupt));
    float pulse = 0.82 + 0.18 * sin(uChTime * 2.3 + uChSeed * 4.0);
    vec3 glow = mix(vec3(0.5, 0.78, 1.0), vec3(1.0, 0.05, 0.07), c);
    float facet = chNoise(vChLocal * 220.0);
    diffuseColor.rgb = mix(vec3(0.72, 0.88, 1.0), vec3(0.12, 0.0, 0.02), c);
    totalEmissiveRadiance += glow * (0.9 + 1.6 * facet) * uChPendant * pulse * 1.6;
    gRough = 0.08;
    gMetal = 0.0;
  }
`
