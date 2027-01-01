import { Vector2 } from 'three'
import { createGardenMaterial } from '../../shaders/materials/gardenMaterial'
import { MEADOW_GLSL } from '../../shaders/vegetation/meadowGlsl'
import { CORRUPT_GLSL } from '../../shaders/vegetation/corruptGlsl'
import { FAST_NOISE_GLSL } from '../../shaders/vegetation/fastNoise'
import { TERRAIN_PATCH, type TerrainLodConfig } from '../../systems/terrain/terrainLod'
import { INVERTED_GROUND_GLSL, MEADOW_PAINT_GLSL, meadowMapUniforms } from '../vegetation/meadowMap'
import { ECO_GLSL } from '../../systems/mountain/ecosystem'
import { envTexture, groundDetailTexture } from '../../systems/mountain/groundDetail'
import { LS } from '../../systems/terrain/landscape'
import { FALLS_MID } from '../../systems/mountain/ecosystem'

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
      uLsDetail: { value: groundDetailTexture() },
      uTxForest: { value: envTexture('forest/forrest_ground_03_diff_1k.jpg') },
      uTxGravel: { value: envTexture('terrain/gray_rocks_diff_1k.jpg') },
      uTxRock: { value: envTexture('granite/rock_face_diff_1k.jpg') },
      uTxSnow: { value: envTexture('snow/snow_02_diff_1k.jpg') },
    },
    vertexPars: /* glsl */ `
      attribute vec4 aNode;               // x0, z0, size, level
      uniform vec2 uTerrainMorph[${TERRAIN_MAX_LEVELS}];   // morph start, 1 / (end - start)
      ${FAST_NOISE_GLSL}
      varying vec3 vgTerrN;               // world-space terrain normal (rock / snow cover)
      varying float vgTerrC;              // terrain convexity (channels / crests)
      varying float vgTerrRU;             // river cross-section coordinate (< 1 inside the channel)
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
        float hd = vgTerrainHeight(xz - vec2(e, e));
        objectNormal = normalize(vec3(h0 - hx, e, h0 - hz));
        vgTerrN = objectNormal;
        // convexity (~e x curvature): + concave channels, - convex crests (smooth per vertex)
        vgTerrC = (hx + hz + hd - 3.0 * h0) / e;
        vgTerrRU = vgRiverU(xz);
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
      ${CORRUPT_GLSL}
      ${INVERTED_GROUND_GLSL}
      ${ECO_GLSL}
      uniform sampler2D uLsDetail;
      uniform sampler2D uTxForest;
      uniform sampler2D uTxGravel;
      uniform sampler2D uTxRock;
      uniform sampler2D uTxSnow;
      varying vec3 vgTerrN;
      varying float vgTerrC;
      varying float vgTerrRU;
      float vgCanopyShade = 1.0;
      float vgInvK = 0.0;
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
        float fineN = vgNoise(xz * 0.55 + vec2(1.3, 3.1));
        grass *= 1.0 + 0.2 * fineN * kFine;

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

        // Inverted World (per point: the travelling front converts the land; the blades
        // use the same blend and palette, so both agree at the front)
        float wb = egWorldBlendAt(xz);
        if (wb > 0.0) {
          vec3 iGrass = vgInvGrassColor(dry, clamp(tone, 0.0, 1.0));
          iGrass *= 1.0 + 0.2 * fineN * kFine;
          // cold silver sheen on the wind waves
          iGrass += VG_INV_SILVER * wave * windK * 0.075;
          // charred soil and ash between the blades
          float ash = smoothstep(-0.25, 0.65, vgNoise(xz * 0.19 + vec2(-3.3, 8.1)));
          vec3 iUnder = mix(VG_INV_SOIL, VG_INV_ASH * 0.6, ash * (0.35 + 0.45 * dry)) * (0.85 + 0.3 * tone);
          col = mix(col, mix(iUnder, iGrass, mix(0.72, 1.0, canopy)), wb);
        }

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
        // Inverted World: the painted far meadow in the corrupted colours
        if (wb > 0.0) bloomCol = mix(bloomCol, vgCorruptFar(bloomCol), wb);
        col = mix(col, bloomCol, bloomAmt);

        // Phase 7A.3: mountain ground — forest soil, moss, gravel and grain from a mipmapped
        // world-space detail texture (triplanar-lite), and far forests painted as canopy
        // colour from the same mask that places the trees
        vec4 ecoT = vec4(0.5, 0.5, 0.0, 0.5);
        if (P.y > 26.0 && xz.y < ${(LS.cz - 430).toFixed(1)}) {
          vec3 ecoN = normalize(vgTerrN);
          float ecoSlope = 1.0 - ecoN.y;
          float ecoF = vgForestDensity(xz, P.y, ecoSlope);
          vec3 ecoW = ecoN * ecoN;
          ecoW *= ecoW;
          ecoW /= (ecoW.x + ecoW.y + ecoW.z);
          ecoT = texture(uLsDetail, xz * 0.11) * ecoW.y + texture(uLsDetail, P.zy * 0.11) * ecoW.x + texture(uLsDetail, P.xy * 0.11) * ecoW.z;
          float ecoBig = texture(uLsDetail, xz * 0.0137 + vec2(0.37, 0.61)).a;
          float ecoK = smoothstep(26.0, 70.0, P.y);
          // Poly Haven forest floor (needles, soil), toned toward the garden palette
          vec3 ecoFg = texture(uTxForest, xz * 0.21).rgb;
          ecoFg = mix(ecoFg, vec3(dot(ecoFg, vec3(0.3, 0.59, 0.11))), 0.2) * vec3(0.82, 0.8, 0.72);
          vec3 ecoSoil = mix(ecoFg, mix(vec3(0.085, 0.065, 0.045), vec3(0.14, 0.105, 0.07), ecoT.r), 0.25);
          vec3 ecoMoss = mix(vec3(0.06, 0.11, 0.035), vec3(0.13, 0.2, 0.06), ecoT.g);
          vec3 ecoGravel = texture(uTxGravel, xz * 0.19).rgb * vec3(0.9, 0.92, 0.96);
          // forest floor: soil with moss in damp, shaded (north-facing) patches
          vec3 ecoFloor = mix(ecoSoil, ecoMoss, smoothstep(0.35, 0.7, ecoT.a + 0.3 * max(-ecoN.z, 0.0)));
          // Inverted World: dark, dead forest floor
          ecoFloor = mix(ecoFloor, vec3(0.05, 0.045, 0.04) * (0.8 + 0.4 * ecoT.r), wb);
          vec3 ecoG = mix(col, ecoFloor, ecoF * 0.85 * ecoK);
          // gravel and scree on moderately steep open ground
          float ecoGr = smoothstep(0.08, 0.2, ecoSlope + 0.12 * (ecoT.g - 0.5)) * (1.0 - ecoF) * ecoK;
          ecoG = mix(ecoG, ecoGravel, ecoGr * 0.8);
          // alpine meadow: fresher green, fewer garden blooms
          ecoG = mix(ecoG, ecoG * vec3(0.9, 1.08, 0.85), (1.0 - ecoF) * (1.0 - ecoGr) * ecoK * 0.5);
          ecoG *= 0.8 + 0.4 * mix(ecoT.r, ecoBig, 0.4);
          col = mix(col, ecoG, ecoK);
          // far forests: canopy colour (dense dark green masses with lighter crowns)
          float ecoC = smoothstep(300.0, 850.0, dist) * ecoF;
          col = mix(col, mix(vec3(0.04, 0.08, 0.045), vec3(0.05, 0.045, 0.042), wb) * (0.7 + 0.6 * ecoBig), ecoC * 0.92);
        }

        // Phase 7A: exposed rock and snow (slope, elevation, orientation, noise). The garden
        // stays below ~15 degrees and ~50 m, so none of this reaches the meadow.
        {
          vec3 lsN = normalize(vgTerrN);
          float lsSlope = 1.0 - lsN.y;
          float lsN1 = vgNoise(xz * 0.021 + vec2(-4.1, 6.3));
          float lsN2 = vgNoise(xz * 0.0045 + vec2(8.8, -1.6));
          // channels (+) and crests (-) from the per-vertex convexity (smooth: no speckle)
          float lsChan = smoothstep(0.03, 0.3, vgTerrC);
          float lsRidge = smoothstep(0.03, 0.3, -vgTerrC);
          // rock on steep faces, on gentler ones higher up, and all bare high ground
          float rockK = smoothstep(0.15, 0.27, lsSlope + 0.05 * lsN1 + 0.1 * smoothstep(160.0, 520.0, P.y));
          rockK = max(rockK, smoothstep(420.0, 700.0, P.y + 60.0 * lsN2));
          // Veil Falls gorge: wet dark granite on its walls
          float fWet = 1.0 - smoothstep(8.0, 42.0, distance(xz, vec2(${FALLS_MID[0].toFixed(1)}, ${FALLS_MID[1].toFixed(1)})));
          rockK = max(rockK, fWet * smoothstep(0.02, 0.12, lsSlope) * 0.92);
          // snow line: irregular, reaches down the channels (fingers) and north faces, climbs
          // on steep faces; only the steepest faces shed it (dark exposed rock stays)
          float snowLine = 440.0 + 110.0 * lsN2 + 55.0 * lsN1 + 260.0 * lsSlope - 130.0 * lsChan
                         - 80.0 * max(-lsN.z, 0.0) + 50.0 * max(lsN.z, 0.0);
          float snowK = smoothstep(snowLine - 70.0, snowLine + 70.0, P.y)
                      * (1.0 - smoothstep(0.55, 0.75, lsSlope + 0.08 * lsN1 - 0.1 * lsChan));
          if (rockK + snowK > 0.0) {
            // strata warped and tilted by the landform (not flat bands), vertical weathering
            // streaks on steep faces; all fade with the pixel footprint (kMed / kFine)
            float strata = vgNoise(vec2(P.y * 0.07 + 2.5 * lsN2 + 1.2 * lsN1 + 0.0035 * (0.8 * xz.x + 0.6 * xz.y), 2.7)) * kMed;
            float streak = vgNoise(vec2(0.08 * xz.x + 0.05 * xz.y, P.y * 0.008 + 1.3)) * kMed;
            float grain = vgNoise(xz * 0.31 + vec2(1.9, -7.4)) * kFine;
            float steep = smoothstep(0.3, 0.7, lsSlope);
            // earthy brown low -> cool granite high, slate-blue veins, charcoal faces, pale crests
            vec3 rock = mix(vec3(0.30, 0.27, 0.23), vec3(0.29, 0.29, 0.30), smoothstep(120.0, 450.0, P.y + 80.0 * lsN2));
            rock = mix(rock, vec3(0.22, 0.245, 0.29), 0.5 * smoothstep(-0.2, 0.6, lsN2));
            rock = mix(rock, vec3(0.12, 0.12, 0.13), 0.5 * steep);
            rock = mix(rock, vec3(0.46, 0.45, 0.43), 0.4 * lsRidge);
            rock *= (1.0 - 0.32 * lsChan) * (0.86 + 0.14 * strata) * (1.0 - 0.1 * streak * steep) * (0.93 + 0.07 * grain);
            // cracks, pebbles and mineral grain from the detail texture (stable, mipmapped)
            rock *= (1.0 - 0.38 * ecoT.b) * (0.82 + 0.36 * ecoT.r);
            // lavender-grey far rock
            rock = mix(rock, vec3(0.33, 0.32, 0.37), 0.35 * smoothstep(900.0, 2200.0, dist));
            rock *= 1.0 - 0.42 * fWet;
            // ivory snow; its shadows / dawn / moonlight come from the existing lighting
            // Poly Haven granite (triplanar on steep faces: no stretching), kept in the palette
            vec3 txW = lsN * lsN;
            txW *= txW;
            txW /= (txW.x + txW.y + txW.z);
            vec3 txR = texture(uTxRock, P.zy * 0.07).rgb * txW.x + texture(uTxRock, P.xy * 0.07).rgb * txW.z + texture(uTxRock, xz * 0.07).rgb * txW.y;
            rock = mix(rock * (0.45 + 1.15 * dot(txR, vec3(0.333))), txR * vec3(0.86, 0.88, 0.94), 0.3);
            vec3 snow = vec3(0.93, 0.92, 0.89) * (0.9 + 0.16 * texture(uTxSnow, xz * 0.12).g);
            if (wb > 0.0) {
              // Inverted World: obsidian / charcoal stone, ash on the summits
              rock = mix(rock, vec3(0.045, 0.04, 0.046) * (0.8 + 0.25 * strata + 0.15 * grain), wb);
              snow = mix(snow, VG_INV_ASH * 0.75, wb);
              // restrained crimson fractures (fade with the pixel footprint: no shimmer)
              float lsFr = 1.0 - abs(vgNoise(xz * 0.037 + vec2(3.3, 9.1)));
              totalEmissiveRadiance += vec3(0.5, 0.045, 0.03) * 0.5
                * smoothstep(0.94, 0.985, lsFr) * kMed * rockK * (1.0 - snowK) * wb
                * (0.35 + 0.65 * max(lsChan, steep));
            }
            col = mix(col, rock, rockK);
            col = mix(col, snow, snowK);
            vgCanopyShade = mix(vgCanopyShade, 1.0, max(rockK, snowK));
          }
        }

        // Phase 7B.2: riverbed and banks — wet pebbles under the water, damp darker soil beside it
        if (vgTerrRU < 1.5) {
          vec3 rbC = texture(uTxGravel, xz * 0.23).rgb * vec3(0.6, 0.66, 0.66);
          rbC = mix(rbC, vec3(0.03, 0.025, 0.025), wb * 0.85);
          col = mix(col, rbC, (1.0 - smoothstep(0.72, 1.02, vgTerrRU)) * 0.92);
          col *= mix(1.0, 0.7, 1.0 - smoothstep(0.95, 1.5, vgTerrRU));
        }

        // Phase 7B: the highland trail — trodden earth, pebbles at its ragged edges
        if (xz.y < -880.0 && xz.y > -2140.0) {
          float trD = egTrailDistance(xz);
          if (trD < 4.0) {
            float trK = 1.0 - smoothstep(0.9, 2.6, trD + 0.7 * (ecoT.r - 0.5) + 0.5 * (ecoT.a - 0.5));
            vec3 trC = mix(vec3(0.24, 0.19, 0.14), vec3(0.33, 0.28, 0.21), ecoT.g) * (0.85 + 0.3 * ecoT.r);
            trC = mix(trC, vec3(0.06, 0.05, 0.05), wb * 0.8);
            col = mix(col, trC, trK * 0.92);
          }
        }

        // Inverted World event front (uInvFront): the gust front is seen racing across the
        // land as a bright band of bent blades, the windless ghost wave as a dark swell
        float wfr = egWindFrontAt(xz, 0.0);
        if (wfr != 0.0) {
          vec3 lit = mix(col * 1.55 + vec3(0.006, 0.007, 0.004), col * 1.25 + VG_INV_SILVER * 0.035, wb);
          col = wfr > 0.0 ? mix(col, lit, min(wfr, 1.0) * 0.75) : col * (1.0 + 0.45 * max(wfr, -1.0));
        }

        diffuseColor.rgb = col;
        // the transformation front: charred tide + smouldering crimson / silver-dawn edge
        float weu = vgWorldEdgeU(xz);
        if (weu < 40.0) {
          diffuseColor.rgb *= vgWorldEdgeShade(weu);
          totalEmissiveRadiance += vgWorldEdgeGlow(xz, weu);
        }
        vgInvK = wb;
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
      // Inverted World: a faint cold silver relief (slopes facing the moon), so the land
      // stays readable and never sinks to pitch black, whatever the colour of the light
      if (vgInvK > 0.0) {
        vec3 vgN = inverseTransformDirection(geometryNormal, viewMatrix);
        float vgRel = saturate(dot(vgN, normalize(uBloodMoonDir + vec3(0.0, 1.4, 0.0))));
        float vgRef = dot(uAmbientSky + 0.2 * uKeyLightColor, vec3(0.2126, 0.7152, 0.0722));
        reflectedLight.indirectDiffuse += material.diffuseColor * VG_INV_SILVER * vgRef * vgRel * vgRel * vgInvK * 0.6;
      }
    `,
  })
}
