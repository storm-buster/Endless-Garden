// Sky dome — what only the dome draws: sun and moon discs, stars and the Milky Way,
// the cumulus layer (2.5D height-field ray-march) and the high cirrus veil.
// Requires glslCommon({ atmosphere: true }). Material defines:
//   EG_CLOUD_STEPS  ray-march steps (0 = one cheap layer)
//   EG_STAR_DETAIL  0 = stars only, 1 = stars + Milky Way
//   EG_MAP_SIZE     resolution of uCloudMap (texture LOD selection)

uniform vec3 uGalaxyPole;   // Milky Way: galactic north pole (celestial frame)
uniform vec3 uGalaxyCenter; // direction of the galactic centre (celestial frame)
uniform sampler2D uMoonMap; // blood-moon face (components/atmosphere/moonTexture.ts)
uniform float uMoonMapSize; // its resolution (texture LOD selection)

// blood-moon light direction in its disc frame — matches MOON_LIGHT_DISC in moonTexture.ts
const vec3 EG_BLOOD_L = vec3(0.36, 0.3, 0.883);
// lightning inside the clouds (pale violet-silver)
const vec3 EG_FLASH_COLOR = vec3(0.78, 0.8, 1.0);
// the upside-down garden hangs this high above the meadow (m)
#define EG_INV_LAND_HEIGHT 5200.0

#ifndef EG_CLOUD_STEPS
#define EG_CLOUD_STEPS 0
#endif
#ifndef EG_CLOUD_SEARCH
#define EG_CLOUD_SEARCH 8
#endif
#ifndef EG_CLOUD_DS
#define EG_CLOUD_DS 64.0
#endif
#ifndef EG_STAR_DETAIL
#define EG_STAR_DETAIL 0
#endif
#ifndef EG_MAP_SIZE
#define EG_MAP_SIZE 512.0
#endif

// cirrus streak frame — matches CIRRUS_ALONG in systems/lighting/atmosphereUniforms.ts
const vec2 EG_CIRRUS_ALONG = vec2(0.82897, -0.55931);

float egSkyIgn(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

// Screen-aligned frame around a celestial body (right, up) for disc coordinates.
void egBodyFrame(vec3 c, out vec3 right, out vec3 up) {
  vec3 u = vec3(0.0, 1.0, 0.0) - c * c.y;
  float l = length(u);
  up = l > 1e-4 ? u / l : vec3(0.0, 0.0, -1.0);
  right = cross(c, up);
}

// ---- sun ----------------------------------------------------------------------------

vec4 egSunDisc(vec3 dir, float pixAngle) {
  vec3 s = uSunDirection;
  float radius = uSunDisc.w;
  float cosd = dot(dir, s);
  if (cosd < 1.0 - 8.0 * radius * radius) return vec4(0.0); // farther than 4 radii
  vec3 right;
  vec3 up;
  egBodyFrame(s, right, up);
  vec3 o = dir - s * cosd;
  // refraction squashes the low sun vertically
  float squash = mix(0.86, 1.0, smoothstep(0.0, 0.1, s.y));
  vec2 q = vec2(dot(o, right), dot(o, up) / squash) / radius;
  float r = length(q);
  float aa = pixAngle / radius;
  float disc = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, r);
  float mu = sqrt(max(1.0 - r * r, 0.0));
  // limb darkening (u = 0.6) with a warmer, redder limb
  float ld = 1.0 - 0.6 * (1.0 - mu);
  vec3 limb = mix(vec3(1.0, 0.7, 0.45), vec3(1.0), sqrt(mu));
  // soft corona hugging the disc (bloom adds the wide glow); wider for the hazy low sun
  float low = 1.0 - smoothstep(0.0, 0.25, s.y);
  float corona = exp(-max(r - 1.0, 0.0) * mix(3.0, 1.6, low)) * (1.0 - disc) * mix(0.045, 0.16, low);
  float horizon = smoothstep(-0.0015, 0.0025, dir.y);
  if (uWorldState.z > 0.0) {
    // Inverted World: the sun is eclipsed first (a dark disc in a thin bright ring), then gone
    float ecl = smoothstep(0.0, 0.32, uWorldState.z);
    float gone = smoothstep(0.3, 0.72, uWorldState.z);
    float ring = exp(-abs(r - 1.0) * 24.0) * ecl * 0.05;
    vec3 rgb = uSunDisc.rgb * (limb * (ld * disc * (1.0 - ecl)) + corona * (1.0 - 0.6 * ecl) + ring) * horizon * (1.0 - gone);
    return vec4(rgb, disc * ecl * (1.0 - gone) * horizon * 0.9);
  }
  return vec4(uSunDisc.rgb * (limb * (ld * disc) + corona) * horizon, 0.0);
}

