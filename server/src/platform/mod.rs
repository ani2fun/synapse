//! The `platform` bounded context — cross-cutting concerns: health, media, proxies, rate
//! limiting, security headers. Thin and flat: no `domain/` (results are shared DTOs) and no
//! ports beyond `ReadinessProbe` — the full hexagonal layering lives in `catalog`.

pub mod admin_gate;
pub mod admission;
pub mod astro_proxy;
pub(crate) mod blocking;
pub mod client_ip;
pub mod content_asset_routes;
pub mod content_cache_control;
pub mod d2_render_proxy;
pub mod error_text;
pub mod file_body;
pub(crate) mod frontmatter;
pub mod health;
pub mod http;
pub mod limits;
pub mod media_routes;
pub mod rate_limiter;
pub mod readiness;
pub mod security_headers;
pub mod seo_routes;
pub mod simulator_routes;
pub mod storable;
pub mod telemetry;
