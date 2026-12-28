//! The use cases over an instrumented in-memory repo.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::Semaphore;

use super::*;
use crate::catalog::domain::content_tree::{BookMeta, ContentEntry, PRIMARY_SOURCE_ID, SourceTree};
use crate::catalog::domain::lesson::BookVersion;
use crate::identity::domain::Username;

// ── the instrumented stub ─────────────────────────────────────────────────────

#[derive(Default)]
struct StubRepo {
    version: Mutex<String>,
    tree: Vec<ContentEntry>,
    files: BTreeMap<String, String>,
    loads: AtomicUsize,
    reads: AtomicUsize,
    /// What `book_version` answers, and which sources it was asked about.
    book: Option<BookVersion>,
    versions_asked: Mutex<Vec<String>>,
    /// When set, `load_sources` waits for a permit — which lets a test hold one rebuild open and
    /// watch what the readers arriving during it actually do. Without it the stub returns so fast
    /// that a "concurrent" test would pass whether or not anything is single-flighted.
    gate: Option<Arc<Semaphore>>,
    /// When set, `load_sources` fails, as a checkout that cannot be read does.
    broken: AtomicBool,
}

impl StubRepo {
    fn bump_version(&self, v: &str) {
        v.clone_into(&mut self.version.lock().unwrap());
    }
}

impl ContentRepository for StubRepo {
    async fn content_version(&self) -> String {
        self.version.lock().unwrap().clone()
    }

    async fn load_sources(&self) -> Result<Vec<SourceTree>, ContentError> {
        self.loads.fetch_add(1, Ordering::SeqCst);
        if let Some(gate) = &self.gate {
            gate.acquire().await.expect("gate closed").forget();
        }
        if self.broken.load(Ordering::SeqCst) {
            return Err(ContentError::Io("the checkout cannot be read".to_owned()));
        }
        Ok(vec![SourceTree {
            id: PRIMARY_SOURCE_ID.to_owned(),
            book_meta: None,
            category_meta: None,
            children: self.tree.clone(),
            unreadable: Vec::new(),
        }])
    }

    async fn read_lesson(&self, _source_id: &str, path: &str) -> Result<String, ContentError> {
        self.reads.fetch_add(1, Ordering::SeqCst);
        self.files
            .get(path)
            .cloned()
            .ok_or_else(|| ContentError::NotFound(path.to_owned()))
    }

    async fn book_version(&self, source_id: &str) -> Option<BookVersion> {
        self.versions_asked.lock().unwrap().push(source_id.to_owned());
        self.book.clone()
    }
}

fn file(name: &str, content: &str) -> ContentEntry {
    ContentEntry::File {
        name: name.to_owned(),
        content: content.to_owned(),
    }
}

fn dir(name: &str, children: Vec<ContentEntry>) -> ContentEntry {
    ContentEntry::Dir {
        name: name.to_owned(),
        book_meta: None,
        category_meta: None,
        children,
    }
}

fn book_dir(name: &str, children: Vec<ContentEntry>) -> ContentEntry {
    ContentEntry::Dir {
        name: name.to_owned(),
        book_meta: Some(BookMeta::default()),
        category_meta: None,
        children,
    }
}

