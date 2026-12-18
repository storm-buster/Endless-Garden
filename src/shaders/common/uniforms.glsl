// Shared uniforms — values live in src/systems/lighting/sharedUniforms.ts and are
// updated once per frame by the EnvironmentController / WindSystem / Fireflies.
// Every material that includes this chunk must merge `sharedUniforms` into its uniforms.
#ifndef EG_UNIFORMS
#define EG_UNIFORMS

// time
uniform float uTime;            // seconds since start (animation clock)
uniform float uTimeOfDay;       // hours [0, 24)
uniform float uDayFactor;       // 0 = deep night .. 1 = full day
uniform float uNight;           // 1 - uDayFactor, eased

// celestial
uniform vec3 uSunDirection;     // world space, unit, pointing toward the sun
uniform vec3 uMoonDirection;    // world space, unit, pointing toward the moon
uniform vec3 uSunColor;         // radiance of the sun disc (linear, HDR)
uniform vec3 uMoonColor;        // radiance of the moon disc (linear)

// key light (the sun by day, the moon by night) — matches the scene's SunLight
uniform vec3 uKeyLightDirection;
uniform vec3 uKeyLightColor;    // colour * intensity

// sky gradient (see atmosphere.glsl)
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;       // horizon colour away from the sun
uniform vec3 uSkyHorizonSun;    // horizon colour below the sun (sunset band)
uniform vec3 uSunGlow;          // aureole colour * strength
uniform vec3 uMoonGlow;         // moon halo colour * strength
uniform vec3 uSkyGround;        // colour below the horizon
uniform float uHorizonSharpness;

// ambient
uniform vec3 uAmbientSky;       // hemisphere sky irradiance (colour * intensity)
uniform vec3 uAmbientGround;    // hemisphere ground irradiance

// fog & mist
uniform float uFogDensity;      // haze extinction at altitude 0 (1/m)
uniform float uFogHeightFalloff;// haze height falloff (1/m)
uniform float uFogFar;          // distance where fog reaches 100 %
uniform float uMist;            // ground mist amount 0..1 (dawn)
uniform float uMistBaseHeight;  // world height of the mist layer base
uniform vec3 uMistColor;        // lit mist colour

// clouds
uniform float uCloudCoverage;   // 0..1
uniform vec3 uCloudLit;         // sun/moon-lit cloud colour
uniform vec3 uCloudShadow;      // shadowed cloud colour

// phenomena
uniform float uStarVisibility;  // 0..1
uniform float uFireflyActivity; // 0..1
uniform float uTranslucency;    // global petal/grass back-light strength
uniform float uDew;             // dawn dew glints 0..1
uniform float uGolden;          // golden-hour/sunset warmth 0..1

// wind
uniform vec2 uWindDirection;    // unit xz direction the wind blows toward
uniform float uWindStrength;    // 0..1 base strength
uniform float uWindGust;        // 0..1 current gust envelope
uniform float uWindScroll;      // metres the gust pattern has travelled (integrated)

// firefly light proxies (xyz = world position, w = intensity; w <= 0 means unused)
uniform vec4 uFireflyLights[EG_MAX_FIREFLY_LIGHTS];
uniform vec3 uFireflyLightColor;

// adaptive performance: multiplies vegetation fade distances (0.5..1)
uniform float uDistanceScale;

#endif
