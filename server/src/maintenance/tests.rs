//! Tests for the maintenance loop, on a paused clock.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use super::*;

fn counting(
    rounds: Arc<AtomicUsize>,
    fail: bool,
) -> impl FnMut() -> std::future::Ready<Result<usize, String>> {
    move || {
        rounds.fetch_add(1, Ordering::SeqCst);
        std::future::ready(if fail { Err("store down".to_owned()) } else { Ok(1) })
    }
}

#[tokio::test(start_paused = true)]
async fn a_round_runs_at_once_and_then_every_period() {
    let rounds = Arc::new(AtomicUsize::new(0));
    let sweep = tokio::spawn(every("test", SWEEP_EVERY, counting(Arc::clone(&rounds), false)));

    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(rounds.load(Ordering::SeqCst), 1, "the first round runs at boot");
    tokio::time::sleep(SWEEP_EVERY * 2).await;
    assert_eq!(rounds.load(Ordering::SeqCst), 3);
    sweep.abort();
}

#[tokio::test(start_paused = true)]
async fn a_failed_round_does_not_stop_the_sweep() {
    let rounds = Arc::new(AtomicUsize::new(0));
    let sweep = tokio::spawn(every("test", SWEEP_EVERY, counting(Arc::clone(&rounds), true)));

    tokio::time::sleep(SWEEP_EVERY * 2 + Duration::from_secs(1)).await;
    assert_eq!(rounds.load(Ordering::SeqCst), 3);
    sweep.abort();
}