// ---- moon ---------------------------------------------------------------------------

// rgb = radiance, a = disc coverage (hides the stars behind the moon)
vec4 egMoonDisc(vec3 dir, float pixAngle) {
  vec3 m = uMoonDirection;
  float radius = uMoonDisc.w;
  float cosd = dot(dir, m);
  if (cosd < 1.0 - 0.75 * radius * radius) return vec4(0.0);
  vec3 right;
  vec3 up;
  egBodyFrame(m, right, up);
  vec3 o = dir - m * cosd;
  vec2 q = vec2(dot(o, right), dot(o, up)) / radius;
  float rr = dot(q, q);
  float r = sqrt(rr);
  float aa = pixAngle / radius;
  float disc = (1.0 - smoothstep(1.0 - aa, 1.0 + aa, r)) * smoothstep(-0.0015, 0.0025, dir.y);
  if (disc <= 0.0) return vec4(0.0);
  float mu = sqrt(max(1.0 - rr, 0.0));
  vec3 n = right * q.x + up * q.y - m * mu; // sphere normal facing the viewer
  float cosI = dot(n, uSunDirection);
  float mu0 = max(cosI, 0.0);
  // Lommel-Seeliger: a flat full moon, a soft terminator
  float lit = 2.0 * mu0 / (mu0 + mu + 1e-3) * smoothstep(-0.02, 0.1, cosI);
  // surface fixed on the face: dark maria, bright highlands, crater mottling, a rayed crater
  float maria = smoothstep(0.0, 0.4, egFbm(q * 1.2 + vec2(4.3, -1.9), 4));
  float albedo = 0.9 - 0.36 * maria;
  albedo *= 0.9 + 0.1 * egNoise(q * 6.0 + vec2(17.0, 3.0));
  albedo += 0.045 * egNoise(q * 15.0 - 9.0);
  vec2 ty = q - vec2(-0.2, -0.6);
  albedo += 0.22 * exp(-dot(ty, ty) * 110.0);
  // faint earthshine on the unlit part
  vec3 col = uMoonDisc.rgb * albedo * (lit + 0.03 * vec3(0.8, 0.9, 1.15));
  if (uWorldState.z > 0.0) {
    // Inverted World: eclipsed (dark face, thin pale ring at the limb), then gone
    float ecl = smoothstep(0.0, 0.32, uWorldState.z);
    float gone = smoothstep(0.3, 0.72, uWorldState.z);
    float ring = exp(-(1.0 - r) * 26.0) * ecl;
    col = (col * (1.0 - ecl) + vec3(0.42, 0.46, 0.55) * ring) * (1.0 - gone);
    return vec4(col * disc, disc * (1.0 - gone));
  }
  return vec4(col * disc, disc);
}

// ---- blood moon (Inverted World) ----------------------------------------------------

