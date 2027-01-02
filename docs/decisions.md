# Decision log: Smart Box for Game Table

Decisions for the Game Table game in this repository (`games/smartbox`), newest last. Platform decisions live in
games-service `docs/decisions.md`; the pedal's protocol is researched in the Smart Box research repository (private)
and published as a library in the Smart Box Editor (`klaushofrichter/smartbox-editor`, SB-nnn there). Many choices
here translate those of the GE150 Pro game (`klaushofrichter/ge150pro-game`, its E-nnn are named "GE150 E-nnn").
"Klaus" marks product decisions; "Claude" marks implementation choices, which Klaus can overrule.

Format: **E-nnn · date · decided by** — decision. *Why:* reason.

Records are history: an older record is not edited when a newer one changes it.

- **E-001 · 2026-12-11 · Klaus** — "I would like to start the game development for the smartbox. It should be similar
  to the GE150Pro game. Align the repository structure etc." A SONICAKE Smart Box (QME-20) connected to the table by
  USB becomes a game for Game Table, in this public repository's `games/smartbox` (id `smartbox`, name "Smart Box"):
  one player at the table on South, no AI players, no remote player, as GE150 E-001. The game controls the pedal
  only; no guitar audio goes through the table. The board shapes the sound and keeps configurations; the phone is
  the remote while playing, with its own tabs. The repository mirrors ge150pro-game file for file where the pedal
  allows (`games/`, `src/smartbox/` for the library, `scripts/`, `scripts/e2e/`, `tests/`, `.github/`, `docs/`,
  `games-service.ref`, Node 26). *Why:* the same game for the other pedal, maintained the same way.
- **E-002 · 2026-12-11 · Claude** — The pedal is driven over **WebMIDI with System Exclusive** by `board.js`, and only
  on the table's own board for the player sitting at it (`info.controlSeats`), as GE150 E-002 does with WebHID. A
  remote board shows the state and a note. The connection is the Smart Box Editor's (SB-015, "handled like we do for
  the GE150pro"): (1) when the browser already allows MIDI with System Exclusive for the board
  (`navigator.permissions.query({ name: "midi", sysex: true })` says *granted*), the board asks for MIDI access
  without a prompt and connects if the pedal's ports are there; otherwise it shows **Connect pedal**, and the tap is
  where the browser asks; (2) once MIDI is allowed the board watches the ports and connects by itself when the pedal
  is plugged in, **once per plugging-in**, and not before the ports have rested six seconds since the board last let
  go of them (SB-025); (3) unplugged: the board lets go and says so; (4) **nothing is repeated**: a connection that
  ends drops its client, so nothing that was waiting is sent on a later one, and a new connection starts with the
  four reads only (current preset, live sound, settings, names; SB-005); (5) a pedal that stops answering: the
  library's client stops sending, the board says so and lets go, and connects again only on a touch (SB-007);
  (6) tapping **Connected** disconnects after asking, and the board does not connect by itself until **Connect
  pedal** (GE150 E-025). *Why:* the pedal is on the table PC's USB; WebMIDI works in the kiosk's page at 127.0.0.1;
  the editor's rules are what was tried on the pedal.
- **E-003 · 2026-12-11 · Claude** — The rules keep what the table shares, as GE150 E-003: the pedal's state as the
  board reports it (connection, firmware, current preset, the 100 names, the chain's order, the ten modules with
  switch, effect and eight values, Clone, preset volume and tempo, unsaved changes), what the board last sent for
  what the pedal never reports (drums, tuner, looper), the configurations, the click track, and a numbered command
  queue. The phone's intents (`select`, `apply`, `control`, `rename`, and a save in "Save and switch") append
  commands; the board carries each out once through the library and acknowledges with `done`; commands still
  unacknowledged when a board starts are carried out then. Reports to the rules are merged for 150 ms. *Why:* the
  rules stay pure and replayable while the board talks to the hardware.
