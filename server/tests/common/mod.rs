//! Shared IT plumbing: the real assembled router over a filesystem repo.

use std::path::Path;
use std::sync::Arc;

use axum::Router;
use synapse_server::AppDeps;
use synapse_server::authoring::application::ProposeEdit;
use synapse_server::authoring::http::AuthoringRoutesState;
use synapse_server::authoring::infrastructure::{
    ConfiguredForges, FsLessonSource, PostgresContentEditors, PostgresEditRequests,
};
use synapse_server::blog::application::BlogService;
use synapse_server::blog::infrastructure::FileSystemBlogRepository;
use synapse_server::canvas::PostgresCanvasStore;
use synapse_server::catalog::application::CatalogService;
use synapse_server::catalog::domain::content_tree::PRIMARY_SOURCE_ID;
use synapse_server::catalog::infrastructure::{FileSystemContentRepository, MountedSources, SourceRoot};
use synapse_server::execution::application::RunCodeService;
use synapse_server::execution::infrastructure::GoJudgeRunner;
use synapse_server::identity::application::IdentityService;
use synapse_server::identity::domain::Username;
use synapse_server::identity::http::{IdentityRoutesState, LiveIdentityService};
use synapse_server::identity::infrastructure::{JwksTokenVerifier, KeycloakAdminClient};
use synapse_server::notes::PostgresNoteStore;
use synapse_server::platform::admission::Admission;
use synapse_server::platform::rate_limiter::{RateLimitBucket, RateLimiter};
use synapse_server::progress::PostgresProblemProgress;
use synapse_server::submission::application::SubmitSolution;
use synapse_server::submission::infrastructure::{
    FsProblemTests, PostgresSubmissionAllowlist, PostgresSubmissionRepository, ProgressRecorderAdapter,
};
use synapse_server::tutoring::application::TutoringService;
use synapse_server::tutoring::http::TutorRoutesState;
use synapse_server::tutoring::infrastructure::OllamaTutorClient;

/// A budget big enough that only the dedicated rate-limit ITs ever hit it.
const TEST_BUCKET: RateLimitBucket = RateLimitBucket {
    window_seconds: 60,
    limit: 10_000,
};

/// A fixture name, built through the same constructor the verifier uses — a test that spelled
/// one for itself could assert a gate or a grant the running server does not have.
pub fn username(raw: &str) -> Username {
    Username::parse(raw).expect("a fixture names somebody")
}

/// The default wiring over a content root — tests tweak fields before `synapse_server::app`.
/// A nonexistent root is valid (empty catalog + blog); port 9 (discard) refuses connections,
/// so executor/issuer default to unreachable; the pool is LAZY so store-free routes
/// stay green; `astro_url` is absent so `/` falls back to the plain API-only pointer text.
#[allow(dead_code)] // each IT binary compiles common on its own; not all use every helper
pub fn deps(content_root: &Path) -> AppDeps {
    deps_with(
        content_root,
        "http://127.0.0.1:9",
        None,
        "http://127.0.0.1:9/realms/synapse",
    )
}

/// A pool that will never connect (port 9 = discard) — store-backed routes answer honestly
/// (503 / empty) without a database.
///
/// The short `acquire_timeout` is load-bearing for CI time: sqlx retries a refused connect until
/// the timeout, and its 30 s default made every store-touching test wait exactly 30 s for an
/// answer that is already certain.
fn lazy_pool() -> sqlx::PgPool {
    sqlx::postgres::PgPoolOptions::new()
        .acquire_timeout(std::time::Duration::from_millis(500))
        .connect_lazy("postgres://nobody:nowhere@127.0.0.1:9/none")
        .unwrap_or_else(|e| unreachable!("lazy pools do not connect: {e}"))
}

/// The lazy-pool default stores + the disabled tutor, for ITs that fake only ONE of the
/// three swappable ports and want the production shape for the rest.
#[allow(dead_code)]
pub fn lazy_allowlist() -> Arc<PostgresSubmissionAllowlist> {
    Arc::new(PostgresSubmissionAllowlist::new(lazy_pool()))
}
#[allow(dead_code)]
pub fn lazy_views() -> Arc<synapse_server::insights::PostgresLessonViews> {
    Arc::new(synapse_server::insights::PostgresLessonViews::new(lazy_pool()))
}
#[allow(dead_code)]
pub fn tutor_off() -> TutorRoutesState<OllamaTutorClient> {
    TutorRoutesState {
        service: Arc::new(TutoringService::new(OllamaTutorClient::new(
            "http://127.0.0.1:9",
            "llama3.1",
        ))),
        enabled: false,
        model: "llama3.1".to_owned(),
    }
}

