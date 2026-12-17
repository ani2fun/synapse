//! The execution use case: `RunCodeService` over the `CodeRunner` port. Deliberately
//! thin: validate → resolve → run. No go-judge knowledge, no concurrency gate — the adapter
//! owns those.

use synapse_shared::execution::{FormatRequest, FormatResult, RunRequest, RunResult};

use crate::execution::domain::GO_JUDGE_LIMITS;

use crate::execution::domain::{Formatter, IndentWidth, Language, Tier};

/// What execution needs from the sandbox. Returns a `RunResult` EVEN WHEN the program failed
/// (crash → `RuntimeError`, compile fail → `CompileError`) — only backend-machinery failures
/// use the error channel.
pub trait CodeRunner: Send + Sync {
    fn run(
        &self,
        language: Language,
        source: &str,
        stdin: Option<&str>,
        tier: Tier,
    ) -> impl Future<Output = Result<RunResult, ExecutionError>> + Send;
}

/// What formatting needs from the sandbox. Source the formatter cannot parse is an `Ok`
/// `Rejected`, as a crashing program is an `Ok` run; only backend failures are errors. Apart from
/// `CodeRunner` because the judge runs code and never formats it.
pub trait SourceFormatter: Send + Sync {
    fn format(
        &self,
        formatter: Formatter,
        source: &str,
        indent: IndentWidth,
    ) -> impl Future<Output = Result<FormatResult, ExecutionError>> + Send;
}

/// The context's error. HTTP mapping (at `http/`): `UnknownLanguage`→422,
/// `PayloadTooLarge`→413, `BackendUnavailable`→503, `BackendFailed`→502.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ExecutionError {
    #[error("language '{0}' is not runnable")]
    UnknownLanguage(String),
    #[error("{field} too large: {bytes} bytes exceeds the {limit}-byte cap")]
    PayloadTooLarge {
        field: &'static str,
        bytes: usize,
        limit: usize,
    },
    #[error("execution backend unavailable: {0}")]
    BackendUnavailable(String),
    #[error("execution backend failed: {0}")]
    BackendFailed(String),
}

/// Why a format did not happen. Its own type rather than a case of `ExecutionError`: submissions
/// match on that one, and nothing they do can end here.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum FormatError {
    #[error("the sandbox has no formatter for '{0}'")]
    NotFormattable(String),
    #[error(transparent)]
    Execution(#[from] ExecutionError),
}

pub struct RunCodeService<R> {
    runner: R,
}

impl<R> RunCodeService<R> {
    pub fn new(runner: R) -> Self {
        Self { runner }
    }
}

impl<R: CodeRunner> RunCodeService<R> {
    /// Validate → resolve → run. Byte caps are UTF-8 byte counts, INCLUSIVE (`> limit` fails).
    ///
    /// `skip(self, request)` then re-adding the size: the request carries the user's SOURCE
    /// CODE, which is both large and theirs. The byte count is the operationally useful part
    /// and the only part worth keeping.
    #[tracing::instrument(
        name = "execution.run",
        skip(self, request),
        fields(language = %request.language, source_bytes = request.source.len())
    )]
    pub async fn run(&self, request: &RunRequest, tier: Tier) -> Result<RunResult, ExecutionError> {
        let language = Language::resolve(&request.language)
            .ok_or_else(|| ExecutionError::UnknownLanguage(request.language.clone()))?;
        ensure_within("Source", &request.source, GO_JUDGE_LIMITS.max_source_bytes)?;
        if let Some(stdin) = &request.stdin {
            ensure_within("Standard input", stdin, GO_JUDGE_LIMITS.max_stdin_bytes)?;
        }
        tracing::debug!(language = language.label(), ?tier, "running code");
        self.runner
            .run(language, &request.source, request.stdin.as_deref(), tier)
            .await
    }
}

impl<R: SourceFormatter> RunCodeService<R> {
    /// Validate → resolve → format, under the same source cap as a run.
    #[tracing::instrument(
        name = "execution.format",
        skip(self, request),
        fields(language = %request.language, source_bytes = request.source.len())
    )]
    pub async fn format(&self, request: &FormatRequest) -> Result<FormatResult, FormatError> {
        let language = Language::resolve(&request.language)
            .ok_or_else(|| ExecutionError::UnknownLanguage(request.language.clone()))?;
        let formatter = Formatter::for_language(language)
            .ok_or_else(|| FormatError::NotFormattable(request.language.clone()))?;
        ensure_within("Source", &request.source, GO_JUDGE_LIMITS.max_source_bytes)?;
        tracing::debug!(formatter = formatter.binary(), "formatting code");
        Ok(self
            .runner
            .format(formatter, &request.source, IndentWidth::new(request.tab_size))
            .await?)
    }
}

fn ensure_within(field: &'static str, value: &str, limit: usize) -> Result<(), ExecutionError> {
    let bytes = value.len();
    if bytes > limit {
        return Err(ExecutionError::PayloadTooLarge { field, bytes, limit });
    }
    Ok(())
}

#[cfg(test)]
mod tests;