/// `learn/dsa` book: `01-intro.md`, then chapter `02-lists/{01-singly,02-doubly}.md` —
/// plus real file contents keyed by full paths, the way the FS adapter will key them.
fn fixture() -> StubRepo {
    let tree = vec![dir(
        "01-learn",
        vec![book_dir(
            "02-dsa",
            vec![
                // The tree carries the intro's body too: the search index reads bodies from the
                // walked tree, while `read_lesson` reads the file map below.
                file("01-intro.md", "# Intro\nwelcome"),
                dir(
                    "02-lists",
                    vec![file("01-singly.md", ""), file("02-doubly.md", "")],
                ),
            ],
        )],
    )];
    let files = BTreeMap::from([
        (
            "01-learn/02-dsa/01-intro.md".to_owned(),
            "# Intro\nwelcome".to_owned(),
        ),
        (
            "01-learn/02-dsa/02-lists/01-singly.md".to_owned(),
            "---\ntitle: Singly\nkind: problem\n---\nbody".to_owned(),
        ),
        (
            "01-learn/02-dsa/02-lists/01-singly.editorial.md".to_owned(),
            "the editorial".to_owned(),
        ),
        (
            // One sample case + one hidden judge case — the sidecar the judge reads in full.
            "01-learn/02-dsa/02-lists/01-singly.tests.json".to_owned(),
            r#"{"args":[{"id":"n","label":"n","type":"int"}],"cases":[
                {"args":{"n":"1"},"expected":"a","sample":true},
                {"args":{"n":"2"},"expected":"hidden"}
            ]}"#
            .to_owned(),
        ),
        (
            "01-learn/02-dsa/02-lists/02-doubly.md".to_owned(),
            "doubly body".to_owned(),
        ),
        // A ```d2 boards walkthrough, drawn beside the lessons that show it.
        (
            "01-learn/02-dsa/02-lists/_d2/url-shortener/boards.json".to_owned(),
            r#"{"generator":1,"source":"76e32334","root":"root","boards":[],"warnings":[]}"#.to_owned(),
        ),
        (
            "01-learn/02-dsa/02-lists/_d2/url-shortener/container.svg".to_owned(),
            "<svg>container</svg>".to_owned(),
        ),
    ]);
    StubRepo {
        version: Mutex::new("v1".to_owned()),
        tree,
        files,
        ..StubRepo::default()
    }
}

fn path(segments: &[&str]) -> Vec<String> {
    segments.iter().map(|s| (*s).to_owned()).collect()
}

// ── index & cache ─────────────────────────────────────────────────────────────

#[tokio::test]
async fn index_walks_the_tree() {
    let service = CatalogService::new(fixture());
    let index = service.index(&Viewer::Anonymous).await.unwrap();
    assert_eq!(index.entries.len(), 1);
    assert_eq!(index.entries[0].slug(), "learn");
}

#[tokio::test]
async fn index_rebuilds_only_when_the_version_moves() {
    let service = CatalogService::new(fixture());
    service.index(&Viewer::Anonymous).await.unwrap();
    service.index(&Viewer::Anonymous).await.unwrap();
    assert_eq!(service.repo.loads.load(Ordering::SeqCst), 1);
    service.repo.bump_version("v2");
    service.index(&Viewer::Anonymous).await.unwrap();
    assert_eq!(service.repo.loads.load(Ordering::SeqCst), 2);
}

/// A deploy and a push each used to make one reader wait while the whole library was indexed. The
/// sync loop does it now, and a refresh with nothing new to index costs no walk.
#[tokio::test]
async fn after_a_refresh_no_reader_builds_the_index() {
    let service = CatalogService::new(fixture());
    service.refresh().await;
    service.index(&Viewer::Anonymous).await.unwrap();
    assert_eq!(service.repo.loads.load(Ordering::SeqCst), 1);

    service.repo.bump_version("v2");
    service.refresh().await;
    service.refresh().await;
    service.index(&Viewer::Anonymous).await.unwrap();
    assert_eq!(service.repo.loads.load(Ordering::SeqCst), 2);
}

/// A version that fails to build leaves readers on the last good catalog, and is walked once,
/// not once per request.
#[tokio::test]
async fn a_failed_rebuild_keeps_the_last_good_catalog_and_is_walked_once() {
    let service = CatalogService::new(fixture());
    service.index(&Viewer::Anonymous).await.unwrap();
    service.repo.broken.store(true, Ordering::SeqCst);
    service.repo.bump_version("v2");

    for _ in 0..3 {
        let index = service.index(&Viewer::Anonymous).await.unwrap();
        assert_eq!(index.entries[0].slug(), "learn");
    }
    assert_eq!(service.repo.loads.load(Ordering::SeqCst), 2);
}

/// With nothing to fall back on the failure is the answer — and it is retried after a minute,
/// because a failure can be passing.
#[tokio::test(start_paused = true)]
async fn a_failed_version_is_walked_again_after_a_minute() {
    let service = CatalogService::new(fixture());
    service.repo.broken.store(true, Ordering::SeqCst);
    assert!(service.index(&Viewer::Anonymous).await.is_err());
    assert!(service.index(&Viewer::Anonymous).await.is_err());
    assert_eq!(service.repo.loads.load(Ordering::SeqCst), 1);

    service.repo.broken.store(false, Ordering::SeqCst);
    tokio::time::advance(RETRY_FAILED).await;
    assert!(service.index(&Viewer::Anonymous).await.is_ok());
    assert_eq!(service.repo.loads.load(Ordering::SeqCst), 2);
}

