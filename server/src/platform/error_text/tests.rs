//! One theme: a failure of ours reaches the caller as fixed text, never as its cause.

#![allow(clippy::unwrap_used)]

use super::*;

#[test]
fn the_cause_is_not_in_the_answer() {
    let cause = "error returned from database: relation \"canvas_entries\" does not exist";
    let detail = internal("canvas store", &cause).unwrap();
    assert_eq!(detail, DETAIL);
    assert!(!detail.contains("canvas_entries"));
}
