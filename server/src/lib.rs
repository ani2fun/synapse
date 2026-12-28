//! The Synapse server — pragmatic hexagonal by bounded context. Each context owns
//! `domain/ application/ infrastructure/ http/` proportional to its
//! complexity; `platform` is the thin, flat cross-cutting context. `app()` assembles the full
//! HTTP surface; the binary (`main.rs`) is the wiring point.

pub mod authoring;
pub mod blog;
pub mod canvas;
pub mod catalog;
pub mod config;
pub mod execution;
pub mod identity;
pub mod insights;
pub mod listen;
pub mod maintenance;
pub mod notes;
pub mod platform;
pub mod progress;
pub mod shutdown;
pub mod submission;
pub mod tutoring;

use std::sync::Arc;

use axum::Router;
use axum::routing::get;
use blog::http::LiveBlogService;
use catalog::http::LiveCatalogService;
use execution::http::{ExecutionRoutesState, LiveRunService};
use identity::http::IdentityRoutesState;
use platform::admission::Admission;
use platform::rate_limiter::RateLimiter;
use submission::http::{LiveSubmitSolution, SubmissionRoutesState};
use synapse_shared::api::{ApiError, HealthStatus, Readiness};
use synapse_shared::blog::{BlogPostDto, BlogSummaryDto};
use synapse_shared::catalog::{BookEntryDto, ChapterDto, LessonPayloadDto, SynapseIndexDto};
use synapse_shared::execution::{FormatRequest, FormatResult, RunRequest, RunResult};
use synapse_shared::identity::{AuthConfigDto, MeDto};
use synapse_shared::insights::LessonViewDto;
use synapse_shared::search::{SearchHitDto, SearchResultsDto, SnippetSegmentDto};
use synapse_shared::submission::{
    AllowlistEntryDto, DeleteResultDto, GrantRequestDto, SubmissionAcceptedDto, SubmissionDto,
    SubmitAccessDto, SubmitRequestDto,
};
use tower_http::compression::Predicate as _;
use utoipa::OpenApi;

/// Everything `app` composes — one wiring struct so `main` and the ITs build the same graph
/// field by field.
///
/// Generic (dependency inversion at the wiring boundary) over the three ports a test wants to fake
/// through the FULL router: the allowlist, the lesson-view store, and the tutor client. The
/// defaults are the production adapters, so `main` and the common IT helper spell nothing
/// extra; an IT that passes a fake gets the whole `app()` — layer stack included — instead
/// of assembling its own sub-router. `submit` stays concrete on purpose: its `List` param is
/// the Postgres allowlist, and parameterizing the four-param service through here would be
/// generics sprawl for no current test need (the admin router is what the fakes exercise).
pub struct AppDeps<
    L = submission::infrastructure::PostgresSubmissionAllowlist,
    V = insights::PostgresLessonViews,
    C = tutoring::infrastructure::OllamaTutorClient,
