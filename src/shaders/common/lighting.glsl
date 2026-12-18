// Extra lighting terms shared by vegetation and terrain. Requires uniforms.glsl.
#ifndef EG_LIGHTING
#define EG_LIGHTING

// Soft local light from the nearest fireflies (world space). Returns irradiance that
// should be multiplied by the surface albedo. Range ~2.5 m, wrapped for thin foliage.
vec3 egFireflyIrradiance(vec3 worldPos, vec3 worldNormal) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < EG_MAX_FIREFLY_LIGHTS; i++) {
    vec4 L = uFireflyLights[i];
    if (L.w <= 0.0) continue;
    vec3 d = L.xyz - worldPos;
    float d2 = dot(d, d);
    float att = L.w / (1.0 + d2 * 5.0);
    att *= 1.0 - smoothstep(2.0, 6.5, d2);
    float ndl = clamp(dot(worldNormal, d * inversesqrt(d2 + 1e-4)) * 0.55 + 0.45, 0.0, 1.0);
    sum += att * ndl;
  }
  return sum * uFireflyLightColor;
}

#endif
