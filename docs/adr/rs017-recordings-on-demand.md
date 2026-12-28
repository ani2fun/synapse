# RS017 — A recording is fetched when a lesson first plays it

**Status:** accepted · 2026-12-28

## Context

RS016 put a lesson's recordings beside it, and said what that costs: the archive carries all of
them. The first such book is 535 MB, of which 531 MB is `.mp3`. Every push downloaded and unpacked
all of it, and so did every new instance, before it could serve any registered book. Most
recordings are not played between two deploys.

## Decision

**A repository may leave its recordings out of its archive, and Synapse fetches each one when a
lesson that plays it is first asked for.**

The repository says so in `.gitattributes`, which GitHub honours when it builds an archive:

```gitattributes
*.mp3 export-ignore
```

The files stay in the repository, in the same `_assets/` folders. Nothing in Synapse has to be told:
a recording that is in the archive is served from disk as before.

- **The route decides, in this order.** Who is asking (RS011's gate), whether the file is on disk,
  whether the lesson at that address plays it, and only then the forge. A reader who is refused
  causes no fetch. Neither does a made-up name on a public book, which matters because the request
  quota is the sync loop's as well.
- **At the commit being served**, not at the branch. The word timings came with that commit, and a
  newer recording would not match them.
- **Into the checkout**, renamed into place. From then on it is a file like any other: ranges, cache
  headers and guards are the ones that were there. A push or a new pod starts again without it.
- **Bounded.** 100 MiB for one file, a minute for one download, four downloads at once. A recording
  that failed is not asked for again for 30 seconds, or for as long as a rate limit says.
- **Two failures, two answers.** No such file is a 404. A forge that does not answer is a 503.
  Neither is cached.

Only a checkout the sync loop unpacked is completed this way. The primary is a full clone on a
read-only mount, and a local source is somebody's working copy.

## Alternatives

- **Object storage.** It would serve the same files without the forge, but the cluster runs none:
  one more thing to deploy, back up and gate, and a second place for an author to publish to.
- **Fetching a chapter at a time.** A dialogue is about 2 MB. A chapter fetches several that nobody
  has opened, to save a wait of about half a second.
- **Images too.** A page shows its images at once, so each would be a request before the page is
  whole. They stay in the archive.

## Consequences

- The book's archive goes from 510 MiB to 1.5 MiB. Its first listener after a push or a deploy waits for one
  download, about half a second, and later ones do not.
- While GitHub is unreachable, a recording nobody has played since the last deploy does not play.
  Its text does.
- `validate-book` still checks every recording, because it reads a clone.