/// The FULL app with caller-supplied stores for the three fakeable ports: an IT that fakes
/// one port passes the defaults above for the others and still drives the whole router —
/// layer stack included — instead of assembling its own sub-router.
#[allow(dead_code)]
pub fn app_with_stores<L, V, C>(
    issuer: &str,
    allowlist: Arc<L>,
    views: Arc<V>,
    tutor: TutorRoutesState<C>,
) -> Router
where
    L: synapse_server::submission::application::SubmissionAllowlist + 'static,
    V: synapse_server::insights::LessonViewStore + 'static,
    C: synapse_server::tutoring::application::TutorClient + 'static,
{
    let base = deps_with(Path::new("__no_content__"), "http://127.0.0.1:9", None, issuer);
    synapse_server::app(AppDeps {
        allowlist,
        views,
        tutor,
        content_sources: None,
        listen: None,
        catalog: base.catalog,
        run: base.run,
        submit: base.submit,
        ident: base.ident,
        blog: base.blog,
        limiter: base.limiter,
        admission: base.admission,
        progress: base.progress,
        canvas: base.canvas,
        notes: base.notes,
        astro_url: base.astro_url,
        site_url: base.site_url,
        mounted: base.mounted,
        audiences: base.audiences,
        recordings: base.recordings,
        d2_render_url: None,
        readiness: base.readiness,
        library: base.library,
        authoring: base.authoring,
    })
}

/// The knobs every IT combination needs: executor, database, issuer.
pub fn deps_with(
    content_root: &Path,
    executor_url: &str,
    pool: Option<sqlx::PgPool>,
    issuer: &str,
) -> AppDeps {
    let pool = pool.unwrap_or_else(lazy_pool);
    let repo = FileSystemContentRepository::new(content_root, true);
    let runner = Arc::new(RunCodeService::new(GoJudgeRunner::new(executor_url, 100)));
    let allowlist = Arc::new(PostgresSubmissionAllowlist::new(pool.clone()));
    let views = Arc::new(synapse_server::insights::PostgresLessonViews::new(pool.clone()));
    let readiness = Arc::new(synapse_server::platform::readiness::PgReadiness::new(
        pool.clone(),
    ));
    let progress = Arc::new(PostgresProblemProgress::new(pool.clone()));
    let canvas = Arc::new(PostgresCanvasStore::new(pool.clone()));
    let notes = Arc::new(PostgresNoteStore::new(pool.clone()));
    let editors = Arc::new(PostgresContentEditors::new(pool.clone()));
    let edit_requests = Arc::new(PostgresEditRequests::new(pool.clone()));
    // Gate OFF (the dev default) — the gate tests exercise it over in-memory fakes.
    let submit = Arc::new(SubmitSolution::new(
        Arc::new(PostgresSubmissionRepository::new(pool)),
        Arc::new(FsProblemTests::new(FileSystemContentRepository::new(
            content_root,
            true,
        ))),
        Arc::clone(&runner),
        Arc::clone(&allowlist),
        false,
        Arc::new(ProgressRecorderAdapter::new(Arc::clone(&progress))),
    ));
    let ident = IdentityRoutesState {
        identity: Arc::new(IdentityService::new(
            JwksTokenVerifier::new(issuer, "synapse-web"),
            KeycloakAdminClient::new(issuer, "synapse-admin", "dev-admin-secret"),
        )),
        issuer: issuer.to_owned(),
        audience: "synapse-web".to_owned(),
        // The dev default ("tester") — the minted IT token IS tester, so admin ITs pass the gate.
        admin_users: Arc::new(std::collections::HashSet::from([username("tester")])),
    };
    let limiter = Arc::new(RateLimiter::new(TEST_BUCKET, TEST_BUCKET, TEST_BUCKET));
    // Content editing MOUNTED, in dry-run — the routes, the gates and the error mapping are all
    // real, and only the forge call is skipped. An IT that wants it absent sets `authoring: None`.
    let authoring = Some(AuthoringRoutesState {
        service: Arc::new(ProposeEdit::new(
            Arc::new(FsLessonSource::new(FileSystemContentRepository::new(
                content_root,
                true,
            ))),
            Arc::clone(&editors),
            edit_requests,
            Arc::new(ConfiguredForges::single(
                "dry-run",
                "",
                "https://synapse.test",
                "test/content",
                "main",
            )),
        )),
        identity: Arc::clone(&ident.identity),
        editors,
        admin_users: Arc::clone(&ident.admin_users),
        limiter: Arc::clone(&limiter),
    });
    AppDeps {
        catalog: Arc::new(CatalogService::new(repo)),
        run: runner,
        submit,
        ident,
        allowlist,
        views,
        progress,
        canvas,
        notes,
        // The dev default: coach OFF — chat is a structural 404 (the tutor ITs build their own).
        tutor: TutorRoutesState {
            service: Arc::new(TutoringService::new(OllamaTutorClient::new(
                "http://127.0.0.1:9",
                "llama3.1",
            ))),
            enabled: false,
            model: "llama3.1".to_owned(),
        },
        blog: Arc::new(BlogService::new(FileSystemBlogRepository::new(
            content_root,
            true,
        ))),
        limiter,
        // Roomy: an IT that is not about admission must never be refused by it.
        admission: Arc::new(Admission::new(100, 100)),
        astro_url: None,
        site_url: "https://synapse.test".to_owned(),
        // The single-checkout shape the binary boots with before any satellite lands.
        mounted: MountedSources::new(vec![SourceRoot::new(PRIMARY_SOURCE_ID, content_root)]),
        audiences: synapse_server::catalog::application::Audiences::default(),
        recordings: None,
        d2_render_url: None,
        readiness,
        library: synapse_server::platform::health::LibraryGate::opened(),
        authoring,
        content_sources: None,
        listen: None,
    }
}

