# The Endless Garden

An immersive, endless, procedurally generated flower meadow rendered in the browser —
with a continuous 24-hour day/night cycle, GPU wind, thousands of fireflies, a fully
synthesized soundscape and, since Phase 2, **the Inverted World**: the same garden turned
into a beautiful nightmare beneath an enormous crimson blood moon.

> Press **I** at any time to cross between the two worlds. The transformation happens
> around you in real time — the wind dies, colours drain, a wave of corruption rolls out
> from your feet to the horizon, and the blood moon rises out of an eclipse.

## Quick start

Requirements: Node.js 20+ (tested with 22.14) and a WebGL 2 capable browser (Chrome,
Edge, Firefox, Safari 17+). A discrete GPU is recommended for the High/Ultra presets.

```bash
npm install        # everything installs into this folder (no global packages)
npm run dev        # http://localhost:5173
```

Production build:

```bash
npm run build      # type-check + optimized bundle in dist/
npm run preview    # serve dist/ locally
```

Click the garden to enter (this also starts the audio). On dual-GPU laptops, make sure
the browser runs on the discrete GPU (Windows: Settings → System → Display → Graphics →
your browser → "High performance").

## Controls

| Input | Action |
| --- | --- |
| W A S D / arrows | Move the character (camera-relative) |
| Mouse | Orbit the camera around the character (click the garden to capture the mouse, Esc to release) |
| Mouse wheel | Zoom the camera in / out |
| Shift | Run; keep holding to break into a sprint |
| Space | Jump |
| **C** | Switch between Kaien and Aelira |
| **I** | Toggle the Inverted World (press again mid-transition to rewind) |
| **V** | Third-person / first-person view (first person = the original explorer camera) |
| **H** | Draw or sheathe the sword |
| K | Cinematic camera |
| F | Fullscreen |
| U | Hide / show the interface |
The glass control bar (bottom) has play/pause, a 24-hour time slider with sunrise,
noon, golden hour, sunset and moon markers, and buttons for cinematic mode, the
Inverted World, sound, fullscreen and settings (graphics preset, day speed, volume,
mouse speed, head bob, invert look, drifting petals, **reduced effects**, stats).
Touch devices get a virtual joystick (left half) and drag-to-look (right half).
Full details: [docs/CONTROLS.md](docs/CONTROLS.md).

## Features

