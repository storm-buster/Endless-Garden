/**
 * Drifting petals — garden-material hooks (see shaders/materials/gardenMaterial.ts).
 *
 * Each petal is one instance of a tiny curved petal mesh. Everything is evaluated in the
 * vertex shader from per-instance seeds + uTime:
 *   - carried by the breeze (uWindOffset, i.e. the same advection as the grass waves),
 *     pushed and lifted by passing gusts (egWindVector / egWindGustAt)
 *   - fluttering fall (falling-leaf sway), re-entering at the top of a terrain-relative
 *     layer, wrapped around the camera so the drift never runs out
 *   - tumbling around a per-petal axis with a little wobble
 *   - scaled to zero near the wrap boundaries and below its visibility threshold
 * The petal transform is applied in object space (the mesh sits at the origin), so the
 * standard lighting, translucency, firefly light and fog of the garden material apply.
 */
export const PETAL_VERTEX_PARS = /* glsl */ `
attribute vec4 aPetalA;   // tile u, tile v, height phase, length (m)
attribute vec4 aPetalB;   // spin axis polar, spin axis azimuth, spin rate (rad/s), spin phase
attribute vec3 aPetalC;   // colour (linear)
attribute vec4 aPetalD;   // fall speed (m/s), sway rate (rad/s), visibility threshold, seed
uniform float uPetalTile;
uniform float uPetalHeight;
uniform float uPetalVisibility;
uniform float uPetalDrift;
varying vec3 vPetalColor;
varying float vPetalT;

mat3 egPetalRotation() {
  float egT = uTime;
  float egSa = sin(aPetalB.x);
  vec3 egAx = vec3(egSa * cos(aPetalB.y), cos(aPetalB.x), egSa * sin(aPetalB.y));
  float egAng = aPetalB.z * egT + aPetalB.w + 0.55 * sin(egT * 1.9 + aPetalD.w * 6.2831);
  float egC = cos(egAng);
  float egS = sin(egAng);
  float egIc = 1.0 - egC;
  return mat3(
    egC + egAx.x * egAx.x * egIc, egAx.y * egAx.x * egIc + egAx.z * egS, egAx.z * egAx.x * egIc - egAx.y * egS,
    egAx.x * egAx.y * egIc - egAx.z * egS, egC + egAx.y * egAx.y * egIc, egAx.z * egAx.y * egIc + egAx.x * egS,
    egAx.x * egAx.z * egIc + egAx.y * egS, egAx.y * egAx.z * egIc - egAx.x * egS, egC + egAx.z * egAx.z * egIc
  );
}

// xyz = world-space centre, w = scale (0 = hidden)
vec4 egPetalPlacement() {
  float egT = uTime;
  float egL = uPetalTile;
  vec2 egBase = aPetalA.xy * egL + uWindOffset * uPetalDrift;
  vec2 egRel = mod(egBase - cameraPosition.xz + 0.5 * egL, egL) - 0.5 * egL;
  vec2 egXz = cameraPosition.xz + egRel;
  // fluttering fall through a terrain-relative layer
  float egY01 = fract(aPetalA.z - egT * aPetalD.x / uPetalHeight);
  float egSw = aPetalD.y;
  egXz += vec2(sin(egT * egSw + aPetalD.w * 6.2831), cos(egT * egSw * 0.83 + aPetalD.w * 4.1)) * 0.32;
  // gusts push and lift
  float egGust = egWindGustAt(egXz);
  egXz += egWindVector(egXz, aPetalD.w) * 0.8;
  float egH = 0.1 + egY01 * uPetalHeight + egGust * 1.4 * egY01;
  float egFade = (1.0 - smoothstep(0.34, 0.5, length(egRel) / egL))
               * smoothstep(0.0, 0.06, egY01) * (1.0 - smoothstep(0.88, 1.0, egY01));
  float egVis = smoothstep(aPetalD.z, aPetalD.z + 0.1, uPetalVisibility);
  vec3 egP = vec3(egXz.x, egTerrainHeight(egXz) + egH, egXz.y);
  // never drift through the lens: petals shrink away inside the last metre
  egFade *= smoothstep(0.45, 1.1, distance(egP, uNatureViewPos));
  return vec4(egP, aPetalA.w * egFade * egVis);
}
`

export const PETAL_VERTEX_NORMAL = /* glsl */ `
objectNormal = egPetalRotation() * objectNormal;
`

export const PETAL_VERTEX_OBJECT = /* glsl */ `
{
  vec4 egPlace = egPetalPlacement();
  transformed = egPlace.xyz + egPetalRotation() * (transformed * egPlace.w);
  vPetalColor = aPetalC;
  vPetalT = uv.y;
}
`

export const PETAL_FRAGMENT_PARS = /* glsl */ `
varying vec3 vPetalColor;
varying float vPetalT;
`

export const PETAL_FRAGMENT_COLOR = /* glsl */ `
// a touch deeper at the base, paler toward the tip
diffuseColor.rgb = vPetalColor * mix(0.78, 1.06, smoothstep(0.0, 0.8, vPetalT));
`