/// The full app over a content root (integration tests drive the REAL stack, middleware and
/// all).
#[allow(dead_code)]
pub fn app_over(content_root: &Path) -> Router {
    synapse_server::app(deps(content_root))
}

/// The full app with an explicit go-judge base URL.
#[allow(dead_code)]
pub fn app_with_executor(content_root: &Path, executor_url: &str) -> Router {
    synapse_server::app(deps_with(
        content_root,
        executor_url,
        None,
        "http://127.0.0.1:9/realms/synapse",
    ))
}

/// The full app with an explicit database too (the gated Postgres ITs).
#[allow(dead_code)]
pub fn app_with(content_root: &Path, executor_url: &str, pool: Option<sqlx::PgPool>) -> Router {
    synapse_server::app(deps_with(
        content_root,
        executor_url,
        pool,
        "http://127.0.0.1:9/realms/synapse",
    ))
}

/// The full app with an explicit OIDC issuer (the identity ITs run a local JWKS stub).
#[allow(dead_code)]
pub fn app_with_issuer(
    content_root: &Path,
    executor_url: &str,
    pool: Option<sqlx::PgPool>,
    issuer: &str,
) -> Router {
    synapse_server::app(deps_with(content_root, executor_url, pool, issuer))
}

// ─────────────────────────────────────────────────────────────────────────────
// IDENTITY — a local JWKS stub that mints tokens the REAL verifier accepts
// ─────────────────────────────────────────────────────────────────────────────
// Any IT that drives an authenticated route needs a bearer the production
// `JwksTokenVerifier` will validate. `stub_realm` serves the matching public key at
// the realm's JWKS path; `mint` signs a token with its private half. No Keycloak, no
// network beyond loopback — the same seam every authed IT shares.

const TEST_PEM: &str = include_str!("../fixtures/test-only-rsa.pem");
const TEST_KID: &str = "synapse-test";
/// The modulus of the fixture key, base64url — the public half `stub_realm` publishes.
const TEST_N_B64: &str = "zhViOX4PnOD51OW9MWknnaOwPKP1lodDI-BX4tk4Ulq6yj816CV89b9F-TXuUkHEXToXrheogf8gAIuYpx1PJD-e2spf9mIbKqmMFTSHZv36GIWsZ-afRr9vhSFhRkf8Jix9Yoo8au9JnbhkkkexXWg_j-w-ct5jTXwBBq-Sy72ijxKZ3Hrv0IkKIdYbwbVY57FLd7GM_cJOioCsqZuuw3HscaP33CUIpuXWam-q5tejXFlR7ldo9qrpuuPfcJUwh9Jgz4UA79asREpyyKkOv7IczvXODWYtSQYRK6bLgpuiIvwiDQ8M2K02OH-dYtIJ2euWYH6h2VNqabcZ36zDFw";