/// The behaviour this exists for: readers arriving while the index is being rebuilt get the
/// PREVIOUS snapshot immediately, and only one rebuild runs.
///
/// Before, each of them ran a full rebuild of its own — correct, because the walk is idempotent,
/// and wasteful in proportion to how many readers arrived. Measured against the real catalog:
/// five concurrent readers, five rebuilds, on a pod with one CPU.
#[tokio::test]
async fn readers_during_a_rebuild_get_the_previous_snapshot_and_do_not_rebuild() {
    let gate = Arc::new(Semaphore::new(1)); // one permit: the warm-up build passes straight through
    let mut repo = fixture();
    repo.gate = Some(Arc::clone(&gate));
    let service = Arc::new(CatalogService::new(repo));

    service.index(&Viewer::Anonymous).await.unwrap();
    assert_eq!(service.repo.loads.load(Ordering::SeqCst), 1, "warm-up");

    // Invalidate. The gate is empty now, so whoever rebuilds next parks inside `load_sources`.
    service.repo.bump_version("v2");
    let building = tokio::spawn({
        let service = Arc::clone(&service);
        async move { service.index(&Viewer::Anonymous).await }
    });
    while service.repo.loads.load(Ordering::SeqCst) < 2 {
        tokio::task::yield_now().await;
    }

    // Four readers arrive mid-rebuild. Each must return the stale snapshot rather than queue
    // behind the rebuild or start one — so `loads` must not move.
    for _ in 0..4 {
        service
            .index(&Viewer::Anonymous)
            .await
            .expect("a reader mid-rebuild is served, not blocked");
    }
    assert_eq!(
        service.repo.loads.load(Ordering::SeqCst),
        2,
        "four readers during a rebuild must add no loads of their own"
    );

    gate.add_permits(1);
    building.await.unwrap().unwrap();
    assert_eq!(
        service.repo.loads.load(Ordering::SeqCst),
        2,
        "and the rebuild was the only one"
    );
}

/// The one case that must still wait: nothing has ever been built, so there is no stale snapshot
/// to hand back. A reader arriving then queues rather than being told the catalog is empty.
#[tokio::test]
async fn a_cold_start_waits_for_the_first_build_rather_than_serving_nothing() {
    let gate = Arc::new(Semaphore::new(0)); // the FIRST build parks
    let mut repo = fixture();
    repo.gate = Some(Arc::clone(&gate));
    let service = Arc::new(CatalogService::new(repo));

    let first = tokio::spawn({
        let service = Arc::clone(&service);
        async move { service.index(&Viewer::Anonymous).await }
    });
    while service.repo.loads.load(Ordering::SeqCst) < 1 {
        tokio::task::yield_now().await;
    }
    let second = tokio::spawn({
        let service = Arc::clone(&service);
        async move { service.index(&Viewer::Anonymous).await }
    });

    gate.add_permits(1);
    first.await.unwrap().unwrap();
    second
        .await
        .unwrap()
        .expect("the queued reader gets the first build, not an error");
    assert_eq!(
        service.repo.loads.load(Ordering::SeqCst),
        1,
        "the second reader waited for the first build instead of starting its own"
    );
}

// ── lessons ───────────────────────────────────────────────────────────────────

#[tokio::test]
async fn lesson_resolves_the_mirror_path_and_reads_the_file_path() {
    let service = CatalogService::new(fixture());
    let lesson = service
        .lesson(&path(&["learn", "dsa", "intro"]), &Viewer::Anonymous)
        .await
        .unwrap();
    assert_eq!(lesson.lesson.slug, "intro");
    assert_eq!(lesson.frontmatter.title, "Intro");
    assert_eq!(lesson.raw, "# Intro\nwelcome");
    assert_eq!(lesson.prev_path, None);
    assert_eq!(lesson.next_path.as_deref(), Some("lists/singly"));
    assert_eq!(lesson.editorial, None);
}

