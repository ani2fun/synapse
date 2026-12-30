//! Domain → wire mapping (file-private to the http layer).

use synapse_shared::api::ApiError;
use synapse_shared::catalog::{
    BookDto, BookEntryDto, BookRefDto, BookVersionDto, CatalogEntryDto, CategoryDto, ChapterDto, LessonDto,
    LessonFrontmatterDto, LessonPayloadDto, SynapseIndexDto,
};

use synapse_shared::search::{SearchHitDto, SnippetSegmentDto};

use crate::catalog::application::ContentError;
use crate::catalog::domain::catalog::{BookEntry, CatalogEntry, Lesson, SynapseContentCatalog};
use crate::catalog::domain::lesson::LessonContent;
use crate::catalog::domain::search::{DocKind, SearchHit};

/// `private` names the books this viewer was ADMITTED to; the catalog handed in has already lost
/// the ones they were not. The mark is for a lock in the rail, never a gate.
pub fn to_index(catalog: &SynapseContentCatalog, private: &[String]) -> SynapseIndexDto {
    SynapseIndexDto {
        entries: catalog
            .entries
            .iter()
            .map(|e| catalog_entry(e, private))
            .collect(),
    }
}

fn catalog_entry(entry: &CatalogEntry, private: &[String]) -> CatalogEntryDto {
    match entry {
        CatalogEntry::Category(c) => CatalogEntryDto::Category(CategoryDto {
            slug: c.slug.clone(),
            title: c.title.clone(),
            description: c.description.clone(),
            icon: c.icon.clone(),
            order: c.order,
            entries: c.entries.iter().map(|e| catalog_entry(e, private)).collect(),
        }),
        CatalogEntry::Book(b) => CatalogEntryDto::Book(BookDto {
            slug: b.slug.clone(),
            title: b.title.clone(),
            description: b.description.clone(),
            tags: b.tags.clone(),
            estimated_reading_minutes: b.estimated_reading_minutes,
            order: b.order,
            category_path: b.category_path.clone(),
            private: private.contains(&b.slug),
            entries: b.entries.iter().map(book_entry).collect(),
        }),
    }
}

fn book_entry(entry: &BookEntry) -> BookEntryDto {
    match entry {
        BookEntry::Chapter {
            slug,
            title,
            order,
            entries,
        } => BookEntryDto::Chapter(ChapterDto {
            slug: slug.clone(),
            title: title.clone(),
            order: *order,
            entries: entries.iter().map(book_entry).collect(),
        }),
        BookEntry::Lesson(lesson) => BookEntryDto::Lesson(lesson_dto(lesson)),
    }
}

fn lesson_dto(lesson: &Lesson) -> LessonDto {
    LessonDto {
        slug: lesson.slug.clone(),
        title: lesson.title.clone(),
        order: lesson.order,
        essential: lesson.essential,
        lesson_kind: lesson.kind.clone(),
    }
}

/// Prev/next leave here as FULL directory-mirror paths: `category…/book slug/in-book path`.
pub fn to_payload(content: &LessonContent) -> LessonPayloadDto {
    let full = |in_book: &str| {
        let mut segments = content.book.category_path.clone();
        segments.push(content.book.slug.clone());
        format!("{}/{}", segments.join("/"), in_book)
    };
    LessonPayloadDto {
        book: BookRefDto {
            slug: content.book.slug.clone(),
            title: content.book.title.clone(),
            category_path: content.book.category_path.clone(),
            narrated: content.book.narrated,
        },
        lesson: lesson_dto(&content.lesson),
        frontmatter: LessonFrontmatterDto {
            title: content.frontmatter.title.clone(),
            summary: content.frontmatter.summary.clone(),
            essential: content.frontmatter.essential,
            kind: content.frontmatter.kind.clone(),
            difficulty: content.frontmatter.difficulty.clone(),
            topics: content.frontmatter.topics.clone(),
        },
        raw: content.raw.clone(),
        prev: content.prev_path.as_deref().map(full),
        next: content.next_path.as_deref().map(full),
        editorial: content.editorial.clone(),
        tests: content.sample_tests.clone(),
        version: content.version.as_ref().map(|v| BookVersionDto {
            commit: v.commit.clone(),
            repo: v.repo.clone(),
        }),
    }
}

/// `NotFound`→404 · `Io`→500 · `IndexInvalid`→500 · `Forbidden`→401 anonymous / 403 named, always
/// the `ApiError` envelope. The two refusals differ in what the reader can DO about them: sign in,
/// or ask the admin — so the copy says which, and the page tier branches on the status.
pub fn to_error(error: &ContentError) -> (axum::http::StatusCode, ApiError) {
    use axum::http::StatusCode;
    match error {
        ContentError::Forbidden {
            book,
            anonymous: true,
        } => (
            StatusCode::UNAUTHORIZED,
            ApiError {
                error: "Sign in to read this book".to_owned(),
                detail: Some(format!("'{book}' is private")),
                hint: Some("This book is served to its reader list only".to_owned()),
            },
        ),
        ContentError::Forbidden {
            book,
            anonymous: false,
        } => (
            StatusCode::FORBIDDEN,
            ApiError {
                error: "This book is private".to_owned(),
                detail: Some(format!("you are not on the reader list for '{book}'")),
                hint: Some("An admin grants readers from /admin → Content repositories".to_owned()),
            },
        ),
        ContentError::NotFound(detail) => (
            StatusCode::NOT_FOUND,
            ApiError {
                error: "Not found".to_owned(),
                detail: Some(detail.clone()),
                hint: None,
            },
        ),
        ContentError::Io(detail) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            ApiError {
                error: "Catalog IO error".to_owned(),
                detail: crate::platform::error_text::internal("catalog files", detail),
                hint: None,
            },
        ),
        ContentError::IndexInvalid(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            ApiError {
                error: "Catalog index invalid".to_owned(),
                detail: crate::platform::error_text::internal("catalog index", err),
                hint: None,
            },
        ),
    }
}

/// A search hit for the wire. `kind` flattens to a string here rather than travelling as an enum:
/// the client branches on it to badge a solution walkthrough, and a new document kind should not
/// be a breaking schema change.
pub fn to_search_hit(hit: &SearchHit) -> SearchHitDto {
    SearchHitDto {
        title: hit.title.clone(),
        breadcrumb: hit.breadcrumb.clone(),
        path: hit.url.clone(),
        kind: match hit.kind {
            DocKind::Lesson => "lesson",
            DocKind::Editorial => "editorial",
        }
        .to_owned(),
        book_slug: hit.book_slug.clone(),
        snippet: hit
            .snippet
            .iter()
            .map(|segment| SnippetSegmentDto {
                text: segment.text.clone(),
                marked: segment.marked,
            })
            .collect(),
    }
}
