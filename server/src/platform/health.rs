//! The `platform` context's health use cases, split the way
//! orchestrators actually consume them: a shallow **liveness** answer and a dependency-checking
//! **readiness** answer. Conflating the two is the classic operational footgun — see `status`.
//!
//! Liveness stays a free function (nothing to invert). Readiness declares the port the module
//! header always anticipated: it needs a real backing-store ping, so the seam finally exists.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use synapse_shared::api::HealthStatus;
use tokio::time::Instant;

/// Liveness: the process is up and serving. DELIBERATELY shallow — it must not consult Postgres
/// or any other dependency. A liveness probe that fails on a dependency blip makes the
/// orchestrator restart a perfectly healthy process, turning someone else's outage into a crash
/// loop. Dependency health is `ReadinessProbe`'s job.
pub fn status() -> HealthStatus {
    tracing::debug!("health check → ok");
    HealthStatus {
        status: "ok".to_owned(),
    }
}

/// Readiness: should this instance receive traffic right now?
///
/// Unlike liveness this consults a real dependency, which means dynamic dispatch at the router
/// edge — and `async fn` in traits is not dyn-safe. The hand-boxed future is the deliberate
/// exception to RS001's "no boxed futures where native AFIT works": here it does not.
pub trait ReadinessProbe: Send + Sync {
    /// `Ok(())` = ready. `Err(detail)` carries an OPERATOR-facing reason for the log only — it
    /// is never sent to the caller, since connection errors name hosts and usernames.
    fn ping(&self) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + '_>>;
}

/// Whether this instance has its library yet (RS018).
///
/// A fresh pod has the primary checkout and none of the registered books. Taking traffic then
/// means a 404 for every one of them, while the instance it replaces still has them all. So the
/// sync loop opens this once it has been through every registered source.
///
/// It only ever opens. Synapse runs one instance, and one that leaves rotation later leaves
/// nothing in it (RS014). The limit is for the same reason: a forge that does not answer delays a
/// deploy, and must not stop one.
#[derive(Clone, Debug)]
pub struct LibraryGate {
    opened: Arc<AtomicBool>,
    /// When it counts as open whatever the loop has done.
    limit: Instant,
}

impl LibraryGate {
    /// Nothing to wait for: no sync loop runs.
    #[must_use]
    pub fn opened() -> Self {
        Self {
            opened: Arc::new(AtomicBool::new(true)),
            limit: Instant::now(),
        }
    }

    /// Shut until [`Self::open`], or until `limit` has passed.
    #[must_use]
    pub fn shut_for(limit: Duration) -> Self {
        Self {
            opened: Arc::new(AtomicBool::new(false)),
            limit: Instant::now() + limit,
        }
    }

    pub fn open(&self) {
        if !self.opened.swap(true, Ordering::AcqRel) {
            tracing::info!("the library is loaded — ready for traffic");
        }
    }

    #[must_use]
    pub fn is_open(&self) -> bool {
        if self.opened.load(Ordering::Acquire) {
            return true;
        }
        let overdue = Instant::now() >= self.limit;
        if overdue && !self.opened.swap(true, Ordering::AcqRel) {
            tracing::warn!("the library is still loading at the limit — taking traffic without all of it");
        }
        overdue
    }
}
