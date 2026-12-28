# ADRs

The decisions that shape this repository. One file per decision; a decision is revised by a new
ADR superseding it, never by silent edits.

| # | Title | Status |
|---|---|---|
| [RS001](rs001-the-rust-rebuild.md) | The Rust rebuild: scope, stack, and discipline | accepted |
| [RS002](rs002-derivative-content.md) | Derivative study material never reaches the served catalog | accepted |
| [RS003](rs003-the-astro-web-tier.md) | The web tier is server-rendered Astro with TypeScript islands | accepted |
| [RS004](rs004-content-contribution.md) | Content edits are proposed in-app and land as pull requests | accepted |
| [RS005](rs005-multi-repo-content.md) | The library is assembled from many content repositories | accepted |
| [RS006](rs006-simulator-embeds.md) | Simulators are static bundles content repositories ship and lessons frame | accepted |
| [RS007](rs007-ahead-of-time-d2.md) | D2 figures are drawn in the content repository's CI, not at read time | superseded by RS009 |
| [RS008](rs008-test-placement.md) | A module's tests live at its natural child path, and are not measured as production | accepted |
| [RS009](rs009-on-demand-d2.md) | D2 figures are drawn on demand by a sidecar, not committed by CI | accepted |
| [RS010](rs010-retiring-likec4.md) | LikeC4 is retired; D2 draws every diagram | accepted |
| [RS011](rs011-private-books.md) | Private books: a registered repository served to its reader list | accepted |
| [RS012](rs012-lesson-local-assets.md) | A lesson's widgets live beside it, in `_assets/`, gated like the book | accepted |
| [RS013](rs013-lesson-local-images.md) | A lesson's images live beside it, in `_assets/`, gated like the book | accepted |
| [RS014](rs014-readiness-without-the-database.md) | Readiness does not depend on the database | accepted, amended by RS018 |
| [RS015](rs015-java-tracing-by-bytecode.md) | Java is traced by weaving bytecode, not by rewriting source | accepted |
| [RS016](rs016-lesson-recordings.md) | A lesson's recordings live beside it, in `_assets/`, and play word by word | accepted |
| [RS017](rs017-recordings-on-demand.md) | A recording is fetched when a lesson first plays it | accepted |
| [RS018](rs018-ready-once-loaded.md) | An instance is ready once its library is loaded | accepted |

For current behaviour, read the code and its tests — ADRs record the reasoning behind the shape,
not a reference manual. Operational architecture (deployment, the scaling ladder) lives in
[`../architecture/`](../architecture/).
