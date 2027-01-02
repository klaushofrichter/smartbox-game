# Smart Box

Control a SONICAKE Smart Box (QME-20) guitar multi-effects pedal that is connected to the table by USB. The table
only controls the pedal: your guitar plays through the pedal as always.

## In short

- One player, with the Smart Box connected to the table by USB.
- The **board** shapes the sound: modules, effects, values, the chain, presets.
- **Save configuration…** puts a sound on a phone **quick slot**.
- The **phone** steps through presets, recalls quick slots, runs drums, tuner and looper.
- Leave the game through the player tab at the top of your phone.

![The board with the signal chain, faders and presets; the phone with quick slots, drums and looper](assets/img/layout.svg)

## Connecting the pedal

Connect the Smart Box to the table's computer with a USB cable and switch it on. The board connects to it by itself
once the browser allows MIDI devices for it; the first time, tap **Connect pedal** and allow **MIDI devices** when
the browser asks. Only one program should use the pedal at a time: close the Smart Box Editor on that computer.

Without a pedal the board says how to connect it, and connects by itself when the pedal is plugged in (also when it
was unplugged during the game, after a few seconds' rest). The game needs the pedal's firmware **V1.0.5**; with
another firmware the board says so and writes nothing to the pedal. If the pedal stops answering, the board stops
sending and says so: tap **Connect pedal**; if that does not help, switch the pedal off and on.

## The board

- **Connected** (top left): tap it to disconnect the pedal, after asking, so the Smart Box Editor can use it.
  **Connect pedal** connects again; until then the board does not connect by itself.
- **The preset's name** at the top (on the board and the phone): tap it to see what the preset plays, module by
  module: on or off, the effect and its values, the volume and the tempo. **Reset** goes back to the saved preset.
- **The signal chain** across the top shows the nine modules in the order the signal passes them. **On/Off**
  switches a module; tap its name to edit it below. **Preset** at the end holds the preset's volume and tempo, with
  **Tap tempo**.
- **The editor** shows the module's effect (tap it to choose another) and a fader for each value: drag anywhere on a
  fader, or use **−** and **+**. On/off values are switches. A time or rate with its **Sync** switch on is a note
  value (1/4, 1/8D, …). **Chain ◀ ▶** moves the module one place in the chain; DRV, AMP, IR and EQ move as one
  block. The AMP plays **Amp models** or a **Clone**.
- **Presets** shows ten presets at a time: **◀ ▶** steps by ten, tap the range (P01–P10) to see all 100: user
  presets P01–P50 and factory presets F01–F50. **Reload saved** (after asking) drops the unsaved changes.
- Changes are live on the pedal and are lost when it switches presets, as on the pedal itself. **Save preset…**
  (top right) stores the current sound in its user preset, under its name; it asks first. Factory presets cannot be
  saved.
- With **Confirm when changing presets after edits** on (the board's settings, off by default), switching with
  unsaved changes asks first, on the board or the phone where you switched: **Save and switch**, **Discard and
  switch** or **Cancel**. The other screen waits for the answer; if the
  phone goes away with its question open, the board asks it. The pedal's own footswitches never ask.
- **Configurations** lists your saved configurations: tap a name to see what it sets; **Load** sets it on the pedal
  now, as unsaved changes. **Save all to file…** and **Load all from file…** save and bring back every
  configuration (both ask first). **✕** deletes one, after asking.

## Configurations and quick slots

A configuration is a set of modules exactly as they are now (on or off, the effect, its values), saved from the
board with **Save configuration…**. Choose the modules it sets, whether it first selects the current preset, and
where it goes:

- a **quick slot** (1 to 8) on your phone's **Preset** tab: tap the slot while you play;
- **when the preset is chosen on the pedal** (its footswitches or knob): the configuration is applied right after.

The table keeps the configurations between games, for everyone who plays here. Rename or remove them on the phone's
**Pedal** tab, or hold a quick slot. The table's people can export, import or delete them all under
**Advanced › Game data** on the board.

## The phone

The card at the top shows the preset that plays (* for unsaved changes), its volume and tempo. Tap it to see what the
preset plays, module by module.

- **Preset**: **◀ ▶** step through the presets, the eight **quick slots** load your configurations, and
  **Rename preset…** gives the playing user preset a new name (up to 10 characters): the board asks before it is
  written to the pedal.
- **Rhythm**: the pedal's drum machine and the table click, below.
- **Pedal**: the **tuner** and the **looper** (open and close their screens; record, play, stop; **Delete the
  loop…** asks first; record and play volume; **Pre** or **Post**, which empties the looper and asks first), your
  configurations, and the pedal's connection.

The pedal does not report its drums, tuner or looper, so the phone shows what the table last sent; what is done on
the pedal itself does not show.

## Rhythm

The **pedal drum machine**: **Start drums** and **Stop drums**, **Open drum screen**, the ten **metronome types**
(1/4 to 9/8), the drum volume, and the tempo: the preset's tempo, which the drums play at (**−**, **+**, **Tap
tempo**). A new tempo is an unsaved change of the preset. With the pedal's drum screen open, its display may show a
new type or volume only after you press DRUM on the pedal.

The **table click** is a click track from the table's speakers: **Start** and **Stop**, **−** and **+**, **Tap** a
few times for a tempo, **Follow pedal tempo** to use the preset's tempo, and the beats per bar (the first is
accented). The board's **Click volume** setting sets its loudness.

## Good to know

- The game never sends a factory reset or a firmware update to the pedal, and it writes to the pedal's memory only
  after asking: **Save preset…** and renaming a preset.
- A remote player's board shows what happens but cannot control the pedal; it stays at the table.
- A companion web app, the [Smart Box Editor](https://klaushofrichter.github.io/smartbox-editor/), edits presets,
  settings and backups from a browser on a computer the pedal is connected to. Only one program should use the pedal
  at a time: disconnect it on the board first (tap **Connected**).
