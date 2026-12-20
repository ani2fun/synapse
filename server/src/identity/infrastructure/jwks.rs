//! The JWKS token verifier (`JwksTokenVerifier`). The pipeline:
//! RS256 against the realm's JWKS (lazy first fetch, ~5 min cache, a refresh on an unknown `kid`
//! — at most one per 30 s — and the last keys kept while the realm does not answer), exact
//! `iss`, `exp` with 60 s leeway, required `{sub, exp}` — then the MANUAL
//! Keycloak audience quirk: public Keycloak clients carry `aud:["account"]` and name the client
//! in `azp`, so the rule is `aud ∋ clientId OR azp == clientId` (jsonwebtoken's own `aud`
//! checking stays OFF). Usernames leave here CANONICAL LOWERCASE, applied
//! once. Degrade: JWKS unreachable before any key was ever fetched → `VerifierUnavailable` (503);
//! everything else → `InvalidToken` (401).

use std::time::{Duration, Instant};

use jsonwebtoken::jwk::JwkSet;
use jsonwebtoken::{Algorithm, DecodingKey, Validation};
use serde::Deserialize;
use tokio::sync::RwLock;

use crate::identity::application::{AuthError, TokenVerifier};
use crate::identity::domain::{AuthenticatedUser, UserId, Username};

const CACHE_TTL: Duration = Duration::from_mins(5);
/// The least time between two fetches outside the TTL. Each token naming a key the set does not
/// hold used to force a fetch, so anyone could make every request call Keycloak; and with
/// Keycloak down, every signed-in request past the TTL waited for the connect timeout.
const REFRESH_FLOOR: Duration = Duration::from_secs(30);
const CLOCK_SKEW_SECONDS: u64 = 60;

pub struct JwksTokenVerifier {
    jwks_url: String,
    issuer: String,
    audience: String,
    client: reqwest::Client,
    cache: RwLock<KeyCache>,
    ttl: Duration,
    floor: Duration,
}

#[derive(Default)]
struct KeyCache {
    /// The last key set fetched, kept however old while the realm does not answer: keys rotate
    /// rarely, and a token signed an hour ago is still signed by one of them.
    set: Option<JwkSet>,
    fetched_at: Option<Instant>,
    /// When a fetch last started, and why it failed if it did.
    attempted_at: Option<Instant>,
    failure: Option<String>,
}

impl JwksTokenVerifier {
    /// `issuer` is the realm URL (`…/realms/synapse`); the JWKS lives at the OIDC certs path.
    pub fn new(issuer: &str, audience: &str) -> Self {
        let issuer = issuer.trim_end_matches('/').to_owned();
        Self {
            jwks_url: format!("{issuer}/protocol/openid-connect/certs"),
            issuer,
            audience: audience.to_owned(),
            client: reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(5))
                .timeout(Duration::from_secs(10))
                .build()
                .unwrap_or_default(),
            cache: RwLock::new(KeyCache::default()),
            ttl: CACHE_TTL,
            floor: REFRESH_FLOOR,
        }
    }

    /// Shorter windows, so a test can step past them in milliseconds.
    #[cfg(test)]
    fn with_windows(mut self, ttl: Duration, floor: Duration) -> Self {
        self.ttl = ttl;
        self.floor = floor;
        self
    }

    /// The key set: the cached one while it is fresh, otherwise a fetch — unless one started less
    /// than [`REFRESH_FLOOR`] ago, in which case the cached set answers, however old. `force` (an
    /// unknown kid) skips the freshness test but never the floor.
    async fn key_set(&self, force: bool) -> Result<JwkSet, AuthError> {
        if !force {
            let cache = self.cache.read().await;
            if let (Some(set), Some(at)) = (&cache.set, cache.fetched_at)
                && at.elapsed() < self.ttl
            {
                return Ok(set.clone());
            }
        }
        {
            let mut cache = self.cache.write().await;
            if cache.attempted_at.is_some_and(|at| at.elapsed() < self.floor) {
                return match (&cache.set, &cache.failure) {
                    (Some(set), _) => Ok(set.clone()),
                    (None, Some(failure)) => Err(AuthError::VerifierUnavailable(failure.clone())),
                    // Another request's first fetch is still on its way; this one does not wait.
                    (None, None) => Err(AuthError::VerifierUnavailable(
                        "the key set is being fetched".to_owned(),
                    )),
                };
            }
            cache.attempted_at = Some(Instant::now());
        }
        let fetched = self.fetch().await;
        let mut cache = self.cache.write().await;
        match fetched {
            Ok(set) => {
                cache.set = Some(set.clone());
                cache.fetched_at = Some(Instant::now());
                cache.failure = None;
                Ok(set)
            }
            Err(failure) => {
                cache.failure = Some(failure.clone());
                match &cache.set {
                    Some(stale) => {
                        tracing::warn!(%failure, "jwks: the realm did not answer — verifying with the last keys");
                        Ok(stale.clone())
                    }
                    None => Err(AuthError::VerifierUnavailable(failure)),
                }
            }
        }
    }

    async fn fetch(&self) -> Result<JwkSet, String> {
        self.client
            .get(&self.jwks_url)
            .send()
            .await
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?
            .json()
            .await
            .map_err(|e| e.to_string())
    }

    /// Find the token's key: cache first, then one forced refresh within the floor (key rotation
    /// shows up as an unknown kid; a still-unknown kid after refresh is the caller's problem).
    async fn key_for(&self, kid: &str) -> Result<DecodingKey, AuthError> {
        for force in [false, true] {
            let set = self.key_set(force).await?;
            if let Some(jwk) = set.find(kid) {
                return DecodingKey::from_jwk(jwk)
                    .map_err(|e| AuthError::InvalidToken(format!("unusable JWKS key: {e}")));
            }
        }
        Err(AuthError::InvalidToken(format!("no JWKS key for kid '{kid}'")))
    }
}

