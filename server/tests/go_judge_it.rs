//! Live sandbox ITs, gated behind `GOJUDGE_IT` — need `docker compose up -d go-judge`
//! (host :5150). Run:
//! `GOJUDGE_IT=1 EXECUTOR_URL=http://localhost:5150 cargo test --test go_judge_it -- --test-threads=1`

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use synapse_server::execution::application::{CodeRunner, RunCodeService};
use synapse_server::execution::domain::Tier;
use synapse_server::execution::infrastructure::GoJudgeRunner;
use synapse_shared::execution::{FormatRequest, FormatResult, RunRequest, RunStatus};

fn gated() -> Option<GoJudgeRunner> {
    gated_with_anonymous_share(100)
}

fn gated_with_anonymous_share(percent: u64) -> Option<GoJudgeRunner> {
    if std::env::var("GOJUDGE_IT").is_err() {
        eprintln!("skipped (set GOJUDGE_IT=1 with a live go-judge to run)");
        return None;
    }
    let url = std::env::var("EXECUTOR_URL").unwrap_or_else(|_| "http://localhost:5150".to_owned());
    Some(GoJudgeRunner::new(&url, percent))
}

#[tokio::test]
async fn python_prints_to_stdout() {
    let Some(runner) = gated() else { return };
    let result = runner
        .run(
            synapse_server::execution::domain::Language::Python,
            "print(21 * 2)",
            None,
            Tier::SignedIn,
        )
        .await
        .unwrap();
    assert_eq!(result.status, RunStatus::Accepted);
    assert_eq!(result.stdout, "42\n");
}

#[tokio::test]
async fn the_whole_pipeline_normalises_java_and_reads_stdin() {
    let Some(runner) = gated() else { return };
    let service = RunCodeService::new(runner);
    let java = "import java.util.Scanner;\nclass Solution {\n  public static void main(String[] a) {\n    System.out.println(new Scanner(System.in).nextInt() * 2);\n  }\n}";
    let result = service
        .run(
            &RunRequest {
                language: "java".to_owned(),
                source: java.to_owned(),
                stdin: Some("21\n".to_owned()),
            },
            Tier::SignedIn,
        )
        .await
        .unwrap();
    assert_eq!(result.status, RunStatus::Accepted, "stderr: {}", result.stderr);
    assert_eq!(result.stdout, "42\n");
}

/// `IO` and compact source files are Java 25, so this passes only on a JDK 25 sandbox — and only
/// if the normaliser leaves the helper class alone.
#[tokio::test]
async fn a_compact_source_file_runs_on_java_25() {
    let Some(runner) = gated() else { return };
    let service = RunCodeService::new(runner);
    let java = "class Node { int v = 21; }\n\nvoid main() {\n  IO.println(new Node().v * 2);\n  IO.println(System.getProperty(\"java.specification.version\"));\n}";
    let result = service
        .run(
            &RunRequest {
                language: "java".to_owned(),
                source: java.to_owned(),
                stdin: None,
            },
            Tier::SignedIn,
        )
        .await
        .unwrap();
    assert_eq!(
        result.status,
        RunStatus::Accepted,
        "compile: {} stderr: {}",
        result.compile_output,
        result.stderr
    );
    assert_eq!(result.stdout, "42\n25\n");
}

/// Scala's `LazyVals` touches `sun.misc.Unsafe`, which JDK 25 reports on stderr unless the run
/// allows it. A clean program must leave stderr empty.
#[tokio::test]
async fn a_scala_run_leaves_stderr_clean() {
    use synapse_server::execution::domain::Language;
    let Some(runner) = gated() else { return };
    let scala = "@main def run(): Unit =\n  lazy val answer = 21 * 2\n  println(answer)";
    let result = runner
        .run(Language::Scala, scala, None, Tier::SignedIn)
        .await
        .unwrap();
    assert_eq!(result.status, RunStatus::Accepted, "stderr: {}", result.stderr);
    assert_eq!(result.stdout, "42\n");
    assert_eq!(result.stderr, "");
}