> where
    L: submission::application::SubmissionAllowlist + 'static,
    V: insights::LessonViewStore + 'static,
    C: tutoring::application::TutorClient + 'static,
{
    pub catalog: Arc<LiveCatalogService>,
    pub run: Arc<LiveRunService>,
    pub submit: Arc<LiveSubmitSolution>,
    pub ident: IdentityRoutesState,
    pub blog: Arc<LiveBlogService>,
    pub limiter: Arc<RateLimiter>,
    /// Runs in flight in the sandbox — per caller and in total (`platform::admission`).
    pub admission: Arc<Admission>,
    /// The allowlist store the admin panel manages (the submit gate holds its own Arc).
    pub allowlist: Arc<L>,
    /// Readership: the catalog records into it, the admin panel reads it.
    pub views: Arc<V>,
    /// Per-user completion: the reader syncs its ✓ ticks here, an accepted submission records
    /// into it, and `/account`'s "Reset progress" clears it. Concrete (one Postgres store) —
    /// no test fakes it through the router, unlike the three generic ports above.
    pub progress: Arc<progress::PostgresProblemProgress>,
    /// Saved design canvases: the Think pane writes here and `/account`'s erase clears it.
    /// Concrete for the same reason `progress` is — one Postgres store, nothing fakes it.
    pub canvas: Arc<canvas::PostgresCanvasStore>,
    /// Problem notes: the Notes tab syncs here and `/account`'s erase clears it. Concrete, like
    /// `canvas`.
    pub notes: Arc<notes::PostgresNoteStore>,
    /// The Astro SSR sidecar serving the pages. `Some` mounts `astro_proxy` as the router
    /// FALLBACK (registered routes always win); `None` (dev without a web tier) serves the
    /// API alone with a plain-text pointer at `/`.
    pub astro_url: Option<String>,
    /// Public origin for the sitemap's absolute URLs.
    pub site_url: String,
    /// The live mounted set the sync loop republishes — `/media` and `/simulators` probe every
    /// checkout's `_media/` / `_simulators/` tree through it, so a satellite registered at
    /// runtime serves both without a redeploy.
    pub mounted: catalog::infrastructure::MountedSources,
    /// Who may read each mounted source — the same handle the catalog gates on, so `/media`
    /// refuses a private source's files to everyone the catalog refuses its prose to.
    pub audiences: catalog::application::Audiences,
    /// Fetches a recording its repository left out of the archive, when a lesson first plays it
    /// (RS017). `None` where no satellite is fetched.
    pub recordings: Option<Arc<catalog::infrastructure::RemoteRecordings>>,
    /// The `d2-render` sidecar. `None` leaves `/api/synapse/d2` unmounted entirely.
    pub d2_render_url: Option<String>,
    /// Answers `/api/ready`: Postgres in the binary, the same lazy pool in ITs (which then
    /// report it down — the honest answer for a store that is not there).
    pub readiness: Arc<dyn platform::health::ReadinessProbe>,
    /// Holds `/api/ready` at 503 until the registered books have been fetched once (RS018).
    pub library: platform::health::LibraryGate,
    /// The coach: when disabled the chat route is never mounted — a structural 404.
    pub tutor: tutoring::http::TutorRoutesState<C>,
    /// In-app prose editing. `None` (`CONTENT_FORGE=off`) leaves the whole `/api/edits` surface
    /// and its admin allowlist unmounted — the same structural 404 the coach gets, rather than a
    /// flag re-checked on every request.
    pub authoring: Option<authoring::http::AuthoringRoutesState>,
    /// The source registry the admin panel manages: which repositories feed the library. `None`
    /// leaves `/api/admin/content-sources` unmounted, the same structural 404 the coach gets.
    /// Concrete, like `progress`: one Postgres store, and no test fakes it through the router.
    pub content_sources: Option<
        catalog::http::admin::ContentSourceRoutesState<catalog::infrastructure::PostgresContentSources>,
    >,
    /// Lessons read aloud. `None` (no `SYNAPSE_TTS_URL`) leaves every `/api/listen` route and its
    /// admin allowlist unmounted — the structural 404 the page reads as "not offered here".
    pub listen: Option<listen::http::ListenRoutesState>,
}

/// The file routes that read a mounted checkout directly: `/media`, `/simulators` and the
/// lesson-local `/content-assets`. The gated ones share the live audiences with the catalog, so a
/// source made private stops serving its files on the same tick as its prose.
fn file_routes<L, V, C>(deps: &AppDeps<L, V, C>) -> Router
where
    L: submission::application::SubmissionAllowlist + 'static,
    V: insights::LessonViewStore + 'static,
    C: tutoring::application::TutorClient + 'static,
{
    let (mounted, audiences) = (&deps.mounted, &deps.audiences);
    let media = platform::media_routes::MediaRoutes::mounted(
        mounted.clone(),
        audiences.clone(),
        Arc::clone(&deps.ident.identity),
    );
    let simulators = platform::simulator_routes::SimulatorRoutes::mounted(mounted.clone(), audiences.clone());
    let content_assets = platform::content_asset_routes::ContentAssetRoutes::mounted(
        Arc::clone(&deps.catalog),
        mounted.clone(),
        audiences.clone(),
        Arc::clone(&deps.ident.identity),
        deps.recordings.clone(),
    );
    Router::new()
        .merge(media.routes())
        .merge(simulators.routes())
        .merge(content_assets.routes())
}

