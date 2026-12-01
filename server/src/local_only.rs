//! The dev-only mount of `local-only-content/` (ADR-RS002), kept beside `main.rs` because only
//! the binary's boot calls it.

use synapse_server::catalog::application::Audience;
use synapse_server::catalog::domain::merge::Placement;
use synapse_server::catalog::infrastructure::SourceRoot;
use synapse_server::config::AppConfig;

/// `local-only-content/` mounted as its own source, so its books render at the paths they will
/// have when published rather than under the name of the directory that hides them. AFTER the
/// primary, so the spine wins any contested slug and owns every category declaration.
///
/// The source is PRIVATE, read by `SYNAPSE_LOCAL_ONLY_READERS` alone. It is study material that is
/// never served, so even a dev server must not show it to an anonymous visitor; the reader list
/// gives it the same gate, lock and private group a private satellite gets.
///
/// A cargo feature rather than an env var, deliberately: an env var would make ADR-RS002's
/// guarantee a deployment-config promise, which is the weakening that ADR was written to avoid.
/// The production binary does not contain this function's body, so no misconfiguration reaches
/// the material. `dev-tools/dev` is the only thing that enables it, and `check-conventions.sh`
/// asserts the image build does not.
#[cfg(feature = "render-local-only")]
pub(crate) fn mount(
    content_root: &str,
    cfg: &AppConfig,
    roots: &mut Vec<SourceRoot>,
    placements: &mut Vec<Placement>,
    audiences: &mut std::collections::BTreeMap<String, Audience>,
) {
    let root = std::path::Path::new(content_root).join("local-only-content");
    if !root.is_dir() {
        return;
    }
    let readers = cfg.local_only_reader_set();
    tracing::warn!(
        root = %root.display(),
        readers = readers.len(),
        "render-local-only: mounting local-only-content as a PRIVATE source — this build must never be deployed"
    );
    roots.push(SourceRoot::new(LOCAL_ONLY_SOURCE_ID, &root));
    placements.push(Placement {
        source_id: LOCAL_ONLY_SOURCE_ID.to_owned(),
        grouping: Vec::new(),
        order: None,
    });
    audiences.insert(LOCAL_ONLY_SOURCE_ID.to_owned(), Audience::Private { readers });
}

#[cfg(feature = "render-local-only")]
const LOCAL_ONLY_SOURCE_ID: &str = "local-only";

#[cfg(not(feature = "render-local-only"))]
pub(crate) fn mount(
    _content_root: &str,
    _cfg: &AppConfig,
    _roots: &mut Vec<SourceRoot>,
    _placements: &mut Vec<Placement>,
    _audiences: &mut std::collections::BTreeMap<String, Audience>,
) {
}