- **E-004 · 2026-12-11 · Claude** — The protocol library is the one the Smart Box Editor ships
  (`src/lib/protocol/`, itself synced unchanged from the research repository) and the public effect catalogue
  (`src/lib/catalog/public-catalog.json`: 10 modules, 159 effects, 637 parameters), **copied unchanged** into
  `src/smartbox/protocol/` and `src/smartbox/catalog/` by `node scripts/sync-protocol.mjs <smartbox-editor
  checkout>`, which records the editor's commit, the commits the editor recorded for both, and a hash of every file in
  `src/smartbox/synced.json`; `npm test` fails when a copy differs (`tests/synced.test.ts`) and runs the library's own
  tests (`node --test`). What the game adds is `src/smartbox/game.ts` (catalogue lookups, how a value is shown, the
  chain's moves, putting a configuration on the pedal). esbuild bundles both into `games/smartbox/assets/smartbox.js`
  (the one module board and phone import; whitespace removed: 167 KB instead of 350 KB, mostly the catalogue);
  `tests/assets.test.ts` fails while the committed bundle is out of date. SonicMaster's MIT notice for the catalogue
  is in `THIRD-PARTY-NOTICES.md`. *Why:* one library for the editor and the game, fixed in one place; games ship
  plain browser modules.
- **E-005 · 2026-12-11 · Claude** — Safety, as the editor's SB-005 and GE150 E-009: everything reaches the pedal
  through the library's guarded client, so the never-send list (factory reset `11 3F`, the firmware family `11 6x`,
  count `FF`, `12 30`) and the allow-list hold for every byte; the game builds no bytes. Persistent writes pass the
  library's `confirm` only after a yes on the board: **Save preset…** (`11 4A`) and a rename (`11 4C`), each only for
  the user preset that plays (the case verified on the pedal). Deleting the loop is confirmed on the phone. Nothing
  passes `untestedOnHardware`. **Not in this version:** copying presets, restoring backups, importing presets, IR and
  Clone uploads, global settings (master volume, levels, the EXP/FS jack and its targets), footswitch assignment,
  switching the footswitches between preset and stomp mode. `tests/safety.test.ts` checks the source and the bundle.
  *Why:* the pedal holds the player's own presets; these writes are in the editor, which asks with more room.
- **E-006 · 2026-12-11 · Klaus (what), Claude (how)** — **Save preset…** on the board asks first and stores the sound
  in the user preset that plays, under its own name (a name the pedal would not take back is replaced by its label);
  factory presets (F01–F50) cannot be saved. **Rename preset…** on the phone's Preset tab: the name is typed on the
  phone (the table has no keyboard for games), checked as the pedal takes it (1–10 printable characters without
  `" $ ? ^ \` |`), queued as a command, and **the board asks before it writes it**; a rename for a preset that no
  longer plays is dropped with a notice. *Why:* persistent writes ask on the board, where the pedal is.
- **E-007 · 2026-12-11 · Klaus (what), Claude (how)** — Configurations, as GE150 E-004: a named set of modules exactly
  as they are (switch, effect, eight values; the AMP with its side, amp models or Clone, and the Clone's effect),
  optionally with a preset to select first, saved from the board (**Save configuration…**; the modules changed on
  the board since the preset was selected are offered first, else those that are on). It goes on one of eight quick
  slots on the phone and/or is applied when the pedal itself selects the trigger preset: the pedal reports its own
  selections (footswitch, knob) and never the host's, so no filter is needed. Each quick slot and trigger belongs to
  one configuration; the newest takes it. Putting one on the pedal (`applyModules`): the AMP's side first, then per
  module its effect, its Sync switches (they set the range of the time or rate they govern), the values that differ
  and its switch, each through the library's checks, then one read of the live sound. Values are kept rounded to
  four decimals (the pedal's float32 noise would make 32 configurations too large for the table's 48 KB entry).
  *Why:* the pedal's footswitches have fixed functions; this adds to them without changing the pedal.
- **E-008 · 2026-12-11 · Klaus** — Rhythm on the phone. Unlike the GE150 (GE150 E-005), the Smart Box's drum
  machine takes MIDI: the phone opens and closes the drum screen (control change 92), starts and stops the drums
  (93), chooses one of **exactly the ten metronome types** verified on the pedal (94, values 0–9; the pedal's other
  rhythms are not offered, SB-035) and the drum volume (95), and sets the tempo, which is the preset's (`11 42`, an
  unsaved change like any other; Tap tempo is tapped on the phone and sent as a tempo, since the network's delay
  would blur taps forwarded one by one). The pedal reports none of the drums' state: the phone shows **what the
  table last sent**, and volumes are fixed steps (0, 20 … 100), never a step from a value nobody knows (SB-035). The
  **table click** stays as GE150 E-005, following the preset's tempo. *Why:* control the drums while playing,
  honestly labelled.
