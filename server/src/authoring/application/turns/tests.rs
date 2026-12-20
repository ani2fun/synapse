//! Tests for `Turns`.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::time::Duration;

use super::*;

#[tokio::test]
async fn a_second_submit_of_one_page_waits_for_the_first() {
    let turns = Turns::default();
    let first = turns.take("ada", "book/intro").await;

    let second = tokio::time::timeout(Duration::from_millis(50), turns.take("ada", "book/intro")).await;
    assert!(second.is_err(), "the second turn waits while the first is held");

    drop(first);
    let second = tokio::time::timeout(Duration::from_millis(50), turns.take("ada", "book/intro")).await;
    assert!(second.is_ok(), "and is granted once the first ends");
}
