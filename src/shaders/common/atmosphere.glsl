// Analytic sky gradient, aerial-perspective fog and the shared cloud layer.
// Requires uniforms.glsl and atmosphereUniforms.glsl (both part of GLSL_UNIFORMS).
//
// egSkyGradient(dir) is the *single* definition of the sky colour without discs,
// stars or clouds. The sky dome renders it, and egAtmosphereFog() uses it as the fog
// colour, so distant terrain dissolves seamlessly into the horizon at every hour.
// It runs per fragment in every garden material: keep it cheap (no loops, no textures).
//
// The cloud layer (egCloudShape) is shared by the dome clouds, the drifting cloud
// shadows on the meadow (egCloudShadow) and the sun-shaft occlusion
// (egCloudTransmittance), so all three always agree.
#ifndef EG_ATMOSPHERE
#define EG_ATMOSPHERE

#define EG_PI 3.14159265

// Cloud layer geometry (m) — mirrored by CLOUD_LAYER in systems/lighting/atmosphereUniforms.ts.
#define EG_CLOUD_BOTTOM 1500.0
#define EG_CLOUD_TOP 2700.0
#define EG_CLOUD_BASE_PERIOD 16000.0
#define EG_CLOUD_DETAIL_PERIOD 3700.0
#define EG_CIRRUS_HEIGHT 7800.0
#define EG_CIRRUS_PERIOD_ALONG 30000.0
#define EG_CIRRUS_PERIOD_ACROSS 7500.0
// altitude where the cloud columns are densest (ground shadows, sun occlusion)
#define EG_CLOUD_CORE 1820.0

float egPhaseHG(float mu, float g) {
  float g2 = g * g;
  float d = max(1.0 + g2 - 2.0 * g * mu, 1e-4);
  return (1.0 - g2) / (4.0 * EG_PI * d * sqrt(d));
}

// Azimuthal alignment with the sun: 0 = opposite azimuth .. 1 = toward the sun.
float egSunAzimuth(vec3 dir) {
  vec2 sunH = uSunDirection.xz;
  float sunLen = length(sunH);
  float dirLen = length(dir.xz);
  if (sunLen < 1e-4 || dirLen < 1e-4) return 0.5;
  return dot(dir.xz / dirLen, sunH / sunLen) * 0.5 + 0.5;
}

// 0 away from the sun azimuth .. 1 toward it (smooth, concentrated toward the sun)
float egSunSide(vec3 dir) {
  float az = egSunAzimuth(dir);
  az = az * az * (3.0 - 2.0 * az);
  return pow(az, 1.7);
}

