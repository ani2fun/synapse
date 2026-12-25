//! The raw tracer wire model — the anti-corruption
//! boundary in front of the foreign tracer JSON. The Python and Java harnesses emit one shape and
//! say which of them wrote it, because the two languages spell the same value differently. Serde
//! here serves the TEST fixtures (hand-built traces stored as JSON), which is why every field a
//! fixture may lack defaults.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The language a trace came from — what decides how its values are spelled (`engine::words`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Lang {
    #[default]
    Python,
    Java,
}

/// A leaf value stored inline. Ints and floats are split so integer indices stay exact.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum HeapScalar {
    I(i64),
    D(f64),
    B(bool),
    S(String),
    /// A Java `char` — not a one-letter string, and never to be read as one.
    C(char),
    /// A value written as a bare word: an enum constant, `NaN`, an integer past 64 bits.
    W(String),
    Null,
}

/// A field/element value: an inline scalar or a reference to a heap object by id.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum HeapValue {
    Scalar(HeapScalar),
    Ref(String),
}

/// The flavour of an array-like object — a list, a tuple, a native Java array, or a set, which is
/// the one with no positions to address its items by.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ArrKind {
    Lst,
    Tup,
    JArr,
    Set,
}

/// A heap object: a class instance (named fields), an ordered array, a dict — or a function or a
/// class the program defined, which are part of its memory but never part of a data structure.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum HeapObject {
    Instance {
        cls: String,
        fields: Vec<(String, HeapValue)>,
    },
    Arr {
        kind: ArrKind,
        /// The type's own name where it has one worth saying — `int[7]`, `ArrayList`, `deque`.
        /// Empty for a plain Python list or tuple, which `kind` already names.
        #[serde(default)]
        cls: String,
        items: Vec<HeapValue>,
    },
    Dict {
        /// `HashMap`, `TreeMap`; empty for a Python dict.
        #[serde(default)]
        cls: String,
        entries: Vec<(HeapValue, HeapValue)>,
    },
    /// A function, by its signature — `spiralOrder(self, matrix)`. What tells one function box
    /// from the next, and all a memory diagram has to say about one.
    Function { signature: String },
    /// A class the reader defined, with its own members; a method is a reference to its
    /// `Function`. TYPED rather than an `Instance` under a naming convention because the
    /// structure lens has to branch on it: a class with members is a heap object with outgoing
    /// references, and nothing else would stop `auto_detect_root` rooting a structure at
    /// `Solution`.
    Class {
        name: String,
        members: Vec<(String, HeapValue)>,
    },
}

impl HeapObject {
    /// A function or a class — part of the program's memory, never part of a data structure, so
    /// never a node, an edge or a root of the structure lens.
    #[must_use]
    pub const fn is_code(&self) -> bool {
        matches!(self, Self::Function { .. } | Self::Class { .. })
    }

    /// How a function or class reads wherever it is named: `function spiralOrder(self, matrix)`,
    /// `Solution class`. One place, so the canvas and the frames panel cannot word it differently.
    #[must_use]
    pub fn code_title(&self) -> Option<String> {
        match self {
            Self::Function { signature } => Some(format!("function {signature}")),
            Self::Class { name, .. } => Some(format!("{name} class")),
            Self::Instance { .. } | Self::Arr { .. } | Self::Dict { .. } => None,
        }
    }

    /// What the program calls this object's type — `ArrayList`, `int[7]`, `Node`. One place, for
    /// the same reason as [`Self::code_title`].
    #[must_use]
    pub fn type_name(&self) -> String {
        match self {
            Self::Arr { kind, cls, .. } if cls.is_empty() => match kind {
                ArrKind::Tup => "tuple",
                ArrKind::Set => "set",
                ArrKind::JArr => "array",
                ArrKind::Lst => "list",
            }
            .to_owned(),
            Self::Dict { cls, .. } if cls.is_empty() => "dict".to_owned(),
            Self::Instance { cls, .. } | Self::Arr { cls, .. } | Self::Dict { cls, .. } => cls.clone(),
            Self::Function { .. } => "function".to_owned(),
            Self::Class { name, .. } => format!("{name} class"),
        }
    }
}

/// One call-stack frame: the function name + its locals. Frames are innermost-first.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct HeapFrame {
    #[serde(rename = "fn")]
    pub fn_name: String,
    pub locals: Vec<(String, HeapValue)>,
    /// The variables of a comprehension running INSIDE this frame, where the runtime inlined it
    /// and they can live in neither `locals` nor a frame of their own — Python 3.12+ at module
    /// scope, where reading them as the module's would replace every global the reader defined.
    /// Empty everywhere else, including a function's comprehension, whose variable genuinely is
    /// one of that function's locals.
    #[serde(default)]
    pub comprehension: Vec<(String, HeapValue)>,
}

