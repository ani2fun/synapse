//! Integration: the sync loop end to end — registry → fetch → unpack → mount → serve.
//!
//! The fetcher and the Postgres registry are faked (each has its own suite); everything below
//! them is real: the cache unpacks a genuine gzipped tar, the filesystem repository walks what
//! lands, and the catalog service resolves URLs through it.
//!
//! The scenario this exists for is the CUTOVER — the window where a book lives both in the
//! monorepo and in its own repository. Getting that wrong is silently destructive, because every
//! readership and progress row is keyed on the lesson path.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::io::Write;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use flate2::Compression;
use flate2::write::GzEncoder;
use synapse_server::catalog::application::{
    Audience, Audiences, CatalogService, ContentFetcher, ContentReader, ContentSourceDraft,
    ContentSourceRecord, ContentSources, FetchError, Fetched, Placements, RegistryError, SpooledArchive,
    SyncOutcome, Viewer,
};
use synapse_server::catalog::domain::content_tree::PRIMARY_SOURCE_ID;
use synapse_server::catalog::infrastructure::{
    ContentCache, ContentSync, FileSystemContentRepository, MountOrder, MountedSources, SourceRoot,
    SyncTrigger, run_content_sync,
};
use synapse_server::identity::domain::Username;
use synapse_server::platform::health::LibraryGate;

// ── fakes ────────────────────────────────────────────────────────────────────

/// An in-memory registry: the SQL is covered by the gated Postgres IT.
#[derive(Default)]
struct FakeRegistry {
    rows: Mutex<Vec<ContentSourceRecord>>,
    /// Answers every `list` with an error, as a database that is away does.
    down: std::sync::atomic::AtomicBool,
}

impl FakeRegistry {
    fn with(record: ContentSourceRecord) -> Self {
        Self {
            rows: Mutex::new(vec![record]),
            down: false.into(),
        }
    }
}

impl ContentSources for FakeRegistry {
    async fn list(&self) -> Result<Vec<ContentSourceRecord>, RegistryError> {
        if self.down.load(std::sync::atomic::Ordering::Relaxed) {
            return Err(RegistryError::StoreFailed("no answer".to_owned()));
        }
        Ok(self.rows.lock().unwrap().clone())
    }
    async fn upsert(&self, _: &ContentSourceDraft) -> Result<ContentSourceRecord, RegistryError> {
        unimplemented!("not exercised here")
    }
    async fn remove(&self, _: &str) -> Result<bool, RegistryError> {
        unimplemented!("not exercised here")
    }
    async fn record_sync(&self, id: &str, outcome: &SyncOutcome) -> Result<(), RegistryError> {
        let mut rows = self.rows.lock().unwrap();
        if let Some(row) = rows.iter_mut().find(|r| r.id == id) {
            match outcome {
                SyncOutcome::Landed(sha) => {
                    row.last_sha = Some(sha.clone());
                    row.last_error = None;
                }
                SyncOutcome::Failed(detail) => row.last_error = Some(detail.clone()),
            }
        }
        Ok(())
    }
    async fn list_readers(&self, _: &str) -> Result<Option<Vec<ContentReader>>, RegistryError> {
        Ok(Some(Vec::new()))
    }
    async fn grant_reader(
        &self,
        _: &str,
        _: &Username,
        _: Option<&str>,
    ) -> Result<Option<ContentReader>, RegistryError> {
        Ok(None)
    }
    async fn revoke_reader(&self, _: &str, _: &Username) -> Result<bool, RegistryError> {
        Ok(false)
    }
}

/// Serves one archive at one commit, and counts how often the archive was actually pulled.
struct FakeFetcher {
    sha: String,
    archive: Vec<u8>,
    pulls: Mutex<usize>,
    /// Where the archive is spooled, as the real fetcher spools into the cache root.
    spool: std::path::PathBuf,
}

impl FakeFetcher {
    fn new(sha: &str, archive: Vec<u8>) -> Self {
        Self {
            sha: sha.to_owned(),
            archive,
            pulls: Mutex::new(0),
            spool: std::env::temp_dir(),
        }
    }

