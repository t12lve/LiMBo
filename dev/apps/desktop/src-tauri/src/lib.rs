//! LiMBo Desktop — 100% native Rust application (`eframe`/`egui` + `tray-icon` + `tokio`).

mod browser_detect;
mod config;
mod job_runner;
mod paths;
mod power;
mod progress_parse;
mod protocol;
mod sound;
mod startup;
mod ui;
mod updater;
mod user_errors;
mod validate;
mod ws_server;
mod ytdlp;

use std::sync::{Arc, Mutex};

use eframe::egui;
use muda::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

use crate::job_runner::RepaintCallback;
use crate::ui::{LimboApp, WindowControl};
use crate::ws_server::WsStatus;

const ICON_PNG: &[u8] = include_bytes!("../icons/32x32.png");

fn load_icon_rgba() -> (Vec<u8>, u32, u32) {
    let img = image::load_from_memory(ICON_PNG)
        .expect("embedded icon PNG must decode")
        .into_rgba8();
    let (w, h) = img.dimensions();
    (img.into_raw(), w, h)
}

pub fn run() {
    if protocol::try_forward_to_running_instance() {
        return;
    }

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("failed to build tokio runtime");
    let _rt_guard = rt.enter();

    let cfg = config::load_or_init().unwrap_or_else(|err| {
        panic!("config::load_or_init failed: {err}");
    });
    if let Err(err) = startup::sync_launch_at_startup_if_needed(cfg.launch_at_startup) {
        eprintln!("startup sync warning: {err}");
    }

    let token = cfg.token.clone();
    let config_state = Arc::new(Mutex::new(cfg));
    let ws_status = Arc::new(Mutex::new(WsStatus::default()));
    let update_status = Arc::new(Mutex::new(updater::initial_status()));

    let ctx_slot: Arc<Mutex<Option<egui::Context>>> = Arc::new(Mutex::new(None));
    let ctx_for_cb = ctx_slot.clone();
    let repaint_cb: RepaintCallback = Arc::new(move || {
        if let Some(ctx) = ctx_for_cb.lock().unwrap().as_ref() {
            ctx.request_repaint();
        }
    });

    let runner = ws_server::spawn(
        token,
        config_state.clone(),
        ws_status.clone(),
        repaint_cb.clone(),
    );

    let initially_visible = startup::args_request_visible();
    let window_ctrl = Arc::new(WindowControl::new(initially_visible));

    // Single-instance wake-up listener (`limbo://open` / `--show`).
    {
        let ctrl = window_ctrl.clone();
        let cb = repaint_cb.clone();
        protocol::spawn_single_instance_listener(Arc::new(move || {
            ctrl.show();
            cb();
        }));
    }

    // Periodic silent GitHub Releases monitor (LiMBo + yt-dlp + ffmpeg).
    {
        let ctrl = window_ctrl.clone();
        let cb = repaint_cb.clone();
        updater::spawn_background_monitor(
            runner.clone(),
            update_status.clone(),
            repaint_cb.clone(),
            Arc::new(move || {
                ctrl.request_quit();
                cb();
            }),
        );
    }

    // System tray icon & menu.
    let (icon_rgba, icon_w, icon_h) = load_icon_rgba();
    let tray_menu = Menu::new();
    let item_show = MenuItem::new("Ouvrir / Masquer LiMBo", true, None);
    let item_folder = MenuItem::new("Dossier de téléchargement", true, None);
    let item_quit = MenuItem::new("Quitter", true, None);
    let _ = tray_menu.append(&item_show);
    let _ = tray_menu.append(&item_folder);
    let _ = tray_menu.append(&PredefinedMenuItem::separator());
    let _ = tray_menu.append(&item_quit);

    let show_id = item_show.id().clone();
    let folder_id = item_folder.id().clone();
    let quit_id = item_quit.id().clone();

    let tray_icon_img = tray_icon::Icon::from_rgba(icon_rgba.clone(), icon_w, icon_h)
        .expect("tray icon RGBA");
    let _tray = TrayIconBuilder::new()
        .with_menu(Box::new(tray_menu))
        .with_tooltip("LiMBo — Téléchargeur vidéo")
        .with_icon(tray_icon_img)
        .build();

    // Poll tray click & menu events on dedicated background threads.
    {
        let ctrl = window_ctrl.clone();
        let cb = repaint_cb.clone();
        std::thread::spawn(move || {
            let rx = TrayIconEvent::receiver();
            while let Ok(event) = rx.recv() {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    ctrl.toggle();
                    cb();
                }
            }
        });
    }
    {
        let ctrl = window_ctrl.clone();
        let cb = repaint_cb.clone();
        let cfg_for_menu = config_state.clone();
        std::thread::spawn(move || {
            let rx = MenuEvent::receiver();
            while let Ok(event) = rx.recv() {
                if event.id == show_id {
                    ctrl.toggle();
                    cb();
                } else if event.id == folder_id {
                    if let Some(dir) = cfg_for_menu.lock().unwrap().output_dir.clone() {
                        ui::open_path_in_explorer(&dir);
                    }
                } else if event.id == quit_id {
                    ctrl.request_quit();
                    cb();
                }
            }
        });
    }

    let viewport = egui::ViewportBuilder::default()
        .with_title("LiMBo")
        .with_inner_size([440.0, 680.0])
        .with_resizable(false)
        .with_decorations(false)
        .with_visible(initially_visible)
        .with_icon(Arc::new(egui::IconData {
            rgba: icon_rgba,
            width: icon_w,
            height: icon_h,
        }));

    let native_options = eframe::NativeOptions {
        viewport,
        ..Default::default()
    };

    let runner_for_exit = runner.clone();
    let app_result = eframe::run_native(
        "LiMBo",
        native_options,
        Box::new(move |cc| {
            *ctx_slot.lock().unwrap() = Some(cc.egui_ctx.clone());
            Ok(Box::new(LimboApp::new(
                config_state,
                runner,
                ws_status,
                update_status,
                window_ctrl,
                repaint_cb,
            )))
        }),
    );

    if let Err(err) = app_result {
        eprintln!("eframe error: {err}");
    }
    runner_for_exit.shutdown();
}
