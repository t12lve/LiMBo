//! Native Rust Darkchylde UI built with `eframe` / `egui`.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use eframe::egui::{self, Color32, CornerRadius, Margin, RichText, Stroke, Vec2};

use crate::config::{self, AppConfig, PostQueueAction};
use crate::job_runner::{JobPhase, JobRunner, JobSnapshot, RepaintCallback};
use crate::updater::{self, UpdateStatus};
use crate::ws_server::WsStatus;

// Darkchylde palette (mirrors desktop/src/index.css)
const BG: Color32 = Color32::from_rgb(0x0c, 0x06, 0x08);
const PANEL: Color32 = Color32::from_rgb(0x14, 0x09, 0x0d);
const SURFACE: Color32 = Color32::from_rgb(0x18, 0x0b, 0x10);
const ELEVATED: Color32 = Color32::from_rgb(0x21, 0x10, 0x17);
const BORDER: Color32 = Color32::from_rgb(0x3d, 0x18, 0x24);
const BORDER_STRONG: Color32 = Color32::from_rgb(0x61, 0x26, 0x39);
const CRIMSON: Color32 = Color32::from_rgb(0x9e, 0x1c, 0x38);
const GOLD: Color32 = Color32::from_rgb(0xe8, 0xc8, 0x78);
const IVORY: Color32 = Color32::from_rgb(0xf4, 0xeb, 0xe7);
const IVORY_SOFT: Color32 = Color32::from_rgb(0xd6, 0xc5, 0xbe);
const MUTED: Color32 = Color32::from_rgb(0xa6, 0x89, 0x7f);
const OK_GREEN: Color32 = Color32::from_rgb(0x6b, 0xc4, 0x8c);
const ERR_RED: Color32 = Color32::from_rgb(0xe0, 0x5d, 0x6f);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ActiveView {
    Main,
    Settings,
    Extensions,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BatchQuality {
    BestImage,
    AudioMp3,
    Target20Mb,
}

impl BatchQuality {
    fn label(self) -> &'static str {
        match self {
            Self::BestImage => "Meilleure qualité",
            Self::AudioMp3 => "Audio MP3",
            Self::Target20Mb => "≤ 20 Mo (Discord)",
        }
    }

    fn format_id(self) -> &'static str {
        match self {
            Self::BestImage => "bv*+ba/b",
            Self::AudioMp3 => "ba/b",
            Self::Target20Mb => "target_20mb",
        }
    }

    fn audio_only(self) -> bool {
        matches!(self, Self::AudioMp3)
    }
}

pub struct WindowControl {
    pub visible: AtomicBool,
    pub dirty: AtomicBool,
    pub quit_requested: AtomicBool,
}

impl WindowControl {
    pub fn new(initially_visible: bool) -> Self {
        Self {
            visible: AtomicBool::new(initially_visible),
            dirty: AtomicBool::new(initially_visible),
            quit_requested: AtomicBool::new(false),
        }
    }

    pub fn show(&self) {
        self.visible.store(true, Ordering::SeqCst);
        self.dirty.store(true, Ordering::SeqCst);
    }

    pub fn hide(&self) {
        self.visible.store(false, Ordering::SeqCst);
        self.dirty.store(true, Ordering::SeqCst);
    }

    pub fn toggle(&self) {
        let was = self.visible.load(Ordering::SeqCst);
        self.visible.store(!was, Ordering::SeqCst);
        self.dirty.store(true, Ordering::SeqCst);
    }

    pub fn request_quit(&self) {
        self.quit_requested.store(true, Ordering::SeqCst);
    }
}

pub struct LimboApp {
    config: Arc<Mutex<AppConfig>>,
    runner: Arc<JobRunner>,
    ws_status: Arc<Mutex<WsStatus>>,
    update_status: Arc<Mutex<UpdateStatus>>,
    window_ctrl: Arc<WindowControl>,
    repaint_cb: RepaintCallback,
    view: ActiveView,
    url_input: String,
    batch_quality: BatchQuality,
    feedback_msg: Option<(String, bool)>,
    theme_applied: bool,
}