/// The contexts a deployment may leave out. Each is absent rather than gated when unconfigured —
/// a structural 404, never a flag re-checked per request.
fn optional_routes(
    authoring: Option<authoring::http::AuthoringRoutesState>,
    content_sources: Option<
        catalog::http::admin::ContentSourceRoutesState<catalog::infrastructure::PostgresContentSources>,
    >,
    listen: Option<listen::http::ListenRoutesState>,
) -> Router {
    let mut routes = Router::new();
    // In-app editing mounts only where a forge is configured; `CONTENT_FORGE=off` leaves
    // `/api/edits` and its admin allowlist absent rather than gated.
    if let Some(state) = authoring {
        routes = routes.merge(authoring::http::routes(state));
    }
    // The registry mounts wherever a store is wired; without it, satellites simply cannot be
    // registered and the library is the primary checkout alone.
    if let Some(state) = content_sources {
        routes = routes.merge(catalog::http::admin::routes(state));
    }
    // Listening mounts only where a speech engine is configured (`SYNAPSE_TTS_URL`).
    if let Some(state) = listen {
        routes = routes.merge(listen::http::routes(state));
    }
    routes
}

/// The assembled HTTP surface. Contexts contribute their routers here; integration tests drive
/// this exact router, so what the suite exercises is what the binary serves. Precedence: API
/// (cache-stamped) → `/media` → robots/sitemap → the Astro page proxy as the
/// FALLBACK, so a registered route can never be shadowed by a page path.
pub fn app<L, V, C>(deps: AppDeps<L, V, C>) -> Router
where
    L: submission::application::SubmissionAllowlist + 'static,
    V: insights::LessonViewStore + 'static,
    C: tutoring::application::TutorClient + 'static,
{
    let files = file_routes(&deps);
    let submissions = SubmissionRoutesState {
        submit: deps.submit,
        identity: Arc::clone(&deps.ident.identity),
        limiter: Arc::clone(&deps.limiter),
        admission: Arc::clone(&deps.admission),
    };
    let execution = ExecutionRoutesState {
        run: deps.run,
        identity: Arc::clone(&deps.ident.identity),
        limiter: deps.limiter,
        admission: deps.admission,
    };
    // Crawler plumbing mounts UNCONDITIONALLY, before the page proxy: robots + sitemap are
    // generated from the in-memory catalog, which lives in THIS process.
    let seo = platform::seo_routes::SeoRoutesState {
        catalog: Arc::clone(&deps.catalog),
        site_url: deps.site_url.clone(),
    };
    let security = platform::security_headers::SecurityHeaders::new(&deps.ident.issuer);
    let admin = submission::http::admin::AdminRoutesState {
        allowlist: deps.allowlist,
        identity: Arc::clone(&deps.ident.identity),
        admin_users: Arc::clone(&deps.ident.admin_users),
    };
    let readership = insights::http::InsightsRoutesState {
        views: Arc::clone(&deps.views),
        identity: Arc::clone(&deps.ident.identity),
        admin_users: Arc::clone(&deps.ident.admin_users),
    };
    // One write budget for the three per-reader stores, kept in memory like the run budget.
    let writes = Arc::new(RateLimiter::for_writes());
    let progress_state = progress::http::ProgressRoutesState {
        progress: deps.progress,
        identity: Arc::clone(&deps.ident.identity),
        catalog: Arc::clone(&deps.catalog),
        writes: Arc::clone(&writes),
    };
    let canvas_state = canvas::http::CanvasRoutesState {
        canvas: deps.canvas,
        identity: Arc::clone(&deps.ident.identity),
        catalog: Arc::clone(&deps.catalog),
        writes: Arc::clone(&writes),
    };
    let notes_state = notes::http::NotesRoutesState {
        notes: deps.notes,
        identity: Arc::clone(&deps.ident.identity),
        catalog: Arc::clone(&deps.catalog),
        writes,
    };
    let catalog_state = catalog::http::routes::CatalogRoutesState {
        service: deps.catalog,
        views: deps.views,
        identity: Arc::clone(&deps.ident.identity),
    };
    let api = Router::new()
        .merge(platform::http::routes(deps.readiness, deps.library))
        .merge(catalog::http::routes(catalog_state))
        .merge(execution::http::routes(execution))
        .merge(submission::http::routes(submissions))
        .merge(identity::http::routes(deps.ident))
        .merge(blog::http::routes(deps.blog))
        .merge(submission::http::admin::routes(admin))
        .merge(insights::http::routes(readership))
        .merge(progress::http::routes(progress_state))
        .merge(canvas::http::routes(canvas_state))
        .merge(notes::http::routes(notes_state))
        .merge(tutoring::http::routes(deps.tutor))
        .merge(optional_routes(deps.authoring, deps.content_sources, deps.listen));
    let mut router = api
        .layer(axum::middleware::from_fn(platform::content_cache_control::stamp))
        .merge(files)
        .merge(
            deps.d2_render_url
                .as_deref()
                .map(platform::d2_render_proxy::routes)
                .unwrap_or_default(),
        )
        .merge(platform::seo_routes::routes(seo));
    if let Some(astro_url) = deps.astro_url.as_deref() {
        // The page front door: a FALLBACK, so every registered route above keeps winning and
        // the sidecar's 404 page becomes the site 404.
        let proxy = platform::astro_proxy::AstroProxy::new(astro_url);
        router = router.fallback(axum::routing::any(platform::astro_proxy::handle).with_state(proxy));
    } else {
        router = router.route(
            "/",
            get(|| async {
                "synapse server — API only (set SYNAPSE_ASTRO_URL for pages); see /api/health"
            }),
        );
    }
    // Outermost OF THE APPLICATION SUB-TREES: the security stamp covers every route class —
    // API, proxy, static, and error responses alike. The TRANSPORT layers wrap further out
    // still: compression (gzip/deflate at the ORIGIN — a CDN edge-compressing still pulls fat
    // bytes across the tunnel — with sub-KiB responses left alone), then limits, then
    // telemetry as the true outermost layer.
    let stamped = router
        .layer(axum::middleware::from_fn_with_state(
            security,
            platform::security_headers::stamp,
        ))
        .layer(compression());
    // Edge limits sit INSIDE tracing and outside everything else: a request killed by the
    // timeout should still produce a span saying so, but nothing below should get the chance
    // to read an unbounded body first. The error cache policy wraps them, so their own 413
    // and 504 leave as `no-store` too.
    let bounded = platform::limits::apply(stamped).layer(axum::middleware::from_fn(
        platform::content_cache_control::no_store_on_errors,
    ));
    // Tracing wraps everything, outside even compression: a span that starts
    // inside the header layers cannot report on them, and a request rejected at the edge is
    // exactly the one worth having a trace for.
    platform::telemetry::apply(bounded)
}

