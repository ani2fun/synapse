//! The adapter orchestrator: trace → `VizCases`.
//! The ONLY place that knows the stage order — each stage is a pure function in its own
//! module; the named intermediate types make most misorderings uncompilable, staged and
//! typed rather than one nested expression. `callstack` is a separate route (no heap root to
//! hunt): cleanup → callstack projection → coalesce → diff → finish — deliberately NO
//! trim/carry-forward.

pub mod callstack;
pub mod cards;
pub mod cleanup;
pub mod cursors;
pub mod diff;
pub mod error;
pub mod flow;
pub mod narration;
pub mod projection;
pub mod rooting;
pub mod segmentation;
pub mod snapshot;
pub mod vocab;

pub use error::VizError;

use crate::engine::graph::{VizCases, VizGraph};
use crate::engine::trace::{HeapTrace, Lang};

/// Adapt a raw heap trace to the render contract. `layout_hint` is the authored `viz=`
/// structure token (or a legacy layout-kind name); `root_hint` names the root variable;
/// `viz_case` caps the detected case count; `title`/`source` decorate the output. A
/// deliberate quirk: any surviving segment wins; the error surfaces only if EVERY segment
/// failed — and then it's the FIRST error.
pub fn adapt(
    trace: &HeapTrace,
    source: &str,
    layout_hint: &str,
    root_hint: Option<&str>,
    viz_case: Option<u32>,
    title: &str,
) -> Result<VizCases, VizError> {
    if trace.steps.is_empty() {
        return Err(VizError::EmptyTrace);
    }
    let cleaned = cleanup::clean(trace, root_hint);
    if cleaned.steps.is_empty() {
        return Err(VizError::OnlyBuilderFrames);
    }
    if layout_hint == "callstack" {
        return adapt_callstack(&cleaned, source, title).map(|g| VizCases { cases: vec![g] });
    }
    let segments = segmentation::segment(&cleaned, root_hint, viz_case);
    let results: Vec<Result<VizGraph, VizError>> = segments
        .into_iter()
        .map(|seg| {
            let hints = Hints {
                root: root_hint,
                layout: layout_hint,
                lang: cleaned.lang,
            };
            adapt_segment(seg, source, hints, cleaned.truncated, title)
        })
        .collect();
    let graphs: Vec<VizGraph> = results.iter().filter_map(|r| r.as_ref().ok().cloned()).collect();
    if graphs.is_empty() {
        Err(results
            .into_iter()
            .find_map(Result::err)
            .unwrap_or(VizError::EmptyTrace))
    } else {
        Ok(VizCases { cases: graphs })
    }
}

/// What the author and the trace say about a run, whichever case of it is being drawn.
#[derive(Clone, Copy)]
struct Hints<'a> {
    root: Option<&'a str>,
    layout: &'a str,
    lang: Lang,
}

// ── one segment (one test case) → one VizGraph ──
fn adapt_segment(
    seg: segmentation::TraceSegment,
    source: &str,
    hints: Hints<'_>,
    truncated: bool,
    title: &str,
) -> Result<VizGraph, VizError> {
    let rooted = rooting::resolve(seg.steps, hints.root, hints.layout);
    if rooted.root_id.is_none() {
        // Two different failures wearing one message would send the reader to the wrong fix: one
        // is "you named nothing", the other is "you named something that is not there".
        return Err(match hints.root.map(str::trim).filter(|h| !h.is_empty()) {
            Some(name) => VizError::RootNotFound(name.to_owned()),
            None => VizError::NoRoot,
        });
    }
    let projected = projection::project(&rooted, hints.root, hints.layout, hints.lang);
    let flowed = flow::trim_and_fill(projected);
    let diffed = diff::diff(&flowed)?;
    let graph = narration::finish(&diffed, source, hints.layout, title, truncated);
    if graph.steps.iter().all(|s| s.nodes.is_empty()) {
        Err(VizError::RootNeverHeldStructure)
    } else {
        Ok(graph)
    }
}

// ── the call-stack route ──
fn adapt_callstack(cleaned: &cleanup::CleanedTrace, source: &str, title: &str) -> Result<VizGraph, VizError> {
    let projected = callstack::project(cleaned);
    let coalesced = flow::coalesce(projected);
    let diffed = diff::diff(&coalesced)?;
    let graph = narration::finish(&diffed, source, "callstack", title, cleaned.truncated);
    if graph.steps.iter().all(|s| s.nodes.is_empty()) {
        Err(VizError::NoCallFrames)
    } else {
        Ok(graph)
    }
}
