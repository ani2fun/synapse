//! How the server stops: on SIGTERM (what Kubernetes sends first on a rolling update or an
//! eviction) or Ctrl-C (the dev loop), it stops taking connections and lets the requests in
//! flight finish, for at most [`DRAIN_LIMIT`].
//!
//! The limit exists because some answers never finish on their own: a Listen stream runs for as
//! long as the lesson reads, and a page left open keeps its connection. The pod's grace period
//! (30 s) must cover the `preStop` pause plus this limit, or the kubelet kills the process
//! mid-drain. Detached judging tasks are not drained here; the reconciler settles them.

use std::future::{Future, IntoFuture};
use std::net::SocketAddr;
use std::time::Duration;

use axum::Router;
use tokio::net::TcpListener;

/// How long the requests in flight get once the stop signal has arrived.
pub const DRAIN_LIMIT: Duration = Duration::from_secs(20);

/// Serve `app` until `stop` resolves, then drain for at most `limit`. Connection info feeds the
/// anonymous rate-limit key's socket-peer fallback.
///
/// # Errors
///
/// The listener's own failure.
pub async fn serve(
    listener: TcpListener,
    app: Router,
    stop: impl Future<Output = ()> + Send + 'static,
    limit: Duration,
) -> std::io::Result<()> {
    let (stopping, mut stopped) = tokio::sync::watch::channel(false);
    let server = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(async move {
            stop.await;
            let _ = stopping.send(true);
        })
        .into_future();
    let deadline = async move {
        // An error means the sender is gone, which only happens once the server has returned.
        if stopped.wait_for(|stop| *stop).await.is_ok() {
            tokio::time::sleep(limit).await;
        } else {
            std::future::pending::<()>().await;
        }
    };
    tokio::select! {
        result = server => result,
        () = deadline => {
            tracing::warn!(limit_secs = limit.as_secs(), "drain limit reached — closing the connections still open");
            Ok(())
        }
    }
}

/// Resolves on SIGTERM or on Ctrl-C.
pub async fn signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            // Never resolve rather than take the process down over a missing handler.
            Err(error) => {
                tracing::warn!(%error, "no SIGTERM handler — falling back to ctrl-c only");
                std::future::pending::<()>().await;
            }
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        () = ctrl_c => tracing::info!("ctrl-c received — draining"),
        () = terminate => tracing::info!("SIGTERM received — draining"),
    }
}

#[cfg(test)]
mod tests;