vec3 egSkyGradient(vec3 dir) {
  float y = dir.y;
  float yUp = max(y, 0.0);
  float oneMinus = 1.0 - yUp;
  float horizonT = pow(oneMinus, uHorizonSharpness);
  float az = egSunAzimuth(dir);
  float azS = az * az * (3.0 - 2.0 * az);
  float sunSide = pow(azS, 1.7);
  vec3 horizon = mix(uSkyHorizon, uSkyHorizonSun, sunSide);
  // a slightly wider warm band hugging the horizon on the sun side
  float band = pow(oneMinus, uHorizonSharpness * 2.5) * sunSide;
  vec3 col = mix(uSkyZenith, horizon, horizonT);
  col = mix(col, uSkyHorizonSun, band * 0.35);

  // Twilight, anti-solar side: the Earth's shadow (a darker blue band on the horizon
  // that rises as the sun sinks) crowned by the pink Belt of Venus.
  if (uTwilight.a > 0.001) {
    float anti = 1.0 - azS;
    anti *= anti;
    float hs = uTwilightHeight;
    float shade = (1.0 - smoothstep(hs * 0.45, hs + 0.04, yUp)) * anti * uTwilight.a;
    col = mix(col, col * vec3(0.6, 0.66, 0.9), shade);
    float bd = (yUp - hs - 0.07) * 10.0;
    col += uTwilight.rgb * (exp(-bd * bd) * anti);
  }

  // Mie aureole: broad haze glow + tighter forward lobe, stronger near the horizon
  float mu = dot(dir, uSunDirection);
  float glow = egPhaseHG(mu, 0.70) * 1.2 + egPhaseHG(mu, 0.93) * 0.12;
  col += uSunGlow * glow * (0.3 + 0.7 * horizonT);

  // Soft halo around the moon
  float muM = dot(dir, uMoonDirection);
  vec3 moonHalo = uMoonGlow * (egPhaseHG(muM, 0.86) * 0.6 + egPhaseHG(muM, 0.5) * 0.25);

  // Inverted World (a uniform branch: skipped entirely in the garden)
  if (uWorldState.z > 0.0) {
    float b = uWorldState.z;
    // the garden moon is eclipsed with its disc (sky.glsl), and its halo goes with it
    moonHalo *= 1.0 - smoothstep(0.08, 0.5, b);
    // blood-red glow hugging the horizon, gathered toward the blood moon's azimuth
    vec2 mh = uBloodMoonDir.xz;
    float mhl = length(mh);
    float dl = length(dir.xz);
    float azM = mhl > 1e-4 && dl > 1e-4 ? dot(dir.xz / dl, mh / mhl) * 0.5 + 0.5 : 0.5;
    float side = pow(azM, mix(4.5, 0.7, uSkyHorizonGlow.a));
    float hband = pow(oneMinus, 7.0) + 0.22 * pow(oneMinus, 2.2);
    col += uSkyHorizonGlow.rgb * (side * hband) * (1.0 - smoothstep(0.0, -0.12, y));
    // the blood moon's halo: a glowing crimson aura hugging the limb, a wide atmospheric
    // red glow and a faint supernatural breathing (pulse + the crimson-pulse brightening)
    if (uBloodMoon.x > 0.001) {
      float muB = dot(dir, uBloodMoonDir);
      float th = sqrt(max(2.0 - 2.0 * muB, 0.0));
      float R = uBloodMoon.y;
      float x = max(th - R, 0.0) / R;
      float breath = 1.0 + 0.04 * sin(uTime * 0.29) + 0.6 * uBloodMoon.w;
      float halo = 0.22 * exp(-x * 3.2) + 0.1 * exp(-x * 0.7) + 0.03 * exp(-th * 1.6);
      // deeper red and wider in the horizon haze (the moon is low)
      float lowB = 1.0 - smoothstep(0.0, 0.35, uBloodMoonDir.y);
      vec3 hc = mix(vec3(0.42, 0.045, 0.04), vec3(0.5, 0.06, 0.03), lowB);
      float lit = uBloodMoon.x * (0.03 + 0.97 * uBloodMoon.z);
      col += hc * (halo * breath * lit * (1.0 + 0.6 * lowB * horizonT));
    }
  }
  col += moonHalo;

  // Below the horizon blend toward the ground/haze colour (mostly hidden by terrain)
  float below = smoothstep(0.0, -0.18, y);
  col = mix(col, uSkyGround, below);
  return max(col, vec3(0.0));
}

// ---- shared cloud layer -----------------------------------------------------------

