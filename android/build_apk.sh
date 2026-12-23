#!/usr/bin/env bash
# Сборка APK «Расписание ИС-2.1-25»: Rust-ядро (встроенный HTTP-сервер со сайтом)
# + тонкая Java WebView-оболочка. Требует Android SDK (ANDROID_HOME),
# NDK (ANDROID_NDK_HOME), rustup + cargo-ndk, JDK. Ключ подписи — в signing/.
set -euo pipefail
cd "$(dirname "$0")"          # android/

rm -rf build stage out
mkdir -p build stage out rust/assets

echo "==> Сайт расписания (из корня репозитория)"
for f in index.html premium.html; do
  cp "../$f" "rust/assets/$f"
  echo "    $f — $(wc -c < "rust/assets/$f") байт"
done
# Превью: поддерживаем и .jpg, и .jpeg (владелец мог заменить файл)
PREVIEW_SRC=""
for cand in preview.jpg preview.jpeg; do
  if [ -f "../$cand" ]; then PREVIEW_SRC="../$cand"; break; fi
done
if [ -n "$PREVIEW_SRC" ]; then
  cp "$PREVIEW_SRC" rust/assets/preview.jpg
  echo "    preview ← ${PREVIEW_SRC#../} — $(wc -c < rust/assets/preview.jpg) байт"
else
  : > rust/assets/preview.jpg
  echo "    preview отсутствует — пустой placeholder для include_bytes"
fi
# HTML вшивается в бинарник сжатым (см. rust/src/lib.rs): меньше APK и память
echo "==> HTML gzip (вшивается в .so сжатым)"
gzip -9 -c rust/assets/index.html > rust/assets/index.html.gz
gzip -9 -c rust/assets/premium.html > rust/assets/premium.html.gz
echo "    index.html.gz — $(wc -c < rust/assets/index.html.gz) байт (было $(wc -c < rust/assets/index.html))"
echo "    premium.html.gz — $(wc -c < rust/assets/premium.html.gz) байт (было $(wc -c < rust/assets/premium.html))"

export PATH="$HOME/.cargo/bin:$PATH"
BT="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)"
PLATFORM="$(ls -d "$ANDROID_HOME"/platforms/android-* | sort -V | tail -1)"
JAR="$PLATFORM/android.jar"
NDK="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-}}"
[ -n "$NDK" ] && [ -d "$NDK" ] || { echo "ANDROID_NDK_HOME не задан или не существует"; exit 1; }
command -v zip >/dev/null || sudo apt-get install -y zip
echo "==> build-tools: $BT | platform: $PLATFORM | ndk: $NDK"

echo "==> Rust → .so (armeabi-v7a, arm64-v8a, x86_64)"
export ANDROID_NDK_HOME="$NDK"
(cd rust && cargo ndk \
    -t armv7-linux-androideabi \
    -t aarch64-linux-android \
    -t x86_64-linux-android \
    -o ../stage/lib build --release)
find stage/lib -name '*.so' -exec ls -la {} \;

echo "==> Java → classes.dex"
mkdir -p build/classes build/dex
javac -nowarn -classpath "$JAR" -d build/classes java/is2125/schedule/*.java
"$BT/d8" --lib "$JAR" --min-api 24 --output build/dex build/classes/is2125/schedule/*.class

echo "==> Иконка приложения"
ICON_SRC=""
if python3 fetch_icon.py build/registry-icon.png; then
  ICON_SRC="build/registry-icon.png"
elif [ -n "$PREVIEW_SRC" ]; then
  ICON_SRC="$PREVIEW_SRC"
  echo "    иконка по умолчанию (кроп ${PREVIEW_SRC#../})"
else
  echo "    источника нет — оставляем иконки из репозитория"
fi
if [ -n "$ICON_SRC" ]; then
  command -v convert >/dev/null 2>&1 || sudo apt-get install -y imagemagick
  for d in mdpi:48 hdpi:72 xhdpi:96 xxhdpi:144 xxxhdpi:192; do
    dir="res/mipmap-${d%%:*}"
    size="${d##*:}"
    mkdir -p "$dir"
    convert "$ICON_SRC" -resize "${size}x${size}^" -gravity center -extent "${size}x${size}" "$dir/ic_launcher.png"
  done
  echo "    источник: $ICON_SRC"
fi

echo "==> Ресурсы (aapt2 compile)"
"$BT/aapt2" compile --dir res -o build/res.zip

echo "==> aapt2 link (манифест)"
VC="${GITHUB_RUN_NUMBER:-$(( $(date +%s) % 2000000000 ))}"
"$BT/aapt2" link \
  --manifest AndroidManifest.xml \
  -I "$JAR" \
  -R build/res.zip \
  --auto-add-overlay \
  --min-sdk-version 24 \
  --target-sdk-version 34 \
  --version-code "$VC" \
  --version-name "1.0.${VC}" \
  -o build/base.apk

(cd build/dex && zip -q -0 ../base.apk classes.dex)

KEY="${SIGN_KEY:-signing/key.pk8}"
CERT="${SIGN_CERT:-signing/cert.pem}"
[ -f "$KEY" ] && [ -f "$CERT" ] || { echo "Нет ключа подписи: $KEY / $CERT"; exit 1; }

add_libs() { # $1 = путь к apk (абс.), далее — ABI
  local apk="$1"; shift
  local abi
  for abi in "$@"; do
    (cd stage && zip -q -r0 "$apk" "lib/$abi")
  done
}

sign_apk() { # $1 = выровненный apk, $2 = имя выхода
  "$BT/zipalign" -f 4 "$1" "build/aligned.apk"
  "$BT/apksigner" sign --key "$KEY" --cert "$CERT" --out "out/$2" "build/aligned.apk"
  "$BT/apksigner" verify --print-certs "out/$2" > /dev/null
  echo "    ✓ out/$2 — $(wc -c < "out/$2") байт"
}

echo "==> Универсальный APK (все ABI)"
cp build/base.apk build/uni.apk
add_libs "$(pwd)/build/uni.apk" armeabi-v7a arm64-v8a x86_64
sign_apk build/uni.apk "Schedule-universal.apk"

for abi in armeabi-v7a arm64-v8a x86_64; do
  echo "==> Сплит: $abi"
  cp build/base.apk "build/split-$abi.apk"
  add_libs "$(pwd)/build/split-$abi.apk" "$abi"
  sign_apk "build/split-$abi.apk" "Schedule-$abi.apk"
done

echo "==> Готово:"
ls -la out
