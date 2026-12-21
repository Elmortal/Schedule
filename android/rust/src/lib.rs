//! Ядро приложения «Расписание ИС-2.1-25» (Android, Rust).
//!
//! Запускает встроенный HTTP-сервер на 127.0.0.1 со ВСЕМ сайтом расписания
//! (index.html + premium.html + превью) и отдаёт Kotlin-оболочке URL для WebView.
//! Локальный сервер нужен, чтобы работали localStorage (кошелёк, подписка, чат),
//! fetch к игровым сервисам и WebSocket — на file:// это всё ломается,
//! а адрес 127.0.0.1 браузер считает «доверенным» (secure context).

use jni::objects::{JClass, JObject};
use jni::sys::jstring;
use jni::JNIEnv;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::OnceLock;
use std::thread;

/// Сайт расписания вшивается в бинарник — APK полностью офлайновый.
const INDEX: &[u8] = include_bytes!("../assets/index.html");
const PREMIUM: &[u8] = include_bytes!("../assets/premium.html");
const PREVIEW: &[u8] = include_bytes!("../assets/preview.jpg");

fn route(path: &str) -> Option<(&'static str, &'static [u8])> {
    match path {
        "/" | "/index.html" => Some(("text/html; charset=utf-8", INDEX)),
        "/premium.html" => Some(("text/html; charset=utf-8", PREMIUM)),
        "/preview.jpg" => Some(("image/jpeg", PREVIEW)),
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

    let (status, ct, body): (&str, &str, &[u8]) = match route(path) {
        Some((ct, body)) => ("200 OK", ct, body),
        None => ("404 Not Found", "text/plain; charset=utf-8", b"404 Not Found"),
    };
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {ct}\r\nContent-Length: {}\r\n\
         Access-Control-Allow-Origin: *\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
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
    TcpListener::bind("127.0.0.1:0")
}

/// JNI: `Native.startServer()` → «http://127.0.0.1:PORT/index.html».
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