**The Endless Garden** (Phase 1)
- Endless streamed terrain (CDLOD, GPU-displaced) and nine flower species (lavender,
  red poppies, white daisies, pink cosmos, cornflowers, buttercups, chamomile, lupines,
  Queen Anne's lace) in colonies driven by a climate/patch meadow field; three LODs,
  instanced, a painted far meadow that matches the real flowers.
- GPU wind (rolling waves + travelling gust bands) shared by grass, flowers, petals and
  fireflies; the player brushes through the plants.
- Art-directed, continuously interpolated day/night cycle: dawn, morning, afternoon,
  golden hour, sunset, twilight, night — sky gradient, ray-marched clouds, stars and
  Milky Way, sun and moon, height fog and ground mist, cloud shadows.
- 3 000 – 15 000 GPU fireflies with light proxies that softly illuminate nearby flowers.
- Post-processing: N8AO ambient occlusion, sun shafts, bloom, depth of field in
  cinematic mode, AgX cinematic grade with white balance, vignette and dither.
- Fully synthesized adaptive soundscape (wind, grass, birds, insects, crickets, owls,
  the G–D–A night pad and the garden motif), spatialised and crossfaded by time of day.

**The Inverted World** (Phase 2)
- Same seed, same terrain, same flowers in the same places — re-shaded, re-lit and
  re-scored: no reload, no loading screen, no second copy of the world.
- A 7.6 s cinematic transition in four stages (something is wrong → reality breaks →
  the inversion wave → arrival), reversible at any moment, and an equally beautiful
  awakening on the way back.
- The crimson blood moon (≈ 5× the garden moon), corrupted flowers with unsettling
  behaviour, ash/spores/embers/smoke, inverted fireflies, a storm sky with lightning,
  its own time-of-day palette, an eerie score that corrupts the garden's own motif,
  spatial sounds, and rare procedural psychological events (including the Crimson Pulse).

**The Celestial Wanderers** (Phase 3)
- A playable third-person character instead of the floating camera: the silver-haired
  Kaien or Aelira (C switches at any time with a magical
  dissolve; the choice is remembered), each carrying a celestial sword (H sheathes it).
- Both are fully procedural, rigged and skinned at runtime (one shared humanoid skeleton,
  spring-bone hair and cloth driven by the garden's own wind), lit and shadowed by the
  same sun, moon, fireflies and fog as the meadow.
- In the Inverted World the character transforms with the world, in four stages synced to
  the inversion: the corruption spreads from the sword up the arm, the clothes turn black,
  the hair darkens and grows, armour materialises and the eyes ignite crimson - the Fallen
  Monarch and the Fallen Empress. Returning to the garden reverses it.
- Phase 4: anime-style faces redesigned from the reference portraits in
  public/assets/references/ (painted gemstone eyes with star catchlights, toon-shaded skin,
  new hair, earrings, collars and floral ornaments), with facial animation and facial corruption.
- The character bends the grass and flowers, scatters petals, scares fireflies, leaves
  footstep effects and has its own subtle synthesized footsteps, cloth and sword sounds.
## Graphics presets

| Preset | Resolution scale | Vegetation | Fireflies | Shadows | Post |
| --- | --- | --- | --- | --- | --- |
| Low | 0.6 – 1.0 | radius 3 chunks, 35 % density | 2 500 | off | bloom |
| Medium | 0.75 – 1.25 | radius 4, 60 % | 5 000 | 1024² | bloom, shafts, DoF |
| High | 1.0 – 1.5 | radius 5, 100 % | 9 000 | 2048², 110 m | + AO, MSAA 4 |
| Ultra | 1.0 – 2.0 | radius 7, 140 % | 15 000 | 2048², 160 m | + AO, MSAA 4 |

An adaptive controller lowers the resolution (and then the vegetation distance) when
the frame rate drops below ~50 fps and restores it when there is headroom.

## Project layout

```
src/
  components/   scene, world (dimension transition + events), environment (terrain),
                vegetation, fireflies, effects, atmosphere (sky), audio, ui, controls
  systems/      time, lighting (keyframes, environment), world (state, uniforms, blood
                moon, lightning, events), terrain, wind, effects, audio, input, camera, debug
  shaders/      common GLSL library, materials, atmosphere, vegetation, particles
  config/       world constants, quality presets, URL startup options, frame order
scripts/        capture.mjs (visual QA), soak.mjs (streaming/leaks), interaction-check.mjs
                (UI/controls/audio), world-check.mjs (Inverted World acceptance)
tests/unit/     vitest suites
docs/           ARCHITECTURE.md, CONTROLS.md, INVERTED_WORLD.md, PERFORMANCE.md, TESTING.md
```

Architecture and contracts: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## QA tools

```bash
npm test                                   # unit tests (vitest)
npm run capture -- --time 22.5 --world inverted --name night-inverted
npm run capture -- --time 18.6 --worldts 1,2.5,3.6,4.5,6 --name transition
npm run world-check                        # Inverted World acceptance (headless Chromium)
npm run interaction-check                  # UI / controls / audio
npm run soak -- --quality high --world inverted --switch 9
```

All QA scripts run headless Chromium from `node_modules` on the real GPU, keep their
temporary files in `./.tmp` and write results to `tests/screenshots/` and `.tmp/`.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — data flow, shared state, GLSL library, contracts
- [docs/INVERTED_WORLD.md](docs/INVERTED_WORLD.md) — Phase 2 design and implementation report
- [docs/PERFORMANCE.md](docs/PERFORMANCE.md) — measurements and budgets
- [docs/TESTING.md](docs/TESTING.md) — tests actually run and their results
- [docs/CONTROLS.md](docs/CONTROLS.md) — every input and deep link
