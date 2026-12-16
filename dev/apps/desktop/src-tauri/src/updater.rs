//! Silent automatic updater for LiMBo and its open-source dependencies
//! (`yt-dlp/yt-dlp`, `GyanD/codexffmpeg`, and `t12lve/LiMBo`) via GitHub Releases.

use std::io::Read;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::job_runner::{JobRunner, RepaintCallback};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const CHECK_INTERVAL_SECS: u64 = 12 * 60 * 60; // 12 hours
const USER_AGENT: &str = "LiMBo-Updater/0.4.0";

const REPO_LIMBO: &str = "t12lve/LiMBo";
const REPO_YTDLP: &str = "yt-dlp/yt-dlp";
const REPO_FFMPEG: &str = "GyanD/codexffmpeg";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpdateStateFile {
    pub last_check_epoch: u64,
    pub ytdlp_tag: Option<String>,
    pub ffmpeg_tag: Option<String>,
    pub limbo_latest_tag: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct UpdateStatus {
    pub checking: bool,
    pub last_message: String,
    pub limbo_version: String,
    pub limbo_latest: Option<String>,
    pub ytdlp_version: Option<String>,
    pub ffmpeg_version: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GhRelease {
    tag_name: String,
    assets: Vec<GhAsset>,
}

#[derive(Debug, Deserialize)]
struct GhAsset {
    name: String,
    browser_download_url: String,
}

static UPDATING: AtomicBool = AtomicBool::new(false);

fn app_local_dir() -> Option<PathBuf> {
    dirs::data_local_dir().map(|d| d.join("com.limbo.desktop"))
}

fn user_bin_dir() -> Option<PathBuf> {
    app_local_dir().map(|d| d.join("bin"))
}

fn state_file_path() -> Option<PathBuf> {
    app_local_dir().map(|d| d.join("update_state.json"))
}

fn load_state() -> UpdateStateFile {
    let Some(path) = state_file_path() else {
        return UpdateStateFile::default();
    };
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_state(state: &UpdateStateFile) {
    let Some(path) = state_file_path() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(state) {
        let _ = std::fs::write(path, json);
    }
}

fn now_epoch() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Parses semver-like `v0.4.0` / `0.4.0` into `(major, minor, patch)` for comparison.
fn parse_semver(tag: &str) -> Option<(u64, u64, u64)> {
    let clean = tag.trim().trim_start_matches('v');
    let mut parts = clean.split('.').map(|p| {
        p.split(|c: char| !c.is_ascii_digit())
            .next()
            .and_then(|n| n.parse::<u64>().ok())
    });
    Some((parts.next()??, parts.next()??, parts.next().unwrap_or(Some(0))?))
}

fn read_ytdlp_version(bin: &Path) -> Option<String> {
    if !bin.is_file() {
        return None;
    }
    let mut cmd = Command::new(bin);
    cmd.arg("--version");
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if ver.is_empty() {
        None
    } else {
        Some(ver)
    }
}

pub fn initial_status() -> UpdateStatus {
    let st = load_state();
    let ytdlp_ver = user_bin_dir()
        .map(|d| d.join("yt-dlp.exe"))
        .and_then(|p| read_ytdlp_version(&p))
        .or(st.ytdlp_tag);
    UpdateStatus {
        checking: false,
        last_message: "Surveillance GitHub active (toutes les 12 h)".into(),
        limbo_version: env!("CARGO_PKG_VERSION").to_string(),
        limbo_latest: st.limbo_latest_tag,
        ytdlp_version: ytdlp_ver,
        ffmpeg_version: st.ffmpeg_tag,
    }
}

/// Spawns the periodic background monitor (4s after launch, then every 12h).
pub fn spawn_background_monitor(
    runner: Arc<JobRunner>,
    status: Arc<Mutex<UpdateStatus>>,
    on_update: RepaintCallback,
    on_self_update_exit: Arc<dyn Fn() + Send + Sync>,
) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(4)).await;
        loop {
            run_check_if_due(
                false,
                runner.clone(),
                status.clone(),
                on_update.clone(),
                on_self_update_exit.clone(),
            )
            .await;
            tokio::time::sleep(Duration::from_secs(CHECK_INTERVAL_SECS)).await;
        }
    });
}

/// Triggers an immediate silent check (e.g., from Settings or after a YouTube error).
pub fn trigger_check_now(
    force: bool,
    runner: Arc<JobRunner>,
    status: Arc<Mutex<UpdateStatus>>,
    on_update: RepaintCallback,
    on_self_update_exit: Arc<dyn Fn() + Send + Sync>,
) {
    tokio::spawn(async move {
        run_check_if_due(force, runner, status, on_update, on_self_update_exit).await;
    });
}

