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

/// Публичный ключ подписи OTA-манифеста (tools/sign_release.py, signing/).
const OTA_PUBLIC_KEY: &str = "-----BEGIN PUBLIC KEY-----\n\
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA69PKk1FSw5sZBpIfv3kj\n\
yDEsv1mrPhSO2RwU4Ai0o/Ps8JQcaG1hwOnLIEd7G4pJXiA5YN6wbIsNS7//xQjj\n\
2yJKOTOlcDIp9L/rdn5WqBQeyHAj2zziqdIhLjqMhtqioBUghApjekYFaA6VwLMR\n\
Qm7cW3+joIAQ5RnS8DaGlIG+We5Z68W3GvUSwZiiloqFJ5vnmRJYMe+dNZKNHcTA\n\
Sp0yDSP9PtbRr/a7jl81JcMpTeiNFJfA3ULttdJp8G9dFCC8GXa+w9HgkmwtGdyO\n\
F8QdxmNR8jsP9sJ0RTrdp3QDCGbr4XryhpzdmD7/kD3Vpp5h2NOR6NOcLUueuW6V\n\
awIDAQAB\n\
-----END PUBLIC KEY-----\n";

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

fn fetch_version_json() -> Result<serde_json::Value, String> {
    let resp = ureq::get(&format!("{RELEASE_URL}version.json"))
        .timeout(std::time::Duration::from_secs(12))
        .call()
        .map_err(|e| format!("нет version.json: {e}"))?;
    resp.into_json().map_err(|e| format!("version.json битый: {e}"))
}

/// Проверка RSA-SHA256-подписи манифеста.
/// Каноническая строка обязана совпадать с tools/sign_release.py и MainActivity.java.
fn verify_manifest(v: &serde_json::Value) -> Result<(), String> {
    use base64::Engine;
    use rsa::pkcs1v15::VerifyingKey;
    use rsa::pkcs8::DecodePublicKey;
    use rsa::signature::Verifier;
    use rsa::RsaPublicKey;

    let code = v.get("versionCode").and_then(|x| x.as_u64()).ok_or("нет versionCode")?;
    let name = v.get("versionName").and_then(|x| x.as_str()).ok_or("нет versionName")?;
    let channel = v.get("channel").and_then(|x| x.as_str()).ok_or("нет channel")?;
    let files = v.get("files").and_then(|x| x.as_object()).ok_or("нет files")?;
    let sig_b64 = v.get("sig").and_then(|x| x.as_str()).ok_or("нет подписи")?;

    let mut canon = format!("v1\n{code}\n{name}\n{channel}\n");
    let mut names: Vec<&String> = files.keys().collect();
    names.sort();
    for n in names {
        let h = files[n].as_str().ok_or("хеш не строка")?;
        canon.push_str(n);
        canon.push(':');
        canon.push_str(h);
        canon.push('\n');
    }

    let sig = base64::engine::general_purpose::STANDARD
        .decode(sig_b64)
        .map_err(|_| "подпись не base64".to_string())?;
    let key = RsaPublicKey::from_public_key_pem(OTA_PUBLIC_KEY).map_err(|e| e.to_string())?;
    let verifying_key = VerifyingKey::<sha2::Sha256>::new(key);
    let sig = rsa::pkcs1v15::Signature::try_from(sig.as_slice())
        .map_err(|_| "подпись битая".to_string())?;
    verifying_key
        .verify(canon.as_bytes(), &sig)
        .map_err(|_| "подпись не прошла".to_string())
}

