# Smart Box for Game Table

[![PR checks](https://github.com/klaushofrichter/smartbox-game/actions/workflows/checks.yml/badge.svg)](https://github.com/klaushofrichter/smartbox-game/actions/workflows/checks.yml)
[![Dependabot](https://img.shields.io/badge/dependabot-enabled-025E8C?logo=dependabot&logoColor=white)](https://github.com/klaushofrichter/smartbox-game/security/dependabot)

<!-- No release badge: tables run whatever the production branch holds; the GitHub releases record what went there,
     and the game's calendar version is in games/smartbox/manifest.json. -->

**New to Game Table?** The website shows what it is: [games.skylar.technology](https://games.skylar.technology).
Questions and answers about getting started, building and changing games, and playing them:
[games.skylar.technology/faq](https://games.skylar.technology/faq).

Remote control for a **SONICAKE Smart Box (QME-20)** guitar multi-effects pedal as a game for
[Game Table](https://github.com/klaushofrichter/games-service): the pedal is connected to the table's computer by USB,
the board (the table's touchscreen) shapes its sound, and the player's phone recalls sounds and runs the pedal's
drums, tuner and looper while they play. The table only controls the pedal; the guitar plays through the pedal as
always. It is the Smart Box's sibling of the [GE150 Pro game](https://github.com/klaushofrichter/ge150pro-game).

> Unofficial project, not affiliated with or endorsed by SONICAKE. "SONICAKE" and "Smart Box" are trademarks of their
> owners. Effect and parameter names are used only to describe what the game works with.

![The board: the signal chain across the top with the preset's volume and tempo, the DLY module's faders with Sync on, and presets P01–P10](docs/media/board.png)

<img src="docs/media/phone-preset.png" width="240" align="right" alt="The phone's Preset tab: the current preset, ◀ ▶ and eight quick slots">

- **One player, at the table.** Choose **Smart Box** in the lobby, join with the QR code, mark ready, start.
- **The board** connects to the pedal (or tap **Connect pedal** and allow MIDI devices), reads its 100 presets and
  shows the signal chain in the pedal's order: switch modules, choose effects from a grid, move each value on a large
  fader (Sync switches turn times and rates into note values), move a module along the chain (DRV, AMP, IR and EQ as
  one block), choose amp models or Clone, set the preset's volume and tempo, select presets ten at a time or from
  all 100, and **Save preset…** the sound to its user preset (it asks first).
- **Configurations**: **Save configuration…** keeps chosen modules exactly as they are, for a **quick slot** on the
  phone (1–8) or to apply when the pedal's footswitch or knob selects that preset. The table keeps them between
  games (its game data).
- **The phone** has its own tabs: **Preset** (◀ ▶, the quick slots, **Rename preset…**, which the board asks about
  before writing), **Rhythm** (the pedal's drum machine: start, stop, drum screen, the ten metronome types, volume,
  the preset's tempo; and a **table click** with tap tempo that can follow the pedal) and **Pedal** (tuner, looper
  with record, play, stop, delete and Pre/Post, the configurations, the connection). The game is left through the
  platform's player tab.
- **Shown as last sent:** the pedal reports nothing about its drums, tuner and looper, so the phone shows what the
  table last sent.

<img src="docs/media/phone-rhythm.png" width="240" alt="The phone's Rhythm tab: the pedal's drum machine and the table click">
<img src="docs/media/phone-pedal.png" width="240" alt="The phone's Pedal tab: tuner, looper, configurations and connection">

Rules for players: [`games/smartbox/how-to-play.md`](games/smartbox/how-to-play.md). Decisions:
[`docs/decisions.md`](docs/decisions.md).

**Editing and managing presets** away from the table: the web app
[**Smart Box Editor**](https://klaushofrichter.github.io/smartbox-editor/)
([klaushofrichter/smartbox-editor](https://github.com/klaushofrichter/smartbox-editor)) edits presets, settings and
backups in the browser, with the pedal connected to that computer by USB. The game uses its protocol library.

**Not yet** (E-005, E-014): copying presets, restoring backups, importing presets, global settings (master volume,
levels, the EXP/FS jack and its targets), footswitch assignment, the expression pedal's target, phone favorites.

## Table setup

The pedal must be connected to the **table's computer** by USB and switched on (the board's browser drives it over
WebMIDI with System Exclusive). Only one program should use the pedal at a time: close the Smart Box Editor on that
computer.

- **Firmware:** the game supports Smart Box firmware **V1.0.5**, the version its protocol was verified on. The board
  reads the version when it connects; a pedal with another version is shown as not supported and nothing is written
  to it ([E-011](docs/decisions.md)).
- **MIDI permission:** Chrome asks whether the board may use **MIDI devices** (with System Exclusive) the first time
  **Connect pedal** is tapped; the kiosk runs Chrome in incognito mode, so it asks once per browser session. Once
  allowed, the board connects by itself, also when the pedal is plugged in later (after the MIDI ports rested six
  seconds). If MIDI is refused, the board says so; allow "MIDI devices" for the page in the browser's site settings.
- **Linux tables (Debian 13):** the kiosk user (`table`, a login session) gets the computer's sound devices, USB MIDI
  included, from the system's own `uaccess` rules: no udev rule is needed, unlike the GE150 Pro's HID device. To be
  confirmed on a table ([E-015](docs/decisions.md)).
- **No games-service change is needed:** the kiosk opens the board itself at `http://127.0.0.1:<port>/board/` and the
  board imports the game's script into that page, where WebMIDI is allowed.
- **Without a pedal** the game still starts: the board says how to connect it and connects by itself when the pedal
  is plugged in; the phone's table click works meanwhile.

A remote player's board shows what happens but never controls the pedal. The board is made for a 1920 × 1080
multitouch screen: faders follow each finger on its own, so two can move at once.

## How it works

The pedal speaks System Exclusive frames over USB MIDI, plus plain control changes for drums, tuner and looper. This
repository carries the Smart Box Editor's protocol library and effect catalogue (`src/smartbox/`, copied unchanged by
`scripts/sync-protocol.mjs`), bundled with the game's helpers into `games/smartbox/assets/smartbox.js`. Every byte goes
through the library's guarded client: factory reset, firmware commands and anything outside its allow-list cannot be
sent, and writes that change stored data ask first. [`docs/protocol.md`](docs/protocol.md) describes the protocol as
the game uses it. The effect catalogue comes from [SonicMaster](https://github.com/Skyggedans/SonicMaster) (MIT,
Copyright (c) 2026 Andrii Klaptsov) with values measured on a pedal: see
[`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).

| Path | Contents |
| --- | --- |
| `games/smartbox/` | the game: `manifest.json`, `rules.ts`, `board.js`, `deck.js`, styles, `how-to-play.md`, `assets/` |
| `src/smartbox/` | the protocol library and catalogue (copies, `synced.json` records from where) and `game.ts`, bundled by `scripts/build-assets.mjs` |
| `tests/` | rules on games-service's runtime, the library against the simulated pedal, the bundle as a table installs it |
| `scripts/e2e/` | browser checks on a real Table Host with a simulated pedal behind fake WebMIDI (`fake_midi.mjs`) |

## Development

```sh
npm ci && scripts/games-service.sh     # Node 26; games-service checkout in .games-service
npm test && npm run typecheck          # rules, random sessions, library vs simulated pedal, safety, bundle, the library's own tests
node scripts/sync-protocol.mjs ../smartbox-editor   # a newer library or catalogue; then:
npm run build:assets                   # commit games/smartbox/assets/smartbox.js
python3 -m venv .venv && .venv/bin/pip install -r scripts/e2e/requirements.txt && .venv/bin/python -m playwright install chromium
PATH=$PWD/.venv/bin:$PATH E2E_BROWSER=chrome scripts/e2e/run-all.sh e2e-out   # in Google Chrome, as tables
PATH=$PWD/.venv/bin:$PATH python3 scripts/e2e/media.py                       # the README's screenshots
```

The browser checks start their own Table Hosts on ports 8187–8189 (`E2E_PORT` moves them); `E2E_CHROMIUM` names
another browser executable.

Branching: feature branch → PR into `main` → release PR `main` → `production`; tables install the game from
`production`. Each push to `production` makes a GitHub release, `vYYYY.MM.DD.N`, whose notes list the commits since the
previous release and what `release.yml` verified (`scripts/release-notes.sh`). Guidance for agents:
[`CLAUDE.md`](CLAUDE.md).

## License

[MIT](LICENSE). The effect catalogue: see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
