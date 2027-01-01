import { DoubleSide, Vector4 } from 'three'
import { createGardenMaterial } from '../../shaders/materials/gardenMaterial'
import { CORRUPT_GLSL } from '../../shaders/vegetation/corruptGlsl'
import { cameraState } from '../../systems/camera/cameraState'
import type { SpeciesDef } from '../../systems/terrain/species'
import { SPECIES } from '../../systems/terrain/species'
import { speciesGeometry } from './geometry'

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
 * Inverted World (corrupted flowers) — every term below is gated by a uniform branch on
 * the dimension state, so the garden runs the exact same instructions as before:
 *
 *  - colour: per-plant family (ink / blood / bone / bruise, corruptGlsl.ts), brittle grey
 *    stems and leaves, dark hearts; the corruption climbs from the root up the stem and
 *    then from each petal's base to its tip as the travelling front passes (and the garden
 *    floods back the same way when returning)
 *  - shape: withered petals (tips droop behind the face, ragged), a minority with
 *    unnaturally long stems (head raised ≤ +35 %, root fixed)
 *  - light: cold silver back-rim (readable silhouettes), bone petals glow through with the
 *    blood moon, a few petals carry faint pulsing crimson veins
 *  - behaviour (hash-selected minorities, stateless): heads that slowly turn toward the
 *    viewer, flowers that close when you come near, slow breathing, groups swaying
 *    against the wind, clusters that freeze while looked at, and the event uniforms
 *    (uInvGaze: behind-the-viewer turn, moon gaze, global stillness; uInvStill patch)
 *  - the front: plants shudder and bow away from the origin as the wave passes, with a
 *    faint crimson (entering) / pale silver-gold (returning) edge glow
 *
 * Distances use uNatureViewPos (the main camera), never `cameraPosition`, which holds
 * the shadow camera during the shadow pass. The camera heading (uFlView) is likewise
 * written from the main camera only, so shadows follow the same motion.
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

/** Petal parameterisation recovered from the geometry (see measurePetals). */
export interface PetalStats {
  /** aSway at the petal bases */
  swayMin: number
  /** 1 / (aSway range over the petals); 0 when the petals carry no along-petal ramp */
  swayScale: number
  /** mean petal length (m, object space at the reference height) */
  length: number
}

const NO_PETALS: PetalStats = { swayMin: 0, swayScale: 0, length: 0 }

/**
 * Petal builders (kit.petal, partsA.sheet) ramp aSway linearly from the base to the tip
 * (head sway + k·t), so (aSway − min) / range recovers the position along each petal.
 * The petal length is the mean distance from tip vertices to the nearest base vertex.
 * Species whose aSway ramps along a whole spike or umbel (lavender, lupine: florets, not
 * petals) measure a "petal" longer than `maxLength` and get no petal ramp. Pure (tests).
 */
export function measurePetals(
  part: ArrayLike<number>,
  sway: ArrayLike<number>,
  pos: ArrayLike<number>,
  maxLength = 0.07,
): PetalStats {
  let lo = Infinity
  let hi = -Infinity
  const n = part.length
  for (let i = 0; i < n; i++) {
    if (Math.abs(part[i] - 1) > 0.5) continue
    lo = Math.min(lo, sway[i])
    hi = Math.max(hi, sway[i])
  }
  if (!(hi - lo > 0.02)) return NO_PETALS
  const inv = 1 / (hi - lo)
  const base: number[] = []
  const tips: number[] = []
  for (let i = 0; i < n; i++) {
    if (Math.abs(part[i] - 1) > 0.5) continue
    const t = (sway[i] - lo) * inv
    if (t < 0.12) base.push(i)
    else if (t > 0.88) tips.push(i)
  }
  if (base.length === 0 || tips.length === 0) return NO_PETALS
  if (maxLength <= 0) return NO_PETALS
  let sum = 0
  let count = 0
  const step = Math.max(1, Math.floor(tips.length / 192))
  for (let k = 0; k < tips.length; k += step) {
    const i = tips[k] * 3
    let best = Infinity
    for (const j0 of base) {
      const j = j0 * 3
      const dx = pos[i] - pos[j]
      const dy = pos[i + 1] - pos[j + 1]
      const dz = pos[i + 2] - pos[j + 2]
      best = Math.min(best, dx * dx + dy * dy + dz * dz)
    }
    sum += Math.sqrt(best)
    count++
  }
  const length = count > 0 ? sum / count : 0
  if (!(length > 0) || length > maxLength) return NO_PETALS
  return { swayMin: lo, swayScale: inv, length }
}

