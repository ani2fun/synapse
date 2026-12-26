//! Stage-level behaviors — the 16 goldens carry the end-to-end
//! load; these pin the individual stage rules the goldens can't isolate.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::BTreeMap;

use viz_wasm::engine::adapt::cleanup;
use viz_wasm::engine::adapt::diff;
use viz_wasm::engine::adapt::flow;
use viz_wasm::engine::adapt::projection::{ProjectedNode, ProjectedStep};
use viz_wasm::engine::adapt::rooting;
use viz_wasm::engine::adapt::segmentation;
use viz_wasm::engine::adapt::snapshot::HeapSnapshot;
use viz_wasm::engine::adapt::{self, VizError};
use viz_wasm::engine::graph::{NodeId, VizNode};
use viz_wasm::engine::trace::{
    ArrKind, HeapFrame, HeapObject, HeapScalar, HeapStep, HeapTrace, HeapValue, Lang, TraceEvent,
};

// ── tiny builders ─────────────────────────────────────────────────────────────

fn int(v: i64) -> HeapValue {
    HeapValue::Scalar(HeapScalar::I(v))
}

fn sref(id: &str) -> HeapValue {
    HeapValue::Ref(id.to_owned())
}

fn node_obj(val: i64, next: Option<&str>) -> HeapObject {
    let mut fields = vec![("val".to_owned(), int(val))];
    if let Some(n) = next {
        fields.push(("next".to_owned(), sref(n)));
    }
    HeapObject::Instance {
        cls: "Node".to_owned(),
        fields,
    }
}

fn step(line: i32, locals: Vec<(&str, HeapValue)>, heap: Vec<(&str, HeapObject)>) -> HeapStep {
    HeapStep {
        line,
        event: TraceEvent::Line,
        frames: vec![HeapFrame {
            fn_name: "solve".to_owned(),
            locals: locals.into_iter().map(|(n, v)| (n.to_owned(), v)).collect(),
            comprehension: Vec::new(),
        }],
        heap: heap.into_iter().map(|(id, o)| (id.to_owned(), o)).collect(),
        ..HeapStep::default()
    }
}

fn trace(steps: Vec<HeapStep>) -> HeapTrace {
    HeapTrace {
        steps,
        ..HeapTrace::default()
    }
}

fn pstep(line: i32, ids: &[(&str, &str)]) -> ProjectedStep {
    ProjectedStep {
        line,
        event: TraceEvent::Line,
        nodes: ids
            .iter()
            .map(|(id, label)| ProjectedNode {
                node: VizNode {
                    id: NodeId::new(*id),
                    label: (*label).to_owned(),
                    kind: "node".to_owned(),
                    ..VizNode::default()
                },
                owner: (*id).to_owned(),
            })
            .collect(),
        edges: Vec::new(),
        cursor: Vec::new(),
        ..ProjectedStep::default()
    }
}

// ── cleanup ───────────────────────────────────────────────────────────────────

#[test]
fn cleanup_synthesises_a_hinted_string_as_char_cells_and_rebinds_the_local() {
    let t = trace(vec![step(
        1,
        vec![("s", HeapValue::Scalar(HeapScalar::S("ab".to_owned())))],
        vec![],
    )]);
    let cleaned = cleanup::clean(&t, Some("s"));
    let s0 = &cleaned.steps[0];
    let arr = s0.heap.get("__syn_str_s").unwrap();
    match arr {
        HeapObject::Arr { kind, items, .. } => {
            assert_eq!(*kind, ArrKind::Lst);
            assert_eq!(items.len(), 2);
        }
        _ => panic!("expected an Arr"),
    }
    assert_eq!(s0.frames[0].locals[0].1, sref("__syn_str_s"));
}

