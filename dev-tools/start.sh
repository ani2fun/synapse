#!/bin/bash
# ──────────────────────────────────────────────────────────────────────────────
# THE PRODUCTION IMAGE ENTRYPOINT — the axum server fronting the Astro SSR
# sidecar, two processes in one container.
#
# bash (not the image's /bin/sh, which is dash) is REQUIRED for `wait -n`: dash's
# builtin has no -n, and -n is the whole trick — it wakes on the FIRST child to
# die so either half going down takes the container with it.
# ──────────────────────────────────────────────────────────────────────────────
set -euo pipefail

# ── API-ONLY MODE ─────────────────────────────────────────────────────────────
# SYNAPSE_ASTRO_URL empty/unset ⇒ one process, the API alone (pages answer with a
# plain-text pointer) — a degraded ops mode, not a serve anyone should run long.
# UNSET (not just empty) so the server's figment config sees it ABSENT — an empty
# string is `Some("")`, which enables the proxy pointed at nowhere and 502s every
# page. `exec` so the server is PID 1 and gets signals directly — no wrapper to reap.
if [[ -z "${SYNAPSE_ASTRO_URL:-}" ]]; then
  unset SYNAPSE_ASTRO_URL
  exec /app/synapse-server
fi

# ── ASTRO TOPOLOGY (the default) ──────────────────────────────────────────────
# The @astrojs/node SSR sidecar behind the axum server. The sidecar's own render
# fetches are a real network hop back to axum; SYNAPSE_API_URL names it. SYNAPSE_PORT
# is the single source of truth for the server's port — do not spell 8080 a second time.
export SYNAPSE_API_URL="http://127.0.0.1:${SYNAPSE_PORT}"

# The sidecar listens where SYNAPSE_ASTRO_URL points (:4321 by the image's ENV
# default); the two MUST agree or the proxy talks to no one.
#
# Node's heap is capped. Both processes share the container's memory limit (256Mi
# in production), and V8 sizes its heap from what the machine has, not from that
# limit: left alone, the sidecar can grow until the kernel kills the container with
# the server in it. Past the cap Node collects harder, and only fails itself.
# SYNAPSE_NODE_HEAP_MB moves the cap with the limit.
NODE_HEAP_MB="${SYNAPSE_NODE_HEAP_MB:-96}"
HOST=127.0.0.1 PORT=4321 node --max-old-space-size="$NODE_HEAP_MB" /app/web/server/entry.mjs &
SIDECAR_PID=$!
/app/synapse-server &
SERVER_PID=$!

# Half-alive is the worst state: one process gone and every page is a 502 forever,
# while the orchestrator only restarts a container that EXITS. So EITHER death ends
# the whole container (`wait -n`), and the EXIT trap reaps whichever half is still up.
trap 'kill "$SIDECAR_PID" "$SERVER_PID" 2>/dev/null || true' EXIT

# A stop DRAINS rather than cuts. This script is PID 1, and the container ends the
# moment it exits, so it waits: the server gets the TERM, stops taking connections and
# finishes the requests in flight (up to its own drain limit), and the sidecar it
# proxies pages to stays up until the server is gone. A second TERM is ignored; the
# kubelet's KILL at the end of the grace period still ends everything.
drain() {
  trap '' TERM INT
  kill -TERM "$SERVER_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
  kill -TERM "$SIDECAR_PID" 2>/dev/null || true
  wait "$SIDECAR_PID" 2>/dev/null || true
  exit 0
}
trap drain TERM INT
wait -n
