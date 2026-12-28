//! The catalog service — the driving use cases over the `ContentRepository` port, with the
//! version-gated index cache.

use std::sync::Arc;
use std::time::Duration;

use synapse_shared::execution::TestSpec;
use tokio::sync::{Mutex, RwLock};
use tokio::time::Instant;

use crate::catalog::application::content_repository::{ContentError, ContentRepository};
use crate::catalog::application::content_sources::{Audience, Audiences, Placements, Viewer};
use crate::catalog::domain::catalog::{
    CatalogEntry, CatalogWarning, LessonFileRef, SynapseContentCatalog, WalkResult,
};
use crate::catalog::domain::lesson::LessonContent;
use crate::catalog::domain::search::{SearchHit, SearchIndex};
use crate::catalog::domain::{frontmatter, lesson_assets, merge, resolver, search, walker};
use crate::platform::blocking::run_blocking;

/// One content version's answers: the browsable tree and the searchable one.
///
/// They are cached TOGETHER on purpose. Two caches under two keys could serve a catalog from one
/// version and search results from another — a reader finding a lesson that the index they are
/// looking at says does not exist. One tuple, one version, no skew.
struct Snapshot {
    walk: Arc<WalkResult>,
    search: SearchIndex,
}

pub struct CatalogService<R> {
    repo: R,
    /// Where each satellite's book grafts. Shared with the sync loop, which republishes it as
    /// registrations change — a satellite's URL includes its grouping, so resolving without this
    /// would look the book up at the wrong path.
    placements: Placements,
    /// Who may read each source. Shared with the sync loop like the placements, and read PER
    /// REQUEST rather than folded into the snapshot: the snapshot is keyed by content version, and
    /// a reader granted a minute ago must be admitted now, not at the next content push.
    audiences: Audiences,
    /// `(content version, snapshot)` — rebuilt only when the version moves.
    cache: RwLock<Option<(String, Arc<Snapshot>)>>,
    /// Held for the length of a rebuild, so only one runs at a time.
    ///
    /// It used to be absent, on the reasoning that a concurrent double rebuild is harmless because
    /// the walk is idempotent. Harmless for CORRECTNESS — but every reader arriving during one did
    /// its own full rebuild, reading every body in the catalog again. Measured: five concurrent
    /// readers after one invalidation cost five rebuilds, not one, and the pod has a single CPU.
    rebuilding: Mutex<()>,
    /// The version whose rebuild last failed, when, and why. Until it is a [`RETRY_FAILED`] old,
    /// that version is not walked again: a broken primary costs one walk a minute, not one per
    /// request, and readers get the last good snapshot meanwhile.
    failed: RwLock<Option<(String, Instant, ContentError)>>,
}

/// How long a failed rebuild is trusted before the same version is walked again. Short, because
/// a failure can be passing — a checkout read halfway through its swap.
pub const RETRY_FAILED: Duration = Duration::from_mins(1);

impl<R: ContentRepository> CatalogService<R> {
    /// The single-checkout deployment: no satellites, so no placements.
    pub fn new(repo: R) -> Self {
        Self::with_placements(repo, Placements::default())
    }

    pub fn with_placements(repo: R, placements: Placements) -> Self {
        Self {
            repo,
            placements,
            audiences: Audiences::default(),
            cache: RwLock::new(None),
            rebuilding: Mutex::new(()),
            failed: RwLock::new(None),
        }
    }

    /// Wire the audiences the sync loop publishes into. Without this every source is public,
    /// which is the single-checkout deployment and every test that never registers a source.
    #[must_use]
    pub fn with_audiences(mut self, audiences: Audiences) -> Self {
        self.audiences = audiences;
        self
    }

    /// Who may read a book: the audience of the source the merge gave it to. A book the walk
    /// does not know is public — there is nothing to protect.
    fn audience_of(&self, walk: &WalkResult, book_slug: &str) -> Audience {
        walk.book_sources
            .get(book_slug)
            .map(|source| self.audiences.of(source))
            .unwrap_or_default()
    }

    /// Whether the lesson at this path sits in a private book. The HTTP layer asks this FIRST,
    /// before it verifies anything: a public read must stay free of the token check, because a
    /// JWKS round trip on every page view is a real cost for a bit that is almost never set.
    /// An unknown path answers `false` — the request then fails as a 404 in `lesson`, where it
    /// always did.
    pub async fn restricts(&self, path: &[String]) -> Result<bool, ContentError> {
        let walk = Arc::clone(&self.current().await?.walk);
        Ok(resolver::resolve_lesson(&walk.catalog, path)
            .is_some_and(|(book, _, _)| self.audience_of(&walk, &book.slug).is_private()))
    }