#[test]
fn cleanup_drops_helper_frames_python_and_java() {
    let mut t = trace(vec![step(1, vec![], vec![]), step(2, vec![], vec![])]);
    t.steps[0].frames[0].fn_name = "__init__".to_owned();
    t.steps[1].frames[0].fn_name = "buildTree".to_owned();
    assert!(cleanup::clean(&t, None).steps.is_empty());
    // `total` must NOT be caught by the `to` prefix (the uppercase gate).
    let mut ok = trace(vec![step(1, vec![], vec![])]);
    ok.steps[0].frames[0].fn_name = "total".to_owned();
    assert_eq!(cleanup::clean(&ok, None).steps.len(), 1);
}

// ── snapshot ──────────────────────────────────────────────────────────────────

#[test]
fn reachability_is_preorder_and_memoized() {
    let heap: BTreeMap<String, HeapObject> = [
        ("a".to_owned(), node_obj(1, Some("b"))),
        ("b".to_owned(), node_obj(2, Some("c"))),
        ("c".to_owned(), node_obj(3, None)),
    ]
    .into();
    let snap = HeapSnapshot::new(&heap);
    assert_eq!(snap.reachable_from("a"), vec!["a", "b", "c"]);
    assert_eq!(snap.reachable_from("a"), vec!["a", "b", "c"]); // memo hit
}

#[test]
fn a_clrs_nil_sentinel_is_detected_and_a_normal_node_is_not() {
    let sentinel = HeapObject::Instance {
        cls: "Node".to_owned(),
        fields: vec![
            ("val".to_owned(), HeapValue::Scalar(HeapScalar::Null)),
            ("left".to_owned(), sref("nil")),
            ("right".to_owned(), sref("nil")),
        ],
    };
    let heap: BTreeMap<String, HeapObject> =
        [("nil".to_owned(), sentinel), ("n".to_owned(), node_obj(1, None))].into();
    let snap = HeapSnapshot::new(&heap);
    assert!(snap.is_null_sentinel("nil"));
    assert!(!snap.is_null_sentinel("n"));
}

// ── rooting ───────────────────────────────────────────────────────────────────

#[test]
fn rooting_prefers_the_hinted_local_then_attr_then_auto_detect() {
    let s = step(
        1,
        vec![("head", sref("h"))],
        vec![("h", node_obj(1, None)), ("x", node_obj(2, None))],
    );
    assert_eq!(
        rooting::resolve_root_id(std::slice::from_ref(&s), Some("head"), "list"),
        Some("h".to_owned())
    );
    // attr fallback: no local named `root`, but an instance carries the field.
    let s2 = step(
        1,
        vec![],
        vec![
            (
                "tree",
                HeapObject::Instance {
                    cls: "Tree".to_owned(),
                    fields: vec![("root".to_owned(), sref("r"))],
                },
            ),
            ("r", node_obj(5, None)),
        ],
    );
    assert_eq!(
        rooting::resolve_root_id(&[s2], Some("root"), "tree"),
        Some("r".to_owned())
    );
    // auto-detect: the unreferenced object with the biggest reachable set wins.
    let s3 = step(
        1,
        vec![],
        vec![
            ("a", node_obj(1, Some("b"))),
            ("b", node_obj(2, None)),
            ("z", node_obj(9, None)),
        ],
    );
    assert_eq!(rooting::resolve_root_id(&[s3], None, ""), Some("a".to_owned()));
}

#[test]
fn auto_detect_never_roots_a_structure_at_a_class() {
    // The reader's class reaches every method it has, which on a small heap makes it the biggest
    // unreferenced thing there — and the structure drawn would be a class.
    let s = step(
        1,
        vec![("head", sref("a"))],
        vec![
            ("a", node_obj(1, None)),
            (
                "cls",
                HeapObject::Class {
                    name: "Solution".to_owned(),
                    members: vec![("m1".to_owned(), sref("f1")), ("m2".to_owned(), sref("f2"))],
                },
            ),
            (
                "f1",
                HeapObject::Function {
                    signature: "m1(self)".to_owned(),
                },
            ),
            (
                "f2",
                HeapObject::Function {
                    signature: "m2(self)".to_owned(),
                },
            ),
        ],
    );
    assert_eq!(rooting::resolve_root_id(&[s], None, "list"), Some("a".to_owned()));
}