impl LimboApp {
    pub fn new(
        config: Arc<Mutex<AppConfig>>,
        runner: Arc<JobRunner>,
        ws_status: Arc<Mutex<WsStatus>>,
        update_status: Arc<Mutex<UpdateStatus>>,
        window_ctrl: Arc<WindowControl>,
        repaint_cb: RepaintCallback,
    ) -> Self {
        let default_q = {
            let cfg = config.lock().unwrap();
            if cfg.default_quality == "best_sound" {
                BatchQuality::AudioMp3
            } else {
                BatchQuality::BestImage
            }
        };
        Self {
            config,
            runner,
            ws_status,
            update_status,
            window_ctrl,
            repaint_cb,
            view: ActiveView::Main,
            url_input: String::new(),
            batch_quality: default_q,
            feedback_msg: None,
            theme_applied: false,
        }
    }

    fn apply_darkchylde_theme(&mut self, ctx: &egui::Context) {
        if self.theme_applied {
            return;
        }
        self.theme_applied = true;
        let mut style = (*ctx.style()).clone();
        let mut visuals = egui::Visuals::dark();
        visuals.window_fill = BG;
        visuals.panel_fill = BG;
        visuals.extreme_bg_color = PANEL;
        visuals.faint_bg_color = SURFACE;
        visuals.widgets.noninteractive.bg_fill = SURFACE;
        visuals.widgets.noninteractive.fg_stroke = Stroke::new(1.0_f32, IVORY);
        visuals.widgets.noninteractive.bg_stroke = Stroke::new(1.0_f32, BORDER);
        visuals.widgets.inactive.bg_fill = ELEVATED;
        visuals.widgets.inactive.fg_stroke = Stroke::new(1.0_f32, IVORY_SOFT);
        visuals.widgets.inactive.bg_stroke = Stroke::new(1.0_f32, BORDER);
        visuals.widgets.hovered.bg_fill = Color32::from_rgb(0x29, 0x14, 0x1d);
        visuals.widgets.hovered.fg_stroke = Stroke::new(1.0_f32, GOLD);
        visuals.widgets.hovered.bg_stroke = Stroke::new(1.0_f32, BORDER_STRONG);
        visuals.widgets.active.bg_fill = CRIMSON;
        visuals.widgets.active.fg_stroke = Stroke::new(1.0_f32, IVORY);
        visuals.selection.bg_fill = Color32::from_rgba_unmultiplied(0xe8, 0xc8, 0x78, 70);
        visuals.selection.stroke = Stroke::new(1.0_f32, GOLD);
        visuals.window_stroke = Stroke::new(1.0_f32, BORDER_STRONG);
        visuals.window_corner_radius = CornerRadius::same(10);
        style.visuals = visuals;
        style.spacing.item_spacing = Vec2::new(8.0, 8.0);
        style.spacing.button_padding = Vec2::new(10.0, 6.0);
        ctx.set_style(style);
    }

