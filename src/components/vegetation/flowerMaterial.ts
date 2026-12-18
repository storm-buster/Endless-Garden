import { DoubleSide, Vector4 } from 'three'
import { createGardenMaterial } from '../../shaders/materials/gardenMaterial'
import type { SpeciesDef } from '../../systems/terrain/species'

/**
 * Shared flower material (one material per species and LOD, all compiled to the same
 * GPU program — only uniforms differ).
 *
 * Vertex format: see geometry/kit.ts (color, aPart, aBend, aSway).
 * Instance data: instanceMatrix (position, yaw, tilt, scale) + instanceColor (petal tint).
 *
 *  - stems bend with the shared wind field (egWindVector / egBend), per-species flex
 *  - petals, heads and leaf tips flutter (aSway × species jitter), never synchronised
 *  - petals take the per-instance colour, green parts keep their authored colour
 *  - petals are translucent (glow when back-lit at golden hour), leaves a little
 *  - distance fades shrink plants toward their root: a fade-in band (LOD hand-over) and
 *    a per-plant cut distance spread between `thinStart` and `fadeEnd` that thins the
 *    population gradually with distance (no visible ring)
 *
 * Distances use uNatureViewPos (the main camera), never `cameraPosition`, which holds
 * the shadow camera during the shadow pass.
 */
export interface FlowerFade {
  /** plants closer than this (minus a 5 m band) are hidden — LOD hand-over; 0 = none */
  fadeIn: number
  /** distance up to which every plant is visible; beyond it the population thins */
  thinStart: number
  /** hard maximum visibility distance */
  fadeEnd: number
  /** thinning exponent: visible fraction ≈ (thinStart / d)^(1 / thin) */
  thin: number
}

export interface FlowerMaterialOptions {
  species: SpeciesDef
  /** reference plant height the geometry was built at (m) */
  refHeight: number
  fade: FlowerFade
}

export const NO_FADE: FlowerFade = { fadeIn: 0, thinStart: 1e5, fadeEnd: 1e5, thin: 1 }

export function createFlowerMaterial(o: FlowerMaterialOptions) {
  const s = o.species
  const f = o.fade
  const set = createGardenMaterial({
    name: 'flower',
    lighting: 'standard',
    dew: 1,
    params: { side: DoubleSide, vertexColors: true, roughness: s.roughness, metalness: 0 },
    uniforms: {
      // x flex, y jitter, z petal translucency, w leaf translucency
      uPlant: { value: new Vector4(s.flex, s.jitter, s.translucency, 0.35) },
      // x refHeight, y thinStart, z fadeEnd, w fadeIn
      uPlantFade: { value: new Vector4(o.refHeight, f.thinStart, f.fadeEnd, f.fadeIn) },
      uPlantThin: { value: f.thin },
    },
    vertexPars: /* glsl */ `
      attribute float aPart;
      attribute float aBend;
      attribute float aSway;
      uniform vec4 uPlant;
      uniform vec4 uPlantFade;
      uniform float uPlantThin;
      varying float vFlPart;
      varying float vFlBend;
    `,
    vertexNormal: /* glsl */ `
      // soften shading on thin parts: tilt normals slightly toward the sky
      objectNormal = normalize(objectNormal + vec3(0.0, 0.25, 0.0));
    `,
    vertexWorld: /* glsl */ `
      {
        float flSeed = egHash2D(egOrigin.xz * 7.13 + 3.7);
        float flH = length(instanceMatrix[1].xyz) * uPlantFade.x;
        vec2 flWind = egWindVector(egOrigin.xz, flSeed);
        egWorld.xyz = egBend(egWorld.xyz, egOrigin, aBend, flH, uPlant.x, flWind);
        // flutter of petals, heads and leaf tips (fast, small, de-synchronised)
        float flT = uTime * (5.0 + flSeed * 4.0) + flSeed * 40.0 + aBend * 3.0;
        float flAmt = aSway * uPlant.y * (0.25 + length(flWind)) * 0.035 * flH;
        egWorld.x += sin(flT) * flAmt;
        egWorld.z += cos(flT * 1.31 + 1.7) * flAmt;
        egWorld.y += sin(flT * 0.83 + 0.4) * flAmt * 0.4;
        // distance fades (main camera distance, identical in the shadow pass)
        // per-plant visibility distance: constant on-screen density thinning
        // (twin of plantCutDistance() in systems/terrain/scatter.ts)
        float flDist = distance(egOrigin.xz, uNatureViewPos.xz);
        float flCut = min(uPlantFade.z, uPlantFade.y * pow(max(flSeed, 1e-4), -uPlantThin)) * uDistanceScale;
        float flK = 1.0 - smoothstep(flCut * 0.88, flCut, flDist);
        if (uPlantFade.w > 0.0) flK *= smoothstep(uPlantFade.w - 5.0, uPlantFade.w, flDist);
        egWorld.xyz = mix(egOrigin, egWorld.xyz, flK);
        vFlPart = aPart;
        vFlBend = aBend;
        #ifdef USE_COLOR
          // petals take the instance tint; everything else keeps its authored colour
          vColor.rgb = color;
          #ifdef USE_INSTANCING_COLOR
            if (aPart > 0.5 && aPart < 1.5) vColor.rgb = color * instanceColor;
          #endif
        #endif
      }
    `,
    fragmentPars: /* glsl */ `
      uniform vec4 uPlant;
      varying float vFlPart;
      varying float vFlBend;
    `,
    fragmentColor: /* glsl */ `
      // canopy occlusion: plant bases sit in the shade of the meadow
      diffuseColor.rgb *= mix(0.6, 1.0, smoothstep(0.0, 0.45, vFlBend));
      // stems and leaves are thin and hairy: they scatter more light than their
      // authored albedo suggests (otherwise they read as black lines against the grass)
      if (vFlPart < 0.5) diffuseColor.rgb *= 1.3;
    `,
    // the species roughness applies to blooms; stems and leaves stay matte (no glinting
    // leaves at golden hour under glossy buttercup petals)
    fragmentRoughness: /* glsl */ `
      roughnessFactor = vFlPart > 0.5 ? roughnessFactor : max(roughnessFactor, 0.72);
    `,
    fragmentLight: /* glsl */ `
      #if ( NUM_DIR_LIGHTS > 0 ) || ( NUM_SUN_LIGHTS > 0 )
      {
        // thin-surface translucency, strong on petals, gentle on leaves
        float flPetal = step(0.5, vFlPart) * step(vFlPart, 1.5);
        float flTr = mix(uPlant.w, uPlant.z, flPetal) * uTranslucency;
        vec3 flL = directLight.direction;
        float flBack = saturate(dot(-geometryNormal, flL));
        float flFwd = pow(saturate(dot(geometryViewDir, -flL)), 4.0);
        reflectedLight.directDiffuse += material.diffuseColor * directLight.color * (flBack * 0.6 + flFwd * 1.2) * flTr;
        // wrapped fill on thin stems and leaves: a 2 mm tube is lit from every side at once
        float flNL = dot(geometryNormal, flL);
        reflectedLight.directDiffuse += material.diffuseColor * directLight.color * (1.0 - flPetal) * 0.12 * saturate(0.6 - flNL);
        // soft sheen on petal silhouettes when the sun is low behind them (golden rim)
        float flRim = pow(1.0 - saturate(abs(dot(geometryNormal, geometryViewDir))), 3.0);
        reflectedLight.directDiffuse += material.diffuseColor * directLight.color * flRim * flFwd * flPetal * 0.6 * uGolden;
      }
      #endif
    `,
  })
  return set
}
