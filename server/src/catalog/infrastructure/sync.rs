//! The sync loop: keep disk, and the mounted source list, in step with the registry.
//!
//! One tick reconciles three things that drift independently — what is registered (Postgres), what
//! is on disk (the cache), and what the catalog is serving (`MountedSources`). It runs on the same
//! 60-second cadence git-sync uses for the primary checkout, which is what
//! `platform::content_cache_control`'s `max-age` is already tuned to.
//!
//! Two rules shape everything here:
//!
//! - **A failing source must never take the library down.** Every failure is recorded on its row
//!   and the tick moves on; a source that has never landed is simply an absent book, and one whose
//!   fetch broke keeps serving the commit it already has. One failure also decides when to try
//!   again: a rate limit says how long there is no point, a refused archive is not downloaded
//!   again until the branch moves, and any other failure waits longer each time it repeats, up
//!   to an hour. [`Throttle`] holds the source until then rather than spending a tick — and a
//!   request off the recovering quota, or a gigabyte of download — proving it.
//! - **The primary checkout is always mounted, and always first.** It is not in the registry, it
//!   cannot be unregistered, and its position is what decides the merge's first-wins rule — so a
//!   book being migrated out of the monorepo keeps serving from there until it is deleted there.

use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::time::Instant;

use crate::catalog::application::{
    Audiences, ContentFetcher, ContentSourceRecord, ContentSources, FetchError, Fetched, Placements,
    SpooledArchive, SyncOutcome,
};
use crate::catalog::infrastructure::content_cache::ContentCache;
use crate::catalog::infrastructure::filesystem::{MountedSources, SourceRoot};
use crate::catalog::infrastructure::mount_order::MountOrder;
use crate::platform::health::LibraryGate;

pub const DEFAULT_INTERVAL: Duration = Duration::from_mins(1);

/// How long a new instance may stay out of rotation while it downloads every registered book and
/// indexes them: about a minute for this library. Well under the ten minutes after which
/// Kubernetes calls a rollout failed.
pub const FIRST_SYNC_LIMIT: Duration = Duration::from_mins(3);

/// Wakes the loop early. Registering a repository or fixing a typo in its grouping should show up
/// now, not on the next tick — a minute of staring at a stale row is how someone concludes the
/// feature is broken and starts editing the database by hand.
pub type SyncTrigger = Arc<tokio::sync::Notify>;

pub struct ContentSync<R, F> {
    registry: Arc<R>,
    fetcher: Arc<F>,
    cache: ContentCache,
    mounted: MountedSources,
    placements: Placements,
    /// Who may read each registered source. Republished every tick with the placements — a grant
    /// or a revoke lands on the tick after it is made, which "Sync now" brings forward.
    audiences: Audiences,
    /// What the process booted with — the git-sync'd monorepo and any locally-mounted satellites.
    /// They are not registry rows, so a reconcile rebuilt from the registry alone would drop them:
    /// reconciling is additive over this set, and `MountOrder` is what keeps it in front.
    pinned: MountOrder,
    /// Which sources are held back, and why. Internal state rather than a collaborator: it is
    /// derived entirely from failures this loop has already seen.
    throttle: Throttle,
}

impl<R: ContentSources, F: ContentFetcher> ContentSync<R, F> {
    pub fn new(
        registry: Arc<R>,
        fetcher: Arc<F>,
        cache: ContentCache,
        mounted: MountedSources,
        placements: Placements,
        audiences: Audiences,
        pinned: MountOrder,
    ) -> Self {
        Self {
            registry,
            fetcher,
            cache,
            mounted,
            placements,
            audiences,
            pinned,
            throttle: Throttle::default(),
        }
    }

