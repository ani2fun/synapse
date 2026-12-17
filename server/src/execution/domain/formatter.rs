//! The formatters the sandbox runs, for the languages no browser formatter covers.

use crate::execution::domain::Language;

/// A source formatter in the sandbox image.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Formatter {
    Rustfmt,
    Scalafmt,
}

impl Formatter {
    /// The sandbox formatter for `language`, or `None` when the reader's browser formats it
    /// itself (`web/src/lib/islands/editor/format/`) and a sandbox trip would only be slower.
    pub fn for_language(language: Language) -> Option<Self> {
        match language {
            Language::Rust => Some(Self::Rustfmt),
            Language::Scala => Some(Self::Scalafmt),
            Language::Python
            | Language::Java
            | Language::C
            | Language::Cpp
            | Language::Go
            | Language::Kotlin
            | Language::TypeScript
            | Language::JavaScript
            | Language::Sql => None,
        }
    }

    /// The language it formats.
    pub fn language(self) -> Language {
        match self {
            Self::Rustfmt => Language::Rust,
            Self::Scalafmt => Language::Scala,
        }
    }

    /// The binary's name, as the sandbox image installs it.
    pub fn binary(self) -> &'static str {
        match self {
            Self::Rustfmt => "rustfmt",
            Self::Scalafmt => "scalafmt",
        }
    }
}

/// The indent width a format uses. The value reaches a shell command line, so it is a number in a
/// known range by construction rather than by a check at the call site.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IndentWidth(u8);

impl IndentWidth {
    const MIN: u8 = 1;
    const MAX: u8 = 8;

    /// Clamped to 1..=8, the widths the editor's settings can reach.
    pub fn new(columns: u8) -> Self {
        Self(columns.clamp(Self::MIN, Self::MAX))
    }

    pub fn columns(self) -> u8 {
        self.0
    }
}

#[cfg(test)]
mod tests;
