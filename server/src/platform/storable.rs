//! Text as Postgres can store it.
//!
//! A `text` or `jsonb` value cannot hold U+0000, and a write that carries one fails whole. A
//! program's output, pasted code or a note can carry one, so every write of such text passes
//! through here, and each NUL becomes U+FFFD, the replacement character a reader already knows
//! for "a character that could not be shown".

use std::borrow::Cow;

const REPLACEMENT: char = '\u{FFFD}';

/// `value` with every NUL replaced. Borrowed when there is none, which is nearly always.
pub fn text(value: &str) -> Cow<'_, str> {
    if value.contains('\0') {
        Cow::Owned(value.replace('\0', "\u{FFFD}"))
    } else {
        Cow::Borrowed(value)
    }
}

/// `value` with every NUL replaced, in its strings and in its keys.
pub fn json(value: serde_json::Value) -> serde_json::Value {
    use serde_json::Value;
    match value {
        Value::String(string) if string.contains('\0') => {
            Value::String(string.replace('\0', &REPLACEMENT.to_string()))
        }
        Value::Array(items) => Value::Array(items.into_iter().map(json).collect()),
        Value::Object(fields) => Value::Object(
            fields
                .into_iter()
                .map(|(key, field)| (text(&key).into_owned(), json(field)))
                .collect(),
        ),
        other => other,
    }
}

#[cfg(test)]
mod tests;
