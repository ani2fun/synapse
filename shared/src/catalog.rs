//! The catalog wire contract. Field names and the `kind` discriminator are LOAD-BEARING — this
//! is the JSON the client decodes. Tree nodes discriminate on `"kind"`: `"category"`/`"book"`
//! at library level, `"chapter"`/`"lesson"` inside a book. Options serialize as nulls, never
//! omitted.

use serde::{Deserialize, Serialize};

use crate::execution::TestSpec;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum CatalogEntryDto {
    Category(CategoryDto),
    Book(BookDto),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct CategoryDto {
    pub slug: String,
    pub title: String,
    pub description: Option<String>,
    pub icon: Option<String>,
    pub order: Option<i32>,
    #[cfg_attr(feature = "openapi", schema(no_recursion))]
    pub entries: Vec<CatalogEntryDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct BookDto {
    pub slug: String,
    pub title: String,
    pub description: String,
    pub tags: Vec<String>,
    pub estimated_reading_minutes: Option<i32>,
    pub order: Option<i32>,
    pub category_path: Vec<String>,
    /// The book is served to its reader list only. A viewer who receives it is on that list —
    /// the index never carries a private book to anyone else — so the flag is for a lock in the
    /// rail, never a gate. Omitted when false, so the public tree is byte-for-byte what it was.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub private: bool,
    #[cfg_attr(feature = "openapi", schema(no_recursion))]
    pub entries: Vec<BookEntryDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum BookEntryDto {
    Chapter(ChapterDto),
    Lesson(LessonDto),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct ChapterDto {
    pub slug: String,
    pub title: String,
    pub order: Option<i32>,
    #[cfg_attr(feature = "openapi", schema(no_recursion))]
    pub entries: Vec<BookEntryDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct LessonDto {
    pub slug: String,
    pub title: String,
    pub order: Option<i32>,
    pub essential: bool,
    /// The lesson's frontmatter `kind`, index-side, so the client can tell a problem from prose
    /// without fetching every payload (drives the "PROBLEM N / M" counter).
    ///
    /// NOT named `kind`: `BookEntryDto` is `#[serde(tag = "kind")]`, so a field by that name
    /// would emit the key TWICE — and serde cannot see inside the newtype to catch it. Skipped
    /// when absent, so prose lessons add nothing to a document every visitor downloads.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lesson_kind: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct SynapseIndexDto {
    pub entries: Vec<CatalogEntryDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct BookRefDto {
    pub slug: String,
    pub title: String,
    pub category_path: Vec<String>,
    /// The book brings its own recordings, so its pages offer no speech on demand. Omitted when
    /// false, like `BookDto::private`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub narrated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct LessonFrontmatterDto {
    pub title: String,
    pub summary: Option<String>,
    pub essential: Option<bool>,
    pub kind: Option<String>,
    pub difficulty: Option<String>,
    pub topics: Option<Vec<String>>,
}

/// The commit a lesson was read from. `commit` is the full SHA — shortening is the page's call.
/// `repo` is the GitHub `owner/name`, absent for a source mounted from a local path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct BookVersionDto {
    pub commit: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
}

/// The lesson the reader renders. `raw` = the markdown body, fence stripped; `prev`/`next` are
/// ready-to-navigate FULL paths (`category…/book/chapter…/lesson`), null at book ends. `tests`
/// carries ONLY the sample cases for a `kind: problem` lesson (the workbench sources them from
/// here now that the description markdown no longer duplicates a `testcases` fence); null otherwise.
/// `version` is the book's commit, omitted when the source has none on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct LessonPayloadDto {
    pub book: BookRefDto,
    pub lesson: LessonDto,
    pub frontmatter: LessonFrontmatterDto,
    pub raw: String,
    pub prev: Option<String>,
    pub next: Option<String>,
    pub editorial: Option<String>,
    pub tests: Option<TestSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<BookVersionDto>,
}

/// A registered content repository, as the admin panel sees it. The sync fields are read-only —
/// they are the fetch loop's report, and they are what turns "I registered it" into "it landed".
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct ContentSourceDto {
    /// Derived from the repository name; names the checkout on disk and never changes.
    pub id: String,
    /// `owner/name`.
    pub repo: String,
    pub branch: String,
    /// `/`-joined category slug path; empty string is the top level.
    pub grouping: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order: Option<i32>,
    pub enabled: bool,
    /// `public`, or `private` — served only to the usernames on its reader list
    /// (`/api/admin/content-sources/{id}/readers`).
    pub visibility: String,
    /// The commit currently on disk. Absent until the first fetch lands.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_sha: Option<String>,
    /// ISO-8601 instant of the last fetch ATTEMPT, successful or not.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_synced_at: Option<String>,
    /// Set when the last attempt failed. `lastSha` may still be present — a broken push degrades
    /// the book to stale, not to absent, and the panel should say which.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

/// Register or re-register a repository. Keyed server-side on the id derived from `repo`, so
/// posting the same repository twice edits its row rather than adding a second.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct RegisterContentSourceDto {
    pub repo: String,
    /// Defaults to `main` when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// `/`-joined category slug path; absent or empty is the top level.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grouping: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order: Option<i32>,
    /// Defaults to `true`. Registering disabled lets a repository be staged and verified before
    /// it joins the library.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    /// `public` (the default) or `private`. A private book is fetched like any other — the
    /// server's GitHub token must be able to read the repository — and served only to its reader
    /// list; it is absent from the index, search and the sitemap for everyone else.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visibility: Option<String>,
}

/// One name on a private source's reader list. The username is canonical — trimmed and
/// lowercased server-side — the same form the submit and content-editor allowlists store.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct ContentReaderDto {
    pub username: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// ISO-8601 instant.
    pub granted_at: String,
}

/// A conflict the merge resolved across sources, flattened for display.
///
/// Deliberately not a tagged union of the domain enum: the panel's job is to show an admin what
/// the library did and which repository won, not to reproduce the merge's rules. `detail` is the
/// sentence; `kind` is there so a UI can style or filter without parsing it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct CatalogWarningDto {
    /// `duplicateBookSlug` · `categoryRedeclared` · `bookSourceWithoutSlug` · `directorySkipped` ·
    /// `unreadable` · `sourceSkipped`.
    pub kind: String,
    /// The book or category slug at issue; absent when the warning is about a source itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slug: Option<String>,
    /// Source ids involved, in the order the merge saw them — so the first is the one serving.
    pub sources: Vec<String>,
    /// A complete sentence, safe to render as-is.
    pub detail: String,
}

#[cfg(test)]
mod tests;
