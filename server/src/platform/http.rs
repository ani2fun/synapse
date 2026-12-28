//! Inbound HTTP adapter for the `platform` context: axum routes → use cases. Every endpoint
//! carries a layered trace from route down to service, so a request's path through the system
//! is visible in the logs. DTO↔domain mapping lives only here — trivially so for health, whose
//! result *is* the shared DTO.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use synapse_shared::api::{HealthStatus, Readiness};

use crate::platform::health::{self, LibraryGate, ReadinessProbe};

/// How long `/api/ready` waits for the database before it reports it down.
///
/// Shorter than the 2 s after which the deployment's `readinessProbe` gives up, and much shorter
/// than the pool's own wait for a connection: an answer that comes later than the probe waits is
/// no answer, and takes the instance out of rotation for the very outage this route rides out.
const PING_TIMEOUT: Duration = Duration::from_secs(1);

/// What `/api/ready` asks.
#[derive(Clone)]
pub(crate) struct ReadyState {
    database: Arc<dyn ReadinessProbe>,
    library: LibraryGate,
}

/// The context's route table, merged into the app router by `lib.rs`.
pub fn routes(database: Arc<dyn ReadinessProbe>, library: LibraryGate) -> Router {
    Router::new()
        .route("/api/health", get(get_health))
        .route("/api/ready", get(get_ready))
        .with_state(ReadyState { database, library })
}

/// Liveness check — 200 while the server is up. Point the orchestrator's `livenessProbe` HERE,
/// never at `/api/ready`: this one must keep answering while a dependency wobbles, or a restart
/// storm replaces a recoverable outage with an unrecoverable one.
#[utoipa::path(
    get,
    path = "/api/health",
    operation_id = "getHealth",
    responses((status = 200, description = "OK", body = HealthStatus))
)]
pub(crate) async fn get_health() -> Json<HealthStatus> {
    tracing::info!("GET /api/health");
    Json(health::status())
}

/// Readiness check — 503 until the registered books have been fetched once (RS018), and 200 from
/// then on, with the database's state in the body (RS014). A database outage costs submissions,
/// progress and notes, but every lesson still reads from disk: taking the only instance out of
/// rotation for it would turn that into a 404 on every page. The failure reason goes to the log
/// ONLY; store errors name hosts and users.
#[utoipa::path(
    get,
    path = "/api/ready",
    operation_id = "getReady",
    responses(
        (status = 200, description = "In rotation; `degraded` while the database is unreachable", body = Readiness),
        (status = 503, description = "Not in rotation yet: `loading` the registered books", body = Readiness)
    )
)]
pub(crate) async fn get_ready(State(ready): State<ReadyState>) -> (StatusCode, Json<Readiness>) {
    tracing::debug!("GET /api/ready");
    let ping = tokio::time::timeout(PING_TIMEOUT, ready.database.ping())
        .await
        .unwrap_or_else(|_| Err(format!("no answer within {PING_TIMEOUT:?}")));
    let (status, database) = match ping {
        Ok(()) => ("ready", "up"),
        Err(detail) => {
            tracing::warn!(%detail, "readiness: the database did not answer — serving what needs none");
            ("degraded", "down")
        }
    };
    let (code, status) = if ready.library.is_open() {
        (StatusCode::OK, status)
    } else {
        (StatusCode::SERVICE_UNAVAILABLE, "loading")
    };
    (
        code,
        Json(Readiness {
            status: status.to_owned(),
            database: database.to_owned(),
        }),
    )
}