    /// Reconcile once. Returns the number of sources whose content moved, or `None` when the
    /// registry could not be read, so nothing is known about which sources there are.
    pub async fn tick(&self) -> Option<usize> {
        let registered = match self.registry.list().await {
            Ok(rows) => rows,
            Err(error) => {
                // The registry being unreachable must not unmount what is already serving.
                tracing::warn!(%error, "content sync: registry unavailable, keeping the current mount");
                return None;
            }
        };

        // Published before anything is fetched or mounted. A fetch can take minutes, and a source
        // an admin has just made private must not stay readable for that long.
        self.audiences.publish(
            registered
                .iter()
                .filter(|s| s.enabled)
                .map(|s| (s.id.clone(), s.audience.clone()))
                .collect(),
        );

        let mut landed = 0;
        // Every tick starts from the booted set, so the primary checkout leads this list by
        // construction rather than by the order the pushes below happen to run in.
        let mut order = self.pinned.pinned_only();
        let mut known = BTreeSet::new();

        for source in registered.iter().filter(|s| s.enabled) {
            known.insert(source.id.clone());
            if self.sync_one(source).await {
                landed += 1;
            }
            // Mounted whether or not THIS tick moved it: a source with a good checkout and a
            // failed refresh must keep serving.
            order.append(
                SourceRoot::new(source.id.clone(), self.cache.checkout_of(&source.id))
                    .from_repo(source.repo.clone()),
                source.placement(),
            );
        }

        // A disabled or removed source keeps its row's history but stops occupying disk.
        for source in registered.iter().filter(|s| !s.enabled) {
            known.insert(source.id.clone());
        }
        self.reclaim_unregistered(&known);

        let (roots, placements) = order.into_parts();
        self.mounted.publish(roots);
        self.placements.publish(placements);
        Some(landed)
    }

    /// Returns whether new content landed.
    async fn sync_one(&self, source: &ContentSourceRecord) -> bool {
        if let Some(left) = self.throttle.remaining(&source.id) {
            tracing::debug!(
                id = %source.id,
                seconds = left.as_secs(),
                "content source is rate limited — skipping this tick"
            );
            return false;
        }

        let known = source.last_sha.as_deref();
        // A row that claims a commit but has no checkout — a fresh pod on an empty cache volume —
        // must refetch, or the book would stay absent until someone happened to push.
        let known = if self.cache.checkout_of(&source.id).exists() {
            known
        } else {
            None
        };
        // A commit whose archive was refused is compared against in place of the landed one: if
        // the branch still points at it, the answer is "unchanged" and nothing is downloaded.
        let refused = self.throttle.refused(&source.id);

        match self
            .fetcher
            .fetch(&source.repo, &source.branch, refused.as_deref().or(known))
            .await
        {
            Ok(Fetched::Unchanged) if refused.is_some() => false,
            Ok(Fetched::Unchanged) => {
                self.throttle.succeeded(&source.id);
                // Nothing new, but the forge answered, so an error left by an earlier tick is over.
                // Without this a one-minute outage stays on the admin panel until the next push.
                // Written only on recovery: a healthy source still costs no write per tick.
                if let (Some(sha), Some(_)) = (known, &source.last_error) {
                    tracing::info!(id = %source.id, repo = %source.repo, "content source recovered");
                    self.record(&source.id, &SyncOutcome::Landed(sha.to_owned()))
                        .await;
                }
                false
            }
            Ok(Fetched::Archive { sha, archive }) => match self.unpack(&source.id, &sha, archive).await {
                Ok(_) => {
                    tracing::info!(id = %source.id, repo = %source.repo, %sha, "content source updated");
                    self.throttle.succeeded(&source.id);
                    self.record(&source.id, &SyncOutcome::Landed(sha)).await;
                    true
                }
                Err(error) => {
                    // The archive arrived and could not be unpacked: the same commit will fail the
                    // same way, whatever the error says about where.
                    let backoff = match error {
                        FetchError::TooLarge { .. } | FetchError::Malformed(_) => Backoff::Refuse(sha),
                        _ => Backoff::Escalate,
                    };
                    self.fail(&source.id, &error).await;
                    self.throttle.apply(&source.id, backoff);
                    false
                }
            },
            Err(error) => {
                let backoff = self.fail(&source.id, &error).await;
                self.throttle.apply(&source.id, backoff);
                false
            }
        }
    }

