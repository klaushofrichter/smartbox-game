# Smart Box protocol library

A JavaScript library for talking to the SONICAKE QME-20 Smart Box over MIDI: framing, messages, a send guard, a
client that follows the pedal's conversation rules, a WebMIDI adapter and a simulated pedal for tests.

Plain ES modules, no dependencies, JSDoc types. Runs in browsers and in Node 26. Tests: `node --test` in this
folder.

Section numbers such as "section 4.1" refer to the protocol specification, `docs/protocol/README.md` in the
research repository, which is the source of truth. Every statement there carries a label for where it comes from;
this library sends only what is labelled *verified* on the pedal, firmware V1.0.5.

**This is not a vendor product.** It was worked out from public sources and from tests on one pedal. Use it at
your own risk.

## Safety model

The pedal's firmware update, a reboot into the updater and a factory reset travel over the same MIDI channel as
editing (section 10). The library is built so that it cannot send them, even by mistake:

1. **Never-send list** (`never.js`): `11 3F` (factory reset), `11 6F` (reboot into the updater), `11 60`, `11 61`,
   `11 6E` and the rest of the `11 6x` family (firmware update), every frame with count `FF` (firmware data), and
   `12 30` ("session start", which changes the pedal's state in an unknown way, section 4). The frame encoder
   refuses them for every caller, the simulated pedal included.
2. **Allow-list** (`guard.js`): a message leaves only if its opcode is listed **and** its bytes have the one shape
   and range that was verified. Everything else is refused, whatever it is: an unknown opcode is never tried.
   Preset import (`11 4F`), IR and Clone uploads, renames and clears (`11 21`–`11 27`) are not implemented and
   not on the list. Multi-part frames from the host are refused altogether.
3. **The check is on the finished bytes.** `guardedSender(send)` wraps the transport's send function and decodes
   whatever it is given before letting it pass. The client and the WebMIDI adapter send through it and through
   nothing else, so the guard also holds for bytes that did not come from this library's builders.
4. **Persistent writes need `{ confirm: true }`.** Save (`11 4A`), copy (`11 4B`), rename (`11 4C`) and the
   global settings (`11 11`, `11 16`, `11 17`) overwrite data that survives a power cycle. The builders, the
   client methods and the guard each refuse them without `confirm: true`. Your user interface must ask the user
   first, and pass the flag only after a yes. The same holds for the two control changes that erase something
   the user made: looper delete (64), and the looper's placement (67), which empties the looper when it changes.
   The loop is not stored data, but it cannot be brought back.
5. **Untested cases need `{ untestedOnHardware: true }`** (see the table below). The opt-in never reaches past
   the allow-list or the never-send list.
6. **The client stops instead of insisting** (section 4.1): when the pedal does not answer, it stops sending and
   says so.

Tests prove each point (`guard.test.js`), including an exhaustive run over all 65,536 opcodes and raw-bytes paths.
The simulated pedal records every never-send message that reaches it (`pedal.dangerous`), and the client tests
assert that this list stays empty.

## Modules

| File | What it is |
|---|---|
| `index.js` | everything below except the simulated pedal and the WebMIDI adapter |
| `framing.js` | wire ⇄ frames: `encodeFrame`, `encodeMessage`, `decodeFrame`, `Assembler`, `assemble`, `MidiSplitter`, `crc8` (section 3) |
| `never.js`, `guard.js` | the never-send list and the send guard: `classifyMessage`, `assertMessageAllowed`, `assertWireAllowed`, `encodeHostMessage`, `guardedSender`, `ALLOWED_OPCODES` |
| `messages.js` | `build.*` (SysEx messages), `cc.*` (control changes), `parsePedalMessage`, `decodeSettings`, `decodePreset` |
| `constants.js` | module names, the settings table, name and chain rules, the control-change table, note divisions |
| `catalog.js` | `indexCatalog`: lookups in an effect catalogue you supply |
| `client.js` | `SmartBoxClient` |
| `webmidi.js` | `connectWebMidi` |
| `sim/pedal.js`, `sim/encode.js` | `SimulatedPedal`, and encoders for what the pedal sends |
| `testkit/` | a fake clock, an invented catalogue and a client-plus-simulated-pedal rig, for your own tests |

### Framing

```js
import { encodeMessage, decodeFrame, Assembler } from './lib/index.js';

const wires = encodeMessage(message);            // one Uint8Array per frame: F0, half-bytes, F7
const frame = decodeFrame(wire);                 // { count, index, data }; throws FramingError with a code
const { message, error, ended } = assembler.push(frame);
```

`decodeFrame` rejects a missing `F0` or `F7`, a byte that is not a half-byte, an odd number of them, a wrong CRC,
a length byte that disagrees with the data, more than 19 data bytes, count 0, count `FF` and an index outside the
count. `Assembler` rejects a changing count and a missing, repeated or out-of-order index, drops the broken
transfer as a whole, and says when its last frame has passed.

### Messages

Builders return the message data (opcode and payload); `encodeHostMessage` makes wire bytes of it.

| Builder | Message | Risk |
|---|---|---|
| `build.readCurrentPreset()`, `readSettings()`, `readNames()`, `readLive()`, `readStored(index)`, `readIrNames()`, `readCloneNames()` | `12 43`, `12 10`, `12 40`, `12 41`, `12 4F`, `12 20`, `12 24` | read |
| `build.selectPreset(index)` | `11 43` | live |
| `build.setModule(module, on)`, `setAmpMode(clone)` | `11 49` | live |
| `build.setEffect(module, effect)` | `11 47` | live |
| `build.setParameter(module, parameter, value)` | `11 48` | live |
| `build.setChain(order)` | `11 44` | live |
| `build.setPresetVolume(volume)`, `setTempo(bpm)` | `11 42` | live |
| `build.assignFootswitch(footswitch, module, assigned)` | `11 4D` | live |
| `build.setSetting(keyOrTag, value, { confirm: true })` | `11 11` | **persistent** |
| `build.setFootswitchTarget(slot, target, { confirm: true })`, `setExpressionTarget(target, { confirm: true })` | `11 16`, `11 17` | **persistent** |
| `build.savePreset(index, name, { confirm: true })`, `renamePreset(index, name, { confirm: true })` | `11 4A`, `11 4C` | **persistent** |
| `build.copyPreset(destination, source, { confirm: true })` | `11 4B`: a stored preset (0–99) onto a user preset (0–49), name included; never onto itself | **persistent** |
| `cc.selectPreset`, `presetUp`, `presetDown`, `bankUp`, `bankDown`, `masterVolume`, `presetVolume`, `module`, `tempo`, `tapTempo`, `tuner`, `looperScreen`, `drumEditor`, `drumPlay`, `drumRhythm`, `drumVolume` | control changes 1, 25/24, 23/22, 6, 7, 43–51, 68+69, 70, 58, 59, 92–95 on channel 1 | live (6: persistent in effect, as every global setting) |
| `cc.looperRecord()`, `looperPlay(playing)`, `looperRecordVolume(volume)`, `looperPlayVolume(volume)` | control changes 60 (127), 62 (127 play, 0 stop), 65 and 66 (0–100) | live |
| `cc.looperDelete({ confirm: true })` | control change 64 (127) | live, **erases the loop**: needs `confirm` |
| `cc.looperPlacement('pre' \| 'post', { confirm: true })` | control change 67 (127 Pre, 0 Post) | live, **empties the looper** when the placement changes: needs `confirm` |

`parsePedalMessage(data)` returns `{ type, … }` for everything the pedal sends: `currentPreset` (the 4-byte
answer to `12 43`), `presetSelected` (its 6-byte report), `settings`, `names`, `live`, `stored`, `irNames`,
`cloneNames`, `changed` (`12 1B`), `dirty` (`12 45`), `parameter` (`12 48`), `module` (`12 49`), `moduleMask`
(`12 4E`), `effect` (`12 47`), `chain` (`12 44`), `footswitch` (`12 4D`), `presetVolume`, `tempo` and
`syncChanged` (`12 42`), and `ack` (`14 08`).

The parsers are strict. Settings are decoded by tag and preset bodies by section and field tag, in any order;
list sizes follow the module and slot counts the body itself carries. An unknown opcode, tag, section or field, a
repeated one, another size, a name that is not zero-padded ASCII or a value outside the protocol's range throws
a `ProtocolError`. A firmware that adds a settings record will therefore make `readSettings()` fail until the
table in `constants.js` knows the tag: that is intended.

### Client

```js
const client = new SmartBoxClient({ send: (bytes) => output.send(bytes), catalog });
input.onmidimessage = (event) => client.receive(event.data);
```

The client is transport-agnostic: `send(bytes)` out, `receive(bytes)` in. It follows section 4.1:

1. One message in flight. Calls made at the same time are queued. An answer is complete when every frame of its
   count has arrived in order with a valid CRC; a write is complete with `14 08 00`.
2. A read without a complete answer within 1 s is asked once more.
3. A write without an acknowledgement within 1 s is **not repeated**. The client sends `12 43`; a held
   acknowledgement arrives with its answer, and the write counts as acknowledged. This check is a read like any
   other: without a complete answer it is asked once more (rule 2).
4. If the check gets no complete answer twice, the client stops: the call rejects with `PedalSilentError`, the `stopped` event fires,
   and every later call rejects with `ClientStoppedError` without sending anything, until `resume()`.

A write that got no acknowledgement although the pedal answers rejects with `NotAcknowledgedError`; whether it
was applied is then unknown, and a read shows it. So does a write whose check got an answer that does not fit the
specification. Acknowledgements carry nothing that says which write they answer: one that arrives while a write
is waiting, when an earlier write's acknowledgement is still owed (below), is taken as the earlier one's, and the
waiting write goes on waiting for its own. If none comes, it rejects with `NotAcknowledgedError` and no further
acknowledgement is owed for it, so the count does not drift. `14 08 01`, which can arrive shortly after a port is opened,
is reported as a `stray` event and never counts as an acknowledgement.

**Late answers are told apart from somebody else's traffic.** An answer can arrive after the client stopped
waiting for it: seen on the pedal 1.5 s late, when the client had asked again and both answers came. For each of
its own messages that ran into the time limit, the client excuses one late answer of that kind (also when a
broken frame arrived meanwhile: it may have been other traffic) for `timeouts.lateAnswer` (10 s): it fires `lateAnswer` (`{ kind: 'read' | 'ack', opcode, type }`), counts
it in `stats.lateAnswers`, and drops it without touching the shadow. Only what has no question of this client
behind it is still reported as before: an answer to a read it never sent as a `report` with the answer's type,
an acknowledgement without a write as `stray` with status 0. That is another program on the port.

An acknowledgement only says the frame arrived (section 4). So:

| Method | After the write |
|---|---|
| `selectPreset(index)` | reads `12 43`, `12 41`, `12 43` and checks the index |
| `setModule`, `setAmpMode`, `setChain`, `setPresetVolume`, `setTempo`, `assignFootswitch` | read the live buffer and check; `{ readBack: false }` skips the read and updates the shadow instead |
| `setEffect(module, effect)` | always reads the live buffer: the new effect's parameters come up with their defaults |
| `setParameter(module, parameter, value)` | reads the live buffer; resolves with `{ requested, applied, clamped, live }` |
| `setSynced(module, parameter, { sync, value })` | writes the Sync switch if it has to change, then the value, then reads the live buffer (section 8.3) |
| `writeSetting`, `setFootswitchTarget`, `setExpressionTarget` | read `12 10` and check |
| `savePreset(index, name, { confirm: true })` | waits 150 ms, reads the stored preset, and once more 150 ms later if it does not show the save yet; then reads the name directory and checks both. `reads` in the result is 1 or 2 |
| `renamePreset(index, name, { confirm: true })` | waits 150 ms, reads the name directory, and once more 150 ms later if the new name is not there yet; `reads` as for a save |
| `copyPreset(destination, source, { confirm: true })` | waits 50 ms, reads both stored presets and checks that they are equal, reads the name directory (the pedal sends no `12 1B 02` for a copy, section 9), then `12 43` |

**After a copy** the pedal's live buffer and current preset are as before (section 9). `copyPreset` resolves with
`{ destination, source, name, names, destinationIsCurrent, live, liveEqualsStored }`. When the destination is the
current preset, the client does not assume what the pedal plays: it reads the live buffer and says in
`liveEqualsStored` whether it is the copied sound. It selects nothing; selecting the preset again
(`selectPreset`) loads the copy and drops unsaved changes, and that is your application's decision.

**A save is acknowledged before it is stored.** The pedal's acknowledgement of `11 4A` takes about 110 ms (inside
the 1 s limit for an acknowledgement), and the preset is stored only after it: in the restore runs from the editor on
11 December 2026 a stored read 53 ms after the acknowledgement still held the old preset, and one at 81 ms held the
new one, equal to the live buffer (`docs/editor-hardware-test.md`, "After the save, read back too early"; specification
section 9). So the client waits `timeouts.storeSettle` (150 ms) before it reads the stored preset back, and if that
read does not show the save yet, it waits `timeouts.storeRetry` (150 ms) and reads once more. Only a second read that
still differs is a `VerifyError`, and its message says that it read twice; a successful result's `reads` says how
many stored reads it took, so an application can tell a slow store from a failed one. The save itself is never sent
again. A rename (`11 4C`) gets the same timing: one stored read 61 ms after its acknowledgement held the new name
(section 9), too little to count on after what a save showed.

