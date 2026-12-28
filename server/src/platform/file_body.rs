//! A file answered as a stream.
//!
//! The media, simulator and content-asset routes used to read the whole file into memory before
//! answering: a lesson video of a few hundred MB meant as much of the pod's memory, for every
//! reader fetching it at once. A body from here is read 64 KiB at a time, as the client takes it.

use std::io::SeekFrom;
use std::path::Path;

use axum::body::Body;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

const CHUNK: usize = 64 * 1024;

/// `len` bytes of the file at `path`, from byte `start`, streamed.
pub async fn streamed(path: &Path, start: u64, len: u64) -> std::io::Result<Body> {
    let mut file = tokio::fs::File::open(path).await?;
    if start > 0 {
        file.seek(SeekFrom::Start(start)).await?;
    }
    Ok(Body::from_stream(ReaderStream::with_capacity(
        file.take(len),
        CHUNK,
    )))
}

/// `bytes=start[-end]` (a single range; suffix/multi ranges fall back to the full 200).
/// Out-of-bounds → `None` (full response): a malformed or unsatisfiable range degrades to the
/// full 200 rather than erroring.
pub fn parse_range(value: &str, total: u64) -> Option<(u64, u64)> {
    let spec = value.strip_prefix("bytes=")?;
    let (start, end) = spec.split_once('-')?;
    let start: u64 = start.parse().ok()?;
    let end: u64 = if end.is_empty() {
        total.checked_sub(1)?
    } else {
        end.parse().ok()?
    };
    (start <= end && end < total).then_some((start, end))
}

#[cfg(test)]
mod tests;