// The crimson blood moon: a huge, eclipsed, detailed sphere. rgb = radiance (disc + the
// thin glow just outside the limb), a = disc coverage (hides what lies behind it).
// uBloodMoon: x = visibility, y = angular radius, z = reveal (0 dark eclipsed disc ..
// 0.15-0.35 thin crimson ring .. 1 crimson spread from the limb inward), w = pulse.
vec4 egBloodMoonDisc(vec3 dir, float pixAngle) {
  float vis = uBloodMoon.x;
  if (vis <= 0.001) return vec4(0.0);
  vec3 m = uBloodMoonDir;
  float radius = uBloodMoon.y * (1.0 + 0.05 * uInvSky.z);
  float cosd = dot(dir, m);
  if (cosd < 1.0 - 1.28 * radius * radius) return vec4(0.0); // farther than 1.6 radii
  vec3 right;
  vec3 up;
  egBodyFrame(m, right, up);
  vec3 o = dir - m * cosd;
  vec2 q = vec2(dot(o, right), dot(o, up)) / radius;
  float r = length(q);
  float aa = pixAngle / radius;
  float horizon = smoothstep(-0.0015, 0.0025, dir.y);
  float disc = (1.0 - smoothstep(1.0 - aa, 1.0 + aa, r)) * horizon;
  float reveal = uBloodMoon.z;
  // slow, faint, supernatural breathing (uBloodMoon.w already carries the event pulse)
  float breath = 1.0 + 0.035 * sin(uTime * 0.29) + 0.45 * uBloodMoon.w;
  // air mass: dimmer and deeper red toward the horizon (varies across the big disc)
  float low = 1.0 - smoothstep(-0.02, 0.3, dir.y);
  vec3 ext = mix(vec3(1.0), vec3(0.6, 0.27, 0.24), low);

  // outside the limb: the thin corona-like ring of the eclipse, later the glowing limb
  float ringAmt = smoothstep(0.07, 0.2, reveal) * (1.0 - smoothstep(0.4, 0.85, reveal));
  float outside = max(r - 1.0, 0.0);
  vec3 glow = vec3(0.85, 0.1, 0.05) * (ringAmt * (exp(-outside * 40.0) * 0.9 + exp(-outside * 7.0) * 0.12))
    + vec3(0.55, 0.045, 0.03) * (reveal * exp(-outside * 16.0) * 0.2);
  glow *= (1.0 - disc) * horizon * breath * ext;
  if (disc <= 0.0) return vec4(glow * vis, 0.0);

  // the face (rotated a little when the moon "changes" while out of view)
  float rot = 0.55 * uInvSky.z;
  float cr = cos(rot);
  float sr = sin(rot);
  vec2 qf = vec2(cr * q.x - sr * q.y, sr * q.x + cr * q.y);
  float lod = log2(max(aa * 0.5 * uMoonMapSize, 1.0));
  vec4 tex = textureLod(uMoonMap, qf * 0.5 + 0.5, lod);
  float albedo = tex.r;
  float relief = (tex.g - 0.5) * 2.0;
  float maria = tex.b;
  float fine = tex.a - 0.5;

  // sphere shading: Lommel-Seeliger with a soft terminator, limb darkening, baked relief
  float mu = sqrt(max(1.0 - r * r, 0.0));
  vec3 n = vec3(q, mu);
  float mu0 = dot(n, EG_BLOOD_L);
  float ls = 2.0 * max(mu0, 0.0) / (max(mu0, 0.0) + mu + 1e-3);
  float shade = ls * smoothstep(-0.1, 0.32, mu0) * (0.7 + 0.3 * sqrt(mu));
  shade = max(shade * (1.0 + 1.1 * relief), 0.0);

  // the umbra of the eclipse: darker toward the lower left, coppery toward the far limb
  vec2 uc = vec2(-0.36, -0.26);
  float umbra = smoothstep(0.0, 1.35, length(q - uc));
  umbra *= 1.0 - 0.35 * uInvSky.z;
  vec3 deep = vec3(0.16, 0.008, 0.014);
  vec3 midC = vec3(0.42, 0.022, 0.028);
  vec3 bright = vec3(0.7, 0.075, 0.045);
  vec3 c = mix(deep, midC, smoothstep(0.0, 0.5, umbra));
  c = mix(c, bright, smoothstep(0.45, 1.0, umbra) * 0.7);
  // living surface: the mottling drifts very slowly
  float alive = 1.0 + 0.07 * sin(uTime * 0.13 + fine * 9.0 + maria * 4.0);
  vec3 surf = c * (albedo * 1.5 * shade * alive);
  // a subtle glowing crimson limb
  surf += vec3(0.42, 0.035, 0.03) * (pow(1.0 - mu, 3.0) * 0.45);
  // crimson spreads from the limb inward with the reveal (over the highlands first)
  float spread = r + (0.5 - maria) * 0.22 + fine * 0.25;
  float front = 1.06 - 1.4 * reveal;
  float crimson = smoothstep(front - 0.25, front + 0.03, spread) * smoothstep(0.0, 0.12, reveal);
  // the dark eclipsed disc before it: an ashen, barely lit face
  vec3 dark = vec3(0.012, 0.0065, 0.0065) * albedo * (0.4 + 0.6 * shade);
  vec3 col = mix(dark, surf * breath, crimson) * ext;
  // partly sunk in the horizon haze when low
  float haze = (1.0 - smoothstep(-0.01, 0.1, dir.y)) * 0.4;
  col *= 1.0 - haze;
  return vec4((col * disc + glow) * vis, disc * vis * (1.0 - haze));
}

// ---- stars & Milky Way --------------------------------------------------------------

