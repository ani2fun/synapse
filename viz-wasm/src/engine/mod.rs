//! The viz engine — pure, IO-free, DOM-free. The spine: the render contract (`graph`), the
//! one authored vocabulary (`vocabulary`), the structure→renderer dispatch (`render_family`),
//! the role-colour palette (`markers`), and the one playback state machine (`playback`).
//! The adapt pipeline (`adapt`) and the geometry families (`geometry`) turn a raw trace into
//! that render contract, and `d2` turns one step of it back out as a declarative figure.
//! `memory` is the OTHER lens on the same trace — frames and objects rather than one projected
//! structure — and answers to nothing here, because it needs no vocabulary and no root. `position`
//! says which step of one lens is which step of the other, and `words` how each language spells
//! what both of them show.

pub mod adapt;
pub mod d2;
pub mod decoder;
pub mod geometry;
pub mod graph;
pub mod markers;
pub mod memory;
pub mod playback;
pub mod position;
pub mod render_family;
pub mod shapes;
pub mod trace;
pub mod vocabulary;
pub mod words;
