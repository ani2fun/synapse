//! What only shows up when sources meet: grafting a satellite into a grouping, merging categories
//! declared in one repo with books that arrive from another, and resolving the collisions that a
//! content migration creates on purpose.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

// The builders live inside `tests` so both suites reach them: `order` is a CHILD of this
// module, and a child sees its ancestors' private items.
mod fixtures;
mod order;

use self::fixtures::*;
use super::*;
use crate::catalog::domain::content_tree::{BookMeta, CategoryMeta};
use crate::catalog::domain::resolver;

// ─────────────────────────────────────────────────────────────────────────────
// MERGE OF ONE IS THE IDENTITY
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn one_collection_source_passes_through_untouched() {
    let tree = vec![
        dir(
            "01-learn",
            vec![book_dir("02-dsa", meta("dsa", None), vec![file("01-a.md")])],
        ),
        book_dir("03-solo", meta("solo", None), vec![file("01-b.md")]),
    ];
    let source = collection("main", tree.clone());

    let merged = assemble(&[source], &[]).unwrap();
    let direct = walker::walk(&tree).unwrap();

    assert_eq!(merged.catalog, direct.catalog);
    assert_eq!(merged.lesson_files, direct.lesson_files);
    assert!(merged.warnings.is_empty());
}

// ─────────────────────────────────────────────────────────────────────────────
// THE SATELLITE GRAFT
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn a_book_source_grafts_into_the_grouping_the_placement_names() {
    let spine = collection(
        "main",
        vec![category_dir(
            "06-programming-languages",
            CategoryMeta {
                title: Some("Programming Languages".to_owned()),
                icon: Some("💻".to_owned()),
                order: Some(6),
                ..CategoryMeta::default()
            },
            vec![book_dir(
                "02-python",
                meta("python", Some(6)),
                vec![file("01-a.md")],
            )],
        )],
    );
    let java = book_source(
        "java",
        meta("java", Some(7)),
        vec![dir("01-first-steps", vec![file("01-what-java-is.md")])],
    );

    let walk = assemble(&[spine, java], &[at(&["programming-languages"], "java", None)]).unwrap();

    // The URL is what matters: the satellite must land at the SAME path it had in the monorepo.
    let java_book = book(&walk, "java");
    assert_eq!(java_book.category_path, vec!["programming-languages".to_owned()]);
    assert_eq!(resolver::book_prefix(java_book), "programming-languages/java");
    assert_eq!(
        walk.lesson_files["java"]["first-steps/what-java-is"].path,
        "01-first-steps/01-what-java-is.md"
    );
    assert!(walk.warnings.is_empty());
}

#[test]
fn a_grafted_book_reads_from_its_own_source() {
    let spine = collection(
        "main",
        vec![book_dir("01-dsa", meta("dsa", None), vec![file("01-a.md")])],
    );
    let java = book_source("java", meta("java", None), vec![file("01-a.md")]);

    let walk = assemble(&[spine, java], &[]).unwrap();

    assert_eq!(walk.lesson_files["dsa"]["a"].source_id, "main");
    assert_eq!(walk.lesson_files["java"]["a"].source_id, "java");
}

#[test]
fn a_grouping_no_source_declares_is_synthesized_and_sorts_last() {
    let spine = collection(
        "main",
        vec![book_dir("01-dsa", meta("dsa", Some(1)), vec![file("01-a.md")])],
    );
    let sql = book_source("sql", meta("sql", None), vec![file("01-a.md")]);

    let walk = assemble(&[spine, sql], &[at(&["databases"], "sql", None)]).unwrap();

    let CatalogEntry::Category(category) = walk
        .catalog
        .entries
        .iter()
        .find(|e| e.slug() == "databases")
        .expect("synthesized category")
    else {
        panic!("expected a category");
    };
    assert_eq!(category.title, "Databases");
    assert_eq!(category.icon, None);
    assert_eq!(category.order, None);
    assert_eq!(book(&walk, "sql").category_path, vec!["databases".to_owned()]);
}