#[derive(Deserialize)]
struct Claims {
    sub: String,
    /// Keycloak may emit a single string or an array.
    #[serde(default)]
    aud: Option<serde_json::Value>,
    #[serde(default)]
    azp: Option<String>,
    #[serde(default)]
    preferred_username: Option<String>,
    #[serde(default)]
    email: Option<String>,
}

impl TokenVerifier for JwksTokenVerifier {
    async fn verify(&self, token: &str) -> Result<AuthenticatedUser, AuthError> {
        let header =
            jsonwebtoken::decode_header(token).map_err(|e| AuthError::InvalidToken(e.to_string()))?;
        let kid = header
            .kid
            .ok_or_else(|| AuthError::InvalidToken("token names no kid".to_owned()))?;
        let key = self.key_for(&kid).await?;

        let mut validation = Validation::new(Algorithm::RS256);
        validation.set_issuer(&[&self.issuer]);
        validation.set_required_spec_claims(&["sub", "exp", "iss"]);
        validation.leeway = CLOCK_SKEW_SECONDS;
        validation.validate_aud = false; // the manual Keycloak quirk below

        let data = jsonwebtoken::decode::<Claims>(token, &key, &validation)
            .map_err(|e| AuthError::InvalidToken(e.to_string()))?;
        check_audience(&data.claims, &self.audience)?;
        to_user(data.claims)
    }
}

/// `aud ∋ clientId OR azp == clientId` — public Keycloak clients carry `aud:["account"]`.
fn check_audience(claims: &Claims, audience: &str) -> Result<(), AuthError> {
    let aud_hit = match &claims.aud {
        Some(serde_json::Value::String(s)) => s == audience,
        Some(serde_json::Value::Array(items)) => items.iter().any(|v| v.as_str() == Some(audience)),
        _ => false,
    };
    let azp_hit = claims.azp.as_deref() == Some(audience);
    if aud_hit || azp_hit {
        Ok(())
    } else {
        Err(AuthError::InvalidToken(format!(
            "token is not for '{audience}' (aud/azp)"
        )))
    }
}

/// Username: `preferred_username` else `sub`, canonicalised by [`Username::parse`] — here, once,
/// which is what lets every downstream comparison be a plain equality.
///
/// A token carrying neither is refused rather than admitted nameless: the allowlists and the
/// admin set all key on this name, so a blank one is a caller who can never be granted anything.
fn to_user(claims: Claims) -> Result<AuthenticatedUser, AuthError> {
    let username = claims
        .preferred_username
        .as_deref()
        .and_then(Username::parse)
        .or_else(|| Username::parse(&claims.sub))
        .ok_or_else(|| AuthError::InvalidToken("token carries no usable username".to_owned()))?;
    Ok(AuthenticatedUser {
        id: UserId(claims.sub),
        username,
        email: claims.email.filter(|e| !e.is_empty()),
    })
}

#[cfg(test)]
mod tests;
