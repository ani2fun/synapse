//! Fixed text for failures that are ours.
//!
//! The cause of a store, file or network failure is for the operator. It can name a table, a
//! column, a host, a port or a path, and it tells a caller nothing they can act on. So the cause
//! is logged here, inside the request's span, and the answer carries fixed text that points at
//! the request id every response already carries in `x-request-id`.

/// What a caller is told about a failure of ours.
pub const DETAIL: &str =
    "Something failed on our side. The x-request-id header of this answer finds it in the server log.";

/// Log `cause` under `what`, and answer the fixed [`DETAIL`] for the response.
pub fn internal(what: &'static str, cause: &dyn std::fmt::Display) -> Option<String> {
    tracing::error!(what, %cause, "internal failure; the caller is told only that it happened");
    Some(DETAIL.to_owned())
}

#[cfg(test)]
mod tests;