async fn run_check_if_due(
    force: bool,
    runner: Arc<JobRunner>,
    status: Arc<Mutex<UpdateStatus>>,
    on_update: RepaintCallback,
    on_self_update_exit: Arc<dyn Fn() + Send + Sync>,
) {
    if UPDATING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }

    struct ResetGuard;
    impl Drop for ResetGuard {
        fn drop(&mut self) {
            UPDATING.store(false, Ordering::SeqCst);
        }
    }
    let _guard = ResetGuard;

    let mut state = load_state();
    let now = now_epoch();
    if !force && now.saturating_sub(state.last_check_epoch) < CHECK_INTERVAL_SECS {
        return;
    }

    {
        let mut st = status.lock().unwrap();
        st.checking = true;
        st.last_message = "Vérification des dépôts GitHub...".into();
    }
    on_update();

    let client = match reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(120))
        .build()
    {
        Ok(c) => c,
        Err(err) => {
            set_status_done(&status, &on_update, format!("Erreur réseau: {err}"));
            return;
        }
    };

    let mut updated_parts: Vec<String> = Vec::new();

    // 1. yt-dlp/yt-dlp
    if let Ok(Some(tag)) = update_ytdlp(&client, &runner).await {
        state.ytdlp_tag = Some(tag.clone());
        status.lock().unwrap().ytdlp_version = Some(tag.clone());
        updated_parts.push(format!("yt-dlp {tag}"));
    }

    // 2. GyanD/codexffmpeg (ffmpeg.exe)
    if let Ok(Some(tag)) = update_ffmpeg(&client, state.ffmpeg_tag.as_deref(), &runner).await {
        state.ffmpeg_tag = Some(tag.clone());
        status.lock().unwrap().ffmpeg_version = Some(tag.clone());
        updated_parts.push(format!("ffmpeg {tag}"));
    }

    // 3. t12lve/LiMBo (self-update via silent NSIS installer)
    match check_and_apply_limbo_update(&client, &runner).await {
        Ok((latest_tag, installing)) => {
            state.limbo_latest_tag = Some(latest_tag.clone());
            status.lock().unwrap().limbo_latest = Some(latest_tag);
            if installing {
                state.last_check_epoch = now_epoch();
                save_state(&state);
                set_status_done(
                    &status,
                    &on_update,
                    "Mise à jour de LiMBo en cours...".into(),
                );
                on_self_update_exit();
                return;
            }
        }
        Err(err) => {
            eprintln!("[LiMBo updater] self-update check failed: {err}");
        }
    }

    state.last_check_epoch = now_epoch();
    save_state(&state);

    let msg = if updated_parts.is_empty() {
        "Tout est à jour (LiMBo, yt-dlp, ffmpeg).".into()
    } else {
        format!("Mis à jour silencieusement : {}", updated_parts.join(", "))
    };
    set_status_done(&status, &on_update, msg);
}

fn set_status_done(
    status: &Arc<Mutex<UpdateStatus>>,
    on_update: &RepaintCallback,
    msg: String,
) {
    {
        let mut st = status.lock().unwrap();
        st.checking = false;
        st.last_message = msg;
    }
    on_update();
}

async fn fetch_latest_release(client: &reqwest::Client, repo: &str) -> anyhow::Result<GhRelease> {
    let url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let resp = client.get(url).send().await?.error_for_status()?;
    Ok(resp.json::<GhRelease>().await?)
}

async fn download_to_file(client: &reqwest::Client, url: &str, dest: &Path) -> anyhow::Result<()> {
    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let resp = client.get(url).send().await?.error_for_status()?;
    let bytes = resp.bytes().await?;
    tokio::fs::write(dest, &bytes).await?;
    Ok(())
}

