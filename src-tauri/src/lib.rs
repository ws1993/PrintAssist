pub mod capabilities;
pub mod commands;
pub mod contracts;
pub mod documents;
pub mod ingress;
pub mod logging;
pub mod mcp;
pub mod printers;
pub mod printing;

use crate::ingress::collect_launch_paths;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Emitter, Manager};

/// 应用是否正在真正退出（由托盘菜单「退出 PrintAssist」置位），
/// 用于区分「关闭窗口 = 隐藏到托盘」与「退出应用」。
static EXITING: AtomicBool = AtomicBool::new(false);

#[cfg(desktop)]
fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let paths = collect_launch_paths(&args);
            // 命令行/文件关联打开属于用户显式指定的文件，必须登记授权，
            // 否则其页数探测会被授权校验拒绝（功能回归）。
            commands::authorize_paths(&paths);
            // 二次启动时把可能隐藏在托盘里的主窗口唤回。
            show_main_window(app);
            if !paths.is_empty() {
                let _ = app.emit("files-added", paths);
            }
        }));
    }

    builder
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // 日志：按天滚动 + 保留时长与总量上限清理，任何写入失败都不影响主流程。
            crate::logging::init(app.handle());
            #[cfg(desktop)]
            {
                use tauri::menu::{Menu, MenuItem};
                use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

                let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.ico"))
                    .expect("Failed to load icon");
                let window = app.get_webview_window("main").unwrap();
                window.set_icon(icon.clone())?;

                // 关闭主窗口仅隐藏到托盘，保证后台常驻（MCP 可被调用）；真正退出走托盘菜单。
                let close_window = window.clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        if !EXITING.load(Ordering::SeqCst) {
                            api.prevent_close();
                            let _ = close_window.hide();
                        }
                    }
                });

                let show_item =
                    MenuItem::with_id(app, "show-window", "显示主窗口", true, None::<&str>)?;
                let quit_item =
                    MenuItem::with_id(app, "quit-app", "退出 PrintAssist", true, None::<&str>)?;
                let tray_menu = Menu::with_items(app, &[&show_item, &quit_item])?;
                let _tray = TrayIconBuilder::with_id("printassist-tray")
                    .icon(icon)
                    .tooltip("PrintAssist 打印助手（后台常驻）")
                    .menu(&tray_menu)
                    .menu_on_left_click(false)
                    .on_menu_event(|app_handle, event| match event.id.as_ref() {
                        "show-window" => show_main_window(app_handle),
                        "quit-app" => {
                            EXITING.store(true, Ordering::SeqCst);
                            app_handle.exit(0);
                        }
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            show_main_window(tray.app_handle());
                        }
                    })
                    .build(app)?;
            }

            // 内置 MCP 服务：仅监听 127.0.0.1，随应用启动后台常驻。
            mcp::start(app.handle().clone());

            let launch_paths = collect_launch_paths(&std::env::args().collect::<Vec<_>>());
            // 首次启动携带的文件同样登记授权，保证页数探测可用。
            commands::authorize_paths(&launch_paths);
            if !launch_paths.is_empty() {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(400));
                    let _ = handle.emit("files-added", launch_paths);
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_system_printers,
            commands::pick_files,
            commands::pick_folder_files,
            commands::expand_file_paths,
            commands::run_print_batch,
            commands::pause_print_batch,
            commands::resume_print_batch,
            commands::cancel_print_batch,
            commands::check_for_app_update,
            commands::download_and_install_update,
            commands::open_release_page,
            commands::open_external_url,
            commands::validate_supported_path,
            commands::probe_document_info,
            commands::probe_file_times,
            commands::get_log_status,
            commands::set_log_retention_days,
            commands::append_log_entries,
            commands::export_log_bundle,
            mcp::get_mcp_status,
            mcp::start_mcp_server,
            mcp::stop_mcp_server,
            mcp::set_mcp_port,
            documents::preview::prepare_document_preview,
            documents::preview::render_document_preview_page
        ])
        .run(tauri::generate_context!())
        .expect("error while running PrintAssist");
}
