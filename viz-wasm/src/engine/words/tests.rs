//! Each language's own spelling of the same value.

#![allow(clippy::unwrap_used)]

use super::*;

#[test]
fn each_language_spells_null_and_booleans_its_own_way() {
    let spelled = |lang: Lang| {
        [HeapScalar::Null, HeapScalar::B(true), HeapScalar::B(false)].map(|scalar| lang.value(&scalar))
    };
    assert_eq!(spelled(Lang::Python), ["None", "True", "False"]);
    assert_eq!(spelled(Lang::Java), ["null", "true", "false"]);
}

#[test]
fn text_is_quoted_a_char_differently_from_a_string_and_a_word_not_at_all() {
    let java = |scalar: HeapScalar| Lang::Java.value(&scalar);
    assert_eq!(java(HeapScalar::S("7".to_owned())), "\"7\"");
    assert_eq!(java(HeapScalar::C('7')), "'7'");
    assert_eq!(java(HeapScalar::W("GREEN".to_owned())), "GREEN");
}

#[test]
fn a_line_break_is_written_rather_than_drawn() {
    assert_eq!(Lang::Java.value(&HeapScalar::C('\n')), "'\\n'");
    assert_eq!(
        Lang::Python.value(&HeapScalar::S("a\tb\n".to_owned())),
        "\"a\\tb\\n\""
    );
}

#[test]
fn a_whole_float_keeps_its_point() {
    assert_eq!(Lang::Java.value(&HeapScalar::D(3.0)), "3.0");
    assert_eq!(Lang::Java.value(&HeapScalar::D(2.5)), "2.5");
}

#[test]
fn types_carry_the_languages_own_names() {
    let types = |lang: Lang| {
        [
            HeapScalar::D(1.5),
            HeapScalar::B(true),
            HeapScalar::S(String::new()),
            HeapScalar::Null,
        ]
        .map(|scalar| lang.type_of(&scalar))
    };
    assert_eq!(types(Lang::Python), ["float", "bool", "str", "None"]);
    assert_eq!(types(Lang::Java), ["double", "boolean", "String", "null"]);
}

#[test]
fn a_word_is_typed_only_where_the_word_says_so() {
    let word = |text: &str| HeapScalar::W(text.to_owned());
    assert_eq!(Lang::Python.type_of(&word("inf")), "float");
    assert_eq!(Lang::Python.type_of(&word("1180591620717411303424")), "int");
    assert_eq!(Lang::Java.type_of(&word("NaN")), "double");
    assert_eq!(
        Lang::Java.type_of(&word("GREEN")),
        "",
        "an enum's class is not in the trace"
    );
}
