//! Integration: a recording its repository left out of the archive (ADR-RS017), over the real
//! router, a real cache and a loopback forge: fetched when a lesson that plays it asks, served
//! like any other file from then on, and never at the asking of someone who may not hear it.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use common::{mint, stub_realm, username};
use flate2::Compression;
use flate2::write::GzEncoder;
use synapse_server::catalog::application::{Audience, Audiences, CatalogService};
use synapse_server::catalog::infrastructure::{
    ContentCache, FileSystemContentRepository, GitHubFetcher, MountedSources, RemoteRecordings, SourceRoot,
};
use tower::ServiceExt;
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

const REPO: &str = "ani2fun/french-grammar";
const SHA: &str = "0123456789abcdef0123456789abcdef01234567";
const LESSON: &str = "/content-assets/french/articles/dialogue-1/_assets";
const DIALOGUE: &str = r#"---
title: Dialogue 1
---
<div class="audio-transcript" data-timings="_assets/dialogue-1.timings.json">

<audio controls preload="metadata" src="_assets/dialogue-1.mp3"></audio>

**Catherine :** J'ai une idée.

</div>
"#;

/// The book as GitHub ships it with `*.mp3 export-ignore`: prose and timings, no sound.
fn archive_without_sound() -> Vec<u8> {
    let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
    for (name, content) in [
        ("w/book.json", r#"{"title": "French", "slug": "french"}"#),
        ("w/01-articles/01-dialogue-1.md", DIALOGUE),
        (
            "w/01-articles/_assets/dialogue-1.timings.json",
            r#"{"lines": [[0.1]]}"#,
        ),
    ] {
        let mut header = tar::Header::new_gnu();
        header.set_size(content.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        tar.append_data(&mut header, name, content.as_bytes()).unwrap();
    }
    tar.into_inner().unwrap().finish().unwrap()
}

fn app(issuer: &str, forge: &MockServer, audience: Audience) -> Router {
    let root = tempfile::tempdir().unwrap();
    let cache = ContentCache::new(root.path());
    cache.publish("french", SHA, &archive_without_sound()).unwrap();
    let mounted = MountedSources::new(vec![
        SourceRoot::new("french", cache.checkout_of("french")).from_repo(REPO),
    ]);
    let audiences = Audiences::pinned(BTreeMap::from([("french".to_owned(), audience)]));
    let catalog = CatalogService::new(FileSystemContentRepository::mounted(mounted.clone(), false))
        .with_audiences(audiences.clone());

    let mut deps = common::deps_with(Path::new("__no_content__"), "http://127.0.0.1:9", None, issuer);
    deps.catalog = Arc::new(catalog);
    deps.mounted = mounted;
    deps.audiences = audiences;
    deps.recordings = Some(Arc::new(RemoteRecordings::new(
        GitHubFetcher::at(forge.uri(), "ghp_token", root.path()),
        cache,
    )));
    // Leaked on purpose: the router reads and writes the cache for as long as the test drives it.
    std::mem::forget(root);
    synapse_server::app(deps)
}

fn private() -> Audience {
    Audience::Private {
        readers: BTreeSet::from([username("tester")]),
    }
}

async fn forge_with(answer: ResponseTemplate) -> MockServer {
    let forge = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(format!(
            "/repos/{REPO}/contents/01-articles/_assets/dialogue-1.mp3"
        )))
        .and(query_param("ref", SHA))
        .respond_with(answer)
        .mount(&forge)
        .await;
    forge
}

async fn asked(forge: &MockServer) -> usize {
    forge.received_requests().await.unwrap().len()
}

struct Reply {
    status: StatusCode,
    cache: String,
    range: String,
    body: Vec<u8>,
}

async fn get(app: &Router, uri: &str, bearer: Option<&str>, range: Option<&str>) -> Reply {
    let mut request = Request::builder().uri(uri);
    if let Some(token) = bearer {
        request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    if let Some(range) = range {
        request = request.header(header::RANGE, range);
    }
    let res = app
        .clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let header_of = |name| {
        res.headers()
            .get(name)
            .map(|v| v.to_str().unwrap().to_owned())
            .unwrap_or_default()
    };
    Reply {
        status: res.status(),
        cache: header_of(header::CACHE_CONTROL),
        range: header_of(header::CONTENT_RANGE),
        body: axum::body::to_bytes(res.into_body(), 1024 * 1024)
            .await
            .unwrap()
            .to_vec(),
    }
}

#[tokio::test]
async fn a_recording_left_out_of_the_archive_plays_and_is_fetched_once() {
    let forge = forge_with(ResponseTemplate::new(200).set_body_bytes(b"0123456789")).await;
    let app = app("http://127.0.0.1:9/realms/synapse", &forge, Audience::Public);
    let uri = format!("{LESSON}/dialogue-1.mp3");

    // The first request may already be a seek: the player asks for a range before it plays.
    let seek = get(&app, &uri, None, Some("bytes=2-4")).await;
    assert_eq!(seek.status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(seek.range, "bytes 2-4/10");
    assert_eq!(seek.body, b"234");

    let whole = get(&app, &uri, None, None).await;
    assert_eq!(whole.status, StatusCode::OK);
    assert_eq!(whole.cache, "public, max-age=60");
    assert_eq!(whole.body, b"0123456789");
    assert_eq!(asked(&forge).await, 1);
}

/// Anyone may ask for any name under a public book. Only one the lesson plays may cost a request:
/// the quota is the sync loop's, and running it dry would stop every book updating.
#[tokio::test]
async fn a_name_no_lesson_plays_never_reaches_the_forge() {
    let forge = forge_with(ResponseTemplate::new(200).set_body_bytes(b"sound")).await;
    let app = app("http://127.0.0.1:9/realms/synapse", &forge, Audience::Public);

    for uri in [
        format!("{LESSON}/dialogue-2.mp3"),
        format!("{LESSON}/sub/dialogue-1.mp3"),
        format!("{LESSON}/dialogue-2.timings.json"),
        format!("{LESSON}/cover.png"),
        "/content-assets/french/_assets/dialogue-1.mp3".to_owned(),
    ] {
        let reply = get(&app, &uri, None, None).await;
        assert_eq!(reply.status, StatusCode::NOT_FOUND, "{uri}");
        assert_eq!(reply.cache, "no-store", "{uri}");
    }
    assert_eq!(asked(&forge).await, 0);
}

#[tokio::test]
async fn a_private_recording_is_fetched_for_its_readers_only() {
    let issuer = stub_realm().await;
    let forge = forge_with(ResponseTemplate::new(200).set_body_bytes(b"sound")).await;
    let app = app(&issuer, &forge, private());
    let uri = format!("{LESSON}/dialogue-1.mp3");

    let anonymous = get(&app, &uri, None, None).await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);
    let stranger = get(&app, &uri, Some(&mint(&issuer, "stranger")), None).await;
    assert_eq!(stranger.status, StatusCode::FORBIDDEN);
    assert_eq!(asked(&forge).await, 0, "a refused reader must not cause a fetch");

    let reader = get(&app, &uri, Some(&mint(&issuer, "tester")), None).await;
    assert_eq!(reader.status, StatusCode::OK);
    assert_eq!(reader.cache, "private, no-store");
    assert_eq!(reader.body, b"sound");
}

/// "Not now" and "no such file" are different answers, and neither may be cached.
#[tokio::test]
async fn a_forge_that_fails_is_a_503_and_a_missing_file_a_404() {
    let uri = format!("{LESSON}/dialogue-1.mp3");
    for (forge_says, reader_gets) in [
        (500, StatusCode::SERVICE_UNAVAILABLE),
        (404, StatusCode::NOT_FOUND),
    ] {
        let forge = forge_with(ResponseTemplate::new(forge_says)).await;
        let app = app("http://127.0.0.1:9/realms/synapse", &forge, Audience::Public);
        let reply = get(&app, &uri, None, None).await;
        assert_eq!(reply.status, reader_gets);
        assert_eq!(reply.cache, "no-store");
    }
}
