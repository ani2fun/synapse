//! The narrator: a [`Narration`] as one continuous MP3 stream.
//!
//! PULL-BASED. Each unit is fetched or synthesised only when the response body asks for the next
//! chunk, so the engine runs exactly as fast as the reader's connection drains — and a reader who
//! closes the tab drops the body, which drops the narrator mid-unit and frees the engine for
//! someone else. A detached producer would keep synthesising a lesson nobody is listening to.
//!
//! A stream takes a place in the listen queue only while the engine works on one of its units,
//! never between chunks. A paused `<audio>` keeps its connection open for as long as the page
//! stays, and a place held for the stream's whole life let two paused players per reader, four in
//! all, shut every other reader out.
//!
//! A unit the engine fails on is SKIPPED: one bad sentence should not end a twenty-minute
//! lesson. Two failures in a row mean the engine is down, and the stream ends with an error so
//! the player can say so rather than going quietly silent.

use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use futures_util::Stream;
use tokio::sync::Semaphore;

use crate::listen::{AudioCache, ListenError, Narration, SpeechEngine, cache_key};
use crate::platform::admission::{Admission, Ticket};

/// Consecutive engine failures that end the stream.
const GIVE_UP_AFTER: u32 = 2;

/// How long a playing stream waits before it asks for a place again.
const PLACE_RETRY: Duration = Duration::from_millis(250);

/// Where a stream takes its place in the listen queue, and under which reader.
pub struct Places {
    pub admission: Arc<Admission>,
    pub reader: String,
}

impl Places {
    /// A place, waiting for one rather than failing: the stream is already playing, and a busy
    /// moment should delay a sentence, not end the lesson.
    async fn wait(&self) -> Ticket {
        loop {
            if let Ok(place) = self.admission.admit(&self.reader) {
                return place;
            }
            tokio::time::sleep(PLACE_RETRY).await;
        }
    }
}

/// What every unit needs, shared across a stream's whole life.
pub struct Narrator<E> {
    pub engine: Arc<E>,
    pub cache: Arc<AudioCache>,
    /// The single synthesis permit. Held only while the engine works, never across a cache hit.
    pub synth_gate: Arc<Semaphore>,
}

impl<E> Clone for Narrator<E> {
    fn clone(&self) -> Self {
        Self {
            engine: Arc::clone(&self.engine),
            cache: Arc::clone(&self.cache),
            synth_gate: Arc::clone(&self.synth_gate),
        }
    }
}

impl<E: SpeechEngine + 'static> Narrator<E> {
    /// How long each unit from `from` plays, as far as the cache can say: contiguous, stopping at
    /// the first unit not yet synthesised, at most `limit` of them. Never touches the engine.
    pub async fn durations(&self, narration: &Narration, from: usize, limit: usize) -> Vec<f64> {
        let mut durations = Vec::new();
        for text in narration.units.iter().skip(from).take(limit) {
            let Some(audio) = self.cache.get(&cache_key(narration.voice, text)).await else {
                break;
            };
            durations.push(crate::listen::mp3::duration_secs(&audio));
        }
        durations
    }

    /// One unit's audio if the cache holds it; never the engine.
    pub async fn cached(&self, narration: &Narration, index: usize) -> Option<Bytes> {
        self.cache
            .get(&cache_key(narration.voice, &narration.units[index]))
            .await
    }

    /// One unit, holding a place only while the engine must be asked.
    async fn unit_in_place(
        &self,
        narration: &Narration,
        index: usize,
        places: &Places,
    ) -> Result<Bytes, ListenError> {
        if let Some(audio) = self.cached(narration, index).await {
            return Ok(audio);
        }
        let _place = places.wait().await;
        self.unit(narration, index).await
    }

    /// One unit's audio: the cache, or the engine (which then fills the cache).
    pub async fn unit(&self, narration: &Narration, index: usize) -> Result<Bytes, ListenError> {
        let text = &narration.units[index];
        let key = cache_key(narration.voice, text);
        if let Some(audio) = self.cache.get(&key).await {
            tracing::debug!(index, "listen: cache hit");
            return Ok(audio);
        }
        tracing::debug!(index, "listen: cache miss, waiting for the engine");
        let _permit = Arc::clone(&self.synth_gate)
            .acquire_owned()
            .await
            .map_err(|e| ListenError::EngineFailed(e.to_string()))?;
        let audio = self.engine.synthesize(narration.voice, text).await?;
        self.cache.put(&key, audio.clone()).await;
        Ok(audio)
    }

    /// The units from `from` onwards as a body stream. Each unit the engine must say takes a
    /// place from `places` for as long as the engine works on it, and gives it back before the
    /// chunk is sent, so a stream nobody is pulling holds none.
    pub fn stream(
        self,
        narration: Arc<Narration>,
        from: usize,
        places: Places,
    ) -> impl Stream<Item = Result<Bytes, std::io::Error>> + Send + 'static {
        let state = (self, narration, from, 0_u32, places);
        futures_util::stream::unfold(
            state,
            |(narrator, narration, mut next, mut failures, places)| async move {
                while next < narration.units.len() {
                    let index = next;
                    next += 1;
                    match narrator.unit_in_place(&narration, index, &places).await {
                        Ok(audio) => return Some((Ok(audio), (narrator, narration, next, 0, places))),
                        Err(error) => {
                            failures += 1;
                            tracing::warn!(%error, index, failures, "listen: unit skipped");
                            if failures >= GIVE_UP_AFTER {
                                let gave_up = std::io::Error::other(error.to_string());
                                // Past the last unit, so the next poll ends the stream.
                                let done = narration.units.len();
                                return Some((Err(gave_up), (narrator, narration, done, failures, places)));
                            }
                        }
                    }
                }
                tracing::info!(units = narration.units.len(), "listen: stream finished");
                None
            },
        )
    }
}