    fn spooling_into(mut self, dir: &Path) -> Self {
        self.spool = dir.to_path_buf();
        self
    }
}

impl ContentFetcher for FakeFetcher {
    async fn fetch(&self, _: &str, _: &str, known_sha: Option<&str>) -> Result<Fetched, FetchError> {
        if known_sha == Some(self.sha.as_str()) {
            return Ok(Fetched::Unchanged);
        }
        *self.pulls.lock().unwrap() += 1;
        Ok(Fetched::Archive {
            sha: self.sha.clone(),
            archive: SpooledArchive::from_bytes(&self.spool, &self.archive).unwrap(),
        })
    }
}

/// A satellite guide repo, as GitHub would ship it: everything under one wrapping directory.
fn guide_archive(slug: &str, body: &str) -> Vec<u8> {
    let mut builder = tar::Builder::new(Vec::new());
    let mut add = |path: &str, content: &str| {
        let mut header = tar::Header::new_gnu();
        header.set_size(content.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder
            .append_data(&mut header, path, content.as_bytes())
            .unwrap();
    };
    add(
        &format!("ani2fun-{slug}-guide-abc1234/book.json"),
        &format!(r#"{{"title":"Java","slug":"{slug}"}}"#),
    );
    add(
        &format!("ani2fun-{slug}-guide-abc1234/01-first-steps/01-what-java-is.md"),
        body,
    );
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(&builder.into_inner().unwrap()).unwrap();
    encoder.finish().unwrap()
}

fn write(path: &Path, content: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, content).unwrap();
}

/// A monorepo holding `programming-languages/` with a `java` book inside it.
fn seed_primary(root: &Path) {
    write(
        &root.join("programming-languages/category.json"),
        r#"{"title": "Programming Languages", "order": 6, "icon": "L"}"#,
    );
    write(
        &root.join("programming-languages/03-java/book.json"),
        r#"{"title": "Java", "slug": "java", "order": 7}"#,
    );
    write(
        &root.join("programming-languages/03-java/01-first-steps/01-what-java-is.md"),
        "---\ntitle: What Java Is\nsummary: s\n---\nFROM THE MONOREPO",
    );
}

fn record(grouping: &[&str]) -> ContentSourceRecord {
    ContentSourceRecord {
        id: "java-guide".to_owned(),
        repo: "ani2fun/java-guide".to_owned(),
        branch: "main".to_owned(),
        grouping: grouping.iter().map(|s| (*s).to_owned()).collect(),
        order: Some(7),
        enabled: true,
        audience: Audience::Public,
        last_sha: None,
        last_synced_at: None,
        last_error: None,
    }
}

/// The URL that must survive the split, byte for byte.
const URL: [&str; 4] = ["programming-languages", "java", "first-steps", "what-java-is"];

fn lesson_path() -> Vec<String> {
    URL.iter().map(|s| (*s).to_owned()).collect()
}

// ── the cutover ──────────────────────────────────────────────────────────────

#[tokio::test]
async fn the_satellite_takes_over_at_the_identical_url_once_the_monorepo_lets_go() {
    let primary = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    seed_primary(primary.path());

    let registry = Arc::new(FakeRegistry::with(record(&["programming-languages"])));
    let fetcher = Arc::new(
        FakeFetcher::new(
            "abc1234",
            guide_archive(
                "java",
                "---\ntitle: What Java Is\nsummary: s\n---\nFROM THE SATELLITE",
            ),
        )
        .spooling_into(cache.path()),
    );
    let mounted = MountedSources::new(vec![SourceRoot::new(PRIMARY_SOURCE_ID, primary.path())]);
    let placements = Placements::default();
    let audiences = Audiences::default();
    let sync = ContentSync::new(
        Arc::clone(&registry),
        Arc::clone(&fetcher),
        ContentCache::new(cache.path()),
        mounted.clone(),
        placements.clone(),
        audiences.clone(),
        MountOrder::pinned(
            vec![SourceRoot::new(PRIMARY_SOURCE_ID, primary.path())],
            Vec::new(),
        ),
    );
    let catalog = CatalogService::with_placements(
        FileSystemContentRepository::mounted(mounted.clone(), true),
        placements.clone(),
    )
    .with_audiences(audiences);

    // ── 1. Register and sync while BOTH copies exist. Nothing may change for readers.
    sync.tick().await;
    let lesson = catalog.lesson(&lesson_path(), &Viewer::Anonymous).await.unwrap();
    assert_eq!(
        lesson.raw, "FROM THE MONOREPO",
        "first source wins: the satellite must not shadow the monorepo mid-migration"
    );

    // The satellite is on disk and verifiable even though it is not the one serving.
    assert!(cache.path().join("java-guide/current/book.json").exists());
    assert_eq!(*fetcher.pulls.lock().unwrap(), 1);
    // The archive was spooled into the cache root and is gone once unpacked: a large book must
    // not leave a second copy of itself on the volume.
    let leftovers: Vec<_> = std::fs::read_dir(cache.path())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with('.'))
        .collect();
    assert!(leftovers.is_empty(), "spool files left behind: {leftovers:?}");

    // ── 2. The monorepo lets go. The satellite takes over at the SAME url.
    std::fs::remove_dir_all(primary.path().join("programming-languages/03-java")).unwrap();
    sync.tick().await;

    let lesson = catalog.lesson(&lesson_path(), &Viewer::Anonymous).await.unwrap();
    assert_eq!(lesson.raw, "FROM THE SATELLITE");
    assert_eq!(lesson.book.title, "Java");
    assert_eq!(
        lesson.prev_path.as_deref(),
        None,
        "the satellite's book starts at this lesson"
    );

    // The category the monorepo still declares keeps its own metadata.
    let index = catalog.index(&Viewer::Anonymous).await.unwrap();
    let category = index
        .entries
        .iter()
        .find(|e| e.slug() == "programming-languages")
        .expect("the grouping survives, declared by the monorepo");
    assert_eq!(category.slug(), "programming-languages");

    // ── 3. An unchanged head must not re-pull the archive.
    sync.tick().await;
    assert_eq!(
        *fetcher.pulls.lock().unwrap(),
        1,
        "the cheap head check is what keeps a 60s cadence affordable"
    );
}

