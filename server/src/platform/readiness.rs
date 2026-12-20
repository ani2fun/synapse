//! The Postgres `ReadinessProbe` adapter.
//!
//! `platform` is a thin context and stays flat — layering is proportional to complexity —
//! so this adapter sits beside its port rather than under an `infrastructure/` of its own —
//! the same call the context already makes for the rate limiter and the proxy.
//!
//! Postgres is the one dependency the server will not start without, but once running it can
//! serve every lesson while the database is away. So the probe's answer is REPORTED by
//! `/api/ready`, not obeyed (RS014): an outage costs submissions, progress and notes, never the
//! site. go-judge, Keycloak and Ollama are not probed at all — they degrade to honest errors.

use std::future::Future;
use std::pin::Pin;

use sqlx::PgPool;

use crate::platform::health::ReadinessProbe;

pub struct PgReadiness {
    pool: PgPool,
}

impl PgReadiness {
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

impl ReadinessProbe for PgReadiness {
    fn ping(&self) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + '_>> {
        Box::pin(async move {
            sqlx::query("select 1")
                .execute(&self.pool)
                .await
                .map(|_| ())
                .map_err(|error| error.to_string())
        })
    }
}