// Coverage-thresholded cloud shape at world xz, unclamped: < 0 outside the clouds (how far
// below the coverage threshold), 0 at the rim .. 1 = dense cloud core.
float egCloudShapeRaw(vec2 xz, float lod) {
  float cov = clamp(uCloudCoverage, 0.0, 1.0);
  // Inverted World (uniform branch, skipped in the garden): the cloud deck closes in and
  // winds into a slow vortex round the blood moon, with a thinner eye in front of it
  if (uWorldState.z > 0.0) {
    vec2 d = xz - uSkyVortex.xy;
    float r2 = dot(d, d) / (uSkyVortex.z * uSkyVortex.z);
    float ang = uSkyVortex.w * exp(-r2);
    float c = cos(ang);
    float s = sin(ang);
    vec2 sxz = xz;
    xz = uSkyVortex.xy + vec2(c * d.x - s * d.y, s * d.x + c * d.y);
    // the eye: an angular clearing round the moon as seen from the camera
    vec3 v = normalize(vec3(sxz.x - uCloudOrigin.x, EG_CLOUD_CORE - uCloudOrigin.y, sxz.y - uCloudOrigin.z));
    float th = max(1.0 - dot(v, uBloodMoonDir), 0.0) / max(uBloodMoon.y * uBloodMoon.y, 1e-5);
    cov = max(cov, uSkyInv.x) - uSkyInv.y * exp(-th * 0.16);
  }
  float n = textureLod(uCloudMap, (xz + uCloudOffset.xy) * (1.0 / EG_CLOUD_BASE_PERIOD), lod).r;
  float thr = 0.83 - 0.75 * cov;
  return (n - thr) / max(1.0 - thr, 0.05);
}

// Coverage-thresholded cloud shape at world xz: 0 = clear sky .. 1 = dense cloud core.
float egCloudShape(vec2 xz, float lod) {
  return clamp(egCloudShapeRaw(xz, lod), 0.0, 1.0);
}

// How much of a cloud at distance dist (m) along a ray of elevation dirY survives the
// aerial perspective: clouds dissolve into the horizon haze (matches the fog colour).
float egCloudVisibility(float dirY, float dist) {
  return smoothstep(0.012, 0.12, dirY) * exp(-dist * (1.0 / 26000.0));
}

// Fraction of key light reaching a world-space point through the cloud layer
// (1 = clear, ~0.64 under a dense cloud). Used by every garden material.
float egCloudShadow(vec3 worldPos) {
  float strength = uCloudParams.z;
  if (strength <= 0.001) return 1.0;
  vec3 L = uSunDirection;
  float t = (EG_CLOUD_CORE - worldPos.y) / max(L.y, 0.12);
  float s = egCloudShape(worldPos.xz + L.xz * t, 2.5);
  return 1.0 - strength * smoothstep(0.02, 0.55, s);
}

// Transmittance of the dome's cloud layer along a view direction from the camera
// (0 = fully hidden behind cloud, 1 = clear sky). Used by the post-processing sun shafts.
#define EG_HAS_CLOUD_TRANSMITTANCE
float egCloudTransmittance(vec3 dir) {
  if (dir.y < 0.012) return 1.0;
  float t = (EG_CLOUD_CORE - uCloudOrigin.y) / dir.y;
  float s = egCloudShape(uCloudOrigin.xz + dir.xz * t, 1.0);
  return 1.0 - smoothstep(0.02, 0.4, s) * egCloudVisibility(dir.y, t);
}

// ---- fog ------------------------------------------------------------------------

// Optical depth of an exponential height layer along a ray (Quilez-style integral).
float egHeightFogDepth(float density, float falloff, float baseHeight, vec3 ro, vec3 rd, float dist) {
  float start = density * exp(-falloff * (ro.y - baseHeight));
  float k = falloff * rd.y;
  float integral = abs(k) > 1e-5 ? (1.0 - exp(-k * dist)) / k : dist;
  return start * integral;
}

