//! Lesson-local assets: `GET /content-assets/{slug path}/_assets/{file}` serves a file from the
//! `_assets/` folder that sits beside a lesson (or at a book's root), so a lesson's widgets live
//! next to the lesson instead of in a repository-wide tree (ADR-RS012).
//!
//! The slug path is the reader URL's (`/synapse/{slug path}`), resolved through the catalog to the
//! lesson file's folder, or to the book's folder when it names a book. Two things are served:
//!
//! - `_assets/_simulators/…` (ADR-RS012). A directory resolves to its `index.html`, and a
//!   directory without its trailing slash 301s to it, as for `/simulators`.
//! - Images (ADR-RS013): an svg/png/webp/jpg/jpeg/gif file directly in `_assets/` or in a
//!   subfolder whose name does not start with `_` or `.`, so `![…](_assets/shot.png)` in a lesson
//!   renders from the file beside it.
//! - Recordings (ADR-RS016): an `.mp3` and its `.timings.json`, in the same places. A single
//!   `Range` is honoured, because a player seeks by asking for one. One that the repository left
//!   out of its archive is fetched when it is first asked for (ADR-RS017).
//!
//! Everything else under `_assets/` stays unpublished: diagram sources (`_diagrams/`), a `.d2`
//! file beside a screenshot, any other file.
//!
//! Gated like `/media`: a file of a PRIVATE source goes only to that source's readers (401 to an
//! anonymous caller, 403 to a signed-in one not on the list) and is sent `private, no-store`; the
//! bearer is verified only when the source turns out to be private. An iframe cannot send a
//! bearer, so on a private book the reader island fetches these files itself and hands the frame
//! a self-contained document (`web/src/islands/widgets/Simulator.tsx`).
//!
//! A miss is `no-store`: a CDN that keeps a 404 keeps it for hours, and the file it hides is
//! usually one that was pushed a minute later.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;

use crate::catalog::application::{Audiences, FetchError, Viewer};
use crate::catalog::domain::lesson_assets::{is_public_image, is_public_recording};
use crate::catalog::http::routes::LiveCatalogService;
use crate::catalog::infrastructure::{MountedSources, RemoteRecordings, SourceRoot};
use crate::identity::http::{LiveIdentityService, optional_user};
use crate::platform::blocking::run_blocking;
use crate::platform::file_body;
use crate::platform::simulator_routes::content_type_of;

const PUBLIC_CACHE: &str = "public, max-age=60";
const PRIVATE_CACHE: &str = "private, no-store";
const MISS_CACHE: &str = "no-store";
/// The one `_assets/` subtree this route publishes whole.
const SERVED: &str = "_simulators";

#[derive(Clone)]
pub struct ContentAssetRoutes {
    catalog: Arc<LiveCatalogService>,
    sources: MountedSources,
    audiences: Audiences,
    identity: Arc<LiveIdentityService>,
    /// `None` where nothing is fetched: every recording is on disk or does not exist.
    recordings: Option<Arc<RemoteRecordings>>,
}

impl ContentAssetRoutes {
    /// The live catalog (slug path → folder), the live mounted set (source → checkout) and the
    /// live audiences, so a source made private stops serving its assets on the same tick.
    pub fn mounted(
        catalog: Arc<LiveCatalogService>,
        sources: MountedSources,
        audiences: Audiences,
        identity: Arc<LiveIdentityService>,
        recordings: Option<Arc<RemoteRecordings>>,
    ) -> Self {
        Self {
            catalog,
            sources,
            audiences,
            identity,
            recordings,
        }
    }

    /// Fetch a recording that is not on disk, if the lesson at `slugs` plays it.
    async fn fetch_recording(
        &self,
        source: &SourceRoot,
        slugs: &[String],
        folder: &str,
        file: &str,
    ) -> Result<(), FetchError> {
        let absent = || FetchError::NotFound(file.to_owned());
        let recordings = self.recordings.as_ref().ok_or_else(absent)?;
        if !self.catalog.plays(slugs, file).await.unwrap_or(false) {
            return Err(absent());
        }
        let path = format!("{folder}/_assets/{file}");
        recordings.land(source, path.trim_start_matches('/')).await
    }

    pub fn routes(&self) -> Router {
        Router::new()
            .route("/content-assets/{*rest}", get(content_asset))
            .with_state(self.clone())
    }
}

/// What a request under `_assets/` may be.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    /// Inside `_simulators/`: any file, and directories by their `index.html`.
    Simulator,
    /// An image or a recording outside every `_` or `.` folder.
    Media,
}

/// `{slug path}/_assets/{file}` → the two halves and what the file may be, or `None` when there is
/// no `_assets` segment or the file is neither a simulator file nor public media.
fn split(rest: &str) -> Option<(Vec<String>, &str, Kind)> {
    let at = rest.find("/_assets/")?;
    let slugs: Vec<String> = rest[..at].split('/').map(ToOwned::to_owned).collect();
    let file = &rest[at + "/_assets/".len()..];
    if let Some(inside) = file.strip_prefix(SERVED) {
        return (inside.is_empty() || inside.starts_with('/')).then_some((slugs, file, Kind::Simulator));
    }
    (is_public_image(file) || is_public_recording(file)).then_some((slugs, file, Kind::Media))
}