#[tokio::test]
async fn a_lesson_carries_the_commit_of_the_source_it_was_read_from() {
    let book = BookVersion {
        commit: "b962f394a9107db4d5d811c75036907c2d25a53d".to_owned(),
        repo: Some("ani2fun/java-guide".to_owned()),
    };
    let service = CatalogService::new(StubRepo {
        book: Some(book.clone()),
        ..fixture()
    });
    let lesson = service
        .lesson(&path(&["learn", "dsa", "intro"]), &Viewer::Anonymous)
        .await
        .unwrap();
    assert_eq!(lesson.version, Some(book));
    assert_eq!(*service.repo.versions_asked.lock().unwrap(), [PRIMARY_SOURCE_ID]);
}

#[tokio::test]
async fn a_source_with_no_commit_on_disk_gives_a_lesson_no_version() {
    let service = CatalogService::new(fixture());
    let lesson = service
        .lesson(&path(&["learn", "dsa", "intro"]), &Viewer::Anonymous)
        .await
        .unwrap();
    assert_eq!(lesson.version, None);
}

#[tokio::test]
async fn prev_next_cross_chapter_boundaries_and_end_empty() {
    let service = CatalogService::new(fixture());
    let last = service
        .lesson(&path(&["learn", "dsa", "lists", "doubly"]), &Viewer::Anonymous)
        .await
        .unwrap();
    assert_eq!(last.prev_path.as_deref(), Some("lists/singly"));
    assert_eq!(last.next_path, None);
}

#[tokio::test]
async fn problem_lessons_join_their_editorial_sidecar() {
    let service = CatalogService::new(fixture());
    let lesson = service
        .lesson(&path(&["learn", "dsa", "lists", "singly"]), &Viewer::Anonymous)
        .await
        .unwrap();
    assert_eq!(lesson.frontmatter.kind.as_deref(), Some("problem"));
    assert_eq!(lesson.editorial.as_deref(), Some("the editorial"));
}

#[tokio::test]
async fn problem_lessons_serve_only_their_sample_tests() {
    let service = CatalogService::new(fixture());
    let lesson = service
        .lesson(&path(&["learn", "dsa", "lists", "singly"]), &Viewer::Anonymous)
        .await
        .unwrap();
    let tests = lesson.sample_tests.expect("a problem with a .tests.json sidecar");
    assert_eq!(tests.cases.len(), 1, "only the sample case is served");
    assert_eq!(tests.cases[0].args["n"], "1");
    assert!(!tests.cases[0].sample, "the served marker is cleared");
    // The hidden judge case (and its expected output) never reaches the payload.
    assert!(
        tests
            .cases
            .iter()
            .all(|c| c.expected.as_deref() != Some("hidden"))
    );
}

#[tokio::test]
async fn non_problem_lessons_have_no_sample_tests() {
    let service = CatalogService::new(fixture());
    let lesson = service
        .lesson(&path(&["learn", "dsa", "intro"]), &Viewer::Anonymous)
        .await
        .unwrap();
    assert_eq!(lesson.sample_tests, None);
}