#[test]
fn a_named_root_that_is_not_there_resolves_to_nothing_rather_than_something_else() {
    // The reader asked for `arr`. This program has no `arr` — it has a linked list under `head`.
    // Auto-detect would happily return `h`, and the canvas would draw that list under the name
    // they typed, which is the one wrong answer they have no way to notice.
    let s = step(
        1,
        vec![("head", sref("h"))],
        vec![("h", node_obj(1, Some("i"))), ("i", node_obj(2, None))],
    );
    assert_eq!(
        rooting::resolve_root_id(std::slice::from_ref(&s), Some("arr"), "array"),
        None
    );
    // A blank name is nobody naming anything, so it still auto-detects.
    assert_eq!(
        rooting::resolve_root_id(std::slice::from_ref(&s), Some("  "), "array"),
        Some("h".to_owned())
    );
    // And the objection says WHICH name failed, so the fix is the field they typed it in.
    assert_eq!(
        adapt::adapt(&trace(vec![s]), "x", "array", Some("arr"), None, "t").unwrap_err(),
        VizError::RootNotFound("arr".to_owned())
    );
}

#[test]
fn a_dotted_hint_follows_fields() {
    let s = step(
        1,
        vec![("self", sref("obj"))],
        vec![
            (
                "obj",
                HeapObject::Instance {
                    cls: "List".to_owned(),
                    fields: vec![("head".to_owned(), sref("h"))],
                },
            ),
            ("h", node_obj(1, None)),
        ],
    );
    assert_eq!(
        rooting::resolve_root_id(&[s], Some("self.head"), "list"),
        Some("h".to_owned())
    );
}

fn class_obj(name: &str, members: Vec<(&str, HeapValue)>) -> HeapObject {
    HeapObject::Class {
        name: name.to_owned(),
        members: members.into_iter().map(|(n, v)| (n.to_owned(), v)).collect(),
    }
}

fn instance(cls: &str, fields: Vec<(&str, HeapValue)>) -> HeapObject {
    HeapObject::Instance {
        cls: cls.to_owned(),
        fields: fields.into_iter().map(|(n, v)| (n.to_owned(), v)).collect(),
    }
}

fn list_of(items: Vec<HeapValue>) -> HeapObject {
    HeapObject::Arr {
        kind: ArrKind::Lst,
        cls: String::new(),
        items,
    }
}

/// `a = Dog("Rex")`, with whatever `Dog` and `a` hold under `tricks`.
fn dog_step(own: Vec<(&str, HeapValue)>, shared: HeapValue, rest: Vec<(&str, HeapObject)>) -> HeapStep {
    let mut heap = vec![
        ("dog", class_obj("Dog", vec![("tricks", shared)])),
        ("rex", instance("Dog", own)),
    ];
    heap.extend(rest);
    step(1, vec![("Dog", sref("dog")), ("a", sref("rex"))], heap)
}

#[test]
fn an_attribute_the_instance_lacks_is_read_off_its_class() {
    let s = dog_step(
        vec![("name", int(1))],
        sref("shared"),
        vec![("shared", list_of(vec![int(7)]))],
    );
    // Through the instance and through the class it is ONE list, which is what the reader is
    // being shown.
    for hint in ["a.tricks", "Dog.tricks"] {
        assert_eq!(
            rooting::resolve_root_id(std::slice::from_ref(&s), Some(hint), "array"),
            Some("shared".to_owned()),
            "{hint}"
        );
        assert_eq!(
            rooting::root_id_in_step(&s, hint),
            Some("shared".to_owned()),
            "{hint}"
        );
    }
    let cases = adapt::adapt(&trace(vec![s]), "x", "array", Some("a.tricks"), None, "t").unwrap();
    assert_eq!(cases.cases[0].steps[0].nodes[0].label, "7");
}

