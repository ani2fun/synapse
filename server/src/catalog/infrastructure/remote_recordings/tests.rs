//! What reaches the forge and what does not. The route's half is `lesson_recordings_it`.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::*;

const REPO: &str = "ani2fun/french-grammar";
const SHA: &str = "0123456789abcdef0123456789abcdef01234567";
const FILE: &str = "01-articles/_assets/dialogue-1.mp3";

/// A cache holding one unpacked commit, with no recording in it.
fn cache(root: &std::path::Path) -> ContentCache {
    let commit = root.join("french").join(SHA);
    std::fs::create_dir_all(commit.join("01-articles")).unwrap();
    std::os::unix::fs::symlink(&commit, root.join("french/current")).unwrap();
    ContentCache::new(root)
}

fn over(server: &MockServer, root: &std::path::Path) -> (RemoteRecordings, SourceRoot) {
    let cache = cache(root);
    let source = SourceRoot::new("french", cache.checkout_of("french")).from_repo(REPO);
    let fetcher = GitHubFetcher::at(server.uri(), "ghp_token", root);
    (RemoteRecordings::new(fetcher, cache), source)
}

async fn forge_answers(server: &MockServer, answer: ResponseTemplate, times: u64) {
    Mock::given(method("GET"))
        .and(path(format!("/repos/{REPO}/contents/{FILE}")))
        .and(query_param("ref", SHA))
        .respond_with(answer)
        .expect(times)
        .mount(server)
        .await;
}

/// Readers who open the same dialogue together cost one download each at most, and everyone
/// after them none.
#[tokio::test]
async fn a_recording_is_fetched_once_and_then_read_from_disk() {
    let server = MockServer::start().await;
    forge_answers(&server, ResponseTemplate::new(200).set_body_bytes(b"sound"), 1).await;
    let root = tempfile::tempdir().unwrap();
    let (recordings, source) = over(&server, root.path());

    recordings.land(&source, FILE).await.unwrap();
    recordings.land(&source, FILE).await.unwrap();

    assert_eq!(std::fs::read(source.root.join(FILE)).unwrap(), b"sound");
}

/// The quota is the sync loop's too, so pressing play again on a broken recording is free.
#[tokio::test]
async fn a_failed_recording_is_not_asked_for_again_at_once() {
    let server = MockServer::start().await;
    forge_answers(&server, ResponseTemplate::new(500), 1).await;
    let root = tempfile::tempdir().unwrap();
    let (recordings, source) = over(&server, root.path());

    let first = recordings.land(&source, FILE).await.unwrap_err();
    let second = recordings.land(&source, FILE).await.unwrap_err();

    assert!(matches!(first, FetchError::Transport(_)), "{first:?}");
    assert_eq!(first, second, "the held answer is the one the forge gave");
}

#[tokio::test(start_paused = true)]
async fn a_hold_ends_after_half_a_minute_or_when_the_forge_says() {
    let root = tempfile::tempdir().unwrap();
    let recordings = RemoteRecordings::new(
        GitHubFetcher::at("http://127.0.0.1:9", "", root.path()),
        ContentCache::new(root.path()),
    );
    recordings.hold("passing".to_owned(), &FetchError::Transport("500".to_owned()));
    recordings.hold("limited".to_owned(), &FetchError::RateLimited { seconds: 600 });

    assert!(recordings.held("passing").is_some());
    tokio::time::advance(HOLD).await;
    assert!(recordings.held("passing").is_none());
    assert!(recordings.held("limited").is_some());
    tokio::time::advance(Duration::from_mins(10)).await;
    assert!(recordings.held("limited").is_none());
}

/// The primary is a full clone on a read-only mount, and a local source is somebody's working
/// copy: a file missing from either does not exist, whatever repository it names.
#[tokio::test]
async fn only_a_checkout_this_server_fetched_is_completed_from_the_forge() {
    let server = MockServer::start().await;
    let root = tempfile::tempdir().unwrap();
    let (recordings, fetched) = over(&server, root.path());
    let clone = tempfile::tempdir().unwrap();

    for source in [
        SourceRoot::new("primary", clone.path()).from_repo(REPO),
        SourceRoot::new("french", fetched.root.clone()),
    ] {
        let error = recordings.land(&source, FILE).await.unwrap_err();
        assert!(matches!(error, FetchError::NotFound(_)), "{error:?}");
    }
    assert!(server.received_requests().await.unwrap().is_empty());
}
