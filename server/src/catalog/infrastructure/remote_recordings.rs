//! Recordings a repository leaves out of its archive, fetched when a lesson first plays one
//! (ADR-RS017).
//!
//! A book of recorded dialogues is almost all sound: a few MB of prose and half a GB of `.mp3`. A
//! repository that marks its recordings `export-ignore` in `.gitattributes` keeps them out of the
//! archive the sync loop downloads. This puts each one where the archive would have, on demand,
//! so everything that reads a checkout finds it there from then on.
//!
//! Asked for at the commit that is being served, never at the branch: the word timings beside a
//! recording came with that commit, and a newer recording would not match them.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use tokio::sync::Semaphore;
use tokio::time::Instant;

use crate::catalog::application::FetchError;
use crate::catalog::infrastructure::commit_sha::commit_of;
use crate::catalog::infrastructure::content_cache::ContentCache;
use crate::catalog::infrastructure::filesystem::SourceRoot;
use crate::catalog::infrastructure::github_fetcher::GitHubFetcher;
use crate::platform::blocking::run_blocking;

/// Downloads at once, over every reader. A recording is a couple of MB, so this bounds how hard
/// one busy minute leans on the forge, not how many people can listen.
const AT_ONCE: usize = 4;

/// How long a failed recording is answered from memory. Long enough that a reader pressing play
/// again does not spend the quota the sync loop shares, short enough that a passing fault passes.
const HOLD: Duration = Duration::from_secs(30);

pub struct RemoteRecordings {
    fetcher: GitHubFetcher,
    cache: ContentCache,
    downloads: Semaphore,
    /// What failed, until when, and how. Bounded by the recordings that lessons name.
    holds: Mutex<HashMap<String, (Instant, FetchError)>>,
}

impl RemoteRecordings {
    pub fn new(fetcher: GitHubFetcher, cache: ContentCache) -> Self {
        Self {
            fetcher,
            cache,
            downloads: Semaphore::new(AT_ONCE),
            holds: Mutex::new(HashMap::new()),
        }
    }

    /// Put the recording at `path` into `source`'s checkout. The caller has already decided that a
    /// lesson plays it and that this reader may hear it: every call may cost a request.
    pub async fn land(&self, source: &SourceRoot, path: &str) -> Result<(), FetchError> {
        let absent = || FetchError::NotFound(format!("{}: {path}", source.id));
        // Only a checkout this server unpacked can lack a file its repository has. The primary is
        // a full clone, mounted read-only, and a local source is somebody's working copy.
        let repo = source
            .repo
            .as_deref()
            .filter(|_| source.root == self.cache.checkout_of(&source.id))
            .ok_or_else(absent)?;
        let root = source.root.clone();
        let sha = run_blocking(move || commit_of(&root)).await.ok_or_else(absent)?;

        let key = format!("{}/{path}", source.id);
        if let Some(error) = self.held(&key) {
            return Err(error);
        }
        let landed = self.download(&source.id, repo, &sha, path).await;
        if let Err(error) = &landed {
            tracing::warn!(id = %source.id, path, %error, "recording not fetched");
            self.hold(key, error);
        }
        landed
    }

    async fn download(&self, id: &str, repo: &str, sha: &str, path: &str) -> Result<(), FetchError> {
        let _permit = self
            .downloads
            .acquire()
            .await
            .map_err(|e| FetchError::Transport(e.to_string()))?;
        // Another reader's request may have landed it while this one waited its turn.
        if self.cache.has_file(id, sha, path) {
            return Ok(());
        }
        let spooled = self.fetcher.file(repo, sha, path).await?;
        let (cache, owned) = (
            self.cache.clone(),
            (id.to_owned(), sha.to_owned(), path.to_owned()),
        );
        run_blocking(move || cache.add_file(&owned.0, &owned.1, &owned.2, &spooled)).await?;
        tracing::info!(id, path, sha, "recording fetched");
        Ok(())
    }

    fn held(&self, key: &str) -> Option<FetchError> {
        let holds = self.holds.lock().ok()?;
        let (until, error) = holds.get(key)?;
        (Instant::now() < *until).then(|| error.clone())
    }

    fn hold(&self, key: String, error: &FetchError) {
        let wait = match error {
            FetchError::RateLimited { seconds } => Duration::from_secs(*seconds).max(HOLD),
            _ => HOLD,
        };
        if let Ok(mut holds) = self.holds.lock() {
            let now = Instant::now();
            holds.retain(|_, (until, _)| now < *until);
            holds.insert(key, (now + wait, error.clone()));
        }
    }
}

#[cfg(test)]
mod tests;
