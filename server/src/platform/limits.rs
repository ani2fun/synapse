//! Edge limits: a bound on how long a request may take and how large it may be.
//!
//! Axum applies neither by default beyond a 2 MB body cap, so a hung handler or a slow client
//! held a connection indefinitely. The application already caps what it will *process*
//! (`GO_JUDGE_LIMITS` — 64 KiB of source, 16 KiB of stdin, answered with a clean 413); these
//! are the transport-level backstops beneath that, for requests that never reach a handler.

use std::time::Duration;

use axum::body::Body;
use axum::extract::Request;
use axum::http::header::{CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_TYPE};
use axum::http::{HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::Response;
use synapse_shared::api::ApiError;
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::timeout::TimeoutLayer;

/// The outer bound on a single request.
///
/// **This must stay larger than `execution::infrastructure::runner::REQUEST_TIMEOUT`.** The
/// runner deliberately waits 100 s so go-judge's own clock limit fires first — a cold
/// `scala-cli` compile can outlast 30 s, and a clean TLE beats an opaque HTTP timeout. A
/// global timeout below that would cut the connection while the sandbox was still working,
/// turning a legitimate slow run into a failure the user cannot interpret. The margin is the
/// point, not the number; `the_edge_timeout_outlasts_the_longest_outbound_call` locks it.
pub const REQUEST_TIMEOUT: Duration = Duration::from_mins(2);

/// The largest body the edge will read.
///
/// Deliberately generous against the app's own caps (64 KiB source + 16 KiB stdin, plus JSON
/// escaping which can roughly double a worst-case payload, plus the coach's conversation
/// history). This is not the size gate — that lives in the application and answers 413 with a
/// message. This only stops an unbounded read from ever reaching it.
pub const MAX_BODY_BYTES: usize = 1024 * 1024;

/// The longest rejection text kept as an answer's `detail`.
const REJECTION_TEXT_MAX: usize = 512;

/// Both limits, and the shape of what they and axum's own extractors refuse.
pub fn apply(router: axum::Router) -> axum::Router {
    router
        .layer(RequestBodyLimitLayer::new(MAX_BODY_BYTES))
        // 504, not tower-http's historical 408. A request that reaches this bound has almost
        // certainly been waiting on an upstream that blew past its OWN timeout — go-judge or
        // Ollama — so "gateway timed out" is the honest description. 408 would say the CLIENT
        // was slow to send, which is the one thing we know it was not.
        .layer(TimeoutLayer::with_status_code(
            axum::http::StatusCode::GATEWAY_TIMEOUT,
            REQUEST_TIMEOUT,
        ))
        .layer(axum::middleware::from_fn(api_errors_as_json))
}

/// An error under `/api/` that is not JSON yet, answered in the `ApiError` shape every client
/// reads: axum's own rejections (bad JSON, a missing field, a wrong content type, a bad path or
/// query), this module's 413 and 504, and a bare 404 or 405. The pages keep their HTML.
///
/// A rejection's text describes the caller's request, so a 4xx keeps it as `detail`. A 5xx
/// never does: its text is ours.
pub async fn api_errors_as_json(request: Request, next: Next) -> Response {
    let api = request.uri().path().starts_with("/api/");
    let response = next.run(request).await;
    let status = response.status();
    let json = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("application/json"));
    if !api || json || !(status.is_client_error() || status.is_server_error()) {
        return response;
    }
    let (mut parts, body) = response.into_parts();
    // A compressed body cannot be read as text here; its fixed detail stands in.
    let said = if parts.headers.contains_key(CONTENT_ENCODING) {
        None
    } else {
        rejection_text(body).await
    };
    let error = ApiError {
        error: headline(status).to_owned(),
        detail: detail(status, said),
        hint: None,
    };
    parts.headers.remove(CONTENT_LENGTH);
    parts.headers.remove(CONTENT_ENCODING);
    parts
        .headers
        .insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    Response::from_parts(parts, Body::from(serde_json::to_vec(&error).unwrap_or_default()))
}

/// The body's text when it is short and not empty.
async fn rejection_text(body: Body) -> Option<String> {
    let bytes = axum::body::to_bytes(body, REJECTION_TEXT_MAX).await.ok()?;
    let text = String::from_utf8_lossy(&bytes).trim().to_owned();
    (!text.is_empty()).then_some(text)
}

fn headline(status: StatusCode) -> &'static str {
    match status {
        StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => "Invalid request",
        StatusCode::NOT_FOUND => "Not found",
        StatusCode::METHOD_NOT_ALLOWED => "Method not allowed",
        StatusCode::PAYLOAD_TOO_LARGE => "Request too large",
        StatusCode::UNSUPPORTED_MEDIA_TYPE => "Expected a JSON body",
        StatusCode::GATEWAY_TIMEOUT => "The request took too long",
        other => other.canonical_reason().unwrap_or("Request failed"),
    }
}

fn detail(status: StatusCode, said: Option<String>) -> Option<String> {
    match status {
        StatusCode::PAYLOAD_TOO_LARGE => {
            Some(format!("The body is larger than {} KiB", MAX_BODY_BYTES / 1024))
        }
        StatusCode::GATEWAY_TIMEOUT => Some(format!(
            "No answer within {} s; try again in a minute",
            REQUEST_TIMEOUT.as_secs()
        )),
        status if status.is_server_error() => said
            .as_ref()
            .and_then(|text| crate::platform::error_text::internal("an answer without a shape", text))
            .or_else(|| Some(crate::platform::error_text::DETAIL.to_owned())),
        _ => said,
    }
}

#[cfg(test)]
mod tests;
