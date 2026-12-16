//! Job queue + lifecycle for `download.create` / `job.cancel`.
//!
//! Mirrors `@limbo/shared`'s `JobSnapshot`/`JobPhase` (`packages/shared/src/types.ts`) and the
//! `job.created` / `job.progress` / `job.done` / `job.error` / `jobs.snapshot` server messages
//! (`packages/shared/src/messages.ts`) so `ws_server.rs` can serialize `JobRunner` output directly.
//!
//! One job runs at a time (`RunnerState::active_id`); additional `download.create` calls are
//! queued FIFO and picked up by `dispatch_loop` as soon as the active job finishes. Phases follow
//! `queued -> fetching_meta -> downloading -> (merging|trimming) -> done|error`. `merging`/
//! `trimming` are best-effort, inferred from yt-dlp's stdout markers (see `handle_progress_line`),
//! since yt-dlp performs both internally within the same process.

use std::collections::VecDeque;
use std::process::Child;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Notify;

use crate::config::AppConfig;
use crate::progress_parse;
use crate::ws_server::JobEventSender;
use crate::ytdlp;

pub type RepaintCallback = Arc<dyn Fn() + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum JobPhase {
    Queued,
    FetchingMeta,
    Downloading,
    Merging,
    Trimming,
    Done,
    Error,
}

#[derive(Debug, Clone, Copy, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TrimRange {
    pub start_sec: f64,
    pub end_sec: f64,
}

#[derive(Debug, Clone, Serialize, ts_rs::TS)]
#[ts(export, optional_fields)]
pub struct JobSnapshot {
    pub id: String,
    pub url: String,
    pub title: String,
    pub phase: JobPhase,
    pub percent: f64,
    pub speed: String,
    pub eta: String,
    /// Present only when `phase` is `error`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Absolute path of the finished file — present only when `phase` is `done`.
    #[serde(rename = "outputPath", skip_serializing_if = "Option::is_none")]
    pub output_path: Option<String>,
    /// Download mode used in the filename: `combo | son | video | *_trimmed`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
}

struct QueuedJob {
    id: String,
    url: String,
    format_id: String,
    trim: Option<TrimRange>,
    /// Netscape cookie jar contents from the extension (preferred while the browser stays open).
    cookies: Option<String>,
    /// Optional HTTP Referer required by streaming CDNs (LuluStream, DoodStream, Vidara, StreamCash, HLS).
    referer: Option<String>,
    /// `(has_video, has_audio)` when known — used for output filename mode.
    caps: Option<(bool, bool)>,
}

struct RunnerState {
    /// Every job created this session, in creation order (queued, active, and finished).
    jobs: Vec<JobSnapshot>,
    queue: VecDeque<QueuedJob>,
    active_id: Option<String>,
    active_child: Option<Child>,
    active_cancelled: bool,
}

pub struct JobRunner {
    state: Mutex<RunnerState>,
    events: JobEventSender,
    config: Arc<Mutex<AppConfig>>,
    notify: Notify,
    on_update: RepaintCallback,
}

impl JobRunner {
    /// Builds the runner and spawns its dispatcher loop on the current tokio runtime.
    pub fn new(
        events: JobEventSender,
        config: Arc<Mutex<AppConfig>>,
        on_update: RepaintCallback,
    ) -> Arc<JobRunner> {
        let runner = Arc::new(JobRunner {
            state: Mutex::new(RunnerState {
                jobs: Vec::new(),
                queue: VecDeque::new(),
                active_id: None,
                active_child: None,
                active_cancelled: false,
            }),
            events,
            config,
            notify: Notify::new(),
            on_update,
        });

        let dispatcher = runner.clone();
        tokio::spawn(async move {
            dispatcher.dispatch_loop().await;
        });

        runner
    }

    pub fn is_idle(&self) -> bool {
        let state = self.state.lock().unwrap();
        state.active_id.is_none() && state.queue.is_empty()
    }

    /// Browser name for yt-dlp cookies, if configured (`auto` resolves at call time).
    pub fn cookies_browser(&self) -> Option<String> {
        let cfg = self.config.lock().unwrap();
        crate::browser_detect::resolve_cookies_browser(&cfg.cookies_browser)
    }