    /// Unpack on a blocking thread. A book with its images is hundreds of MB of file writes, and
    /// on an async worker that would stall every request sharing it for as long as it took. The
    /// spooled archive moves in with it and is deleted when the unpack is done, either way.
    async fn unpack(&self, id: &str, sha: &str, archive: SpooledArchive) -> Result<PathBuf, FetchError> {
        let (cache, id, sha) = (self.cache.clone(), id.to_owned(), sha.to_owned());
        tokio::task::spawn_blocking(move || cache.publish_file(&id, &sha, archive.path()))
            .await
            .unwrap_or_else(|e| Err(FetchError::Malformed(format!("unpack did not finish: {e}"))))
    }

    /// Record how the attempt ended, and answer what it means for the NEXT tick.
    ///
    /// The answer is a [`Backoff`] rather than nothing because this is the one place a
    /// `FetchError`'s payload is read instead of stringified: `RateLimited` knows how long there
    /// is no point trying and `TooLarge` which commit not to download again, and losing either to
    /// `error.to_string()` here is the flattening ADR-RS001's amendment on error payloads warns
    /// about. The sentence still reaches the row; the verdict reaches the loop.
    async fn fail(&self, id: &str, error: &FetchError) -> Backoff {
        let backoff = match error {
            FetchError::RateLimited { seconds } => {
                tracing::warn!(
                    id,
                    seconds,
                    "content source rate limited — holding off until the quota resets"
                );
                Backoff::Wait(Duration::from_secs(*seconds))
            }
            FetchError::TooLarge { sha, .. } => {
                tracing::warn!(id, %error, %sha, "content archive refused — not downloading this commit again");
                Backoff::Refuse(sha.clone())
            }
            _ => {
                tracing::warn!(id, %error, "content source sync failed — serving the last good checkout");
                Backoff::Escalate
            }
        };
        self.record(id, &SyncOutcome::Failed(error.to_string())).await;
        backoff
    }

    /// Someone asked for a sync ("Sync now", a registration edited): lift every hold this loop
    /// chose for itself, so a fixed token or a freed disk is tried at once. A rate limit stays —
    /// it is the forge's, and asking anyway only spends the quota it is waiting on.
    pub fn forgive(&self) {
        self.throttle.forgive();
    }

    async fn record(&self, id: &str, outcome: &SyncOutcome) {
        if let Err(error) = self.registry.record_sync(id, outcome).await {
            tracing::warn!(id, %error, "content sync: could not record the outcome");
        }
    }

    /// Reclaim cache directories for sources nobody registers any more. Deliberately after the
    /// mount is computed: losing disk is recoverable, unmounting a live book is not.
    fn reclaim_unregistered(&self, known: &BTreeSet<String>) {
        for stale in self.cache.cached_source_ids() {
            if !known.contains(&stale) {
                tracing::info!(id = %stale, "content source no longer registered — reclaiming its cache");
                self.cache.forget(&stale);
            }
        }
    }
}

/// What a failed fetch means for the next tick.
#[derive(Debug, Clone)]
enum Backoff {
    /// The forge's quota is spent for this long. Every fetch until then is a request that cannot
    /// succeed — and that the forge counts anyway.
    ///
    /// A zero window is not special-cased: it means the reset instant has already passed, so the
    /// next tick fetching is the right answer rather than a missing back-off.
    Wait(Duration),
    /// This commit's archive was refused — too large, or unreadable. The same commit would be
    /// refused again, so it is not downloaded again; a new commit on the branch is.
    Refuse(String),
    /// A failure that may pass: a missing repository, a denied token, a flaky transport. The
    /// first is retried on the next tick; each one after it in a row waits twice as long as the
    /// last, up to [`MAX_BACKOFF`].
    Escalate,
}

/// The longest a failing source waits between attempts.
pub const MAX_BACKOFF: Duration = Duration::from_hours(1);

/// How long to wait after `failures` failures in a row: nothing after the first, then two minutes,
/// four, eight … up to [`MAX_BACKOFF`].
fn escalation(failures: u32) -> Duration {
    if failures <= 1 {
        return Duration::ZERO;
    }
    Duration::from_mins(1)
        .saturating_mul(2u32.saturating_pow(failures - 1))
        .min(MAX_BACKOFF)
}

