# #1178: sourced first by every shell rig that opens Electron — re-runs it under the supervisor (rig-run.py), which closes what it
# started in the safe order however it ends. Nothing for the caller to add to its command.
if [[ "${ORCHESTRA_RIG_SUPERVISOR_PID:-}" != "$PPID" ]]; then
  exec python3 -I "$(dirname "${BASH_SOURCE[0]}")/rig-run.py" -- bash "$0" "$@"
fi
