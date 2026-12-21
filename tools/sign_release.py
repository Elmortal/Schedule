#!/usr/bin/env python3
"""Подписывает version.json для OTA-обновлений (RSA-SHA256 через openssl).

Каноническая строка (одинакова во всех клиентах — Java, Rust, JS-тест):
    v1\\n<versionCode>\\n<versionName>\\n<channel>\\n<имя>:<sha256>\\n...
имена файлов отсортированы по возрастанию (ASCII).

Использование:
    python3 tools/sign_release.py --key signing/update-private.pem \
        --channel apk --version-code 42 --version-name 1.0.42 \
        --out out/version.json out/*.apk
"""
import argparse
import base64
import hashlib
import json
import os
import subprocess
import sys
import tempfile


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def canonical(version_code, version_name, channel, files):
    parts = ["v1\n", str(version_code), "\n", version_name, "\n", channel, "\n"]
    for name in sorted(files):
        parts.append(name)
        parts.append(":")
        parts.append(files[name])
        parts.append("\n")
    return "".join(parts)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--key", required=True, help="PEM с приватным RSA-ключом")
    ap.add_argument("--channel", required=True, help="apk | desktop")
    ap.add_argument("--version-code", type=int, required=True)
    ap.add_argument("--version-name", required=True)
    ap.add_argument("--out", required=True, help="куда записать version.json")
    ap.add_argument("files", nargs="+", help="файлы дистрибутива")
    a = ap.parse_args()

    files = {}
    for path in a.files:
        if not os.path.isfile(path):
            sys.exit(f"нет файла: {path}")
        files[os.path.basename(path)] = sha256_file(path)
    if not files:
        sys.exit("нет файлов для подписи")

    canon = canonical(a.version_code, a.version_name, a.channel, files).encode("utf-8")
    with tempfile.TemporaryDirectory() as td:
        canon_path = os.path.join(td, "canon.bin")
        sig_path = os.path.join(td, "sig.bin")
        with open(canon_path, "wb") as f:
            f.write(canon)
        subprocess.run(
            ["openssl", "dgst", "-sha256", "-sign", a.key, "-out", sig_path, canon_path],
            check=True,
        )
        with open(sig_path, "rb") as f:
            sig = base64.b64encode(f.read()).decode("ascii")

    manifest = {
        "versionCode": a.version_code,
        "versionName": a.version_name,
        "channel": a.channel,
        "files": files,
        "sig": sig,
    }
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(manifest, f, separators=(",", ":"), ensure_ascii=False)
    print(f"подписано файлов: {len(files)} -> {a.out}")


if __name__ == "__main__":
    main()
