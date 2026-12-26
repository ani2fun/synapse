//! Per-language sandbox recipes. go-judge is a raw command
//! runner with NO language abstraction — compile/run orchestration lives in the adapter. The
//! `match` is exhaustive on purpose: adding a `Language` won't compile until it gets a recipe.

use std::borrow::Cow;

use crate::execution::domain::{Formatter, IndentWidth, Language, Tier};

pub(crate) struct Recipe {
    pub(crate) source_file: &'static str,
    pub(crate) compile: Option<&'static str>,
    pub(crate) run: Cow<'static, str>,
    pub(crate) cpu_seconds: u64,
    pub(crate) clock_seconds: u64,
    pub(crate) memory_mib: u64,
}

/// What a format prints on stderr when the sandbox image has no such formatter. The image ships on
/// its own pipeline, so a server can be ahead of it; without the marker, a missing binary reads
/// as source that does not parse.
pub(crate) const FORMATTER_MISSING: &str = "__cf_formatter_missing";
const FORMAT_CPU: u64 = 5;
const FORMAT_CLOCK: u64 = 10;

/// `javac` lives for under a second, and the JVM's defaults are for a server that runs for days: it
/// spends more CPU optimising the compiler, on several threads, than compiling. The quick compiler
/// and one collector thread take a traced run from 3.0 to 1.9 CPU seconds. The PROGRAM keeps the
/// defaults, because it may be a long computation that repays them.
const JAVAC: &str = "javac -J-XX:TieredStopAtLevel=1 -J-XX:+UseSerialGC Main.java";

const DEFAULT_CPU: u64 = 15;
const DEFAULT_CLOCK: u64 = 30;
const DEFAULT_MEMORY_MIB: u64 = 512;

impl Recipe {
    const fn interpreted(source_file: &'static str, run: &'static str) -> Self {
        Self {
            source_file,
            compile: None,
            run: Cow::Borrowed(run),
            cpu_seconds: DEFAULT_CPU,
            clock_seconds: DEFAULT_CLOCK,
            memory_mib: DEFAULT_MEMORY_MIB,
        }
    }

    const fn compiled(source_file: &'static str, compile: &'static str, run: &'static str) -> Self {
        Self {
            source_file,
            compile: Some(compile),
            run: Cow::Borrowed(run),
            cpu_seconds: DEFAULT_CPU,
            clock_seconds: DEFAULT_CLOCK,
            memory_mib: DEFAULT_MEMORY_MIB,
        }
    }

    /// The recipe as a `tier` caller runs it. An anonymous run keeps `anonymous_percent` of the
    /// language's CPU and wall-clock limits — a share, not a flat number, because the limits
    /// differ fortyfold between Python and a cold scala-cli compile, and one flat cap would
    /// either do nothing to the fast languages or time out every compile of the slow ones.
    /// Memory is untouched: it bounds what a run can do, not how long it holds the sandbox.
    /// Never below one second.
    pub(crate) fn for_tier(self, tier: Tier, anonymous_percent: u64) -> Self {
        let share = |seconds: u64| (seconds * anonymous_percent / 100).max(1);
        match tier {
            Tier::SignedIn => self,
            Tier::Anonymous => Self {
                cpu_seconds: share(self.cpu_seconds),
                clock_seconds: share(self.clock_seconds),
                ..self
            },
        }
    }

    /// Every JVM run names its output encoding. The sandbox sets no `LANG`, so the JVM's native
    /// encoding is ASCII and every non-ASCII character a program prints (`€`, `ç`, a CLDR
    /// no-break space) would reach the reader as `?`.
    pub(crate) fn for_language(language: Language) -> Recipe {
        match language {
            Language::Python => Self::interpreted("main.py", "python3 main.py"),
            Language::Java => Self::compiled(
                "Main.java",
                JAVAC,
                "java -Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8 -cp . Main",
            ),
            Language::Scala => Recipe {
                cpu_seconds: 60,
                clock_seconds: 120,
                memory_mib: 1024,
                ..Self::interpreted(
                    "main.scala",
                    "COURSIER_CACHE=/usr/local/share/coursier scala-cli run main.scala --quiet \
                     --server=false --jvm system --java-opt -Dstdout.encoding=UTF-8 --java-opt \
                     -Dstderr.encoding=UTF-8",
                )
            },
            Language::C => Self::compiled("main.c", "gcc -O2 main.c -o __cf_bin", "./__cf_bin"),
            Language::Cpp => Self::compiled("main.cpp", "g++ -O2 main.cpp -o __cf_bin", "./__cf_bin"),
            Language::Go => Self::compiled("main.go", "go build -o __cf_bin main.go", "./__cf_bin"),
            Language::Rust => Self::compiled("main.rs", "rustc -O main.rs -o __cf_bin", "./__cf_bin"),
            Language::Kotlin => Recipe {
                cpu_seconds: 60,
                clock_seconds: 90,
                memory_mib: 1024,
                ..Self::compiled(
                    "main.kt",
                    "kotlinc main.kt -include-runtime -d __cf.jar",
                    "java -Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8 -jar __cf.jar",
                )
            },
            Language::TypeScript => Self::interpreted("main.ts", "tsx main.ts"),
            Language::JavaScript => Self::interpreted("main.js", "node main.js"),
            Language::Sql => Self::interpreted("main.sql", "sqlite3 :memory: < main.sql"),
        }
    }

    /// A format rewrites the file where it lies, then prints it. Printing from the formatter
    /// itself is not the same: `scalafmt --stdin` answers already-formatted source with nothing
    /// at all, which is indistinguishable from a failure. It compiles nothing, so its limits are a
    /// fraction of a run's.
    ///
    /// rustfmt is given no `--edition`, because `rustc` is given none above: what compiles here
    /// is then exactly what formats here. scalafmt's version is the image's (`SCALAFMT_VERSION`),
    /// since it would try to download any other.
    pub(crate) fn for_formatter(formatter: Formatter, indent: IndentWidth) -> Recipe {
        let columns = indent.columns();
        let (source_file, command) = match formatter {
            Formatter::Rustfmt => (
                "main.rs",
                format!("rustfmt --quiet --color never --config tab_spaces={columns}"),
            ),
            Formatter::Scalafmt => (
                "main.scala",
                format!(
                    "scalafmt --non-interactive --config-str \
                     'version=3.11.5,runner.dialect=scala3,indent.main={columns}'"
                ),
            ),
        };
        let binary = formatter.binary();
        Recipe {
            source_file,
            compile: None,
            run: Cow::Owned(format!(
                "command -v {binary} >/dev/null || {{ echo {FORMATTER_MISSING} >&2; exit 1; }}; \
                 {command} {source_file} >/dev/null && cat {source_file}"
            )),
            cpu_seconds: FORMAT_CPU,
            clock_seconds: FORMAT_CLOCK,
            memory_mib: DEFAULT_MEMORY_MIB,
        }
    }
}