/// A satellite that has never landed is an absent book, never a broken catalog.
#[tokio::test]
async fn a_source_that_cannot_be_fetched_leaves_the_rest_of_the_library_serving() {
    struct Broken;
    impl ContentFetcher for Broken {
        async fn fetch(&self, repo: &str, _: &str, _: Option<&str>) -> Result<Fetched, FetchError> {
            Err(FetchError::NotFound(repo.to_owned()))
        }
    }

    let primary = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    seed_primary(primary.path());

    let registry = Arc::new(FakeRegistry::with(record(&["programming-languages"])));
    let mounted = MountedSources::new(vec![SourceRoot::new(PRIMARY_SOURCE_ID, primary.path())]);
    let placements = Placements::default();
    let sync = ContentSync::new(
        Arc::clone(&registry),
        Arc::new(Broken),
        ContentCache::new(cache.path()),
        mounted.clone(),
        placements.clone(),
        Audiences::default(),
        MountOrder::pinned(
            vec![SourceRoot::new(PRIMARY_SOURCE_ID, primary.path())],
            Vec::new(),
        ),
    );
    let catalog =
        CatalogService::with_placements(FileSystemContentRepository::mounted(mounted, true), placements);

    sync.tick().await;

    // The monorepo's book is untouched...
    assert_eq!(
        catalog
            .lesson(&lesson_path(), &Viewer::Anonymous)
            .await
            .unwrap()
            .raw,
        "FROM THE MONOREPO"
    );
    // ...and the failure is on the row, where an admin will see it.
    let row = registry.list().await.unwrap().into_iter().next().unwrap();
    assert!(row.last_error.is_some(), "the failure must be recorded");
    assert_eq!(row.last_sha, None);
}

