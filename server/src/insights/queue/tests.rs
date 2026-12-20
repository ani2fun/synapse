//! The queue in front of the readership store.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Mutex;

use tokio::sync::{Notify, Semaphore};

use super::*;

/// Records what it is given, but only as fast as `permits` lets it.
struct SlowStore {
    permits: Semaphore,
    started: Notify,
    recorded: Mutex<Vec<(String, bool)>>,
}

impl Default for SlowStore {
    fn default() -> Self {
        Self {
            permits: Semaphore::new(0),
            started: Notify::new(),
            recorded: Mutex::new(Vec::new()),
        }
    }
}

impl LessonViewStore for SlowStore {
    async fn record(&self, lesson_path: &str, authed: bool) -> Result<(), InsightsError> {
        self.started.notify_one();
        self.permits.acquire().await.expect("open").forget();
        self.recorded
            .lock()
            .unwrap()
            .push((lesson_path.to_owned(), authed));
        Ok(())
    }

    async fn top(&self, _: i64) -> Result<Vec<LessonViewCount>, InsightsError> {
        Ok(vec![LessonViewCount {
            lesson_path: "learn/dsa/intro".to_owned(),
            views: 3,
            authed_views: 1,
            last_viewed: chrono::DateTime::UNIX_EPOCH,
        }])
    }
}

#[tokio::test]
async fn a_view_is_queued_without_waiting_for_the_store() {
    let store = Arc::new(SlowStore::default());
    let views = QueuedViews::spawn(Arc::clone(&store), 8);

    // The store has no permits yet: an awaited insert would hang here.
    views.record("learn/dsa/intro", true).await.unwrap();
    assert!(store.recorded.lock().unwrap().is_empty());

    store.permits.add_permits(1);
    for _ in 0..100 {
        if !store.recorded.lock().unwrap().is_empty() {
            break;
        }
        tokio::task::yield_now().await;
    }
    assert_eq!(
        *store.recorded.lock().unwrap(),
        vec![("learn/dsa/intro".to_owned(), true)]
    );
}

#[tokio::test]
async fn a_full_queue_drops_the_view_and_says_so() {
    let store = Arc::new(SlowStore::default());
    let views = QueuedViews::spawn(Arc::clone(&store), 1);

    views.record("one", false).await.unwrap();
    store.started.notified().await; // the writer holds "one", stuck in the store
    views.record("two", false).await.unwrap(); // fills the one place

    let error = views.record("three", false).await.unwrap_err();
    assert!(error.to_string().contains("dropped"), "{error}");
}

#[tokio::test]
async fn the_top_list_is_read_from_the_store() {
    let views = QueuedViews::spawn(Arc::new(SlowStore::default()), 8);
    let top = views.top(10).await.unwrap();
    assert_eq!(top[0].views, 3);
}
