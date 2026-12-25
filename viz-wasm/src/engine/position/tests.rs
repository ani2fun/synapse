//! The two lenses' step numbers, matched.

#![allow(clippy::unwrap_used)]

use super::*;
use crate::engine::graph::{VizGraph, VizStep};

/// One graph per case, each step made from the trace step given.
fn cases(steps: &[&[usize]]) -> VizCases {
    VizCases {
        cases: steps
            .iter()
            .map(|case| VizGraph {
                steps: case
                    .iter()
                    .map(|&trace_step| VizStep {
                        trace_step,
                        ..VizStep::default()
                    })
                    .collect(),
                ..VizGraph::default()
            })
            .collect(),
    }
}

const fn at(case: usize, index: usize) -> Place {
    Place { case, index }
}

#[test]
fn a_trace_step_belongs_to_the_last_structure_step_made_by_then() {
    let c = cases(&[&[2, 3, 7]]);
    assert_eq!(place_of(&c, 3), at(0, 1));
    assert_eq!(place_of(&c, 6), at(0, 1), "5 and 6 were left out of this lens");
    assert_eq!(place_of(&c, 7), at(0, 2));
    assert_eq!(place_of(&c, 40), at(0, 2));
}

#[test]
fn a_moment_before_the_structure_existed_is_its_first_step() {
    assert_eq!(place_of(&cases(&[&[2, 3]]), 0), at(0, 0));
}

#[test]
fn the_cases_are_one_story_in_order() {
    let c = cases(&[&[1, 4], &[9, 12]]);
    assert_eq!(place_of(&c, 8), at(0, 1), "the gap belongs to the case before it");
    assert_eq!(place_of(&c, 9), at(1, 0));
    assert_eq!(trace_step_of(&c, at(1, 0), 20), 9);
}

#[test]
fn going_across_and_back_lands_on_the_step_left() {
    let c = cases(&[&[1, 4, 6], &[9, 12]]);
    for place in [at(0, 0), at(0, 1), at(0, 2), at(1, 0), at(1, 1)] {
        assert_eq!(place_of(&c, trace_step_of(&c, place, 20)), place);
    }
}

#[test]
fn the_end_of_one_lens_is_the_end_of_the_other() {
    let c = cases(&[&[1, 4], &[9, 12]]);
    assert!(is_last(&c, at(1, 1)));
    assert!(!is_last(&c, at(0, 1)), "a case still follows this one");
    assert_eq!(trace_step_of(&c, at(1, 1), 20), 19);
}

#[test]
fn a_step_has_reached_everything_before_the_next_one() {
    let c = cases(&[&[1, 4], &[9, 12]]);
    assert_eq!(reached(&c, at(0, 0), 20), 3);
    assert_eq!(reached(&c, at(0, 1), 20), 8);
    assert_eq!(reached(&c, at(1, 1), 20), 19);
}

#[test]
fn nothing_to_stand_on_is_the_start_rather_than_a_panic() {
    assert_eq!(place_of(&cases(&[]), 5), at(0, 0));
    assert_eq!(reached(&cases(&[]), at(0, 0), 0), 0);
    assert_eq!(trace_step_of(&cases(&[]), at(3, 3), 0), 0);
}