fn sha256_file(path: &std::path::Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Сверка скачанного файла с хешем из подписанного манифеста.
fn check_hash(path: &std::path::Path, expect: &str) -> Result<(), String> {
    let actual = sha256_file(path)?;
    if actual != expect {
        let _ = std::fs::remove_file(path);
        return Err("хеш файла не совпал — обновление отклонено".to_string());
    }
    Ok(())
}

/// OTA-проверка: подписанный version.json в релизе desktop-latest → баннер «Обновить»
/// (тот же UI, что в APK; кнопка зовёт команду install_update).
fn check_update(app: &tauri::AppHandle) {
    let v = match fetch_version_json() {
        Ok(v) => v,
        Err(_) => return,
    };
    if let Err(e) = verify_manifest(&v) {
        report(app, &format!("подпись обновления: {e}"));
        return;
    }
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

/// Обновление: качаем ТОЛЬКО новый установщик/AppImage из релиза,
/// после проверки подписи манифеста и SHA-256 файла.
/// Данные (кошелёк, подписка, настройки) сохраняются: они лежат в профиле
/// WebView (LOCALAPPDATA / ~/.local/share), а установка меняет только файлы программы.
fn do_update(app: tauri::AppHandle) {
    // 1) Свежий манифест: подпись обязательна, хеш — из него же.
    let man = match fetch_version_json().and_then(|v| {
        verify_manifest(&v)?;
        Ok(v)
    }) {
        Ok(v) => v,
        Err(e) => {
            report(&app, &format!("манифест обновления: {e}"));
            return;
        }
    };
    // Портативная версия (запущена не из %LOCALAPPDATA%\Programs\Schedule)
    // обновляет сама себя; установленная — ставит setup поверх.
    let portable_win = cfg!(windows)
        && std::env::current_exe()
            .map(|p| !p.to_string_lossy().to_lowercase().contains("\\programs\\schedule\\"))
            .unwrap_or(false);
    let asset = if cfg!(windows) {
        if portable_win {
            "Schedule_1.0.0_x64-portable.exe"
        } else {
            "Schedule_1.0.0_x64-setup.exe"
        }
    } else if std::env::var("APPIMAGE").is_ok() {
        "Schedule_1.0.0_amd64.AppImage"
    } else {
        "Schedule_1.0.0_amd64.deb"
    };
    let expect = match man
        .get("files")
        .and_then(|f| f.get(asset))
        .and_then(|x| x.as_str())
    {
        Some(h) => h.to_lowercase(),
        None => {
            report(&app, &format!("нет хеша {asset} в манифесте"));
            return;
        }
    };

    #[cfg(windows)]
    {
        if portable_win {
            // Портативка: качаем свежий exe рядом со старым, после выхода
            // move /Y подменяет файл и запускает обновлённую копию.
            // Профиль данных (LOCALAPPDATA) не затирается — обновляется только exe.
            let exe = match std::env::current_exe() {
                Ok(p) => p,
                Err(e) => {
                    report(&app, &format!("не удалось определить путь exe: {e}"));
                    return;
                }
            };
            let dir = exe
                .parent()
                .map(|p| p.to_path_buf())
                .unwrap_or_else(std::env::temp_dir);
            let tmp = dir.join("Schedule.new.exe");
            if let Err(e) = download(asset, &tmp).and_then(|()| check_hash(&tmp, &expect)) {
                report(&app, &e);
                return;
            }
            let cmd = format!(
                "ping -n 4 127.0.0.1 >nul & move /Y \"{}\" \"{}\" & start \"\" \"{}\"",
                tmp.display(),
                exe.display(),
                exe.display()
            );
            match std::process::Command::new("cmd").arg("/C").arg(&cmd).spawn() {
                Ok(_) => std::process::exit(0),
                Err(e) => report(&app, &format!("не удалось перезапустить обновление: {e}")),
            }
            return;
        }
        let dest = std::env::temp_dir().join("schedule-setup.exe");
        if let Err(e) = download(asset, &dest).and_then(|()| check_hash(&dest, &expect)) {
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
            if let Err(e) = download(asset, &tmp).and_then(|()| check_hash(&tmp, &expect)) {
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
        if let Err(e) = download(asset, &dest).and_then(|()| check_hash(&dest, &expect)) {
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
