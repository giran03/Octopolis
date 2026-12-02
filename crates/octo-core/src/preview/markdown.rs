//! Markdown to HTML for the inspector. Raw HTML in the document is shown as
//! text, never interpreted, so a README can't inject markup or scripts.

use pulldown_cmark::{CowStr, Event, Options, Parser, Tag, html};

fn safe_url(url: &str) -> bool {
    let u = url.trim();
    if u.starts_with('#') {
        return true;
    }
    let lower = u.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")
}

pub fn to_html(source: &str) -> String {
    let options = Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS | Options::ENABLE_FOOTNOTES;
    let events = Parser::new_ext(source, options).map(|e| match e {
        Event::Html(raw) | Event::InlineHtml(raw) => Event::Text(raw),
        Event::Start(Tag::Link { link_type, dest_url, title, id }) if !safe_url(&dest_url) => {
            Event::Start(Tag::Link { link_type, dest_url: CowStr::Borrowed(""), title, id })
        }
        Event::Start(Tag::Image { link_type, dest_url, title, id }) if !safe_url(&dest_url) => {
            Event::Start(Tag::Image { link_type, dest_url: CowStr::Borrowed(""), title, id })
        }
        other => other,
    });
    let mut out = String::with_capacity(source.len() * 3 / 2);
    html::push_html(&mut out, events);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_markdown() {
        let h = to_html("# Title\n\n- [x] done\n\n| a | b |\n|---|---|\n| 1 | 2 |");
        assert!(h.contains("<h1>Title</h1>"));
        assert!(h.contains("<table>"));
        assert!(h.contains("checkbox"));
    }

    #[test]
    fn raw_html_is_escaped() {
        let h = to_html("hi <script>alert(1)</script>\n\n<img src=x onerror=alert(1)>");
        assert!(!h.contains("<script>"));
        assert!(!h.contains("<img"));
        assert!(h.contains("&lt;script&gt;"));
    }

    #[test]
    fn unsafe_link_schemes_are_stripped() {
        let h = to_html("[bad](javascript:alert(1)) [ok](https://example.com) [frag](#sec) ![img](file:///C:/a.png)");
        assert!(!h.contains("javascript:"));
        assert!(!h.contains("file:///"));
        assert!(h.contains("href=\"https://example.com\""));
        assert!(h.contains("href=\"#sec\""));
    }
}