/// Spawn a loopback realm serving the fixture key's JWKS; returns its issuer URL.
#[allow(dead_code)]
pub async fn stub_realm() -> String {
    use axum::http::header;
    use axum::routing::get;

    let jwks = serde_json::json!({
        "keys": [{ "kty": "RSA", "alg": "RS256", "use": "sig", "kid": TEST_KID, "n": TEST_N_B64, "e": "AQAB" }]
    })
    .to_string();
    let app = Router::new().route(
        "/realms/synapse/protocol/openid-connect/certs",
        get(move || {
            let jwks = jwks.clone();
            async move { ([(header::CONTENT_TYPE, "application/json")], jwks) }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let issuer = format!("http://{}/realms/synapse", listener.local_addr().unwrap());
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    issuer
}

/// The identity service an IT that assembles its OWN sub-router needs — the same verifier the
/// full app builds, pointed at a stub realm.
#[allow(dead_code)]
pub fn identity_for(issuer: &str) -> Arc<LiveIdentityService> {
    Arc::new(IdentityService::new(
        JwksTokenVerifier::new(issuer, "synapse-web"),
        KeycloakAdminClient::new(issuer, "synapse-admin", "dev-admin-secret"),
    ))
}

/// Audiences for satellites everyone may read. A mounted satellite nobody names is served to
/// nobody, so a test that mounts one by hand says so, as the sync loop does in production.
#[allow(dead_code)]
pub fn public_sources(ids: &[&str]) -> synapse_server::catalog::application::Audiences {
    use synapse_server::catalog::application::{Audience, Audiences};
    Audiences::pinned(
        ids.iter()
            .map(|id| ((*id).to_owned(), Audience::Public))
            .collect(),
    )
}

/// A REAL Postgres pool with migrations applied, or `None` when `POSTGRES_IT` is unset — the same
/// gate `postgres_it` rides, so a store-backed IT skips (green) unless a database is present.
#[allow(dead_code)]
pub async fn gated_pool() -> Option<sqlx::PgPool> {
    if std::env::var("POSTGRES_IT").is_err() {
        eprintln!("skipped (set POSTGRES_IT=1 with docker compose db on :5532)");
        return None;
    }
    let url = std::env::var("DATABASE_URL")
        .unwrap_or_else(|_| "postgres://synapse:synapse@localhost:5532/synapse_rs".to_owned());
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(4)
        .connect(&url)
        .await
        .expect("POSTGRES_IT set but the database is unreachable");
    sqlx::migrate!("../migrations").run(&pool).await.unwrap();
    Some(pool)
}

/// A signed RS256 bearer for `username` on `issuer` — `sub` is `sub-<username>`, valid 5 minutes.
#[allow(dead_code)]
pub fn mint(issuer: &str, username: &str) -> String {
    use std::time::{SystemTime, UNIX_EPOCH};

    use jsonwebtoken::{Algorithm, EncodingKey, Header};

    let now = i64::try_from(SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs()).unwrap();
    let claims = serde_json::json!({
        "sub": format!("sub-{username}"),
        "iss": issuer,
        "exp": now + 300,
        "aud": "account",
        "azp": "synapse-web",
        "preferred_username": username,
    });
    let mut header = Header::new(Algorithm::RS256);
    header.kid = Some(TEST_KID.to_owned());
    let key = EncodingKey::from_rsa_pem(TEST_PEM.as_bytes()).unwrap();
    jsonwebtoken::encode(&header, &claims, &key).unwrap()
}

/// A library with one public lesson, `learn/dsa/intro`, for the routes that check a lesson exists
/// before they write.
#[allow(dead_code)]
pub fn one_lesson_library() -> tempfile::TempDir {
    let dir = tempfile::tempdir().expect("a temp dir");
    for (relative, text) in [
        ("01-learn/category.json", r#"{"title": "Learn"}"#),
        ("01-learn/02-dsa/book.json", r#"{"title": "DSA"}"#),
        ("01-learn/02-dsa/01-intro.md", "# Intro\nwelcome"),
    ] {
        let file = dir.path().join(relative);
        std::fs::create_dir_all(file.parent().expect("a parent")).expect("the folders");
        std::fs::write(file, text).expect("the file");
    }
    dir
}

/// Send one authenticated JSON write and answer its status and decoded body.
#[allow(dead_code)]
pub async fn authed_write(
    app: Router,
    method: &str,
    uri: &str,
    bearer: &str,
    body: serde_json::Value,
) -> (axum::http::StatusCode, serde_json::Value) {
    use tower::ServiceExt;
    let response = app
        .oneshot(
            axum::http::Request::builder()
                .method(method)
                .uri(uri)
                .header(axum::http::header::CONTENT_TYPE, "application/json")
                .header(axum::http::header::AUTHORIZATION, format!("Bearer {bearer}"))
                .body(axum::body::Body::from(body.to_string()))
                .expect("a request"),
        )
        .await
        .expect("an answer");
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024)
        .await
        .expect("a body");
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null),
    )
}
