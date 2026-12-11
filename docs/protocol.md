# Smart Box: the protocol as the game uses it

What the game sends to a SONICAKE Smart Box (QME-20) and what it reads back. The game builds no bytes itself: it uses
the protocol library of the [Smart Box Editor](https://github.com/klaushofrichter/smartbox-editor)
(`src/lib/protocol/` there, copied unchanged to `src/smartbox/protocol/` here, E-004), whose
[README](../src/smartbox/protocol/README.md) describes the framing, the messages, the send guard and the client in
full. The specification behind it, with the evidence for every statement, is in the Smart Box research repository
(private). Unofficial: not affiliated with or endorsed by SONICAKE.

## Transport

- USB MIDI: the pedal shows one input and one output whose names contain "Smart Box". The board opens them with
  WebMIDI and System Exclusive (`navigator.requestMIDIAccess({ sysex: true })`), through the library's
  `connectWebMidi`, and listens 1.5 s before it sends anything (a stray acknowledgement can arrive after the ports
  open).
- The editor's messages are System Exclusive frames (`F0`, the bytes as half-bytes, a CRC-8, `F7`), one frame per
  MIDI message. Drums, tuner, looper and tap tempo are plain control changes on MIDI channel 1.
- One message is in flight at a time. A read without an answer within 1 s is asked once more; a write without an
  acknowledgement (`14 08 00`) is never repeated: the client asks which preset is current, and stops sending if the
  pedal is silent (the board then says so and waits for a touch, E-002).
- MIDI ports are shared: another program on the same pedal sees the game's answers and the other way round. Close
  the Smart Box Editor while the game is connected.

## Connecting

Only reads, in this order: `12 43` (current preset), `12 41` (live sound) and `12 43` again (accepted only when both
name the same preset), `12 10` (settings, for the firmware version), `12 40` (the 100 names). The board writes
nothing to a pedal whose firmware is not V1.0.5 (E-011).

## What the board sends

| What | Message | Where in the game |
| --- | --- | --- |
| select a preset (0–99: P01–P50, F01–F50) | `11 43`, then the live sound is read | board presets, phone ◀ ▶, configurations |
| a module on or off | `11 49` | chain and editor |
| the AMP's amp models or Clone | `11 49` with module 9 | editor of the AMP |
| an effect of a module | `11 47`, then the live sound is read (its values come up with their defaults) | effect grid, configurations |
| a parameter | `11 48`, within the catalogue's range for the current effect; while a fader moves without a read-back, a read once it stops | faders, switches, configurations |
| a Sync switch and the time or rate it governs | `11 48` for the switch, then the value, then a read (the library's `setSynced`) | switches, configurations |
| the chain's order | `11 44`, only orders with DRV-AMP-IR-EQ together and Clone last | Chain ◀ ▶ |
| preset volume, tempo | `11 42` | Preset tile, phone tempo |
| store the playing user preset | `11 4A`, with `confirm`, after the board asked; read back | Save preset… |
| rename the playing user preset | `11 4C`, with `confirm`, after the board asked; read back | Rename preset… (phone) |
| tap tempo | control change 70 | Preset tile's Tap tempo |
| drum screen, drums play/stop, metronome type 0–9, drum volume | control changes 92, 93, 94, 95 | phone Rhythm |
| tuner, looper screen | control changes 58, 59 | phone Pedal |
| looper record, play/stop, delete, record volume, play volume, Pre/Post | control changes 60, 62, 64 (with `confirm`, after the phone asked), 65, 66, 67 | phone Pedal |

## What the board follows

The pedal reports changes made on it: a preset selected by footswitch or knob (`12 43`, six bytes; the game applies a
configuration triggered by it, E-007), a parameter, a module, an effect, the chain, the volume, the tempo, and
whether the preset has unsaved changes (`12 45`; said only when it changes, so the game shows unsaved changes only
when known). The library reads the live sound again where a report does not carry it.

The pedal reports nothing about its drums, tuner and looper, nor about global settings: the game shows what the
table last sent for those.

## What the game never sends

Factory reset (`11 3F`), anything of the firmware update (`11 6x`, frames with count `FF`), `12 30`, and anything the
library's allow-list does not hold: the library refuses them whatever asks. Not used in this version although the
library has them: global settings (`11 11`, `11 16`, `11 17`), copying presets (`11 4B`), footswitch assignment
(`11 4D`), the master volume (control change 6) and the library's `untestedOnHardware` opt-in (E-005).
