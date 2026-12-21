#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// Десктоп-версия «Расписание»: поднимает тот же локальный Rust-сервер со
/// встроенным сайтом (schedule_core — общий с APK) и открывает его в окне
/// WebView с названием «Расписание».
fn main() {
    let url = schedule_core::start_server();
    tauri::Builder::default()
        .setup(move |app| {
            tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::External(url.parse().expect("некорректный URL локального сервера")),
            )
            .title("Расписание")
            .inner_size(460.0, 880.0)
            .min_inner_size(360.0, 600.0)
            .center()
            .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("не удалось запустить приложение «Расписание»");
}