- **E-009 · 2026-12-11 · Klaus** — The phone's **Pedal** tab adds what the Smart Box takes by control change: the
  tuner (58) and the looper screen (59), open and close; the looper's record (60), play and stop (62), **Delete the
  loop…** (64, asks first: the loop cannot be brought back), record and play volume (65, 66) and **Pre/Post** (67),
  which asks first because changing it empties the looper. All shown as last sent: the pedal reports none of them,
  and its looper footswitch is not seen. The rules accept a delete or a Pre/Post change only with the phone's yes
  (`confirmed`). The configurations (Rename, ✕ after asking) and the connection are on this tab too; the game is left
  through the platform's player tab (GE150 E-020). *Why:* hands-free control of what the pedal offers over MIDI.
- **E-010 · 2026-12-11 · Claude** — The checks, as GE150 E-012, are the gate for releasing without a person at the
  pedal: (1) the rules on games-service's runtime, with seeded random sessions of valid and broken intents that keep
  the limits and replay exactly (`tests/smartbox.test.ts`, `tests/robustness.test.ts`); (2) the library through the
  game's fake WebMIDI against the library's own `SimulatedPedal` with the real catalogue, in Node: connecting,
  every write the board and phone use, a configuration put back on another preset, the pedal's own selection, and
  that nothing outside the allow-list or on the never-send list reached the pedal and no client rule was broken
  (`tests/pedal.test.ts`); (3) the UIs send only intents and controls the rules know; (4) the bundle as a table
  installs it, the committed assets current, the copies equal to the editor's; (5) three browser checks on a real
  Table Host in Google Chrome with that simulated pedal injected as WebMIDI (`scripts/e2e/fake_midi.mjs`, bundled
  by `build_fake.mjs`): the first session, the flows beyond it, and the pedal's states. *Why:* CI has no pedal;
  the simulation runs the real WebMIDI code path with the library's model of the hardware.
- **E-011 · 2026-12-11 · Claude** — Supported firmware: **V1.0.5**, the version the protocol and the editor were
  verified on. Unlike the GE150 (GE150 E-013), the Smart Box reports its firmware in the settings read, so the
  board reads it when it connects and, for any other version, lets go of the pedal without writing anything and says
  which version it found. The lobby tile, the board's notice and settings and the phone's Pedal tab name the
  requirement (GE150 E-015). *Why:* the library's parsers are strict, and a firmware with another protocol could
  misread what the game sends; a newer firmware is added to `SUPPORTED_FIRMWARE` once it is tried.
- **E-012 · 2026-12-11 · Claude** — The configurations are the table's (GE150 E-017, games-service D-302): one entry of
  its game data (`configs`), brought to the game once by the board that drives the pedal and written back whenever
  the list changes; a read the table cannot answer is asked again, never taken for an empty list (GE150 E-018). They
  stay when the seat changes hands. A table without game data keeps them for the game only; there is no phone copy
  to move (this game never kept one). Save all to file… / Load all from file… as GE150 E-023
  (`format: "smartbox-configurations"`). *Why:* the configurations belong to the pedal at that table.
