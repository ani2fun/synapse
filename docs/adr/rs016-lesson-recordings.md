# RS016 — A lesson's recordings live beside it, in `_assets/`, and play word by word

**Status:** accepted · 2026-12-28

## Context

A language book teaches from recorded dialogues. Its reader wants the text and the sound tied
together: click a word to hear it, play and see which word is being said. The first draft kept the
recordings in `_media/<book>/<topic>/`, the split RS013 removed for images: the dialogue in its
topic folder, its sound in a parallel tree, joined by a typed path.

## Decision

**A lesson may keep its recordings, and the word timings that follow them, in the `_assets/` folder
beside it. The RS012 route serves them, gated like the book.**

### What is served

- An `.mp3` and a `.timings.json`, directly in `_assets/` or in a subfolder whose name does not
  start with `_` or `.`. The timings are named in full, so no other JSON an author keeps there is
  published. The rule is `catalog::domain::lesson_assets::is_public_recording`, read by the route
  and by `validate-book`.
- The route honours a single `Range`, as `/media` does: a player seeks by asking for one.

### The authoring surface

```html
<div class="audio-transcript" data-timings="_assets/dialogue-1.timings.json">

<audio controls preload="metadata" src="_assets/dialogue-1.mp3"></audio>

## The title, when the recording reads it aloud

**Catherine :** J'ai une idée, Rylan…

</div>
```

- `renderLesson` rewrites both paths to `/content-assets/{slug path}/_assets/…`, as it does an
  image's. `validate-book` errors on a file that is missing or would never be served.
- The timings are `{"lines": [[start, …], …]}`: one array per line, one start time in seconds per
  word. A line is a heading or a paragraph that opens with a bold speaker; a word is a run of
  non-space characters that holds a letter or a digit.
- A phrase with a `title` (or a link with one) is a gloss: its hint shows on hover or focus. Text
  after ` | ` names the page the phrase links to.
- Without JS, or without its timings, the page is still a dialogue with a plain player.

*Amended 2026-12-30 — a page of ordinary prose can be narrated.* With `data-mode="prose"` on the
wrapper, a line is any paragraph, list item or heading in it, by the rule the read-aloud player reads a
lesson with (`proseInRange` in `islands/listen/extract.ts`), so code, tables and figures are passed
over. A line may sit in a `<details>`, such as what the narrator says of a figure: while that is closed,
the highlight rests on its summary, and nothing opens by itself. A dialogue is written as before.

*Amended 2026-12-30 — a narrated book offers no speech on demand.* `"narrated": true` in `book.json`
says the book brings its own recordings. Its pages then have no Listen button, and selecting text shows
no "Listen / From here". The flag is the book's, not the page's: a page left without a recording, such
as a French grammar table, is one the on-demand voice would read badly.

### The trust position

Unchanged from RS013: a private book's recordings go to its reader list only, `private, no-store`.
An `<audio>` cannot send a bearer, so the private-lesson island fetches the file with it and plays a
blob URL.

## Consequences

- A dialogue, its sound and its timings sit in one folder and move together.
- A book with recordings is large. The content cache takes an archive of up to 1 GiB, and every push
  fetches all of it again, so a book near that size should have its recordings encoded smaller, or
  moved to object storage, before it grows.
