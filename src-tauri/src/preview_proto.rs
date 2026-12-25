//! Optimized read-only custom URI scheme (`octopreview`) for rendering local HTML
//! files with their sibling CSS, JS, images, fonts and media inside WebView2.
//!
//! Security model:
//! - Only the currently previewed file's parent directory is registered at a time.
//! - Every session gets a unique token prefix in the URL; stale requests return 404.
//! - All paths are percent-decoded, normalized, canonicalized, and verified to stay
//!   inside the registered root directory (blocks `..`, backslashes, and symlink escapes).
//! - File reads run asynchronously on the blocking thread pool with a size cap.

use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::State;
use tauri::http::{Response, StatusCode, header};

/// Maximum single asset size served through the preview protocol (25 MiB).
const MAX_ASSET_BYTES: u64 = 25 * 1024 * 1024;
/// Maximum number of concurrent preview root sessions retained for quick tab/back switches.
const MAX_ROOTS: usize = 8;

static NEXT_SESSION: AtomicU64 = AtomicU64::new(1);

#[derive(Clone)]
struct PreviewRoot {
    token: String,
    canonical_dir: PathBuf,
}

#[derive(Default)]
pub struct PreviewProtoState {
    roots: Arc<Mutex<Vec<PreviewRoot>>>,
}

impl PreviewProtoState {
    pub fn register(&self, file_path: &Path) -> Result<(String, String), String> {
        let canonical_file = std::fs::canonicalize(file_path).map_err(|e| format!("Couldn't access file: {e}"))?;
        if !canonical_file.is_file() {
            return Err("Path is not a file".to_string());
        }
        let canonical_dir = canonical_file
            .parent()
            .ok_or_else(|| "File has no parent folder".to_string())?
            .to_path_buf();
        let file_name = canonical_file
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| "Invalid file name".to_string())?
            .to_string();

        let seq = NEXT_SESSION.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos() as u64;
        let token = format!("{:x}-{:x}-{:x}", std::process::id(), nanos ^ 0x9e37_79b9_7f4a_7c15, seq);

        let mut guard = self.roots.lock().unwrap_or_else(|e| e.into_inner());
        guard.push(PreviewRoot {
            token: token.clone(),
            canonical_dir,
        });
        if guard.len() > MAX_ROOTS {
            let overflow = guard.len() - MAX_ROOTS;
            guard.drain(0..overflow);
        }

        Ok((token, file_name))
    }

    fn root_for(&self, token: &str) -> Option<PathBuf> {
        let guard = self.roots.lock().unwrap_or_else(|e| e.into_inner());
        guard.iter().rev().find(|r| r.token == token).map(|r| r.canonical_dir.clone())
    }
}

/// Builds the platform-correct WebView URL for a preview session.
pub fn build_url(token: &str, file_name: &str) -> String {
    let encoded_name = percent_encode_segment(file_name);
    if cfg!(windows) {
        format!("http://octopreview.localhost/{token}/{encoded_name}")
    } else {
        format!("octopreview://localhost/{token}/{encoded_name}")
    }
}

/// Registers the currently previewed HTML file's folder and returns its `octopreview` URL.
#[tauri::command]
pub async fn preview_url(path: PathBuf, state: State<'_, PreviewProtoState>) -> Result<String, String> {
    let roots = Arc::clone(&state.roots);
    crate::off_main(move || {
        let tmp = PreviewProtoState { roots };
        let (token, file_name) = tmp.register(&path)?;
        Ok(build_url(&token, &file_name))
    })
    .await
}

/// Handles an incoming `octopreview` request asynchronously on the blocking pool.
pub fn handle_request(state: &PreviewProtoState, uri_path: &str, responder: tauri::UriSchemeResponder) {
    let Some((token, rel_raw)) = split_token_and_path(uri_path) else {
        responder.respond(plain_response(StatusCode::NOT_FOUND, "Not found"));
        return;
    };
    let Some(root_dir) = state.root_for(token) else {
        responder.respond(plain_response(StatusCode::NOT_FOUND, "Preview session expired"));
        return;
    };
    let rel_raw = rel_raw.to_string();

    tauri::async_runtime::spawn_blocking(move || {
        let resp = serve_file(&root_dir, &rel_raw);
        responder.respond(resp);
    });
}

fn serve_file(root_dir: &Path, rel_raw: &str) -> Response<Vec<u8>> {
    let Some(rel_path) = sanitize_relative_path(rel_raw) else {
        return plain_response(StatusCode::FORBIDDEN, "Forbidden");
    };
    let candidate = root_dir.join(&rel_path);
    let Ok(canonical) = std::fs::canonicalize(&candidate) else {
        return plain_response(StatusCode::NOT_FOUND, "Not found");
    };
    if !canonical.starts_with(root_dir) || !canonical.is_file() {
        return plain_response(StatusCode::FORBIDDEN, "Forbidden");
    }
    let Ok(meta) = std::fs::metadata(&canonical) else {
        return plain_response(StatusCode::NOT_FOUND, "Not found");
    };
    if meta.len() > MAX_ASSET_BYTES {
        return plain_response(StatusCode::PAYLOAD_TOO_LARGE, "File too large to preview");
    }
    let Ok(bytes) = std::fs::read(&canonical) else {
        return plain_response(StatusCode::INTERNAL_SERVER_ERROR, "Failed to read file");
    };

    let mime = mime_for_path(&canonical);
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "private, max-age=30")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::REFERRER_POLICY, "no-referrer")
        .body(bytes)
        .unwrap_or_else(|_| plain_response(StatusCode::INTERNAL_SERVER_ERROR, "Response error"))
}

