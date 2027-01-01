// Terrain height field — twin of src/systems/terrain/heightField.ts. Requires noise.glsl.
#ifndef EG_TERRAIN
#define EG_TERRAIN

float egTerrainHeight(vec2 xz) {
  float h = 0.0;
  h += 30.0 * egFbm(xz * 0.0011 + vec2(11.3, -7.1), 3);
  h += 10.0 * egFbm(xz * 0.0048 + vec2(-3.7, 5.9), 3);
  h += 1.4 * egFbm(xz * 0.021 + vec2(8.1, 2.3), 2);
  h += 0.16 * egNoise(xz * 0.13 + vec2(1.7, -4.2));
  // Phase 7A regional landforms (systems/terrain/landscape.ts; GLSL_TERRAIN prepends it)
  h += egLandscape(xz, h);
  // the Tree of Eternity's pond basin and the chapel's pad (identity elsewhere; GLSL_TERRAIN prepends both)
  return egChapelTerrainShape(xz, egTreeTerrainShape(xz, h));
}

// Unit normal by central differences (eps must match heightField.ts).
vec3 egTerrainNormal(vec2 xz) {
  const float e = 0.75;
  float hl = egTerrainHeight(xz - vec2(e, 0.0));
  float hr = egTerrainHeight(xz + vec2(e, 0.0));
  float hd = egTerrainHeight(xz - vec2(0.0, e));
  float hu = egTerrainHeight(xz + vec2(0.0, e));
  return normalize(vec3(hl - hr, 2.0 * e, hd - hu));
}

#endif