async fn update_ytdlp(client: &reqwest::Client, runner: &JobRunner) -> anyhow::Result<Option<String>> {
    let Some(bin_dir) = user_bin_dir() else {
        return Ok(None);
    };
    tokio::fs::create_dir_all(&bin_dir).await?;
    let dest = bin_dir.join("yt-dlp.exe");
    let current_ver = read_ytdlp_version(&dest);

    let release = fetch_latest_release(client, REPO_YTDLP).await?;
    if current_ver.as_deref() == Some(release.tag_name.as_str()) {
        return Ok(None);
    }

    let Some(asset) = release.assets.iter().find(|a| a.name.eq_ignore_ascii_case("yt-dlp.exe")) else {
        return Ok(None);
    };

    let tmp = bin_dir.join("yt-dlp.exe.new");
    download_to_file(client, &asset.browser_download_url, &tmp).await?;

    // Wait briefly if a job is actively using yt-dlp.exe before swapping.
    for _ in 0..30 {
        if runner.is_idle() {
            break;
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    if !runner.is_idle() {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Ok(None);
    }

    let old = bin_dir.join("yt-dlp.exe.old");
    let _ = tokio::fs::remove_file(&old).await;
    if dest.exists() {
        let _ = tokio::fs::rename(&dest, &old).await;
    }
    tokio::fs::rename(&tmp, &dest).await?;
    let _ = tokio::fs::remove_file(&old).await;
    Ok(Some(release.tag_name))
}

async fn update_ffmpeg(
    client: &reqwest::Client,
    current_tag: Option<&str>,
    runner: &JobRunner,
) -> anyhow::Result<Option<String>> {
    let Some(bin_dir) = user_bin_dir() else {
        return Ok(None);
    };
    tokio::fs::create_dir_all(&bin_dir).await?;
    let dest = bin_dir.join("ffmpeg.exe");

    let release = fetch_latest_release(client, REPO_FFMPEG).await?;
    if dest.is_file() && current_tag == Some(release.tag_name.as_str()) {
        return Ok(None);
    }

    let Some(asset) = release
        .assets
        .iter()
        .find(|a| a.name.contains("essentials_build") && a.name.ends_with(".zip"))
    else {
        return Ok(None);
    };

    let zip_path = bin_dir.join("ffmpeg-update.zip");
    download_to_file(client, &asset.browser_download_url, &zip_path).await?;

    let tmp_exe = bin_dir.join("ffmpeg.exe.new");
    let zip_clone = zip_path.clone();
    let tmp_clone = tmp_exe.clone();
    let extract_res = tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        let file = std::fs::File::open(&zip_clone)?;
        let mut archive = zip::ZipArchive::new(file)?;
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i)?;
            if entry.name().ends_with("/bin/ffmpeg.exe") || entry.name().eq_ignore_ascii_case("ffmpeg.exe") {
                let mut buf = Vec::new();
                entry.read_to_end(&mut buf)?;
                std::fs::write(&tmp_clone, &buf)?;
                return Ok(());
            }
        }
        anyhow::bail!("ffmpeg.exe not found in archive")
    })
    .await?;

    let _ = tokio::fs::remove_file(&zip_path).await;
    extract_res?;

    for _ in 0..30 {
        if runner.is_idle() {
            break;
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    if !runner.is_idle() {
        let _ = tokio::fs::remove_file(&tmp_exe).await;
        return Ok(None);
    }

    let old = bin_dir.join("ffmpeg.exe.old");
    let _ = tokio::fs::remove_file(&old).await;
    if dest.exists() {
        let _ = tokio::fs::rename(&dest, &old).await;
    }
    tokio::fs::rename(&tmp_exe, &dest).await?;
    let _ = tokio::fs::remove_file(&old).await;
    Ok(Some(release.tag_name))
}

async fn check_and_apply_limbo_update(
    client: &reqwest::Client,
    runner: &JobRunner,
) -> anyhow::Result<(String, bool)> {
    let release = fetch_latest_release(client, REPO_LIMBO).await?;
    let current = parse_semver(env!("CARGO_PKG_VERSION")).unwrap_or((0, 0, 0));
    let remote = parse_semver(&release.tag_name).unwrap_or((0, 0, 0));

    if remote <= current {
        return Ok((release.tag_name, false));
    }

    let Some(asset) = release
        .assets
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case("LiMBo-Installer.exe"))
    else {
        return Ok((release.tag_name, false));
    };

    if !runner.is_idle() {
        return Ok((release.tag_name, false));
    }

    let Some(base_dir) = app_local_dir() else {
        return Ok((release.tag_name, false));
    };
    let updates_dir = base_dir.join("updates");
    tokio::fs::create_dir_all(&updates_dir).await?;
    let installer_path = updates_dir.join("LiMBo-Installer.exe");
    download_to_file(client, &asset.browser_download_url, &installer_path).await?;

    // Launch NSIS installer silently (/S); it kills any running limbo-desktop.exe, updates, and relaunches.
    let mut cmd = Command::new(&installer_path);
    cmd.arg("/S");
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.spawn()?;

    Ok((release.tag_name, true))
}
