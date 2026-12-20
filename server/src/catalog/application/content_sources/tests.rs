//! Registration validation. One theme: reject at the door what the catalog cannot serve — the
//! grouping in particular, because nothing downstream slug-checks it before it reaches the sitemap.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use crate::catalog::domain::content_tree::PRIMARY_SOURCE_ID;

use super::*;

fn draft(repo: &str, grouping: &str) -> Result<ContentSourceDraft, RegistryError> {
    ContentSourceDraft::register(repo, None, Some(grouping), None, None, None)
}

#[test]
fn the_id_comes_from_the_repository_name() {
    assert_eq!(ContentSourceDraft::derive_id("ani2fun/java-guide"), "java-guide");
    assert_eq!(ContentSourceDraft::derive_id("ani2fun/DSA_Guide"), "dsa_guide");
}

#[test]
fn a_well_formed_registration_yields_its_id() {
    let ok = draft("ani2fun/java-guide", "programming-languages").unwrap();
    assert_eq!(ok.id(), "java-guide");
}

#[test]
fn the_top_level_is_an_empty_grouping() {
    assert!(grouping_from_str("").is_empty());
    assert!(grouping_from_str("  /  ").is_empty());
    assert_eq!(grouping_from_str("a/b"), vec!["a".to_owned(), "b".to_owned()]);
}

#[test]
fn a_grouping_segment_that_is_not_slug_like_is_refused() {
    // Unchecked, this reaches <loc> in the sitemap by way of the book's category path.
    let error = draft("ani2fun/x-guide", "not a slug").unwrap_err();
    assert!(matches!(error, RegistryError::Invalid(_)), "{error:?}");
}

#[test]
fn a_repo_that_is_not_owner_slash_name_is_refused() {
    for repo in ["java-guide", "ani2fun/", "/java-guide", "a/b/c"] {
        assert!(draft(repo, "").is_err(), "expected '{repo}' to be refused");
    }
}

/// Silence is not an error. The route used to compute this default for itself, which left the
/// meaning of an omitted branch stated in the handler, in the schema, and nowhere in between.
#[test]
fn a_blank_or_absent_branch_means_the_default() {
    for branch in [None, Some(""), Some("   ")] {
        let d = ContentSourceDraft::register("ani2fun/java-guide", branch, None, None, None, None).unwrap();
        assert_eq!(d.branch(), DEFAULT_BRANCH, "branch: {branch:?}");
    }
    let named =
        ContentSourceDraft::register("ani2fun/java-guide", Some(" next "), None, None, None, None).unwrap();
    assert_eq!(named.branch(), "next", "a real branch is trimmed, not defaulted");
}

#[test]
fn an_absent_enabled_registers_the_source_enabled() {
    let d = ContentSourceDraft::register("ani2fun/java-guide", None, None, None, None, None).unwrap();
    assert!(d.enabled(), "registering a repository means wanting it served");
    let off =
        ContentSourceDraft::register("ani2fun/java-guide", None, None, None, Some(false), None).unwrap();
    assert!(!off.enabled());
}

#[test]
fn a_records_placement_is_what_the_merge_grafts_by() {
    let record = ContentSourceRecord {
        id: "java-guide".to_owned(),
        repo: "ani2fun/java-guide".to_owned(),
        branch: "main".to_owned(),
        grouping: vec!["programming-languages".to_owned()],
        order: Some(7),
        enabled: true,
        audience: Audience::Public,
        last_sha: None,
        last_synced_at: None,
        last_error: None,
    };
    let placement = record.placement();
    assert_eq!(placement.source_id, "java-guide");
    assert_eq!(placement.grouping, vec!["programming-languages".to_owned()]);
    assert_eq!(placement.order, Some(7));
}

// ── audiences ─────────────────────────────────────────────────────────────────

fn name(raw: &str) -> Username {
    Username::parse(raw).unwrap()
}

#[test]
fn visibility_is_public_or_private_and_nothing_else() {
    assert_eq!(Audience::parse("", BTreeSet::new()).unwrap(), Audience::Public);
    assert_eq!(
        Audience::parse("public", BTreeSet::new()).unwrap(),
        Audience::Public
    );
    assert!(
        Audience::parse(" private ", BTreeSet::new())
            .unwrap()
            .is_private()
    );
    assert!(matches!(
        Audience::parse("secret", BTreeSet::new()),
        Err(RegistryError::Invalid(_))
    ));
    let draft =
        ContentSourceDraft::register("ani2fun/insight-earned", None, None, None, None, Some("private"))
            .unwrap();
    assert_eq!(draft.visibility(), "private");
    assert!(matches!(
        ContentSourceDraft::register("ani2fun/insight-earned", None, None, None, None, Some("hidden")),
        Err(RegistryError::Invalid(_))
    ));
}

#[test]
fn a_public_source_admits_everyone_and_a_private_one_only_its_readers() {
    let private = Audience::Private {
        readers: BTreeSet::from([name("Ada")]),
    };
    assert!(Audience::Public.admits(&Viewer::Anonymous));
    assert!(Audience::Public.admits(&Viewer::User(name("nobody"))));
    assert!(!private.admits(&Viewer::Anonymous));
    assert!(!private.admits(&Viewer::User(name("bob"))));
    // Granted as "Ada", arriving as "ada": one canonical spelling, or the grant silently misses.
    assert!(private.admits(&Viewer::User(name("ada"))));
    // A private source with no readers yet is private to nobody — the freshly registered state.
    assert!(
        !Audience::Private {
            readers: BTreeSet::new()
        }
        .admits(&Viewer::User(name("ada")))
    );
}

#[test]
fn a_publish_never_displaces_a_pinned_audience() {
    let pinned = BTreeMap::from([(
        "local-private".to_owned(),
        Audience::Private {
            readers: BTreeSet::from([name("tester")]),
        },
    )]);
    let audiences = Audiences::pinned(pinned);
    assert!(
        audiences.of("local-private").is_private(),
        "pinned on construction"
    );
    assert_eq!(
        audiences.of(PRIMARY_SOURCE_ID),
        Audience::Public,
        "the primary checkout needs no entry"
    );

    audiences.publish(BTreeMap::from([
        ("local-private".to_owned(), Audience::Public),
        (
            "insight-earned".to_owned(),
            Audience::Private {
                readers: BTreeSet::new(),
            },
        ),
    ]));
    assert!(
        audiences.of("local-private").is_private(),
        "a registered row cannot overwrite a pinned one"
    );
    assert!(audiences.of("insight-earned").is_private());

    // A later publish that drops a registered source drops its audience with it.
    audiences.publish(BTreeMap::new());
    assert!(audiences.of("local-private").is_private());
}

#[test]
fn a_source_without_an_audience_is_served_to_nobody() {
    let audiences = Audiences::default();
    let reader = Viewer::User(name("ada"));
    assert!(
        !audiences.of("just-mounted").admits(&reader),
        "mounted before its audience arrived"
    );

    audiences.publish(BTreeMap::from([("guide".to_owned(), Audience::Public)]));
    assert!(audiences.of("guide").admits(&reader));
    audiences.publish(BTreeMap::new());
    assert!(
        !audiences.of("guide").admits(&reader),
        "its registration went away while it is still mounted"
    );
}
