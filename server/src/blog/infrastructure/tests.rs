//! Covers real temp dirs, drafts, traversal, the watermark.

#![allow(clippy::unwrap_used)]

use super::*;

fn blog_dir() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let blog = dir.path().join("blog");
    std::fs::create_dir(&blog).unwrap();
    std::fs::write(blog.join("hello.md"), "# Hello").unwrap();
    std::fs::write(blog.join("world.md"), "# World").unwrap();
    std::fs::write(blog.join("_draft.md"), "# Draft").unwrap();
    std::fs::write(dir.path().join("secret.txt"), "no").unwrap();
    dir
}

#[tokio::test]
async fn load_all_returns_each_md_and_skips_drafts() {
    let dir = blog_dir();
    let repo = FileSystemBlogRepository::new(dir.path(), true);
    let posts = repo.load_all().await.unwrap();
    let slugs: Vec<&str> = posts.iter().map(|(s, _)| s.as_str()).collect();
    assert_eq!(slugs, vec!["hello", "world"], "_draft.md is skipped");
    assert_eq!(posts[0].1, "# Hello");
}

#[tokio::test]
async fn read_fetches_one_post_and_unknown_is_not_found() {
    let dir = blog_dir();
    let repo = FileSystemBlogRepository::new(dir.path(), true);
    assert_eq!(repo.read("hello").await.unwrap(), "# Hello");
    assert_eq!(
        repo.read("ghost").await.unwrap_err(),
        BlogError::NotFound("ghost".to_owned())
    );
}

#[tokio::test]
async fn a_draft_is_not_readable_by_its_name() {
    let dir = blog_dir();
    let repo = FileSystemBlogRepository::new(dir.path(), true);
    assert_eq!(
        repo.read("_draft").await.unwrap_err(),
        BlogError::NotFound("_draft".to_owned())
    );
}

#[tokio::test]
async fn a_traversal_shaped_slug_never_escapes_the_blog_dir() {
    let dir = blog_dir();
    let repo = FileSystemBlogRepository::new(dir.path(), true);
    assert_eq!(
        repo.read("../secret").await.unwrap_err(),
        BlogError::NotFound("../secret".to_owned())
    );
}

#[tokio::test]
async fn the_watermark_advances_when_a_post_is_added() {
    let dir = blog_dir();
    let repo = FileSystemBlogRepository::new(dir.path(), true);
    let before = repo.version().await;
    // A new file changes the count even when mtime granularity is coarse.
    std::fs::write(dir.path().join("blog/brand-new.md"), "# New").unwrap();
    assert_ne!(repo.version().await, before);

    let frozen = FileSystemBlogRepository::new(dir.path(), false);
    assert_eq!(
        frozen.version().await,
        "static",
        "prod over a directory that is not a checkout has nothing to follow"
    );
}

/// In production the content root is a git-sync checkout, and a new post arrives as a new
/// commit with no restart. The version is that commit, so the cached listing is rebuilt when
/// it moves, as the catalog's is.
#[tokio::test]
async fn in_production_the_version_follows_the_checkout_commit() {
    const SHA_A: &str = "1111111111111111111111111111111111111111";
    const SHA_B: &str = "2222222222222222222222222222222222222222";
    let dir = blog_dir();
    let git = dir.path().join(".git");
    std::fs::create_dir_all(git.join("refs/heads")).unwrap();
    std::fs::write(git.join("HEAD"), "ref: refs/heads/main\n").unwrap();
    std::fs::write(git.join("refs/heads/main"), format!("{SHA_A}\n")).unwrap();
    let repo = FileSystemBlogRepository::new(dir.path(), false);

    assert_eq!(repo.version().await, SHA_A);
    std::fs::write(git.join("refs/heads/main"), format!("{SHA_B}\n")).unwrap();
    assert_eq!(repo.version().await, SHA_B, "a new commit is a new version");
}
