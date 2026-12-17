//! Validation tests for `RunCodeService`, driven over a recording fake runner.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Mutex;

use synapse_shared::execution::RunStatus;

use crate::execution::domain::GO_JUDGE_LIMITS;

use super::*;

#[derive(Default)]
struct FakeRunner {
    calls: Mutex<Vec<(Language, String, Option<String>)>>,
    tiers: Mutex<Vec<Tier>>,
    fail_with: Option<ExecutionError>,
}

impl CodeRunner for FakeRunner {
    async fn run(
        &self,
        language: Language,
        source: &str,
        stdin: Option<&str>,
        tier: Tier,
    ) -> Result<RunResult, ExecutionError> {
        self.tiers.lock().unwrap().push(tier);
        self.calls
            .lock()
            .unwrap()
            .push((language, source.to_owned(), stdin.map(str::to_owned)));
        if let Some(error) = &self.fail_with {
            return Err(error.clone());
        }
        Ok(RunResult {
            status: RunStatus::Accepted,
            stdout: "ok".to_owned(),
            stderr: String::new(),
            compile_output: String::new(),
            time_seconds: None,
            memory_kb: None,
        })
    }
}

fn request(language: &str, source: &str, stdin: Option<&str>) -> RunRequest {
    RunRequest {
        language: language.to_owned(),
        source: source.to_owned(),
        stdin: stdin.map(str::to_owned),
    }
}

#[tokio::test]
async fn unknown_languages_never_reach_the_runner() {
    let service = RunCodeService::new(FakeRunner::default());
    let err = service
        .run(&request("cobol", "x", None), Tier::SignedIn)
        .await
        .unwrap_err();
    assert_eq!(err, ExecutionError::UnknownLanguage("cobol".to_owned()));
    assert!(service.runner.calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn oversized_payloads_are_rejected_before_running() {
    let service = RunCodeService::new(FakeRunner::default());
    let big_source = "x".repeat(GO_JUDGE_LIMITS.max_source_bytes + 1);
    assert!(matches!(
        service
            .run(&request("py", &big_source, None), Tier::SignedIn)
            .await
            .unwrap_err(),
        ExecutionError::PayloadTooLarge { field: "Source", .. }
    ));
    let big_stdin = "x".repeat(GO_JUDGE_LIMITS.max_stdin_bytes + 1);
    assert!(matches!(
        service
            .run(&request("py", "print(1)", Some(&big_stdin)), Tier::SignedIn)
            .await
            .unwrap_err(),
        ExecutionError::PayloadTooLarge {
            field: "Standard input",
            ..
        }
    ));
    assert!(service.runner.calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn the_caps_are_inclusive() {
    let service = RunCodeService::new(FakeRunner::default());
    let at_limit = "x".repeat(GO_JUDGE_LIMITS.max_source_bytes);
    assert!(
        service
            .run(&request("py", &at_limit, None), Tier::SignedIn)
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn the_resolved_language_and_payload_reach_the_runner() {
    let service = RunCodeService::new(FakeRunner::default());
    service
        .run(&request("  PY ", "print(1)", Some("42")), Tier::SignedIn)
        .await
        .unwrap();
    let calls = service.runner.calls.lock().unwrap();
    assert_eq!(
        calls.as_slice(),
        &[(Language::Python, "print(1)".to_owned(), Some("42".to_owned()))]
    );
}

#[tokio::test]
async fn backend_failures_propagate() {
    let service = RunCodeService::new(FakeRunner {
        fail_with: Some(ExecutionError::BackendFailed("boom".to_owned())),
        ..FakeRunner::default()
    });
    assert_eq!(
        service
            .run(&request("py", "x", None), Tier::SignedIn)
            .await
            .unwrap_err(),
        ExecutionError::BackendFailed("boom".to_owned())
    );
}

#[tokio::test]
async fn the_callers_tier_reaches_the_runner() {
    let service = RunCodeService::new(FakeRunner::default());
    service
        .run(&request("py", "x", None), Tier::Anonymous)
        .await
        .unwrap();
    service
        .run(&request("py", "x", None), Tier::SignedIn)
        .await
        .unwrap();
    assert_eq!(
        *service.runner.tiers.lock().unwrap(),
        vec![Tier::Anonymous, Tier::SignedIn]
    );
}

// ── formatting ────────────────────────────────────────────────────────────────

#[derive(Default)]
struct FakeFormatter {
    calls: Mutex<Vec<(Formatter, u8)>>,
}

impl SourceFormatter for FakeFormatter {
    async fn format(
        &self,
        formatter: Formatter,
        source: &str,
        indent: IndentWidth,
    ) -> Result<FormatResult, ExecutionError> {
        self.calls.lock().unwrap().push((formatter, indent.columns()));
        Ok(FormatResult::Formatted {
            source: source.to_owned(),
        })
    }
}

fn format_request(language: &str, source: &str) -> FormatRequest {
    FormatRequest {
        language: language.to_owned(),
        source: source.to_owned(),
        tab_size: 2,
    }
}

#[tokio::test]
async fn a_format_resolves_the_alias_and_carries_the_indent() {
    let service = RunCodeService::new(FakeFormatter::default());
    service
        .format(&format_request("rs", "fn main(){}"))
        .await
        .unwrap();
    assert_eq!(*service.runner.calls.lock().unwrap(), [(Formatter::Rustfmt, 2)]);
}

#[tokio::test]
async fn what_the_sandbox_cannot_format_never_reaches_it() {
    let service = RunCodeService::new(FakeFormatter::default());
    assert_eq!(
        service.format(&format_request("python", "x")).await,
        Err(FormatError::NotFormattable("python".to_owned()))
    );
    assert_eq!(
        service.format(&format_request("cobol", "x")).await,
        Err(ExecutionError::UnknownLanguage("cobol".to_owned()).into())
    );
    let big = "x".repeat(GO_JUDGE_LIMITS.max_source_bytes + 1);
    assert!(matches!(
        service.format(&format_request("rust", &big)).await,
        Err(FormatError::Execution(ExecutionError::PayloadTooLarge { .. }))
    ));
    assert!(service.runner.calls.lock().unwrap().is_empty());
}
