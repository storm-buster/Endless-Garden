# Controls

You play a celestial traveller (the Celestial Wanderer or the Celestial Maiden). The
default view is a third-person camera that follows the character; **V** switches to
the original first-person explorer.

## Desktop

| Input | Action |
| --- | --- |
| Click the garden | Enter / capture the mouse (pointer lock) |
| W A S D / arrow keys | Move (relative to the camera; the character turns smoothly toward the direction) |
| Mouse | Orbit the camera around the character (free orbit, also to look at it from the front); first person: look around |
| Mouse wheel | Zoom the third-person camera (1.2 - 8 m) |
| Shift | Run; keep holding (about 1.2 s) to build into a sprint |
| Space | Jump |
| C | Switch character (Wanderer / Maiden) |
| V | Perspective: third person / first person |
| H | Draw / sheathe the sword |
| **I** | **Toggle the Inverted World** (the garden and the traveller transform in about 7.6 s; press again to return, or mid-transition to rewind) |
| K | Toggle the cinematic camera (slow automatic journey; the traveller waits hidden and reappears under the camera when you take over) |
| F | Toggle fullscreen |
| U | Hide / show the interface |
| Esc | Release the mouse |

Movement keys use the physical key position (W A S D stays under the left hand on
AZERTY / QWERTZ keyboards); letter shortcuts use the printed key.

## Third-person camera

- Behind and slightly above the traveller (default 3.4 m, look-at point 1.35 m above
  the feet, slight downward pitch), with eased follow that stays steady while running.
- The camera never sinks into the terrain: the boom is pulled in where a hill blocks the
  view and released gently afterwards. Very close to the head the body is hidden.
- In the Inverted World the traveller is a little heavier (slower start, a slightly slower
  walk, a lower jump).
- Mouse sensitivity, invert look and the camera distance are in **Settings**.

## Touch

| Gesture | Action |
| --- | --- |
| Tap "Tap to enter" | Start the experience (and audio) |
| Left half: drag | Virtual joystick - move the traveller (push far to run) |
| Right half: drag | Orbit the camera / look around |
| Control bar buttons | Character, perspective, cinematic mode, Inverted World, fullscreen, audio, settings |

## Control bar

The translucent bar at the bottom fades away after a few seconds of stillness and
returns on any interaction.

- **24-hour slider** - drag continuously through the day; the sky, light, fog,
  clouds, stars, fireflies and sound follow in real time. Markers show sunrise,
  the midday sun, the golden hour, sunset and the moon. The slider works the same
  way in both worlds; the Inverted World has its own interpretation of every hour.
- **Time** - current time of day (HH:MM).
- **Play / pause** - automatic time progression (speed adjustable in Settings).
- **Traveller emblem** (sun star = Celestial Wanderer, crescent = Celestial Maiden) -
  switch character, same as **C**.
- **Perspective** (eye / figure) - first or third person, same as **V**.
- **Cinematic camera** - same as **K**.
- **Inverted World** (horizon with its mirrored, dashed reflection) - same as **I**.
  The icon glows crimson while you are in the Inverted World.
- **Audio** - mute / unmute the synthesized soundscape.
- **Fullscreen**.
- **Settings** - graphics preset (Low / Medium / High / Ultra), day speed, volume,
  mouse sensitivity, camera distance, head bob (first person), invert look, drifting
  petals, **reduced effects** (comfort option: no chromatic aberration or screen
  distortion during dimension transitions, weaker film grain, softer and rarer
  lightning), stats.

## Deep links (for sharing a moment or for QA)

```
/?time=18.8                 start at 18:48
/?time=23&freeze=1          stay at 23:00
/?world=inverted            start in the Inverted World
/?quality=ultra             force a preset
/?mode=cinematic            start in cinematic mode
/?cam=0,0,70,-4             third person: traveller at x, z facing yaw°, camera behind (pitch° tilts it)
/?view=first&cam=0,0,70,-4  the original first-person camera at x, z, yaw°, pitch° (optional 5th value: eye height)
/?char=female               play the Celestial Maiden
/?ui=0                      hide the interface
/?debug=1                   show the stats panel
/?worldt=4.2                QA: freeze the dimension transition 4.2 s in
```