/// What is holding one source back.
#[derive(Debug, Default)]
struct Hold {
    /// When the source may be fetched again; `None` means now.
    until: Option<Instant>,
    /// Whether `until` is the forge's rate limit, which a requested sync does not lift.
    rate_limited: bool,
    /// Failures in a row since the last success.
    failures: u32,
    /// A commit whose archive was refused.
    refused: Option<String>,
}

/// Which sources are held back, and why.
///
/// In memory rather than on the registry row. The loop is one process, so nothing else needs to
/// read this; and `last_error` is a sentence written for an admin, so recovering a deadline would
/// mean parsing one back out of prose — the same flattening, just in the other direction. The cost
/// of holding it here is that a restart forgets: each held source spends one attempt discovering
/// its failure again, which is the price of a deploy rather than of every tick.
///
/// A poisoned lock degrades to no hold — fetching on every tick — rather than panicking the loop
/// that keeps every other source updating.
#[derive(Default)]
struct Throttle {
    holds: Mutex<HashMap<String, Hold>>,
}

impl Throttle {
    /// How long this source must still wait, or `None` if it may be fetched now.
    fn remaining(&self, id: &str) -> Option<Duration> {
        let holds = self.holds.lock().ok()?;
        let left = holds.get(id)?.until?.saturating_duration_since(Instant::now());
        (!left.is_zero()).then_some(left)
    }

    /// The commit this source's archive was refused at, if any.
    fn refused(&self, id: &str) -> Option<String> {
        self.holds.lock().ok()?.get(id)?.refused.clone()
    }

    /// Act on a failure's verdict.
    fn apply(&self, id: &str, backoff: Backoff) {
        let Ok(mut holds) = self.holds.lock() else {
            return;
        };
        let hold = holds.entry(id.to_owned()).or_default();
        match backoff {
            Backoff::Wait(window) => {
                hold.until = Some(Instant::now() + window);
                hold.rate_limited = true;
            }
            Backoff::Refuse(sha) => hold.refused = Some(sha),
            Backoff::Escalate => {
                hold.failures = hold.failures.saturating_add(1);
                hold.until = Some(Instant::now() + escalation(hold.failures));
                hold.rate_limited = false;
            }
        }
    }

    /// The source answered: nothing holds it any more.
    fn succeeded(&self, id: &str) {
        if let Ok(mut holds) = self.holds.lock() {
            holds.remove(id);
        }
    }

    /// Lift every hold except a rate limit.
    fn forgive(&self) {
        if let Ok(mut holds) = self.holds.lock() {
            holds.retain(|_, hold| hold.rate_limited);
            for hold in holds.values_mut() {
                hold.refused = None;
                hold.failures = 0;
            }
        }
    }
}

/// Run forever, one reconcile per interval — or sooner, when `trigger` is notified. The first tick
/// happens immediately so a boot does not wait a full period before satellites appear.
///
/// `index` brings the catalog up to date with what each tick mounted. `library` opens after the
/// first one that got through the registry, whether or not every source landed: one that cannot be
/// fetched is an absent book, and must not hold back the others.
pub async fn run<R, F, Indexed>(
    sync: ContentSync<R, F>,
    interval: Duration,
    trigger: SyncTrigger,
    library: LibraryGate,
    index: impl Fn() -> Indexed + Send,
) where
    R: ContentSources + 'static,
    F: ContentFetcher + 'static,
    Indexed: Future<Output = ()> + Send,
{
    loop {
        let landed = sync.tick().await;
        index().await;
        if let Some(landed) = landed {
            library.open();
            if landed > 0 {
                tracing::info!(landed, "content sync: sources updated");
            }
        }
        // A notify that arrives DURING a tick is not lost: `Notify` stores one permit, so the
        // wait below returns immediately and the next reconcile sees the change that prompted it.
        tokio::select! {
            () = tokio::time::sleep(interval) => {}
            () = trigger.notified() => {
                tracing::info!("content sync: reconcile requested");
                sync.forgive();
            }
        }
    }
}

#[cfg(test)]
mod tests;
