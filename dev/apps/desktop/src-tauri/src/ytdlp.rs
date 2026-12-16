//! Sidecar wrapper around `yt-dlp` for metadata/format discovery and downloads.
//!
//! Binary resolution: prefers the repo's `prod/bin/<name>`, then a file next to the running
//! executable. YouTube now requires an external JS runtime (EJS); we pass `--js-runtimes node`
//! with an absolute path when Node is available on the machine.

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime};

use serde::Serialize;
use serde_json::Value;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, ts_rs::TS)]
#[ts(export)]
pub struct VideoFormat {
    #[serde(rename = "formatId")]
    pub format_id: String,
    pub label: String,
    pub ext: String,
    pub height: Option<i64>,
    #[serde(rename = "hasAudio")]
    pub has_audio: bool,
    #[serde(rename = "hasVideo")]
    pub has_video: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct FormatsPayload {
    pub title: String,
    pub duration: f64,
    pub thumbnail: String,
    pub formats: Vec<VideoFormat>,
}

fn repo_bin_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../../prod/bin")
}

/// User-writable sidecar directory (`%LOCALAPPDATA%\com.limbo.desktop\bin`) so `yt-dlp.exe`
/// can self-update silently without Windows UAC prompts (`Program Files` is read-only).
fn user_bin_dir() -> Option<PathBuf> {
    dirs::data_local_dir().map(|d| d.join("com.limbo.desktop").join("bin"))
}

fn resolve_bundled_binary_path(name: &str) -> Option<PathBuf> {
    let repo_candidate = repo_bin_dir().join(name);
    if repo_candidate.is_file() {
        return Some(repo_candidate);
    }

    if let Some(exe_dir) = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from))
    {
        for candidate in [
            exe_dir.join(name),
            exe_dir.join("resources").join(name),
            exe_dir.join("bin").join(name),
        ] {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    None
}

fn resolve_binary_path(name: &str) -> Result<PathBuf, String> {
    if let Some(user_candidate) = user_bin_dir().map(|d| d.join(name)) {
        if user_candidate.is_file() {
            return Ok(user_candidate);
        }
    }

    if let Some(bundled) = resolve_bundled_binary_path(name) {
        return Ok(bundled);
    }

    Err(format!(
        "{name} not found (looked in user bin, prod/bin/, next to the app executable, and in resources/); \
         run `node scripts/fetch-binaries.mjs` from dev/ to download it"
    ))
}

static YTDLP_UPDATING: AtomicBool = AtomicBool::new(false);
const YTDLP_UPDATE_INTERVAL: Duration = Duration::from_secs(12 * 60 * 60);

fn file_modified(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path).ok().and_then(|m| m.modified().ok())
}

/// Silently updates `yt-dlp.exe` inside `%LOCALAPPDATA%\com.limbo.desktop\bin` via `yt-dlp -U`.
/// Throttled to once every 12 hours unless `force` is true. Never shows a console window or UAC.
pub fn maybe_update_ytdlp_silently(force: bool) {
    if YTDLP_UPDATING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }

    struct ResetGuard;
    impl Drop for ResetGuard {
        fn drop(&mut self) {
            YTDLP_UPDATING.store(false, Ordering::SeqCst);
        }
    }
    let _guard = ResetGuard;

    let Some(bin_dir) = user_bin_dir() else {
        return;
    };
    if std::fs::create_dir_all(&bin_dir).is_err() {
        return;
    }

    let marker = bin_dir.join(".ytdlp-last-update");
    if !force {
        if let Some(mtime) = file_modified(&marker) {
            if mtime.elapsed().unwrap_or(Duration::ZERO) < YTDLP_UPDATE_INTERVAL {
                return;
            }
        }
    }

    let user_ytdlp = bin_dir.join("yt-dlp.exe");
    if let Some(bundled) = resolve_bundled_binary_path("yt-dlp.exe") {
        let should_seed = if !user_ytdlp.is_file() {
            true
        } else {
            matches!(
                (file_modified(&bundled), file_modified(&user_ytdlp)),
                (Some(b), Some(u)) if b > u
            )
        };
        if should_seed {
            if let Err(err) = std::fs::copy(&bundled, &user_ytdlp) {
                eprintln!("[LiMBo] failed to seed user yt-dlp.exe: {err}");
                return;
            }
        }
    }

    if !user_ytdlp.is_file() {
        return;
    }

    let mut command = Command::new(&user_ytdlp);
    command
        .arg("-U")
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    hide_window(&mut command);

    match command.output() {
        Ok(out) => {
            if out.status.success() {
                let _ = std::fs::write(&marker, b"");
            } else {
                let err = String::from_utf8_lossy(&out.stderr);
                eprintln!("[LiMBo] silent yt-dlp -U failed: {}", err.trim());
            }
        }
        Err(err) => {
            eprintln!("[LiMBo] failed to spawn yt-dlp -U: {err}");
        }
    }

    let _ = std::fs::remove_file(bin_dir.join("yt-dlp.exe.old"));
}

/// Locates a usable Node.js ≥20 for yt-dlp's YouTube JS challenges.
///
/// Cached for the whole process lifetime: `apply_common_args` calls this twice per yt-dlp
/// invocation, and each *uncached* call re-scans `PATH` plus several disk locations (nvm,
/// fnm, `%ProgramFiles%`…), which is wasted work on the hot path of every download and
/// `formats.list`. Node's location does not change while LiMBo runs.
fn resolve_node_path() -> Option<PathBuf> {
    static CACHE: OnceLock<Option<PathBuf>> = OnceLock::new();
    CACHE.get_or_init(resolve_node_path_uncached).clone()
}