A copy (`11 4B`) is different: a stored read 53 ms after its acknowledgement already held the copy, in three runs
(`docs/editor-hardware-test.md`), so `copyPreset` keeps `timeouts.copySettle` (50 ms) and reads once.

**What `setParameter` refuses, always.** There is no opt-in for either:

- **A parameter number the current effect does not have.** The pedal acknowledges such a write and puts the value
  into parameter 0 of the effect (section 8.3, seen on two delays). The client reads which effect the module has
  and sends only parameter numbers the catalogue lists for it; without a catalogue it sends no parameter at all.
- **A value outside the parameter's range** (0–10 while its Sync switch is on). The pedal clamps it at both ends
  and acknowledges it (section 8.3). The client refuses with a `RangeError` that names the range instead of
  sending a value that will not be the one applied; clamp in your application if you want that. `clamped` in
  the result stays, for a pedal whose range is narrower than your catalogue's.

A failed check rejects with `VerifyError`. The live buffer is always read between two `12 43` and accepted only
when both give the same preset (section 5).

**Following the pedal.** Edits made on the pedal arrive as events: `report` for every one, and one per kind
(`parameter`, `module`, `moduleMask`, `effect`, `chain`, `footswitch`, `presetVolume`, `tempo`, `dirty`,
`presetSelected`, `changed`, `syncChanged`). `client.shadow` holds the current preset, the live buffer with the
reports applied, the change mark, the settings and the names as last read. After a report that does not carry
the new state (`12 47`, `12 1B`, the 6-byte `12 43`, `12 42 05 30 …`) the client reads the live buffer or the
names again on its own once the pedal has been quiet for 50 ms; `follow: false` turns that off and leaves
`shadow.liveStale` set.

