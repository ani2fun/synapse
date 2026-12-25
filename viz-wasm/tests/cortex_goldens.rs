//! The CORTEX PARITY gate: the 16 goldens are a reference pipeline's finished output, pinned
//! byte-exact; the paired inputs are hand-built traces stored as JSON. Each fixture adapts
//! through the REAL Rust pipeline and must match its golden after normalisation —
//! `normalize` erases exactly the deliberate-delta fields it lists; ANY other difference fails.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use serde::Deserialize;
use viz_wasm::engine::adapt;
use viz_wasm::engine::graph::{VizCases, VizGraph, VizStep};
use viz_wasm::engine::trace::HeapTrace;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    name: String,
    title: String,
    source: String,
    root_hint: Option<String>,
    layout_hint: String,
    trace: HeapTrace,
}

fn fixtures() -> Vec<Fixture> {
    serde_json::from_str(include_str!("fixtures/cortex-fixture-inputs.json")).unwrap()
}

fn golden(name: &str) -> VizCases {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/cortex-goldens");
    let json = std::fs::read_to_string(dir.join(format!("{name}.json"))).unwrap();
    serde_json::from_str(&json).unwrap()
}

/// The FIVE deliberate deltas, erased on BOTH sides before compare:
/// `structureType` (chrome inference deleted) · `cardCursor` (the arrow-layer feature is
/// cut) · `unchanged` (this pipeline additionally diffs edges) · frame locals' `value` AND
/// `changed` (the list preview here is widened from 3 elements to 12, which also lets
/// `changed` see mutations past index 2 that a narrower preview would mask; the goldens
/// keep the narrower preview's values, and the new behavior is pinned by its own test below) ·
/// `traceStep` (the goldens carry no trace position; `every_step_says_where_in_the_trace_it_is`
/// pins it).
fn normalize(cases: &VizCases) -> VizCases {
    VizCases {
        cases: cases
            .cases
            .iter()
            .map(|g| VizGraph {
                steps: g
                    .steps
                    .iter()
                    .map(|s| VizStep {
                        structure_type: None,
                        card_cursor: Vec::new(),
                        unchanged: false,
                        trace_step: 0,
                        frames: s
                            .frames
                            .iter()
                            .map(|f| viz_wasm::engine::graph::VizFrame {
                                locals: f
                                    .locals
                                    .iter()
                                    .map(|l| viz_wasm::engine::graph::VizLocal {
                                        value: String::new(),
                                        changed: false,
                                        ..l.clone()
                                    })
                                    .collect(),
                                ..f.clone()
                            })
                            .collect(),
                        ..s.clone()
                    })
                    .collect(),
                ..g.clone()
            })
            .collect(),
    }
}

/// The widened preview, pinned: a fixture whose trace holds a long list must render more
/// than three elements in the frame local — up to 12 before the `…`.
#[test]
fn frame_local_lists_preview_twelve_elements() {
    let fixture = fixtures()
        .into_iter()
        .find(|f| f.name == "bitset")
        .expect("the bitset fixture (an 8-element list local)");
    let cases = adapt::adapt(
        &fixture.trace,
        &fixture.source,
        &fixture.layout_hint,
        fixture.root_hint.as_deref(),
        None,
        &fixture.title,
    )
    .unwrap();
    let value = &cases.cases[0].steps[0].frames[0].locals[0].value;
    assert_eq!(
        value, "[0, 0, 0, 0, 0, 0, 0, 0]",
        "all eight elements shown — no premature ellipsis"
    );
    // The knock-on effect of the wider preview: bits[4] mutates at step 2, past a 3-element
    // window — the local must now report `changed`.
    let local = &cases.cases[0].steps[2].frames[0].locals[0];
    assert!(local.changed, "a mutation past index 2 marks the local changed");
}

fn canonical(cases: &VizCases) -> String {
    serde_json::to_string(&normalize(cases)).unwrap()
}

#[test]
fn all_sixteen_goldens_match() {
    let fixtures = fixtures();
    assert_eq!(fixtures.len(), 16, "the full cortex fixture set");
    let mut failures = Vec::new();
    for f in &fixtures {
        let actual = adapt::adapt(
            &f.trace,
            &f.source,
            &f.layout_hint,
            f.root_hint.as_deref(),
            None,
            &f.title,
        )
        .unwrap_or_else(|e| panic!("{}: adapt failed: {e}", f.name));
        let want = golden(&f.name);
        if canonical(&actual) != canonical(&want) {
            failures.push(describe_mismatch(&f.name, &actual, &want));
        }
    }
    assert!(failures.is_empty(), "\n{}", failures.join("\n"));
}

fn describe_mismatch(name: &str, actual: &VizCases, want: &VizCases) -> String {
    let a = normalize(actual);
    let w = normalize(want);
    if a.cases.len() != w.cases.len() {
        return format!("{name}: case count {} != {}", a.cases.len(), w.cases.len());
    }
    for (ci, (ac, wc)) in a.cases.iter().zip(&w.cases).enumerate() {
        if ac.steps.len() != wc.steps.len() {
            return format!(
                "{name}: case {ci} step count {} != {}",
                ac.steps.len(),
                wc.steps.len()
            );
        }
        for (si, (as_, ws)) in ac.steps.iter().zip(&wc.steps).enumerate() {
            if as_ != ws {
                let field = if as_.nodes != ws.nodes {
                    "nodes"
                } else if as_.edges != ws.edges {
                    "edges"
                } else if as_.cursor != ws.cursor {
                    "cursor"
                } else if as_.annotation != ws.annotation {
                    "annotation"
                } else if as_.frames != ws.frames {
                    "frames"
                } else if as_.highlight != ws.highlight
                    || as_.changed != ws.changed
                    || as_.removed != ws.removed
                {
                    "diff cues"
                } else {
                    "line/other"
                };
                return format!(
                    "{name}: case {ci} step {si} differs on {field}\n  actual: {}\n  want:   {}",
                    serde_json::to_string(as_).unwrap(),
                    serde_json::to_string(ws).unwrap()
                );
            }
        }
        if (ac.layout_hint.as_str(), ac.title.as_str(), ac.truncated)
            != (wc.layout_hint.as_str(), wc.title.as_str(), wc.truncated)
        {
            return format!("{name}: case {ci} graph attrs differ");
        }
    }
    format!("{name}: differs (unlocated)")
}