#[test]
fn an_instances_own_field_hides_its_classs_even_when_it_holds_nothing() {
    let lists = || vec![("shared", list_of(vec![int(7)])), ("own", list_of(vec![int(8)]))];
    let own = dog_step(vec![("tricks", sref("own"))], sref("shared"), lists());
    assert_eq!(rooting::root_id_in_step(&own, "a.tricks"), Some("own".to_owned()));
    // `a.tricks = None` is an answer: the class's list is not what `a.tricks` reads any more.
    let none = dog_step(
        vec![("tricks", HeapValue::Scalar(HeapScalar::Null))],
        sref("shared"),
        lists(),
    );
    assert_eq!(rooting::root_id_in_step(&none, "a.tricks"), None);
}

#[test]
fn a_descriptor_on_the_class_is_never_the_root() {
    // `__slots__` and `@property` leave an object on the class that PRODUCES the attribute, so
    // drawing it would put Python's machinery under the name the reader typed.
    for kind in ["member_descriptor", "property"] {
        let s = dog_step(vec![], sref("d"), vec![("d", instance(kind, vec![]))]);
        assert_eq!(rooting::root_id_in_step(&s, "a.tricks"), None, "{kind}");
    }
    let cached = instance("cached_property", vec![("attrname", int(1))]);
    let s = dog_step(vec![], sref("d"), vec![("d", cached)]);
    assert_eq!(rooting::root_id_in_step(&s, "a.tricks"), None);
    // One the reader wrote is told apart by its `__get__`; any other instance is plain data.
    for (method, expected) in [("__get__", None), ("speak", Some("d".to_owned()))] {
        let s = dog_step(
            vec![],
            sref("d"),
            vec![
                ("d", instance("Trick", vec![("val", int(1))])),
                ("trick", class_obj("Trick", vec![(method, sref("f"))])),
            ],
        );
        assert_eq!(rooting::root_id_in_step(&s, "a.tricks"), expected, "{method}");
    }
}

// ── segmentation ──────────────────────────────────────────────────────────────

#[test]
fn a_rebind_to_a_disconnected_structure_starts_a_new_case() {
    let case1 = step(1, vec![("head", sref("a"))], vec![("a", node_obj(1, None))]);
    let case2 = step(2, vec![("head", sref("z"))], vec![("z", node_obj(9, None))]);
    let cleaned = cleanup::clean(&trace(vec![case1, case2]), Some("head"));
    let segments = segmentation::segment(&cleaned, Some("head"), None);
    assert_eq!(segments.len(), 2);
}

#[test]
fn a_rebind_that_stays_connected_does_not_split() {
    // Recursive descent: head rebinds to the child, which the old root still reaches.
    let s1 = step(
        1,
        vec![("head", sref("a"))],
        vec![("a", node_obj(1, Some("b"))), ("b", node_obj(2, None))],
    );
    let s2 = step(
        2,
        vec![("head", sref("b"))],
        vec![("a", node_obj(1, Some("b"))), ("b", node_obj(2, None))],
    );
    let cleaned = cleanup::clean(&trace(vec![s1, s2]), Some("head"));
    assert_eq!(segmentation::segment(&cleaned, Some("head"), None).len(), 1);
}

// ── flow ──────────────────────────────────────────────────────────────────────

#[test]
fn drop_empty_ends_keeps_exactly_the_last_leading_blank() {
    let steps = vec![
        pstep(1, &[]),
        pstep(2, &[]),
        pstep(3, &[("a", "1")]),
        pstep(4, &[]),
    ];
    let out = flow::drop_empty_ends(steps);
    assert_eq!(out.iter().map(|s| s.line).collect::<Vec<_>>(), vec![2, 3]);
}

#[test]
fn carry_forward_fills_interior_blanks_keeping_their_own_line() {
    let steps = vec![pstep(1, &[("a", "1")]), pstep(2, &[]), pstep(3, &[("a", "2")])];
    let out = flow::carry_forward(steps);
    assert_eq!(out[1].line, 2);
    assert_eq!(out[1].nodes.len(), 1, "inherited the previous graph");
}

#[test]
fn coalesce_drops_exact_consecutive_duplicates() {
    let steps = vec![
        pstep(1, &[("a", "1")]),
        pstep(1, &[("a", "1")]),
        pstep(2, &[("a", "1")]),
    ];
    assert_eq!(flow::coalesce(steps).len(), 2);
}

