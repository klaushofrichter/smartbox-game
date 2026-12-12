# Guidance for Claude

This repository is the Game Table game `games/smartbox`: remote control for a SONICAKE Smart Box (QME-20) guitar
pedal connected to the table by USB. The protocol library and the effect catalogue in `src/smartbox/` are copies from
the Smart Box Editor (`klaushofrichter/smartbox-editor`, public), which takes the library from the Smart Box research
repository (private), where the protocol specification and its evidence live. It is the sibling of
`klaushofrichter/ge150pro-game`: keep the two aligned.

## The game

- It follows games-service's developer guide,
  [`docs/developers/game-development.md`](https://github.com/klaushofrichter/games-service/blob/main/docs/developers/game-development.md)
  (also `https://games.skylar.technology/llms.txt`). Read it before changing the game: the platform owns the lobby,
  seats, joining, leaving, away phones and exchanging players; a game only reacts (`onSeatChanged`).
- Record decisions in `docs/decisions.md` (E-nnn) in the same pull request. Decisions marked Klaus are binding.
- Rules stay deterministic (`ctx.now()` is the only clock). The pedal is driven by the board only, over WebMIDI
  (E-002); the rules keep what the table shares and a command queue (E-003).
- A change in the game's folder takes a new calendar version:
  `node .games-service/scripts/check-game-versions.ts --base origin/main --fix`.
- `src/smartbox/protocol/` and `src/smartbox/catalog/` are copies: never edit them here. Fixes go to the research
  repository, then the editor, then here with `node scripts/sync-protocol.mjs ../smartbox-editor` (`npm test` fails
  when a copy differs). What the game adds is `src/smartbox/game.ts`. After changing either, run
  `npm run build:assets` and commit `games/smartbox/assets/smartbox.js`; `tests/assets.test.ts` fails until you do.
- Platform changes go to games-service (its session, or Slack #games-application), stay generic, and are avoided
  where the game can do without.

## The pedal

- Everything reaches the pedal through the library's guarded client (`SmartBoxClient`, `connectWebMidi`). The game
  builds no bytes and never calls a MIDI port's `send` itself (`tests/safety.test.ts`).
- Never send a factory reset (`11 3F`), anything of the firmware update (`11 6x`, frames with count `FF`), `12 30`,
  or any opcode, argument or control change the library's allow-list does not hold. Never pass `untestedOnHardware`.
- Persistent writes ask first, every time: Save preset… (`11 4A`) and a rename (`11 4C`) on the board, and "Save and
  switch" in the question of the screen that switches, board or phone (the phone's yes is enough, E-019), each only for
  the user preset that plays and only for the preset the yes was given for. Only that yes passes the library's
  `confirm`. Deleting the loop and changing Pre/Post (which empties it) ask first on the phone. Keep it that way. Copy, restore, import, global settings and footswitch assignment are not in the game (E-005).
- What the pedal never reports (drums, tuner, looper, settings) is shown as last sent, never as the pedal's state.
  Volumes the phone sends are fixed values, never a step from an unknown one.
- `docs/protocol.md` describes the protocol as the game uses it; the research and its evidence stay in the research
  repository. Keep this repository to what the game needs at run time and its tests: no research notes, tool output,
  recordings or vendor data beyond the public catalogue (E-016). SonicMaster's MIT notice stays with the catalogue
  (`THIRD-PARTY-NOTICES.md`, the bundle's banner).
- The browser checks use the library's own simulated pedal behind fake WebMIDI (`scripts/e2e/fake_midi.mjs`); it
  answers as the specification describes the hardware. Do not change the simulation here: it comes with the library.

## Commands

```sh
npm ci && scripts/games-service.sh     # dependencies, games-service checkout (.games-service)
npm test && npm run typecheck          # rules, random sessions, library vs simulated pedal, safety, bundle; types
python3 -m venv .venv && .venv/bin/pip install -r scripts/e2e/requirements.txt && .venv/bin/python -m playwright install chromium
PATH=$PWD/.venv/bin:$PATH E2E_BROWSER=chrome scripts/e2e/run-all.sh e2e-out   # the three browser checks, in Chrome
```

Node 26 (`.nvmrc`, `engines`, CI). Commits: Conventional Commits, ending with the Co-Authored-By and Claude-Session
lines; the Co-Authored-By line may name the contributing model. Branching: feature branch → PR into `main` → release PR
`main` → `production` (tables use `production`).