/// The end state of a migration: every book in a grouping has moved to its own repository, so the
/// spine holds the grouping's `category.json` and nothing else. That file is the only statement of
/// the title, icon and order anywhere — losing it silently demotes a real category to a synthesized
/// one, which sorts last and has no icon.
#[test]
fn a_declaration_outlives_the_books_that_left_the_source() {
    let spine = collection(
        "main",
        vec![
            book_dir("01-features", meta("features", Some(1)), vec![file("01-a.md")]),
            category_dir(
                "programming-languages",
                CategoryMeta {
                    title: Some("Programming Languages".to_owned()),
                    icon: Some("💻".to_owned()),
                    order: Some(6),
                    ..CategoryMeta::default()
                },
                vec![],
            ),
            book_dir("09-scratch", meta("scratch", Some(9)), vec![file("01-a.md")]),
        ],
    );
    let java = book_source("java", meta("java", Some(7)), vec![file("01-a.md")]);

    let walk = assemble(&[spine, java], &[at(&["programming-languages"], "java", None)]).unwrap();

    let CatalogEntry::Category(category) = walk
        .catalog
        .entries
        .iter()
        .find(|e| e.slug() == "programming-languages")
        .expect("the declared category survives having no books of its own")
    else {
        panic!("expected a category");
    };
    assert_eq!(
        category.icon.as_deref(),
        Some("💻"),
        "the declaration is not lost"
    );
    assert_eq!(category.order, Some(6));
    // Order 6 puts it between the two books — a synthesized category would have sorted last.
    let slugs: Vec<&str> = walk.catalog.entries.iter().map(CatalogEntry::slug).collect();
    assert_eq!(slugs, vec!["features", "programming-languages", "scratch"]);
}

/// Two sources nesting the same grouping are agreeing, not disputing — only two `category.json`
/// files are a redeclaration. (The positive case is pinned above; false positives get ignored.)
#[test]
fn nesting_the_same_grouping_is_not_a_redeclaration() {
    let spine = collection(
        "main",
        vec![category_dir(
            "programming-languages",
            CategoryMeta {
                title: Some("Programming Languages".to_owned()),
                icon: Some("💻".to_owned()),
                order: Some(6),
                ..CategoryMeta::default()
            },
            vec![book_dir(
                "02-python",
                meta("python", Some(6)),
                vec![file("01-a.md")],
            )],
        )],
    );
    // No category.json of its own — it just happens to nest the same grouping.
    let staged = collection(
        "local-only",
        vec![dir(
            "programming-languages",
            vec![book_dir("01-sql", meta("sql", Some(1)), vec![file("01-a.md")])],
        )],
    );

    let walk = assemble(&[spine, staged], &[] as &[Placement]).unwrap();

    assert!(walk.warnings.is_empty(), "{:?}", walk.warnings);
    assert_eq!(
        book(&walk, "sql").category_path,
        vec!["programming-languages".to_owned()]
    );
    let CatalogEntry::Category(category) = &walk.catalog.entries[0] else {
        panic!("expected a category");
    };
    assert_eq!(
        category.icon.as_deref(),
        Some("💻"),
        "the spine still furnishes it"
    );
}

/// …but a declaration nobody ever fills is still not a shelf.
#[test]
fn a_declared_category_no_source_fills_is_pruned() {
    let spine = collection(
        "main",
        vec![
            book_dir("01-features", meta("features", Some(1)), vec![file("01-a.md")]),
            category_dir("empty-shelf", CategoryMeta::default(), vec![]),
        ],
    );
    let walk = assemble(&[spine], &[] as &[Placement]).unwrap();
    let slugs: Vec<&str> = walk.catalog.entries.iter().map(CatalogEntry::slug).collect();
    assert_eq!(slugs, vec!["features"]);
}

#[test]
fn a_placement_order_overrides_the_books_own() {
    let java = book_source("java", meta("java", Some(7)), vec![file("01-a.md")]);
    let walk = assemble(&[java], &[at(&[], "java", Some(2))]).unwrap();
    assert_eq!(book(&walk, "java").order, Some(2));
}