// colour temperature: blue-white .. white .. yellow .. orange (weighted toward white)
vec3 egStarTint(float t) {
  vec3 c = mix(vec3(0.7, 0.8, 1.0), vec3(1.0), smoothstep(0.0, 0.22, t));
  c = mix(c, vec3(1.0, 0.92, 0.78), smoothstep(0.5, 0.72, t));
  c = mix(c, vec3(1.0, 0.76, 0.55), smoothstep(0.86, 0.97, t));
  return c;
}

// One layer of cell-hashed stars on a cube map in the celestial frame (stable: every
// star is fixed to its cell; the footprint is >= ~1 px so nothing aliases or swims).
//   cells: cells per face edge, prob: star chance per cell, gain: faintest star,
//   sizePx: footprint sigma in pixels, twinkle: scintillation amplitude
vec3 egStarLayer(vec3 cel, float cells, float prob, float gain, float sizePx, float pixAngle, float twinkle, uint salt) {
  vec3 a = abs(cel);
  vec2 uv;
  float face;
  if (a.x >= a.y && a.x >= a.z) {
    uv = cel.yz / a.x;
    face = cel.x > 0.0 ? 0.0 : 1.0;
  } else if (a.y >= a.z) {
    uv = cel.xz / a.y;
    face = cel.y > 0.0 ? 2.0 : 3.0;
  } else {
    uv = cel.xy / a.z;
    face = cel.z > 0.0 ? 4.0 : 5.0;
  }
  vec2 cell = floor((uv * 0.5 + 0.5) * cells);
  uint fi = uint(face);
  uint h = egHash2(uvec2(cell) + uvec2(fi * 7919u + salt, fi * 3571u + salt * 31u));
  vec2 cuv = (cell + 0.5) / cells * 2.0 - 1.0;
  // equal star density per steradian (cube-map cell solid angle)
  float k = 1.0 + dot(cuv, cuv);
  if (egHashToUnit(h) > prob / (k * sqrt(k))) return vec3(0.0);
  uint h2 = egHash2(uvec2(h, h ^ 0x5bd1e995u));
  uint h3 = egHash2(uvec2(h2, salt + 977u));
  float r1 = float(h2 & 0xffffu) * (1.0 / 65536.0);
  float r2 = float(h2 >> 16u) * (1.0 / 65536.0);
  float r3 = float(h3 & 0xffffu) * (1.0 / 65536.0);
  float r4 = float(h3 >> 16u) * (1.0 / 65536.0);
  vec2 suv = (cell + 0.24 + 0.52 * vec2(r1, r2)) / cells * 2.0 - 1.0;
  float sgn = mod(face, 2.0) < 0.5 ? 1.0 : -1.0;
  vec3 sd = face < 1.5 ? vec3(sgn, suv.x, suv.y) : (face < 3.5 ? vec3(suv.x, sgn, suv.y) : vec3(suv.x, suv.y, sgn));
  float ang = length(cross(normalize(sd), cel));
  float x = ang / (pixAngle * sizePx);
  float profile = exp(-0.5 * x * x);
  // magnitudes: many faint stars, few bright ones (N(>F) ~ F^-1.3)
  float flux = min(pow(max(r3, 1e-3), -0.75), 40.0);
  float tw = 1.0 + twinkle * (0.6 * sin(uTime * (1.7 + 2.9 * r1) + 6.2831 * r4) + 0.4 * sin(uTime * (5.3 + 4.1 * r2) + 6.2831 * r3));
  if (uSkyInv.w > 0.0) {
    // Inverted World: a few stars slowly fade out of existence and back
    float sel = egHashToUnit(egHash2(uvec2(h3, h ^ 0x27d4eb2du)));
    if (sel < 0.22) {
      float ph = sin(uTime * (0.035 + 0.09 * fract(sel * 37.1)) + 6.2831 * fract(sel * 91.7));
      tw *= 1.0 - uSkyInv.w * (1.0 - smoothstep(-0.75, 0.05, ph));
    }
  }
  return egStarTint(r4) * (gain * flux * profile * tw);
}

