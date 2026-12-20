//! One theme: which `Authorization` headers carry a bearer, and what that bearer is.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use axum::http::{HeaderMap, HeaderValue, header::AUTHORIZATION};

use super::*;

fn with_authorization(value: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(AUTHORIZATION, HeaderValue::from_str(value).unwrap());
    headers
}

/// RFC 9110 §11.1: the authentication scheme is case-insensitive. A client that sends
/// `bearer` is sending a bearer, and must not be served as anonymous.
#[test]
fn the_scheme_is_read_in_any_case() {
    for value in [
        "Bearer abc.def",
        "bearer abc.def",
        "BEARER abc.def",
        "bEaReR abc.def",
    ] {
        assert_eq!(
            bearer(&with_authorization(value)).as_deref(),
            Some("abc.def"),
            "{value:?}"
        );
    }
}

#[test]
fn spaces_between_the_scheme_and_the_token_are_not_part_of_the_token() {
    assert_eq!(
        bearer(&with_authorization("Bearer   abc.def")).as_deref(),
        Some("abc.def")
    );
}

#[test]
fn another_scheme_or_no_header_is_no_bearer() {
    assert_eq!(bearer(&with_authorization("Basic dXNlcjpwYXNz")), None);
    assert_eq!(bearer(&with_authorization("Bearerabc.def")), None);
    assert_eq!(bearer(&HeaderMap::new()), None);
}

/// A present but empty bearer is still a bearer: it must fail verification with a 401, not
/// pass as an anonymous caller.
#[test]
fn an_empty_bearer_is_still_a_bearer() {
    assert_eq!(bearer(&with_authorization("Bearer ")).as_deref(), Some(""));
}
