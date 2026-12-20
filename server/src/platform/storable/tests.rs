//! Tests for `storable`.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use super::*;

#[test]
fn a_nul_becomes_the_replacement_character() {
    assert_eq!(text("a\0b\0"), "a\u{FFFD}b\u{FFFD}");
}

#[test]
fn text_without_a_nul_is_not_copied() {
    assert!(matches!(text("plain"), Cow::Borrowed("plain")));
}

#[test]
fn every_string_and_key_in_a_json_value_is_cleaned() {
    let value = serde_json::json!({
        "stdout": "1\u{0}2",
        "cases": [{ "actual": "\u{0}", "passed": 3 }],
        "k\u{0}ey": null,
    });
    let cleaned = json(value);
    assert_eq!(
        cleaned,
        serde_json::json!({
            "stdout": "1\u{FFFD}2",
            "cases": [{ "actual": "\u{FFFD}", "passed": 3 }],
            "k\u{FFFD}ey": null,
        })
    );
    assert!(!serde_json::to_string(&cleaned).unwrap().contains("\\u0000"));
}