#if EG_STAR_DETAIL == 1
// Soft band of unresolved stars with dark dust lanes; band = 0..1 galactic-plane weight.
vec3 egMilkyWay(vec3 cel, out float band) {
  float b = dot(cel, uGalaxyPole);
  band = exp(-b * b * 22.0);
  if (band < 0.02) return vec3(0.0);
  vec3 gy = cross(uGalaxyPole, uGalaxyCenter);
  float l = atan(dot(cel, gy), dot(cel, uGalaxyCenter));
  // two texture periods around the band: seamless across the atan wrap (explicit LOD)
  vec2 uv = vec2(l * (2.0 / 6.2831853), b * 1.7);
  float n1 = textureLod(uCloudMap, uv + vec2(0.31, 0.47), 1.5).b;
  float n2 = textureLod(uCloudMap, uv * 4.0 + vec2(0.13, 0.71), 1.0).a;
  float bulge = exp(-l * l * 1.6) * exp(-b * b * 55.0);
  float glow = band * (0.4 + 0.6 * smoothstep(0.3, 0.8, n1)) * (0.75 + 0.5 * n2) + bulge * 0.9;
  float lb = (b - 0.03 * (n1 - 0.5)) * 17.0;
  float lane = exp(-lb * lb) * smoothstep(0.32, 0.7, n2 * 0.6 + n1 * 0.4);
  glow *= 1.0 - 0.75 * lane;
  vec3 tint = mix(vec3(0.66, 0.74, 1.0), vec3(1.0, 0.87, 0.7), clamp(bulge * 1.4, 0.0, 1.0));
  return tint * glow;
}
#endif

// ---- clouds -------------------------------------------------------------------------

float egCloudLod(float footprint, float period) {
  return log2(max(footprint * (EG_MAP_SIZE / period), 1.0));
}

// Puff detail at xz in one fetch: x = billows (1 = puff centre), y = wisps (fine fBm).
vec2 egCloudDetail(vec2 xz, float lod) {
  return textureLod(uCloudMap, (xz + uCloudOffset.zw) * (1.0 / EG_CLOUD_DETAIL_PERIOD), lod).ga;
}

// Top of the cloud column (fraction of the layer) for the shape value s. The Inverted
// World grows the columns into towers (uSkyInv.z; 0 in the garden).
float egCloudTop(float s) {
  float top = sqrt(s) * 0.95;
  if (uSkyInv.z > 0.0) top = mix(top, sqrt(sqrt(s)) * 0.98, uSkyInv.z);
  return top;
}

// Height-field cumulus density from the shape value s (0 = rim .. 1 = core) and the height
// h in the layer. The column top grows with sqrt(s), so even small clouds stand up, and
// rounds off softly; the base is flat under the core, curls up toward the rims and fades
// in over ~100 m; rims and small clouds stay thin and translucent.
float egCloudProfile(float s, float h) {
  float top = egCloudTop(s);
  float rim = 1.0 - s;
  float bot = 0.03 + 0.12 * rim * rim;
  float base = smoothstep(bot - 0.03, bot + 0.07, h);
  float dome = smoothstep(0.0, 0.28, top - h);
  return base * dome * (0.2 + 0.8 * smoothstep(0.0, 0.55, s));
}

float egCloudHeight(float y) {
  return (y - EG_CLOUD_BOTTOM) * (1.0 / (EG_CLOUD_TOP - EG_CLOUD_BOTTOM));
}

// coarse cloud density at p (no puff detail), used for the light taps
float egCloudCoarse(vec3 p, float lod) {
  float h = egCloudHeight(p.y);
  if (h <= 0.0 || h >= 1.0) return 0.0;
  return egCloudProfile(egCloudShape(p.xz, lod), h);
}

// Conservative (dilated) cloud volume for the surface search: a skirt of ~100 m around
// every cloud, so the coarse search steps cannot slip past thin rims and tops.
bool egCloudNear(vec3 p, float lod) {
  float s = egCloudShapeRaw(p.xz, lod);
  return s > -0.12 && egCloudHeight(p.y) < egCloudTop(max(s, 0.0)) + 0.1;
}

// Lit colour of a cloud sample: tl = transmittance toward the light, h = height in the
// layer, sky = openness to the sky above (0 deep under a tall column .. 1 on the tops and
// rims), phase = scattering toward the viewer.
vec3 egCloudSource(float tl, float h, float sky, float phase) {
  vec3 amb = uCloudAmbient * mix(0.5, 1.15, sky);
  // with a low sun the tops shade toward the violet ambient ...
  float k = mix(0.38, tl, uCloudParams.x) * (1.0 - 0.55 * uCloudGlow.a * h);
  vec3 c = mix(amb, uCloudLitHDR, k) + uCloudSilver * (phase * tl * 0.3);
  // ... while the undersides facing it glow warm
  float under = (1.0 - h) * (1.0 - h);
  // (the low sun reaches the bases from below the cloud, so its own body barely shades them)
  return c + uCloudGlow.rgb * (under * mix(0.6, 1.0, tl) * (0.45 + 0.55 * min(phase * 0.12, 1.5)));
}