**What the pedal never reports** is kept as the last value this client sent, `null` while unknown:
`shadow.drums` (`editorOpen`, `playing`, `rhythm`, `volume`), `shadow.tunerOpen`, `shadow.looperOpen`,
`shadow.looper` (`lastSent`: `'record'`, `'play'`, `'stop'` or `'delete'`; `recordVolume`, `playVolume`,
`placement`) and `shadow.masterVolume` after control change 6. Changes made on the pedal itself to these are
invisible (turning the master volume by hand sends no report either, section 2); the master volume and the other
global settings can be read again with `readSettings()`. `shadow.looper.lastSent` is the last command this
client sent, not the looper's state: show it as that.

Control-change methods: `controlSelectPreset`, `controlPresetStep`, `controlBankStep`, `controlMasterVolume`,
`controlPresetVolume`, `controlModule`, `controlTempo`, `tapTempo`, `setTuner`, `setLooperScreen`,
`setDrumEditor`, `setDrumPlaying`, `setDrumRhythm`, `setDrumVolume`, `looperRecord`, `looperPlay`, `looperStop`,
`looperDelete({ confirm: true })`, `setLooperRecordVolume`, `setLooperPlayVolume`,
`setLooperPlacement(placement, { confirm: true })`. The
pedal does not acknowledge a control change; those that change the preset, a module or a preset value are
followed through its reports. Drum rhythm and volume need no open drum editor and do not start the drums.

