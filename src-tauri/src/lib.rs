pub mod commands;
pub mod contracts;
pub mod documents;
pub mod ingress;
pub mod logging;
pub mod printers;
pub mod printing;

use crate::ingress::collect_launch_paths;
use tauri::{Emitter, Manager};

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
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
            }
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
                use tauri::Manager;
                let window = app.get_webview_window("main").unwrap();
                window.set_icon(
                    tauri::image::Image::from_bytes(include_bytes!("../icons/icon.ico"))
                        .expect("Failed to load icon"),
                )?;
            }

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
            documents::preview::prepare_document_preview,
            documents::preview::render_document_preview_page
        ])
        .run(tauri::generate_context!())
        .expect("error while running PrintAssist");
}