/// The origin compression layer: gzip/deflate for anything over 1 KiB, except audio, video and
/// raster images. Its own function so `app` stays inside clippy's `too_many_lines` budget.
fn compression() -> tower_http::compression::CompressionLayer<impl tower_http::compression::Predicate> {
    tower_http::compression::CompressionLayer::new()
        .gzip(true)
        .deflate(true)
        // Never audio: MP3 is already compressed, and gzip would BUFFER a listen stream
        // that is meant to start playing while the rest is still being synthesised.
        // Never video or raster images either (SVG still compresses): they are already
        // compressed, so gzip only burns CPU — a 100 MB lesson video crawled through at
        // ~7 MB/s — and it drops Content-Length and Range support, so a player cannot seek.
        // A custom predicate replaces tower-http's DefaultPredicate, which is what skipped
        // images before; hence the explicit IMAGES.
        .compress_when(
            tower_http::compression::predicate::SizeAbove::new(1024)
                .and(tower_http::compression::predicate::NotForContentType::const_new(
                    "audio/",
                ))
                .and(tower_http::compression::predicate::NotForContentType::const_new(
                    "video/",
                ))
                .and(tower_http::compression::predicate::NotForContentType::IMAGES),
        )
}

/// The code-first OpenAPI document (utoipa). The contract-lock test diffs this rendered
/// document against `api/openapi.oracle.yaml`, the committed reference copy of the API
/// contract; endpoints are code-first, so they appear here first and the reference copy
/// grows as endpoints are added.
#[derive(OpenApi)]
#[openapi(
    info(title = "Synapse API", version = "0.1.0"),
    paths(
        platform::http::get_health,
        platform::http::get_ready,
        catalog::http::routes::get_synapse_index,
        catalog::http::routes::search_catalog,
        catalog::http::routes::get_synapse_lesson,
        execution::http::run_code,
        execution::http::format_code,
        submission::http::submit_solution,
        submission::http::submit_access,
        submission::http::get_submission,
        submission::http::list_submissions,
        submission::http::delete_submission,
        submission::http::erase_all,
        identity::http::get_me,
        identity::http::get_auth_config,
        identity::http::delete_me,
        blog::http::list_posts,
        blog::http::get_post,
        submission::http::admin::list_allowlist,
        submission::http::admin::grant_allowlist,
        submission::http::admin::revoke_allowlist,
        insights::http::list_lesson_views,
        progress::http::mark_progress,
        progress::http::list_progress,
        progress::http::unmark_progress,
        progress::http::reset_progress,
        canvas::http::save_entry,
        canvas::http::list_entries,
        canvas::http::delete_entry,
        canvas::http::erase_all,
        notes::http::get_note,
        notes::http::save_note,
        notes::http::erase_all,
        tutoring::http::tutor_config,
        tutoring::http::tutor_chat,
        authoring::http::get_config,
        authoring::http::get_source,
        authoring::http::propose_edit,
        authoring::http::list_mine,
        authoring::http::admin::list_content_editors,
        authoring::http::admin::grant_content_editor,
        authoring::http::admin::revoke_content_editor,
        catalog::http::admin::list_content_sources,
        catalog::http::admin::register_content_source,
        catalog::http::admin::remove_content_source,
        catalog::http::admin::sync_now,
        catalog::http::admin::content_warnings,
        catalog::http::admin::list_readers,
        catalog::http::admin::grant_reader,
        catalog::http::admin::revoke_reader,
        listen::http::get_config,
        listen::http::start_listen,
        listen::http::marks,
        listen::http::list_listeners,
        listen::http::grant_listener,
        listen::http::revoke_listener
    ),
    components(schemas(
        HealthStatus,
        Readiness,
        ApiError,
        SynapseIndexDto,
        SearchResultsDto,
        SearchHitDto,
        SnippetSegmentDto,
        // `BookDto.entries` and `ChapterDto.entries` carry `schema(no_recursion)` (they are
        // genuinely self-referential trees) — that stops utoipa's auto-walk from EVER reaching
        // `BookEntryDto`/`ChapterDto`, so without listing them here the rendered document has a
        // dangling `$ref` no `cargo test` catches (the contract-lock test only checks schemas
        // named in the committed reference copy, and it does not name these).
        // `openapi-typescript` is a stricter reader than our own tests — it surfaced this
        // generating `schema.gen.ts`.
        BookEntryDto,
        ChapterDto,
        LessonPayloadDto,
        // Reached only through `LessonPayloadDto.tests` — list them so the `$ref` resolves for
        // `openapi-typescript` (a stricter reader than the contract-lock test).
        synapse_shared::execution::ArgSpec,
        synapse_shared::execution::TestCase,
        synapse_shared::execution::TestSpec,
        // Reached only through `LessonPayloadDto.version`, for the same reason.
        synapse_shared::catalog::BookVersionDto,
        RunRequest,
        RunResult,
        FormatRequest,
        FormatResult,
        SubmitRequestDto,
        SubmissionAcceptedDto,
        SubmitAccessDto,
        SubmissionDto,
        DeleteResultDto,
        MeDto,
        AuthConfigDto,
        BlogSummaryDto,
        BlogPostDto,
        AllowlistEntryDto,
        GrantRequestDto,
        LessonViewDto,
        synapse_shared::progress::ProgressListDto,
        synapse_shared::progress::MarkProgressRequestDto,
        synapse_shared::canvas::CanvasIdeaDto,
        synapse_shared::canvas::CanvasBodyDto,
        synapse_shared::canvas::SaveCanvasRequestDto,
        synapse_shared::canvas::CanvasEntryDto,
        synapse_shared::notes::SaveNoteRequestDto,
        synapse_shared::notes::NoteDto,
        synapse_shared::tutor::ChatMessage,
        synapse_shared::tutor::TutorConfigDto,
        synapse_shared::tutor::TutorChatRequestDto,
        synapse_shared::tutor::TutorChatResponseDto,
        synapse_shared::authoring::EditConfigDto,
        synapse_shared::authoring::EditSourceDto,
        synapse_shared::authoring::ProposeEditRequestDto,
        synapse_shared::authoring::EditRequestDto,
        synapse_shared::catalog::ContentSourceDto,
        synapse_shared::catalog::RegisterContentSourceDto,
        synapse_shared::catalog::CatalogWarningDto,
        synapse_shared::catalog::ContentReaderDto,
        synapse_shared::listen::ListenConfigDto,
        synapse_shared::listen::ListenVoiceDto,
        synapse_shared::listen::ListenRequestDto,
        synapse_shared::listen::ListenTicketDto,
        synapse_shared::listen::ListenMarksDto
    ))
)]
pub struct ApiDoc;