// ── diff ──────────────────────────────────────────────────────────────────────

#[test]
fn diff_cues_highlight_changed_and_removed_reemitted_once() {
    let steps = vec![
        pstep(1, &[("a", "1"), ("b", "2")]),
        pstep(2, &[("a", "9"), ("c", "3")]), // a changed, b removed, c new
        pstep(3, &[("a", "9"), ("c", "3")]),
    ];
    let out = diff::diff(&steps).unwrap();
    assert!(out[0].highlight.is_empty(), "step 1 carries no cues");
    assert_eq!(out[1].highlight, vec![NodeId::new("c")]);
    assert_eq!(out[1].changed, vec![NodeId::new("a")]);
    assert_eq!(out[1].removed, vec![NodeId::new("b")]);
    assert_eq!(out[1].nodes.len(), 3, "the removed node is re-emitted this step");
    assert!(out[2].removed.is_empty(), "…and fades exactly once");
    assert_eq!(out[2].nodes.len(), 2);
}

#[test]
fn a_duplicate_node_id_is_a_loud_error() {
    let steps = vec![pstep(1, &[("a", "1"), ("a", "2")])];
    assert_eq!(
        diff::diff(&steps).unwrap_err(),
        VizError::DuplicateNodeId("a".to_owned())
    );
}

// ── the orchestrator's error surface ─────────────────────────────────────────

#[test]
fn empty_and_builder_only_traces_fail_typed() {
    assert_eq!(
        adapt::adapt(&trace(vec![]), "", "list", None, None, "").unwrap_err(),
        VizError::EmptyTrace
    );
    let mut t = trace(vec![step(1, vec![], vec![])]);
    t.steps[0].frames[0].fn_name = "__init__".to_owned();
    assert_eq!(
        adapt::adapt(&t, "", "list", None, None, "").unwrap_err(),
        VizError::OnlyBuilderFrames
    );
}

#[test]
fn the_callstack_route_projects_frames_as_a_growing_stack() {
    let mut s1 = step(1, vec![("n", int(3))], vec![]);
    s1.frames[0].fn_name = "fib".to_owned();
    let mut s2 = step(2, vec![("n", int(2))], vec![]);
    s2.frames = vec![
        HeapFrame {
            fn_name: "fib".to_owned(),
            locals: vec![("n".to_owned(), int(2))],
            comprehension: Vec::new(),
        },
        HeapFrame {
            fn_name: "fib".to_owned(),
            locals: vec![("n".to_owned(), int(3))],
            comprehension: Vec::new(),
        },
    ];
    let cases = adapt::adapt(&trace(vec![s1, s2]), "", "callstack", None, None, "t").unwrap();
    let steps = &cases.cases[0].steps;
    assert_eq!(steps[0].nodes.len(), 1);
    assert_eq!(steps[1].nodes.len(), 2, "the stack grew");
    assert_eq!(steps[0].nodes[0].label, "fib(3)");
    // Active frame on top: slot 1 is the innermost fib(2).
    let top = steps[1].nodes.iter().find(|n| n.slot == Some(1)).unwrap();
    assert_eq!(top.label, "fib(2)");
}

#[test]
fn narration_reads_initial_then_cursor_moves() {
    let arr = HeapObject::Arr {
        kind: ArrKind::Lst,
        cls: String::new(),
        items: vec![int(7), int(8)],
    };
    let s1 = step(
        1,
        vec![("arr", sref("A")), ("i", int(0))],
        vec![("A", arr.clone())],
    );
    let s2 = step(2, vec![("arr", sref("A")), ("i", int(1))], vec![("A", arr)]);
    let cases = adapt::adapt(&trace(vec![s1, s2]), "x\ny", "array", Some("arr"), None, "t").unwrap();
    let steps = &cases.cases[0].steps;
    // Step 0 already carries a cursor, so narration reports ITS placement (moved-vs-empty
    // prev beats "initial structure" in the precedence — goldens confirm).
    assert_eq!(steps[0].annotation.title, "i moves to 7");
    assert_eq!(steps[1].annotation.title, "i moves to 8");
    assert!(!steps[1].cursor[0].color.is_empty(), "cursors are coloured last");

    // Without cursors, step 0 falls through to "initial structure".
    let bare1 = step(1, vec![("head", sref("a"))], vec![("a", node_obj(1, None))]);
    let bare = adapt::adapt(&trace(vec![bare1]), "x", "list", Some("head"), None, "t").unwrap();
    // `head` IS a ref cursor onto the node — so drop the local instead:
    let noc1 = step(1, vec![], vec![("a", node_obj(1, None))]);
    let noc = adapt::adapt(&trace(vec![noc1]), "x", "list", None, None, "t").unwrap();
    assert_eq!(noc.cases[0].steps[0].annotation.title, "initial structure");
    drop(bare);
}

