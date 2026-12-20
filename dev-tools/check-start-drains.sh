#!/usr/bin/env bash
# ── THE IMAGE ENTRYPOINT DRAINS ──────────────────────────────────────────────
# Runs dev-tools/start.sh with two stand-ins for the server and the Node sidecar,
# then checks the two ways the container ends:
#
#   1. A stop (TERM): the server drains to the end, the sidecar stops only after
#      it, and the script waits for both. Exiting at once ends the container, and
#      with it every request in flight.
#   2. A crash of either half: the script exits too, with the crash's status, and
#      reaps the other half. A half-alive container serves 502s forever.
#
# It also checks that the sidecar starts with its heap capped: the two halves share
# one memory limit, and an uncapped Node can take the server down with it.
#
# Needs bash 5 (`wait -n`); macOS's /bin/bash is 3.2, so run it with Homebrew's.
# Finishes in about five seconds.
set -euo pipefail

BASH_5="${BASH:-bash}"
WORK="$(mktemp -d)"
trap 'pkill -f "$WORK/" 2>/dev/null || true; rm -rf "$WORK"' EXIT
LOG="$WORK/events"

stub() { # name, body
  printf '#!%s\nLOG=%q\n%s\n' "$BASH_5" "$LOG" "$2" > "$WORK/$1"
  chmod +x "$WORK/$1"
}
stub server 'trap "echo server-draining >> \$LOG; sleep 1; echo server-drained >> \$LOG; exit 0" TERM
while :; do sleep 0.1; done'
stub sidecar 'echo "$*" > "$LOG.args"
trap "echo sidecar-stopped >> \$LOG; exit 0" TERM
while :; do sleep 0.1; done'
stub crash 'sleep 0.5; echo server-crashed >> $LOG; exit 3'

under_test() { # server stand-in
  sed -e "s#node \([^&]*\)/app/web/server/entry.mjs#$WORK/sidecar \1#" \
      -e "s#/app/synapse-server#$WORK/$1#g" dev-tools/start.sh > "$WORK/start.sh"
}
fail() { echo "✗ $1"; echo "  events: $(tr '\n' ' ' < "$LOG")"; exit 1; }

# ── 1. a stop drains ─────────────────────────────────────────────────────────
: > "$LOG"
under_test server
SYNAPSE_ASTRO_URL=x SYNAPSE_PORT=1 "$BASH_5" "$WORK/start.sh" &
pid=$!
sleep 0.5
kill -TERM "$pid"
wait "$pid" || fail "a stop exits with $?, not 0"
[[ "$(tr '\n' ' ' < "$LOG")" == "server-draining server-drained sidecar-stopped " ]] ||
  fail "a stop must drain the server, then stop the sidecar, then exit"
echo "✓ a stop drains the server before the sidecar, and the script waits for both"
[[ "$(cat "$LOG.args")" == "--max-old-space-size=96" ]] ||
  fail "the sidecar must start with its heap capped, not with: $(cat "$LOG.args")"
echo "✓ the sidecar starts with its heap capped"

# ── 2. a crash ends the container ────────────────────────────────────────────
: > "$LOG"
under_test crash
status=0
SYNAPSE_ASTRO_URL=x SYNAPSE_PORT=1 "$BASH_5" "$WORK/start.sh" || status=$?
[[ "$status" == 3 ]] || fail "a crash must end the script with its status (3), not $status"
sleep 0.3
grep -q sidecar-stopped "$LOG" || fail "the sidecar must be reaped when the server crashes"
echo "✓ a crash ends the script with its status and reaps the sidecar"