    /// Whether a lesson exists at this path and its book admits this viewer. What the per-reader
    /// stores (progress, canvas, notes) ask before they write, so no row is keyed on a page that
    /// does not exist or that its writer cannot open. Answered from the walk, with no body read.
    pub async fn admits_lesson(&self, path: &[String], viewer: &Viewer) -> Result<bool, ContentError> {
        if path.is_empty() || !path.iter().all(|s| walker::slug_like(s)) {
            return Ok(false);
        }
        let walk = Arc::clone(&self.current().await?.walk);
        Ok(resolver::resolve_lesson(&walk.catalog, path)
            .is_some_and(|(book, _, _)| self.audience_of(&walk, &book.slug).admits(viewer)))
    }

    /// Where the `_assets/` folder of the lesson, or the book, at this slug path lives: the source
    /// that owns it and the folder inside that source (a lesson's own folder; a book's root
    /// folder). `None` for a path that is neither. Gating is the caller's, as for `/media`: the
    /// asset route checks the owning source's audience, and only when it is private.
    pub async fn asset_home(&self, path: &[String]) -> Result<Option<(String, String)>, ContentError> {
        if path.is_empty() || !path.iter().all(|s| walker::slug_like(s)) {
            return Ok(None);
        }
        let walk = Arc::clone(&self.current().await?.walk);
        if let Some((book, in_book_path, _)) = resolver::resolve_lesson(&walk.catalog, path) {
            return Ok(walk
                .lesson_files
                .get(&book.slug)
                .and_then(|files| files.get(&in_book_path))
                .map(|file| {
                    let dir = file.path.rsplit_once('/').map_or("", |(dir, _)| dir);
                    (file.source_id.clone(), dir.to_owned())
                }));
        }
        Ok(resolver::resolve_book(&walk.catalog, path).and_then(|book| {
            Some((
                walk.book_sources.get(&book.slug)?.clone(),
                walk.book_dirs.get(&book.slug)?.clone(),
            ))
        }))
    }

    /// Whether the lesson at this path plays `file`, a recording in the `_assets/` folder beside
    /// it. Asked before a recording is fetched from the forge, so only names an author wrote can
    /// cost a request. Gating is the caller's, as for [`Self::asset_home`].
    pub async fn plays(&self, path: &[String], file: &str) -> Result<bool, ContentError> {
        let walk = Arc::clone(&self.current().await?.walk);
        let Some(lesson) = resolver::resolve_lesson(&walk.catalog, path)
            .and_then(|(book, in_book_path, _)| walk.lesson_files.get(&book.slug)?.get(&in_book_path))
        else {
            return Ok(false);
        };
        let source = self.repo.read_lesson(&lesson.source_id, &lesson.path).await?;
        Ok(lesson_assets::local_recording_refs(&source)
            .iter()
            .any(|named| named == file))
    }

    /// The browsable index (cached per content version), minus every book this viewer may not
    /// read. Pruning happens per request rather than per snapshot — the snapshot is one per
    /// content version, and there is one viewer per request.
    pub async fn index(&self, viewer: &Viewer) -> Result<SynapseContentCatalog, ContentError> {
        let walk = Arc::clone(&self.current().await?.walk);
        let mut catalog = walk.catalog.clone();
        retain_books(&mut catalog.entries, &|slug| {
            self.audience_of(&walk, slug).admits(viewer)
        });
        Ok(catalog)
    }

    /// Which of the books in an index a reader was ADMITTED to rather than merely shown: the
    /// private ones. The DTO marks them so the rail can show a lock; nothing gates on it.
    pub async fn private_books(&self) -> Result<Vec<String>, ContentError> {
        let walk = Arc::clone(&self.current().await?.walk);
        Ok(walk
            .book_sources
            .keys()
            .filter(|slug| self.audience_of(&walk, slug).is_private())
            .cloned()
            .collect())
    }