### The catalogue

The effect and parameter catalogue is the vendor's data and is not part of this library. Give the client a
catalogue object at run time (`{ modules: [{ id, effects: [{ id, name, params: [{ id, min, max, default, sync }] }] }] }`,
the shape described in `catalog.js`). With it the client checks effect numbers, parameter numbers and parameter
ranges before sending and knows which parameter is a Sync switch. Without it, `setEffect` needs
`{ untestedOnHardware: true }`, and `setParameter` and `setSynced` are not available.

### Simulated pedal

```js
import { SimulatedPedal } from './lib/sim/pedal.js';

const pedal = new SimulatedPedal({ catalog });
const client = new SmartBoxClient({ send: (bytes) => pedal.send(bytes), catalog });
pedal.connect((bytes) => client.receive(bytes));
```

It holds 100 presets, a live buffer, the settings and the drum, tuner and looper state (`pedal.looper`: `state`
`'empty'`, `'recording'`, `'playing'` or `'stopped'`, the two volumes, the placement), and answers as the
specification describes the hardware: frame by frame, reports before the acknowledgement, `12 45 01` before the
acknowledgement of the first write to a clean preset, the `11 43` answer sequence, no echo of host writes,
`11 47` leaving unused slots, clamping at both ends, a parameter number the effect lacks landing in parameter 0,
Sync (a switch written with the state it already has is only acknowledged), tap tempo, save and rename (a save is
stored `storeDelay.save` ms after its acknowledgement, 80 by default as on the hardware, so a read 50 ms after it
gets the old preset; a rename `storeDelay.rename` ms, 0 by default; `{ storeDelay: { save: 0 } }` stores at once), copy
(the acknowledgement alone, the directory changed, the live buffer untouched), the looper and the drum machine
(nothing reported; rhythm and volume with the drum editor open or closed). `pedal.hand.*` makes edits "by hand" with the
reports the hardware sends. `pedal.faults` injects the three faults of section 4.1: `holdNextAck()`,
`dropStartOfNextLongAnswer()` and `goSilent()`, plus `delayNextAnswer(ms)` for an answer that comes late, and
`when(opcode, fault, nth)` to inject one of them ('holdAck', 'dropStart', 'delay', 'silent', 'silentAfter') at
the nth message with an opcode, for a fault in the middle of a longer run. The `assumptions` option switches the
two things a restore must not rely on (what a save and an effect select do to slots the effect does not use). `pedal.rejected`, `pedal.dangerous` and `pedal.ruleBreaks`
record what a host should never have sent.