#[test]
fn a_book_source_without_a_slug_falls_back_to_the_source_id_and_says_so() {
    let guide = book_source("java-guide", BookMeta::default(), vec![file("01-a.md")]);
    let walk = assemble(&[guide], &[]).unwrap();

    assert_eq!(book_slugs(&walk), vec!["java-guide"]);
    assert!(walk.warnings.contains(&CatalogWarning::BookSourceWithoutSlug {
        source_id: "java-guide".to_owned(),
    }));
}

// ─────────────────────────────────────────────────────────────────────────────
// COLLISIONS — the migration window
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn the_first_source_keeps_a_contested_book_slug_and_its_own_files() {
    // The migration window: `java` still in the monorepo AND registered as a satellite.
    let spine = collection(
        "main",
        vec![book_dir("03-java", meta("java", None), vec![file("01-a.md")])],
    );
    let satellite = book_source("java", meta("java", None), vec![file("09-different.md")]);

    let walk = assemble(&[spine, satellite], &[]).unwrap();

    assert_eq!(book_slugs(&walk), vec!["java"]);
    // The kept book must keep the KEPT source's paths — overwriting the file map is the subtle
    // form of this bug, where the catalog entry survives but the bodies come from the loser.
    assert_eq!(walk.lesson_files["java"]["a"].source_id, "main");
    assert_eq!(walk.lesson_files["java"]["a"].path, "03-java/01-a.md");
    assert!(!walk.lesson_files["java"].contains_key("different"));
    assert!(walk.warnings.contains(&CatalogWarning::DuplicateBookSlug {
        slug: "java".to_owned(),
        kept_source: "main".to_owned(),
        skipped_source: "java".to_owned(),
    }));
}

#[test]
fn every_book_names_the_source_that_serves_it() {
    // Audiences are registered per SOURCE and asked for per BOOK, so the merge's decision about
    // which source won a slug must be readable — including for the contested slug, where the
    // answer is the first source and not the one that arrived later.
    let spine = collection(
        "main",
        vec![book_dir("03-java", meta("java", None), vec![file("01-a.md")])],
    );
    let satellite = book_source("java", meta("java", None), vec![file("09-different.md")]);
    let private = book_source(
        "insight-earned",
        meta("dsa-guide-insight", None),
        vec![file("01-a.md")],
    );

    let walk = assemble(&[spine, satellite, private], &[]).unwrap();

    assert_eq!(walk.book_sources["java"], "main");
    assert_eq!(walk.book_sources["dsa-guide-insight"], "insight-earned");
    assert_eq!(walk.book_sources.len(), 2, "a skipped copy is not a book");
}

#[test]
fn a_grouping_left_empty_by_a_skipped_book_does_not_survive_as_a_bare_heading() {
    let spine = collection(
        "main",
        vec![book_dir("01-dsa", meta("dsa", None), vec![file("01-a.md")])],
    );
    let clash = book_source("dupe", meta("dsa", None), vec![file("01-a.md")]);

    let walk = assemble(&[spine, clash], &[at(&["orphaned"], "dupe", None)]).unwrap();

    assert!(walk.catalog.entries.iter().all(|e| e.slug() != "orphaned"));
}

#[test]
fn the_first_category_declaration_wins_whole_node() {
    let declare = |id: &str, title: &str, icon: &str| {
        collection(
            id,
            vec![category_dir(
                "01-languages",
                CategoryMeta {
                    title: Some(title.to_owned()),
                    icon: Some(icon.to_owned()),
                    order: Some(1),
                    ..CategoryMeta::default()
                },
                vec![book_dir(
                    &format!("01-{id}"),
                    meta(id, None),
                    vec![file("01-a.md")],
                )],
            )],
        )
    };

    let walk = assemble(
        &[
            declare("main", "Languages", "💻"),
            declare("other", "Langs", "🐍"),
        ],
        &[],
    )
    .unwrap();

    let CatalogEntry::Category(category) = &walk.catalog.entries[0] else {
        panic!("expected a category");
    };
    assert_eq!(category.title, "Languages");
    assert_eq!(category.icon.as_deref(), Some("💻"));
    assert!(walk.warnings.contains(&CatalogWarning::CategoryRedeclared {
        slug: "languages".to_owned(),
        kept_source: "main".to_owned(),
        ignored_source: "other".to_owned(),
    }));
}

