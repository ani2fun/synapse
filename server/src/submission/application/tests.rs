//! Tests for `SubmitSolution` — the judge over in-memory fakes. `judge_and_complete` is
//! driven DIRECTLY (pub(crate)) for determinism; `submit`'s detached task is fire-and-forget.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
// The scripted helpers mirror the runner's Result shape on purpose; sort_by mirrors the repo.
#![allow(clippy::unnecessary_wraps, clippy::stable_sort_primitive)]

use std::collections::BTreeMap;
use std::collections::HashMap;
use std::sync::Mutex;

use synapse_shared::execution::{ArgSpec, RunResult, RunStatus, TestCase};

use super::*;
use crate::execution::domain::{Language, Tier};

// ── fakes ─────────────────────────────────────────────────────────────────────

#[derive(Default)]
struct FakeRepo {
    rows: Mutex<HashMap<Uuid, Submission>>,
    state_log: Mutex<Vec<String>>,
    /// Refuse every outcome but a judge failure, as a store refuses text it cannot hold.
    refuse_outcomes: std::sync::atomic::AtomicBool,
}

impl SubmissionRepository for FakeRepo {
    async fn save(&self, s: &Submission) -> Result<(), SubmissionError> {
        self.state_log.lock().unwrap().push("save:pending".to_owned());
        self.rows.lock().unwrap().insert(s.id.0, s.clone());
        Ok(())
    }
    async fn update(&self, s: &Submission) -> Result<(), SubmissionError> {
        let label = match &s.state {
            SubmissionState::Pending => "pending",
            SubmissionState::Judging => "judging",
            SubmissionState::Completed { .. } => "completed",
        };
        self.state_log.lock().unwrap().push(format!("update:{label}"));
        if self.refuse_outcomes.load(std::sync::atomic::Ordering::SeqCst)
            && matches!(&s.state, SubmissionState::Completed { outcome, .. } if !matches!(outcome, SuiteOutcome::JudgeFailed { .. }))
        {
            return Err(SubmissionError::StoreFailed("invalid byte sequence".to_owned()));
        }
        self.rows.lock().unwrap().insert(s.id.0, s.clone());
        Ok(())
    }
    async fn get(&self, id: SubmissionId) -> Result<Option<Submission>, SubmissionError> {
        Ok(self.rows.lock().unwrap().get(&id.0).cloned())
    }
    async fn unfinished_before(&self, cutoff: DateTime<Utc>) -> Result<Vec<Submission>, SubmissionError> {
        let mut rows: Vec<Submission> = self
            .rows
            .lock()
            .unwrap()
            .values()
            .filter(|s| !s.state.is_completed() && s.created_at < cutoff)
            .cloned()
            .collect();
        rows.sort_by_key(|s| s.created_at);
        Ok(rows)
    }
    async fn list_for(
        &self,
        lesson_path: &[String],
        by_user: Option<&str>,
    ) -> Result<Vec<Submission>, SubmissionError> {
        let mut rows: Vec<Submission> = self
            .rows
            .lock()
            .unwrap()
            .values()
            .filter(|s| s.lesson_path == lesson_path)
            .filter(|s| by_user.is_none_or(|u| s.user_id.as_deref() == Some(u)))
            .cloned()
            .collect();
        rows.sort_by_key(|s| std::cmp::Reverse(s.created_at));
        Ok(rows)
    }
    async fn delete(&self, id: SubmissionId) -> Result<(), SubmissionError> {
        self.rows.lock().unwrap().remove(&id.0);
        Ok(())
    }
    async fn delete_all_for(&self, user_id: &str) -> Result<usize, SubmissionError> {
        let mut rows = self.rows.lock().unwrap();
        let before = rows.len();
        rows.retain(|_, s| s.user_id.as_deref() != Some(user_id));
        Ok(before - rows.len())
    }
}

struct FakeTests(Option<TestSpec>);

impl ProblemTests for FakeTests {
    async fn suite_for(
        &self,
        _path: &[String],
        _reader: SuiteReader<'_>,
    ) -> Result<Option<TestSpec>, SubmissionError> {
        Ok(self.0.clone())
    }
}

/// Captures every `(user_id, lesson_path)` an accepted submission recorded. The `Arc`d interior
/// lets a test keep a probe after the recorder moves into the service.
#[derive(Default, Clone)]
struct FakeSolvedRecorder {
    solved: Arc<Mutex<Vec<(String, String)>>>,
}

