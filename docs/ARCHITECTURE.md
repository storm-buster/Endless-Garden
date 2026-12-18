# The Endless Garden — Architecture & Contracts

This document is the binding contract between the workstreams. Read it fully before
writing code. If a contract blocks you, do **not** edit files you do not own — describe
the change you need in your final report and work around it locally.

## 1. Stack

TypeScript 7 (strict, `erasableSyntaxOnly` → no `enum`, no parameter properties;
`verbatimModuleSyntax` → use `import type` for types), React 19, Vite 8, three r187,
@react-three/fiber 9, @react-three/drei 10, @react-three/postprocessing 3, zustand 5.
WebGL 2 only (GLSL ES 3.00 features such as `uint` are allowed in shaders).

No new npm dependencies. Never run `npm install`, never install anything globally.

## 2. Conventions

- Units are metres, +Y up. **+X = east, −X = west, −Z = north, +Z = south.**
- Camera yaw 0 looks toward −Z; positive yaw turns toward −X (west). Pitch positive = up.
- All authored colours are sRGB hex converted with `srgb()` (`src/utils/color.ts`);
  everything at runtime is linear HDR. Tone mapping happens only in post-processing.
- Sunrise ≈ 05:52 (ENE), solar noon 12:24 (south, 53°), sunset ≈ 18:56 (WNW).
  The moon rises ≈ 17:50 in the east and rides high all night.
- Spawn: `WORLD.spawn` (x 0, z 0, yaw 70° → looking west-north-west toward the sunset).

## 3. Data flow (per frame)

```
FRAME_PRIORITY.first        PerformanceManager: stats snapshot, adaptive DPR / distance
FRAME_PRIORITY.controls     CameraRig: camera pose (writes cameraState)
FRAME_PRIORITY.environment  EnvironmentController: timeState → environmentState → sharedUniforms
FRAME_PRIORITY.wind         WindSystem → windState + uWind* uniforms
FRAME_PRIORITY.streaming    terrain / vegetation chunk streaming
FRAME_PRIORITY.lighting     key light (SunLight, 2-cascade CSM) + hemisphere follow environment
FRAME_PRIORITY.effects      particles, sky dome follow, post params
priority 1                  EffectComposer renders (bloom → cinematic grade)
```

Always pass an explicit priority from `src/config/frame.ts` to `useFrame`. Never use a
positive priority (it would steal the render loop from the composer).

## 4. Shared state

| Module | What | Writers |
| --- | --- | --- |
| `stores/useGardenStore.ts` | user-facing state: time (throttled copy), play/pause, speed, quality, camera mode, UI visibility, audio, settings | UI, controls, EnvironmentController |
| `systems/time/timeState.ts` | precise current hour (read this per frame, not the store) | EnvironmentController |
| `systems/lighting/environment.ts` | `environmentState`: sun/moon directions, sky colours, light colours & intensities, fog, mist, clouds, stars, firefly activity, translucency, dew, grading, `uiDarkness`, day `phases` | EnvironmentController |
| `systems/lighting/keyframes.ts` | the art-directed palette (sRGB keyframes, monotone-cubic interpolated) | Atmosphere workstream |
| `systems/lighting/sharedUniforms.ts` | uniform objects bound by reference into every garden shader | Env controller, wind, fireflies, perf |
| `systems/wind/windState.ts` | wind direction / strength / gust / scroll | WindSystem |
| `systems/camera/cameraState.ts` | live camera pose, ground height, speed, focus distance | CameraRig |
| `systems/debug/perfState.ts` | fps, DPR, distance scale | PerformanceManager |
| `config/quality.ts` | `QualityPreset` budgets per preset (read with `useQuality()`) | lead |
| `config/startup.ts` | URL options (`?time= &freeze= &quality= &cam= &only= &capture= …`) | — |

Changing the quality preset **remounts the whole canvas**, so inside the canvas the preset
is constant for a component's lifetime. Camera pose and time persist through singletons.

## 5. GLSL library (`src/shaders/common`)

Compose with `glslCommon({ terrain?, atmosphere?, wind?, lighting? })` from
`src/shaders/common/index.ts` (defines, shared uniforms and noise are always included;
every chunk is include-guarded).