- **E-013 · 2026-12-11 · Claude** — The board's layout follows the GE150's (GE150 E-011, E-019, E-022, E-024, E-029,
  E-030): the bar (connection, the preset's label and name, Save preset…), the signal chain on the board games' rim,
  the editor with large faders, the side panel with Presets and Configurations. For the Smart Box: the chain shows
  the nine modules **in the pedal's order**, and a tenth **Preset** tile holds the preset's volume and tempo (with
  Tap tempo, control change 70); **Chain ◀ ▶** moves the open module one place (`11 44`), DRV-AMP-IR-EQ as one block,
  only to orders the library accepts; the AMP has **Amp models | Clone**; values are faders with the catalogue's
  ranges and steps, on/off values are switches, and a time or rate whose **Sync** switch is on shows note values
  (1/4, 1/8D, …), switched with the library's `setSynced`. Presets come ten at a time (the pedal's bank step), the
  range's name opens all 100 (user P01–P50, factory F01–F50); **Reload saved** and the preset window's **Reset**
  select the playing preset again. A value follows a finger: the latest is sent without a read-back as soon as the
  one before is acknowledged, values in between are skipped, and the live sound is read once the finger lifts
  (the library's advice for sliders). *Why:* the same game, with the Smart Box's own controls.
- **E-014 · 2026-12-11 · Claude** — GE150 features left out or changed, and why: **EXP toggles and the volume-mode
  badge** (GE150 E-027, E-028): the Smart Box's expression target is a global setting (`11 17`), not part of a preset,
  and settings writes are not in this version; **phone favorites** (GE150 E-031): the Preset tab holds the quick slots
  as asked, favorites can follow; **unsaved values marked against the stored preset** (GE150 E-030's preset window):
  it needs a read of the stored preset (`12 4F`) and a comparison per module, not in this version, the window shows
  the live sound with Reset; **fullscreen after the device chooser** (GE150 E-026): WebMIDI has no chooser; **the
  firmware check by answers** (GE150 E-013): the version is read instead (E-011); **the pedal's drum machine shown
  read-only** (GE150 E-005): here it is controlled (E-008); **"Requires" udev rule**: not needed for MIDI on Debian,
  whose sound devices are given to the logged-in user (to be confirmed at the table, E-015).
- **E-015 · 2026-12-11 · Claude** — **WebMIDI in the table's board needs no games-service change.** The kiosk opens
  `http://127.0.0.1:<port>/board/` itself (games-service `deploy/table-pc/kiosk.sh`), a secure context, and the board
  imports the game's `board.js` into that top-level page (`apps/table-host/public/board/board.js`, a dynamic
  `import()`, no frame). The permissions policy's `midi` feature defaults to `'self'`, so the same-origin frame of
  `apps/table-host/public/board/play.html` (`allow="autoplay; fullscreen"`) does not block it either. What a table
  needs: Chrome asks for "MIDI devices" with System Exclusive once per browser session (the kiosk runs incognito), on
  the first **Connect pedal**; the board says clearly when MIDI is refused or missing. Whether the kiosk shows that
  prompt, and whether a Chrome policy can allow it ahead, is to be tried on a table. *Why:* the game should work on
  the tables as they are.
- **E-016 · 2026-12-11 · Klaus** — This public repository holds what the game needs at run time and its tests, as
  GE150 E-016: `docs/protocol.md` describes the protocol as the game uses it, pointing to the editor's library and
  the private specification; no research notes, evidence, recordings or vendor data beyond the public catalogue.
- **E-017 · 2026-12-11 · Claude** — CI and releases as ge150pro-game's, copied and adapted: `checks.yml` with `test`,
  `e2e` (Google Chrome, the apt retry of GE150 E-039 and E-041) and `codeql` (with `codeql-accepted.tsv` and the
  gate), job and step time limits (GE150 E-035), the already-tested gate for release PRs (GE150 E-038),
  `release.yml` with release notes in Tasker's style (GE150 E-042), games-service pinned to its production release
  v2026.12.08.1 with a daily pin workflow (GE150 E-043), Dependabot weekly on Monday 06:00 America/Chicago (npm with
  production and development groups, pip, GitHub Actions; labels `dependencies`, `ci`). The browser checks take their Table Host
  ports from `E2E_PORT` (default 8187) so they can run beside the GE150's. *Why:* the same release process for both
  pedal games.
- **E-018 · 2026-12-12 · Claude** — The protocol library synced from the Smart Box Editor (its SB-043, library
  commit 41666b7). **A save is read back after 150 ms, and once more if needed.** Found on the pedal on
  11 December 2026 (restore run 2 of the editor's hardware session, research repository
  `docs/editor-hardware-test.md`, "After the save, read back too early"): the pedal acknowledged a save (`11 4A`)
  before it stored it; a stored read of P50 answered 53 ms after the acknowledgement still held the old preset, one
  at 81 ms held the new one, equal to the live buffer. The library's check after a save, 50 ms after the
  acknowledgement, therefore failed although the save had worked. Save preset… and a rename (`11 4C`, treated like a
  save) now wait 150 ms, read, and read once more 150 ms later if the save does not show yet; only a second read
  that differs is an error. A copy is not used by the game. The library's simulated pedal, which the tests and the
  browser checks use, stores a save 80 ms after the acknowledgement. The same sync brings three fixes from a code
  review of the library (a late acknowledgement no longer completes the next write; the `12 43` check after a
  missing acknowledgement is asked once more before the client stops; a broken frame from other traffic no longer
  makes the game's own late answer look like another program), and an earlier library change: changing the
  looper's Pre/Post takes the library's `confirm`, as it empties the looper. The phone already asks first and the
  rules accept only a confirmed change (E-009), so the board now passes `confirm` for it, and `tests/safety.test.ts`
  lists it. *Why:* a save that worked must not be reported as failed, and one that did not must still be.
- **E-019 · 2026-12-12 · Klaus** — Asked whether the phone's yes alone is enough for "Save and switch" answered on the
  phone (the board then stores the preset with the library's `confirm`), or whether the board must ask too: "Ok for
  the board. This is a one player game". **The phone's yes in its own "Save and switch" question is the yes for that
  save; the board does not ask again**: one player holds both. As before, the save is only for the user preset that
  plays and only for the one the question was about: the rules refuse an answer about a preset that no longer plays,
  and the board stores nothing (and says so) if the pedal plays another one when the save comes to run. The board's
  own "Save and switch" keeps the preset it asked about the same way. This changes E-005's "only after a yes on
  the board" for that one question. *Why:* one player at the table answers both
  screens; asking twice adds nothing.

- **E-020 · 2026-12-28 · Klaus** — **The game brings its own poster for the table's new lobby** (games-service D-509): a wide picture for the lobby facing north or south, a square one for east or west, a small one for its card, and a line, in the manifest's `poster`. Klaus: "we want the games to provide their own artwork as part of the manifest". Made with Higgsfield from a description of the game's own world; in `assets/lobby/`. A table without the new lobby ignores them.
- **E-021 · 2027-01-01 · Claude** — **Fixes from a code review of the whole repository**, many of them the GE150 Pro
  game's (its E-045). The pedal receives no new message; some are left out, corrected or sent a little later.
  (1) **Save preset…** stores only the preset its window asked about: a footswitch pressed while the window was open
  had the save go to another slot. (2) **Save and switch** from the phone does not switch when the save did not work;
  the changes were lost. (3) **On a board turned to the north** a fader moved against the finger. (4) Two presets in a
  row by footswitch no longer put the first one's configuration on the second. (5) What waits when a connection ends
  is dropped (as E-002 says), not sent on the next one; a board whose game ended while the browser asked for MIDI
  leaves the ports alone. (6) A remote player's own board never connects to a pedal on that computer, and the table's
  board keeps the configurations they change. (7) **Save configuration…** keeps the preset and the sound its window
  was opened for. (8) Quick taps on the phone's ▶ and on the tempo's + count on from each other: what was asked for
  shows at once (also for a quick slot on another preset), and the board does not report the value from before.
  (9) A change the table did not take while it was not reachable, and finished commands, are told with the next
  update. (10) A knob turned on the pedal while it saves keeps the unsaved mark. (11) The phone shows the firmware (it
  was reported too early and dropped) and the board's whole sentence (cut at 160 characters before, 300 now).
  (12) The faders come back when the seat returns to a player at the table. (13) A rename asked on the phone in the
  moment the board was about to ask its own question is no longer lost. (14) After a pause of the page the table click
  does not play all missed beats at once. (15) `games-service-pin.sh` and `games-service.sh` as in the GE150 Pro's
  repository. *Checks:* `scripts/e2e/smartbox_board.py`, the board alone with the simulated pedal and a stand-in for
  the table, `tests/smartbox.test.ts`, `tests/pedal.test.ts`.
- **E-022 · 2027-01-01 · Klaus** — **Simplified after the review.** Klaus: "Do a full repository /code-review and /simplify on the games-service and all games repositories". The game plays as before, and the pedal receives the same messages. What the rules, the board and the phone each had for themselves about presets (labels, the names the pedal takes, the fixed volumes, the question before a switch) is in `assets/presets.js`; `tests/smartbox.test.ts` holds it equal to the library's. Stand-ins for fields that are always there are gone, and the browser checks start the game in one way.

- **E-023 · 2027-01-02 · Klaus** — **The board asks in the place of a phone that is gone.** With unsaved changes the phone
  asks "save first?" before it switches, and the board waits for its answer. When that phone went away with the question
  open (an empty battery), the board could not switch presets any more. Asked whether the board should take the question
  over, Klaus: "Ok". After four seconds without the phone the board shows the same question; nothing is saved, lost or
  switched before the answer, and the phone closes its own question when it is back. The same in GE150 E-047.
  *Implementation (Claude):* the phone says what its question is about (`wants`: a preset or a configuration), and the
  board's `confirm` may take over (`takeOver`) only from the phone. The pedal gets nothing new. Tests:
  `tests/`, `scripts/e2e/smartbox.py` (a phone that loses its connection), `scripts/e2e/smartbox_board.py`.
