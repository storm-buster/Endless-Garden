import { useEffect, useMemo } from 'react'
import {
  BufferAttribute,
  DoubleSide,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  Sphere,
  Vector3,
  Vector4,
} from 'three'
import type { QualityPreset } from '../../config/quality'
import { createGardenMaterial } from '../../shaders/materials/gardenMaterial'
import { MEADOW_GLSL } from '../../shaders/vegetation/meadowGlsl'
import { CORRUPT_GLSL } from '../../shaders/vegetation/corruptGlsl'
import { mulberry32 } from '../../utils/math'
import { INVERTED_GROUND_GLSL, MEADOW_MAP_GLSL, meadowMapUniforms } from './meadowMap'

/**
 * Endless grass — GPU clipmap rings around the camera.
 *
 * Each ring is one instanced draw of grass clumps laid on a square grid that snaps to
 * the ring's cell size; every clump derives its jitter, rotation, height and colour
 * from the hash of its *world* cell, so the meadow never swims as the grid follows the
 * camera. Heights come from the GPU terrain function (bit-exact with the CPU terrain),
 * colours from the same grass palette and dryness field the painted terrain uses, so
 * blades dissolve seamlessly into the terrain colour at the fade distance.
 *
 * Rings: fine (dense, detailed clumps near the feet) → medium → coarse (fewer, wider
 * clumps). The population thins smoothly with distance (per-clump cut distances).
 */
interface RingSpec {
  cell: number
  inner: number
  outer: number
  blades: number
  segments: number
  width: number
  last: boolean
}

function ringsFor(q: QualityPreset): RingSpec[] {
  const far = q.grassDistance
  const k = 1 / Math.sqrt(Math.max(0.2, q.grassDensity))
  const r0 = Math.min(10, far * 0.25)
  const r1 = Math.min(24, far * 0.55)
  return [
    { cell: 0.24 * k, inner: 0, outer: r0, blades: 8, segments: 4, width: 0.014, last: false },
    { cell: 0.46 * k, inner: r0, outer: r1, blades: 7, segments: 3, width: 0.02, last: false },
    { cell: 0.92 * k, inner: r1, outer: far, blades: 6, segments: 2, width: 0.032, last: true },
  ]
}

/** A clump of curved, tapered blades. uv.y = height along the blade, uv.x = blade index. */
function clumpGeometry(spec: RingSpec, seed: number) {
  const rand = mulberry32(seed)
  const pos: number[] = []
  const nrm: number[] = []
  const uv: number[] = []
  const idx: number[] = []
  const side: number[] = []
  for (let b = 0; b < spec.blades; b++) {
    const a = rand() * Math.PI * 2
    const r = Math.sqrt(rand()) * spec.cell * 0.45
    const ox = Math.cos(a) * r
    const oz = Math.sin(a) * r
    const face = rand() * Math.PI * 2
    const fx = Math.cos(face)
    const fz = Math.sin(face)
    const h = 0.55 + rand() * 0.65
    const lean = 0.12 + rand() * 0.38
    const base = pos.length / 3
    for (let s = 0; s <= spec.segments; s++) {
      const t = s / spec.segments
      const w = spec.width * (1 - t * 0.94) * (0.8 + rand() * 0.1)
      const forward = lean * t * t * h
      const y = h * t * (1 - lean * 0.18 * t)
      const cx = ox - fz * forward
      const cz = oz + fx * forward
      pos.push(cx - fx * w, y, cz - fz * w, cx + fx * w, y, cz + fz * w)
      // normals face the lean direction, tilted to the sky for soft lighting
      const nx = -fz * 0.6
      const nz = fx * 0.6
      nrm.push(nx, 1, nz, nx, 1, nz)
      uv.push(b / spec.blades, t, b / spec.blades, t)
      side.push(-1, 1)
      if (s < spec.segments) {
        const i0 = base + s * 2
        idx.push(i0, i0 + 1, i0 + 3, i0, i0 + 3, i0 + 2)
      }
    }
  }
  return { pos, nrm, uv, idx, side }
}

