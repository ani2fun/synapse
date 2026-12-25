//! The `viz=callstack` route: each non-helper frame
//! becomes a slot node in a growing stack (innermost frame on top), labelled
//! `fn(firstIntArg)`. No segmentation, no heap projection — the call stack IS the structure.

use crate::engine::adapt::cleanup::CleanedTrace;
use crate::engine::adapt::projection::{self, ProjectedNode, ProjectedStep};
use crate::engine::adapt::vocab;
use crate::engine::graph::{NodeId, VizNode};
use crate::engine::trace::{HeapFrame, HeapScalar, HeapStep, HeapValue, Lang};

#[must_use]
pub fn project(cleaned: &CleanedTrace) -> Vec<ProjectedStep> {
    cleaned
        .steps
        .iter()
        .map(|step| build_step(step, cleaned.lang))
        .collect()
}

fn build_step(step: &HeapStep, lang: Lang) -> ProjectedStep {
    let frames: Vec<&HeapFrame> = step
        .frames
        .iter()
        .filter(|f| !vocab::is_helper_frame(&f.fn_name))
        .collect();
    let depth = frames.len();
    let nodes: Vec<ProjectedNode> = frames
        .iter()
        .enumerate()
        .map(|(i, frame)| {
            // Outermost frame at the bottom (slot 0), active frame on top.
            let slot = depth - 1 - i;
            let id = format!("__syn_frame_{slot}");
            ProjectedNode {
                node: VizNode {
                    id: NodeId::new(&id),
                    label: frame_stack_label(frame),
                    kind: "frame".to_owned(),
                    slot: Some(i32::try_from(slot).unwrap_or(i32::MAX)),
                    ..VizNode::default()
                },
                owner: id,
            }
        })
        .collect();
    ProjectedStep {
        line: step.line,
        trace_step: step.at,
        event: step.event,
        nodes,
        edges: Vec::new(),
        cursor: Vec::new(),
        frames: projection::build_frames(step, lang),
        structure_type: Some("stack".to_owned()),
    }
}

fn frame_stack_label(frame: &HeapFrame) -> String {
    if frame.fn_name == "main" || frame.fn_name == "<module>" {
        frame.fn_name.clone()
    } else {
        frame
            .locals
            .iter()
            .find_map(|(_, v)| match v {
                HeapValue::Scalar(HeapScalar::I(i)) => Some(*i),
                _ => None,
            })
            .map_or_else(|| frame.fn_name.clone(), |v| format!("{}({v})", frame.fn_name))
    }
}