fn resolve_node_path_uncached() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(p) = std::env::var_os("NODE_PATH").map(PathBuf::from) {
        candidates.push(p);
    }
    if let Some(p) = which_in_path("node.exe") {
        candidates.push(p);
    }
    if let Some(p) = which_in_path("node") {
        candidates.push(p);
    }
    if let Some(p) = which_via_where("node.exe") {
        candidates.push(p);
    }

    candidates.extend([
        PathBuf::from(r"C:\Program Files\nodejs\node.exe"),
        PathBuf::from(r"C:\Program Files (x86)\nodejs\node.exe"),
    ]);

    if let Some(home) = dirs::home_dir() {
        candidates.push(home.join(r"AppData\Local\Programs\node\node.exe"));
        candidates.push(home.join(r"AppData\Roaming\nvm"));
        // nvm-windows: …\nvm\<version>\node.exe — pick any version folder
        let nvm = home.join(r"AppData\Roaming\nvm");
        if nvm.is_dir() {
            if let Ok(entries) = std::fs::read_dir(&nvm) {
                for entry in entries.flatten() {
                    let node = entry.path().join("node.exe");
                    if node.is_file() {
                        candidates.push(node);
                    }
                }
            }
        }
        let fnm = home.join(r"AppData\Local\fnm_multishells");
        if fnm.is_dir() {
            if let Ok(entries) = std::fs::read_dir(&fnm) {
                for entry in entries.flatten() {
                    let node = entry.path().join("node.exe");
                    if node.is_file() {
                        candidates.push(node);
                    }
                }
            }
        }
    }

    for candidate in candidates {
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn which_via_where(name: &str) -> Option<PathBuf> {
    let mut command = Command::new("where.exe");
    command.arg(name);
    hide_window(&mut command);
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let first = stdout.lines().next()?.trim();
    if first.is_empty() {
        return None;
    }
    let path = PathBuf::from(first);
    path.is_file().then_some(path)
}

fn which_in_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn hide_window(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
}

/// Shared flags for every yt-dlp invocation (encoding, Windows-safe names, JS runtime, cookies).
fn apply_common_args(
    command: &mut Command,
    cookies_browser: Option<&str>,
    cookies_file: Option<&Path>,
) {
    command.arg("--encoding").arg("utf-8");
    command.arg("--windows-filenames");
    command.arg("--no-playlist");
    command.arg("--no-update");
    command.arg("--extractor-args").arg("youtube:skip=translated_subs");

    if let Some(node) = resolve_node_path() {
        let runtime = format!("node:{}", node.display());
        command.arg("--js-runtimes").arg(runtime);
    }

    if let Some(node) = resolve_node_path() {
        if let Some(dir) = node.parent() {
            prepend_path_env(command, dir);
        }
    }

    // Prefer an explicit Netscape cookie file (from the extension — works while the browser
    // stays open). Fall back to `--cookies-from-browser` only when no file is provided.
    if let Some(path) = cookies_file {
        command.arg("--cookies").arg(path);
    } else if let Some(browser) = cookies_browser {
        let b = browser.trim().to_ascii_lowercase();
        if !b.is_empty() && b != "none" {
            command.arg("--cookies-from-browser").arg(b);
        }
    }
}

fn origin_from_url(raw: &str) -> Option<String> {
    let parsed = url::Url::parse(raw).ok()?;
    let host = parsed.host_str()?;
    let scheme = parsed.scheme();
    match parsed.port() {
        Some(port) => Some(format!("{scheme}://{host}:{port}")),
        None => Some(format!("{scheme}://{host}")),
    }
}

fn is_stream_host_url(lower: &str) -> bool {
    lower.contains("lulu")
        || lower.contains("dood")
        || lower.contains("d000d")
        || lower.contains("d0000d")
        || lower.contains("ds2play")
        || lower.contains("ds2video")
        || lower.contains("myvidplay")
        || lower.contains("vide0.net")
        || lower.contains("doply.net")
        || lower.contains("vidara")
        || lower.contains("streamcash")
}

/// Site-specific yt-dlp flags. TikTok rejects Chrome 14x UA (yt-dlp#17403).
/// Streaming CDNs (LuluStream, DoodStream, Vidara, StreamCash, HLS) require a matching
/// Referer (and Origin) header; when an explicit `referer` is provided by the extension,
/// we always forward it.
fn apply_site_workarounds(command: &mut Command, url: &str, referer: Option<&str>) {
    const CHROME_139_UA: &str =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36";

    let lower = url.to_ascii_lowercase();
    if lower.contains("tiktok.com") || lower.contains("tiktokv.com") {
        command.arg("--user-agent").arg(CHROME_139_UA);
    }

    if let Some(ref_url) = referer.map(str::trim).filter(|s| !s.is_empty()) {
        command.arg("--referer").arg(ref_url);
        if let Some(origin) = origin_from_url(ref_url) {
            command.arg("--add-header").arg(format!("Origin:{origin}"));
        }
        command.arg("--user-agent").arg(CHROME_139_UA);
    } else if is_stream_host_url(&lower) {
        if let Some(origin) = origin_from_url(url) {
            command.arg("--referer").arg(format!("{origin}/"));
            command.arg("--add-header").arg(format!("Origin:{origin}"));
        }
        command.arg("--user-agent").arg(CHROME_139_UA);
    }
}

fn is_youtube_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.contains("youtube.com") || lower.contains("youtu.be")
}