Where the hardware's behaviour is not established, the simulated pedal assumes something and says so in a
comment marked `ASSUMPTION` in `sim/pedal.js`: an effect number it does not know is acknowledged and ignored; a
save or rename aimed at a factory preset is acknowledged and ignored (what the pedal answers to a write it
refuses is unknown, section 4); a save to another slot than the current one leaves the change mark; a value that
lands in parameter 0 because the effect lacks the parameter number is clamped like any write to parameter 0; a
Sync switch written with the state it already has sets no change mark on a clean preset; taps faster than a
tempo of 260 give nothing; a copy onto a factory preset is acknowledged and ignored, and a copy onto the current
preset leaves the live buffer as one onto any other preset does; record with a loop in the looper changes
nothing, play starts a stopped loop and does nothing on an empty looper, stop ends a recording and keeps it,
delete empties the looper from every state; a change of the placement empties it from every state and in both
directions (seen: Post to Pre with a stopped loop), and the placement it already has changes nothing. A looper control change with a value that was not sent to the
hardware is recorded in `pedal.rejected`. Do not take these as facts about the pedal. The one effect seen to take an unlisted
parameter number where it was written (section 8.3) follows no stated rule and is not modelled.

`testkit/rig.js` wires a client to a simulated pedal on a fake clock, so tests with one-second time limits run
in no time.