/// A forge that is down for a minute must not leave its error on the row for days. The head has
/// usually not moved when it comes back, so the recovery arrives as `Unchanged`, not as an archive.
#[tokio::test]
async fn an_unchanged_answer_clears_the_error_a_passing_outage_left() {
    /// Serves the archive, except while `down`.
    struct Flaky {
        inner: FakeFetcher,
        down: Mutex<bool>,
    }

    impl ContentFetcher for Flaky {
        async fn fetch(&self, repo: &str, branch: &str, known: Option<&str>) -> Result<Fetched, FetchError> {
            if *self.down.lock().unwrap() {
                return Err(FetchError::Transport("503 Service Unavailable".to_owned()));
            }
            self.inner.fetch(repo, branch, known).await
        }
    }

    let primary = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    seed_primary(primary.path());

    let registry = Arc::new(FakeRegistry::with(record(&["programming-languages"])));
    let archive = guide_archive("java", "---\ntitle: What Java Is\nsummary: s\n---\nBODY");
    let fetcher = Arc::new(Flaky {
        inner: FakeFetcher::new("abc1234", archive),
        down: Mutex::new(false),
    });
    let sync = ContentSync::new(
        Arc::clone(&registry),
        Arc::clone(&fetcher),
        ContentCache::new(cache.path()),
        MountedSources::new(vec![SourceRoot::new(PRIMARY_SOURCE_ID, primary.path())]),
        Placements::default(),
        Audiences::default(),
        MountOrder::pinned(
            vec![SourceRoot::new(PRIMARY_SOURCE_ID, primary.path())],
            Vec::new(),
        ),
    );
    sync.tick().await;

    *fetcher.down.lock().unwrap() = true;
    sync.tick().await;
    let row = registry.list().await.unwrap().into_iter().next().unwrap();
    assert!(row.last_error.is_some(), "the outage must be recorded");

    *fetcher.down.lock().unwrap() = false;
    let landed = sync.tick().await;
    let row = registry.list().await.unwrap().into_iter().next().unwrap();
    assert_eq!(row.last_error, None, "the forge answered, so the error is over");
    assert_eq!(row.last_sha.as_deref(), Some("abc1234"));
    assert_eq!(landed, Some(0), "recovering is not new content");
    assert_eq!(
        *fetcher.inner.pulls.lock().unwrap(),
        1,
        "nothing to download again"
    );
}

