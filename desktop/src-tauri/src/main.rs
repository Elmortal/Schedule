#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::Manager;

/// Номер сборки, зашитый на этапе компиляции (CI передаёт DESKTOP_BUILD_CODE).
/// Локальная сборка без переменной = u64::MAX → баннер обновления не показывается.
fn version_code() -> u64 {
    option_env!("DESKTOP_BUILD_CODE")
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(u64::MAX)
}

const RELEASE_URL: &str = "https://github.com/Elmortal/Schedule/releases/download/desktop-latest/";

fn main() {
    let url = schedule_core::start_server();
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![install_update])
        .setup(move |app| {
            let window = tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::External(url.parse().expect("некорректный URL локального сервера")),
            )
            .title("Расписание")
            .inner_size(460.0, 880.0)
            .min_inner_size(360.0, 600.0)
            .center()
            .build()?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(4));
                check_update(&handle);
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("не удалось запустить приложение «Расписание»");
}

fn eval_js(app: &tauri::AppHandle, js: &str) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.eval(js);
    }
}

fn report(app: &tauri::AppHandle, msg: &str) {
    let msg = msg.replace(['\\', '"'], "");
    eval_js(app, &format!("window.__apkUpdateError&&window.__apkUpdateError('{msg}');"));
}

/// OTA-проверка: version.json в релизе desktop-latest → баннер «Обновить»
/// (тот же UI, что в APK; кнопка зовёт команду install_update).
fn check_update(app: &tauri::AppHandle) {
    let text = match ureq::get(&format!("{RELEASE_URL}version.json"))
        .timeout(std::time::Duration::from_secs(12))
        .call()
    {
        Ok(r) => r,
        Err(_) => return,
    };
    let v: serde_json::Value = match text.into_json() {
        Ok(v) => v,
        Err(_) => return,
    };
    let latest = v.get("versionCode").and_then(|x| x.as_u64()).unwrap_or(0);
    let current = version_code();
    if latest <= current {
        return;
    }
    let name = v
        .get("versionName")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .replace(['\\', '"'], "");
    let js = format!(
        "window.AppUpdate={{installLatest:function(){{window.__TAURI__.core.invoke('install_update');}}}};\
         window.__onApkUpdate&&window.__onApkUpdate({{\"latest\":{latest},\"current\":{current},\"versionName\":\"{name}\"}});"
    );
    eval_js(app, &js);
}

#[tauri::command]
fn install_update(app: tauri::AppHandle) {
    std::thread::spawn(move || do_update(app));
}

fn download(name: &str, dest: &std::path::Path) -> Result<(), String> {
    let resp = ureq::get(&format!("{RELEASE_URL}{name}"))
        .timeout(std::time::Duration::from_secs(300))
        .call()
        .map_err(|e| format!("скачивание не удалось: {e}"))?;
    let mut reader = resp.into_reader();
    let mut file = std::fs::File::create(dest).map_err(|e| e.to_string())?;
    std::io::copy(&mut reader, &mut file).map_err(|e| e.to_string())?;
    Ok(())
}

/// Обновление: качаем ТОЛЬКО новый установщик/AppImage из релиза.
/// Данные (кошелёк, подписка, настройки) сохраняются: они лежат в профиле
/// WebView (LOCALAPPDATA / ~/.local/share), а установка меняет только файлы программы.
fn do_update(app: tauri::AppHandle) {
    #[cfg(windows)]
    {
        let dest = std::env::temp_dir().join("schedule-setup.exe");
        if let Err(e) = download("Schedule_1.0.0_x64-setup.exe", &dest) {
            report(&app, &e);
            return;
        }
        // Тихая установка поверх (NSIS /S) + перезапуск; приложение закрывается первым,
        // чтобы установщик мог заменить файлы. Профиль данных не затирается.
        let cmd = format!(
            "ping -n 3 127.0.0.1 >nul & \"{}\" /S & start \"\" \"%LOCALAPPDATA%\\Programs\\Schedule\\Schedule.exe\"",
            dest.display()
        );
        match std::process::Command::new("cmd").arg("/C").arg(&cmd).spawn() {
            Ok(_) => std::process::exit(0),
            Err(e) => report(&app, &format!("не удалось запустить установщик: {e}")),
        }
        return;
    }
    #[cfg(target_os = "linux")]
    {
        // AppImage: файл программы заменяется на месте, профиль не трогается.
        if let Ok(appimage) = std::env::var("APPIMAGE") {
            let tmp = std::path::PathBuf::from(format!("{appimage}.new"));
            if let Err(e) = download("Schedule_1.0.0_amd64.AppImage", &tmp) {
                report(&app, &e);
                return;
            }
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755));
            }
            if let Err(e) = std::fs::rename(&tmp, &appimage) {
                report(&app, &format!("не удалось заменить файл: {e}"));
                return;
            }
            match std::process::Command::new(&appimage).spawn() {
                Ok(_) => std::process::exit(0),
                Err(e) => report(&app, &format!("не удалось перезапустить: {e}")),
            }
            return;
        }
        // .deb: ставим через pkexec (система спросит пароль) — данные не трогаются.
        let dest = std::env::temp_dir().join("schedule-update.deb");
        if let Err(e) = download("Schedule_1.0.0_amd64.deb", &dest) {
            report(&app, &e);
            return;
        }
        match std::process::Command::new("pkexec").arg("dpkg").arg("-i").arg(&dest).spawn() {
            Ok(_) => eval_js(
                &app,
                "(function(){var b=document.getElementById('apkUpdateBar');if(b){var s=b.querySelector('span');if(s)s.textContent='✅ Обновление установится — открой приложение заново';}})();",
            ),
            Err(e) => report(&app, &format!("не удалось запустить установщик: {e}")),
        }
        return;
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        report(&app, "обновление поддерживается на Windows и Linux");
    }
}