/// Writes a Netscape cookie jar under the system temp dir. Caller should delete when done.
pub fn write_cookies_file(netscape: &str) -> Result<PathBuf, String> {
    let path = std::env::temp_dir().join(format!("limbo-cookies-{}.txt", uuid::Uuid::new_v4()));
    std::fs::write(&path, netscape).map_err(|e| format!("failed to write cookies file: {e}"))?;
    Ok(path)
}

/// Public alias used when surfacing download stderr to the UI.
pub fn humanize_ytdlp_error(err: &str) -> String {
    crate::user_errors::humanize_ytdlp_error(err, resolve_node_path().is_some())
}

pub use crate::user_errors::{is_recoverable_cookie_error, is_youtube_decrypt_error};

fn prepend_path_env(command: &mut Command, dir: &Path) {
    let mut paths = vec![dir.to_path_buf()];
    if let Some(existing) = std::env::var_os("PATH") {
        paths.extend(std::env::split_paths(&existing));
    }
    if let Ok(joined) = std::env::join_paths(paths) {
        command.env("PATH", joined);
    }
}

fn run_hidden(command: &mut Command) -> std::io::Result<std::process::Output> {
    hide_window(command);
    command.output()
}

#[derive(Debug)]
pub struct VideoMeta {
    pub title: String,
    pub id: String,
    pub extractor: String,
}

/// Convenience wrapper returning only the [`VideoMeta`]. Kept as a small public helper even
/// though the download path uses [`fetch_meta_resilient`] directly (hence the `dead_code` allow).
#[allow(dead_code)]
pub fn fetch_meta(
    url: &str,
    cookies_browser: Option<&str>,
    cookies_file: Option<&Path>,
    referer: Option<&str>,
) -> Result<VideoMeta, String> {
    fetch_meta_resilient(url, cookies_browser, cookies_file, referer).map(|(meta, _)| meta)
}

fn fetch_meta_with_args(
    url: &str,
    cookies_browser: Option<&str>,
    cookies_file: Option<&Path>,
    referer: Option<&str>,
    extra_args: &[&str],
) -> Result<VideoMeta, String> {
    let ytdlp = resolve_binary_path("yt-dlp.exe")?;

    let mut command = Command::new(&ytdlp);
    apply_common_args(&mut command, cookies_browser, cookies_file);
    apply_site_workarounds(&mut command, url, referer);
    for arg in extra_args {
        command.arg(arg);
    }
    command.args([
        "--skip-download",
        "--print",
        "%(title)s",
        "--print",
        "%(id)s",
        "--print",
        "%(extractor)s",
        url,
    ]);

    let output = run_hidden(&mut command).map_err(|e| format!("failed to spawn yt-dlp: {e}"))?;

    if !output.status.success() {
        return Err(format_ytdlp_failure(&output));
    }

    let stdout = decode_utf8(&output.stdout);
    let mut lines = stdout.lines();
    let title = lines.next().unwrap_or("").trim().to_string();
    let id = lines.next().unwrap_or("").trim().to_string();
    let extractor = lines.next().unwrap_or("").trim().to_string();

    if id.is_empty() {
        return Err("yt-dlp did not return a video id".to_string());
    }

    Ok(VideoMeta {
        title: if title.is_empty() {
            "Untitled".to_string()
        } else {
            title
        },
        id,
        extractor,
    })
}

/// Fetch meta with automatic fallbacks:
/// 1. Initial attempt (with extension cookie file or browser cookies if configured).
/// 2. If cookies were used and it failed (e.g. YouTube PO-token/cookie rejection or DPAPI lock),
///    retry completely without cookies.
/// 3. On YouTube decrypt/client failures, retry with `youtube:player_client=android,tv`.
pub fn fetch_meta_resilient(
    url: &str,
    cookies_browser: Option<&str>,
    cookies_file: Option<&Path>,
    referer: Option<&str>,
) -> Result<(VideoMeta, MetaStrategy), String> {
    let first = fetch_meta_with_args(url, cookies_browser, cookies_file, referer, &[]);
    if let Ok(meta) = first {
        return Ok((
            meta,
            MetaStrategy {
                cookies_browser: cookies_browser.map(str::to_string),
                use_cookies_file: cookies_file.is_some(),
                extra_args: Vec::new(),
            },
        ));
    }
    let first_err = first.unwrap_err();

    let had_cookies = cookies_file.is_some() || cookies_browser.is_some();
    let should_retry_no_cookies = cookies_file.is_some()
        || (cookies_browser.is_some() && (is_recoverable_cookie_error(&first_err) || is_youtube_url(url)));

    if had_cookies && should_retry_no_cookies {
        eprintln!("ytdlp: fetch_meta failed with cookies — retrying without cookies");
        if let Ok(meta) = fetch_meta_with_args(url, None, None, referer, &[]) {
            return Ok((
                meta,
                MetaStrategy {
                    cookies_browser: None,
                    use_cookies_file: false,
                    extra_args: Vec::new(),
                },
            ));
        }
    }

    if is_youtube_decrypt_error(&first_err) || is_youtube_url(url) {
        eprintln!("ytdlp: fetch_meta fallback — retrying with youtube:player_client=android,tv");
        if let Ok(ok) = try_android_player_client(url, None, None, referer) {
            return Ok(ok);
        }
        if cookies_file.is_some() {
            if let Ok(ok) = try_android_player_client(url, None, cookies_file, referer) {
                return Ok(ok);
            }
        }
    }

    Err(first_err)
}