// ── statics, language and trace position ─────────────────────────────────────

fn with_statics(step: HeapStep, statics: &[(&str, HeapValue)]) -> HeapStep {
    HeapStep {
        statics: statics
            .iter()
            .map(|(n, v)| ((*n).to_owned(), v.clone()))
            .collect(),
        ..step
    }
}

#[test]
fn a_static_field_can_be_named_as_the_root_by_field_or_in_full() {
    let s = with_statics(
        step(
            1,
            vec![("other", sref("b"))],
            vec![("a", node_obj(1, None)), ("b", node_obj(2, None))],
        ),
        &[("Main.head", sref("a"))],
    );
    let steps = std::slice::from_ref(&s);
    for hint in ["head", "Main.head"] {
        assert_eq!(
            rooting::resolve_root_id(steps, Some(hint), "list"),
            Some("a".to_owned()),
            "{hint}"
        );
        assert_eq!(rooting::root_id_in_step(&s, hint), Some("a".to_owned()), "{hint}");
    }
    assert_eq!(rooting::resolve_root_id(steps, Some("Main.tail"), "list"), None);
}

#[test]
fn a_local_hides_a_static_of_the_same_name() {
    let s = with_statics(
        step(
            1,
            vec![("head", sref("b"))],
            vec![("a", node_obj(1, None)), ("b", node_obj(2, None))],
        ),
        &[("Main.head", sref("a"))],
    );
    assert_eq!(rooting::root_id_in_step(&s, "head"), Some("b".to_owned()));
}

#[test]
fn every_step_says_where_in_the_trace_it_is() {
    // Step 1 is a constructor's, dropped by cleanup, and step 3 repeats step 2.
    let holding = |line: i32, v: i64| step(line, vec![("head", sref("a"))], vec![("a", node_obj(v, None))]);
    let mut constructor = holding(9, 1);
    constructor.frames[0].fn_name = "<init>".to_owned();
    let steps = vec![
        holding(1, 1),
        constructor,
        holding(2, 1),
        holding(2, 1),
        holding(3, 5),
    ];
    let cases = adapt::adapt(&trace(steps), "", "list", Some("head"), None, "t").unwrap();
    let at: Vec<usize> = cases.cases[0].steps.iter().map(|s| s.trace_step).collect();
    assert_eq!(at, [0, 2, 4]);
}

#[test]
fn the_frames_panel_speaks_the_traces_language() {
    let run = |lang: Lang| {
        let s = step(
            1,
            vec![
                ("head", sref("a")),
                ("done", HeapValue::Scalar(HeapScalar::B(true))),
                ("next", HeapValue::Scalar(HeapScalar::Null)),
            ],
            vec![("a", node_obj(1, None))],
        );
        let t = HeapTrace {
            lang,
            ..trace(vec![s])
        };
        let cases = adapt::adapt(&t, "", "list", Some("head"), None, "t").unwrap();
        let locals = &cases.cases[0].steps[0].frames[0].locals;
        locals[1..]
            .iter()
            .map(|l| format!("{} {}", l.type_name, l.value))
            .collect::<Vec<_>>()
    };
    assert_eq!(run(Lang::Java), ["boolean true", "null null"]);
    assert_eq!(run(Lang::Python), ["bool True", "None None"]);
}