/// A rate limit is the one failure where retrying on the usual cadence makes things worse: each
/// tick spends a request that cannot succeed, off the quota that is trying to refill. The clock is
/// paused, so the five-minute window is stepped over rather than slept through.
#[tokio::test(start_paused = true)]
async fn a_rate_limited_source_is_left_alone_until_its_window_has_passed() {
    const WINDOW: u64 = 300;

    /// Rate-limits the FIRST fetch and serves the archive on every one after it — so the attempt
    /// count reads back exactly what the loop decided, with no second clock to keep in step.
    struct RateLimitedOnce {
        archive: Vec<u8>,
        attempts: Mutex<usize>,
    }

    impl ContentFetcher for RateLimitedOnce {
        async fn fetch(&self, _: &str, _: &str, _: Option<&str>) -> Result<Fetched, FetchError> {
            let attempt = {
                let mut attempts = self.attempts.lock().unwrap();
                *attempts += 1;
                *attempts
            };
            if attempt == 1 {
                return Err(FetchError::RateLimited { seconds: WINDOW });
            }
            Ok(Fetched::Archive {
                sha: "abc1234".to_owned(),
                archive: SpooledArchive::from_bytes(&std::env::temp_dir(), &self.archive).unwrap(),
            })
        }
    }

    let primary = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    seed_primary(primary.path());

    let registry = Arc::new(FakeRegistry::with(record(&["programming-languages"])));
    let fetcher = Arc::new(RateLimitedOnce {
        archive: guide_archive(
            "java",
            "---\ntitle: What Java Is\nsummary: s\n---\nFROM THE SATELLITE",
        ),
        attempts: Mutex::new(0),
    });
    let mounted = MountedSources::new(vec![SourceRoot::new(PRIMARY_SOURCE_ID, primary.path())]);
    let sync = ContentSync::new(
        Arc::clone(&registry),
        Arc::clone(&fetcher),
        ContentCache::new(cache.path()),
        mounted,
        Placements::default(),
        Audiences::default(),
        MountOrder::pinned(
            vec![SourceRoot::new(PRIMARY_SOURCE_ID, primary.path())],
            Vec::new(),
        ),
    );

    // ── 1. The forge says the quota is spent, with WINDOW seconds to go.
    sync.tick().await;
    assert_eq!(*fetcher.attempts.lock().unwrap(), 1);
    let row = registry.list().await.unwrap().into_iter().next().unwrap();
    assert_eq!(
        row.last_error.as_deref(),
        Some("rate limited, resets in 300s"),
        "backing off must not cost the admin the reason"
    );

    // ── 2. The next tick falls inside the window. The source must be skipped outright.
    sync.tick().await;
    assert_eq!(
        *fetcher.attempts.lock().unwrap(),
        1,
        "refetching inside the window is what keeps a throttled source throttled"
    );
    assert!(!cache.path().join("java-guide/current").exists());

    // ── 3. The window passes. One tick, one fetch, and the satellite lands.
    tokio::time::advance(Duration::from_secs(WINDOW + 1)).await;
    sync.tick().await;
    assert_eq!(
        *fetcher.attempts.lock().unwrap(),
        2,
        "the hold expires on its own — nothing else prompts the retry"
    );
    let row = registry.list().await.unwrap().into_iter().next().unwrap();
    assert_eq!(row.last_sha.as_deref(), Some("abc1234"));
    assert_eq!(row.last_error, None);
    assert!(cache.path().join("java-guide/current/book.json").exists());
}

/// Fetching can take minutes, and the answer to "who may read this" is already known when it
/// starts. A source an admin has just made private must not stay public until the download ends.
#[tokio::test]
async fn an_audience_is_published_before_anything_is_fetched() {
    struct Watching {
        audiences: Audiences,
        private_while_fetching: Mutex<Option<bool>>,
    }
    impl ContentFetcher for Watching {
        async fn fetch(&self, _: &str, _: &str, _: Option<&str>) -> Result<Fetched, FetchError> {
            let private = self.audiences.of("java-guide").is_private();
            *self.private_while_fetching.lock().unwrap() = Some(private);
            Ok(Fetched::Unchanged)
        }
    }

    let cache = tempfile::tempdir().unwrap();
    let mut private = record(&["programming-languages"]);
    private.audience = Audience::Private {
        readers: std::collections::BTreeSet::new(),
    };
    // What the previous tick left behind: the same source, public.
    let audiences = Audiences::default();
    audiences.publish(std::iter::once(("java-guide".to_owned(), Audience::Public)).collect());
    let fetcher = Arc::new(Watching {
        audiences: audiences.clone(),
        private_while_fetching: Mutex::new(None),
    });
    let sync = ContentSync::new(
        Arc::new(FakeRegistry::with(private)),
        Arc::clone(&fetcher),
        ContentCache::new(cache.path()),
        MountedSources::new(Vec::new()),
        Placements::default(),
        audiences,
        MountOrder::pinned(Vec::new(), Vec::new()),
    );
    sync.tick().await;
    assert_eq!(*fetcher.private_while_fetching.lock().unwrap(), Some(true));
}

// ── what a failure costs ─────────────────────────────────────────────────────

/// Serves one commit, whose archive is whatever `archive` holds, and counts every pull. The head
/// moves when a test says so.
struct Moving {
    head: Mutex<(String, Vec<u8>)>,
    attempts: Mutex<usize>,
    pulls: Mutex<usize>,
}

impl Moving {
    fn at(sha: &str, archive: Vec<u8>) -> Self {
        Self {
            head: Mutex::new((sha.to_owned(), archive)),
            attempts: Mutex::new(0),
            pulls: Mutex::new(0),
        }
    }

