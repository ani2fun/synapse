//! Java entrypoint normaliser. The sandbox writes
//! `Main.java` and runs `java Main`, but DSA lessons write `class Solution` — rename the first
//! top-level class (and its self-references) to `Main`, unless a `Main` already exists, the
//! source is a tracer harness (the sentinel skip), or it is a compact source file.
//!
//! A compact source file (`void main() { … }` with no class around it) is compiled into an
//! implicit class named after the file — `Main` already. Its own `class Node` is a MEMBER of that
//! class, so renaming it to `Main` would give a member its enclosing class's name, which javac
//! refuses.
//!
//! Every question is asked of the CODE alone: string and character literals, text blocks and
//! comments are blanked first. `"Solution"` printed by the program, a `// class Main` in a comment
//! or a `"}"` in a string would otherwise be renamed, block the rename, or miscount the braces.

use std::sync::LazyLock;

use regex::Regex;

use crate::execution::domain::Language;

/// The tracer harness's first line — traced Java already
/// defines `Main`, so it must pass through untouched.
pub(crate) const JAVA_TRACER_SENTINEL: &str = "// __SYNAPSE_TRACER__";

static HAS_MAIN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\bclass\s+Main\b").unwrap_or_else(|e| unreachable!("static regex: {e}")));

/// First TOP-LEVEL class: anchored `^` so indented/nested classes never match.
static TOP_LEVEL_CLASS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)^(?:public\s+)?(?:(?:final|abstract|static|sealed|non-sealed)\s+)*class\s+(\w+)\b")
        .unwrap_or_else(|e| unreachable!("static regex: {e}"))
});

/// A `main` method declaration, with any modifiers. Not anchored: an author who leaves a class's
/// methods unindented still wrote a class, so position is decided by brace depth instead.
static MAIN_METHOD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:(?:public|protected|private|static|final)\s+)*void\s+main\s*\(")
        .unwrap_or_else(|e| unreachable!("static regex: {e}"))
});

/// A compact source file declares `main` outside every class body — at brace depth zero.
/// `code` is the source with its literals and comments blanked.
fn is_compact_source_file(code: &str) -> bool {
    MAIN_METHOD.find_iter(code).any(|m| {
        let before = &code[..m.start()];
        before.matches('{').count() == before.matches('}').count()
    })
}

/// `source` with every string, character and text-block literal and every comment replaced by
/// spaces, byte for byte, so an offset in the result is the same offset in `source`. Line breaks
/// stay. An unterminated literal or comment runs to the end, as javac would read it.
fn code_only(source: &str) -> String {
    let bytes = source.as_bytes();
    let mut code = bytes.to_vec();
    let mut i = 0;
    while i < bytes.len() {
        let end = match &bytes[i..] {
            [b'/', b'/', ..] => line_end(bytes, i),
            [b'/', b'*', ..] => after(bytes, i + 2, b"*/"),
            [b'"', b'"', b'"', ..] => after_unescaped(bytes, i + 3, b"\"\"\""),
            [b'"', ..] => after_unescaped(bytes, i + 1, b"\""),
            [b'\'', ..] => after_unescaped(bytes, i + 1, b"'"),
            _ => {
                i += 1;
                continue;
            }
        };
        for byte in &mut code[i..end] {
            if *byte != b'\n' {
                *byte = b' ';
            }
        }
        i = end;
    }
    // Each blanked range starts and ends at an ASCII delimiter, so it holds whole characters and
    // spaces in their place keep this UTF-8; the fallback keeps the source should that not hold.
    String::from_utf8(code).unwrap_or_else(|_| source.to_owned())
}

/// The offset of the line break that ends the line at `from`, or the end.
fn line_end(bytes: &[u8], from: usize) -> usize {
    bytes[from..]
        .iter()
        .position(|&b| b == b'\n')
        .map_or(bytes.len(), |at| from + at)
}

/// Just past the first `close` at or after `from`, or the end.
fn after(bytes: &[u8], from: usize, close: &[u8]) -> usize {
    bytes[from..]
        .windows(close.len())
        .position(|window| window == close)
        .map_or(bytes.len(), |at| from + at + close.len())
}

/// Just past the first `close` at or after `from` that no backslash escapes, or the end.
fn after_unescaped(bytes: &[u8], from: usize, close: &[u8]) -> usize {
    let mut i = from;
    while i < bytes.len() {
        if bytes[i] == b'\\' {
            i += 2;
        } else if bytes[i..].starts_with(close) {
            return i + close.len();
        } else {
            i += 1;
        }
    }
    bytes.len()
}

/// The source the sandbox should compile: Java gets normalised, everything else (and traced
/// Java) passes through.
pub(crate) fn effective_source(language: Language, source: &str) -> String {
    if language == Language::Java && !source.starts_with(JAVA_TRACER_SENTINEL) {
        normalize_entrypoint(source)
    } else {
        source.to_owned()
    }
}

fn normalize_entrypoint(source: &str) -> String {
    let code = code_only(source);
    if HAS_MAIN.is_match(&code) {
        return source.to_owned(); // collision guard: an authored Main wins
    }
    if is_compact_source_file(&code) {
        return source.to_owned(); // the implicit class is already Main
    }
    let Some(captures) = TOP_LEVEL_CLASS.captures(&code) else {
        return source.to_owned();
    };
    let Some(name) = captures.get(1).map(|m| m.as_str()) else {
        return source.to_owned();
    };
    if name == "Main" {
        return source.to_owned();
    }
    // Word-boundary replace catches `new Solution()`, `Solution.helper()` — not `SolHelper`.
    // The matches are found in the code and applied at the same offsets of the source.
    let Ok(word) = Regex::new(&format!(r"\b{}\b", regex::escape(name))) else {
        return source.to_owned();
    };
    let mut rewritten = String::with_capacity(source.len());
    let mut copied = 0;
    for found in word.find_iter(&code) {
        rewritten.push_str(&source[copied..found.start()]);
        rewritten.push_str("Main");
        copied = found.end();
    }
    rewritten.push_str(&source[copied..]);
    rewritten
}

#[cfg(test)]
mod tests;