enum Resolved {
    /// A file to stream: where it is, how long, and what it is.
    File(PathBuf, u64, &'static str),
    TrailingSlashRedirect,
}

/// `file` inside `<folder>/_assets/`, guarded: the realpath of the target must stay under the
/// realpath of the subtree its kind may read — `_assets/_simulators` for a simulator, `_assets`
/// for media — so a symlink cannot reach past it.
fn resolve_in(assets: &Path, file: &str, kind: Kind) -> Option<Resolved> {
    let served = match kind {
        Kind::Simulator => assets.join(SERVED),
        Kind::Media => assets.to_path_buf(),
    };
    let served_real = served.canonicalize().ok()?;
    let target = assets.join(file.trim_end_matches('/')).canonicalize().ok()?;
    if !target.starts_with(&served_real) {
        return None;
    }
    let file_path = if target.is_dir() {
        if kind == Kind::Media {
            return None;
        }
        // Relative script and style URLs resolve against the request path, so the directory
        // form must carry its trailing slash before its index is worth serving.
        if !file.ends_with('/') {
            return Some(Resolved::TrailingSlashRedirect);
        }
        let index = target.join("index.html");
        if !index.is_file() {
            return None;
        }
        index
    } else if target.is_file() {
        target
    } else {
        return None;
    };
    let len = file_path.metadata().ok()?.len();
    let content_type = content_type_of(&file_path);
    Some(Resolved::File(file_path, len, content_type))
}

fn miss() -> Response {
    (StatusCode::NOT_FOUND, [(header::CACHE_CONTROL, MISS_CACHE)]).into_response()
}

async fn content_asset(
    state: axum::extract::State<ContentAssetRoutes>,
    axum::extract::Path(rest): axum::extract::Path<String>,
    headers: HeaderMap,
) -> Response {
    let Some((slugs, file, kind)) = split(&rest) else {
        return miss();
    };
    let home = match state.catalog.asset_home(&slugs).await {
        Ok(Some(home)) => home,
        Ok(None) => return miss(),
        Err(_) => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
    };
    let (source_id, folder) = home;

    // Gate BEFORE touching the disk, so a private book does not even confirm which files exist.
    let audience = state.audiences.of(&source_id);
    let cache = if audience.is_private() {
        let viewer = match optional_user(&state.identity, &headers).await {
            Ok(Some(user)) => Viewer::User(user.username),
            Ok(None) => Viewer::Anonymous,
            Err((status, body)) => return (status, axum::Json(body.0)).into_response(),
        };
        if !audience.admits(&viewer) {
            let status = if matches!(viewer, Viewer::Anonymous) {
                StatusCode::UNAUTHORIZED
            } else {
                StatusCode::FORBIDDEN
            };
            return (status, [(header::CACHE_CONTROL, PRIVATE_CACHE)]).into_response();
        }
        PRIVATE_CACHE
    } else {
        PUBLIC_CACHE
    };

    let Some(source) = state
        .sources
        .snapshot()
        .into_iter()
        .find(|source| source.id == source_id)
    else {
        return miss();
    };
    let find = || {
        let (assets, file) = (source.root.join(&folder).join("_assets"), file.to_owned());
        run_blocking(move || resolve_in(&assets, &file, kind))
    };
    let mut resolved = find().await;
    if resolved.is_none() && is_public_recording(file) {
        match state.fetch_recording(&source, &slugs, &folder, file).await {
            Ok(()) => resolved = find().await,
            Err(FetchError::NotFound(_)) => {}
            // It exists, or may: say "not now" rather than "no such file".
            Err(_) => {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    [(header::CACHE_CONTROL, MISS_CACHE)],
                )
                    .into_response();
            }
        }
    }
    match resolved {
        Some(Resolved::File(path, total, content_type)) => {
            let range = headers
                .get(header::RANGE)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| file_body::parse_range(v, total));
            let (start, len) = range.map_or((0, total), |(start, end)| (start, end - start + 1));
            let Ok(body) = file_body::streamed(&path, start, len).await else {
                return miss();
            };
            let mut response = Response::builder()
                .header(header::CONTENT_TYPE, HeaderValue::from_static(content_type))
                .header(header::CACHE_CONTROL, HeaderValue::from_static(cache))
                .header(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"))
                .header(header::CONTENT_LENGTH, len);
            if let Some((start, end)) = range {
                response = response
                    .status(StatusCode::PARTIAL_CONTENT)
                    .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{total}"));
            }
            response
                .body(body)
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }
        Some(Resolved::TrailingSlashRedirect) => {
            match HeaderValue::from_str(&format!("/content-assets/{rest}/")) {
                Ok(location) => Response::builder()
                    .status(StatusCode::MOVED_PERMANENTLY)
                    .header(header::LOCATION, location)
                    .header(header::CACHE_CONTROL, HeaderValue::from_static(cache))
                    .body(Body::empty())
                    .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
                Err(_) => miss(),
            }
        }
        None => miss(),
    }
}

#[cfg(test)]
mod tests;
