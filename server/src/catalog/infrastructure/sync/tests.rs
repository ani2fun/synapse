//! The hold rules: how long a failing source waits, and what a requested sync lifts.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::time::Duration;

use super::*;

#[test]
fn the_wait_doubles_after_the_second_failure_and_stops_at_an_hour() {
    assert_eq!(escalation(0), Duration::ZERO);
    assert_eq!(
        escalation(1),
        Duration::ZERO,
        "the first failure retries on the next tick"
    );
    assert_eq!(escalation(2), Duration::from_mins(2));
    assert_eq!(escalation(3), Duration::from_mins(4));
    assert_eq!(escalation(6), Duration::from_mins(32));
    assert_eq!(escalation(7), MAX_BACKOFF);
    assert_eq!(
        escalation(u32::MAX),
        MAX_BACKOFF,
        "no overflow however long it fails"
    );
}

#[tokio::test(start_paused = true)]
async fn a_hold_ends_on_its_own() {
    let throttle = Throttle::default();
    throttle.apply("java", Backoff::Escalate);
    assert_eq!(throttle.remaining("java"), None);
    throttle.apply("java", Backoff::Escalate);
    assert_eq!(throttle.remaining("java"), Some(Duration::from_mins(2)));

    tokio::time::advance(Duration::from_mins(2)).await;
    assert_eq!(throttle.remaining("java"), None);
}

#[tokio::test(start_paused = true)]
async fn a_requested_sync_lifts_every_hold_but_the_forges_rate_limit() {
    let throttle = Throttle::default();
    throttle.apply("failing", Backoff::Escalate);
    throttle.apply("failing", Backoff::Escalate);
    throttle.apply("refused", Backoff::Refuse("abc1234".to_owned()));
    throttle.apply("limited", Backoff::Wait(Duration::from_mins(5)));

    throttle.forgive();

    assert_eq!(throttle.remaining("failing"), None);
    assert_eq!(throttle.refused("refused"), None);
    assert_eq!(throttle.remaining("limited"), Some(Duration::from_mins(5)));
    // The count restarts too: the next failure is a first one again.
    throttle.apply("failing", Backoff::Escalate);
    assert_eq!(throttle.remaining("failing"), None);
}

#[test]
fn a_success_clears_the_count_and_the_refusal() {
    let throttle = Throttle::default();
    throttle.apply("java", Backoff::Refuse("abc1234".to_owned()));
    throttle.apply("java", Backoff::Escalate);
    throttle.succeeded("java");
    assert_eq!(throttle.refused("java"), None);
    throttle.apply("java", Backoff::Escalate);
    assert_eq!(throttle.remaining("java"), None, "a first failure again");
}
