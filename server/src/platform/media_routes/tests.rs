//! The content type a recording needs: served as an octet-stream, some browsers refuse to play it.

use std::path::Path;

use super::content_type_of;

#[test]
fn a_recording_is_served_as_audio() {
    assert_eq!(
        content_type_of(Path::new("book/topic/dialogue-1.mp3")),
        "audio/mpeg"
    );
}
