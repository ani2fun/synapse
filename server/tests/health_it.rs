//! Integration test: the walking skeleton's endpoint, driven through the REAL assembled router
//! (`synapse_server::app()`) — middleware and all. What this suite exercises is what the binary
//! serves.

// Test code asserts hard — the banned-in-production panics are the point here.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use synapse_server::platform::health::{LibraryGate, ReadinessProbe};
use tower::ServiceExt;

fn app() -> axum::Router {
    common::app_over(std::path::Path::new("/nonexistent-synapse-content"))
}

#[tokio::test]
async fn get_health_returns_the_typed_ok() {
    let app = app();

    let res = app
        .oneshot(Request::builder().uri("/api/health").body(Body::empty()).unwrap())
        .await
        .unwrap();

    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        res.headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok()),
        Some("application/json")
    );

    let bytes = axum::body::to_bytes(res.into_body(), 64 * 1024).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json, serde_json::json!({ "status": "ok" }));
}

/// Liveness must NOT consult the store. These ITs run against a lazy pool pointed at nothing,
/// so if health ever grew a dependency check this would start failing — which is the point:
/// a liveness probe that dies with Postgres turns an outage into a restart loop.
#[tokio::test]
async fn liveness_stays_up_even_though_the_store_is_unreachable() {
    let res = app()
        .oneshot(Request::builder().uri("/api/health").body(Body::empty()).unwrap())
        .await
        .unwrap();

    assert_eq!(res.status(), StatusCode::OK);
}

/// Readiness consults the store and REPORTS it: the same unreachable pool leaves the instance in
/// rotation, degraded (RS014). Lessons read from disk; pulling the only instance out of the load
/// balancer for a database outage would turn every page into an error.
#[tokio::test]
async fn readiness_stays_200_and_reports_the_store_down_when_it_cannot_answer() {
    let res = app()
        .oneshot(Request::builder().uri("/api/ready").body(Body::empty()).unwrap())
        .await
        .unwrap();

    assert_eq!(res.status(), StatusCode::OK);

    let bytes = axum::body::to_bytes(res.into_body(), 64 * 1024).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    // Generic on purpose: the store's own error names hosts and usernames and stays in the log.
    assert_eq!(
        json,
        serde_json::json!({ "status": "degraded", "database": "down" })
    );
    let body = String::from_utf8_lossy(&bytes);
    assert!(!body.contains("nobody"), "the connection user leaked: {body}");
    assert!(!body.contains("127.0.0.1"), "the host leaked: {body}");
}

/// A database that never answers: what a stopped host or a cut network looks like to the pool.
struct SilentDatabase;

impl ReadinessProbe for SilentDatabase {
    fn ping(&self) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + '_>> {
        Box::pin(std::future::pending())
    }
}

/// The orchestrator's probe gives up after 2 s, and a probe that gives up counts as not ready. So
/// the 200 of a degraded instance is worth nothing unless it comes sooner than that.
#[tokio::test(start_paused = true)]
async fn readiness_answers_before_the_orchestrator_gives_up_on_it() {
    let app = synapse_server::platform::http::routes(Arc::new(SilentDatabase), LibraryGate::opened());
    let asked = tokio::time::Instant::now();

    let answer = tokio::time::timeout(
        Duration::from_mins(1),
        app.oneshot(Request::builder().uri("/api/ready").body(Body::empty()).unwrap()),
    )
    .await
    .expect("readiness must not wait for the database for ever")
    .unwrap();

    assert_eq!(answer.status(), StatusCode::OK);
    assert!(
        asked.elapsed() < Duration::from_secs(2),
        "took {:?}",
        asked.elapsed()
    );
    let bytes = axum::body::to_bytes(answer.into_body(), 64 * 1024).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["database"], "down");
}

struct AnsweringDatabase;

impl ReadinessProbe for AnsweringDatabase {
    fn ping(&self) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + '_>> {
        Box::pin(std::future::ready(Ok(())))
    }
}

async fn ready(library: &LibraryGate) -> (StatusCode, String) {
    let res = synapse_server::platform::http::routes(Arc::new(AnsweringDatabase), library.clone())
        .oneshot(Request::builder().uri("/api/ready").body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let bytes = axum::body::to_bytes(res.into_body(), 64 * 1024).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    (status, json["status"].as_str().unwrap().to_owned())
}

/// A new instance has none of the registered books at first. It must not replace the one that has
/// them all until it does (RS018).
#[tokio::test(start_paused = true)]
async fn an_instance_is_not_ready_until_its_library_is_loaded() {
    let library = LibraryGate::shut_for(Duration::from_mins(3));
    let loading = (StatusCode::SERVICE_UNAVAILABLE, "loading".to_owned());
    assert_eq!(ready(&library).await, loading);

    library.open();
    assert_eq!(ready(&library).await, (StatusCode::OK, "ready".to_owned()));
}

/// A forge that does not answer delays a deploy; it must not stop one, nor keep the only instance
/// out of rotation for ever.
#[tokio::test(start_paused = true)]
async fn a_library_that_never_finishes_loading_is_waited_for_only_so_long() {
    let library = LibraryGate::shut_for(Duration::from_mins(3));

    tokio::time::advance(Duration::from_secs(179)).await;
    assert_eq!(ready(&library).await.0, StatusCode::SERVICE_UNAVAILABLE);
    tokio::time::advance(Duration::from_secs(1)).await;
    assert_eq!(ready(&library).await, (StatusCode::OK, "ready".to_owned()));
}

/// Liveness ignores the library: restarting an instance that is still loading starts it over.
#[tokio::test]
async fn a_loading_instance_is_alive() {
    let library = LibraryGate::shut_for(Duration::from_mins(3));
    let res = synapse_server::platform::http::routes(Arc::new(AnsweringDatabase), library)
        .oneshot(Request::builder().uri("/api/health").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
}

#[tokio::test]
async fn unknown_route_is_a_404() {
    let app = app();

    let res = app
        .oneshot(Request::builder().uri("/api/nope").body(Body::empty()).unwrap())
        .await
        .unwrap();

    assert_eq!(res.status(), StatusCode::NOT_FOUND);
}