function ringGeometry(spec: RingSpec, seed: number) {
  const c = clumpGeometry(spec, seed)
  const g = new InstancedBufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(c.pos, 3))
  g.setAttribute('normal', new Float32BufferAttribute(c.nrm, 3))
  g.setAttribute('uv', new Float32BufferAttribute(c.uv, 2))
  g.setAttribute('aSide', new Float32BufferAttribute(c.side, 1))
  g.setIndex(new BufferAttribute(new Uint16Array(c.idx), 1))
  // grid offsets (in cells) covering the ring's square annulus (the last ring is a disc)
  const outerCells = Math.ceil(spec.outer / spec.cell) + 2
  const innerCells = spec.inner / spec.cell - 2
  const offs: number[] = []
  for (let j = -outerCells; j <= outerCells; j++) {
    for (let i = -outerCells; i <= outerCells; i++) {
      const cheb = Math.max(Math.abs(i), Math.abs(j))
      if (cheb < innerCells) continue
      if (spec.last && Math.hypot(i, j) > outerCells) continue
      offs.push(i, j)
    }
  }
  g.setAttribute('aCell', new InstancedBufferAttribute(new Float32Array(offs), 2))
  g.instanceCount = offs.length / 2
  g.boundingSphere = new Sphere(new Vector3(), 1e6)
  return g
}

