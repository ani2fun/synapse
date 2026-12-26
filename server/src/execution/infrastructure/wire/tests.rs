//! Golden request shapes and response mappings for the go-judge wire protocol, no HTTP.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use serde_json::Value;
use synapse_shared::execution::RunStatus;

use super::*;
use crate::execution::domain::{IndentWidth, Tier};

fn body_json(language: Language, source: &str, stdin: Option<&str>) -> Value {
    let recipe = Recipe::for_language(language);
    serde_json::from_str(&build_request_body(&recipe, language, source, stdin)).unwrap()
}

fn tier_limits(language: Language, tier: Tier, percent: u64) -> (u64, u64) {
    let recipe = Recipe::for_language(language).for_tier(tier, percent);
    let body: Value = serde_json::from_str(&build_request_body(&recipe, language, "x", None)).unwrap();
    let seconds = |key: &str| body["cmd"][0][key].as_u64().unwrap() / 1_000_000_000;
    (seconds("cpuLimit"), seconds("clockLimit"))
}

// ── the tier's share of the sandbox ───────────────────────────────────────────

#[test]
fn a_signed_in_run_keeps_the_languages_whole_limits() {
    assert_eq!(tier_limits(Language::Python, Tier::SignedIn, 50), (15, 30));
    assert_eq!(tier_limits(Language::Scala, Tier::SignedIn, 50), (60, 120));
}

#[test]
fn an_anonymous_run_gets_its_share_of_each_languages_own_limits() {
    // A share, not a flat cap: the slow toolchains keep room to compile.
    assert_eq!(tier_limits(Language::Python, Tier::Anonymous, 50), (7, 15));
    assert_eq!(tier_limits(Language::Scala, Tier::Anonymous, 50), (30, 60));
    assert_eq!(tier_limits(Language::Kotlin, Tier::Anonymous, 50), (30, 45));
}

#[test]
fn an_anonymous_share_never_rounds_to_nothing() {
    assert_eq!(tier_limits(Language::Python, Tier::Anonymous, 1), (1, 1));
}

// ── request shapes ────────────────────────────────────────────────────────────

#[test]
fn interpreted_requests_carry_the_raw_source_and_no_compile_markers() {
    let body = body_json(Language::Python, "print('hi')", Some("42\n"));
    let cmd = &body["cmd"][0];
    assert_eq!(cmd["args"][0], "/bin/sh");
    assert_eq!(cmd["args"][1], "-c");
    assert_eq!(cmd["args"][2], "python3 main.py");
    assert_eq!(cmd["files"][0]["content"], "42\n");
    assert_eq!(cmd["files"][1]["name"], "stdout");
    assert_eq!(cmd["files"][1]["max"], 1_048_576);
    assert_eq!(cmd["copyIn"]["main.py"]["content"], "print('hi')");
    assert_eq!(cmd["copyOut"], serde_json::json!([]));
    assert_eq!(cmd["procLimit"], 256);
    assert_eq!(cmd["cpuLimit"], 15_000_000_000_u64);
    assert_eq!(cmd["clockLimit"], 30_000_000_000_u64);
    assert_eq!(cmd["memoryLimit"], 512 * 1024 * 1024);
}

#[test]
fn compiled_requests_use_the_marker_file_trick_and_normalise_java() {
    let body = body_json(
        Language::Java,
        "class Solution { void go() { new Solution(); } }",
        None,
    );
    let cmd = &body["cmd"][0];
    let shell = cmd["args"][2].as_str().unwrap();
    assert!(shell.starts_with(
        "javac -J-XX:TieredStopAtLevel=1 -J-XX:+UseSerialGC Main.java 2>__cf_cerr; echo $? >__cf_crc;"
    ));
    assert!(shell.contains(
        "if [ \"$(cat __cf_crc)\" != \"0\" ]; then exit 0; fi; \
         java -Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8 -cp . Main"
    ));
    let source = cmd["copyIn"]["Main.java"]["content"].as_str().unwrap();
    assert_eq!(source, "class Main { void go() { new Main(); } }");
    assert_eq!(cmd["copyOut"], serde_json::json!(["__cf_crc?", "__cf_cerr?"]));
    assert_eq!(cmd["files"][0]["content"], "", "absent stdin is an empty content");
}

// ── response mappings ─────────────────────────────────────────────────────────

fn response(status: &str, exit: i64, extra_files: &str) -> String {
    format!(
        r#"[{{"status":"{status}","exitStatus":{exit},"time":12000000,"memory":5632000,
            "files":{{"stdout":"42\n","stderr":""{extra_files}}}}}]"#
    )
}

#[test]
fn accepted_with_exit_zero_maps_units() {
    let result = parse_run_result(false, &response("Accepted", 0, "")).unwrap();
    assert_eq!(result.status, RunStatus::Accepted);
    assert_eq!(result.stdout, "42\n");
    assert_eq!(result.time_seconds, Some(0.012));
    assert_eq!(result.memory_kb, Some(5500));
}

#[test]
fn nonzero_exit_is_a_runtime_error_even_when_accepted() {
    assert_eq!(
        parse_run_result(false, &response("Nonzero Exit Status", 1, ""))
            .unwrap()
            .status,
        RunStatus::RuntimeError
    );
    assert_eq!(
        parse_run_result(false, &response("Accepted", 1, ""))
            .unwrap()
            .status,
        RunStatus::RuntimeError
    );
}

