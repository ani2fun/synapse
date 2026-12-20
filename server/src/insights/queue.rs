//! Readership written off the request path.
//!
//! A lesson view used to be an `insert` awaited inside the lesson's own request. With eight pooled
//! connections and sqlx's 30-second acquire wait, a slow or absent database made every lesson
//! wait with it — for a count nobody reads in the moment. [`QueuedViews`] puts the view on a
//! bounded queue and returns; one writer task drains it into the real store. When the queue is
//! full the view is dropped: readership is a coarse aggregate, and losing a few counts under an
//! outage is the trade for a lesson that never waits on it.

use std::sync::Arc;

use tokio::sync::mpsc;

use crate::insights::{InsightsError, LessonViewCount, LessonViewStore};

/// Views held while the writer catches up. A few hundred kilobytes at most, and at the rate a
/// homelab is read, minutes of an outage.
pub const QUEUE_CAPACITY: usize = 1024;

struct View {
    lesson_path: String,
    authed: bool,
}

/// A [`LessonViewStore`] whose `record` only queues. `top` asks the store behind it directly.
pub struct QueuedViews<V> {
    queue: mpsc::Sender<View>,
    store: Arc<V>,
}

impl<V: LessonViewStore + 'static> QueuedViews<V> {
    /// Start the writer, which runs until every sender is gone. Call from inside the runtime.
    pub fn spawn(store: Arc<V>, capacity: usize) -> Self {
        let (queue, mut pending) = mpsc::channel::<View>(capacity);
        let writer = Arc::clone(&store);
        tokio::spawn(async move {
            while let Some(view) = pending.recv().await {
                if let Err(error) = writer.record(&view.lesson_path, view.authed).await {
                    tracing::warn!(lesson_path = %view.lesson_path, %error, "readership not recorded");
                }
            }
        });
        Self { queue, store }
    }
}

impl<V: LessonViewStore> LessonViewStore for QueuedViews<V> {
    async fn record(&self, lesson_path: &str, authed: bool) -> Result<(), InsightsError> {
        self.queue
            .try_send(View {
                lesson_path: lesson_path.to_owned(),
                authed,
            })
            .map_err(|error| match error {
                mpsc::error::TrySendError::Full(_) => {
                    InsightsError::StoreFailed("the readership queue is full; the view is dropped".to_owned())
                }
                mpsc::error::TrySendError::Closed(_) => {
                    InsightsError::StoreFailed("the readership writer has stopped".to_owned())
                }
            })
    }

    async fn top(&self, limit: i64) -> Result<Vec<LessonViewCount>, InsightsError> {
        self.store.top(limit).await
    }
}

#[cfg(test)]
mod tests;