    /// Default quality preference for extension preselect (`best_image` | `best_sound`).
    pub fn default_quality(&self) -> String {
        let q = self.config.lock().unwrap().default_quality.clone();
        if q == "best_sound" {
            "best_sound".into()
        } else {
            "best_image".into()
        }
    }

    /// All known jobs for a freshly (re)connected client's `jobs.snapshot`.
    pub fn snapshot(&self) -> Vec<JobSnapshot> {
        self.state.lock().unwrap().jobs.clone()
    }

    /// Removes completed and failed jobs from the session list, keeping queued/active jobs.
    pub fn clear_finished(&self) -> Vec<JobSnapshot> {
        let remaining = {
            let mut state = self.state.lock().unwrap();
            state
                .jobs
                .retain(|j| !matches!(j.phase, JobPhase::Done | JobPhase::Error));
            state.jobs.clone()
        };
        self.broadcast(json!({ "type": "jobs.snapshot", "jobs": remaining }));
        remaining
    }

    /// Queues a new download, broadcasts `job.created`, and wakes the dispatcher. Returns the
    /// generated job id.
    pub fn create_download(
        &self,
        url: String,
        format_id: String,
        trim: Option<TrimRange>,
        cookies: Option<String>,
        referer: Option<String>,
        caps: Option<(bool, bool)>,
    ) -> String {
        let format_id = normalize_job_format_id(format_id, caps);
        let caps = caps.or_else(|| {
            let mode = crate::paths::download_mode(&format_id, false, None);
            match mode.as_str() {
                "son" => Some((false, true)),
                "video" => Some((true, false)),
                "combo" => Some((true, true)),
                _ => None,
            }
        });
        let id = uuid::Uuid::new_v4().to_string();
        let snapshot = JobSnapshot {
            id: id.clone(),
            url: url.clone(),
            title: String::new(),
            phase: JobPhase::Queued,
            percent: 0.0,
            speed: String::new(),
            eta: String::new(),
            error: None,
            output_path: None,
            mode: None,
        };

        {
            let mut state = self.state.lock().unwrap();
            state.jobs.push(snapshot.clone());
            state.queue.push_back(QueuedJob {
                id: id.clone(),
                url,
                format_id,
                trim,
                cookies,
                referer,
                caps,
            });
        }

        self.broadcast(json!({ "type": "job.created", "job": snapshot }));
        self.emit_job_updated(&snapshot);
        self.notify.notify_one();
        id
    }

    /// Rejects a `download.create` request that failed server-side validation (see
    /// `crate::validate`): records a single job already in the `Error` phase — so the requester
    /// sees *why* it was refused — without ever pushing it onto `queue`/running yt-dlp. Broadcasts
    /// only `job.error` (no `job.created`), returning the synthetic job's id.
    pub fn reject_download(&self, url: String, error: String) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let friendly = ytdlp::humanize_ytdlp_error(&error);
        let snapshot = JobSnapshot {
            id: id.clone(),
            url,
            title: String::new(),
            phase: JobPhase::Error,
            percent: 0.0,
            speed: String::new(),
            eta: String::new(),
            error: Some(friendly),
            output_path: None,
            mode: None,
        };

