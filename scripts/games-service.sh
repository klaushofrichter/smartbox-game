#!/usr/bin/env bash
# Brings games-service (public) into .games-service/: the table host, SDK and test helpers these games are tested
# against. The ref it checks out is the first line of games-service.ref ("#" starts a comment): a commit of a games-service
# production release, moved forward by a pull request from .github/workflows/games-service-pin.yml (E-043). A
# games-service change that breaks a game shows up as a failing check on that pull request, not on a table.
#
#   scripts/games-service.sh               clone or update .games-service to the ref, then npm ci in it
#   GAMES_SERVICE_REF=main scripts/games-service.sh
#                                          another ref for this run (the weekly check uses main)
#   GAMES_SERVICE_DIR=../games-service scripts/games-service.sh
#                                          use a local checkout instead (symlinked; nothing is fetched)
set -euo pipefail
cd "$(dirname "$0")/.."
DIR=.games-service
REF=${GAMES_SERVICE_REF:-$(sed 's/#.*//' games-service.ref | tr -d '[:space:]')}
[[ "$REF" =~ ^[A-Za-z0-9._/-]+$ ]] || { echo "games-service.ref: '$REF' is not a branch, tag or commit" >&2; exit 1; }

if [ -n "${GAMES_SERVICE_DIR:-}" ]; then
  [ -f "$GAMES_SERVICE_DIR/packages/sdk/src/index.ts" ] || { echo "$GAMES_SERVICE_DIR is not a games-service checkout" >&2; exit 1; }
  rm -rf "$DIR"
  ln -s "$(cd "$GAMES_SERVICE_DIR" && pwd)" "$DIR"
  echo "using the local games-service at $GAMES_SERVICE_DIR ($(git -C "$DIR" rev-parse --short HEAD 2>/dev/null || echo '?'))"
else
  if [ -L "$DIR" ]; then rm "$DIR"; fi
  if [ ! -d "$DIR/.git" ]; then
    rm -rf "$DIR"
    git clone --quiet --filter=blob:none https://github.com/klaushofrichter/games-service "$DIR"
  fi
  git -C "$DIR" fetch --quiet origin "$REF"
  git -C "$DIR" checkout --quiet --detach FETCH_HEAD
  echo "games-service $REF at $(git -C "$DIR" rev-parse --short HEAD)"
fi
# Its own dependencies (zod, ws, jszip, …) for the host code the tests import: installed when they are missing, and
# again when the checkout moved to a commit with another lockfile (E-021; a local checkout's are its owner's).
STAMP="$DIR/node_modules/.installed-package-lock.json"
if [ "${FORCE_NPM_CI:-0}" = 1 ] || [ ! -d "$DIR/node_modules" ] || { [ ! -L "$DIR" ] && ! cmp -s "$DIR/package-lock.json" "$STAMP"; }; then
  (cd "$DIR" && npm ci --no-audit --no-fund --loglevel=error)
  cp "$DIR/package-lock.json" "$STAMP"
fi
