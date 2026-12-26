#!/usr/bin/env bash
# #1164 — which mechanism lets an agent click / type / capture a page never shown, whatever the window does (bare Electron, contained rig).
# Usage: scripts/measure-offscreen-drive.sh <repo-dir> [--electron <dist/electron>] [--arms a,b] [--scenarios displayed,away,dpms,lock] [--export docs/evidence/x.jsonl]
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="${1:-}"; [[ -n "${REPO}" && "${REPO}" != --* ]] || { echo "usage: $0 <repo-dir> [...]" >&2; exit 2; }; shift
REPO="$(cd "${REPO}" && pwd)"
(( $(awk '/MemAvailable/ {print $2}' /proc/meminfo) >= 6*1024*1024 )) || { echo "ABORT: MemAvailable < 6 GB" >&2; exit 2; }
export E2E_RIG_BASE="${E2E_RIG_BASE:-${TMPDIR:-/var/tmp}/osd-rig}"; mkdir -p -m 700 "${E2E_RIG_BASE}"
exec nice -n 10 "${HERE}/e2e-contained-rig.sh" node "${HERE}/measure-offscreen-drive.mjs" "${REPO}" "$@"
