//! How each language spells what both lenses show: its null, its booleans, the names of its
//! types. A Java reader who is shown `None` and `list` is being shown somebody else's program.
//!
//! One place for it, so a value reads the same on the memory canvas and in the frames panel.

use crate::engine::trace::{HeapScalar, Lang};

impl Lang {
    #[must_use]
    pub const fn null(self) -> &'static str {
        match self {
            Self::Python => "None",
            Self::Java => "null",
        }
    }

    #[must_use]
    pub const fn boolean(self, value: bool) -> &'static str {
        match (self, value) {
            (Self::Python, true) => "True",
            (Self::Python, false) => "False",
            (Self::Java, true) => "true",
            (Self::Java, false) => "false",
        }
    }

    /// A value the way the reader's own source would write it: text quoted, so `"7"` cannot be
    /// taken for a number, and an integral float keeping its point (`1.0`).
    #[must_use]
    pub fn value(self, scalar: &HeapScalar) -> String {
        match scalar {
            HeapScalar::I(v) => v.to_string(),
            HeapScalar::D(v) => float(*v),
            HeapScalar::B(v) => self.boolean(*v).to_owned(),
            HeapScalar::S(v) => format!("\"{}\"", escaped(v)),
            HeapScalar::C(v) => format!("'{}'", escaped(&v.to_string())),
            HeapScalar::W(word) => word.clone(),
            HeapScalar::Null => self.null().to_owned(),
        }
    }

    /// The type of an inline value, as far as the trace can tell: a Java `long` travels as the
    /// same number an `int` does. Empty for an enum constant or a library value — the trace
    /// carries its name and not its class.
    #[must_use]
    pub fn type_of(self, scalar: &HeapScalar) -> &'static str {
        match (self, scalar) {
            (_, HeapScalar::I(_)) => "int",
            (Self::Python, HeapScalar::D(_)) => "float",
            (Self::Java, HeapScalar::D(_)) => "double",
            (Self::Python, HeapScalar::B(_)) => "bool",
            (Self::Java, HeapScalar::B(_)) => "boolean",
            (Self::Python, HeapScalar::S(_)) => "str",
            (Self::Java, HeapScalar::S(_)) => "String",
            (_, HeapScalar::C(_)) => "char",
            (Self::Python, HeapScalar::W(word)) => match word.as_str() {
                "inf" | "-inf" | "nan" => "float",
                _ => "int",
            },
            (Self::Java, HeapScalar::W(word)) => match word.as_str() {
                "Infinity" | "-Infinity" | "NaN" => "double",
                _ => "",
            },
            (_, HeapScalar::Null) => self.null(),
        }
    }
}

/// `1.0`, not `1`: a float that happens to be whole is still a float.
fn float(value: f64) -> String {
    if value.is_finite() && value.fract() == 0.0 && value.abs() < 1e15 {
        format!("{value:.1}")
    } else {
        value.to_string()
    }
}

/// A line break or a tab, drawn raw, is a gap that looks like a space.
fn escaped(text: &str) -> String {
    text.replace('\n', "\\n")
        .replace('\t', "\\t")
        .replace('\r', "\\r")
        .replace('\0', "\\0")
}

#[cfg(test)]
mod tests;