#[test]
fn go_judges_own_spelling_of_a_time_out_is_a_time_out() {
    // What go-judge actually sends (captured from a live clock kill): words, with spaces. Read
    // as a crash, every time-out in the product showed as a runtime error.
    assert_eq!(
        parse_run_result(false, &response("Time Limit Exceeded", 9, ""))
            .unwrap()
            .status,
        RunStatus::TimeLimitExceeded
    );
    for backend in ["Internal Error", "File Error"] {
        assert_eq!(
            parse_run_result(false, &response(backend, 0, "")).unwrap().status,
            RunStatus::InternalError
        );
    }
    for crash in ["Memory Limit Exceeded", "Signalled", "Nonzero Exit Status"] {
        assert_eq!(
            parse_run_result(false, &response(crash, 1, "")).unwrap().status,
            RunStatus::RuntimeError
        );
    }
}

#[test]
fn tle_and_internal_map_directly() {
    assert_eq!(
        parse_run_result(false, &response("TimeLimitExceeded", 0, ""))
            .unwrap()
            .status,
        RunStatus::TimeLimitExceeded
    );
    for backend in ["InternalError", "FileError"] {
        assert_eq!(
            parse_run_result(false, &response(backend, 0, "")).unwrap().status,
            RunStatus::InternalError
        );
    }
}

#[test]
fn a_nonzero_compile_rc_is_a_compile_error_with_blanked_streams() {
    let body = response(
        "Accepted",
        0,
        r#","__cf_crc":"2\n","__cf_cerr":"Main.java:1: error""#,
    );
    let result = parse_run_result(true, &body).unwrap();
    assert_eq!(result.status, RunStatus::CompileError);
    assert_eq!(result.compile_output, "Main.java:1: error");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
}

#[test]
fn a_zero_compile_rc_is_a_clean_run() {
    let body = response("Accepted", 0, r#","__cf_crc":"0\n","__cf_cerr":"""#);
    assert_eq!(parse_run_result(true, &body).unwrap().status, RunStatus::Accepted);
}

#[test]
fn omitted_measurements_are_none_not_zero() {
    let body = r#"[{"status":"Accepted","exitStatus":0,"files":{"stdout":"","stderr":""}}]"#;
    let result = parse_run_result(false, body).unwrap();
    assert_eq!(result.time_seconds, None);
    assert_eq!(result.memory_kb, None);
}

#[test]
fn malformed_json_is_an_error() {
    assert!(parse_run_result(false, "not json").is_err());
    assert!(parse_run_result(false, "[]").is_err());
}

// ── formats ───────────────────────────────────────────────────────────────────

fn finished(status: RunStatus, stdout: &str, stderr: &str) -> RunResult {
    RunResult {
        status,
        stdout: stdout.to_owned(),
        stderr: stderr.to_owned(),
        compile_output: String::new(),
        time_seconds: None,
        memory_kb: None,
    }
}

#[test]
fn a_format_request_feeds_the_source_and_the_indent_to_the_formatter() {
    for (formatter, file, setting) in [
        (Formatter::Rustfmt, "main.rs", "tab_spaces=2"),
        (Formatter::Scalafmt, "main.scala", "indent.main=2"),
    ] {
        let recipe = Recipe::for_formatter(formatter, IndentWidth::new(2));
        let body: Value =
            serde_json::from_str(&build_request_body(&recipe, formatter.language(), "src", None)).unwrap();
        let cmd = &body["cmd"][0];
        let shell = cmd["args"][2].as_str().unwrap();
        assert!(shell.contains(setting), "{shell}");
        assert!(
            shell.ends_with(&format!("{file} >/dev/null && cat {file}")),
            "{shell}"
        );
        assert_eq!(cmd["copyIn"][file]["content"], "src");
        assert_eq!(cmd["cpuLimit"], 5_000_000_000_u64);
    }
}

#[test]
fn a_finished_format_is_the_source_it_printed() {
    let run = finished(RunStatus::Accepted, "fn main() {}\n", "");
    assert_eq!(
        format_result(Formatter::Rustfmt, "fn main(){}", run),
        Ok(FormatResult::Formatted {
            source: "fn main() {}\n".to_owned()
        })
    );
}

#[test]
fn source_that_does_not_parse_is_rejected_with_the_formatters_words() {
    let run = finished(RunStatus::RuntimeError, "", "error: expected expression\n");
    assert_eq!(
        format_result(Formatter::Rustfmt, "fn main(){ = }", run),
        Ok(FormatResult::Rejected {
            reason: "error: expected expression".to_owned()
        })
    );
}

#[test]
fn a_sandbox_failure_never_comes_back_as_code() {
    // An empty answer to real source would blank the reader's editor.
    let empty = finished(RunStatus::Accepted, "", "");
    assert!(matches!(
        format_result(Formatter::Scalafmt, "object A", empty),
        Err(ExecutionError::BackendFailed(_))
    ));
    let missing = finished(RunStatus::RuntimeError, "", &format!("{FORMATTER_MISSING}\n"));
    assert!(matches!(
        format_result(Formatter::Scalafmt, "object A", missing),
        Err(ExecutionError::BackendUnavailable(_))
    ));
    let slow = finished(RunStatus::TimeLimitExceeded, "", "");
    assert!(matches!(
        format_result(Formatter::Scalafmt, "object A", slow),
        Err(ExecutionError::BackendFailed(_))
    ));
}

#[test]
fn an_empty_file_formats_to_an_empty_file() {
    let run = finished(RunStatus::Accepted, "", "");
    assert_eq!(
        format_result(Formatter::Rustfmt, " \n", run),
        Ok(FormatResult::Formatted {
            source: String::new()
        })
    );
}