/// What the tracer saw happen. A trace event fires BEFORE its line runs, so `Line` names the line
/// about to execute; `Return` is a frame handing back, `Exception` one being raised through.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TraceEvent {
    #[default]
    Line,
    Call,
    Return,
    Exception,
}

impl TraceEvent {
    /// The wire's spelling. Anything unrecognised is a `Line`: an event this client does not
    /// know is still a step on some line, and dropping it would renumber every step after it.
    #[must_use]
    pub fn parse(wire: &str) -> Self {
        match wire {
            "call" => Self::Call,
            "return" => Self::Return,
            "exception" => Self::Exception,
            _ => Self::Line,
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Line => "line",
            Self::Call => "call",
            Self::Return => "return",
            Self::Exception => "exception",
        }
    }
}

/// One traced event: the source `line`, the `event` kind, the live
/// frames, and the heap. `BTreeMap` keeps every heap scan deterministic by construction —
/// a Rust `HashMap`'s iteration order is unspecified, and object-key order varies across
/// JS engines too, so nothing here can be allowed to depend on it.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct HeapStep {
    pub line: i32,
    pub event: TraceEvent,
    pub frames: Vec<HeapFrame>,
    pub heap: BTreeMap<String, HeapObject>,
    /// How many BYTES the program had printed by the time this step ran — an index into the run's
    /// program output. What lets a reader watch output arrive as they step instead of reading the
    /// whole run's answer at step 0.
    #[serde(default)]
    pub out: usize,
    /// The static fields of the program's classes, as `Class.field`, each class appearing once it
    /// has initialised. Empty for Python, whose globals are the outermost frame's own locals.
    #[serde(default)]
    pub statics: Vec<(String, HeapValue)>,
    /// This step's index in the trace. `adapt::cleanup` stamps it, being the first stage to drop
    /// steps; until then a step's position in `HeapTrace::steps` says the same thing.
    #[serde(default)]
    pub at: usize,
}

/// Why a run ended badly: an uncaught exception, or a source that never compiled at all.
///
/// The only useful thing such a run has to say. A trace whose program crashed still has every
/// step up to the crash, so the run is worth showing — but showing it WITHOUT this leaves the
/// reader stepping to the end of a story that simply stops, with nothing saying it broke.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct RunError {
    /// The exception's own class name — `ZeroDivisionError`, `SyntaxError`.
    pub kind: String,
    pub message: String,
    /// Where it happened, 1-indexed. 0 when the harness could not place it.
    pub line: i32,
}

impl std::fmt::Display for RunError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.kind, self.message)?;
        if self.line > 0 {
            write!(f, " (line {})", self.line)?;
        }
        Ok(())
    }
}

/// One line of input the program was handed, and the step that read it.
///
/// The step matters because a reader can stand ANYWHERE in the trace: at step 3 the program has
/// not yet asked for the value it read at step 40, and a log that presented both as consumed
/// would credit it with knowing an answer it had not been given.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct Served {
    pub value: String,
    /// Index into `HeapTrace::steps` of the step whose line read it.
    pub at: usize,
}

/// The whole trace: its steps, whether the story was cut short, and what the program did with
/// stdin.
///
/// The input fields are what make stepping feel interactive over a batch sandbox. A run is given
/// its whole stdin up front and cannot be typed into, so instead the harness REPORTS: `inputs` is
/// every value it served, in order, and `waiting` says the program asked for one more and stdin
/// was empty — it stopped at that step rather than raising. Replaying `inputs` plus one new line
/// resumes the same story, which is why their order is a contract and not a convenience.
///
/// Every one of them defaults, because the golden fixtures carry none of it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct HeapTrace {
    pub lang: Lang,
    pub steps: Vec<HeapStep>,
    /// The program was still running when the harness reached a limit and stopped it, so the last
    /// step here is not how it ends.
    pub truncated: bool,
    /// The lines the program read, in the order it read them.
    pub inputs: Vec<Served>,
    /// The program asked for input the run could not serve, and stopped at that step.
    pub waiting: bool,
    /// What it asked with, when it passed a prompt — the program's own words, not ours.
    pub prompt: String,
    /// The exception that ended the run, when one did. `None` is a program that finished.
    pub error: Option<RunError>,
}