// rgb = in-scattered light (premultiplied), a = transmittance
vec4 egCumulus(vec3 ro, vec3 rd, float jitter, float pixAngle) {
  vec4 res = vec4(0.0, 0.0, 0.0, 1.0);
  if (rd.y < 0.012) return res;
  float invY = 1.0 / rd.y;
  float t0 = (EG_CLOUD_BOTTOM - ro.y) * invY;
  float vis = egCloudVisibility(rd.y, t0);
  if (vis < 0.003) return res;
  float foot = t0 * pixAngle / sqrt(max(rd.y, 0.05));
  float lodBase = egCloudLod(foot, EG_CLOUD_BASE_PERIOD);
  float lodDet = egCloudLod(foot, EG_CLOUD_DETAIL_PERIOD);
  float mu = dot(rd, uCloudLightDir);
  // two-lobe phase: a tight silver lining around the light plus a broad forward glow
  float phase = (egPhaseHG(mu, 0.82) * 0.55 + egPhaseHG(mu, 0.35) * 0.45) * 4.0 * EG_PI;
  if (uWorldState.z > 0.0) {
    // Inverted World: the clouds are backlit by the blood moon. Their lining (uCloudSilver,
    // deep crimson) hugs the moon — within about a radius of its limb — instead of the broad
    // garden lobe, which lit the whole deck round the moon near-white; elsewhere it is only
    // a faint crimson edge on the thin parts.
    float muB = dot(rd, uBloodMoonDir);
    float R = max(uBloodMoon.y, 1e-3);
    float lobe = exp((muB - 1.0) * (0.74 / (R * R)));
    phase = mix(phase, 1.0 + 26.0 * lobe * uBloodMoon.x, uWorldState.z);
  }
  vec3 L = uCloudLightDir;
  // lightning flash weight along this ray: tight core round the flash + a broad glow
  float flash = 0.0;
  if (uInvLightning.w > 0.001) {
    float muF = dot(rd, uInvLightning.xyz);
    flash = uInvLightning.w * (exp((muF - 1.0) * 55.0) * 0.9 + exp((muF - 1.0) * 7.0) * 0.18) * (1.0 - 0.6 * uWorldFx.w);
  }
#if EG_CLOUD_STEPS > 0
  float t1 = min((EG_CLOUD_TOP - ro.y) * invY, t0 + 9000.0);
  float dt = (t1 - t0) / float(EG_CLOUD_SEARCH);
  float lodSearch = lodBase + 1.0;
  float sigma = 0.011 * uCloudParams.y;
  float ds = EG_CLOUD_DS * mix(1.15, 0.85, rd.y);
  float T = 1.0;
  vec3 acc = vec3(0.0);
  float ts = t0;
  // Up to three search + integrate passes: whenever a pass ends with the ray still
  // translucent (it grazed a rim or the skirt of a cloud), the search goes on behind it.
  // (Stopping after any small accumulation left hard-edged holes — "cracks" — wherever a
  // nearer rim absorbed a little and the cloud behind was never integrated.)
  for (int pass = 0; pass < 3; pass++) {
    // 1) find where the ray reaches the dilated cloud volume: coarse march + bisection.
    //    No per-pixel jitter: the entry point varies smoothly across the screen.
    float ta = ts;
    float tb = -1.0;
    for (int i = 0; i < EG_CLOUD_SEARCH; i++) {
      float tq = ts + dt * (float(i) + 0.5);
      if (tq > t1) break;
      if (egCloudNear(ro + rd * tq, lodSearch)) {
        tb = tq;
        break;
      }
      ta = tq;
    }
    if (tb < 0.0) break;
    for (int k = 0; k < 4; k++) {
      float tm = 0.5 * (ta + tb);
      if (egCloudNear(ro + rd * tm, lodSearch)) tb = tm;
      else ta = tm;
    }
    // 2) integrate the soft density from just outside the surface (fixed step length)
    float t = ta + ds * 0.5;
    for (int i = 0; i < EG_CLOUD_STEPS; i++) {
      vec3 p = ro + rd * t;
      t += ds;
      float h = egCloudHeight(p.y);
      if (h <= 0.0 || h >= 1.0) continue;
      float s = egCloudShape(p.xz, lodBase);
      float d = egCloudProfile(s, h);
      if (d <= 0.0) continue;
      // erode with the detail (strongest where the cloud is thin): wisps toward the base,
      // billows on the sides and tops; the pattern shifts with height so the sides bulge
      vec2 det = egCloudDetail(p.xz + vec2(380.0, -240.0) * h, lodDet);
      float n = mix(det.y, det.x, smoothstep(0.12, 0.6, h));
      float e = (1.0 - n) * (0.34 + 0.22 * h) * (1.0 - 0.5 * d);
      d = clamp((d - e) / (1.0 - e), 0.0, 1.0);
      if (d <= 0.0) continue;
      // light: two taps toward the light through the coarse shape plus the local density
      float d1 = egCloudCoarse(p + L * 90.0, lodBase + 0.5);
      float d2 = egCloudCoarse(p + L * 330.0, lodBase + 1.0);
      float tl = exp(-(d * 25.0 + d1 * 90.0 + d2 * 240.0) * sigma * 0.8);
      // sky light: dimmer deep under a tall column (darker bases), full on tops and rims
      float sky = exp(-max(egCloudTop(s) - h, 0.0) * 2.2);
      float a = 1.0 - exp(-d * sigma * ds);
      // creases between the billows catch less light: cauliflower structure inside
      float crease = mix(0.7, 1.0, smoothstep(0.15, 0.85, n));
      vec3 src = egCloudSource(tl, h, sky, phase * (1.6 - 0.8 * d));
      // lightning lights the cloud interior round the flash (Inverted World; 0 otherwise)
      if (flash > 0.0) src += EG_FLASH_COLOR * (flash * (0.3 + 0.7 * d) * (0.6 + 0.4 * n));
      acc += T * a * crease * src;
      T *= 1.0 - a;
      if (T < 0.02) break;
    }
    if (T < 0.08) break;
    ts = t;
  }
  res.rgb = acc * vis;
  res.a = 1.0 - (1.0 - T) * vis;
#else
  // one cheap layer through the cloud core
  float t = (EG_CLOUD_CORE - ro.y) * invY;
  vec3 p = ro + rd * t;
  float s = egCloudShape(p.xz, lodBase);
  if (s <= 0.0) return res;
  float e = (1.0 - egCloudDetail(p.xz, lodDet).x) * 0.3;
  float d = clamp((s - e) / (1.0 - e), 0.0, 1.0);
  float sl = egCloudShape(p.xz + L.xz * (380.0 / max(length(L.xz), 0.25)), lodBase + 1.0);
  float tl = exp(-sl * 2.6) * (0.5 + 0.5 * (1.0 - s));
  float alpha = smoothstep(0.0, 0.5, d) * min(0.92 * uCloudParams.y, 1.0) * vis;
  vec3 src = egCloudSource(tl, 0.35 + 0.5 * s, 1.0 - 0.5 * s, phase);
  if (flash > 0.0) src += EG_FLASH_COLOR * (flash * (0.3 + 0.7 * d));
  res.rgb = src * alpha;
  res.a = 1.0 - alpha;
#endif
  return res;
}

