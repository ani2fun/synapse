//! Pure execution domain — the language model. No sandbox ids, no magic ints: languages are an
//! enum with labels and fence aliases (the code-quality bar's canonical "model it as an enum"
//! example).

mod formatter;
mod language;

pub use formatter::{Formatter, IndentWidth};
pub use language::Language;

/// Who a run is for, which decides how long it may hold the sandbox. The sandbox runs one
/// program at a time, so wall-clock seconds are the scarce thing: an anonymous caller gets a
/// share of each language's limits (`GoJudgeRunner`'s anonymous percent), a signed-in one the
/// whole of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tier {
    Anonymous,
    SignedIn,
}

/// The sandbox's hard edges — hardcoded, since go-judge exposes no runner-info endpoint to query
/// them from. Byte caps are UTF-8 byte counts, INCLUSIVE (`> limit` fails).
///
/// Lives here rather than in `synapse-shared`: it carries no serde and never crosses the wire,
/// so "shared" would describe the folder rather than the fact.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub max_stdout_bytes: usize,
    pub max_source_bytes: usize,
    pub max_stdin_bytes: usize,
    pub default_run_timeout_ms: u64,
}

pub const GO_JUDGE_LIMITS: Limits = Limits {
    max_stdout_bytes: 1024 * 1024,
    max_source_bytes: 64 * 1024,
    max_stdin_bytes: 16 * 1024,
    default_run_timeout_ms: 10_000,
};
