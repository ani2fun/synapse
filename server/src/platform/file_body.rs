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

#[cfg(test)]
mod tests;
