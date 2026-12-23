//! Ядро приложения «Расписание ИС-2.1-25» (Android, Rust).
//!
//! Запускает встроенный HTTP-сервер на 127.0.0.1 со ВСЕМ сайтом расписания
//! (index.html + premium.html + превью) и отдаёт Kotlin-оболочке URL для WebView.
//! Локальный сервер нужен, чтобы работали localStorage (кошелёк, подписка, чат),
//! fetch к игровым сервисам и WebSocket — на file:// это всё ломается,
//! а адрес 127.0.0.1 браузер считает «доверенным» (secure context).
//!
//! HTML вшит в gzip-виде: бинарник и «горячие» страницы в памяти меньше
//! примерно на 440 КБ; WebView всегда шлёт Accept-Encoding: gzip, а для
//! клиентов без gzip страница распаковывается на лету (потоково).

#[cfg(target_os = "android")]
use jni::objects::{JClass, JObject};
#[cfg(target_os = "android")]
use jni::sys::jstring;
#[cfg(target_os = "android")]
use jni::JNIEnv;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::OnceLock;
use std::thread;

/// Сайт расписания вшивается в бинарник — APK полностью офлайновый.
const INDEX_GZ: &[u8] = include_bytes!("../assets/index.html.gz");
const PREMIUM_GZ: &[u8] = include_bytes!("../assets/premium.html.gz");
const PREVIEW: &[u8] = include_bytes!("../assets/preview.jpg");

/// (content-type, данные, данные сжаты gzip?)
fn route(path: &str) -> Option<(&'static str, &'static [u8], bool)> {
    match path {
        "/" | "/index.html" => Some(("text/html; charset=utf-8", INDEX_GZ, true)),
        "/premium.html" => Some(("text/html; charset=utf-8", PREMIUM_GZ, true)),
        "/preview.jpg" => Some(("image/jpeg", PREVIEW, false)),
        _ => None,
    }
}

fn handle(mut stream: TcpStream) {
    let mut buf = [0u8; 4096];
    let n = match stream.read(&mut buf) {
        Ok(n) if n > 0 => n,
        _ => return,
    };
    let req = String::from_utf8_lossy(&buf[..n]);
    let path = req.split_whitespace().nth(1).unwrap_or("/");
    let path = path.split(['?', '#']).next().unwrap_or("/");
    let wants_gzip = req
        .lines()
        .map(|l| l.to_ascii_lowercase())
        .find(|l| l.starts_with("accept-encoding:"))
        .map(|l| l.contains("gzip"))
        .unwrap_or(false);

    match route(path) {
        Some((ct, data, is_gz)) => {
            if is_gz && wants_gzip {
                // Отдаём готовый gzip — страница не занимает места в памяти распакованной.
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: {ct}\r\nContent-Encoding: gzip\r\nContent-Length: {}\r\n\
                     Access-Control-Allow-Origin: *\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
                    data.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(data);
                let _ = stream.flush();
            } else if is_gz {
                // Клиент без gzip: распаковываем на лету, потоково (без большой копии в RAM).
                let head = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n\
                     Access-Control-Allow-Origin: *\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n";
                let _ = stream.write_all(head.as_bytes());
                let mut dec = flate2::read::GzDecoder::new(data);
                let _ = std::io::copy(&mut dec, &mut stream);
                let _ = stream.flush();
            } else {
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: {ct}\r\nContent-Length: {}\r\n\
                     Access-Control-Allow-Origin: *\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
                    data.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(data);
                let _ = stream.flush();
            }
        }
        None => {
            let _ = stream.write_all(
                b"HTTP/1.1 404 Not Found\r\nContent-Type: text/plain; charset=utf-8\r\n\
                  Content-Length: 13\r\nConnection: close\r\n\r\n404 Not Found",
            );
            let _ = stream.flush();
        }
    }
}

/// Поднимает сервер (один раз на процесс) и возвращает адрес главной страницы.
///
/// ВАЖНО: порт должен быть СТАБИЛЬНЫМ между запусками. Origin
/// `http://127.0.0.1:<port>` — это ключ хранилища localStorage WebView:
/// при случайном порте кошелёк/подписка/настройки «сбрасывались» бы при
/// каждом перезапуске и при обновлении приложения.
pub fn start_server() -> String {
    static URL: OnceLock<String> = OnceLock::new();
    URL.get_or_init(|| {
        let listener = bind_stable().expect("не удалось привязать порт");
        let port = listener.local_addr().expect("local_addr").port();
        thread::spawn(move || {
            for stream in listener.incoming() {
                match stream {
                    Ok(s) => {
                        let _ = thread::spawn(move || handle(s));
                    }
                    Err(_) => break,
                }
            }
        });
        format!("http://127.0.0.1:{port}/index.html")
    })
    .clone()
}

/// Фиксированный диапазон вместо «0»: сначала пробуем постоянные порты
/// (стабильный origin → сохранность данных), крайний случай — случайный.
fn bind_stable() -> std::io::Result<TcpListener> {
    for port in [47821u16, 47822, 47823, 47824] {
        if let Ok(l) = TcpListener::bind(("127.0.0.1", port)) {
            return Ok(l);
        }
    }
    TcpListener::bind(("127.0.0.1", 0))
}

/// JNI: `Native.startServer()` → «http://127.0.0.1:PORT/index.html».
/// Компилируется только под Android (см. Cargo.toml).
#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_is2125_schedule_Native_startServer(
    env: JNIEnv,
    _class: JClass,
) -> jstring {
    let url = start_server();
    match env.new_string(url) {
        Ok(s) => JObject::from(s).into_raw() as jstring,
        Err(_) => std::ptr::null_mut(),
    }
}
