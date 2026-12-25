#!/usr/bin/env bash
# #1135 — the « T'attend » section on a BUILT Orchestra in the contained rig (own headless sway, private runtime dir, scratch ORCHESTRA_HOME + account), with the
# real `claude` on a local fake API. Drivers: scripts/e2e-human-waits.mjs, then e2e-human-wait-kinds.mjs (#1136: every kind of row).   Usage: scripts/e2e-human-waits.sh <app-dir> [--out <dir>]   (build first: pnpm run build:bundles && pnpm run build:bus-abi)
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="${1:-}"
[[ -n "${APP_DIR}" && "${APP_DIR}" != --* ]] || { echo "usage: $0 <app-dir> [--out <dir>]" >&2; exit 2; }
shift
APP_DIR="$(cd "${APP_DIR}" && pwd)"
for f in package.json dist/index.html dist-electron/main.js dist-electron/cli.js; do
  [[ -f "${APP_DIR}/${f}" ]] || { echo "ABORT: ${APP_DIR}/${f} missing — pnpm run build:bundles first" >&2; exit 2; }
done
export E2E_RIG_BASE="${E2E_RIG_BASE:-$HOME/.cache/e2e-human-waits}"
mkdir -p "${E2E_RIG_BASE}"
[[ "$(findmnt -no FSTYPE -T "${E2E_RIG_BASE}")" != "tmpfs" ]] || { echo "ABORT: rig base on tmpfs" >&2; exit 2; }
rc=0
"${HERE}/e2e-contained-rig.sh" node --experimental-strip-types --disable-warning=ExperimentalWarning --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "${HERE}/e2e-human-waits.mjs" "${APP_DIR}" --live-home "${HOME}" "$@" || rc=1
"${HERE}/e2e-contained-rig.sh" node --experimental-strip-types --disable-warning=ExperimentalWarning --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "${HERE}/e2e-human-wait-kinds.mjs" "${APP_DIR}" --live-home "${HOME}" "$@" || rc=1
exit "$rc"
