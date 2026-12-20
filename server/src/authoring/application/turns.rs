//! One submit at a time per contributor and page (`Turns`).
//!
//! A submit reads the proposal it may revise, commits, and records, and those steps are not one
//! transaction. Two submits of one page by one contributor (a double click, a retry while the
//! first is still running) would both decide to open the same branch. Taking a turn first lets
//! the second see what the first left behind.
//!
//! The turns are a fixed set of locks chosen by a hash of the key, so the set never grows and
//! never needs pruning. Two unrelated keys that share a lock only wait for each other.

use std::hash::{DefaultHasher, Hash, Hasher};

use tokio::sync::{Mutex, MutexGuard};

const STRIPES: usize = 64;

pub struct Turns([Mutex<()>; STRIPES]);

impl Default for Turns {
    fn default() -> Self {
        Self(std::array::from_fn(|_| Mutex::new(())))
    }
}

impl Turns {
    /// Wait for the turn of this contributor on this page. The turn ends when the guard drops.
    pub async fn take(&self, username: &str, lesson_path: &str) -> MutexGuard<'_, ()> {
        let mut hasher = DefaultHasher::new();
        (username, lesson_path).hash(&mut hasher);
        // The remainder is below STRIPES, so it always fits a usize.
        let stripe = usize::try_from(hasher.finish() % STRIPES as u64).unwrap_or(0);
        self.0[stripe].lock().await
    }
}

#[cfg(test)]
mod tests;