        self.state.lock().unwrap().jobs.push(snapshot.clone());
        self.broadcast(json!({ "type": "job.error", "job": snapshot }));
        self.emit_job_updated(&snapshot);
        id
    }

    /// Kills the child process if `id` is the active job (its `.part` files are cleaned up by
    /// `run_job` once the killed process exits), or removes it from the queue if still pending.
    pub fn cancel(&self, id: &str) {
        let mut state = self.state.lock().unwrap();

        if state.active_id.as_deref() == Some(id) {
            if let Some(child) = state.active_child.as_mut() {
                kill_process_tree(child);
            }
            state.active_cancelled = true;
            return;
        }

        let before = state.queue.len();
        state.queue.retain(|job| job.id != id);
        let was_queued = state.queue.len() != before;
        drop(state);

        if was_queued {
            self.finish_error(id, "cancelled".to_string());
        }
    }

    /// Kills the currently active child process tree, if any, and marks the active job as
    /// cancelled. Called on app exit (`RunEvent::Exit`) so a yt-dlp/ffmpeg pair doesn't outlive
    /// LiMBo, keep running invisibly, and hold the partial output file open.
    ///
    /// Best-effort and non-blocking: the dispatcher loop is torn down with the runtime, so the
    /// authoritative `.part` cleanup performed by `run_job` may not run — `kill_process_tree`
    /// still terminates yt-dlp/ffmpeg, which is the part that matters after exit.
    pub fn shutdown(&self) {
        let mut state = self.state.lock().unwrap();
        if let Some(child) = state.active_child.as_mut() {
            kill_process_tree(child);
        }
        state.active_cancelled = true;
    }

    fn broadcast(&self, value: Value) {
        let _ = self.events.send(value.to_string());
    }

    /// Notifies the native UI to repaint when a job changes.
    fn emit_job_updated(&self, _snapshot: &JobSnapshot) {
        (self.on_update)();
    }

    fn update_job<F: FnOnce(&mut JobSnapshot)>(&self, id: &str, f: F) -> Option<JobSnapshot> {
        let mut state = self.state.lock().unwrap();
        let job = state.jobs.iter_mut().find(|job| job.id == id)?;
        f(job);
        Some(job.clone())
    }

    fn finish_error(&self, id: &str, error: String) {
        eprintln!("[LiMBo] job {id} error (raw): {error}");
        let friendly = ytdlp::humanize_ytdlp_error(&error);
        if let Some(snapshot) = self.update_job(id, |job| {
            job.phase = JobPhase::Error;
            job.error = Some(friendly);
        }) {
            self.broadcast(json!({ "type": "job.error", "job": snapshot }));
            self.emit_job_updated(&snapshot);
        }
    }

    async fn dispatch_loop(self: Arc<Self>) {
        loop {
            let next = {
                let mut state = self.state.lock().unwrap();
                if state.active_id.is_some() {
                    None
                } else {
                    state.queue.pop_front()
                }
            };

            let Some(job) = next else {
                self.notify.notified().await;
                continue;
            };

            {
                let mut state = self.state.lock().unwrap();
                state.active_id = Some(job.id.clone());
                state.active_cancelled = false;
            }

            self.clone().run_job(job).await;

            let queue_empty = {
                let mut state = self.state.lock().unwrap();
                state.active_id = None;
                state.active_child = None;
                state.queue.is_empty()
            };

            if queue_empty {
                let (action, sound) = {
                    let cfg = self.config.lock().unwrap();
                    (cfg.post_queue_action, cfg.sound_on_finish)
                };
                if sound {
                    crate::sound::play_finish_sound();
                }
                (self.on_update)();
                if action != crate::config::PostQueueAction::None {
                    if let Err(err) = crate::power::run_post_queue_action(action) {
                        eprintln!("post_queue_action failed: {err}");
                    }
                }
            }
        }
    }

    async fn run_job(self: Arc<Self>, job: QueuedJob) {
        let QueuedJob {
            id,
            url,
            format_id,
            trim,
            cookies,
            referer,
            caps,
        } = job;

        self.set_phase(&id, JobPhase::FetchingMeta);

        let cookies_file = cookies
            .as_ref()
            .filter(|c| !c.trim().is_empty())
            .and_then(|c| ytdlp::write_cookies_file(c).ok());

        let browser = self.cookies_browser();
        let use_browser = cookies_file.is_none();

        let meta_url = url.clone();
        let meta_browser = if use_browser { browser.clone() } else { None };
        let meta_cookies_path = cookies_file.clone();
        let meta_referer = referer.clone();
        let meta_result = tokio::task::spawn_blocking(move || {
            ytdlp::fetch_meta_resilient(
                &meta_url,
                meta_browser.as_deref(),
                meta_cookies_path.as_deref(),
                meta_referer.as_deref(),
            )
        })
        .await
        .unwrap_or_else(|join_err| Err(format!("internal error: {join_err}")));

        let (meta, strategy) = match meta_result {
            Ok(pair) => pair,
            Err(error) => {
                if let Some(path) = &cookies_file {
                    let _ = std::fs::remove_file(path);
                }
                self.finish_error(&id, error);
                return;
            }
        };
        self.update_job(&id, |job| job.title = meta.title.clone());

        // Prefer the strategy that succeeded for meta (may have dropped cookies
        // or switched YouTube player client) so download doesn't re-hit the same failure.
        let download_browser = strategy.cookies_browser.clone();
        let download_extra_args = strategy.extra_args.clone();
        let download_use_cookies_file = strategy.use_cookies_file;

        let output_root = match self.config.lock().unwrap().output_dir.clone() {
            Some(dir) if !dir.trim().is_empty() => dir,
            _ => {
                self.finish_error(&id, "no output directory configured".to_string());
                return;
            }
        };

        let platform = crate::paths::normalize_platform(&meta.extractor);
        let mode = crate::paths::download_mode(&format_id, trim.is_some(), caps);
        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
        let sub = crate::paths::job_subdir(&platform, &meta.title, &meta.id);
        let job_dir_path = crate::paths::job_dir(std::path::Path::new(&output_root), &sub);
        if let Err(err) = std::fs::create_dir_all(&job_dir_path) {
            self.finish_error(&id, format!("failed to create job directory: {err}"));
            return;
        }
        let job_dir = job_dir_path.to_string_lossy().to_string();

        let mut stem = crate::paths::output_filename_stem(&meta.title, &stamp, &mode, None);
        let collision = job_dir_path.read_dir().ok().into_iter().flatten().flatten().any(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with(&stem)
        });
        if collision {
            let short: String = id.chars().take(4).collect();
            stem = crate::paths::output_filename_stem(&meta.title, &stamp, &mode, Some(&short));
        }
        let output_template = crate::paths::build_output_template(&job_dir, &stem);

        if self.is_active_cancelled() {
            cleanup_partial_files(&job_dir);
            self.finish_error(&id, "cancelled".to_string());
            return;
        }

        self.set_phase(&id, JobPhase::Downloading);

        let runner = self.clone();
        let job_id = id.clone();
        let download_url = url.clone();
        let download_template = output_template.clone();
        let trim_secs = trim.map(|t| (t.start_sec, t.end_sec));
        let download_cookies_path = if download_use_cookies_file {
            cookies_file.clone()
        } else {
            None
        };
        let download_referer = referer.clone();
        let download_format_id = format_id.clone();
        let is_audio = mode.starts_with("son");
        let initial_args = download_extra_args.clone();
        let result = tokio::task::spawn_blocking(move || {
            runner.run_download_process(
                &job_id,
                &download_url,
                &download_format_id,
                &download_template,
                trim_secs,
                download_browser.as_deref(),
                download_cookies_path.as_deref(),
                download_referer.as_deref(),
                &initial_args,
                is_audio,
            )
        })
        .await
        .unwrap_or_else(|join_err| Err(format!("internal error: {join_err}")));

        if let Some(path) = cookies_file {
            let _ = std::fs::remove_file(path);
        }

        let is_youtube = url.contains("youtube.com") || url.contains("youtu.be");
        let already_used_android = download_extra_args.iter().any(|a| a.contains("player_client=android"));
        let result = if result.is_err() && is_youtube && !already_used_android && !self.is_active_cancelled() {
            eprintln!(
                "[LiMBo] download failed ({:?}) — retrying with youtube:player_client=android,tv",
                result.as_ref().err()
            );
            cleanup_partial_files(&job_dir);
            let runner_retry = self.clone();
            let job_id_retry = id.clone();
            let retry_url = url.clone();
            let retry_fmt = format_id.clone();
            let retry_tmpl = output_template.clone();
            let retry_referer = referer.clone();
            let mut retry_args = download_extra_args.clone();
            retry_args.extend([
                "--extractor-args".to_string(),
                "youtube:player_client=android,tv".to_string(),
            ]);
            tokio::task::spawn_blocking(move || {
                runner_retry.run_download_process(
                    &job_id_retry,
                    &retry_url,
                    &retry_fmt,
                    &retry_tmpl,
                    trim_secs,
                    None,
                    None,
                    retry_referer.as_deref(),
                    &retry_args,
                    is_audio,
                )
            })
            .await
            .unwrap_or_else(|join_err| Err(format!("internal error: {join_err}")))
        } else {
            result
        };

        let cancelled = self.state.lock().unwrap().active_cancelled;

        if cancelled {
            cleanup_partial_files(&job_dir);
            self.finish_error(&id, "cancelled".to_string());
            return;
        }

        match result {
            Ok(()) => {
                let mut output_path = crate::paths::resolve_output_file(&job_dir_path, &stem)
                    .map(|p| p.to_string_lossy().to_string());

                if is_audio {
                    if let Some(ref current_path_str) = output_path {
                        let current_path = std::path::PathBuf::from(current_path_str);
                        if current_path.is_file() {
                            match ytdlp::convert_audio_to_mp3(&current_path) {
                                Ok(new_path) => {
                                    output_path = Some(new_path.to_string_lossy().to_string());
                                }
                                Err(err) => {
                                    eprintln!("[LiMBo] mp3 conversion warning: {err}; keeping original file");
                                }
                            }
                        }
                    }
                }

                let (_prefix_hint, bare_fmt) = crate::paths::decode_format_id(&format_id);
                if bare_fmt == "target_20mb" {
                    if let Some(ref current_path_str) = output_path {
                        let current_path = std::path::PathBuf::from(current_path_str);
                        let file_len = std::fs::metadata(&current_path)
                            .map(|m| m.len())
                            .unwrap_or(0);
                        const TARGET_THRESHOLD_BYTES: u64 = 20_000_000;
                        if file_len > TARGET_THRESHOLD_BYTES {
                            self.set_phase(&id, JobPhase::Trimming);
                            let target_bytes = (19.0 * 1024.0 * 1024.0) as u64;
                            let duration_hint = trim.as_ref().map(|t| t.end_sec - t.start_sec);
                            match ytdlp::compress_to_target_size(&current_path, target_bytes, duration_hint) {
                                Ok(new_path) => {
                                    output_path = Some(new_path.to_string_lossy().to_string());
                                }
                                Err(err) => {
                                    eprintln!("[LiMBo] 20MB compression warning: {err}; keeping original download");
                                }
                            }
                        }
                    }
                }

                if let Some(snapshot) = self.update_job(&id, |job| {
                    job.phase = JobPhase::Done;
                    job.percent = 100.0;
                    job.output_path = output_path;
                    job.mode = Some(mode.clone());
                }) {
                    self.broadcast(json!({ "type": "job.done", "job": snapshot }));
                    self.emit_job_updated(&snapshot);
                }
            }
            Err(error) => {
                if is_youtube {
                    tokio::task::spawn_blocking(|| ytdlp::maybe_update_ytdlp_silently(true));
                }
                self.finish_error(&id, error);
            }
        }
    }

    fn is_active_cancelled(&self) -> bool {
        self.state.lock().unwrap().active_cancelled
    }

    fn set_phase(&self, id: &str, phase: JobPhase) {
        if let Some(snapshot) = self.update_job(id, |job| job.phase = phase) {
            self.broadcast(job_progress_payload(&snapshot));
            self.emit_job_updated(&snapshot);
        }
    }

    /// Blocking: spawns yt-dlp, streams its stdout into `job.progress` events, drains stderr for
    /// error reporting, and waits for exit. Stores the `Child` in shared state so `cancel()` can
    /// kill it from another task.
    fn run_download_process(
        &self,
        id: &str,
        url: &str,
        format_id: &str,
        output_template: &str,
        trim: Option<(f64, f64)>,
        cookies_browser: Option<&str>,
        cookies_file: Option<&std::path::Path>,
        referer: Option<&str>,
        extra_args: &[String],
        audio_only: bool,
    ) -> Result<(), String> {
        let extra_refs: Vec<&str> = extra_args.iter().map(String::as_str).collect();
        let (stdout, stderr) = {
            // Keep cancellation and process registration atomic: if cancellation happened while
            // metadata was fetched, do not spawn yt-dlp; otherwise `cancel()` can kill the
            // registered child before this lock is released.
            let mut state = self.state.lock().unwrap();
            if state.active_cancelled {
                return Err("cancelled".to_string());
            }

            let mut child = ytdlp::download(ytdlp::DownloadRequest {
                url,
                format_id,
                output_template,
                trim,
                cookies_browser,
                cookies_file,
                referer,
                extra_args: &extra_refs,
                audio_only,
            })?;
            let stdout = child.stdout.take();
            let stderr = child.stderr.take();
            state.active_child = Some(child);
            (stdout, stderr)
        };

        let stderr_buf = Arc::new(Mutex::new(String::new()));
        let stderr_thread = stderr.map(|mut stderr| {
            let buf = stderr_buf.clone();
            std::thread::spawn(move || {
                use std::io::Read;
                let mut content = String::new();
                let _ = stderr.read_to_string(&mut content);
                *buf.lock().unwrap() = content;
            })
        });

        if let Some(stdout) = stdout {
            use std::io::{BufRead, BufReader};
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                self.handle_progress_line(id, &line, trim.is_some());
            }
        }

        if let Some(handle) = stderr_thread {
            let _ = handle.join();
        }

        let wait_result = {
            let mut state = self.state.lock().unwrap();
            state.active_child.as_mut().map(|child| child.wait())
        };

        match wait_result {
            Some(Ok(status)) if status.success() => Ok(()),
            Some(Ok(status)) => {
                let stderr_text = stderr_buf.lock().unwrap().clone();
                let trimmed = stderr_text.trim();
                let raw = if trimmed.is_empty() {
                    format!("yt-dlp exited with {status}")
                } else {
                    // Prefer the last ERROR line so the UI isn't flooded with warnings.
                    let concise = trimmed
                        .lines()
                        .rev()
                        .find(|l| l.contains("ERROR:") || l.contains("Errno"))
                        .unwrap_or(trimmed);
                    let clipped: String = concise.chars().take(400).collect();
                    format!("yt-dlp exited with {status}: {clipped}")
                };
                Err(raw)
            }
            Some(Err(e)) => Err(format!("failed to wait for yt-dlp: {e}")),
            None => Err("yt-dlp process handle went missing".to_string()),
        }
    }

    /// Parses one line of yt-dlp stdout: updates+broadcasts `job.progress` on a percent match,
    /// or on a best-effort `merging`/`trimming` phase marker.
    fn handle_progress_line(&self, id: &str, line: &str, has_trim: bool) {
        if let Some((percent, speed, eta)) = progress_parse::parse_line(line) {
            if let Some(snapshot) = self.update_job(id, |job| {
                job.phase = JobPhase::Downloading;
                job.percent = percent;
                job.speed = speed;
                job.eta = eta;
            }) {
                self.broadcast(job_progress_payload(&snapshot));
                self.emit_job_updated(&snapshot);
            }
            return;
        }

        if line.contains("[Merger]") {
            self.set_phase(id, JobPhase::Merging);
        } else if line.contains("[ExtractAudio]") {
            self.set_phase(id, JobPhase::Merging);
        } else if has_trim && (line.contains("[VideoRemuxer]") || line.contains("ffmpeg")) {
            self.set_phase(id, JobPhase::Trimming);
        }
    }
}