// High, thin cirrus (one layer): patchy fibrous veils that catch the sun after it has
// set for the meadow.
vec4 egCirrus(vec3 ro, vec3 rd, float pixAngle) {
  vec4 res = vec4(0.0, 0.0, 0.0, 1.0);
  float amount = uCloudParams.w;
  if (rd.y < 0.012 || amount <= 0.001) return res;
  float t = (EG_CIRRUS_HEIGHT - ro.y) / rd.y;
  float vis = egCloudVisibility(rd.y, t * 0.5);
  if (vis < 0.003) return res;
  vec2 xz = ro.xz + rd.xz * t;
  vec2 q = vec2(dot(xz, EG_CIRRUS_ALONG), dot(xz, vec2(-EG_CIRRUS_ALONG.y, EG_CIRRUS_ALONG.x))) + uCirrusOffset;
  vec2 uv = q * vec2(1.0 / EG_CIRRUS_PERIOD_ALONG, 1.0 / EG_CIRRUS_PERIOD_ACROSS);
  float lod = egCloudLod(t * pixAngle / sqrt(max(rd.y, 0.05)), EG_CIRRUS_PERIOD_ACROSS);
  float body = textureLod(uCloudMap, uv, lod).b;
  float fib = textureLod(uCloudMap, uv * vec2(2.0, 3.0) + vec2(0.41, 0.13), lod + 1.0).a;
  float veil = smoothstep(0.55, 0.78, body);
  float c = veil * smoothstep(0.38, 0.85, fib * 0.65 + body * 0.35) * amount;
  float phase = egPhaseHG(dot(rd, uCloudLightDir), 0.6) * 4.0 * EG_PI;
  float alpha = c * 0.5 * vis;
  res.rgb = (uCirrusColor + uCloudSilver * (phase * 0.25)) * alpha;
  res.a = 1.0 - alpha;
  return res;
}

