#!/usr/bin/env python3
"""Достаёт иконку приложения из общего реестра (хвост файла общих обоев).

Админ загружает иконку в админ-панели сайта (premium.html) → она пишется в
реестр после маркера ::IS2125REG1:: → этот скрипт читает её при сборке APK.
Выход: файл-картинка в argv[1], код возврата 0 при успехе, 1 если иконки нет.
"""
import base64
import json
import sys
import urllib.request

META_URL = "https://schedule-durak.volshebnikeldar3.workers.dev/default-wallpaper"
MARKER = b"::IS2125REG1::"


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: fetch_icon.py <out-path>", file=sys.stderr)
        return 1
    out_path = sys.argv[1]
    try:
        with urllib.request.urlopen(META_URL, timeout=20) as resp:
            meta = json.load(resp)
        if not meta.get("hasWallpaper"):
            print("реестр: обои не заданы", file=sys.stderr)
            return 1
        updated = int(meta.get("updatedAt") or 1)
        raw_url = f"{META_URL}?raw=1&v={updated}"
        with urllib.request.urlopen(raw_url, timeout=30) as resp:
            data = resp.read()
        idx = data.rfind(MARKER)
        if idx < 0:
            print("реестр: маркер не найден", file=sys.stderr)
            return 1
        reg = json.loads(data[idx + len(MARKER):].decode("utf-8"))
        icon = reg.get("icon")
        if not isinstance(icon, str) or not icon.startswith("data:image/"):
            print("реестр: иконка не задана", file=sys.stderr)
            return 1
        header, _, b64 = icon.partition(",")
        raw = base64.b64decode(b64)
        if not raw:
            print("реестр: пустые данные", file=sys.stderr)
            return 1
        with open(out_path, "wb") as f:
            f.write(raw)
        print(f"иконка из реестра: {len(raw)} байт ({header})")
        return 0
    except Exception as exc:  # noqa: BLE001 — фолбэк на иконку по умолчанию
        print(f"fetch_icon failed: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