function grassMaterial(spec: RingSpec, ringIndex: number, far: number) {
  return createGardenMaterial({
    name: 'grass',
    lighting: 'lambert',
    terrain: true,
    params: { side: DoubleSide },
    uniforms: {
      ...meadowMapUniforms,
      // x cell size, y inner radius (0 = none), z outer radius (0 = last ring), w fade end
      uGrassRing: { value: new Vector4(spec.cell, spec.inner, spec.last ? 0 : spec.outer, far) },
      uGrassRingIndex: { value: ringIndex },
    },
    vertexPars: /* glsl */ `
      ${MEADOW_GLSL}
      ${MEADOW_MAP_GLSL}
      ${CORRUPT_GLSL}
      ${INVERTED_GROUND_GLSL}
      attribute vec2 aCell;
      attribute float aSide;
      uniform vec4 uGrassRing;
      uniform float uGrassRingIndex;
      varying vec3 vGrass;      // x height along blade, y dryness, z tone
      varying float vGrassWave;
      varying vec3 vGrassFace;  // view-space normal of the blade plane
      varying vec4 vGrassBloom; // rgb bloom colour, a bloom amount (grass-borne flowers)
      varying vec3 vGrassInv;   // Inverted World: x blend at the root, y signed front distance (vgWorldEdgeU), z dead (crimson-tipped) blade
      vec3 grRoot;
      float grScale;
      float grYaw;
      float grSeed;
      float grVisible;
      vec4 grMap;               // meadow map: species, coverage, density, valid
      bool grReady = false;

      void grSetup() {
        if (grReady) return;
        grReady = true;
        float cs = uGrassRing.x;
        vec2 cell = floor(uNatureViewPos.xz / cs) + aCell;
        grSeed = egHash2D(cell * 1.37 + uGrassRingIndex * 17.0);
        float s2 = egHash2D(cell * 2.11 + 3.3);
        float s3 = egHash2D(cell * 3.07 - 5.1);
        vec2 xz = (cell + 0.5 + (vec2(grSeed, s2) - 0.5) * 0.9) * cs;
        grRoot = vec3(xz.x, vgTerrainHeight(xz) - 0.02, xz.y);
        grYaw = s3 * 6.2831853;
        grMap = vgMeadowMapAt(xz);
        // tall and short grass regions + per-clump variation; shorter among dense flowers
        float tall = smoothstep(-0.55, 0.65, vgNoise(xz * 0.045 + vec2(7.3, -1.9)));
        float h = mix(0.12, 0.4, tall) * (0.72 + 0.56 * s2);
        h *= 1.0 - 0.3 * smoothstep(0.04, 0.3, grMap.y * grMap.w);
        // square-annulus ring blending (Chebyshev distance) + smooth distance thinning
        float cheb = max(abs(xz.x - uNatureViewPos.x), abs(xz.y - uNatureViewPos.z));
        float vis = 1.0;
        if (uGrassRing.y > 0.0) vis *= smoothstep(uGrassRing.y - cs * 1.5, uGrassRing.y + cs * 0.5, cheb);
        if (uGrassRing.z > 0.0) vis *= 1.0 - smoothstep(uGrassRing.z - cs * 0.5, uGrassRing.z + cs * 1.5, cheb);
        float d = distance(xz, uNatureViewPos.xz);
        float far = uGrassRing.w * uDistanceScale;
        float cut = mix(far * 0.35, far, sqrt(1.0 - grSeed * 0.85));
        vis *= 1.0 - smoothstep(cut * 0.8, cut, d);
        // no grass inside the Tree of Eternity's trunk or under its pond
        vis *= egTreeClear(xz) * egCpClear(xz);
        // the highland trail: trodden earth, grass only at its edges
        vis *= smoothstep(0.6, 2.4, egTrailDistance(xz));
        // no grass under the river and tarn water
        vis *= smoothstep(0.78, 0.98, vgRiverU(xz));
        // no meadow grass on the high rock and snow (subalpine meadows keep theirs)
        vis *= 1.0 - smoothstep(480.0, 640.0, grRoot.y);
        grVisible = vis;
        grScale = h * vis;
      }
    `,
    vertexNormal: /* glsl */ `
      {
        grSetup();
        float c = cos(grYaw);
        float s = sin(grYaw);
        objectNormal = normalize(vec3(objectNormal.x * c - objectNormal.z * s, objectNormal.y, objectNormal.x * s + objectNormal.z * c));
        vGrassFace = normalMatrix * vec3(objectNormal.x, 0.0, objectNormal.z);
      }
    `,
    vertexObject: /* glsl */ `
      {
        grSetup();
        float t = uv.y;
        // grass-borne blooms: from ~10 m on, where the real flowers thin out, some blades
        // carry a bloom of the species the meadow map grows here (same colonies, borders
        // and mixes as the real plants), so the mid-distance reads as a flower meadow
        float grD = distance(grRoot.xz, uNatureViewPos.xz);
        float grFlP = min(grMap.y * grMap.w * 2.2, 0.85) * smoothstep(8.0, 17.0, grD);
        float grFl = step(fract(uv.x * 5.77 + grSeed * 11.3 + 0.37), grFlP) * step(0.001, grFlP);
        int grSp = int(grMap.x + 0.5);
        float grSpike = (grSp == 0 || grSp == 7) ? 1.0 : 0.0; // lavender, lupine
        vec3 p0 = transformed;
        // round blooms: the blade tip opens into a small head
        vec2 wdir = vec2(normal.z, -normal.x) / 0.6;
        p0.xz += wdir * aSide * 0.028 * smoothstep(0.6, 1.0, t) * grFl * (1.0 - grSpike);
        float c = cos(grYaw);
        float s = sin(grYaw);
        vec3 q = vec3(p0.x * c - p0.z * s, p0.y, p0.x * s + p0.z * c);
        float grH = grScale * (1.0 + grFl * mix(0.25, 0.6, grSpike));
        q.y *= grH;
        q.xz *= grVisible;
        vec3 world = grRoot + q;
        vec2 wind = egWindVector(grRoot.xz, grSeed);
        // Inverted World (per clump, follows the travelling front like the terrain)
        float grInv = egWorldBlendAt(grRoot.xz);
        float grFlex = 0.85;
        if (grInv > 0.0) {
          // brittle: stiffer stems and a jagged twitch — each blade holds a pose, then
          // snaps to the next (scaled by the wind, so hush and stillness freeze it too)
          grFlex = mix(0.85, 0.55, grInv);
          float grJx = uTime * 2.3 + grSeed * 17.0 + uv.x * 7.0;
          float grJn = floor(grJx);
          float grJk = floor(grSeed * 4096.0) + uv.x * 64.0;
          float grJ0 = egHash2D(vec2(grJn, grJk));
          float grJ1 = egHash2D(vec2(grJn + 1.0, grJk));
          float grJag = mix(grJ0, grJ1, smoothstep(0.8, 1.0, fract(grJx))) - 0.5;
          wind += (vec2(-wind.y, wind.x) * 0.9 + wind * 0.5) * grJag * grInv;
        }
        world = egBend(world, grRoot, t, max(grH, 0.05), grFlex, wind);
        transformed = world;
        float moist = vgFbm2(grRoot.xz * 0.0016 + vec2(5.3, -2.1)) * 1.3 - clamp(grRoot.y * 0.03, -0.55, 0.55);
        float dry = vgGrassDryness(moist, grRoot.xz);
        float tone = 0.5 + 0.34 * vgNoise(grRoot.xz * 0.013 + vec2(2.1, 7.7)) + 0.2 * vgNoise(grRoot.xz * 0.075 + vec2(-5.3, 1.4));
        // individual blades vary a little in hue and dryness
        dry = clamp(dry + (fract(uv.x * 7.31 + grSeed * 3.1) - 0.5) * 0.35, 0.0, 1.0);
        vGrass = vec3(t, dry, clamp(tone + (grSeed - 0.5) * 0.3, 0.0, 1.0));
        vGrassWave = length(wind);
        float bloomK = mix(smoothstep(0.62, 0.95, t), smoothstep(0.45, 0.75, t), grSpike);
        vec3 grBloomCol = vgFarColor(grSp) * (0.92 + 0.16 * grSeed);
        if (grInv > 0.0) grBloomCol = mix(grBloomCol, vgCorruptBloom(grBloomCol, fract(uv.x * 3.17 + grSeed * 7.9 + 0.11)), grInv);
        vGrassBloom = vec4(grBloomCol, grFl * bloomK);
        vGrassInv = vec3(grInv, vgWorldEdgeU(grRoot.xz), step(fract(uv.x * 9.13 + grSeed * 5.3), 0.055));
      }
    `,
    fragmentPars: /* glsl */ `
      ${MEADOW_GLSL}
      ${INVERTED_GROUND_GLSL}
      varying vec3 vGrass;
      varying float vGrassWave;
      varying vec3 vGrassFace;
      varying vec4 vGrassBloom;
      varying vec3 vGrassInv;
    `,
    // Blade normals are tilted toward the sky for soft lighting. three flips the whole
    // normal on back faces, which would point it into the ground (black blades); mirror
    // it across the blade plane instead, so both sides keep the sky tilt.
    fragmentNormal: /* glsl */ `
      #ifdef DOUBLE_SIDED
      if (!gl_FrontFacing) {
        vec3 grFace = normalize(vGrassFace);
        normal = -normal;
        normal = normalize(normal - 2.0 * dot(normal, grFace) * grFace);
      }
      #endif
    `,
    fragmentColor: /* glsl */ `
      {
        float t = vGrass.x;
        vec3 tip = vgGrassColor(vGrass.y, vGrass.z);
        // dry tips, deep bases
        tip = mix(tip, VG_GRASS_STRAW, smoothstep(0.65, 1.0, t) * smoothstep(0.35, 0.9, vGrass.y) * 0.5);
        vec3 col = mix(mix(VG_GRASS_BASE, tip, 0.45), tip, smoothstep(0.0, 0.75, t));
        // gust sheen: bent blades show their lighter sides
        col *= 1.0 + clamp(vGrassWave - 0.25, 0.0, 1.0) * 0.35 * t;
        // canopy self-shadowing near the ground
        col *= mix(0.62, 1.0, smoothstep(0.0, 0.6, t));
        // Inverted World: ash-grey / charcoal blades with a dark purple undertone, pale
        // silver tips catching the moonlight, a few dead blades with crimson tips
        if (vGrassInv.x > 0.0) {
          vec3 iBody = vgInvGrassColor(vGrass.y, vGrass.z);
          vec3 iCol = mix(mix(VG_INV_CHAR, iBody, 0.45), iBody, smoothstep(0.0, 0.75, t));
          iCol = mix(iCol, VG_INV_SILVER, smoothstep(0.68, 1.0, t) * 0.42);
          iCol = mix(iCol, VG_INV_EMBER, vGrassInv.z * smoothstep(0.45, 0.95, t));
          // gust sheen: bent blades flash cold silver
          iCol += VG_INV_SILVER * clamp(vGrassWave - 0.25, 0.0, 1.0) * 0.1 * t;
          iCol *= mix(0.55, 1.0, smoothstep(0.0, 0.6, t));
          col = mix(col, iCol, vGrassInv.x);
        }
        // grass-borne blooms
        col = mix(col, vGrassBloom.rgb, vGrassBloom.a);
        diffuseColor.rgb = col;
        // the transformation front: charred tide + smouldering crimson / silver-dawn edge
        if (vGrassInv.y < 40.0) {
          diffuseColor.rgb *= vgWorldEdgeShade(vGrassInv.y);
          totalEmissiveRadiance += vgWorldEdgeGlow(vEgWorldPos.xz, vGrassInv.y) * (0.35 + 0.65 * t);
        }
      }
    `,
    fragmentLight: /* glsl */ `
      #if ( NUM_DIR_LIGHTS > 0 ) || ( NUM_SUN_LIGHTS > 0 )
      {
        vec3 L = directLight.direction;
        float back = saturate(dot(-geometryNormal, L));
        float fwd = pow(saturate(dot(geometryViewDir, -L)), 4.0);
        float tr = (back * 0.5 + fwd * 1.1) * uTranslucency * 0.9 * smoothstep(0.2, 1.0, vGrass.x);
        reflectedLight.directDiffuse += material.diffuseColor * directLight.color * tr;
      }
      #endif
      // Inverted World: pale silver tips catch the (moon)light, whatever its colour, so
      // the meadow stays readable (scaled by the scene's light level, strongest at grazing)
      if (vGrassInv.x > 0.0) {
        float grRim = 1.0 - saturate(abs(dot(geometryNormal, geometryViewDir)));
        float grRef = dot(uAmbientSky + 0.2 * uKeyLightColor, vec3(0.2126, 0.7152, 0.0722));
        reflectedLight.indirectDiffuse += VG_INV_SILVER * grRef * smoothstep(0.55, 1.0, vGrass.x) * (0.3 + 0.7 * grRim * grRim) * vGrassInv.x * 0.35;
      }
    `,
  })
}

export function Grass({ quality }: { quality: QualityPreset }) {
  const res = useMemo(() => {
    const far = quality.grassDistance
    return ringsFor(quality).map((spec, i) => {
      const geometry = ringGeometry(spec, 101 + i * 7)
      const set = grassMaterial(spec, i, far)
      const mesh = new Mesh(geometry, set.material)
      mesh.name = `grass-ring-${i}`
      mesh.frustumCulled = false
      mesh.receiveShadow = quality.shadows
      mesh.castShadow = false
      return { mesh, geometry, set }
    })
  }, [quality])

  useEffect(
    () => () => {
      for (const r of res) {
        r.geometry.dispose()
        r.set.dispose()
      }
    },
    [res],
  )

  return (
    <>
      {res.map((r) => (
        <primitive key={r.mesh.uuid} object={r.mesh} />
      ))}
    </>
  )
}