    fn sync_viewport(&self, ctx: &egui::Context) {
        if self.window_ctrl.quit_requested.load(Ordering::SeqCst) {
            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
            return;
        }
        if self.window_ctrl.dirty.swap(false, Ordering::SeqCst) {
            let show = self.window_ctrl.visible.load(Ordering::SeqCst);
            ctx.send_viewport_cmd(egui::ViewportCommand::Visible(show));
            if show {
                ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(false));
                ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
            }
        }
    }

    fn submit_urls(&mut self) {
        let urls: Vec<String> = self
            .url_input
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && (l.starts_with("http://") || l.starts_with("https://")))
            .map(str::to_string)
            .collect();
        if urls.is_empty() {
            self.feedback_msg = Some(("Colle au moins un lien http(s) valide.".into(), false));
            return;
        }
        let count = urls.len();
        let fmt = self.batch_quality.format_id();
        let caps = if self.batch_quality.audio_only() {
            Some((false, true))
        } else {
            Some((true, true))
        };
        for url in urls {
            self.runner
                .create_download(url, fmt.to_string(), None, None, None, caps);
        }
        self.url_input.clear();
        let plural = if count > 1 { "s" } else { "" };
        self.feedback_msg = Some((
            format!("{count} téléchargement{plural} ajouté{plural} à la file."),
            true,
        ));
    }

    fn render_titlebar(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        let bar_rect = ui.available_rect_before_wrap();
        let bar_height = 40.0;
        let title_rect = egui::Rect::from_min_size(bar_rect.min, Vec2::new(bar_rect.width(), bar_height));
        let drag_resp = ui.interact(title_rect, ui.id().with("titlebar_drag"), egui::Sense::drag());
        if drag_resp.drag_started() {
            ctx.send_viewport_cmd(egui::ViewportCommand::StartDrag);
        }

        ui.allocate_new_ui(egui::UiBuilder::new().max_rect(title_rect), |ui| {
            egui::Frame::new()
                .fill(PANEL)
                .inner_margin(Margin::symmetric(12, 8))
                .show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.label(
                            RichText::new("◉ LiMBo")
                                .color(GOLD)
                                .strong()
                                .size(15.0),
                        );
                        ui.label(
                            RichText::new(format!("v{}", env!("CARGO_PKG_VERSION")))
                                .color(MUTED)
                                .size(11.0),
                        );

                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if ui
                                .add(egui::Button::new(RichText::new("✕").color(IVORY_SOFT)).min_size(Vec2::new(26.0, 22.0)))
                                .on_hover_text("Réduire dans le tray")
                                .clicked()
                            {
                                self.window_ctrl.hide();
                            }
                            if ui
                                .add(egui::Button::new(RichText::new("—").color(IVORY_SOFT)).min_size(Vec2::new(26.0, 22.0)))
                                .on_hover_text("Minimiser")
                                .clicked()
                            {
                                ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(true));
                            }
                            let settings_active = self.view == ActiveView::Settings;
                            if ui
                                .selectable_label(settings_active, RichText::new("⚙ Réglages").size(12.0))
                                .clicked()
                            {
                                self.view = if settings_active {
                                    ActiveView::Main
                                } else {
                                    ActiveView::Settings
                                };
                            }
                            let ext_active = self.view == ActiveView::Extensions;
                            if ui
                                .selectable_label(ext_active, RichText::new("🧩 Ext").size(12.0))
                                .clicked()
                            {
                                self.view = if ext_active {
                                    ActiveView::Main
                                } else {
                                    ActiveView::Extensions
                                };
                            }
                        });
                    });
                });
        });
    }

    fn render_ws_banner(&self, ui: &mut egui::Ui) {
        let st = self.ws_status.lock().unwrap().clone();
        if !st.available {
            if let Some(err) = st.error {
                egui::Frame::new()
                    .fill(Color32::from_rgb(0x2a, 0x0d, 0x14))
                    .stroke(Stroke::new(1.0_f32, ERR_RED))
                    .corner_radius(CornerRadius::same(6))
                    .inner_margin(Margin::same(8))
                    .show(ui, |ui| {
                        ui.label(
                            RichText::new(format!("Pont local 127.0.0.1:4567 indisponible : {err}"))
                                .color(ERR_RED)
                                .size(12.0),
                        );
                    });
            }
        }
    }

    fn render_first_run_gate(&mut self, ui: &mut egui::Ui) {
        ui.vertical_centered(|ui| {
            ui.add_space(40.0);
            ui.label(RichText::new("Bienvenue dans LiMBo").color(GOLD).size(20.0).strong());
            ui.add_space(8.0);
            ui.label(
                RichText::new("Choisis un dossier où enregistrer tes vidéos et musiques.")
                    .color(IVORY_SOFT)
                    .size(13.0),
            );
            ui.add_space(20.0);
            if ui
                .add(
                    egui::Button::new(RichText::new("Choisir un dossier de sortie").color(IVORY).strong())
                        .fill(CRIMSON)
                        .min_size(Vec2::new(220.0, 36.0)),
                )
                .clicked()
            {
                if let Some(folder) = rfd::FileDialog::new().pick_folder() {
                    let path_str = folder.to_string_lossy().to_string();
                    let mut cfg = self.config.lock().unwrap();
                    cfg.output_dir = Some(path_str);
                    let _ = config::save(&cfg);
                }
            }
        });
    }

    fn render_main_view(&mut self, ui: &mut egui::Ui) {
        // Card: Ajouter des liens
        egui::Frame::new()
            .fill(SURFACE)
            .stroke(Stroke::new(1.0_f32, BORDER))
            .corner_radius(CornerRadius::same(8))
            .inner_margin(Margin::same(12))
            .show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.label(RichText::new("🔗 Ajouter des liens").color(IVORY).strong().size(13.5));
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if ui.button("📋 Coller").clicked() {
                            if let Some(text) = read_clipboard_text() {
                                if !text.trim().is_empty() {
                                    if !self.url_input.is_empty() && !self.url_input.ends_with('\n') {
                                        self.url_input.push('\n');
                                    }
                                    self.url_input.push_str(text.trim());
                                }
                            }
                        }
                    });
                });

                ui.add_space(6.0);
                ui.add(
                    egui::TextEdit::multiline(&mut self.url_input)
                        .hint_text("Colle une ou plusieurs URLs YouTube, TikTok, HLS...")
                        .desired_rows(3)
                        .desired_width(f32::INFINITY),
                );
                ui.add_space(8.0);

                ui.horizontal(|ui| {
                    egui::ComboBox::from_id_salt("batch_quality")
                        .selected_text(self.batch_quality.label())
                        .show_ui(ui, |ui| {
                            for q in [BatchQuality::BestImage, BatchQuality::AudioMp3, BatchQuality::Target20Mb] {
                                ui.selectable_value(&mut self.batch_quality, q, q.label());
                            }
                        });

                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if ui
                            .add(
                                egui::Button::new(RichText::new("Télécharger").color(IVORY).strong())
                                    .fill(CRIMSON),
                            )
                            .clicked()
                        {
                            self.submit_urls();
                        }
                    });
                });

                if let Some((msg, ok)) = &self.feedback_msg {
                    ui.add_space(4.0);
                    ui.label(
                        RichText::new(msg)
                            .color(if *ok { OK_GREEN } else { ERR_RED })
                            .size(12.0),
                    );
                }
            });

        ui.add_space(10.0);

        // Downloads header
        let jobs = self.runner.snapshot();
        ui.horizontal(|ui| {
            ui.label(RichText::new("Téléchargements").color(IVORY).strong().size(14.0));
            ui.label(RichText::new(format!("({})", jobs.len())).color(MUTED).size(12.0));
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                if ui.button("🗑 Effacer terminés").clicked() {
                    self.runner.clear_finished();
                }
            });
        });

        ui.add_space(4.0);

        egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
            if jobs.is_empty() {
                ui.add_space(24.0);
                ui.vertical_centered(|ui| {
                    ui.label(
                        RichText::new("Aucun téléchargement en cours.")
                            .color(MUTED)
                            .size(13.0),
                    );
                });
                return;
            }
            for job in jobs.iter().rev() {
                self.render_job_card(ui, job);
                ui.add_space(6.0);
            }
        });
    }

    fn render_job_card(&self, ui: &mut egui::Ui, job: &JobSnapshot) {
        let is_err = job.phase == JobPhase::Error;
        let is_done = job.phase == JobPhase::Done;
        let stroke_col = if is_err {
            ERR_RED
        } else if is_done {
            Color32::from_rgb(0x36, 0x6b, 0x4b)
        } else {
            BORDER
        };

        egui::Frame::new()
            .fill(SURFACE)
            .stroke(Stroke::new(1.0_f32, stroke_col))
            .corner_radius(CornerRadius::same(8))
            .inner_margin(Margin::same(10))
            .show(ui, |ui| {
                let title = if job.title.is_empty() {
                    job.url.as_str()
                } else {
                    job.title.as_str()
                };
                ui.label(RichText::new(title).color(IVORY).strong().size(13.0));
                ui.add_space(4.0);

                let pct = (job.percent / 100.0).clamp(0.0, 1.0) as f32;
                let bar = egui::ProgressBar::new(pct)
                    .desired_height(6.0)
                    .fill(if is_err { ERR_RED } else if is_done { OK_GREEN } else { GOLD });
                ui.add(bar);
                ui.add_space(4.0);

                ui.horizontal(|ui| {
                    let phase_text = match job.phase {
                        JobPhase::Queued => "En file d'attente...".to_string(),
                        JobPhase::FetchingMeta => "Analyse du lien...".to_string(),
                        JobPhase::Downloading => format!("Téléchargement ({:.0}%)", job.percent),
                        JobPhase::Merging => "Fusion audio/vidéo...".to_string(),
                        JobPhase::Trimming => "Découpe / compression...".to_string(),
                        JobPhase::Done => "Terminé".to_string(),
                        JobPhase::Error => "Erreur".to_string(),
                    };
                    let phase_col = if is_err {
                        ERR_RED
                    } else if is_done {
                        OK_GREEN
                    } else {
                        GOLD
                    };
                    ui.label(RichText::new(phase_text).color(phase_col).size(12.0));

                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if is_done {
                            if let Some(path) = &job.output_path {
                                if ui.small_button("📂 Révéler").clicked() {
                                    reveal_in_explorer(path);
                                }
                            }
                        } else if !is_err {
                            if ui.small_button("Annuler").clicked() {
                                self.runner.cancel(&job.id);
                            }
                        }
                    });
                });

                if let Some(err) = &job.error {
                    ui.add_space(4.0);
                    egui::Frame::new()
                        .fill(Color32::from_rgb(0x26, 0x0c, 0x12))
                        .stroke(Stroke::new(1.0_f32, Color32::from_rgb(0x5a, 0x20, 0x2c)))
                        .corner_radius(CornerRadius::same(4))
                        .inner_margin(Margin::same(6))
                        .show(ui, |ui| {
                            ui.label(RichText::new(err).color(IVORY_SOFT).size(11.5));
                        });
                }
            });
    }

    fn render_settings_view(&mut self, ui: &mut egui::Ui) {
        egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.label(RichText::new("⚙ Réglages").color(GOLD).strong().size(16.0));
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if ui.button("← Retour").clicked() {
                        self.view = ActiveView::Main;
                    }
                });
            });
            ui.add_space(8.0);

            let mut cfg = self.config.lock().unwrap().clone();
            let mut changed = false;

            // Output dir
            egui::Frame::new()
                .fill(SURFACE)
                .stroke(Stroke::new(1.0_f32, BORDER))
                .corner_radius(CornerRadius::same(8))
                .inner_margin(Margin::same(10))
                .show(ui, |ui| {
                    ui.label(RichText::new("Dossier de téléchargement").color(IVORY).strong().size(13.0));
                    ui.label(
                        RichText::new(cfg.output_dir.as_deref().unwrap_or("Non défini"))
                            .color(MUTED)
                            .size(11.5),
                    );
                    ui.horizontal(|ui| {
                        if ui.button("Changer...").clicked() {
                            if let Some(folder) = rfd::FileDialog::new().pick_folder() {
                                cfg.output_dir = Some(folder.to_string_lossy().to_string());
                                changed = true;
                            }
                        }
                        if let Some(dir) = &cfg.output_dir {
                            if ui.button("📂 Ouvrir").clicked() {
                                open_path_in_explorer(dir);
                            }
                        }
                    });
                });

            ui.add_space(6.0);

            // Preferences
            egui::Frame::new()
                .fill(SURFACE)
                .stroke(Stroke::new(1.0_f32, BORDER))
                .corner_radius(CornerRadius::same(8))
                .inner_margin(Margin::same(10))
                .show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.label("Cookies navigateur :");
                        let browsers = ["auto", "chrome", "edge", "brave", "firefox", "vivaldi", "none"];
                        egui::ComboBox::from_id_salt("cfg_cookies")
                            .selected_text(&cfg.cookies_browser)
                            .show_ui(ui, |ui| {
                                for b in browsers {
                                    if ui.selectable_value(&mut cfg.cookies_browser, b.to_string(), b).changed() {
                                        changed = true;
                                    }
                                }
                            });
                    });

                    ui.horizontal(|ui| {
                        ui.label("Qualité par défaut :");
                        egui::ComboBox::from_id_salt("cfg_quality")
                            .selected_text(if cfg.default_quality == "best_sound" { "Audio MP3" } else { "Meilleure image" })
                            .show_ui(ui, |ui| {
                                if ui.selectable_value(&mut cfg.default_quality, "best_image".into(), "Meilleure image").changed() {
                                    changed = true;
                                }
                                if ui.selectable_value(&mut cfg.default_quality, "best_sound".into(), "Audio MP3").changed() {
                                    changed = true;
                                }
                            });
                    });

                    ui.horizontal(|ui| {
                        ui.label("Fin de file :");
                        egui::ComboBox::from_id_salt("cfg_post_queue")
                            .selected_text(format!("{:?}", cfg.post_queue_action))
                            .show_ui(ui, |ui| {
                                for (act, lbl) in [
                                    (PostQueueAction::None, "Aucune"),
                                    (PostQueueAction::Sleep, "Mettre en veille"),
                                    (PostQueueAction::Shutdown, "Arrêt PC (60s)"),
                                    (PostQueueAction::ForceShutdown, "Arrêt forcé"),
                                ] {
                                    if ui.selectable_value(&mut cfg.post_queue_action, act, lbl).changed() {
                                        changed = true;
                                    }
                                }
                            });
                    });

                    if ui.checkbox(&mut cfg.sound_on_finish, "Son à la fin de la file").changed() {
                        changed = true;
                    }
                    if ui.checkbox(&mut cfg.launch_at_startup, "Lancer au démarrage de Windows").changed() {
                        let _ = crate::startup::set_launch_at_startup(cfg.launch_at_startup);
                        changed = true;
                    }
                });

            if changed {
                let mut guard = self.config.lock().unwrap();
                *guard = cfg;
                let _ = config::save(&guard);
            }

            ui.add_space(6.0);

            // Auto-updater card
            let up = self.update_status.lock().unwrap().clone();
            egui::Frame::new()
                .fill(SURFACE)
                .stroke(Stroke::new(1.0_f32, BORDER))
                .corner_radius(CornerRadius::same(8))
                .inner_margin(Margin::same(10))
                .show(ui, |ui| {
                    ui.label(RichText::new("🔄 Mises à jour automatiques (GitHub)").color(GOLD).strong().size(13.0));
                    ui.label(
                        RichText::new(format!(
                            "LiMBo v{}  •  yt-dlp {}  •  ffmpeg {}",
                            up.limbo_version,
                            up.ytdlp_version.as_deref().unwrap_or("intégré"),
                            up.ffmpeg_version.as_deref().unwrap_or("intégré")
                        ))
                        .color(IVORY_SOFT)
                        .size(11.5),
                    );
                    ui.label(RichText::new(&up.last_message).color(MUTED).size(11.5));
                    ui.add_space(4.0);
                    let btn_label = if up.checking { "Vérification..." } else { "Vérifier maintenant" };
                    if ui.add_enabled(!up.checking, egui::Button::new(btn_label)).clicked() {
                        let ctrl = self.window_ctrl.clone();
                        updater::trigger_check_now(
                            true,
                            self.runner.clone(),
                            self.update_status.clone(),
                            self.repaint_cb.clone(),
                            Arc::new(move || ctrl.request_quit()),
                        );
                    }
                });
        });
    }

    fn render_extensions_view(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            ui.label(RichText::new("🧩 Extension & Premiere").color(GOLD).strong().size(16.0));
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                if ui.button("← Retour").clicked() {
                    self.view = ActiveView::Main;
                }
            });
        });
        ui.add_space(8.0);

        let paths = resolve_extension_paths();
        for (title, path_opt) in [
            ("Extension Chrome / Edge / Brave", paths.0),
            ("Extension Firefox", paths.1),
            ("Panneau Premiere Pro (CEP)", paths.2),
        ] {
            egui::Frame::new()
                .fill(SURFACE)
                .stroke(Stroke::new(1.0_f32, BORDER))
                .corner_radius(CornerRadius::same(8))
                .inner_margin(Margin::same(10))
                .show(ui, |ui| {
                    ui.label(RichText::new(title).color(IVORY).strong().size(13.0));
                    if let Some(p) = path_opt {
                        ui.label(RichText::new(&p).color(MUTED).size(11.0));
                        if ui.small_button("📂 Ouvrir le dossier").clicked() {
                            open_path_in_explorer(&p);
                        }
                    } else {
                        ui.label(RichText::new("Dossier non trouvé").color(MUTED).size(11.0));
                    }
                });
            ui.add_space(6.0);
        }

        if let Some(guide) = resolve_guide_path() {
            if ui.button("📖 Ouvrir le guide d'installation").clicked() {
                open_path_in_explorer(&guide);
            }
        }
    }
}