fn plain_response(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(msg.as_bytes().to_vec())
        .expect("valid static response")
}

fn split_token_and_path(uri_path: &str) -> Option<(&str, &str)> {
    let trimmed = uri_path.trim_start_matches('/');
    let (token, rest) = trimmed.split_once('/')?;
    if token.is_empty() || rest.is_empty() {
        return None;
    }
    // Strip query string and fragment if present.
    let clean = rest.split(['?', '#']).next().unwrap_or(rest);
    if clean.is_empty() {
        return None;
    }
    Some((token, clean))
}

fn sanitize_relative_path(raw: &str) -> Option<PathBuf> {
    let decoded = percent_decode(raw)?;
    if decoded.contains('\0') || decoded.contains('\\') {
        return None;
    }
    let mut out = PathBuf::new();
    for comp in Path::new(&decoded).components() {
        match comp {
            Component::Normal(part) => out.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if out.as_os_str().is_empty() {
        return None;
    }
    Some(out)
}

fn percent_encode_segment(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_val(bytes[i + 1])?;
            let lo = hex_val(bytes[i + 2])?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn mime_for_path(path: &Path) -> &'static str {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "xhtml" => "application/xhtml+xml; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "svg" | "svgz" => "image/svg+xml",
        "xml" => "application/xml; charset=utf-8",
        "txt" | "md" => "text/plain; charset=utf-8",
        "wasm" => "application/wasm",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "eot" => "application/vnd.ms-fontobject",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "ogv" => "video/ogg",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" | "opus" => "audio/ogg",
        "m4a" | "aac" => "audio/mp4",
        "flac" => "audio/flac",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_token_and_relative_path() {
        assert_eq!(split_token_and_path("/abc/index.html"), Some(("abc", "index.html")));
        assert_eq!(split_token_and_path("/abc/media/logo.png?v=2#top"), Some(("abc", "media/logo.png")));
        assert_eq!(split_token_and_path("/abc/"), None);
        assert_eq!(split_token_and_path("/"), None);
    }

    #[test]
    fn rejects_path_traversal_and_invalid_encoding() {
        assert_eq!(sanitize_relative_path("styles.css"), Some(PathBuf::from("styles.css")));
        assert_eq!(sanitize_relative_path("media/my%20logo.png"), Some(PathBuf::from("media/my logo.png")));
        assert_eq!(sanitize_relative_path("../secret.txt"), None);
        assert_eq!(sanitize_relative_path("media/../../secret.txt"), None);
        assert_eq!(sanitize_relative_path("%2e%2e/secret.txt"), None);
        assert_eq!(sanitize_relative_path("a\\b.css"), None);
        assert_eq!(sanitize_relative_path("/etc/passwd"), None);
        assert_eq!(sanitize_relative_path("bad%ZZ"), None);
        assert_eq!(sanitize_relative_path("null%00.html"), None);
    }

    #[test]
    fn encodes_segments_and_maps_mime_types() {
        assert_eq!(percent_encode_segment("my page.html"), "my%20page.html");
        assert_eq!(mime_for_path(Path::new("a.css")), "text/css; charset=utf-8");
        assert_eq!(mime_for_path(Path::new("a.MJS")), "text/javascript; charset=utf-8");
        assert_eq!(mime_for_path(Path::new("a.woff2")), "font/woff2");
        assert_eq!(mime_for_path(Path::new("a.svg")), "image/svg+xml");
        assert_eq!(mime_for_path(Path::new("a.unknown")), "application/octet-stream");
    }

    #[test]
    fn registers_and_serves_only_within_root() {
        let dir = std::env::temp_dir().join(format!("octo-preview-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("media")).unwrap();
        let html = dir.join("index.html");
        let css = dir.join("styles.css");
        std::fs::write(&html, "<h1>hi</h1>").unwrap();
        std::fs::write(&css, "h1 { color: red; }").unwrap();

        let state = PreviewProtoState::default();
        let (token, name) = state.register(&html).unwrap();
        assert_eq!(name, "index.html");

        let root = state.root_for(&token).unwrap();
        let ok = serve_file(&root, "styles.css");
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(ok.headers().get(header::CONTENT_TYPE).unwrap(), "text/css; charset=utf-8");

        let bad = serve_file(&root, "../index.html");
        assert_eq!(bad.status(), StatusCode::FORBIDDEN);

        let missing = serve_file(&root, "nope.css");
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