    fn moves_to(&self, sha: &str, archive: Vec<u8>) {
        *self.head.lock().unwrap() = (sha.to_owned(), archive);
    }
}

impl ContentFetcher for Moving {
    async fn fetch(&self, _: &str, _: &str, known: Option<&str>) -> Result<Fetched, FetchError> {
        *self.attempts.lock().unwrap() += 1;
        let (sha, archive) = self.head.lock().unwrap().clone();
        if known == Some(sha.as_str()) {
            return Ok(Fetched::Unchanged);
        }
        *self.pulls.lock().unwrap() += 1;
        Ok(Fetched::Archive {
            sha,
            archive: SpooledArchive::from_bytes(&std::env::temp_dir(), &archive).unwrap(),
        })
    }
}

fn sync_over<F: ContentFetcher>(
    registry: &Arc<FakeRegistry>,
    fetcher: &Arc<F>,
    cache: &Path,
) -> ContentSync<FakeRegistry, F> {
    ContentSync::new(
        Arc::clone(registry),
        Arc::clone(fetcher),
        ContentCache::new(cache),
        MountedSources::new(Vec::new()),
        Placements::default(),
        Audiences::default(),
        MountOrder::pinned(Vec::new(), Vec::new()),
    )
}

/// An archive the cache refuses was downloaded again on every tick, a gigabyte at a time for the
/// largest. The same commit is refused the same way, so it is pulled once; a new commit is pulled.
#[tokio::test]
async fn a_refused_archive_is_not_downloaded_again_until_the_branch_moves() {
    let cache = tempfile::tempdir().unwrap();
    let registry = Arc::new(FakeRegistry::with(record(&[])));
    let fetcher = Arc::new(Moving::at("bad1234", b"not a gzip archive".to_vec()));
    let sync = sync_over(&registry, &fetcher, cache.path());

    for _ in 0..3 {
        sync.tick().await;
    }
    assert_eq!(*fetcher.pulls.lock().unwrap(), 1);
    assert_eq!(
        *fetcher.attempts.lock().unwrap(),
        3,
        "the cheap head check still runs"
    );
    let row = registry.list().await.unwrap().into_iter().next().unwrap();
    assert!(
        row.last_error
            .as_deref()
            .unwrap_or_default()
            .starts_with("unreadable archive"),
        "{row:?}"
    );

    fetcher.moves_to(
        "good567",
        guide_archive("java", "---\ntitle: What Java Is\nsummary: s\n---\nFIXED"),
    );
    sync.tick().await;
    assert_eq!(*fetcher.pulls.lock().unwrap(), 2);
    let row = registry.list().await.unwrap().into_iter().next().unwrap();
    assert_eq!(row.last_sha.as_deref(), Some("good567"));
    assert_eq!(row.last_error, None);
}

/// A source that keeps failing is asked less and less often — at minutes 0, 1, 3 and 7 of ten —
/// and a requested sync asks at once.
#[tokio::test(start_paused = true)]
async fn a_failing_source_waits_longer_each_time_and_a_requested_sync_asks_at_once() {
    struct Missing(Mutex<usize>);
    impl ContentFetcher for Missing {
        async fn fetch(&self, repo: &str, _: &str, _: Option<&str>) -> Result<Fetched, FetchError> {
            *self.0.lock().unwrap() += 1;
            Err(FetchError::NotFound(repo.to_owned()))
        }
    }

    let cache = tempfile::tempdir().unwrap();
    let registry = Arc::new(FakeRegistry::with(record(&[])));
    let fetcher = Arc::new(Missing(Mutex::new(0)));
    let sync = sync_over(&registry, &fetcher, cache.path());

    let mut asked_at = Vec::new();
    for minute in 0..=10 {
        let before = *fetcher.0.lock().unwrap();
        sync.tick().await;
        if *fetcher.0.lock().unwrap() > before {
            asked_at.push(minute);
        }
        tokio::time::advance(Duration::from_mins(1)).await;
    }
    assert_eq!(asked_at, vec![0, 1, 3, 7]);

    sync.forgive();
    sync.tick().await;
    assert_eq!(*fetcher.0.lock().unwrap(), 5);
}