impl eframe::App for LimboApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        self.apply_darkchylde_theme(ctx);
        self.sync_viewport(ctx);

        egui::CentralPanel::default()
            .frame(egui::Frame::new().fill(BG).stroke(Stroke::new(1.0_f32, BORDER_STRONG)))
            .show(ctx, |ui| {
                self.render_titlebar(ui, ctx);
                ui.add_space(4.0);

                egui::Frame::new()
                    .inner_margin(Margin::symmetric(12, 6))
                    .show(ui, |ui| {
                        self.render_ws_banner(ui);
                        let has_output = self
                            .config
                            .lock()
                            .unwrap()
                            .output_dir
                            .as_deref()
                            .is_some_and(|s| !s.trim().is_empty());

                        if !has_output {
                            self.render_first_run_gate(ui);
                        } else {
                            match self.view {
                                ActiveView::Main => self.render_main_view(ui),
                                ActiveView::Settings => self.render_settings_view(ui),
                                ActiveView::Extensions => self.render_extensions_view(ui),
                            }
                        }
                    });
            });
    }
}

fn read_clipboard_text() -> Option<String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let out = Command::new("powershell")
            .args(["-NoProfile", "-Command", "Get-Clipboard -Raw"])
            .creation_flags(0x0800_0000)
            .output()
            .ok()?;
        if out.status.success() {
            return Some(String::from_utf8_lossy(&out.stdout).to_string());
        }
    }
    None
}

