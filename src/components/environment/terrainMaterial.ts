import { Vector2 } from 'three'
import { createGardenMaterial } from '../../shaders/materials/gardenMaterial'
import { MEADOW_GLSL } from '../../shaders/vegetation/meadowGlsl'
import { FAST_NOISE_GLSL } from '../../shaders/vegetation/fastNoise'
import { TERRAIN_PATCH, type TerrainLodConfig } from '../../systems/terrain/terrainLod'
import { MEADOW_PAINT_GLSL, meadowMapUniforms } from '../vegetation/meadowMap'

/**
 * Terrain material: CDLOD-morphed, GPU-displaced patches (egTerrainHeight) whose
 * colour is the painted meadow — grass greens/straw from the shared grass palette,
 * flower colour patches from the same meadow field the scatter worker uses, wind
 * shimmer that carries the gust waves to the horizon, and a darker "under the
 * blades" ground near the camera where real grass stands.
 */
export const TERRAIN_MAX_LEVELS = 12

const fl = (v: number) => {
  const s = String(v)
  return s.includes('.') || s.includes('e') ? s : `${s}.0`
}

export function createTerrainMaterial(cfg: TerrainLodConfig, dbg = '') {
  const morph: Vector2[] = []
  for (let l = 0; l < TERRAIN_MAX_LEVELS; l++) {
    const end = cfg.ranges[Math.min(l, cfg.levels - 1)]
    const start = l < cfg.levels ? cfg.morphStart[l] : 1e9
    morph.push(new Vector2(start, start >= 1e8 ? 0 : 1 / Math.max(1e-3, end - start)))
  }

  return createGardenMaterial({
    name: 'nature-terrain',
    lighting: 'lambert',
    terrain: true,
    wind: true,
    translucency: 0.3,
    params: { color: 0xffffff },
    uniforms: {
      uTerrainMorph: { value: morph },
      uMeadowPaint: meadowMapUniforms.uMeadowPaint,
      uMeadowMapRect: meadowMapUniforms.uMeadowMapRect,
    },
    vertexPars: /* glsl */ `
      attribute vec4 aNode;               // x0, z0, size, level
      uniform vec2 uTerrainMorph[${TERRAIN_MAX_LEVELS}];   // morph start, 1 / (end - start)
      ${FAST_NOISE_GLSL}
      float vgTerrainH = 0.0;
      bool vgTerrainHaveH = false;

      // CDLOD: patch grid vertex -> world xz, morphed onto the next coarser grid
      vec2 vgTerrainXZ() {
        float sp = aNode.z * ${fl(1 / TERRAIN_PATCH)};
        vec2 g = position.xz;
        vec2 w = aNode.xy + g * sp;
        vec2 mo = uTerrainMorph[int(aNode.w + 0.5)];
        float k = clamp((distance(w, uNatureViewPos.xz) - mo.x) * mo.y, 0.0, 1.0);
        return w - fract(g * 0.5) * 2.0 * sp * k;
      }
    `,
    vertexNormal: /* glsl */ `
      {
        vec2 xz = vgTerrainXZ();
        // normal by forward differences; the step widens with distance, which filters
        // the micro relief out of far normals (no shading shimmer, continuous across LODs)
        float e = clamp(distance(xz, uNatureViewPos.xz) * 0.012, 0.75, 24.0);
        float h0 = egTerrainHeight(xz);
        float hx = vgTerrainHeight(xz + vec2(e, 0.0));
        float hz = vgTerrainHeight(xz + vec2(0.0, e));
        objectNormal = normalize(vec3(h0 - hx, e, h0 - hz));
        vgTerrainH = h0;
        vgTerrainHaveH = true;
      }
    `,
    vertexObject: /* glsl */ `
      {
        vec2 xz = vgTerrainXZ();
        float h = vgTerrainHaveH ? vgTerrainH : egTerrainHeight(xz);
        transformed = vec3(xz.x, h, xz.y);
      }
    `,
    fragmentPars: /* glsl */ `
      ${MEADOW_GLSL}
      ${MEADOW_PAINT_GLSL}
      float vgCanopyShade = 1.0;
    `,
    fragmentColor: dbg.includes('flat') ? 'diffuseColor.rgb = vec3(0.1, 0.2, 0.05); vgCanopyShade = 1.0;' : /* glsl */ `
      {
        vec3 P = vEgWorldPos;
        vec2 xz = P.xz;
        float dist = length(P - uNatureViewPos);
        // metres covered by one pixel: band-limits every detail layer (no shimmer)
        float foot = max(length(fwidth(xz)), 1e-4);
        // the meadow field: one fetch from the camera-centred paint map where it covers
        // the ground (most of the screen), the full field evaluation beyond
        vec4 bloom;
        float moist;
        if (vgMeadowPaintAt(xz, bloom)) {
          moist = vgMoist(xz, P.y);
        } else {
          VgMeadow m = vgMeadow(xz, P.y);
          bloom = vgMeadowBloom(m, 1.0);
          moist = m.moist;
        }
        float dry = vgGrassDryness(moist, xz);

        // grass canopy tone: broad sweeps + medium tufts + fine (footprint-faded)
        float kMed = smoothstep(9.0, 2.5, foot);
        float kFine = smoothstep(1.6, 0.35, foot);
        float tone = 0.5 + 0.34 * vgNoise(xz * 0.013 + vec2(2.1, 7.7))
                         + 0.2 * vgNoise(xz * 0.075 + vec2(-5.3, 1.4)) * kMed;
        vec3 grass = vgGrassColor(dry, clamp(tone, 0.0, 1.0));
        grass *= 1.0 + 0.2 * vgNoise(xz * 0.55 + vec2(1.3, 3.1)) * kFine;

        // gust waves: bent blades show their lighter sides, all the way to the horizon
        float wave = egWindWave(xz);
        float windK = clamp(uWindStrength * 1.4 + uWindGust, 0.0, 1.2);
        grass = mix(grass, grass * 1.32 + vec3(0.010, 0.012, 0.004), wave * windK * 0.32);

        // near the camera the ground between real blades shows: darker, earthy
        float grassFar = uNatureFade.w * uDistanceScale;
        float canopy = smoothstep(grassFar * 0.12, grassFar * 1.05, dist);
        vec3 under = mix(VG_GRASS_BASE, VG_SOIL, 0.22 + 0.25 * dry) * (0.85 + 0.3 * tone);
        vec3 col = mix(under, grass, mix(0.72, 1.0, canopy));
        vgCanopyShade = mix(0.82, 1.0, canopy);

        // painted blooms: faint where real flowers stand, full where they have thinned out
        float flowerFar = uNatureFade.z * uDistanceScale;
        float paint = smoothstep(uNatureFade.y * 0.6, flowerFar * 1.05, dist);
        vec3 V = normalize(P - uNatureViewPos);
        float graze = 1.0 - abs(V.y);
        float cov = bloom.a * mix(0.16, 1.0, paint) * mix(0.85, 1.3, graze * graze);
        // impressionist dabs (~1 m) that average out to the coverage with distance
        float dabN = vgNoise(xz * 1.15 + vec2(4.2, -2.6)) * 0.5 + 0.5;
        // (no dabs where real flowers stand: near the camera they read as grey stains)
        float dabK = smoothstep(1.4, 0.35, foot) * smoothstep(0.12, 0.55, paint);
        float dab = smoothstep(1.0 - cov - 0.16, 1.0 - cov + 0.16, dabN);
        float bloomAmt = clamp(mix(cov, dab, dabK), 0.0, 0.9);
        // at night most blooms close (daisy = "day's eye") and colour vision fades: the
        // painted far meadow sinks back into the dark grass instead of glowing grey
        bloomAmt *= 1.0 - 0.55 * uNight;
        float hue = vgNoise(xz * 0.34 + vec2(-7.1, 2.2)) * mix(0.25, 0.08, smoothstep(0.4, 4.0, foot));
        vec3 bloomCol = bloom.rgb * (1.0 + hue);
        col = mix(col, bloomCol, bloomAmt);

        diffuseColor.rgb = col;
      }
    `,
    fragmentLight: /* glsl */ `
      // under the blades near the camera: less sun and sky reach the ground
      reflectedLight.directDiffuse *= vgCanopyShade;
      irradiance *= mix(0.75, 1.0, vgCanopyShade);
      // A grass canopy seen from afar is not Lambertian: looking toward the key light you
      // see the shaded sides of the blades, with the light behind you their lit sides
      // (hotspot). Only the painted far meadow needs it; near the camera real blades stand.
      {
        vec3 vgV = vEgWorldPos - uNatureViewPos;
        float vgD = length(vgV);
        vgV /= max(vgD, 1e-3);
        float vgLh = length(uKeyLightDirection.xz);
        float vgFacing = dot(normalize(vgV.xz + vec2(1e-6)), uKeyLightDirection.xz / max(vgLh, 1e-4));
        float vgK = smoothstep(uNatureFade.w * 0.5, uNatureFade.w * 2.0, vgD) * (1.0 - abs(vgV.y)) * vgLh;
        reflectedLight.directDiffuse *= 1.0 + vgK * (vgFacing > 0.0 ? -0.5 * vgFacing : -0.15 * vgFacing);
      }
    `,
  })
}
