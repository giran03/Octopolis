//! Markdown to HTML for the inspector.
//!
//! Supports GitHub-style README HTML (layout tags like `<div align="center">`,
//! `<p>`, `<picture>`, `<source>`, `<img>`, `<details>`, `<summary>`, `<kbd>`,
//! `<br>`, `<b>`, etc.) through a strict allowlist sanitizer. Dangerous tags
//! (`<script>`, `<style>`, `<iframe>`, …) and any tag carrying `on*` event
//! handlers or unsafe URL schemes are escaped as literal text.

use pulldown_cmark::{CowStr, Event, Options, Parser, Tag, html};

fn safe_url(url: &str, allow_relative: bool) -> bool {
    let u = url.trim();
    if u.is_empty() {
        return false;
    }
    if u.starts_with('#') {
        return true;
    }
    let lower = u.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:") {
        return true;
    }
    if allow_relative && !lower.contains(':') && !u.starts_with("//") {
        // Safe relative path (e.g. "assets/logo.svg" or "./media/demo.gif").
        return !u.contains('\\') && !u.contains('\0');
    }
    false
}

fn is_allowed_tag(tag: &str) -> bool {
    matches!(
        tag,
        "div"
            | "p"
            | "span"
            | "br"
            | "hr"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "b"
            | "strong"
            | "i"
            | "em"
            | "u"
            | "s"
            | "del"
            | "ins"
            | "sub"
            | "sup"
            | "small"
            | "mark"
            | "kbd"
            | "code"
            | "pre"
            | "blockquote"
            | "a"
            | "img"
            | "picture"
            | "source"
            | "figure"
            | "figcaption"
            | "details"
            | "summary"
            | "ul"
            | "ol"
            | "li"
            | "table"
            | "thead"
            | "tbody"
            | "tfoot"
            | "tr"
            | "th"
            | "td"
            | "center"
            | "dl"
            | "dt"
            | "dd"
    )
}

fn is_allowed_attr(tag: &str, attr: &str) -> bool {
    match attr {
        "align" | "valign" | "title" | "id" | "dir" | "alt" | "width" | "height" => true,
        "open" => tag == "details",
        "href" => tag == "a",
        "src" => tag == "img",
        "srcset" | "media" | "type" | "sizes" => tag == "source",
        "colspan" | "rowspan" => tag == "td" || tag == "th",
        _ => false,
    }
}

fn escape_html(s: &str, out: &mut String) {
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
}

fn sanitize_srcset(value: &str) -> Option<String> {
    let mut parts = Vec::new();
    for item in value.split(',') {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut iter = trimmed.split_whitespace();
        let url = iter.next()?;
        if !safe_url(url, true) {
            return None;
        }
        let rest: Vec<&str> = iter.collect();
        if rest.is_empty() {
            parts.push(url.to_string());
        } else {
            parts.push(format!("{url} {}", rest.join(" ")));
        }
    }
    if parts.is_empty() { None } else { Some(parts.join(", ")) }
}