pub fn open_path_in_explorer(path: &str) {
    let _ = Command::new("explorer").arg(path).spawn();
}

fn reveal_in_explorer(path: &str) {
    let p = Path::new(path);
    if p.exists() {
        let _ = Command::new("explorer").arg("/select,").arg(p).spawn();
    } else if let Some(parent) = p.parent() {
        let _ = Command::new("explorer").arg(parent).spawn();
    }
}

fn resolve_extension_paths() -> (Option<String>, Option<String>, Option<String>) {
    let repo_prod = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../../prod");
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from));

    let find = |sub: &str| -> Option<String> {
        let c1 = repo_prod.join(sub);
        if c1.exists() {
            return Some(c1.to_string_lossy().to_string());
        }
        if let Some(ref d) = exe_dir {
            for c in [d.join(sub), d.join("resources").join(sub)] {
                if c.exists() {
                    return Some(c.to_string_lossy().to_string());
                }
            }
        }
        None
    };

    (find("extension"), find("firefox"), find("premiere"))
}

fn resolve_guide_path() -> Option<String> {
    let repo_guide = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../extension/install-instructions.html");
    if repo_guide.is_file() {
        return Some(repo_guide.to_string_lossy().to_string());
    }
    if let Some(d) = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from))
    {
        for c in [
            d.join("install-instructions.html"),
            d.join("resources").join("install-instructions.html"),
        ] {
            if c.is_file() {
                return Some(c.to_string_lossy().to_string());
            }
        }
    }
    None
}