// Fog colour (rgb) and amount (a) for a world-space point seen from cameraPosition.
vec4 egAtmosphereFog(vec3 worldPos) {
  vec3 ro = cameraPosition;
  vec3 delta = worldPos - ro;
  float dist = length(delta);
  vec3 rd = delta / max(dist, 1e-4);

  // haze: broad layer, thicker in valleys
  float haze = egHeightFogDepth(uFogDensity, uFogHeightFalloff, 0.0, ro, rd, dist);
  float hazeAmt = 1.0 - exp(-haze);
  // guarantee the world edge always disappears into the sky
  hazeAmt = max(hazeAmt, smoothstep(uFogFar * 0.5, uFogFar, dist));

  // fog colour = horizon sky colour in that direction (seamless with the dome)
  vec3 fogDir = normalize(vec3(rd.x, max(rd.y, 0.0) * 0.35 + 0.012, rd.z));
  vec3 hazeCol = egSkyGradient(fogDir);

  // ground mist: thin dense layer around the meadow surface (dawn), drifting in soft
  // patches; it glows toward a low sun
  float mistAmt = 0.0;
  vec3 mistCol = hazeCol;
  if (uMist > 0.001) {
    float patches = textureLod(uCloudMap, (worldPos.xz + vec2(0.35, 0.12) * uTime) * (1.0 / 420.0), 0.0).b;
    // the layer hugs the ground: below the camera's ground level it follows the shaded
    // point down, so valleys get a thin veil instead of an exponentially opaque lake
    float mistBase = min(uMistBaseHeight, worldPos.y - 0.6);
    float mist = egHeightFogDepth(uMist * 0.012, 0.55, mistBase, ro, rd, dist);
    mist *= 0.45 + 1.1 * patches;
    mistAmt = 1.0 - exp(-mist);
    float fwd = egPhaseHG(dot(rd, uSunDirection), 0.6) * 4.0 * EG_PI;
    mistCol = mix(hazeCol, uMistColor * (1.0 + 0.12 * fwd * uGolden), 0.65);
  }

  float amount = 1.0 - (1.0 - hazeAmt) * (1.0 - mistAmt);
  vec3 col = amount > 1e-4 ? (hazeCol * hazeAmt + mistCol * mistAmt * (1.0 - hazeAmt)) / max(hazeAmt + mistAmt * (1.0 - hazeAmt), 1e-4) : hazeCol;

  // Inverted World (uniform branches: skipped entirely in the garden)
  if (uWorldState.z > 0.0) {
    // red forward in-scatter toward the blood moon, strongest in the far haze
    vec3 bl = uBloodMoonLight / max(max(uBloodMoonLight.r, max(uBloodMoonLight.g, uBloodMoonLight.b)), 1.0);
    float fwdB = egPhaseHG(dot(rd, uBloodMoonDir), 0.72) * 4.0 * EG_PI;
    col += bl * ((0.004 + 0.005 * fwdB) * hazeAmt * uWorldState.z);
  }
  if (uInvFog.w > 0.001) {
    // a drifting patch of cold fog: soft column of radius z around xy, hugging the ground
    vec2 o = ro.xz - uInvFog.xy;
    vec2 dxz = delta.xz;
    float a2 = max(dot(dxz, dxz), 1e-4);
    float tc = clamp(-dot(o, dxz) / a2, 0.0, 1.0);
    vec2 cp = o + dxz * tc;
    float R = max(uInvFog.z, 1.0);
    float inside = max(1.0 - dot(cp, cp) / (R * R), 0.0);
    float chord = min(2.0 * R * sqrt(inside), sqrt(a2));
    float yAt = mix(ro.y, worldPos.y, tc) - uMistBaseHeight;
    float od = uInvFog.w * 0.022 * chord * inside * exp(-max(yAt, 0.0) * (1.0 / 16.0));
    float pa = 1.0 - exp(-od);
    vec3 pc = vec3(dot(hazeCol, vec3(0.3, 0.55, 0.15))) * vec3(0.86, 0.9, 1.04) * 1.15 + vec3(0.004, 0.004, 0.006);
    float na = 1.0 - (1.0 - amount) * (1.0 - pa);
    col = na > 1e-4 ? (pc * pa + col * amount * (1.0 - pa)) / max(na, 1e-4) : col;
    amount = na;
  }
  return vec4(col, clamp(amount, 0.0, 1.0));
}

vec3 egApplyFog(vec3 color, vec3 worldPos) {
  vec4 fog = egAtmosphereFog(worldPos);
  return mix(color, fog.rgb, fog.a);
}

#endif
