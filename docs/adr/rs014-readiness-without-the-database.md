# RS014 — Readiness does not depend on the database

**Status:** accepted · 2026-12-20

## Context

`/api/ready` answered 503 whenever Postgres did not answer `select 1`, and the deployment's
`readinessProbe` points at it. The reasoning was the usual one: an instance that cannot reach its
system of record should leave the load balancer rather than serve errors.

That reasoning assumes other instances to take the traffic. Synapse runs one. Leaving rotation
leaves nothing in it, so a database outage — a restart of the Postgres pod, a node drain, a
storage hiccup — answered every page with the ingress's error, although almost nothing on a page
needs the database:

- every lesson, the index, search, media and simulators read from the content checkouts on disk;
- who may read a private source is held in memory and refreshed by the sync loop;
- lesson views are queued and written later, and dropped if the queue fills.

What does need the database is a reader's own state and actions: submissions, progress, notes, the
Think canvas, editor proposals, the admin lists. With a three-second wait for a connection, those
fail quickly and say so.

## Decision

**`/api/ready` answers 200 whenever the server answers, and reports the database's state in its
body: `{"status":"ready","database":"up"}` or `{"status":"degraded","database":"down"}`.**

- The probe still runs on every call, and a failure is logged at `warn` with its cause. The body
  never carries the cause: store errors name hosts and users.
- The answer comes within a second, whatever the database does. The deployment's probe gives up
  after two, and a probe that gives up counts as not ready; the pool alone would wait three
  seconds for a connection, and the instance would leave rotation after all.
- Boot is unchanged. The server still refuses to start without Postgres, because migrations run
  at boot and a half-started schema is worse than no start.
- Liveness (`/api/health`) is unchanged and consults nothing.

## Consequences

- During a database outage the site reads; signed-in actions fail with an error until it returns.
- Readiness no longer tells an orchestrator anything about the database. Monitoring that wants to
  know reads the body, or the `readiness: the database did not answer` log line.
- With more than one instance, the old rule would make sense again for an instance whose own path
  to the database is broken while others' work. That is a different deployment, and a new ADR.
