#!/usr/bin/env bash
# Every browser check, as CI runs them. Each starts its own Table Host from .games-service (run scripts/games-service.sh
# first) on its own port (E2E_PORT, default 8187, plus 0 to 3). Usage: scripts/e2e/run-all.sh [out-dir]
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT=${1:-e2e-out}
mkdir -p "$OUT"
[ -d .games-service ] || { echo "run scripts/games-service.sh first" >&2; exit 1; }
status=0
for check in scripts/e2e/smartbox.py scripts/e2e/smartbox_flows.py scripts/e2e/smartbox_pedal.py scripts/e2e/smartbox_board.py; do
  echo "== $check"
  python3 "$check" "$OUT" || status=1
done
exit $status