#[test]
fn a_synthesized_category_is_upgraded_by_a_later_real_declaration() {
    // Order-free migration: the satellite lands before the spine declares its grouping.
    let satellite = book_source("java", meta("java", None), vec![file("01-a.md")]);
    let spine = collection(
        "main",
        vec![category_dir(
            "06-programming-languages",
            CategoryMeta {
                title: Some("Programming Languages".to_owned()),
                icon: Some("💻".to_owned()),
                order: Some(6),
                ..CategoryMeta::default()
            },
            vec![book_dir("02-python", meta("python", None), vec![file("01-a.md")])],
        )],
    );

    let walk = assemble(
        &[satellite, spine],
        &[at(&["programming-languages"], "java", None)],
    )
    .unwrap();

    let CatalogEntry::Category(category) = &walk.catalog.entries[0] else {
        panic!("expected a category");
    };
    assert_eq!(category.title, "Programming Languages");
    assert_eq!(category.icon.as_deref(), Some("💻"));
    assert_eq!(category.order, Some(6));
    assert_eq!(category.entries.len(), 2);
}

// ─────────────────────────────────────────────────────────────────────────────
// A BROKEN SOURCE
// ─────────────────────────────────────────────────────────────────────────────

/// Two lessons that both slug to `intro` — an authoring bug the walk refuses.
fn clashing_lessons() -> Vec<crate::catalog::domain::content_tree::ContentEntry> {
    vec![file("01-intro.md"), file("02-intro.md")]
}

#[test]
fn a_satellite_whose_walk_fails_is_left_out_and_named() {
    let spine = collection(
        "main",
        vec![book_dir("01-dsa", meta("dsa", None), vec![file("01-a.md")])],
    );
    let broken = book_source("broken", meta("broken", None), clashing_lessons());

    let walk = assemble(&[spine, broken], &[at(&[], "broken", None)]).unwrap();

    assert!(walk.lesson_files.contains_key("dsa"), "the spine still serves");
    assert!(!walk.lesson_files.contains_key("broken"));
    let [CatalogWarning::SourceSkipped { source_id, error }] = &walk.warnings[..] else {
        panic!("expected one SourceSkipped, got {:?}", walk.warnings);
    };
    assert_eq!(source_id, "broken");
    assert!(error.contains("intro"), "{error}");
}

#[test]
fn the_primary_whose_walk_fails_is_still_an_error() {
    let spine = collection(
        "main",
        vec![book_dir("01-dsa", meta("dsa", None), clashing_lessons())],
    );
    let satellite = book_source("java", meta("java", None), vec![file("01-a.md")]);

    let result = assemble(&[spine, satellite], &[at(&[], "java", None)]);

    assert!(
        matches!(result, Err(SynapseContentError::DuplicateLessonSlug { .. })),
        "{result:?}"
    );
}

#[test]
fn what_the_adapter_could_not_read_is_named_and_the_rest_of_the_source_served() {
    use crate::catalog::domain::content_tree::Unreadable;

    let mut satellite = book_source("java", meta("java", None), vec![file("01-a.md")]);
    satellite.unreadable.push(Unreadable {
        path: "02-b.md".to_owned(),
        reason: "stream did not contain valid UTF-8".to_owned(),
    });

    let walk = assemble(&[collection("main", vec![]), satellite], &[at(&[], "java", None)]).unwrap();

    assert_eq!(walk.lesson_files["java"].len(), 1);
    assert_eq!(
        walk.warnings,
        vec![CatalogWarning::Unreadable {
            source_id: "java".to_owned(),
            path: "02-b.md".to_owned(),
            reason: "stream did not contain valid UTF-8".to_owned(),
        }]
    );
}