// ---- Inverted World extras ----------------------------------------------------------

// The upside-down garden: the same meadow, mirrored, hanging EG_INV_LAND_HEIGHT above it.
// Glimpsed only in drifting "thin places" and through gaps in the clouds, a dark
// silhouette with crimson-lit slopes and a faint silver sheen. rgb = colour, a = opacity.
vec4 egInvertedLand(vec3 ro, vec3 rd, vec3 skyCol) {
  if (rd.y < 0.14) return vec4(0.0);
  float t = (EG_INV_LAND_HEIGHT - ro.y) / rd.y;
  vec2 xz = ro.xz + rd.xz * t;
  float m = textureLod(uCloudMap, xz * (1.0 / 47000.0) + vec2(0.37, 0.11) + vec2(1.3e-5, 0.6e-5) * uTime, 0.0).b;
  float thin = smoothstep(0.54, 0.74, m);
  // never in front of the blood moon
  float muB = dot(rd, uBloodMoonDir);
  float thB = sqrt(max(2.0 - 2.0 * muB, 0.0));
  float amt = thin * uWorldState.z * exp(-t * (1.0 / 15000.0)) * smoothstep(0.14, 0.3, rd.y)
    * smoothstep(1.6, 4.0, thB / max(uBloodMoon.y, 1e-3));
  if (amt < 0.004) return vec4(0.0);
  // mirrored terrain relief (exaggerated so the hanging hills read from 5 km below)
  const float e = 40.0;
  float h0 = egTerrainHeight(xz);
  float hx = egTerrainHeight(xz + vec2(e, 0.0));
  float hz = egTerrainHeight(xz + vec2(0.0, e));
  vec3 n = normalize(vec3(-(hx - h0) * (7.0 / e), -1.0, -(hz - h0) * (7.0 / e)));
  float lit = max(dot(n, uBloodMoonDir), 0.0);
  float rim = pow(1.0 - abs(dot(n, rd)), 3.0);
  // meadow mottling on the far side, drained of colour
  float mott = textureLod(uCloudMap, xz * (1.0 / 2600.0), 1.0).a;
  vec3 col = vec3(0.012, 0.009, 0.016) * (0.7 + 0.6 * mott);
  col += vec3(0.2, 0.018, 0.02) * (lit * uBloodMoon.x * (0.3 + 0.7 * uBloodMoon.z));
  col += vec3(0.05, 0.055, 0.07) * rim;
  col *= 1.0 - 0.35 * smoothstep(-20.0, 30.0, h0);
  // the haze in between: the far side melts into the sky
  col = mix(col, skyCol, (1.0 - exp(-t * (1.0 / 9000.0))) * 0.6);
  return vec4(col, amt * 0.75);
}

// A vast dark mass suggested inside the distant clouds at azimuth uInvSky.y (event hook):
// never a shape, only a darker, denser region rising from the horizon. 0..1.
float egSkyMass(vec3 dir) {
  if (uInvSky.x <= 0.001 || dir.y > 0.32 || dir.y < -0.02) return 0.0;
  float az = atan(dir.x, -dir.z);
  float da = mod(az - uInvSky.y + EG_PI, 2.0 * EG_PI) - EG_PI;
  float u = da / 0.34;
  if (abs(u) > 1.6) return 0.0;
  float n = textureLod(uCloudMap, vec2(az * 0.9, dir.y * 3.0) + vec2(0.2, uTime * 0.002), 2.0).b;
  float top = 0.2 * exp(-u * u * 1.3) * (0.75 + 0.5 * n) - 0.02;
  return smoothstep(0.0, 0.07, top - dir.y) * (1.0 - smoothstep(0.6, 1.6, abs(u))) * uInvSky.x;
}
