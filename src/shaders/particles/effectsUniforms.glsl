// EXTENSION POINT — owned by the Animation & Effects workstream.
// GLSL declarations for src/systems/effects/effectsUniforms.ts (keep in sync).
#ifndef EG_EFFECTS_UNIFORMS
#define EG_EFFECTS_UNIFORMS

// wind pattern advection (world metres, integral of direction * speed) — see wind.glsl
uniform vec2 uWindOffset;
// travelling gust bands: (along-wind centre in pattern space, width m, amplitude, seed);
// amplitude <= 0 marks an unused slot — see egWindGustAt() in wind.glsl
uniform vec4 uWindGusts[4];

#endif