fn try_android_player_client(
    url: &str,
    cookies_browser: Option<&str>,
    cookies_file: Option<&Path>,
    referer: Option<&str>,
) -> Result<(VideoMeta, MetaStrategy), String> {
    let extras = ["--extractor-args", "youtube:player_client=android,tv"];
    let meta = fetch_meta_with_args(url, cookies_browser, cookies_file, referer, &extras)?;
    Ok((
        meta,
        MetaStrategy {
            cookies_browser: cookies_browser.map(str::to_string),
            use_cookies_file: cookies_file.is_some(),
            extra_args: extras.iter().map(|s| (*s).to_string()).collect(),
        },
    ))
}

#[derive(Debug, Clone)]
pub struct MetaStrategy {
    pub cookies_browser: Option<String>,
    pub use_cookies_file: bool,
    pub extra_args: Vec<String>,
}

fn decode_utf8(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

fn format_ytdlp_failure(output: &std::process::Output) -> String {
    let stderr = decode_utf8(&output.stderr);
    let trimmed = stderr.trim();
    let concise = trimmed
        .lines()
        .rev()
        .find(|l| l.contains("ERROR:") || l.contains("Errno"))
        .or_else(|| trimmed.lines().rev().find(|l| l.contains("WARNING:")))
        .unwrap_or(trimmed);
    let clipped: String = concise.chars().take(280).collect();
    let raw = format!("yt-dlp exited with {}: {clipped}", output.status);
    eprintln!("[LiMBo] yt-dlp failure (raw): {raw}");
    raw
}

fn seconds_to_section(sec: f64) -> String {
    let ms_total = (sec.max(0.0) * 1000.0).round() as u64;
    let hours = ms_total / 3_600_000;
    let minutes = (ms_total % 3_600_000) / 60_000;
    let seconds = (ms_total % 60_000) / 1000;
    let millis = ms_total % 1000;
    format!("{hours:02}:{minutes:02}:{seconds:02}.{millis:03}")
}

pub fn parse_ffmpeg_duration(stderr: &str) -> Option<f64> {
    let marker = "Duration: ";
    let idx = stderr.find(marker)?;
    let rest = &stderr[idx + marker.len()..];
    let time_str = rest.split(',').next()?.trim();
    let parts: Vec<&str> = time_str.split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let hours: f64 = parts[0].trim().parse().ok()?;
    let minutes: f64 = parts[1].trim().parse().ok()?;
    let seconds: f64 = parts[2].trim().parse().ok()?;
    Some(hours * 3600.0 + minutes * 60.0 + seconds)
}

pub fn probe_duration(file_path: &Path) -> Result<f64, String> {
    let ffmpeg = resolve_binary_path("ffmpeg.exe")?;
    let mut cmd = Command::new(&ffmpeg);
    cmd.arg("-i").arg(file_path);
    hide_window(&mut cmd);
    let output = cmd.output().map_err(|e| format!("failed to probe duration with ffmpeg: {e}"))?;
    let stderr = decode_utf8(&output.stderr);
    parse_ffmpeg_duration(&stderr)
        .ok_or_else(|| "could not determine media duration from ffmpeg".to_string())
}

pub fn compress_to_target_size(
    input_path: &Path,
    target_bytes: u64,
    known_duration: Option<f64>,
) -> Result<PathBuf, String> {
    let ffmpeg = resolve_binary_path("ffmpeg.exe")?;
    let duration = match known_duration.filter(|d| *d > 0.0) {
        Some(d) => d,
        None => probe_duration(input_path)?,
    };

    if duration <= 0.0 {
        return Err("invalid duration for target compression".to_string());
    }

    let target_bits = target_bytes as f64 * 8.0;
    let total_bitrate_bps = target_bits / duration;

    let audio_bitrate_bps = if total_bitrate_bps < 300_000.0 {
        64_000.0
    } else if total_bitrate_bps < 800_000.0 {
        96_000.0
    } else {
        128_000.0
    };

    let video_bitrate_bps = (total_bitrate_bps - audio_bitrate_bps).max(50_000.0);
    let v_bitrate_k = (video_bitrate_bps / 1000.0).round() as u64;
    let a_bitrate_k = (audio_bitrate_bps / 1000.0).round() as u64;

    let temp_output = input_path.with_extension("compressed_20mb.temp.mp4");

    let mut cmd = Command::new(&ffmpeg);
    cmd.arg("-y")
        .arg("-i")
        .arg(input_path)
        .arg("-c:v")
        .arg("libx264")
        .arg("-b:v")
        .arg(format!("{v_bitrate_k}k"))
        .arg("-maxrate")
        .arg(format!("{}k", (v_bitrate_k as f64 * 1.3).round() as u64))
        .arg("-bufsize")
        .arg(format!("{}k", v_bitrate_k * 2))
        .arg("-preset")
        .arg("fast")
        .arg("-c:a")
        .arg("aac")
        .arg("-b:a")
        .arg(format!("{a_bitrate_k}k"))
        .arg("-movflags")
        .arg("+faststart");

    if v_bitrate_k < 800 {
        cmd.arg("-vf").arg("scale='min(1280,iw)':-2");
    }

    cmd.arg(&temp_output);
    hide_window(&mut cmd);

    let output = cmd.output().map_err(|e| format!("failed to run ffmpeg compression: {e}"))?;
    if !output.status.success() {
        let _ = std::fs::remove_file(&temp_output);
        let stderr = decode_utf8(&output.stderr);
        return Err(format!("ffmpeg compression failed: {stderr}"));
    }

    let final_path = input_path.with_extension("mp4");
    if final_path != input_path && input_path.exists() {
        let _ = std::fs::remove_file(input_path);
    }
    if let Err(_) = std::fs::rename(&temp_output, &final_path) {
        let _ = std::fs::copy(&temp_output, &final_path);
        let _ = std::fs::remove_file(&temp_output);
    }

    Ok(final_path)
}

pub fn convert_audio_to_mp3(input_path: &Path) -> Result<PathBuf, String> {
    if input_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("mp3"))
        .unwrap_or(false)
    {
        return Ok(input_path.to_path_buf());
    }

    let ffmpeg = resolve_binary_path("ffmpeg.exe")?;
    let output_path = input_path.with_extension("mp3");

    let mut cmd = Command::new(&ffmpeg);
    cmd.arg("-y")
        .arg("-i")
        .arg(input_path)
        .arg("-vn")
        .arg("-c:a")
        .arg("libmp3lame")
        .arg("-q:a")
        .arg("0")
        .arg(&output_path);
    hide_window(&mut cmd);

    let output = cmd
        .output()
        .map_err(|e| format!("failed to convert audio to mp3 with ffmpeg: {e}"))?;
    if !output.status.success() {
        let stderr = decode_utf8(&output.stderr);
        return Err(format!("ffmpeg mp3 conversion failed: {stderr}"));
    }

    if input_path.exists() && input_path != output_path {
        let _ = std::fs::remove_file(input_path);
    }

    Ok(output_path)
}

