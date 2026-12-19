// EXTENSION POINT — owned by the Atmosphere workstream.
// GLSL declarations for src/systems/lighting/atmosphereUniforms.ts (keep in sync).
// Bound into every garden material and every withSharedUniforms() ShaderMaterial.
#ifndef EG_ATMOSPHERE_UNIFORMS
#define EG_ATMOSPHERE_UNIFORMS

// Tileable sky noise (RGBA8, mipmapped, repeat), generated once on the GPU:
//   r = cloud shape, g = cloud detail (puffs), b = broad smooth fBm, a = fine fBm.
// While the sky is not mounted it is a 1x1 placeholder with r = 0 (no clouds).
uniform sampler2D uCloudMap;
uniform vec4 uCloudOffset;      // xy = drift of the cloud shape, zw = drift of the detail (m, wrapped)
uniform vec2 uCirrusOffset;     // drift of the cirrus veil in its stretched frame (m, wrapped)
uniform vec3 uCloudOrigin;      // camera position for cloud parallax (usable in post-processing)
uniform vec3 uCloudLightDir;    // direction the clouds are lit from (the sun; the moon at night)
uniform vec4 uCloudParams;      // x = directional light contrast 0..1, y = density scale,
                                // z = ground cloud-shadow strength 0..1, w = cirrus amount 0..1
uniform vec3 uCloudSilver;      // forward-scattering (silver lining) colour * strength
uniform vec3 uCloudLitHDR;      // radiance of fully lit cloud parts (palette cloudLit * brightness)
uniform vec3 uCloudAmbient;     // radiance of self-shadowed cloud parts (palette cloudShadow)
uniform vec4 uCloudGlow;        // rgb = warm underside glow of a low sun (radiance), a = low-sun factor 0..1
uniform vec3 uCirrusColor;      // lit colour of the high cirrus veil (stays sunlit after sunset)
uniform vec4 uSunDisc;          // rgb = disc radiance (linear HDR), a = angular radius (rad)
uniform vec4 uMoonDisc;         // rgb = disc radiance (linear HDR), a = angular radius (rad)
uniform mat3 uStarRotation;     // world direction -> celestial (equatorial) frame, turns with the sky
uniform vec4 uTwilight;         // rgb = Belt-of-Venus colour * strength, a = Earth's-shadow strength
uniform float uTwilightHeight;  // elevation (dir.y) of the Earth's-shadow edge on the anti-solar side

// Inverted World sky (all zero in the garden; see systems/lighting/atmosphereUniforms.ts)
uniform vec4 uSkyVortex;        // cloud vortex round the blood moon: xy = centre (world xz), z = radius (m), w = twist (rad)
uniform vec4 uSkyInv;           // x = coverage floor, y = vortex-eye clearing, z = tower growth, w = star flicker (all 0..1)
uniform vec4 uSkyHorizonGlow;   // rgb = blood-red glow along the horizon (radiance), a = how far it reaches round from the moon (0..1)

#endif
