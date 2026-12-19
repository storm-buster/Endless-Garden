# Controls

## Desktop

| Input | Action |
| --- | --- |
| Click the garden | Enter / capture the mouse (pointer lock) |
| Mouse | Look around |
| W A S D / arrow keys | Walk |
| Shift | Move faster |
| Space | Gentle jump |
| **I** | **Toggle the Inverted World** (the garden transforms around you in about 7.6 s; press again to return, or mid-transition to rewind) |
| C | Toggle cinematic camera (slow automatic journey through the garden) |
| F | Toggle fullscreen |
| H | Hide / show the interface |
| Esc | Release the mouse |

## Touch

| Gesture | Action |
| --- | --- |
| Tap "Tap to enter" | Start the experience (and audio) |
| Left half: drag | Virtual joystick - walk |
| Right half: drag | Look around |
| Control bar buttons | Cinematic mode, Inverted World, fullscreen, audio, settings |

## Control bar

The translucent bar at the bottom fades away after a few seconds of stillness and
returns on any interaction.

- **24-hour slider** - drag continuously through the day; the sky, light, fog,
  clouds, stars, fireflies and sound follow in real time. Markers show sunrise,
  the midday sun, the golden hour, sunset and the moon. The slider works the same
  way in both worlds; the Inverted World has its own interpretation of every hour.
- **Time** - current time of day (HH:MM).
- **Play / pause** - automatic time progression (speed adjustable in Settings).
- **Cinematic camera**.
- **Inverted World** (horizon with its mirrored, dashed reflection) - same as **I**.
  The icon glows crimson while you are in the Inverted World.
- **Audio** - mute / unmute the synthesized soundscape.
- **Fullscreen**.
- **Settings** - graphics preset (Low / Medium / High / Ultra), day speed, volume,
  mouse sensitivity, head bob, invert look, drifting petals, **reduced effects**
  (comfort option: no chromatic aberration or screen distortion during dimension
  transitions, weaker film grain, softer and rarer lightning), stats.

## Deep links (for sharing a moment or for QA)

```
/?time=18.8                 start at 18:48
/?time=23&freeze=1          stay at 23:00
/?world=inverted            start in the Inverted World
/?quality=ultra             force a preset
/?mode=cinematic            start in cinematic mode
/?cam=0,0,70,-4             camera x, z, yaw°, pitch° (optional 5th value: eye height)
/?ui=0                      hide the interface
/?debug=1                   show the stats panel
/?worldt=4.2                QA: freeze the dimension transition 4.2 s in
```
