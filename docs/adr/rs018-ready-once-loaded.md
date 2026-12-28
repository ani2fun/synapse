# RS018 — An instance is ready once its library is loaded

**Status:** accepted · 2026-12-28 · amends RS014 · **amended the same day** (see *Amendment* below)

## Context

A deploy starts a new pod beside the old one and stops the old one when the new one is ready. RS014
made `/api/ready` answer 200 whenever the server answers, and a server answers within a second of
starting. But the content cache is an `emptyDir`: the new pod has the primary checkout and none of
the registered books. It downloads every one of them before it mounts any.

So each deploy replaced an instance that had every book with one that had almost none. For between
a quarter of a minute and a minute and a half, every registered book was a 404, on a site where
nothing had failed. The CDN kept the short index a little longer still.

## Decision

**`/api/ready` answers 503, `{"status":"loading", …}`, until the sync loop has been through every
registered source once. From then on RS014 holds unchanged.**

- **Tried, not landed.** A source that cannot be fetched is an absent book, as it always was. It does
  not keep the others from readers. A registry that cannot be read says nothing about which books
  there are, so it does not count.
- **For three minutes at most** (`FIRST_SYNC_LIMIT`). Then the instance is ready with what it has,
  and says so at `warn`. An unreachable forge delays a deploy and does not stop it.
- **It opens once and never shuts.** Synapse runs one instance, so one that left rotation later would
  leave nothing in it. That is RS014's reason, and it still holds.
- Liveness (`/api/health`) does not look at it: a restart would only start the download again.
- Without a sync loop (`SYNAPSE_CONTENT_SYNC_SECONDS=0`) there is nothing to wait for.

## Consequences

- During a deploy the old instance serves every book until the new one has them. A deploy takes
  longer by the length of one first sync.
- A pod that starts with no old one beside it, after a node failure, now serves nothing until its
  books are there, where it used to serve the primary checkout alone. That is a minute or so added
  to an outage that has already happened, and never more than three.

## Amendment — the index is built before the gate opens

The catalog and its search index are built when a request needs them. So the first reader of a new
instance waited for all of it, 1.2 s in production, with everyone else behind them, and after every
push to a book one reader waited for the same work.

**The sync loop now builds the index itself, after every tick and before the gate opens for the first
time.** A tick that changed nothing costs a version check. The work counts toward the three minutes.

The build also left the async workers. It is a second or more of pure CPU for the full library, and
the pod has one CPU, so one worker: while it ran there, no other request was answered.

This does not make the switch itself seamless. In the first two deploys under this decision one page
hung for as long as its client waited, and two requests got a 502. The router's log has all three
going to the old instance, up to three seconds after it was told to stop: it had stopped accepting,
and the router had not yet heard. The remedy is a pause before the old instance stops, which belongs
to the deployment (`preStop`, in the infra repository), not to readiness.
