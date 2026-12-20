//! How often the key set is fetched, and what answers while the realm does not.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jsonwebtoken::{EncodingKey, Header};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::*;

const PEM: &str = include_str!("../../../../tests/fixtures/test-only-rsa.pem");
const KID: &str = "synapse-test";
const N_B64: &str = "zhViOX4PnOD51OW9MWknnaOwPKP1lodDI-BX4tk4Ulq6yj816CV89b9F-TXuUkHEXToXrheogf8gAIuYpx1PJD-e2spf9mIbKqmMFTSHZv36GIWsZ-afRr9vhSFhRkf8Jix9Yoo8au9JnbhkkkexXWg_j-w-ct5jTXwBBq-Sy72ijxKZ3Hrv0IkKIdYbwbVY57FLd7GM_cJOioCsqZuuw3HscaP33CUIpuXWam-q5tejXFlR7ldo9qrpuuPfcJUwh9Jgz4UA79asREpyyKkOv7IczvXODWYtSQYRK6bLgpuiIvwiDQ8M2K02OH-dYtIJ2euWYH6h2VNqabcZ36zDFw";
const CERTS: &str = "/realms/synapse/protocol/openid-connect/certs";

async fn realm(answer: ResponseTemplate) -> (MockServer, String) {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(CERTS))
        .respond_with(answer)
        .mount(&server)
        .await;
    let issuer = format!("{}/realms/synapse", server.uri());
    (server, issuer)
}

fn keys() -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(serde_json::json!({
        "keys": [{ "kty": "RSA", "alg": "RS256", "use": "sig", "kid": KID, "n": N_B64, "e": "AQAB" }]
    }))
}

async fn fetches(server: &MockServer) -> usize {
    server.received_requests().await.unwrap().len()
}

fn token(issuer: &str, kid: &str) -> String {
    let exp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
        + 300;
    let claims = serde_json::json!({
        "sub": "sub-ada", "iss": issuer, "exp": exp, "azp": "synapse-web", "preferred_username": "ada",
    });
    let mut header = Header::new(Algorithm::RS256);
    header.kid = Some(kid.to_owned());
    jsonwebtoken::encode(
        &header,
        &claims,
        &EncodingKey::from_rsa_pem(PEM.as_bytes()).unwrap(),
    )
    .unwrap()
}

#[tokio::test]
async fn a_token_naming_an_unknown_key_refreshes_at_most_once_per_floor() {
    let (server, issuer) = realm(keys()).await;
    let verifier = JwksTokenVerifier::new(&issuer, "synapse-web")
        .with_windows(Duration::from_mins(5), Duration::from_millis(200));
    verifier.verify(&token(&issuer, KID)).await.unwrap();

    for _ in 0..5 {
        let error = verifier.verify(&token(&issuer, "made-up")).await.unwrap_err();
        assert!(matches!(error, AuthError::InvalidToken(_)), "{error:?}");
    }
    assert_eq!(
        fetches(&server).await,
        1,
        "inside the floor no token makes the realm be asked"
    );

    tokio::time::sleep(Duration::from_millis(250)).await;
    verifier.verify(&token(&issuer, "made-up")).await.unwrap_err();
    verifier.verify(&token(&issuer, "made-up")).await.unwrap_err();
    assert_eq!(
        fetches(&server).await,
        2,
        "past it, one refresh — a key may have rotated in"
    );
}

#[tokio::test]
async fn the_last_keys_verify_while_the_realm_does_not_answer() {
    let (server, issuer) = realm(keys()).await;
    let verifier = JwksTokenVerifier::new(&issuer, "synapse-web")
        .with_windows(Duration::from_millis(20), Duration::from_millis(20));
    verifier.verify(&token(&issuer, KID)).await.unwrap();

    server.reset().await;
    Mock::given(method("GET"))
        .and(path(CERTS))
        .respond_with(ResponseTemplate::new(503))
        .mount(&server)
        .await;
    tokio::time::sleep(Duration::from_millis(40)).await;

    let user = verifier.verify(&token(&issuer, KID)).await.unwrap();
    assert_eq!(user.username.as_str(), "ada");
    assert_eq!(
        fetches(&server).await,
        1,
        "the realm was asked, and its silence did not matter"
    );
}

#[tokio::test]
async fn a_realm_never_reached_is_unavailable_and_not_asked_again_at_once() {
    let (server, issuer) = realm(ResponseTemplate::new(503)).await;
    let verifier = JwksTokenVerifier::new(&issuer, "synapse-web");

    for _ in 0..3 {
        let error = verifier.verify(&token(&issuer, KID)).await.unwrap_err();
        assert!(matches!(error, AuthError::VerifierUnavailable(_)), "{error:?}");
    }
    assert_eq!(fetches(&server).await, 1);
}
