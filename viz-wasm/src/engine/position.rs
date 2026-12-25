//! Where a reader is standing, in both lenses' terms.
//!
//! The memory lens draws the raw trace, one step per recorded event. The structure lens draws
//! fewer: constructor steps are dropped, repeats merged, and what is left is split into cases. So
//! its step 5 of case 2 is some later moment of the trace, and without a way to say WHICH, every
//! surface that counts in trace steps — the output printed so far, the inputs read so far, the
//! other lens — would have to guess.
//!
//! Every structure step carries the trace step it was made from (`VizStep::trace_step`), rising
//! through the cases in order. A structure step therefore STANDS FOR the stretch of trace from
//! its own step up to the next one's.

use crate::engine::graph::VizCases;

/// A step of the structure lens.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Place {
    pub case: usize,
    pub index: usize,
}

/// The structure step that stands for trace step `at`: the last one made at or before it. A
/// moment earlier than the first step made — the setup before a structure exists — is that first
/// step.
#[must_use]
pub fn place_of(cases: &VizCases, at: usize) -> Place {
    let mut found = Place::default();
    for (case, graph) in cases.cases.iter().enumerate() {
        for (index, step) in graph.steps.iter().enumerate() {
            if step.trace_step > at {
                return found;
            }
            found = Place { case, index };
        }
    }
    found
}

/// The trace step to stand on when a reader at `place` turns to the memory lens.
///
/// The step it was made from, and not the last one it stands for: the steps in between are the
/// ones this lens left out, so landing past them would put the reader inside a constructor they
/// had not seen called. The END is the exception. A reader who finished the story in one lens has
/// finished it in the other, and a waiting program asks its question there.
#[must_use]
pub fn trace_step_of(cases: &VizCases, place: Place, trace_len: usize) -> usize {
    if is_last(cases, place) {
        return trace_len.saturating_sub(1);
    }
    step_at(cases, place).unwrap_or(0)
}

/// The last trace step `place` stands for — how far the program has got when this step is on
/// screen, which is what decides the output and the inputs shown beside it.
#[must_use]
pub fn reached(cases: &VizCases, place: Place, trace_len: usize) -> usize {
    let last = trace_len.saturating_sub(1);
    next(cases, place)
        .and_then(|after| step_at(cases, after))
        .map_or(last, |at| at.saturating_sub(1).min(last))
}

/// Whether nothing follows `place`, in its own case or in a later one.
#[must_use]
pub fn is_last(cases: &VizCases, place: Place) -> bool {
    next(cases, place).is_none()
}

fn step_at(cases: &VizCases, place: Place) -> Option<usize> {
    let graph = cases.cases.get(place.case)?;
    graph.steps.get(place.index).map(|step| step.trace_step)
}

fn next(cases: &VizCases, place: Place) -> Option<Place> {
    let steps = cases.cases.get(place.case)?.steps.len();
    if place.index + 1 < steps {
        return Some(Place {
            index: place.index + 1,
            ..place
        });
    }
    (place.case + 1..cases.cases.len())
        .find(|&case| !cases.cases[case].steps.is_empty())
        .map(|case| Place { case, index: 0 })
}

#[cfg(test)]
mod tests;
