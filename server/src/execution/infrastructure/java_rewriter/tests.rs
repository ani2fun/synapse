//! Tests for the Java entrypoint normaliser.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use super::*;

#[test]
fn solution_and_its_self_references_become_main() {
    let source = "public class Solution {\n  public static void main(String[] a) { new Solution().go(); Solution.help(); }\n}";
    let rewritten = effective_source(Language::Java, source);
    assert!(rewritten.contains("public class Main"));
    assert!(rewritten.contains("new Main().go()"));
    assert!(rewritten.contains("Main.help()"));
    assert!(!rewritten.contains("Solution"));
}

#[test]
fn an_authored_main_passes_through() {
    let source = "class Main { }\nclass Solution { }";
    assert_eq!(effective_source(Language::Java, source), source);
}

#[test]
fn word_boundaries_protect_lookalikes() {
    let source = "class Solution { SolutionHelper h; SolHelper s; }";
    let rewritten = effective_source(Language::Java, source);
    assert!(rewritten.contains("class Main"));
    assert!(
        rewritten.contains("SolutionHelper h"),
        "prefix lookalike untouched"
    );
    assert!(rewritten.contains("SolHelper s"));
}

#[test]
fn modifier_orderings_are_recognised() {
    for source in [
        "public final class Box { }",
        "public abstract class Box { }",
        "final class Box { }",
    ] {
        assert!(
            effective_source(Language::Java, source).contains("class Main"),
            "failed for: {source}"
        );
    }
}

#[test]
fn nested_and_indented_classes_are_not_entrypoints() {
    let source = "public class Outer {\n  class Inner { }\n}";
    let rewritten = effective_source(Language::Java, source);
    assert!(rewritten.contains("class Main"), "the top-level class renames");
    assert!(rewritten.contains("class Inner"), "the nested class is untouched");
}

#[test]
fn non_java_and_traced_java_pass_through() {
    let python = "class Solution: pass";
    assert_eq!(effective_source(Language::Python, python), python);
    let traced = format!("{JAVA_TRACER_SENTINEL}\nclass Solution {{ }}");
    assert_eq!(effective_source(Language::Java, &traced), traced);
}

#[test]
fn a_compact_source_file_keeps_its_helper_classes() {
    let source = "class Node { int v = 7; }\n\nvoid main() {\n  IO.println(new Node().v);\n}";
    assert_eq!(effective_source(Language::Java, source), source);
}

#[test]
fn a_compact_source_file_without_classes_passes_through() {
    let source = "static void main(String[] args) {\n  IO.println(\"hi\");\n}";
    assert_eq!(effective_source(Language::Java, source), source);
}

#[test]
fn a_main_inside_a_class_is_not_compact_however_it_is_indented() {
    let source = "class Solution {\npublic static void main(String[] a) { new Solution(); }\n}";
    let rewritten = effective_source(Language::Java, source);
    assert!(rewritten.contains("class Main"));
    assert!(rewritten.contains("new Main()"));
}

// ── literals and comments are not code ───────────────────────────────────────

#[test]
fn the_class_name_inside_a_string_or_a_comment_is_left_as_written() {
    let source = "// Solution: two pointers\nclass Solution {\n  /* Solution runs in O(n) */\n  String name = \"Solution\";\n  char c = 'S';\n  public static void main(String[] a) { System.out.println(new Solution().name); }\n}";
    let rewritten = effective_source(Language::Java, source);
    assert!(rewritten.contains("class Main {"));
    assert!(rewritten.contains("new Main().name"));
    assert!(rewritten.contains("// Solution: two pointers"));
    assert!(rewritten.contains("/* Solution runs in O(n) */"));
    assert!(rewritten.contains("String name = \"Solution\";"));
}

#[test]
fn a_text_block_and_an_escaped_quote_are_left_as_written() {
    let source = "class Solution {\n  String a = \"say \\\"Solution\\\"\";\n  String b = \"\"\"\n    Solution \\\"\"\" still\n    \"\"\";\n  Solution self;\n}";
    let rewritten = effective_source(Language::Java, source);
    assert!(rewritten.contains("String a = \"say \\\"Solution\\\"\";"));
    assert!(rewritten.contains("    Solution \\\"\"\" still\n"));
    assert!(rewritten.contains("  Main self;"));
}

#[test]
fn a_main_mentioned_in_a_comment_does_not_stop_the_rename() {
    let source = "// unlike class Main, this one is a Solution\nclass Solution { public static void main(String[] a) { } }";
    let rewritten = effective_source(Language::Java, source);
    assert!(rewritten.contains("class Main {"), "{rewritten}");
    assert!(rewritten.contains("// unlike class Main, this one is a Solution"));
}

#[test]
fn a_brace_inside_a_string_does_not_make_a_class_look_compact() {
    let source = "class Solution {\n  String close = \"}\";\n  public static void main(String[] a) { }\n}";
    let rewritten = effective_source(Language::Java, source);
    assert!(rewritten.contains("class Main {"), "{rewritten}");
}

#[test]
fn text_outside_ascii_in_a_comment_survives_whole() {
    let source = "// Lösung — erklärt\nclass Solution { }";
    let rewritten = effective_source(Language::Java, source);
    assert_eq!(rewritten, "// Lösung — erklärt\nclass Main { }");
}
