//! Upkeep that runs for as long as the server does.
//!
//! Two rounds run here. Abandoned submissions are settled every [`SWEEP_EVERY`], and lesson views
//! past their retention are pruned every [`PRUNE_EVERY`].
//!
//! A submission is judged in a task detached from its request. A process that stops mid-judge (a
//! rolling update, an eviction, an OOM kill, which sends no signal at all) takes that task with
//! it, and the row stays `Judging` with nothing left to finish it. The reconciler settles such
//! rows; it runs at boot and then every [`SWEEP_EVERY`], so a row is settled within
//! `JUDGE_GRACE + SWEEP_EVERY` of the stop rather than at the next restart, or never.

use std::fmt::Display;
use std::future::Future;
use std::time::Duration;

/// How long a submission may sit unfinished before it counts as abandoned. Comfortably above the
/// judge's worst case (go-judge caps a run at 100 s, suites are small), so a sweep never settles a
/// run that is still going, on this replica or another.
pub const JUDGE_GRACE: chrono::Duration = chrono::Duration::minutes(15);

/// How often the abandoned submissions are swept.
pub const SWEEP_EVERY: Duration = Duration::from_mins(5);

/// How often lesson views past their retention are pruned. Daily: the cut is in months, so a
/// day's lag changes nothing, and one delete a day keeps each one small.
pub const PRUNE_EVERY: Duration = Duration::from_hours(24);

/// Run `round` now and then every `period`, for ever. A failed round is logged and the next one
/// runs as usual: stale rows are a nuisance, a stopped sweep is a slow leak.
pub async fn every<Round, Fut, Error>(what: &'static str, period: Duration, mut round: Round)
where
    Round: FnMut() -> Fut,
    Fut: Future<Output = Result<usize, Error>>,
    Error: Display,
{
    let mut ticks = tokio::time::interval(period);
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        ticks.tick().await;
        match round().await {
            Ok(0) => {}
            Ok(rows) => {
                tracing::info!(what, rows, "maintenance round changed rows");
            }
            Err(error) => {
                tracing::warn!(what, %error, "maintenance round failed; the next one runs as usual");
            }
        }
    }
}

#[cfg(test)]
mod tests;
