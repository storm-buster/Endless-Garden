# Controls

## Desktop

| Input | Action |
| --- | --- |
| Click the garden | Enter / capture the mouse (pointer lock) |
| Mouse | Look around |
| W A S D / arrow keys | Walk |
| Shift | Move faster |
| Space | Gentle jump |
| C | Toggle cinematic camera (slow automatic journey through the garden) |
| F | Toggle fullscreen |
| H | Hide / show the interface |
| Esc | Release the mouse |

## Touch

| Gesture | Action |
| --- | --- |
| Tap "Tap to enter" | Start the experience (and audio) |
| Left half: drag | Virtual joystick — walk |
| Right half: drag | Look around |
| Control bar buttons | Cinematic mode, fullscreen, audio, settings |

## Control bar

The translucent bar at the bottom fades away after a few seconds of stillness and
returns on any interaction.

- **24-hour slider** — drag continuously through the day; the sky, light, fog,
  clouds, stars, fireflies and sound follow in real time. Markers show sunrise,
  the midday sun, sunset and the moon.
- **Time** — current time of day (HH:MM).
- **Play / pause** — automatic time progression (speed adjustable in Settings).
- **Audio** — mute / unmute the synthesized soundscape.
- **Fullscreen**.
- **Settings** — graphics preset (Low / Medium / High / Ultra), day speed, walking
  motion (head bob), mouse sensitivity, invert Y, drifting petals, volume, stats.

## Deep links (for sharing a moment or for QA)

```
/?time=18.8                 start at 18:48
/?time=23&freeze=1          stay at 23:00
/?quality=ultra             force a preset
/?mode=cinematic            start in cinematic mode
/?cam=0,0,70,-4             camera x, z, yaw°, pitch° (optional 5th value: eye height)
/?ui=0                      hide the interface
/?debug=1                   show the stats panel
```