/// Kills `child` and, on Windows, its whole descendant tree. `Child::kill()` alone only signals
/// the direct child; yt-dlp shells out to ffmpeg/ffprobe as separate child processes that it
/// otherwise leaves running (and holding the partial output file open) after being killed.
#[cfg(windows)]
fn kill_process_tree(child: &mut Child) {
    use std::os::windows::process::CommandExt;

    // Matches `ytdlp::CREATE_NO_WINDOW`: suppresses the console window `taskkill` would
    // otherwise briefly flash since this app has no console of its own.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let pid = child.id();
    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    // Best-effort fallback (e.g. if `taskkill` is missing from PATH) — also reaps the direct
    // child so `child.wait()` in `run_download_process` doesn't block indefinitely.
    let _ = child.kill();
}

#[cfg(not(windows))]
fn kill_process_tree(child: &mut Child) {
    let _ = child.kill();
}

fn job_progress_payload(snapshot: &JobSnapshot) -> Value {
    json!({
        "type": "job.progress",
        "id": snapshot.id,
        "percent": snapshot.percent,
        "speed": snapshot.speed,
        "eta": snapshot.eta,
        "phase": snapshot.phase,
    })
}

/// Removes leftover partial-download artifacts from a job subdirectory after cancel.
fn cleanup_partial_files(job_dir: &str) {
    let Ok(entries) = std::fs::read_dir(job_dir) else {
        return;
    };

    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let is_partial =
            name.ends_with(".part") || name.ends_with(".ytdl") || name.contains(".part-Frag");
        if is_partial {
            let _ = std::fs::remove_file(&path);
        }
    }
}

fn normalize_job_format_id(format_id: String, caps: Option<(bool, bool)>) -> String {
    let (hint, bare) = crate::paths::decode_format_id(&format_id);
    if hint.is_some() {
        return format_id;
    }
    if let Some((has_video, has_audio)) = caps {
        return crate::paths::encode_format_id(bare, has_video, has_audio);
    }
    format_id
}
