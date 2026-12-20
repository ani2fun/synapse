//! The edge-limit invariants. These are cheap unit tests guarding two numbers whose
//! relationship is easy to break by editing either one in isolation, and the shape of what the
//! edge refuses.

#![allow(clippy::unwrap_used)]

use super::{MAX_BODY_BYTES, REQUEST_TIMEOUT};
use crate::execution::domain::GO_JUDGE_LIMITS;
use crate::execution::infrastructure::GO_JUDGE_REQUEST_TIMEOUT;

/// The one that actually matters.
///
/// The runner waits 100 s on purpose, so go-judge's own clock limit fires first and the user
/// gets a clean TLE rather than an opaque HTTP timeout. If the edge timeout ever drops below
/// that, a legitimate slow run is killed at the door — and it would look like a flaky sandbox,
/// not a misconfigured router, which is the kind of bug that costs a day.
#[test]
fn the_edge_timeout_outlasts_the_longest_outbound_call() {
    assert!(
        REQUEST_TIMEOUT > GO_JUDGE_REQUEST_TIMEOUT,
        "the router's {REQUEST_TIMEOUT:?} timeout must exceed the go-judge runner's \
         {GO_JUDGE_REQUEST_TIMEOUT:?}, or a slow-but-valid run is cut off before the sandbox \
         can answer"
    );
}

/// The body limit is a backstop, not the gate. If it ever fell below what the application is
/// willing to accept, requests would be cut off by the transport with a bare 413 instead of
/// the application's explanatory one — the byte caps would still be enforced, but the user
/// would lose the message telling them which limit they hit.
#[test]
fn the_body_limit_leaves_room_for_the_largest_payload_the_app_accepts() {
    let largest_accepted = GO_JUDGE_LIMITS.max_source_bytes + GO_JUDGE_LIMITS.max_stdin_bytes;
    assert!(
        MAX_BODY_BYTES > largest_accepted * 2,
        "the {MAX_BODY_BYTES}-byte edge limit must leave room for {largest_accepted} bytes of \
         source+stdin plus JSON escaping, or the app's own 413 never gets to explain itself"
    );
}

// ── THE SHAPE OF WHAT THE EDGE REFUSES ────────────────────────────────────────────────────────

mod shape {
    use std::time::Duration;

    use axum::Router;
    use axum::body::Body;
    use axum::http::{Request, StatusCode, header};
    use axum::routing::{get, post};
    use serde_json::Value;
    use tower::ServiceExt;

    use super::super::{MAX_BODY_BYTES, apply};
    use crate::platform::error_text::DETAIL;

    #[derive(serde::Deserialize)]
    struct Note {
        #[expect(dead_code, reason = "only its presence in the body is checked")]
        text: String,
    }

    fn app() -> Router {
        apply(
            Router::new()
                .route("/api/notes", post(|_: axum::Json<Note>| async { "saved" }))
                .route(
                    "/api/broken",
                    get(|| async { (StatusCode::INTERNAL_SERVER_ERROR, "relation notes does not exist") }),
                )
                .route(
                    "/api/slow",
                    get(|| async { tokio::time::sleep(Duration::from_mins(3)).await }),
                )
                .route(
                    "/page",
                    get(|| async { (StatusCode::NOT_FOUND, "<h1>No such page</h1>") }),
                ),
        )
    }

    async fn send(request: Request<Body>) -> (StatusCode, Option<String>, Vec<u8>) {
        let response = app().oneshot(request).await.unwrap();
        let status = response.status();
        let kind = response
            .headers()
            .get(header::CONTENT_TYPE)
            .map(|value| value.to_str().unwrap().to_owned());
        let body = axum::body::to_bytes(response.into_body(), 1 << 20)
            .await
            .unwrap()
            .to_vec();
        (status, kind, body)
    }

    fn post_json(body: impl Into<Body>) -> Request<Body> {
        Request::post("/api/notes")
            .header(header::CONTENT_TYPE, "application/json")
            .body(body.into())
            .unwrap()
    }

    fn json(body: &[u8]) -> Value {
        serde_json::from_slice(body).unwrap()
    }

    #[tokio::test]
    async fn bad_json_is_an_api_error_that_says_what_is_wrong() {
        let (status, kind, body) = send(post_json("{not json")).await;

        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(kind.as_deref(), Some("application/json"));
        let error = json(&body);
        assert_eq!(error["error"], "Invalid request");
        assert!(error["detail"].as_str().unwrap().contains("JSON"), "{error}");
    }

    #[tokio::test]
    async fn a_missing_field_and_a_wrong_content_type_are_api_errors_too() {
        let (status, _, body) = send(post_json("{}")).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(json(&body)["detail"].as_str().unwrap().contains("text"));

        let plain = Request::post("/api/notes").body(Body::from("{}")).unwrap();
        let (status, _, body) = send(plain).await;
        assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE);
        assert_eq!(json(&body)["error"], "Expected a JSON body");
    }

    #[tokio::test]
    async fn a_body_over_the_edge_limit_is_an_api_error() {
        let (status, kind, body) = send(post_json(vec![b' '; MAX_BODY_BYTES + 1])).await;

        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(kind.as_deref(), Some("application/json"));
        assert_eq!(json(&body)["error"], "Request too large");
    }

    #[tokio::test]
    async fn a_wrong_method_is_an_api_error() {
        let (status, kind, _) = send(Request::get("/api/notes").body(Body::empty()).unwrap()).await;

        assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
        assert_eq!(kind.as_deref(), Some("application/json"));
    }

    #[tokio::test(start_paused = true)]
    async fn a_request_past_the_edge_timeout_is_an_api_error() {
        let (status, kind, body) = send(Request::get("/api/slow").body(Body::empty()).unwrap()).await;

        assert_eq!(status, StatusCode::GATEWAY_TIMEOUT);
        assert_eq!(kind.as_deref(), Some("application/json"));
        assert_eq!(json(&body)["error"], "The request took too long");
    }

    #[tokio::test]
    async fn a_failure_of_ours_keeps_its_text_out_of_the_answer() {
        let (status, _, body) = send(Request::get("/api/broken").body(Body::empty()).unwrap()).await;

        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(json(&body)["detail"], DETAIL);
    }

    #[tokio::test]
    async fn a_page_keeps_its_own_answer() {
        let (status, kind, body) = send(Request::get("/page").body(Body::empty()).unwrap()).await;

        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_ne!(kind.as_deref(), Some("application/json"));
        assert_eq!(body, b"<h1>No such page</h1>");
    }
}
