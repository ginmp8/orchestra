#!/usr/bin/env bash
# #896 — runs every arm of e2e-cli-agent.mjs (one per acceptance criterion). Exit 0 = all arms ok:true.
set -u
cd "$(dirname "$0")/.."
ARMS="send_history interrupt_rewind queue settings compact journal_json"
RC=0
for arm in $ARMS; do
  line=$(timeout 120 node --experimental-strip-types --import ./scripts/.r2-register.mjs scripts/e2e-cli-agent.mjs "$arm" 2>/dev/null | tail -1)
  [ -n "$line" ] || line="{\"arm\":\"$arm\",\"ok\":false,\"error\":\"no output\"}"
  echo "REQUIRED  $line"
  case "$line" in *'"ok":true'*) : ;; *) RC=1 ;; esac
done
exit $RC
