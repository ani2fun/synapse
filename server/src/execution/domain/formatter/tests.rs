use super::*;

#[test]
fn a_formatter_names_the_language_that_names_it() {
    for language in Language::ALL {
        if let Some(formatter) = Formatter::for_language(language) {
            assert_eq!(formatter.language(), language);
        }
    }
}

#[test]
fn only_the_languages_a_browser_cannot_format_reach_the_sandbox() {
    let sandboxed: Vec<Language> = Language::ALL
        .into_iter()
        .filter(|language| Formatter::for_language(*language).is_some())
        .collect();
    assert_eq!(sandboxed, [Language::Scala, Language::Rust]);
}

#[test]
fn an_indent_width_stays_in_range() {
    assert_eq!(IndentWidth::new(0).columns(), 1);
    assert_eq!(IndentWidth::new(4).columns(), 4);
    assert_eq!(IndentWidth::new(255).columns(), 8);
}
