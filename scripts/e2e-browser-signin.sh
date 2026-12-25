#!/usr/bin/env bash
# #1163 — the connexion assistée end to end: the REAL `orchestra browser sign-in` against a BUILT Orchestra under its OWN headless sway
# (scripts/e2e-contained-rig.sh), a fixture site and a FAKE `op` (never the human's 1Password). Driver + arms: scripts/e2e-browser-signin.mjs.
#
# Usage: scripts/e2e-browser-signin.sh <app-dir> [--arm c1,c2] [--list] [--out <dir>]
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

for a in "$@"; do
  [[ "$a" == "--list" ]] && exec node "${HERE}/e2e-browser-signin.mjs" --list
done

APP_DIR="${1:-}"
[[ -n "${APP_DIR}" && "${APP_DIR}" != --* ]] || { echo "usage: $0 <app-dir> [--arm c1,c2] [--list] [--out <dir>]" >&2; exit 2; }
shift
APP_DIR="$(cd "${APP_DIR}" 2>/dev/null && pwd)" || { echo "ABORT: app dir does not exist" >&2; exit 2; }
for f in package.json dist/index.html dist-electron/main.js dist-electron/cli.js dist-electron/keeper.js build/agent-browser/agent-browser; do
  [[ -f "${APP_DIR}/${f}" ]] || { echo "ABORT: ${APP_DIR}/${f} missing — pnpm run build:bundles && pnpm run fetch:agent-browser (and pnpm run build:bus-abi so the app's bus opens)" >&2; exit 2; }
done
MEM_KB="$(awk '/MemAvailable/ {print $2}' /proc/meminfo)"
[[ "${MEM_KB}" -ge 4000000 ]] || { echo "ABORT: MemAvailable ${MEM_KB} kB < 4 GB — the fleet's memory guard is live; retry later" >&2; exit 2; }

# SHORT btrfs base (a keeper socket path past 100 chars falls back to a shared hashed socket); never tmpfs /tmp.
export E2E_RIG_BASE="${E2E_RIG_BASE:-/var/tmp/b1163-$(id -u)}"
mkdir -p -m 700 "${E2E_RIG_BASE}"
[[ -O "${E2E_RIG_BASE}" && ! -L "${E2E_RIG_BASE}" ]] || { echo "ABORT: rig base ${E2E_RIG_BASE} is not a directory owned by me (or is a symlink)" >&2; exit 2; }
chmod 700 "${E2E_RIG_BASE}"

# The app's account is a SCRATCH dir — never a live ~/.claude* (app boot's account-inherit sync strips whatever dir it is handed).
SCRATCH_CFG="$(mktemp -d "${E2E_RIG_BASE}/cfg-XXXXXX")"
export CLAUDE_CONFIG_DIR_PIN="${SCRATCH_CFG}"
exec nice -n 10 "${HERE}/e2e-contained-rig.sh" node --experimental-strip-types "${HERE}/e2e-browser-signin.mjs" "${APP_DIR}" --live-home "${HOME}" "$@"