#[tokio::test]
async fn jvm_runs_print_non_ascii_text_as_utf8() {
    use synapse_server::execution::domain::Language;
    let Some(runner) = gated() else { return };
    let java = "public class Main {\n  public static void main(String[] a) {\n    System.out.println(\"ça coûte 5 €\");\n    System.err.println(\"März\");\n  }\n}";
    let result = runner
        .run(Language::Java, java, None, Tier::SignedIn)
        .await
        .unwrap();
    assert_eq!(result.status, RunStatus::Accepted, "stderr: {}", result.stderr);
    assert_eq!(result.stdout, "ça coûte 5 €\n");
    assert_eq!(result.stderr, "März\n");

    let kotlin = "fun main() {\n  println(\"ça coûte 5 €\")\n}";
    let result = runner
        .run(Language::Kotlin, kotlin, None, Tier::SignedIn)
        .await
        .unwrap();
    assert_eq!(result.status, RunStatus::Accepted, "stderr: {}", result.stderr);
    assert_eq!(result.stdout, "ça coûte 5 €\n");
}

#[tokio::test]
async fn compile_and_runtime_errors_come_back_as_results() {
    use synapse_server::execution::domain::Language;
    let Some(runner) = gated() else { return };
    let compile = runner
        .run(
            Language::Java,
            "class Solution { not java }",
            None,
            Tier::SignedIn,
        )
        .await
        .unwrap();
    assert_eq!(compile.status, RunStatus::CompileError);
    assert!(!compile.compile_output.is_empty());

    let runtime = runner
        .run(
            Language::Python,
            "raise RuntimeError('boom')",
            None,
            Tier::SignedIn,
        )
        .await
        .unwrap();
    assert_eq!(runtime.status, RunStatus::RuntimeError);
    assert!(runtime.stderr.contains("boom"));
}

#[tokio::test]
async fn an_anonymous_run_gets_only_its_share_of_the_clock() {
    use synapse_server::execution::domain::Language;
    // 10% of Python's 30 s is a 3 s clock: a 4 s sleep outlasts it anonymously and fits the
    // signed-in 30 s. Sleep, not a busy loop, so it is the WALL clock being proved.
    let Some(runner) = gated_with_anonymous_share(10) else {
        return;
    };
    let sleepy = "import time\ntime.sleep(4)\nprint('awake')";
    let anonymous = runner
        .run(Language::Python, sleepy, None, Tier::Anonymous)
        .await
        .unwrap();
    assert_eq!(anonymous.status, RunStatus::TimeLimitExceeded);
    let signed_in = runner
        .run(Language::Python, sleepy, None, Tier::SignedIn)
        .await
        .unwrap();
    assert_eq!(signed_in.status, RunStatus::Accepted);
    assert_eq!(signed_in.stdout.trim(), "awake");
}

/// The formatters are part of the sandbox IMAGE, which ships on its own pipeline — so only the live
/// container can say whether the image and the recipes agree (scalafmt refuses a config naming a
/// version other than its own).
#[tokio::test]
async fn rust_and_scala_format_in_the_sandbox() {
    let Some(runner) = gated() else { return };
    let service = RunCodeService::new(runner);
    let format = async |language: &str, source: &str| {
        service
            .format(&FormatRequest {
                language: language.to_owned(),
                source: source.to_owned(),
                tab_size: 4,
            })
            .await
            .unwrap()
    };
    for (language, messy, clean) in [
        (
            "rust",
            "fn main(){let x=5;println!(\"{}\",x);}",
            "fn main() {\n    let x = 5;\n    println!(\"{}\", x);\n}\n",
        ),
        (
            "scala",
            "@main def go()=\n  val x=5\n  println( x )",
            "@main def go() =\n    val x = 5\n    println(x)\n",
        ),
    ] {
        let expected = FormatResult::Formatted {
            source: clean.to_owned(),
        };
        assert_eq!(format(language, messy).await, expected);
        assert_eq!(
            format(language, clean).await,
            expected,
            "formatting is idempotent"
        );
    }
    for (language, broken, place) in [
        ("rust", "fn main() {\n    let x = = 3;\n}", "main.rs:2:"),
        ("scala", "@main def go() =\n  val x = = 3", "main.scala:2:"),
    ] {
        match format(language, broken).await {
            FormatResult::Rejected { reason } => assert!(reason.contains(place), "{reason}"),
            formatted @ FormatResult::Formatted { .. } => panic!("{language} parsed: {formatted:?}"),
        }
    }
}