impl SolvedRecorder for FakeSolvedRecorder {
    async fn record_solved(&self, user_id: &str, lesson_path: &str) {
        self.solved
            .lock()
            .unwrap()
            .push((user_id.to_owned(), lesson_path.to_owned()));
    }
}

/// A canonical name for a fixture. `expect` rather than a fallback: a test that names nobody is
/// a broken test, not a case the gate should be asked to handle.
fn named(raw: &str) -> Username {
    Username::parse(raw).expect("a fixture names somebody")
}

/// The in-memory allowlist: a fixed set of canonical usernames (the gate's side; the
/// management verbs are exercised by the admin route ITs with their own fake).
struct FakeAllowlist(Vec<&'static str>);

impl SubmissionAllowlist for FakeAllowlist {
    async fn is_allowed(&self, username: &Username) -> Result<bool, SubmissionError> {
        Ok(self.0.contains(&username.as_str()))
    }
    async fn list(&self) -> Result<Vec<AllowlistEntry>, SubmissionError> {
        unreachable!("the gate never lists")
    }
    async fn grant(
        &self,
        _username: &Username,
        _note: Option<&str>,
    ) -> Result<AllowlistEntry, SubmissionError> {
        unreachable!("the gate never grants")
    }
    async fn revoke(&self, _username: &Username) -> Result<bool, SubmissionError> {
        unreachable!("the gate never revokes")
    }
}

/// Scripted runner: pops one canned reply per call, recording every stdin it saw. The `Arc`d
/// interior lets the test keep a probe handle after the runner moves into the service.
#[derive(Default, Clone)]
struct ScriptedRunner {
    replies: Arc<Mutex<Vec<Result<RunResult, ExecutionError>>>>,
    stdins: Arc<Mutex<Vec<Option<String>>>>,
}

impl crate::execution::application::CodeRunner for ScriptedRunner {
    async fn run(
        &self,
        _language: Language,
        _source: &str,
        stdin: Option<&str>,
        _tier: Tier,
    ) -> Result<RunResult, ExecutionError> {
        self.stdins.lock().unwrap().push(stdin.map(str::to_owned));
        self.replies.lock().unwrap().remove(0)
    }
}

fn ok_run(stdout: &str) -> Result<RunResult, ExecutionError> {
    Ok(RunResult {
        status: RunStatus::Accepted,
        stdout: stdout.to_owned(),
        stderr: String::new(),
        compile_output: String::new(),
        time_seconds: None,
        memory_kb: None,
    })
}

fn crashed_run() -> Result<RunResult, ExecutionError> {
    Ok(RunResult {
        status: RunStatus::RuntimeError,
        stdout: String::new(),
        stderr: "boom".to_owned(),
        compile_output: String::new(),
        time_seconds: None,
        memory_kb: None,
    })
}

fn spec(expected: &[Option<&str>]) -> TestSpec {
    TestSpec {
        args: vec![ArgSpec {
            id: "n".to_owned(),
            label: "N".to_owned(),
            tpe: "int".to_owned(),
            placeholder: None,
        }],
        cases: expected
            .iter()
            .enumerate()
            .map(|(i, e)| TestCase {
                args: BTreeMap::from([("n".to_owned(), i.to_string())]),
                expected: e.map(str::to_owned),
                sample: false,
            })
            .collect(),
    }
}

type TestService = SubmitSolution<FakeRepo, FakeTests, ScriptedRunner, FakeAllowlist, FakeSolvedRecorder>;

fn service_gated(
    suite: Option<TestSpec>,
    replies: Vec<Result<RunResult, ExecutionError>>,
    allowlist: FakeAllowlist,
    enforced: bool,
) -> (TestService, ScriptedRunner) {
    let (svc, probe, _) = service_full(suite, replies, allowlist, enforced);
    (svc, probe)
}

/// The full builder — also hands back the solved-progress probe. `service_gated`/`service` drop it.
fn service_full(
    suite: Option<TestSpec>,
    replies: Vec<Result<RunResult, ExecutionError>>,
    allowlist: FakeAllowlist,
    enforced: bool,
) -> (TestService, ScriptedRunner, FakeSolvedRecorder) {
    let runner = ScriptedRunner {
        replies: Arc::new(Mutex::new(replies)),
        ..ScriptedRunner::default()
    };
    let probe = runner.clone();
    let recorder = FakeSolvedRecorder::default();
    let svc = SubmitSolution::new(
        Arc::new(FakeRepo::default()),
        Arc::new(FakeTests(suite)),
        Arc::new(RunCodeService::new(runner)),
        Arc::new(allowlist),
        enforced,
        Arc::new(recorder.clone()),
    );
    (svc, probe, recorder)
}

fn service(
    suite: Option<TestSpec>,
    replies: Vec<Result<RunResult, ExecutionError>>,
) -> (TestService, ScriptedRunner) {
    service_gated(suite, replies, FakeAllowlist(vec![]), false)
}

fn path() -> Vec<String> {
    vec!["dsa".to_owned(), "two-sum".to_owned()]
}

// ── behaviors ─────────────────────────────────────────────────────────────────

#[tokio::test]
async fn a_lesson_without_a_suite_is_not_a_problem_and_stores_nothing() {
    let (svc, _) = service(None, vec![]);
    let err = svc
        .submit(path(), "python".into(), "x".into(), None, ())
        .await
        .unwrap_err();
    assert!(matches!(err, SubmissionError::NotAProblem(_)));
    assert!(svc.repo.rows.lock().unwrap().is_empty());
}

#[tokio::test]
async fn submit_persists_pending_and_anonymous_and_returns_the_id() {
    let (svc, _) = service(Some(spec(&[Some("0")])), vec![ok_run("0")]);
    let id = svc
        .submit(path(), "python".into(), "print(n)".into(), None, ())
        .await
        .unwrap();
    let stored = svc.repo.get(id).await.unwrap().unwrap();
    assert_eq!(stored.user_id, None, "the anonymous seam");
    assert_eq!(stored.lesson_path, path());
}

#[tokio::test]
async fn the_place_in_the_sandbox_queue_is_held_until_judging_ends() {
    let (svc, _) = service(Some(spec(&[Some("0")])), vec![ok_run("0")]);
    let (place, released) = tokio::sync::oneshot::channel::<()>();
    let id = svc
        .submit(path(), "python".into(), "print(n)".into(), None, place)
        .await
        .unwrap();

    // The sender is dropped, never sent on: the receiver errs once the place is let go.
    assert!(released.await.is_err());
    let stored = svc.repo.get(id).await.unwrap().unwrap();
    assert!(
        stored.state.is_completed(),
        "the place is let go only after the verdict is stored"
    );
}

#[tokio::test]
async fn an_all_pass_suite_is_accepted_in_authored_order_with_the_stdin_shape() {
    let (svc, probe) = service(None, vec![ok_run("0"), ok_run("1"), ok_run("2")]);
    let outcome = svc
        .judge(
            &spec(&[Some("0"), Some("1"), Some("2")]),
            "python",
            "src",
            Tier::SignedIn,
        )
        .await;
    assert_eq!(outcome, SuiteOutcome::Accepted { total: 3 });
    let stdins = probe.stdins.lock().unwrap().clone();
    assert_eq!(
        stdins,
        vec![
            Some("0\n".to_owned()),
            Some("1\n".to_owned()),
            Some("2\n".to_owned())
        ]
    );
}

#[tokio::test]
async fn judging_stops_at_the_first_failure() {
    let (svc, probe) = service(None, vec![ok_run("0"), ok_run("wrong"), ok_run("never-run")]);
    let outcome = svc
        .judge(
            &spec(&[Some("0"), Some("1"), Some("2")]),
            "python",
            "src",
            Tier::SignedIn,
        )
        .await;
    let SuiteOutcome::Rejected {
        passed,
        total,
        first_failure,
    } = outcome
    else {
        panic!("expected a rejection");
    };
    assert_eq!((passed, total), (1, 3));
    assert_eq!(first_failure.index, 1);
    assert_eq!(first_failure.stdout, "wrong");
    assert_eq!(probe.stdins.lock().unwrap().len(), 2, "the third case never runs");
}

#[tokio::test]
async fn a_compile_error_carries_what_the_compiler_said() {
    let did_not_compile = Ok(RunResult {
        status: RunStatus::CompileError,
        stdout: String::new(),
        stderr: String::new(),
        compile_output: "Main.java:3: error: ';' expected".to_owned(),
        time_seconds: None,
        memory_kb: None,
    });
    let (svc, _) = service(None, vec![did_not_compile]);
    let outcome = svc
        .judge(&spec(&[Some("0")]), "java", "src", Tier::SignedIn)
        .await;
    let SuiteOutcome::Rejected { first_failure, .. } = outcome else {
        panic!("expected a rejection");
    };
    assert_eq!(first_failure.status, RunStatus::CompileError);
    assert_eq!(first_failure.compile_output, "Main.java:3: error: ';' expected");
}

#[tokio::test]
async fn a_crash_is_a_rejection_carrying_the_crash_status() {
    let (svc, _) = service(None, vec![crashed_run()]);
    let outcome = svc
        .judge(&spec(&[Some("0")]), "python", "src", Tier::SignedIn)
        .await;
    let SuiteOutcome::Rejected { first_failure, .. } = outcome else {
        panic!("expected rejection")
    };
    assert_eq!(first_failure.status, RunStatus::RuntimeError);
    assert_eq!(first_failure.stderr, "boom");
}

#[tokio::test]
async fn machinery_failure_mid_suite_is_judge_failed_with_passes_so_far() {
    let (svc, _) = service(
        None,
        vec![
            ok_run("0"),
            Err(ExecutionError::BackendUnavailable("down".into())),
        ],
    );
    let outcome = svc
        .judge(
            &spec(&[Some("0"), Some("1"), Some("2")]),
            "python",
            "src",
            Tier::SignedIn,
        )
        .await;
    assert_eq!(
        outcome,
        SuiteOutcome::JudgeFailed {
            passed: 1,
            total: 3,
            detail: "execution backend unavailable".to_owned()
        }
    );
}

#[tokio::test]
async fn a_clean_run_with_no_expected_output_counts_as_a_pass() {
    let (svc, _) = service(None, vec![ok_run("whatever")]);
    let outcome = svc.judge(&spec(&[None]), "python", "src", Tier::SignedIn).await;
    assert_eq!(outcome, SuiteOutcome::Accepted { total: 1 });
}

#[tokio::test]
async fn judge_and_complete_walks_judging_then_completed_and_never_sticks() {
    let (svc, _) = service(None, vec![ok_run("0")]);
    let submission = Submission {
        id: SubmissionId(Uuid::new_v4()),
        lesson_path: path(),
        language: "python".into(),
        source: "src".into(),
        user_id: None,
        created_at: Utc::now(),
        state: SubmissionState::Pending,
    };
    svc.repo.save(&submission).await.unwrap();
    svc.judge_and_complete(submission.clone(), spec(&[Some("0")]))
        .await;
    let log = svc.repo.state_log.lock().unwrap().clone();
    assert_eq!(log, vec!["save:pending", "update:judging", "update:completed"]);
    let stored = svc.repo.get(submission.id).await.unwrap().unwrap();
    assert!(stored.state.is_completed());
}

#[tokio::test]
async fn an_outcome_the_store_refuses_still_ends_the_submission() {
    let (svc, _) = service(None, vec![ok_run("0")]);
    svc.repo
        .refuse_outcomes
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let submission = Submission {
        id: SubmissionId(Uuid::new_v4()),
        lesson_path: path(),
        language: "python".into(),
        source: "src".into(),
        user_id: None,
        created_at: Utc::now(),
        state: SubmissionState::Pending,
    };
    svc.repo.save(&submission).await.unwrap();

    svc.judge_and_complete(submission.clone(), spec(&[Some("0")]))
        .await;

    let stored = svc.repo.get(submission.id).await.unwrap().unwrap();
    match stored.state {
        SubmissionState::Completed {
            outcome: SuiteOutcome::JudgeFailed { detail, .. },
            ..
        } => assert!(detail.contains("could not be stored"), "{detail}"),
        other => panic!("expected a judge failure, got {other:?}"),
    }
}

fn row(user_id: Option<&str>) -> Submission {
    Submission {
        id: SubmissionId(Uuid::new_v4()),
        lesson_path: path(),
        language: "python".into(),
        source: "src".into(),
        user_id: user_id.map(str::to_owned),
        created_at: Utc::now(),
        state: SubmissionState::Pending,
    }
}

#[tokio::test]
async fn an_accepted_submission_records_the_signed_in_solver_progress() {
    let (svc, _, recorder) = service_full(None, vec![ok_run("0")], FakeAllowlist(vec![]), false);
    let submission = row(Some("sub-1"));
    svc.repo.save(&submission).await.unwrap();
    svc.judge_and_complete(submission, spec(&[Some("0")])).await;
    // The lesson path is recorded `/`-joined, keyed by the caller's opaque sub — exactly once.
    assert_eq!(
        recorder.solved.lock().unwrap().clone(),
        vec![("sub-1".to_owned(), "dsa/two-sum".to_owned())]
    );
}

#[tokio::test]
async fn anonymous_or_rejected_submissions_record_no_progress() {
    // Accepted but anonymous → nobody to attribute the solve to.
    let (svc, _, recorder) = service_full(None, vec![ok_run("0")], FakeAllowlist(vec![]), false);
    let anon = row(None);
    svc.repo.save(&anon).await.unwrap();
    svc.judge_and_complete(anon, spec(&[Some("0")])).await;
    assert!(
        recorder.solved.lock().unwrap().is_empty(),
        "anonymous solves record nothing"
    );

    // Signed in but the suite rejects → not solved, so nothing is recorded.
    let (svc2, _, recorder2) = service_full(None, vec![ok_run("wrong")], FakeAllowlist(vec![]), false);
    let failed = row(Some("sub-2"));
    svc2.repo.save(&failed).await.unwrap();
    svc2.judge_and_complete(failed, spec(&[Some("0")])).await;
    assert!(
        recorder2.solved.lock().unwrap().is_empty(),
        "a rejection is not a completion"
    );
}

#[tokio::test]
async fn gating_off_lets_anyone_submit() {
    // The dev default: open instance — anonymous and unlisted both save.
    let (svc, _) = service_gated(
        Some(spec(&[Some("0")])),
        vec![ok_run("0"), ok_run("0")],
        FakeAllowlist(vec![]),
        false,
    );
    assert!(
        svc.submit(path(), "python".into(), "x".into(), None, ())
            .await
            .is_ok()
    );
    let stranger = Submitter {
        user_id: "sub-1".into(),
        username: named("stranger"),
    };
    assert!(
        svc.submit(path(), "python".into(), "x".into(), Some(stranger), ())
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn gating_on_requires_sign_in_and_the_allowlist() {
    let (svc, _) = service_gated(
        Some(spec(&[Some("0")])),
        vec![ok_run("0")],
        FakeAllowlist(vec!["ada"]),
        true,
    );
    let err = svc
        .submit(path(), "python".into(), "x".into(), None, ())
        .await
        .unwrap_err();
    assert_eq!(err, SubmissionError::SubmitRequiresSignIn);

    let stranger = Submitter {
        user_id: "sub-1".into(),
        username: named("stranger"),
    };
    let err = svc
        .submit(path(), "python".into(), "x".into(), Some(stranger), ())
        .await
        .unwrap_err();
    assert_eq!(err, SubmissionError::NotAllowlisted("stranger".into()));
    assert!(
        svc.repo.rows.lock().unwrap().is_empty(),
        "rejects never touch the store"
    );

    let ada = Submitter {
        user_id: "sub-2".into(),
        username: named("ada"),
    };
    assert!(
        svc.submit(path(), "python".into(), "x".into(), Some(ada), ())
            .await
            .is_ok()
    );
    assert_eq!(svc.repo.rows.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn may_submit_answers_the_submit_gate_without_storing_anything() {
    let (gated, _) = service_gated(None, vec![], FakeAllowlist(vec!["ada"]), true);
    let ada = Submitter {
        user_id: "sub-2".into(),
        username: named("ada"),
    };
    let stranger = Submitter {
        user_id: "sub-1".into(),
        username: named("stranger"),
    };
    assert!(!gated.may_submit(None).await.unwrap(), "anonymous");
    assert!(!gated.may_submit(Some(&stranger)).await.unwrap(), "not listed");
    assert!(gated.may_submit(Some(&ada)).await.unwrap(), "listed");
    assert!(gated.repo.rows.lock().unwrap().is_empty());

    let (open, _) = service_gated(None, vec![], FakeAllowlist(vec![]), false);
    assert!(
        open.may_submit(Some(&stranger)).await.unwrap(),
        "an open instance"
    );
}

#[tokio::test]
async fn get_unknown_is_unknown_submission() {
    let (svc, _) = service(Some(spec(&[Some("0")])), vec![]);
    let err = svc.get(SubmissionId(Uuid::new_v4())).await.unwrap_err();
    assert!(matches!(err, SubmissionError::UnknownSubmission(_)));
}

// Boot-time reconciliation lives in the child module `service_tests/reconcile.rs` (it shares the
// fakes + builders above via `super`) so this file stays under the 500-line cap. The explicit
mod reconcile;
