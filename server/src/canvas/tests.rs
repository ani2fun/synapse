//! One theme: how large a canvas may be before it is refused.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use synapse_shared::canvas::CanvasBodyDto;

use super::*;

fn body_with_problem(problem: String) -> CanvasBodyDto {
    CanvasBodyDto {
        problem,
        ..CanvasBodyDto::default()
    }
}

fn encoded_len(body: &CanvasBodyDto) -> usize {
    serde_json::to_vec(body).unwrap().len()
}

#[test]
fn a_body_at_the_limit_is_accepted() {
    let empty = encoded_len(&body_with_problem(String::new()));
    let body = body_with_problem("x".repeat(CANVAS_MAX_BYTES - empty));
    assert_eq!(encoded_len(&body), CANVAS_MAX_BYTES);
    assert_eq!(check_size(&body), Ok(()));
}

/// The limit is on the stored JSON, so it counts what escaping adds: a body of quotes is
/// refused at half the characters a body of letters is.
#[test]
fn a_body_past_the_limit_is_refused_with_its_size() {
    let body = body_with_problem("\"".repeat(CANVAS_MAX_BYTES / 2));
    let bytes = encoded_len(&body);
    assert!(bytes > CANVAS_MAX_BYTES);
    assert_eq!(
        check_size(&body),
        Err(CanvasError::TooLarge {
            bytes,
            max: CANVAS_MAX_BYTES
        })
    );
}