const petalCache = new Map<number, PetalStats>()

/** Petal stats of a species (measured once on its LOD0 geometry, which is cached anyway). */
export function speciesPetals(species: number): PetalStats {
  let s = petalCache.get(species)
  if (!s) {
    const g = speciesGeometry(species, 0)
    const [h0, h1] = SPECIES[species].height
    s = measurePetals(
      g.getAttribute('aPart').array as ArrayLike<number>,
      g.getAttribute('aSway').array as ArrayLike<number>,
      g.getAttribute('position').array as ArrayLike<number>,
      Math.min(0.07, 0.075 * (h0 + h1)),
    )
    petalCache.set(species, s)
  }
  return s
}

/**
 * QA override (uniform, no recompiles): ?cfdbg=<behaviour>[,<family>] forces one Inverted
 * World behaviour / colour family on every corrupted flower; ?cfdbg=-1 turns the flower
 * corruption off (A/B cost measurements).
 *   behaviours: 1 gaze, 2 close, 3 breathe, 4 tall, 5 veins, 6 moon, 7 wither, 8 still
 *   families:   0 ink, 1 blood, 2 bone, 3 bruise
 */
function debugOverride(): Vector4 {
  const v = new Vector4(0, -1, 0, 0)
  if (typeof window === 'undefined') return v
  const raw = new URLSearchParams(window.location.search).get('cfdbg')
  if (!raw) return v
  const [b, f] = raw.split(',').map(Number)
  v.set(Number.isFinite(b) ? b : 0, Number.isFinite(f) ? f : -1, 0, 0)
  return v
}

/** Shared by every flower material (bound by reference). */
const flowerShared = {
  /** xy = main camera heading (xz, unit), z = pitch (rad), w unused */
  uFlView: { value: new Vector4(0, -1, 0, 0) },
  /** x = forced behaviour (0 none), y = forced family (-1 none) — see debugOverride */
  uFlDebug: { value: debugOverride() },
}

/** Main-pass only (three calls Material.onBeforeRender for colour passes, not shadows). */
function refreshFlowerView(): void {
  const y = cameraState.yaw
  flowerShared.uFlView.value.set(-Math.sin(y), -Math.cos(y), cameraState.pitch, 0)
}