    /// Every PUBLIC lesson URL in the catalog, for the sitemap. Paths only — the sitemap needs no
    /// titles, and building them here would mean cloning strings the caller throws away. A private
    /// book is absent: a sitemap is an announcement, and a crawler is nobody's reader.
    pub async fn all_lesson_paths(&self) -> Result<Vec<String>, ContentError> {
        let walk = Arc::clone(&self.current().await?.walk);
        let mut paths = Vec::new();
        for book in resolver::all_books(&walk.catalog) {
            if self.audience_of(&walk, &book.slug).is_private() {
                continue;
            }
            let prefix = resolver::book_prefix(book);
            for (in_book, _) in resolver::lessons_in_reading_order(book) {
                paths.push(format!("{prefix}/{in_book}"));
            }
        }
        Ok(paths)
    }

    /// A lesson by its full slug path — the body is RE-READ every request (live edits show;
    /// only the index build is cached). Refused, typed, when the book is served to a reader list
    /// this viewer is not on.
    #[tracing::instrument(name = "catalog.lesson", skip(self), fields(path = %path.join("/")))]
    pub async fn lesson(&self, path: &[String], viewer: &Viewer) -> Result<LessonContent, ContentError> {
        if path.is_empty() || !path.iter().all(|s| walker::slug_like(s)) {
            return Err(ContentError::NotFound(format!(
                "no lesson at '{}'",
                path.join("/")
            )));
        }
        let walk = Arc::clone(&self.current().await?.walk);
        let (book, in_book_path, lesson) = resolver::resolve_lesson(&walk.catalog, path)
            .ok_or_else(|| ContentError::NotFound(format!("no lesson at '{}'", path.join("/"))))?;
        if !self.audience_of(&walk, &book.slug).admits(viewer) {
            return Err(ContentError::Forbidden {
                book: book.slug.clone(),
                anonymous: matches!(viewer, Viewer::Anonymous),
            });
        }
        let file_path = walk
            .lesson_files
            .get(&book.slug)
            .and_then(|files| files.get(&in_book_path))
            .ok_or_else(|| ContentError::NotFound(format!("no source for '{in_book_path}'")))?;

        let source = self
            .repo
            .read_lesson(&file_path.source_id, &file_path.path)
            .await?;
        let version = self.repo.book_version(&file_path.source_id).await;
        let parsed = frontmatter::parse(&source, &lesson.title);
        let editorial = self
            .editorial_for(file_path, parsed.frontmatter.kind.as_deref())
            .await?;
        let sample_tests = self
            .sample_tests_for(file_path, parsed.frontmatter.kind.as_deref())
            .await?;

        let reading_order = resolver::lessons_in_reading_order(book);
        let position = reading_order.iter().position(|(p, _)| *p == in_book_path);
        let prev_path = position
            .filter(|&i| i > 0)
            .map(|i| reading_order[i - 1].0.clone());
        let next_path = position
            .filter(|&i| i + 1 < reading_order.len())
            .map(|i| reading_order[i + 1].0.clone());

        Ok(LessonContent {
            book: book.clone(),
            lesson: lesson.clone(),
            frontmatter: parsed.frontmatter,
            raw: parsed.body,
            prev_path,
            next_path,
            editorial,
            sample_tests,
            version,
        })
    }

    /// `kind: problem` lessons may carry a `<lesson>.editorial.md` sidecar; its absence is
    /// normal, other repo failures propagate.
    async fn editorial_for(
        &self,
        lesson_file: &LessonFileRef,
        kind: Option<&str>,
    ) -> Result<Option<String>, ContentError> {
        if kind != Some("problem") {
            return Ok(None);
        }
        let editorial = lesson_file.sidecar(".editorial.md");
        match self.repo.read_lesson(&editorial.source_id, &editorial.path).await {
            Ok(text) => Ok(Some(text)),
            Err(ContentError::NotFound(_)) => Ok(None),
            Err(other) => Err(other),
        }
    }

    /// A `kind: problem` lesson's `<lesson>.tests.json` sidecar, projected to its SAMPLE cases —
    /// the only testcases the browser may see. The full suite stays server-side with the judge
    /// (`FsProblemTests` reads the same file for grading). Absent sidecar (or a non-problem lesson)
    /// → `None`; a malformed sidecar is a loud `Io` error, the same authoring bug the judge hits.
    async fn sample_tests_for(
        &self,
        lesson_file: &LessonFileRef,
        kind: Option<&str>,
    ) -> Result<Option<TestSpec>, ContentError> {
        if kind != Some("problem") {
            return Ok(None);
        }
        let tests = lesson_file.sidecar(".tests.json");
        match self.repo.read_lesson(&tests.source_id, &tests.path).await {
            Ok(text) => {
                let spec: TestSpec = serde_json::from_str(&text)
                    .map_err(|err| ContentError::Io(format!("invalid {}: {err}", tests.path)))?;
                Ok(Some(spec.samples()))
            }
            Err(ContentError::NotFound(_)) => Ok(None),
            Err(other) => Err(other),
        }
    }