pub struct DownloadRequest<'a> {
    pub url: &'a str,
    pub format_id: &'a str,
    pub output_template: &'a str,
    pub trim: Option<(f64, f64)>,
    pub cookies_browser: Option<&'a str>,
    pub cookies_file: Option<&'a Path>,
    pub referer: Option<&'a str>,
    /// Extra CLI args (e.g. YouTube player_client fallback).
    pub extra_args: &'a [&'a str],
    pub audio_only: bool,
}

/// Expands format selectors so yt-dlp always prioritizes the original audio track
/// and avoids auto-dubbed/translated audio streams.
pub fn expand_format_selector(bare_format: &str) -> String {
    if bare_format == "target_20mb" {
        return "bv*[filesize_approx<=18M]+ba[format_note~='(?i)original'][filesize_approx<=2M]/bv*[filesize_approx<=18M]+ba[format_note!~='(?i)dub|doubl|translat'][filesize_approx<=2M]/bv*[filesize_approx<=18M]+ba[filesize_approx<=2M]/b[filesize_approx<=20M]/bv*[height<=720]+ba[format_note~='(?i)original']/bv*[height<=720]+ba[format_note!~='(?i)dub|doubl|translat']/bv*[height<=720]+ba/b[height<=720]/bv*+ba[format_note~='(?i)original']/bv*+ba[format_note!~='(?i)dub|doubl|translat']/bv*+ba/b".to_string();
    }
    if bare_format == "bv*+ba/b" {
        return "bv*+ba[format_note~='(?i)original']/bv*+ba[format_note!~='(?i)dub|doubl|translat']/bv*+ba/b".to_string();
    }
    if bare_format == "ba/b" {
        return "ba[format_note~='(?i)original']/ba[format_note!~='(?i)dub|doubl|translat']/ba/b".to_string();
    }
    if bare_format.ends_with("+ba/b") {
        let prefix = bare_format.trim_end_matches("+ba/b");
        return format!("{prefix}+ba[format_note~='(?i)original']/{prefix}+ba[format_note!~='(?i)dub|doubl|translat']/{prefix}+ba/b");
    }
    bare_format.to_string()
}

pub fn download(req: DownloadRequest) -> Result<Child, String> {
    let ytdlp = resolve_binary_path("yt-dlp.exe")?;
    let ffmpeg = resolve_binary_path("ffmpeg.exe")?;
    let ffmpeg_dir = ffmpeg
        .parent()
        .ok_or_else(|| "could not resolve ffmpeg.exe's parent directory".to_string())?;

    let mut command = Command::new(&ytdlp);
    apply_common_args(&mut command, req.cookies_browser, req.cookies_file);
    apply_site_workarounds(&mut command, req.url, req.referer);
    for arg in req.extra_args {
        command.arg(arg);
    }
    let (hint, bare_format) = crate::paths::decode_format_id(req.format_id);
    let format_arg = expand_format_selector(bare_format);
    command
        .arg("-f")
        .arg(&format_arg)
        .arg("-o")
        .arg(req.output_template)
        .arg("--newline")
        .arg("--ffmpeg-location")
        .arg(ffmpeg_dir);

    let is_audio = req.audio_only
        || hint == Some("son")
        || crate::paths::download_mode(req.format_id, false, None).starts_with("son");

    if is_audio {
        command
            .arg("-x")
            .arg("--audio-format")
            .arg("mp3")
            .arg("--audio-quality")
            .arg("0");
    }

    if let Some((start, end)) = req.trim {
        // Re-encode at cut points so A/V stay in sync (avoids muted start with copy-cut).
        command.arg("--force-keyframes-at-cuts");
        command.arg("--download-sections").arg(format!(
            "*{}-{}",
            seconds_to_section(start),
            seconds_to_section(end)
        ));
    }

    command.arg(req.url);
    command.stdout(Stdio::piped());
    command.stderr(Stdio::piped());
    hide_window(&mut command);

    command
        .spawn()
        .map_err(|e| format!("failed to spawn yt-dlp: {e}"))
}