## Verified and untested

Verified on the pedal (firmware V1.0.5, USB, macOS), and what this library sends without an opt-in:

| What | Specification |
|---|---|
| Framing, CRC, multi-part answers | section 3 |
| The reads `12 43`, `12 10`, `12 40`, `12 41`, `12 4F`, `12 20`, `12 24` and their layouts | sections 5, 8.5–8.7 |
| The live writes `11 43`, `11 49` (also module 9), `11 47`, `11 48`, `11 44`, `11 42`, `11 4D` | section 7 |
| All effects and parameters of the catalogue, within the catalogue's ranges; Sync for all 60 synced parameters | section 8.3 |
| `11 11` for twelve tags, over the full range of each (both ends written and read back); `11 16`, `11 17` | sections 7, 8.5, gap 8 |
| `11 4A` and `11 4C` on the current preset | section 9 |
| `11 4B`: a factory preset copied onto user preset 50, which was not the current preset | section 9 |
| The pedal's reports and the acknowledgement | section 6 |
| Control changes 1, 6, 7, 22–25, 43–51, 58, 59, 68+69, 70, 92–95 on channel 1; 94 and 95 with the drum editor open and closed | section 2 |
| The looper's control changes 60 (127), 62 (127, 0), 64 (127), 65 and 66 (0–100), 67 (127, 0) on channel 1 | section 2 |
| Writes from a browser (Chrome, through `connectWebMidi` and the guarded client): `11 42`, `11 43`, `11 47`, `11 48`, `11 49`, `11 4A`, `11 4C`, and control changes 58, 59, 92, 93 | section 14 |
| Late and lost answers and the client rules | section 4.1 |

Untested on hardware. Each needs `{ untestedOnHardware: true }`, and none reaches past the allow-list:

| What | Why it is untested | Specification |
|---|---|---|
| `savePreset` / `renamePreset` for a preset that is not the current one | only the current preset was saved and renamed | section 9 |
| `setFootswitchTarget` / `setExpressionTarget` while the EXP/FS jack type does not match | each was written with the jack type set to match | section 7 |
| `setEffect` with a number that is not in the catalogue for that module | only the catalogue's numbers were selected; what the pedal answers to a number it does not know, and what it does with it, is unknown | sections 4, 8.3 |
| `setEffect` without a catalogue | the library cannot tell whether the number is one that was verified | section 8.3 |
| `wrapForBluetooth` (the `80 80` header) | from a public source; nothing was sent over Bluetooth | section 2 |

Tested on hardware and refused by the client, with no opt-in, because the pedal does something other than what
was asked (section 8.3): `setParameter` for a parameter number the current effect does not have (it overwrites
parameter 0), `setParameter` with a value outside the range (it is clamped), and so `setParameter` without a
catalogue.

Verified more narrowly than the library allows, without an opt-in. Know this before you rely on it:

- **Global settings**: the full ranges in `constants.js` (`SETTINGS[n].write`) are verified at both ends:
  brightness 0 and 10, master volume 0 and 100, input, USB record, monitor and Bluetooth record level −20 and 20
  (one signed byte), each stored as written; the on/off settings and the jack type have no further values
  (section 8.5, gap 8). What the pedal does with a value outside a range is unknown; the guard refuses it. The
  meaning of most tags is from public sources.
- **Chain orders**: the 720 orders the public editor offers pass the guard; two of them were sent (section 8.4).
- **Copy** (`11 4B`) was sent twice, each time from a factory preset onto user preset 50 while another preset
  was current (section 9). A user preset as source, and the current preset as destination, pass without an
  opt-in and were not tried; for the second the client reads the live buffer instead of assuming (see above).
  What the pedal answers to a factory preset as destination is unknown; the guard refuses it.
