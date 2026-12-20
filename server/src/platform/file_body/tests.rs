//! Streaming a file, whole or in part.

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