pub fn list_formats(
    url: &str,
    cookies_browser: Option<&str>,
    cookies_file: Option<&Path>,
    referer: Option<&str>,
) -> Result<FormatsPayload, String> {
    let first = list_formats_once(url, cookies_browser, cookies_file, referer, &[]);
    if first.is_ok() {
        return first;
    }
    let first_err = first.unwrap_err();

    let had_cookies = cookies_file.is_some() || cookies_browser.is_some();
    let should_retry_no_cookies = cookies_file.is_some()
        || (cookies_browser.is_some() && (is_recoverable_cookie_error(&first_err) || is_youtube_url(url)));

    if had_cookies && should_retry_no_cookies {
        eprintln!("ytdlp: formats.list failed with cookies — retrying without cookies");
        if let Ok(payload) = list_formats_once(url, None, None, referer, &[]) {
            return Ok(payload);
        }
    }

    if is_youtube_decrypt_error(&first_err) || is_youtube_url(url) {
        eprintln!("ytdlp: formats.list fallback — retrying with youtube:player_client=android,tv");
        let extras = ["--extractor-args", "youtube:player_client=android,tv"];
        if let Ok(payload) = list_formats_once(url, None, None, referer, &extras) {
            return Ok(payload);
        }
        if cookies_file.is_some() {
            if let Ok(payload) = list_formats_once(url, None, cookies_file, referer, &extras) {
                return Ok(payload);
            }
        }
    }

    Err(first_err)
}

fn list_formats_once(
    url: &str,
    cookies_browser: Option<&str>,
    cookies_file: Option<&Path>,
    referer: Option<&str>,
    extra_args: &[&str],
) -> Result<FormatsPayload, String> {
    let ytdlp = resolve_binary_path("yt-dlp.exe")?;

    let mut command = Command::new(&ytdlp);
    apply_common_args(&mut command, cookies_browser, cookies_file);
    apply_site_workarounds(&mut command, url, referer);
    for arg in extra_args {
        command.arg(arg);
    }
    command.args(["-J", url]);

    let output = run_hidden(&mut command).map_err(|e| format!("failed to spawn yt-dlp: {e}"))?;

    if !output.status.success() {
        return Err(format_ytdlp_failure(&output));
    }

    let raw: Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("failed to parse yt-dlp JSON output: {e}"))?;

    parse_formats_payload(&raw)
}

#[derive(Clone, Debug)]
struct RawFormat {
    format_id: String,
    ext: String,
    height: Option<i64>,
    abr: Option<f64>,
    has_audio: bool,
    has_video: bool,
    is_original: bool,
    is_dubbed: bool,
    language_preference: Option<i64>,
}

fn parse_formats_payload(raw: &Value) -> Result<FormatsPayload, String> {
    let title = raw
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("Untitled")
        .to_string();
    let duration = raw.get("duration").and_then(Value::as_f64).unwrap_or(0.0);
    let thumbnail = raw
        .get("thumbnail")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let raw_formats: Vec<RawFormat> = raw
        .get("formats")
        .and_then(Value::as_array)
        .map(|list| list.iter().filter_map(raw_format_from_value).collect())
        .unwrap_or_default();

    let formats = curate_formats(&raw_formats);

    if formats.is_empty() {
        return Err("yt-dlp returned no usable formats for this URL".to_string());
    }

    Ok(FormatsPayload {
        title,
        duration,
        thumbnail,
        formats,
    })
}