    /// What the merge had to resolve across sources, for the admin panel.
    ///
    /// These are the signal that makes a content migration safe: while a book exists both in the
    /// spine and in its own repository, `DuplicateBookSlug` names which copy is actually serving.
    /// Until now that only reached the pod's log, where the person doing the migration is not
    /// looking. Costs a version check — the walk itself is the cached one every read already uses.
    pub async fn warnings(&self) -> Result<Vec<CatalogWarning>, ContentError> {
        Ok(self.current().await?.walk.warnings.clone())
    }

    /// Ranked full-text hits across every mounted source this viewer may read.
    ///
    /// Reads the same version-gated snapshot everything else does, so search can never answer
    /// from a different content version than the page the reader lands on. The index holds every
    /// source's text; the filter runs inside ranking, so a private hit never costs a public one
    /// its place in the limit — and never leaves the process.
    ///
    /// `book` scopes the search to one book's slug, inside the same filter and for the same
    /// reason: another book's better matches must not fill the limit before this book's arrive.
    #[tracing::instrument(name = "catalog.search", skip(self, viewer), fields(hits))]
    pub async fn search(
        &self,
        query: &str,
        limit: usize,
        viewer: &Viewer,
        book: Option<&str>,
    ) -> Result<Vec<SearchHit>, ContentError> {
        let hits = self.current().await?.search.search_where(query, limit, |doc| {
            book.is_none_or(|wanted| wanted == doc.book_slug)
                && self.audiences.of(doc.source_id).admits(viewer)
        });
        tracing::Span::current().record("hits", hits.len());
        Ok(hits)
    }

    /// Bring the snapshot up to date now, so that no reader is the one who waits for it. Called
    /// after every content sync; free when nothing moved. A failure is logged where it happens and
    /// leaves the last good snapshot serving.
    pub async fn refresh(&self) {
        let _ = self.current().await;
    }

    /// The version-gated cache: hit iff the cached version equals the repo's current one.
    ///
    /// The index is built HERE rather than inside `merge::assemble`, though the bodies are in
    /// hand at both points. `assemble` is also called uncached on every edit-source request and
    /// by the `validate_book` CLI, neither of which searches anything — building there would tax
    /// the editor to serve the palette.
    async fn current(&self) -> Result<Arc<Snapshot>, ContentError> {
        let version = self.version().await;
        if let Some(fresh) = self.cached(&version).await {
            return Ok(fresh);
        }
        if let Some(error) = self.recently_failed(&version).await {
            return self.any_cached().await.ok_or(error);
        }

        // One rebuild at a time — and a caller that loses the race does NOT queue behind it. The
        // previous snapshot is still correct content, one version behind, and it is only ever the
        // TREE: titles, ordering, which lesson exists, and the search index. A lesson's body is
        // re-read per request whatever this returns, so what a stale reader misses is a rename or
        // a reordering, never the prose they came for.
        //
        // `try_lock`, therefore, not `lock`: queueing would trade one reader's wait for everyone's.
        let Ok(_guard) = self.rebuilding.try_lock() else {
            if let Some(stale) = self.any_cached().await {
                return Ok(stale);
            }
            // Cold start, and someone else is already building it: there is nothing to serve, so
            // this is the one case that waits. Re-read the version after the wait — the winner may
            // have built a different one, and caching under a version nobody asked for would make
            // the very next request miss.
            let _queued = self.rebuilding.lock().await;
            let version = self.version().await;
            return match self.cached(&version).await {
                Some(built) => Ok(built),
                None => self.rebuild_or_keep(version).await,
            };
        };

        // The winner may have finished between the miss above and the lock.
        if let Some(fresh) = self.cached(&version).await {
            return Ok(fresh);
        }
        self.rebuild_or_keep(version).await
    }