/// Sanitizes a single HTML tag (e.g. `<div align="center">`, `</img>`, `<br/>`).
/// Returns `None` if the tag should be escaped as literal text.
fn sanitize_tag(raw_tag: &str) -> Option<String> {
    let inner = raw_tag.strip_prefix('<')?.strip_suffix('>')?.trim();
    if inner.is_empty() || inner.starts_with('!') || inner.starts_with('?') {
        return None;
    }
    let (closing, rest) = match inner.strip_prefix('/') {
        Some(r) => (true, r.trim()),
        None => (false, inner),
    };
    let (self_closing, rest) = match rest.strip_suffix('/') {
        Some(r) => (true, r.trim()),
        None => (false, rest),
    };

    let mut name_end = 0;
    for (i, ch) in rest.char_indices() {
        if ch.is_ascii_alphanumeric() || ch == '-' {
            name_end = i + ch.len_utf8();
        } else {
            break;
        }
    }
    if name_end == 0 {
        return None;
    }
    let tag = rest[..name_end].to_ascii_lowercase();
    if !is_allowed_tag(&tag) {
        return None;
    }
    if closing {
        return Some(format!("</{tag}>"));
    }

    let mut attrs_out = String::new();
    let mut cursor = &rest[name_end..];
    while !cursor.is_empty() {
        cursor = cursor.trim_start();
        if cursor.is_empty() {
            break;
        }
        let mut a_end = 0;
        for (i, ch) in cursor.char_indices() {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                a_end = i + ch.len_utf8();
            } else {
                break;
            }
        }
        if a_end == 0 {
            return None;
        }
        let attr_name = cursor[..a_end].to_ascii_lowercase();
        // Reject any tag carrying inline event handlers (e.g. `onerror`, `onclick`).
        if attr_name.starts_with("on") {
            return None;
        }
        cursor = cursor[a_end..].trim_start();

        let value = if let Some(after_eq) = cursor.strip_prefix('=') {
            let v = after_eq.trim_start();
            if let Some(quote) = v.chars().next().filter(|&c| c == '"' || c == '\'') {
                let v = &v[quote.len_utf8()..];
                let end = v.find(quote)?;
                let val = &v[..end];
                cursor = &v[end + quote.len_utf8()..];
                Some(val)
            } else {
                let end = v.find(char::is_whitespace).unwrap_or(v.len());
                let val = &v[..end];
                cursor = &v[end..];
                Some(val)
            }
        } else {
            None
        };

        if !is_allowed_attr(&tag, &attr_name) {
            continue;
        }

        match (attr_name.as_str(), value) {
            ("href" | "src", Some(val)) => {
                if !safe_url(val, attr_name == "src") {
                    continue;
                }
                attrs_out.push(' ');
                attrs_out.push_str(&attr_name);
                attrs_out.push_str("=\"");
                escape_html(val, &mut attrs_out);
                attrs_out.push('"');
            }
            ("srcset", Some(val)) => {
                if let Some(clean) = sanitize_srcset(val) {
                    attrs_out.push_str(" srcset=\"");
                    escape_html(&clean, &mut attrs_out);
                    attrs_out.push('"');
                }
            }
            (_, Some(val)) => {
                attrs_out.push(' ');
                attrs_out.push_str(&attr_name);
                attrs_out.push_str("=\"");
                escape_html(val, &mut attrs_out);
                attrs_out.push('"');
            }
            (_, None) => {
                attrs_out.push(' ');
                attrs_out.push_str(&attr_name);
            }
        }
    }

    if self_closing {
        Some(format!("<{tag}{attrs_out} />"))
    } else {
        Some(format!("<{tag}{attrs_out}>"))
    }
}

/// Walks an HTML chunk, keeping sanitized allowlisted tags and escaping everything else.
fn sanitize_html_chunk(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(lt) = rest.find('<') {
        escape_html(&rest[..lt], &mut out);
        let after_lt = &rest[lt..];
        let Some(gt) = after_lt.find('>') else {
            escape_html(after_lt, &mut out);
            return out;
        };
        let candidate = &after_lt[..=gt];
        if let Some(clean) = sanitize_tag(candidate) {
            out.push_str(&clean);
        } else {
            escape_html(candidate, &mut out);
        }
        rest = &after_lt[gt + 1..];
    }
    escape_html(rest, &mut out);
    out
}

pub fn to_html(source: &str) -> String {
    let options = Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS | Options::ENABLE_FOOTNOTES;
    let events = Parser::new_ext(source, options).map(|e| match e {
        Event::Html(raw) => Event::Html(CowStr::Boxed(sanitize_html_chunk(&raw).into_boxed_str())),
        Event::InlineHtml(raw) => Event::InlineHtml(CowStr::Boxed(sanitize_html_chunk(&raw).into_boxed_str())),
        Event::Start(Tag::Link { link_type, dest_url, title, id }) if !safe_url(&dest_url, false) => {
            Event::Start(Tag::Link { link_type, dest_url: CowStr::Borrowed(""), title, id })
        }
        Event::Start(Tag::Image { link_type, dest_url, title, id }) if !safe_url(&dest_url, true) => {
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
    fn renders_safe_github_readme_html() {
        let src = r#"<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/dark.svg">
    <img src="assets/light.svg" alt="Logo" width="400">
  </picture>
  <p>Hello <b>world</b><br>line 2</p>
</div>"#;
        let h = to_html(src);
        assert!(h.contains(r#"<div align="center">"#), "{h}");
        assert!(h.contains("<picture>"), "{h}");
        assert!(h.contains(r#"srcset="assets/dark.svg""#), "{h}");
        assert!(h.contains(r#"src="assets/light.svg""#), "{h}");
        assert!(h.contains("<b>world</b>"), "{h}");
        assert!(h.contains("<br>"), "{h}");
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