- **The looper** (control changes 60–67) was verified with the looper screen open, in one sequence: the two
  volumes, the placement, record on an empty looper, play while recording, stop, delete with the loop stopped
  (section 2). For record and delete only the value 127 was sent, so the guard allows no other. Changing the
  placement empties the looper (a stopped loop was gone after Post was changed to Pre; the volumes left it
  alone), so the placement needs `confirm` like delete. What record does
  with a loop in the looper, what play does on an empty one, what delete does while a loop plays, and whether
  any of them acts from the main screen is not established. Nothing reports the looper's state.
- **Note divisions** `NOTE_DIVISIONS` were read on a delay; whether modulation rates show the same names is
  unknown (gap 3).
- **Target names** `FOOTSWITCH_TARGETS` and `EXPRESSION_TARGETS` are the public editor's, not compared with the
  pedal's menu (gap 2).
- **Parsed but never seen on this pedal**: `12 1B` domains 3 and 4, a pushed `12 41`, acknowledgement statuses
  other than 0 and the stray 1.
- **Browsers**: receiving the pedal's frames through WebMIDI is verified in Chrome on a Mac. Sending from a
  browser is verified for the four reads `12 43`, `12 10`, `12 40` and `12 41`: from Chrome 158, through
  `connectWebMidi` and the guarded client, 80 of 80 were answered, every `midimessage` event was exactly one
  frame, and the timings were those of the native sender (section 2). Writes from a browser are verified for
  the opcodes in the table above, each acknowledged and read back, in the first run of the web editor on the
  pedal on 11 December 2026 (section 14). The other writes (`11 44`, `11 4D`, `11 4B`, the global settings, the
  remaining control changes) have reached the pedal from a native program only.
- **A MIDI port is shared.** Another program that talks to the pedal at the same time has its answers and
  acknowledgements delivered to this client too (section 2). The client ignores answers it did not ask for, but
  it cannot tell another program's `14 08 00` from its own: do not run two editors at once.
- **Other MIDI channels, other firmware versions, Windows, Linux and Android** have not been tried (gap 1). The
  time limits are those that worked from a Mac.

Not implemented, on purpose: `12 30`, preset import and `.prst` files, IR and Clone uploads, renames and
clears, the battery reads `12 3A`/`12 3B`, control changes 29, 71 and 72 (no source gives their values) and 61
and 63 (in no source).

## Using it from a web page

WebMIDI needs a secure context (HTTPS or `localhost`) and the user's permission for System Exclusive; Chrome and
Edge have it, Firefox asks the user to allow it per site, Safari does not.

```html
<button id="connect">Connect</button>
<script type="module">
  import { connectWebMidi } from './lib/webmidi.js';

  document.querySelector('#connect').addEventListener('click', async () => {
    // Call this from a user gesture: the browser asks for permission here.
    const { client, close } = await connectWebMidi({ client: { catalog: await loadMyCatalog() } });

    client.on('stopped', ({ reason }) => showError(`The pedal does not answer (${reason}). Unplug it, plug it in again, reload.`));
    client.on('report', (report) => console.log('changed on the pedal', report));
    client.on('shadow', (shadow) => render(shadow));

    const { index, live, settings, names } = await client.readAll();

    await client.setModule(7, false);                        // DLY off, read back
    const { applied } = await client.setParameter(7, 0, 35); // read back; refused if outside the catalogue
    await client.setSynced(7, 1, { sync: true, value: 7 });  // delay time to 1/8

    if (confirm(`Overwrite ${names[index]} with the current sound?`)) {
      await client.savePreset(index, 'My sound', { confirm: true });
    }
  });
</script>
```

`connectWebMidi` asks for access with `{ sysex: true }`, finds the one input and the one output whose name
contains "Smart Box" (pass `name` to change that), and listens for 1.5 s before handing the client over. It
does nothing else: to use another transport, give `SmartBoxClient` your own `send` and call `receive`.

For a slider that is being dragged, send `setParameter(..., { readBack: false })` while it moves and one write
with the read-back when it is released; the client queues the calls, so skip intermediate values instead of
queuing hundreds of them.

When the client has stopped, do not call `resume()` in a loop. The one observed silence ended only after no
program had had the MIDI port open for several seconds (section 4.1): close the ports, wait, open them again,
then `resume()` or make a new client.