/// Runs the loop until `library` opens, with an indexer that notes, each time it is asked, whether
/// the instance was already taking traffic.
async fn opened_by<F: ContentFetcher + 'static>(
    sync: ContentSync<FakeRegistry, F>,
    library: &LibraryGate,
    trigger: &SyncTrigger,
) -> Vec<bool> {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let index = {
        let (seen, library) = (Arc::clone(&seen), library.clone());
        move || {
            let (seen, library) = (Arc::clone(&seen), library.clone());
            async move {
                // Long enough that an instance which does not wait for its index is caught.
                tokio::time::sleep(Duration::from_secs(5)).await;
                seen.lock().unwrap().push(library.is_open());
            }
        }
    };
    let running = run_content_sync(
        sync,
        Duration::from_mins(1),
        Arc::clone(trigger),
        library.clone(),
        index,
    );
    let opened = async {
        while !library.is_open() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    tokio::select! { () = running => {}, () = opened => {} }
    seen.lock().unwrap().clone()
}

/// An instance takes traffic once it has the books and their index, not before: until then the one
/// it replaces serves them, and here the first reader would wait for the index (RS018).
#[tokio::test(start_paused = true)]
async fn the_library_opens_once_its_books_are_mounted_and_indexed() {
    let cache = tempfile::tempdir().unwrap();
    let registry = Arc::new(FakeRegistry::with(record(&["programming-languages"])));
    let fetcher = Arc::new(FakeFetcher::new(
        "sha1",
        guide_archive("java", "FROM THE SATELLITE"),
    ));
    let library = LibraryGate::shut_for(Duration::from_mins(3));

    let sync = sync_over(&registry, &fetcher, cache.path());
    let open_while_indexing = opened_by(sync, &library, &SyncTrigger::default()).await;

    assert_eq!(open_while_indexing, [false]);
    assert!(cache.path().join("java-guide/current/book.json").exists());
}

/// A database that is away for a moment says nothing about which books there are.
#[tokio::test(start_paused = true)]
async fn a_registry_that_cannot_be_read_does_not_open_the_library() {
    let cache = tempfile::tempdir().unwrap();
    let registry = Arc::new(FakeRegistry::with(record(&["programming-languages"])));
    registry.down.store(true, std::sync::atomic::Ordering::Relaxed);
    let fetcher = Arc::new(FakeFetcher::new(
        "sha1",
        guide_archive("java", "FROM THE SATELLITE"),
    ));
    let library = LibraryGate::shut_for(Duration::from_mins(3));
    let sync = sync_over(&registry, &fetcher, cache.path());
    let back = async {
        tokio::time::sleep(Duration::from_secs(30)).await;
        assert!(!library.is_open());
        registry.down.store(false, std::sync::atomic::Ordering::Relaxed);
    };

    let trigger = SyncTrigger::default();
    let (open_while_indexing, ()) = tokio::join!(opened_by(sync, &library, &trigger), back);

    assert_eq!(
        open_while_indexing,
        [false, false],
        "it opened on the second tick"
    );
}

/// One book that cannot be fetched is an absent book. It must not keep the others from readers.
#[tokio::test(start_paused = true)]
async fn a_source_that_fails_does_not_keep_the_library_shut() {
    struct Broken;
    impl ContentFetcher for Broken {
        async fn fetch(&self, repo: &str, _: &str, _: Option<&str>) -> Result<Fetched, FetchError> {
            Err(FetchError::NotFound(repo.to_owned()))
        }
    }
    let cache = tempfile::tempdir().unwrap();
    let registry = Arc::new(FakeRegistry::with(record(&["programming-languages"])));
    let library = LibraryGate::shut_for(Duration::from_mins(3));

    let sync = sync_over(&registry, &Arc::new(Broken), cache.path());
    let open_while_indexing = opened_by(sync, &library, &SyncTrigger::default()).await;

    assert_eq!(open_while_indexing, [false], "one tick was enough");
}
