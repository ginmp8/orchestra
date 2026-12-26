#!/usr/bin/env bash
# #1206: « Relancer » from the phone / the CLI moves the OPEN window too, on its sway workspace, without the focus.
# Real built app, real daemon, real sway (headless, private): scripts/e2e-relaunch-window.mjs.
#   pnpm run build:bundles && pnpm run build:bus-abi && bash scripts/e2e-relaunch-window.sh
# RELAUNCH_RIG_ARM=no-sway  must-FAIL: the window cannot see sway, so it lands on the focused workspace.
# RELAUNCH_RIG_OLD=<built app dir without #1206>  the window is an old build: the daemon says it keeps its version.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
export ORCHESTRA_DEBUG_PORT="${ORCHESTRA_DEBUG_PORT:-9471}"
exec "$here/e2e-contained-rig.sh" env RELAUNCH_RIG_REPO="$here/.." RELAUNCH_RIG_ARM="${RELAUNCH_RIG_ARM:-}" RELAUNCH_RIG_OLD="${RELAUNCH_RIG_OLD:-}" node "$here/e2e-relaunch-window.mjs"
