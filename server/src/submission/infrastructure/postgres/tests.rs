//! The JSONB shape a submission is stored in. The column outlives any one deployment, so its
//! encoding is pinned here rather than left to whatever serde happens to do today.

#![allow(clippy::unwrap_used)]

use super::*;

#[test]
fn the_jsonb_shape_is_circe_parity() {
    let outcome = SuiteOutcome::Rejected {
        passed: 8,
        total: 118,
        first_failure: FailedCase {
            index: 8,
            args: BTreeMap::from([("n".to_owned(), "5".to_owned())]),
            expected: Some("120".to_owned()),
            stdout: "119\n".to_owned(),
            stderr: String::new(),
            compile_output: String::new(),
            status: RunStatus::Accepted,
        },
    };
    let json = serde_json::to_value(OutcomeJson::from(&outcome)).unwrap();
    assert!(
        json["Rejected"]["firstFailure"].get("compileOutput").is_none(),
        "a case that compiled stores the shape it always had"
    );
    // The externally-tagged wrapper object + camelCase + case-name status — byte-compatible
    // with rows written by an earlier deployment of this service.
    assert_eq!(json["Rejected"]["passed"], 8);
    assert_eq!(json["Rejected"]["firstFailure"]["status"], "Accepted");
    assert_eq!(json["Rejected"]["firstFailure"]["expected"], "120");
    let back: SuiteOutcome = serde_json::from_value::<OutcomeJson>(json).unwrap().into();
    assert_eq!(back, outcome);
}

#[test]
fn a_compile_error_keeps_what_the_compiler_said() {
    let outcome = SuiteOutcome::Rejected {
        passed: 0,
        total: 3,
        first_failure: FailedCase {
            index: 0,
            args: BTreeMap::new(),
            expected: Some("1".to_owned()),
            stdout: String::new(),
            stderr: String::new(),
            compile_output: "Main.java:3: error: ';' expected".to_owned(),
            status: RunStatus::CompileError,
        },
    };
    let json = serde_json::to_value(OutcomeJson::from(&outcome)).unwrap();
    assert_eq!(
        json["Rejected"]["firstFailure"]["compileOutput"],
        "Main.java:3: error: ';' expected"
    );
    let back: SuiteOutcome = serde_json::from_value::<OutcomeJson>(json).unwrap().into();
    assert_eq!(back, outcome);
}

#[test]
fn a_row_stored_before_compile_output_was_kept_still_reads() {
    let json = serde_json::json!({ "Rejected": { "passed": 0, "total": 1, "firstFailure": {
        "index": 0, "args": {}, "stdout": "", "stderr": "", "status": "CompileError" } } });
    let back: SuiteOutcome = serde_json::from_value::<OutcomeJson>(json).unwrap().into();
    let SuiteOutcome::Rejected { first_failure, .. } = back else {
        unreachable!("a rejection")
    };
    assert_eq!(first_failure.compile_output, "");
}
