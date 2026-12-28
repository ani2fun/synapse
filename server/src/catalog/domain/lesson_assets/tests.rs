//! Which `_assets/` files are published, and which image and recording references a lesson makes.

use super::*;

#[test]
fn an_image_beside_the_lesson_or_in_a_plain_subfolder_is_public() {
    for file in [
        "shot.png",
        "keycloak/login.PNG",
        "c4.svg",
        "a.webp",
        "b.jpg",
        "c.jpeg",
        "d.gif",
    ] {
        assert!(is_public_image(file), "{file}");
    }
}

#[test]
fn hidden_folders_sources_and_traversal_are_not_public() {
    for file in [
        "_drafts/a.png",
        ".cache/a.png",
        "../a.png",
        "a//b.png",
        ".png",
        "c4.d2",
        "notes.md",
    ] {
        assert!(!is_public_image(file), "{file}");
    }
}

#[test]
fn local_refs_are_read_from_prose_but_not_from_code() {
    let md = "![a](_assets/a.png) and ![b](./_assets/s/b.svg \"title\")\n\
              ![c](/media/java/c.png) ![d](https://x/_assets/d.png)\n\
              ```md\n![e](_assets/e.png)\n```\n";
    assert_eq!(local_image_refs(md), ["a.png", "s/b.svg"]);
}

#[test]
fn a_recording_and_its_timings_are_public_but_no_other_json_is() {
    for file in ["dialogue-1.mp3", "dialogue-1.timings.json", "slow/dialogue-1.mp3"] {
        assert!(is_public_recording(file), "{file}");
    }
    for file in [
        "notes.json",
        "timings.json",
        "_drafts/a.mp3",
        ".cache/a.timings.json",
        "../a.mp3",
        "a.wav",
    ] {
        assert!(!is_public_recording(file), "{file}");
    }
}

#[test]
fn recording_refs_are_read_from_audio_tags_and_transcripts_but_not_from_code() {
    let md = "<div class=\"audio-transcript\" data-timings=\"_assets/d.timings.json\">\n\n\
              <audio controls src=\"./_assets/d.mp3\"></audio>\n\
              <audio controls src=\"/media/b/e.mp3\"></audio> <img src=\"_assets/f.mp3\">\n\
              ```html\n<audio src=\"_assets/g.mp3\"></audio>\n```\n";
    assert_eq!(local_recording_refs(md), ["d.timings.json", "d.mp3"]);
}
