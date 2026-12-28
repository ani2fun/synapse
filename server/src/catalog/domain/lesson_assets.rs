//! Lesson-local images (ADR-RS013) and recordings (ADR-RS016): what an `_assets/…` reference in a
//! lesson is, and which files under `_assets/` the server publishes. One rule, read by both the
//! route that serves the files and the lint that checks a lesson's references, so the two cannot
//! disagree.

/// The file types published from `_assets/` outside `_simulators/`.
pub const IMAGE_EXTENSIONS: [&str; 6] = ["svg", "png", "webp", "jpg", "jpeg", "gif"];

/// A recording, and the word timings that let a transcript follow it. The timings are named in
/// full, so no other `.json` an author keeps in `_assets/` is ever published.
pub const RECORDING_SUFFIXES: [&str; 2] = [".mp3", ".timings.json"];

/// No empty, `_`-led or `.`-led segment — which also rules out `..`.
fn is_visible(file: &str) -> bool {
    file.split('/')
        .all(|segment| !segment.is_empty() && !segment.starts_with(['_', '.']))
}

/// `file` (relative to an `_assets/` folder) is a published image: an image extension, outside
/// every hidden folder.
#[must_use]
pub fn is_public_image(file: &str) -> bool {
    let extension = file
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_ascii_lowercase());
    is_visible(file) && extension.is_some_and(|extension| IMAGE_EXTENSIONS.contains(&extension.as_str()))
}

/// `file` (relative to an `_assets/` folder) is a published recording or its word timings, outside
/// every hidden folder.
#[must_use]
pub fn is_public_recording(file: &str) -> bool {
    is_visible(file) && RECORDING_SUFFIXES.iter().any(|suffix| file.ends_with(suffix))
}

/// The lines of `content` outside fenced code, which holds examples rather than references.
fn prose_lines(content: &str) -> Vec<&str> {
    let mut lines = Vec::new();
    let mut fence: Option<&str> = None;
    for line in content.lines() {
        let trimmed = line.trim_start();
        let marker = ["```", "~~~"].into_iter().find(|m| trimmed.starts_with(m));
        match (fence, marker) {
            (None, Some(m)) => fence = Some(m),
            (Some(open), Some(m)) if open == m => fence = None,
            (Some(_), _) => {}
            (None, None) => lines.push(line),
        }
    }
    lines
}

/// Every markdown image in `content` whose src is lesson-local (`_assets/…` or `./_assets/…`),
/// as the part after `_assets/`.
#[must_use]
pub fn local_image_refs(content: &str) -> Vec<String> {
    let mut refs = Vec::new();
    for line in prose_lines(content) {
        let mut rest = line;
        while let Some(start) = rest.find("![") {
            rest = &rest[start + 2..];
            let Some(open) = rest.find("](") else { break };
            let after = &rest[open + 2..];
            let Some(close) = after.find(')') else { break };
            let target = after[..close].split_whitespace().next().unwrap_or("");
            let target = target.trim_start_matches('<').trim_end_matches('>');
            let target = target.strip_prefix("./").unwrap_or(target);
            if let Some(file) = target.strip_prefix("_assets/") {
                refs.push(file.to_owned());
            }
            rest = &after[close..];
        }
    }
    refs
}

/// Every lesson-local recording in `content`, as the part after `_assets/`: the `src` of an
/// `<audio>` tag and the `data-timings` of the transcript around it.
#[must_use]
pub fn local_recording_refs(content: &str) -> Vec<String> {
    let mut refs = Vec::new();
    for line in prose_lines(content) {
        for (tag, attribute) in [("<audio", " src=\""), ("<div", " data-timings=\"")] {
            for element in line.split(tag).skip(1) {
                let element = element.split('>').next().unwrap_or("");
                let Some((_, value)) = element.split_once(attribute) else {
                    continue;
                };
                let target = value.split('"').next().unwrap_or("");
                let target = target.strip_prefix("./").unwrap_or(target);
                if let Some(file) = target.strip_prefix("_assets/") {
                    refs.push(file.to_owned());
                }
            }
        }
    }
    refs
}

#[cfg(test)]
mod tests;