export function createFlowerMaterial(o: FlowerMaterialOptions) {
  const s = o.species
  const f = o.fade
  const petals = speciesPetals(s.id)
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
      // x petal-base aSway, y 1 / aSway range (0 = no petal ramp), z petal length (m), w unused
      uFlPetal: { value: new Vector4(petals.swayMin, petals.swayScale, petals.length, 0) },
      ...flowerShared,
    },
    vertexPars: /* glsl */ `
      attribute float aPart;
      attribute float aBend;
      attribute float aSway;
      uniform vec4 uPlant;
      uniform vec4 uPlantFade;
      uniform float uPlantThin;
      uniform vec4 uFlPetal;
      uniform vec4 uFlView;
      uniform vec4 uFlDebug;
      varying float vFlPart;
      varying float vFlBend;
      // Inverted World: x corruption 0..1, y family + 0.9 * along-petal t, z vein strength,
      // w front glow (+ crimson entering, - silver-gold returning)
      varying vec4 vFlInv;
      varying vec3 vFlObj;
      ${CORRUPT_GLSL}

      // Bends a plant (vertex offset from its root, world axes) as a constant-curvature arc
      // whose top turns by |tilt| radians toward the xz direction of tilt. s = arc length of
      // the vertex along the (upright) stem, len = stem length.
      vec3 flArc(vec3 rel, float s, float len, vec2 tilt) {
        float a = length(tilt);
        if (a < 1e-4) return rel;
        vec2 d = tilt / a;
        float k = a / max(len, 1e-3);
        float phi = k * s;
        float c = cos(phi);
        float sn = sin(phi);
        vec3 loc = vec3(rel.x, rel.y - s, rel.z);
        vec3 ax = vec3(d.y, 0.0, -d.x);
        vec3 rot = loc * c + cross(ax, loc) * sn + ax * dot(ax, loc) * (1.0 - c);
        return vec3(d.x, 0.0, d.y) * ((1.0 - c) / k) + vec3(0.0, sn / k, 0.0) + rot;
      }
    `,
    vertexNormal: /* glsl */ `
      // soften shading on thin parts: tilt normals slightly toward the sky
      objectNormal = normalize(objectNormal + vec3(0.0, 0.25, 0.0));
    `,
    vertexObject: /* glsl */ `
      // ---- Inverted World: per-plant state (main scope, read again in vertexWorld) ----
      float flcInv = 0.0;          // corruption of this plant (per-point blend at its root)
      float flcFront = 0.0;        // 1 while the travelling front passes the plant
      float flcPt = 0.0;           // position along the petal (0 base .. 1 tip)
      float flcElong = 0.0;        // extra stem length (fraction of the plant height)
      float flcRoll = 0.0;         // behaviour roll
      vec4 flcH = vec4(0.0);       // per-plant hashes
      vec3 flcRoot = vec3(0.0);
      vFlObj = transformed;
      if (uWorldState.x + uWorldState.y > 0.0 && uFlDebug.x > -0.5) {
        #ifdef USE_INSTANCING
          flcRoot = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
        #else
          flcRoot = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        #endif
        flcInv = egWorldBlendAt(flcRoot.xz);
        flcFront = egWorldFrontAt(flcRoot.xz);
        if (flcInv > 0.002 || flcFront > 0.01) {
          uint flcU = egHash2(uvec2(ivec2(floor(flcRoot.xz * 11.3 + 5.1))));
          flcH = vec4(float(flcU & 255u), float((flcU >> 8u) & 255u), float((flcU >> 16u) & 255u), float(flcU >> 24u)) * (1.0 / 256.0);
          flcRoll = uFlDebug.x > 0.5 ? -1.0 : flcH.y;
          float flcDbg = uFlDebug.x;
          float flcCamD = distance(flcRoot.xz, uNatureViewPos.xz);
          // unnaturally long stems for a minority (the head rises, the root stays)
          if (flcH.z < 0.16 || abs(flcDbg - 4.0) < 0.5) flcElong = (0.18 + 0.17 * flcH.w) * flcInv;
          if (aPart > 0.5 && aPart < 1.5 && uFlPetal.y > 0.0) {
            flcPt = clamp((aSway - uFlPetal.x) * uFlPetal.y, 0.0, 1.0);
            float flcL = uFlPetal.z;
            // withered petals: tips droop behind the face, ragged and uneven
            float flcRag = fract(sin(float(gl_VertexID) * 12.9898 + flcH.w * 78.233) * 43758.5453) - 0.5;
            float flcWither = (0.35 + 0.5 * flcH.w) * (abs(flcDbg - 7.0) < 0.5 ? 1.6 : 1.0);
            float flcOff = -flcWither * flcPt * flcPt * flcL * (0.5 + 0.45 * flcRag);
            // shy flowers close when the viewer comes within a few metres
            if ((flcRoll >= 0.10 && flcRoll < 0.20) || abs(flcDbg - 2.0) < 0.5) {
              flcOff += flcPt * flcL * 1.05 * (1.0 - smoothstep(1.4, 4.2, flcCamD));
            }
            // breathing petals (6-9 s)
            if ((flcRoll >= 0.20 && flcRoll < 0.32) || abs(flcDbg - 3.0) < 0.5) {
              flcOff += flcPt * flcL * 0.22 * sin(uTime * (0.7 + 0.35 * flcH.x) + flcH.z * 6.2832);
            }
            transformed += normal * (flcOff * flcInv);
          }
          // breathing heads: ±4 % scale of the upper plant
          if ((flcRoll >= 0.20 && flcRoll < 0.32) || abs(flcDbg - 3.0) < 0.5) {
            transformed *= 1.0 + 0.04 * flcInv * sin(uTime * (0.7 + 0.35 * flcH.x) + flcH.z * 6.2832) * smoothstep(0.5, 0.95, aBend);
          }
        }
      }
    `,
    vertexWorld: /* glsl */ `
      {
        float flSeed = egHash2D(egOrigin.xz * 7.13 + 3.7);
        float flH = length(instanceMatrix[1].xyz) * uPlantFade.x;
        vec2 flWind = egWindVector(egOrigin.xz, flSeed);
        // stage 1 hush: the flutter stops with the wind (1.0 exactly in the garden)
        float flMotion = 1.0 - uWorldState.w;
        float flHb = flH;
        if (flcInv > 0.002 || flcFront > 0.01) {
          vec2 flToCam = uNatureViewPos.xz - egOrigin.xz;
          float flCamD = max(length(flToCam), 1e-3);
          vec2 flDirCam = flToCam / flCamD;
          float flAhead = dot(-flDirCam, uFlView.xy); // 1 = straight ahead of the viewer
          float flDbg = uFlDebug.x;
          // elongated stems: the head rises, the stem stretches below the head
          float flRamp = clamp(aBend / 0.8, 0.0, 1.0);
          egWorld.y += flcElong * flH * flRamp;
          flHb = flH * (1.0 + flcElong);
          vec2 flTilt = vec2(0.0);
          // heads that slowly turn toward the viewer (slow per-flower envelopes)
          if ((flcRoll >= 0.0 && flcRoll < 0.10) || abs(flDbg - 1.0) < 0.5) {
            float flEnv = flDbg > 0.5 ? 1.0 : smoothstep(0.35, 0.85, sin(uTime * (0.045 + 0.03 * flcH.w) + flcH.z * 6.2832));
            flTilt += flDirCam * 0.62 * flEnv * (1.0 - smoothstep(14.0, 24.0, flCamD));
          }
          // event: flowers behind the viewer turn toward it
          if (uInvGaze.x > 0.001 && flcH.y > 0.45) {
            float flBehind = smoothstep(0.05, 0.45, -flAhead) * (1.0 - smoothstep(26.0, 40.0, flCamD));
            flTilt += flDirCam * 0.8 * flBehind * smoothstep(flcH.w * 0.4, flcH.w * 0.4 + 0.6, uInvGaze.x);
          }
          // event: thousands turn toward the blood moon (staggered)
          float flMoonAmt = abs(flDbg - 6.0) < 0.5 ? 1.0 : uInvGaze.y * step(0.3, flcH.z);
          if (flMoonAmt > 0.001) {
            vec2 flMoon = normalize(uBloodMoonDir.xz + vec2(1e-5, 0.0));
            float flMoonTilt = min(1.05, (1.5708 - asin(clamp(uBloodMoonDir.y, -1.0, 1.0))) * 0.75);
            flTilt += flMoon * flMoonTilt * smoothstep(flcH.x * 0.5, flcH.x * 0.5 + 0.5, flMoonAmt);
          }
          // the front: a shudder and a bow away from the wave origin as it passes
          if (flcFront > 0.01) {
            vec2 flOut = egOrigin.xz - uWorldWave.xy;
            flOut /= max(length(flOut), 1e-3);
            float flTw = sin(uTime * 29.0 + flcH.x * 50.0) * (0.13 - 0.09 * uWorldFx.w);
            flTilt += (flOut * 0.26 + vec2(cos(flcH.y * 6.2832), sin(flcH.y * 6.2832)) * flTw) * flcFront;
          }
          egWorld.xyz = egOrigin + flArc(egWorld.xyz - egOrigin, flH * (aBend + flcElong * flRamp), flHb, flTilt);
          // motion: groups swaying against the wind, clusters frozen while looked at,
          // still patches and global stillness (events)
          float flN = egNoise(egOrigin.xz * 0.055 + vec2(uTime * 0.011, -uTime * 0.008));
          float flAgainst = smoothstep(0.38, 0.6, flN) * flcInv;
          float flStill = smoothstep(0.32, 0.52, -flN) * smoothstep(0.93, 0.985, flAhead) * (1.0 - smoothstep(22.0, 34.0, flCamD));
          if (abs(flDbg - 8.0) < 0.5) flStill = smoothstep(0.93, 0.985, flAhead);
          float flKeep = (1.0 - flStill * flcInv) * (1.0 - uInvGaze.z);
          if (uInvStill.w > 0.001) flKeep *= 1.0 - uInvStill.w * (1.0 - smoothstep(uInvStill.z * 0.6, uInvStill.z, distance(egOrigin.xz, uInvStill.xy)));
          flWind *= (1.0 - 1.75 * flAgainst) * flKeep;
          flMotion *= flKeep;
        }
        egWorld.xyz = egBend(egWorld.xyz, egOrigin, aBend, flHb, uPlant.x, flWind);
        // flutter of petals, heads and leaf tips (fast, small, de-synchronised)
        float flT = uTime * (5.0 + flSeed * 4.0) + flSeed * 40.0 + aBend * 3.0;
        float flAmt = aSway * uPlant.y * (0.25 + length(flWind)) * 0.035 * flH * flMotion;
        egWorld.x += sin(flT) * flAmt;
        egWorld.z += cos(flT * 1.31 + 1.7) * flAmt;
        egWorld.y += sin(flT * 0.83 + 0.4) * flAmt * 0.4;
        // distance fades (main camera distance, identical in the shadow pass)
        // per-plant visibility distance: constant on-screen density thinning
        // (twin of plantCutDistance() in systems/terrain/scatter.ts)
        float flDist = distance(egOrigin.xz, uNatureViewPos.xz);
        float flCut = min(uPlantFade.z, uPlantFade.y * pow(max(flSeed, 1e-4), -uPlantThin)) * uDistanceScale;
        float flK = 1.0 - smoothstep(flCut * 0.88, flCut, flDist);
        // none inside the Tree of Eternity's trunk or under its pond
        flK *= egTreeClear(egOrigin.xz) * egCpClear(egOrigin.xz);
        // none on the high rock and snow of the Celestial Peaks (same fade as the grass)
        flK *= 1.0 - smoothstep(480.0, 640.0, egOrigin.y);
        if (uPlantFade.w > 0.0) flK *= smoothstep(uPlantFade.w - 5.0, uPlantFade.w, flDist);
        egWorld.xyz = mix(egOrigin, egWorld.xyz, flK);
        vFlPart = aPart;
        vFlBend = aBend;
        vFlInv = vec4(0.0);
        #ifdef USE_COLOR
          // petals take the instance tint; everything else keeps its authored colour
          vColor.rgb = color;
          #ifdef USE_INSTANCING_COLOR
            if (aPart > 0.5 && aPart < 1.5) vColor.rgb = color * instanceColor;
          #endif
          if (flcInv > 0.002 || flcFront > 0.01) {
            // the corruption climbs from the root up the stem, then from each petal's
            // base to its tip; returning, the garden floods back the same way
            float flS = aPart < 0.5 ? aBend * 0.55 : (aPart < 1.5 ? 0.6 + 0.4 * flcPt : 0.58);
            float flC = egWorldDirection() < 0.0
              ? 1.0 - smoothstep(flS, flS + 0.3, (1.0 - flcInv) * 1.3)
              : smoothstep(flS, flS + 0.3, flcInv * 1.3);
            vec3 flTint = vec3(0.6);
            #ifdef USE_INSTANCING_COLOR
              flTint = instanceColor;
            #endif
            float flFam = uFlDebug.y > -0.5 ? uFlDebug.y : vgCorruptFamily(flTint, flcH.x);
            vec3 flCor = aPart < 0.5 ? vgCorruptLeaf(vColor.rgb)
              : (aPart < 1.5 ? vgCorruptFamilyColor(vColor.rgb, flFam) : vgCorruptCentre(vColor.rgb, flFam));
            vColor.rgb = mix(vColor.rgb, flCor, flC);
            // faint pulsing crimson veins on some ink / blood petals (close range only)
            float flVein = (flFam < 1.5 && (flcH.w < 0.3 || abs(uFlDebug.x - 5.0) < 0.5)) ? flC * (1.0 - smoothstep(3.0, 7.0, flDist)) : 0.0;
            // the front's edge glow sits on the moving boundary of the corruption
            float flGlow = flcFront * (0.25 + 3.0 * flC * (1.0 - flC)) * (1.0 - 0.5 * uWorldFx.w);
            vFlInv = vec4(flC, flFam + flcPt * 0.9, flVein, egWorldDirection() < 0.0 ? -flGlow : flGlow);
          }
        #endif
      }
    `,
    fragmentPars: /* glsl */ `
      uniform vec4 uPlant;
      varying float vFlPart;
      varying float vFlBend;
      varying vec4 vFlInv;
      varying vec3 vFlObj;
      ${CORRUPT_GLSL}
    `,
    fragmentColor: /* glsl */ `
      // canopy occlusion: plant bases sit in the shade of the meadow
      diffuseColor.rgb *= mix(0.6, 1.0, smoothstep(0.0, 0.45, vFlBend));
      // stems and leaves are thin and hairy: they scatter more light than their
      // authored albedo suggests (otherwise they read as black lines against the grass)
      if (vFlPart < 0.5) diffuseColor.rgb *= 1.3;
      // Inverted World: crimson veins and the front's edge glow (zero in the garden)
      if (vFlInv.z > 0.001 && vFlPart > 0.5 && vFlPart < 1.5) {
        float flPt = fract(vFlInv.y + 1e-3) / 0.9;
        float flA = atan(vFlObj.z, vFlObj.x);
        float flV = abs(sin(flA * 17.0 + sin(flPt * 6.0 + flA * 3.0) * 0.8));
        // thin, broken lines that fade before the tip
        float flBreak = smoothstep(0.2, 0.7, sin(flPt * 23.0 + flA * 7.0) * 0.5 + 0.5);
        float flVein = pow(1.0 - flV, 18.0) * flBreak * smoothstep(0.04, 0.3, flPt) * (1.0 - smoothstep(0.55, 0.95, flPt)) * vFlInv.z;
        float flPulse = 0.55 + 0.45 * sin(uTime * 0.75 + vFlObj.y * 40.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, VG_BLOOD * 0.5, flVein * 0.5);
        totalEmissiveRadiance += VG_EMBER * (flVein * flPulse * 0.09);
      }
      if (abs(vFlInv.w) > 0.001) {
        totalEmissiveRadiance += (vFlInv.w > 0.0 ? VG_EMBER * 0.22 : VG_GILT * 0.16) * abs(vFlInv.w);
      }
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
      // Inverted World: cold silver back-rim (readable silhouettes against the crimson
      // night) and bone petals the blood moon shines through
      if (vFlInv.x > 0.001) {
        float flRimI = pow(1.0 - saturate(abs(dot(geometryNormal, geometryViewDir))), 3.0);
        vec3 flRimC = VG_SILVER * (0.02 + 0.22 * vgLuma(uAmbientSky));
        reflectedLight.directSpecular += flRimC * flRimI * (0.35 + 0.65 * vFlBend) * vFlInv.x;
        float flFamF = floor(vFlInv.y + 1e-3);
        float flBone = step(0.5, vFlPart) * step(vFlPart, 1.5) * step(1.5, flFamF) * step(flFamF, 2.5) * vFlInv.x;
        if (flBone > 0.0) {
          vec3 flMv = normalize((viewMatrix * vec4(uBloodMoonDir, 0.0)).xyz);
          float flThrough = pow(saturate(dot(geometryViewDir, -flMv)), 3.0);
          float flBk = saturate(dot(-geometryNormal, flMv));
          reflectedLight.directDiffuse += material.diffuseColor * uBloodMoonLight * (flThrough * 0.8 + flBk * 0.35 + 0.03) * flBone;
        }
      }
    `,
  })
  set.material.onBeforeRender = refreshFlowerView
  return set
}
