//! Inbound HTTP adapter for the `platform` context: axum routes → use cases. Every endpoint
//! carries a layered trace from route down to service, so a request's path through the system
//! is visible in the logs. DTO↔domain mapping lives only here — trivially so for health, whose
//! result *is* the shared DTO.

use std::sync::Arc;

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use synapse_shared::api::{HealthStatus, Readiness};

use crate::platform::health::{self, ReadinessProbe};

/// The context's route table, merged into the app router by `lib.rs`.
pub fn routes(readiness: Arc<dyn ReadinessProbe>) -> Router {
    Router::new()
        .route("/api/health", get(get_health))
        .route("/api/ready", get(get_ready))
        .with_state(readiness)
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

/// Readiness check — 200 whenever the server answers, with the database's state in the body
/// (RS014). A database outage costs submissions, progress and notes, but every lesson still
/// reads from disk: taking the only instance out of rotation for it would turn that into a 404
/// on every page. The failure reason goes to the log ONLY; store errors name hosts and users.
#[utoipa::path(
    get,
    path = "/api/ready",
    operation_id = "getReady",
    responses((status = 200, description = "In rotation; `degraded` while the database is unreachable", body = Readiness))
)]
pub(crate) async fn get_ready(State(probe): State<Arc<dyn ReadinessProbe>>) -> (StatusCode, Json<Readiness>) {
    tracing::debug!("GET /api/ready");
    let (status, database) = match probe.ping().await {
        Ok(()) => ("ready", "up"),
        Err(detail) => {
            tracing::warn!(%detail, "readiness: the database did not answer — serving what needs none");
            ("degraded", "down")
        }
    };
    (
        StatusCode::OK,
        Json(Readiness {
            status: status.to_owned(),
            database: database.to_owned(),
        }),
    )
}
