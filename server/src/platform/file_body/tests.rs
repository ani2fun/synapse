//! Streaming a file, whole or in part, and the `Range` that asks for a part: one bounded range is
//! honoured, and anything malformed or past the end falls back to the whole file.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use http_body_util::BodyExt;

use super::*;

async fn collected(body: Body) -> Vec<u8> {
    body.collect().await.unwrap().to_bytes().to_vec()
}

#[tokio::test]
async fn a_slice_is_exactly_the_bytes_asked_for() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("clip.bin");
    let bytes: Vec<u8> = (0..=255u8).cycle().take(200_000).collect();
    std::fs::write(&path, &bytes).unwrap();

    assert_eq!(collected(streamed(&path, 0, 200_000).await.unwrap()).await, bytes);
    assert_eq!(
        collected(streamed(&path, 70_000, 100_000).await.unwrap()).await,
        bytes[70_000..170_000]
    );
}

#[tokio::test]
async fn a_missing_file_is_an_error_not_an_empty_body() {
    let dir = tempfile::tempdir().unwrap();
    assert!(streamed(&dir.path().join("gone.bin"), 0, 1).await.is_err());
}

#[test]
fn parses_a_single_bounded_range() {
    assert_eq!(parse_range("bytes=0-4", 10), Some((0, 4)));
    assert_eq!(parse_range("bytes=5-", 10), Some((5, 9)));
}

#[test]
fn out_of_bounds_or_malformed_falls_back_to_the_full_response() {
    assert_eq!(parse_range("bytes=5-20", 10), None);
    assert_eq!(parse_range("bytes=7-5", 10), None);
    assert_eq!(parse_range("bites=0-4", 10), None);
    assert_eq!(parse_range("bytes=0-4", 0), None);
}