    /// Why `version` failed to build, if it did less than [`RETRY_FAILED`] ago.
    async fn recently_failed(&self, version: &str) -> Option<ContentError> {
        self.failed
            .read()
            .await
            .as_ref()
            .filter(|(failed, at, _)| failed == version && at.elapsed() < RETRY_FAILED)
            .map(|(_, _, error)| error.clone())
    }

    /// Rebuild; on failure keep serving the last good snapshot, and remember the failure so the
    /// next requests do not walk the same broken content again. The caller holds `rebuilding`.
    async fn rebuild_or_keep(&self, version: String) -> Result<Arc<Snapshot>, ContentError> {
        match self.rebuild(version.clone()).await {
            Ok(snapshot) => Ok(snapshot),
            Err(error) => {
                let stale = self.any_cached().await;
                tracing::error!(%error, %version, serving_stale = stale.is_some(), "catalog: rebuild failed");
                *self.failed.write().await = Some((version, Instant::now(), error.clone()));
                stale.ok_or(error)
            }
        }
    }

    /// What the snapshot is keyed on: the content version AND where each source is placed.
    ///
    /// The placements are part of the key because they are part of the tree. A grouping or an
    /// order edited from `/admin` is republished by the next sync tick, but no content moved —
    /// keyed on content alone, the catalog kept grafting the book where it used to be until the
    /// repository happened to receive a push, and the panel's edit looked like it did nothing.
    async fn version(&self) -> String {
        let content = self.repo.content_version().await;
        let placed: Vec<String> = self
            .placements
            .snapshot()
            .iter()
            .map(|p| format!("{}@{}#{:?}", p.source_id, p.grouping.join("/"), p.order))
            .collect();
        format!("{content}|{}", placed.join(","))
    }

    /// The snapshot for exactly this version, or nothing.
    async fn cached(&self, version: &str) -> Option<Arc<Snapshot>> {
        let held = self.cache.read().await;
        held.as_ref()
            .filter(|(cached, _)| cached == version)
            .map(|(_, snapshot)| Arc::clone(snapshot))
    }

    /// Whatever snapshot there is, however old — what a reader gets while someone else rebuilds.
    async fn any_cached(&self) -> Option<Arc<Snapshot>> {
        self.cache
            .read()
            .await
            .as_ref()
            .map(|(_, snapshot)| Arc::clone(snapshot))
    }

    /// Walk, merge and index every source, and publish the result. The caller holds `rebuilding`.
    async fn rebuild(&self, version: String) -> Result<Arc<Snapshot>, ContentError> {
        let t_load = std::time::Instant::now();
        let sources = self.repo.load_sources().await?;
        let load_ms = t_load.elapsed().as_millis();
        let placements = self.placements.snapshot();
        // A second or more of pure CPU over a full library, and the pod has one CPU, so one async
        // worker: run there, it would hold up every other request until it was done.
        let (walk, search, walk_ms, index_ms) = run_blocking(move || {
            let t_walk = std::time::Instant::now();
            let walk = merge::assemble(&sources, &placements).map_err(ContentError::IndexInvalid)?;
            let walk_ms = t_walk.elapsed().as_millis();
            // The last use of `sources`: every body is still in memory from the walk, and is
            // dropped when this returns.
            let t_index = std::time::Instant::now();
            let search = search::index_of(&sources, &walk);
            Ok::<_, ContentError>((Arc::new(walk), search, walk_ms, t_index.elapsed().as_millis()))
        })
        .await?;
        for warning in &walk.warnings {
            tracing::warn!(?warning, "catalog: content warning");
        }
        tracing::info!(documents = search.len(), %version, load_ms, walk_ms, index_ms, "catalog: search index built");
        let snapshot = Arc::new(Snapshot { walk, search });
        *self.cache.write().await = Some((version, Arc::clone(&snapshot)));
        Ok(snapshot)
    }
}

/// Keep the books a viewer may read; a category left with nothing vanishes with them, the same
/// rule the merge applies to a grouping whose only book lost a slug collision.
fn retain_books(entries: &mut Vec<CatalogEntry>, admits: &dyn Fn(&str) -> bool) {
    entries.retain_mut(|entry| match entry {
        CatalogEntry::Book(book) => admits(&book.slug),
        CatalogEntry::Category(category) => {
            retain_books(&mut category.entries, admits);
            !category.entries.is_empty()
        }
    });
}

#[cfg(test)]
mod tests;
