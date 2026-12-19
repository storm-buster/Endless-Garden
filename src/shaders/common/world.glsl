// EXTENSION POINT - the dimension uniforms (garden <-> Inverted World).
// Values: src/systems/world/worldUniforms.ts (keep in sync). Helpers: worldFns.glsl.
// With every value at its garden default (all zero) the garden renders unchanged.
#ifndef EG_WORLD_UNIFORMS
#define EG_WORLD_UNIFORMS

uniform vec4 uWorldWave;      // xy = wave origin (world xz), z = front radius (m), w = front half-width (m)
uniform vec4 uWorldState;     // x = blend outside the front (world being left), y = blend inside the front,
                              // z = global blend (sky, lighting, grade), w = hush (stage 1 stillness 0..1)
uniform vec4 uWorldFx;        // x = fracture (stage 2), y = settle (stage 4), z = screen distortion, w = reduced effects (1 = on)

uniform vec3 uBloodMoonDir;   // unit vector toward the blood moon
uniform vec4 uBloodMoon;      // x = visibility 0..1, y = angular radius (rad), z = reveal (0 eclipsed .. 1 crimson), w = pulse 0..1
uniform vec3 uBloodMoonLight; // crimson moonlight colour * intensity (linear)
uniform vec4 uInvLightning;   // xyz = flash direction (unit), w = flash intensity 0..1

uniform vec4 uInvStill;       // motionless patch: xy centre, z radius (m), w amount 0..1
uniform vec4 uInvFront;       // travelling front: xy origin, z front radius (m), w amplitude (>0 gust, <0 windless wave)
uniform vec4 uInvShadow;      // passing shadow: xy centre, z radius (m), w darkness 0..1
uniform vec4 uInvPulse;       // crimson pulse ring: xy origin, z ring radius (m), w intensity 0..1
uniform vec4 uInvGaze;        // x = flowers behind the viewer turn, y = flowers turn to the moon, z = global stillness, w = moon brightening
uniform vec4 uInvFog;         // drifting fog patch: xy centre, z radius (m), w density 0..1
uniform vec4 uInvSky;         // x = cloud silhouette amount, y = silhouette azimuth (rad), z = moon change 0..1, w = reserved
uniform vec4 uInvFlies;       // x = freeze, y = vanish (group near uInvFliesAt), z = gather round the viewer, w = reserved
uniform vec4 uInvFliesAt;     // xy = centre of the vanishing group, z = radius (m)

#endif