#[tokio::test]
async fn lesson_bodies_are_reread_every_call() {
    let service = CatalogService::new(fixture());
    service
        .lesson(&path(&["learn", "dsa", "intro"]), &Viewer::Anonymous)
        .await
        .unwrap();
    service
        .lesson(&path(&["learn", "dsa", "intro"]), &Viewer::Anonymous)
        .await
        .unwrap();
    assert_eq!(service.repo.reads.load(Ordering::SeqCst), 2);
    assert_eq!(service.repo.loads.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn bad_paths_are_not_found() {
    let service = CatalogService::new(fixture());
    for bad in [
        path(&[]),
        path(&["learn", "../etc", "x"]),
        path(&["learn", "dsa", "lists"]),
        path(&["learn", "dsa", "missing"]),
    ] {
        assert!(
            matches!(
                service.lesson(&bad, &Viewer::Anonymous).await,
                Err(ContentError::NotFound(_))
            ),
            "expected NotFound for {bad:?}"
        );
    }
}

#[tokio::test]
async fn convention_violations_surface_as_index_invalid() {
    let repo = StubRepo {
        version: Mutex::new("v1".to_owned()),
        tree: vec![
            book_dir("01-dsa", vec![file("a.md", "")]),
            book_dir("02-dsa", vec![file("a.md", "")]),
        ],
        ..StubRepo::default()
    };
    let service = CatalogService::new(repo);
    assert!(matches!(
        service.index(&Viewer::Anonymous).await,
        Err(ContentError::IndexInvalid(_))
    ));
}

// ── who may read ──────────────────────────────────────────────────────────────

fn reader(raw: &str) -> Viewer {
    Viewer::User(Username::parse(raw).unwrap())
}

/// The fixture's one source, served to `ada` alone.
fn private_to_ada() -> CatalogService<StubRepo> {
    let audiences = Audiences::pinned(BTreeMap::from([(
        PRIMARY_SOURCE_ID.to_owned(),
        Audience::Private {
            readers: std::collections::BTreeSet::from([Username::parse("ada").unwrap()]),
        },
    )]));
    CatalogService::new(fixture()).with_audiences(audiences)
}

#[tokio::test]
async fn a_public_book_never_asks_who_is_reading() {
    let service = CatalogService::new(fixture());
    assert!(
        !service
            .restricts(&path(&["learn", "dsa", "intro"]))
            .await
            .unwrap()
    );
    // A path that resolves to nothing is not restricted either: it 404s in `lesson`, as it did.
    assert!(
        !service
            .restricts(&path(&["learn", "dsa", "missing"]))
            .await
            .unwrap()
    );
    let anonymous = service.index(&Viewer::Anonymous).await.unwrap();
    let named = service.index(&reader("ada")).await.unwrap();
    assert_eq!(anonymous, named, "a public catalog reads the same to everyone");
    assert!(service.private_books().await.unwrap().is_empty());
}

#[tokio::test]
async fn a_private_book_is_refused_typed_and_the_refusal_says_whether_signing_in_would_help() {
    let service = private_to_ada();
    let lesson = path(&["learn", "dsa", "intro"]);
    assert!(service.restricts(&lesson).await.unwrap());

    assert_eq!(
        service.lesson(&lesson, &Viewer::Anonymous).await.unwrap_err(),
        ContentError::Forbidden {
            book: "dsa".to_owned(),
            anonymous: true,
        }
    );
    assert_eq!(
        service.lesson(&lesson, &reader("bob")).await.unwrap_err(),
        ContentError::Forbidden {
            book: "dsa".to_owned(),
            anonymous: false,
        }
    );
    assert_eq!(
        service.lesson(&lesson, &reader("ada")).await.unwrap().raw,
        "# Intro\nwelcome"
    );
    // Refusing costs no body read — the check sits before the repository is touched.
    assert_eq!(service.repo.reads.load(Ordering::SeqCst), 1);
    // Nor a version read: a refused reader learns nothing about the book's commit either.
    assert_eq!(service.repo.versions_asked.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_private_book_is_absent_from_the_index_the_sitemap_and_search_for_everyone_else() {
    let service = private_to_ada();

    let anonymous = service.index(&Viewer::Anonymous).await.unwrap();
    assert!(
        anonymous.entries.is_empty(),
        "the category emptied by the pruned book goes with it"
    );
    let bob = service.index(&reader("bob")).await.unwrap();
    assert!(bob.entries.is_empty());
    let ada = service.index(&reader("ada")).await.unwrap();
    assert_eq!(ada.entries.len(), 1);
    assert_eq!(service.private_books().await.unwrap(), vec!["dsa".to_owned()]);

    assert!(
        service.all_lesson_paths().await.unwrap().is_empty(),
        "a crawler is nobody's reader"
    );

    assert!(
        service
            .search("welcome", 10, &Viewer::Anonymous, None)
            .await
            .unwrap()
            .is_empty()
    );
    assert!(
        service
            .search("welcome", 10, &reader("bob"), None)
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        service
            .search("welcome", 10, &reader("ada"), None)
            .await
            .unwrap()
            .len(),
        1
    );
}

/// A book scope narrows what the audience already admits; it never widens it. Scoping to a
/// private book is not a way in, and a scope naming a book nobody holds is an empty answer.
#[tokio::test]
async fn a_book_scope_composes_with_the_audience_rather_than_replacing_it() {
    let service = private_to_ada();

    let scoped = |viewer: Viewer, book: &'static str| {
        let service = &service;
        async move {
            service
                .search("welcome", 10, &viewer, Some(book))
                .await
                .unwrap()
                .len()
        }
    };
    assert_eq!(scoped(reader("ada"), "dsa").await, 1);
    assert_eq!(scoped(reader("ada"), "another-book").await, 0);
    assert_eq!(scoped(reader("bob"), "dsa").await, 0, "a scope is not a way in");
    assert_eq!(scoped(Viewer::Anonymous, "dsa").await, 0);
}

#[tokio::test]
async fn a_reader_granted_after_the_snapshot_was_built_is_admitted_without_a_rebuild() {
    let audiences = Audiences::pinned(BTreeMap::new());
    let service = CatalogService::new(fixture()).with_audiences(audiences.clone());
    let lesson = path(&["learn", "dsa", "intro"]);
    service.lesson(&lesson, &Viewer::Anonymous).await.unwrap();

    // The registry changes its mind — no content moved, so the snapshot is the same one.
    audiences.publish(BTreeMap::from([(
        PRIMARY_SOURCE_ID.to_owned(),
        Audience::Private {
            readers: std::collections::BTreeSet::from([Username::parse("ada").unwrap()]),
        },
    )]));
    assert!(matches!(
        service.lesson(&lesson, &Viewer::Anonymous).await,
        Err(ContentError::Forbidden { anonymous: true, .. })
    ));
    assert!(service.lesson(&lesson, &reader("ada")).await.is_ok());
    assert_eq!(
        service.repo.loads.load(Ordering::SeqCst),
        1,
        "audiences are not version-gated"
    );
}

#[tokio::test]
async fn a_placement_change_rebuilds_the_tree_without_a_content_change() {
    let placements = Placements::default();
    let service = CatalogService::with_placements(fixture(), placements.clone());
    service.index(&Viewer::Anonymous).await.unwrap();
    assert_eq!(service.repo.loads.load(Ordering::SeqCst), 1);

    // The panel moves a source. Nothing in any repository moved.
    placements.publish(vec![crate::catalog::domain::merge::Placement {
        source_id: "somewhere".to_owned(),
        grouping: vec!["study-notes".to_owned()],
        order: Some(1),
    }]);
    service.index(&Viewer::Anonymous).await.unwrap();
    assert_eq!(
        service.repo.loads.load(Ordering::SeqCst),
        2,
        "a new placement is a new tree"
    );

    // The same placements again are the same key: no rebuild.
    service.index(&Viewer::Anonymous).await.unwrap();
    assert_eq!(service.repo.loads.load(Ordering::SeqCst), 2);
}

/// What the per-reader stores ask before they write: the lesson exists and its book admits this
/// reader. Answered from the walk alone, without reading a lesson body.
#[tokio::test]
async fn a_lesson_admits_only_readers_who_may_open_it_and_reads_no_body() {
    let lesson = path(&["learn", "dsa", "intro"]);
    let public = CatalogService::new(fixture());
    assert!(public.admits_lesson(&lesson, &reader("bob")).await.unwrap());
    assert!(public.admits_lesson(&lesson, &Viewer::Anonymous).await.unwrap());
    assert!(
        !public
            .admits_lesson(&path(&["learn", "dsa", "missing"]), &reader("bob"))
            .await
            .unwrap()
    );
    assert!(
        !public
            .admits_lesson(&path(&["learn", "..", "intro"]), &reader("bob"))
            .await
            .unwrap()
    );
    assert!(!public.admits_lesson(&[], &reader("bob")).await.unwrap());

    let private = private_to_ada();
    assert!(private.admits_lesson(&lesson, &reader("ada")).await.unwrap());
    assert!(!private.admits_lesson(&lesson, &reader("bob")).await.unwrap());
    assert!(!private.admits_lesson(&lesson, &Viewer::Anonymous).await.unwrap());
    assert_eq!(private.repo.reads.load(Ordering::SeqCst), 0);
}