| Function | Chunk | Notes |
| --- | --- | --- |
| `egHash2(uvec2)`, `egHash2D(vec2)`, `egNoise(vec2)`, `egFbm(vec2, int)` | noise.glsl | bit-exact twin of `systems/terrain/noise.ts` |
| `egTerrainHeight(vec2 xz)`, `egTerrainNormal(vec2 xz)` | terrain.glsl | twin of `terrainHeight/terrainNormal` in `systems/terrain/heightField.ts` |
| `egSkyGradient(vec3 dir)` | atmosphere.glsl | sky colour without discs/stars/clouds — the dome AND the fog use it |
| `egAtmosphereFog(vec3 worldPos)` → vec4 | atmosphere.glsl | haze + dawn mist, reaches 100 % at `uFogFar` |
| `egApplyFog(vec3 color, vec3 worldPos)` | atmosphere.glsl | |
| `egCloudShadow(vec3 worldPos)` → float | atmosphere.glsl | 1 = clear; applied to the key light in every garden material |
| `egWindWave(vec2 xz)` | wind.glsl | 0..1 rolling gust field that travels with the wind |
| `egWindVector(vec2 xz, float phase)` → vec2 | wind.glsl | wind acting on a plant at xz |
| `egBend(worldPos, root, h01, height, flex, wind)` | wind.glsl | length-preserving stem bend |
| `egFireflyIrradiance(worldPos, worldNormal)` | lighting.glsl | soft light from nearby fireflies |

Shared uniforms are declared in `uniforms.glsl` and valued in `sharedUniforms.ts` (keep in
sync). Workstreams that need extra *global* uniforms use their extension point (a TS
object + a GLSL declaration file, both already wired into every material):

- Nature: `systems/terrain/natureUniforms.ts` + `shaders/vegetation/natureUniforms.glsl`
- Atmosphere: `systems/lighting/atmosphereUniforms.ts` (+ `updateAtmosphereUniforms`, called every frame) + `shaders/atmosphere/atmosphereUniforms.glsl`
- Effects: `systems/effects/effectsUniforms.ts` + `shaders/particles/effectsUniforms.glsl`

Uniform naming: `u` + PascalCase, prefixed by domain when ambiguous (`uCloudOffset`).
GLSL helper naming: `eg` prefix for shared helpers; local hook variables also prefixed.

Custom `ShaderMaterial`s (sky, particles): `uniforms: withSharedUniforms({ ...own })` and
prepend `glslCommon(...)` to the shader source. `cameraPosition` is available.

## 6. Garden material factory (`src/shaders/materials/gardenMaterial.ts`)

All terrain and vegetation materials **must** be created with `createGardenMaterial()`.
It wraps `MeshStandardMaterial` (or `MeshLambertMaterial` with `lighting: 'lambert'`) so
that instancing, the SunLight cascaded shadows and the hemisphere light just work, and
adds: world-space vertex hooks applied identically in the shadow pass, sky-matched
atmospheric fog, cloud shadows, translucency (`translucency`), firefly light, dew glints.

```ts
const set = createGardenMaterial({
  name: 'poppy', lighting: 'standard', translucency: 0.8, dew: 1,
  params: { side: DoubleSide, vertexColors: true, roughness: 0.6 },
  uniforms: { uSwayAmount: { value: 1 } },
  vertexPars:   'attribute float aBend; varying float vH;',
  vertexNormal: 'objectNormal = ...;',          // main pass only
  vertexObject: 'transformed.x += ...;',          // object space
  vertexWorld:  `vec2 w = egWindVector(egOrigin.xz, egHash2D(egOrigin.xz));
                 egWorld.xyz = egBend(egWorld.xyz, egOrigin, aBend, 0.6, 0.8, w);`,
  fragmentPars: 'varying float vH;',
  fragmentColor:'diffuseColor.rgb *= ...; totalEmissiveRadiance += ...;',
  fragmentLight:'reflectedLight.directDiffuse += ...;',
})
mesh.material = set.material
mesh.customDepthMaterial = set.depthMaterial   // shadows follow the wind
set.dispose()                                   // on unmount
```

`egOrigin` = instance origin in world space, `egWorld` = world position (vec4),
`vEgWorldPos` is available in fragment hooks. Materials are shared across chunks; never
create one material per chunk.

## 7. Subsystem contract

Each creative subsystem has one entry file with a **default export** component, lazily
loaded by `components/scene/Experience.tsx` behind an error boundary:

| Subsystem name | Entry file | Workstream |
| --- | --- | --- |
| `controls` | `components/controls/CameraRig.tsx` | Interaction & Audio |
| `atmosphere` | `components/atmosphere/Atmosphere.tsx` | Atmosphere |
| `terrain` | `components/environment/Terrain.tsx` | Nature |
| `vegetation` | `components/vegetation/Vegetation.tsx` | Nature |
| `fireflies` | `components/fireflies/Fireflies.tsx` | Animation & Effects |
| `effects` | `components/effects/AmbientEffects.tsx` | Animation & Effects |
| (DOM) | `components/ui/Interface.tsx` | Interaction & Audio |
| (DOM) | `components/audio/Soundscape.tsx` | Interaction & Audio |

Rules for every subsystem:

1. Call `useSubsystemReady(name, ready)` and pass `true` once the initial content is on
   screen (e.g. the chunks around the camera exist). Captures wait for it.
2. Read budgets from `useQuality()`; never hard-code counts for a single machine.
3. Dispose every geometry, material, texture and render target you create on unmount.
   Reuse geometries and materials; pool per-chunk objects; never allocate in `useFrame`.
4. Keep work off React re-renders: mutate objects in `useFrame`, use refs and singletons.
5. Use `?only=<names>` to work in isolation, e.g. `?only=atmosphere,terrain,controls`.

## 8. File ownership (exclusive during parallel work)

| Workstream | Owns (may create/edit) |
| --- | --- |
| Lead / Core Graphics | `src/main.tsx`, `src/App.tsx`, `src/vite-env.d.ts`, `src/config/**`, `src/utils/**`, `src/hooks/**`, `src/components/scene/**`, `src/systems/time/**`, `src/systems/camera/**`, `src/systems/debug/**`, `src/systems/lighting/environment.ts`, `src/systems/lighting/sharedUniforms.ts`, `src/systems/terrain/noise.ts`, `src/systems/terrain/heightField.ts`, `src/shaders/common/{index.ts,uniforms.glsl,noise.glsl,terrain.glsl,lighting.glsl}`, `src/shaders/materials/**`, `src/styles/global.css`, `scripts/**`, root configs, `docs/**`, `tests/unit/{noise,environment}.test.ts` |
| Procedural Nature | `src/components/environment/**`, `src/components/vegetation/**`, `src/systems/terrain/**` (except noise.ts, heightField.ts), `src/shaders/vegetation/**`, `tests/unit/nature*.test.ts` |
| Atmosphere | `src/components/atmosphere/**`, `src/shaders/atmosphere/**`, `src/shaders/common/atmosphere.glsl` (keep public signatures), `src/systems/lighting/keyframes.ts`, `src/systems/lighting/atmosphereUniforms.ts`, `tests/unit/atmosphere*.test.ts` |
| Animation & Effects | `src/components/fireflies/**`, `src/components/effects/**`, `src/shaders/particles/**`, `src/shaders/common/wind.glsl` (keep public signatures), `src/systems/wind/**` (keep `windState` fields and `windField.ts` exports), `src/systems/effects/**`, `tests/unit/{effects,wind}*.test.ts` |
| Interaction & Audio | `src/components/controls/**`, `src/components/ui/**`, `src/components/audio/**`, `src/systems/audio/**`, `src/systems/input/**`, `src/styles/**` (except global.css), additive changes to `src/stores/useGardenStore.ts`, `tests/unit/interaction*.test.ts` |

Everything else is read-only for you. `npm run build` and `dist/` belong to the lead.

## 9. Visual QA tool

`node scripts/capture.mjs` starts its own Vite server, renders in headless Chromium on the
real GPU and writes PNGs + a JSON report (draw calls, triangles, console errors) to
`tests/screenshots/`. Prefix your output names with your workstream (`nature-…`,
`sky-…`, `fx-…`, `ui-…`). Open the PNG with your file-reading tool to look at it.

```
node scripts/capture.mjs --time 18.8 --name sky-sunset --only atmosphere,terrain,controls
node scripts/capture.mjs --times 6,12,18.8,23 --name nature-day
node scripts/capture.mjs --time 23 --cam 0,0,70,-8 --name fx-night --fps 5
node scripts/capture.mjs --time 12 --ui --name ui-bar          # keep the interface visible
```

Other workstreams edit files at the same time; if a capture fails because of a file you
do not own, retry a little later and mention it in your report.

The machine running QA has an integrated AMD Radeon 680M-class GPU: if your subsystem
looks great and runs fast there, it will run on most desktops.