/// Picks the best options for the popup:
/// - up to 3 with video+audio (progressive or video+best-audio merge)
/// - 1 best audio-only
/// - up to 3 video-only
fn curate_formats(raw: &[RawFormat]) -> Vec<VideoFormat> {
    let mut progressive: Vec<&RawFormat> = raw
        .iter()
        .filter(|f| f.has_video && f.has_audio)
        .collect();
    let mut video_only: Vec<&RawFormat> = raw
        .iter()
        .filter(|f| f.has_video && !f.has_audio)
        .collect();
    let mut audio_only: Vec<&RawFormat> = raw
        .iter()
        .filter(|f| f.has_audio && !f.has_video)
        .collect();

    // Prioritize original audio and strictly eliminate translations/dubs:
    // If any audio or progressive stream is identified as original, keep only original streams.
    // Otherwise, strip out any stream marked as dubbed/translated.
    let any_original = raw.iter().any(|f| f.has_audio && f.is_original);
    if any_original {
        progressive.retain(|f| f.is_original);
        audio_only.retain(|f| f.is_original);
    } else {
        progressive.retain(|f| !f.is_dubbed);
        audio_only.retain(|f| !f.is_dubbed);
    }

    progressive.sort_by(|a, b| b.height.unwrap_or(-1).cmp(&a.height.unwrap_or(-1)));
    video_only.sort_by(|a, b| b.height.unwrap_or(-1).cmp(&a.height.unwrap_or(-1)));
    audio_only.sort_by(|a, b| {
        let lp_cmp = b
            .language_preference
            .unwrap_or(0)
            .cmp(&a.language_preference.unwrap_or(0));
        if lp_cmp != std::cmp::Ordering::Equal {
            return lp_cmp;
        }
        b.abr
            .unwrap_or(0.0)
            .partial_cmp(&a.abr.unwrap_or(0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    dedup_by_height(&mut progressive);
    dedup_by_height(&mut video_only);

    let best_audio = audio_only.first().copied();

    let mut with_sound: Vec<VideoFormat> = Vec::new();
    let mut used_heights = std::collections::HashSet::new();

    for f in progressive.iter().take(3) {
        if let Some(h) = f.height {
            used_heights.insert(h);
        }
        with_sound.push(to_video_format(f, false));
    }

    if with_sound.len() < 3 {
        if let Some(audio) = best_audio {
            for v in video_only.iter() {
                if with_sound.len() >= 3 {
                    break;
                }
                if let Some(h) = v.height {
                    if !used_heights.insert(h) {
                        continue;
                    }
                }
                with_sound.push(VideoFormat {
                    format_id: crate::paths::encode_format_id(
                        &format!("{}+{}", v.format_id, audio.format_id),
                        true,
                        true,
                    ),
                    label: match v.height {
                        Some(h) => format!("{h}p {}+audio", v.ext),
                        None => format!("{}+audio", v.ext),
                    },
                    ext: "mp4".to_string(),
                    height: v.height,
                    has_audio: true,
                    has_video: true,
                });
            }
        }
    }

    // Sites like Twitter often expose only video tracks in -J; fall back to yt-dlp selectors
    // that merge best video + best audio at download time.
    if with_sound.is_empty() && !video_only.is_empty() {
        for v in video_only.iter().take(3) {
            let (format_id, label) = match v.height {
                Some(h) => (
                    format!(
                        "bv*[height<={h}]+ba[format_note~='(?i)original']/bv*[height<={h}]+ba[format_note!~='(?i)dub|doubl|translat']/bv*[height<={h}]+ba/b"
                    ),
                    format!("{h}p avec son"),
                ),
                None => (
                    "bv*+ba[format_note~='(?i)original']/bv*+ba[format_note!~='(?i)dub|doubl|translat']/bv*+ba/b".to_string(),
                    "Meilleure qualité avec son".to_string(),
                ),
            };
            with_sound.push(VideoFormat {
                format_id: crate::paths::encode_format_id(&format_id, true, true),
                label,
                ext: "mp4".to_string(),
                height: v.height,
                has_audio: true,
                has_video: true,
            });
        }
    }

    if with_sound.is_empty() {
        with_sound.push(VideoFormat {
            format_id: crate::paths::encode_format_id(
                "bv*+ba[format_note~='(?i)original']/bv*+ba[format_note!~='(?i)dub|doubl|translat']/bv*+ba/b",
                true,
                true,
            ),
            label: "Meilleure qualité avec son".to_string(),
            ext: "mp4".to_string(),
            height: None,
            has_audio: true,
            has_video: true,
        });
    }

    with_sound.push(VideoFormat {
        format_id: crate::paths::encode_format_id("target_20mb", true, true),
        label: "≤ 20 Mo mp4".to_string(),
        ext: "mp4".to_string(),
        height: None,
        has_audio: true,
        has_video: true,
    });

    let mut out = with_sound;

    if let Some(audio) = best_audio {
        out.push(to_video_format(audio, true));
    } else {
        out.push(VideoFormat {
            format_id: crate::paths::encode_format_id(
                "ba[format_note~='(?i)original']/ba[format_note!~='(?i)dub|doubl|translat']/ba/b",
                false,
                true,
            ),
            label: "Meilleur audio seul (mp3)".to_string(),
            ext: "mp3".to_string(),
            height: None,
            has_audio: true,
            has_video: false,
        });
    }

    for v in video_only.iter().take(3) {
        out.push(to_video_format(v, false));
    }

    out
}

fn dedup_by_height(list: &mut Vec<&RawFormat>) {
    let mut seen = std::collections::HashSet::new();
    list.retain(|f| match f.height {
        Some(h) => seen.insert(h),
        None => true,
    });
}

fn to_video_format(f: &RawFormat, prefer_audio_label: bool) -> VideoFormat {
    let is_audio_only = !f.has_video && f.has_audio;
    let label = if f.has_video && f.has_audio {
        match f.height {
            Some(h) => format!("{h}p {}", f.ext),
            None => format!("video+audio {}", f.ext),
        }
    } else if f.has_video {
        match f.height {
            Some(h) => format!("{h}p {} (video only)", f.ext),
            None => format!("video {}", f.ext),
        }
    } else if prefer_audio_label || is_audio_only {
        match f.abr {
            Some(abr) if abr > 0.0 => format!("audio {abr:.0}kbps mp3"),
            _ => "audio mp3".to_string(),
        }
    } else {
        f.ext.clone()
    };

    let ext = if is_audio_only || prefer_audio_label {
        "mp3".to_string()
    } else {
        f.ext.clone()
    };

    VideoFormat {
        format_id: crate::paths::encode_format_id(&f.format_id, f.has_video, f.has_audio),
        label,
        ext,
        height: f.height,
        has_audio: f.has_audio,
        has_video: f.has_video,
    }
}

fn raw_format_from_value(value: &Value) -> Option<RawFormat> {
    let format_id = value.get("format_id").and_then(Value::as_str)?.to_string();
    let ext = value
        .get("ext")
        .and_then(Value::as_str)
        .unwrap_or("mp4")
        .to_string();

    if ext == "mhtml" {
        return None;
    }

    let vcodec = value.get("vcodec").and_then(Value::as_str).unwrap_or("none");
    let acodec = value.get("acodec").and_then(Value::as_str).unwrap_or("none");
    let has_video = !vcodec.is_empty() && vcodec != "none";
    let has_audio = !acodec.is_empty() && acodec != "none";

    if !has_video && !has_audio {
        return None;
    }

    let format_note = value
        .get("format_note")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();

    let xtags = value
        .get("xtags")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();

    let language_preference = value.get("language_preference").and_then(Value::as_i64);

    let is_original = format_note.contains("original")
        || xtags.contains("acont=original")
        || language_preference.map(|lp| lp > 0).unwrap_or(false);

    let is_dubbed = format_note.contains("dub")
        || format_note.contains("doubl")
        || format_note.contains("translat")
        || format_note.contains("traduct")
        || format_note.contains("description")
        || format_note.contains("descriptive")
        || xtags.contains("acont=dubbed")
        || language_preference.map(|lp| lp < -1).unwrap_or(false);

    Some(RawFormat {
        format_id,
        ext,
        height: value.get("height").and_then(Value::as_i64),
        abr: value.get("abr").and_then(Value::as_f64),
        has_audio,
        has_video,
        is_original,
        is_dubbed,
        language_preference,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dpapi_is_cookie_error_not_youtube() {
        let err = "ERROR: Failed to decrypt with DPAPI. See https://github.com/yt-dlp/yt-dlp/issues/10927";
        assert!(is_recoverable_cookie_error(err));
        assert!(!is_youtube_decrypt_error(err));
        let msg = humanize_ytdlp_error(err);
        assert!(msg.to_ascii_lowercase().contains("cookie"));
        assert!(!msg.contains("YouTube bloque"));
        assert!(!msg.contains("DPAPI"));
    }

    #[test]
    fn nsig_is_youtube_not_cookie() {
        let err = "ERROR: nsig extraction failed: Some error";
        assert!(!is_recoverable_cookie_error(err));
        assert!(is_youtube_decrypt_error(err));
    }

    #[test]
    fn parse_ffmpeg_duration_works() {
        let stderr = "Input #0, mov,mp4...\n  Duration: 00:02:15.30, start: 0.000000, bitrate: 1240 kb/s\n";
        let d = parse_ffmpeg_duration(stderr).unwrap();
        assert!((d - 135.30).abs() < 0.001);
    }

    #[test]
    fn audio_format_is_always_mp3() {
        let raw = RawFormat {
            format_id: "251".to_string(),
            ext: "webm".to_string(),
            height: None,
            abr: Some(128.0),
            has_audio: true,
            has_video: false,
            is_original: false,
            is_dubbed: false,
            language_preference: None,
        };
        let vf = to_video_format(&raw, true);
        assert_eq!(vf.ext, "mp3");
        assert_eq!(vf.label, "audio 128kbps mp3");
        assert!(vf.format_id.contains("son"));
    }

    #[test]
    fn curate_formats_prefers_original_audio_over_translations() {
        let raw = vec![
            RawFormat {
                format_id: "137".to_string(),
                ext: "mp4".to_string(),
                height: Some(1080),
                abr: None,
                has_audio: false,
                has_video: true,
                is_original: false,
                is_dubbed: false,
                language_preference: None,
            },
            RawFormat {
                format_id: "251-fr".to_string(),
                ext: "webm".to_string(),
                height: None,
                abr: Some(128.0),
                has_audio: true,
                has_video: false,
                is_original: false,
                is_dubbed: true,
                language_preference: Some(-10),
            },
            RawFormat {
                format_id: "251-en".to_string(),
                ext: "webm".to_string(),
                height: None,
                abr: Some(128.0),
                has_audio: true,
                has_video: false,
                is_original: true,
                is_dubbed: false,
                language_preference: Some(10),
            },
            RawFormat {
                format_id: "251-es".to_string(),
                ext: "webm".to_string(),
                height: None,
                abr: Some(128.0),
                has_audio: true,
                has_video: false,
                is_original: false,
                is_dubbed: true,
                language_preference: Some(-10),
            },
        ];

        let curated = curate_formats(&raw);

        // 1080p video must be paired with original audio 251-en, never 251-fr or 251-es
        let combo_1080 = curated.iter().find(|f| f.height == Some(1080)).unwrap();
        assert!(
            combo_1080.format_id.contains("251-en"),
            "expected 1080p to be merged with 251-en, got {}",
            combo_1080.format_id
        );
        assert!(!combo_1080.format_id.contains("251-fr"));

        // Audio-only option must also be 251-en
        let audio_only = curated.iter().find(|f| !f.has_video && f.has_audio).unwrap();
        assert!(
            audio_only.format_id.contains("251-en"),
            "expected audio-only format to be 251-en, got {}",
            audio_only.format_id
        );
        assert!(!audio_only.format_id.contains("251-fr"));
    }

    #[test]
    fn expand_format_selector_injects_original_preference() {
        let expanded = expand_format_selector("bv*+ba/b");
        assert!(expanded.contains("format_note~='(?i)original'"));
        assert!(expanded.contains("format_note!~='(?i)dub|doubl|translat'"));

        let expanded_audio = expand_format_selector("ba/b");
        assert!(expanded_audio.contains("format_note~='(?i)original'"));

        let pass_through = expand_format_selector("137+251");
        assert_eq!(pass_through, "137+251");
    }
}
