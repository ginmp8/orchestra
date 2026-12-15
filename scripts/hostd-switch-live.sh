#!/usr/bin/env bash
# #461 — switch the LIVE install to the daemon host (the reverse of hostd-rollback-drill.sh). Run DETACHED (setsid): it quits the app.
#   app quits (keepers detach) → store.json fleetHost=daemon → `systemctl --user start` the unit → the app relaunches as its client.
# Any failure before the daemon answers puts the store back and relaunches the app as host. Log + snapshots in $OUT.
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${OUT:?OUT dir}"; mkdir -p "$OUT"
exec >>"$OUT/switch.log" 2>&1
APPIMAGE_BIN="${APPIMAGE_BIN:-$HOME/Applications/orchestra/release/Orchestra.AppImage}"
STORE="${XDG_CONFIG_HOME:-$HOME/.config}/orchestra/orchestra/store.json"
LOCK="$HOME/.orchestra/host.lock"
UNIT=orchestra-hostd.service
ev() { node --experimental-strip-types --no-warnings "$root/scripts/host-switch-evidence.mjs" "$@"; }
say() { echo "[$(date -Is)] $*"; }
lockpid() { python3 -c "import json;print(json.load(open('$LOCK'))['pid'])" 2>/dev/null; }
launch_app() { swaymsg exec "$APPIMAGE_BIN" >/dev/null 2>&1 || setsid "$APPIMAGE_BIN" >/dev/null 2>&1 < /dev/null & }
abort() {
  say "ABORT: $*"
  [ -f "$OUT/store.before.json" ] && cp -a "$OUT/store.before.json" "$STORE" && say "store restored (fleetHost back to its old value)"
  systemctl --user stop "$UNIT" 2>/dev/null
  launch_app; say "app relaunched as host"; echo ABORTED > "$OUT/result"; exit 1
}

say "start"; ev keepers > "$OUT/keepers.before.json"; orchestra bus-status > "$OUT/bus-status.before.txt" 2>&1
systemctl --user cat "$UNIT" >/dev/null 2>&1 || abort "unit $UNIT not installed (run: orchestra hostd install --no-start)"
APP=$(lockpid); [ -n "$APP" ] || abort "no host lock"
say "quitting the app (host pid $APP)"; kill -TERM "$APP"
for i in $(seq 1 120); do kill -0 "$APP" 2>/dev/null || break; sleep 1; done
kill -0 "$APP" 2>/dev/null && abort "the app (pid $APP) did not exit in 120 s"
say "app exited"
cp -a "$STORE" "$OUT/store.before.json"
python3 - "$STORE" <<'PY' || abort "could not write fleetHost"
import json,sys,os
p=sys.argv[1]; d=json.load(open(p)); d['fleetHost']='daemon'
t=p+'.tmp-switch'; json.dump(d,open(t,'w'),indent=2); os.replace(t,p)
PY
say "store fleetHost=daemon"
systemctl --user reset-failed "$UNIT" 2>/dev/null   # an agent's CLI autostart during the gap read fleetHost=app (exit 78, Restart=on-failure): clear the start limit
systemctl --user start "$UNIT" || abort "systemctl start failed"
for i in $(seq 1 90); do P=$(lockpid); [ -n "$P" ] && [ "$P" != "$APP" ] && orchestra hostd status 2>/dev/null | grep -q 'host answering: yes' && break; sleep 1; done
P=$(lockpid); [ -n "$P" ] && [ "$P" != "$APP" ] || abort "the daemon never took the lock"
systemctl --user is-active "$UNIT" >/dev/null || abort "unit not active after start"
say "daemon is the host (pid $P)"
launch_app
for i in $(seq 1 60); do [ -s "$HOME/.orchestra/client.lock" ] && C=$(python3 -c "import json;print(json.load(open('$HOME/.orchestra/client.lock'))['pid'])" 2>/dev/null) && [ "$C" != "$APP" ] && [ "$C" != "$P" ] && break; sleep 1; done
say "app relaunched (client lock pid ${C:-?})"
sleep 5
ev keepers > "$OUT/keepers.after.json"; orchestra bus-status > "$OUT/bus-status.after.txt" 2>&1; orchestra hostd status > "$OUT/hostd-status.txt" 2>&1
python3 - "$OUT" <<'PY'
import json,sys
o=sys.argv[1]; b={k['wsId']:(k['pid'],k['startTicks']) for k in json.load(open(o+'/keepers.before.json'))}; a={k['wsId']:(k['pid'],k['startTicks']) for k in json.load(open(o+'/keepers.after.json'))}
lost=[w for w in b if a.get(w)!=b[w]]; print('keepers before',len(b),'after',len(a),'changed/lost',lost)
PY
echo DONE > "$OUT/result"; say "done"
