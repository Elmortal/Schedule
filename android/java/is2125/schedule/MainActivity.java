package is2125.schedule;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

/**
 * Тонкая WebView-оболочка над Rust-ядром.
 * Весь функционал расписания (игры, чат, кошелёк, премиум) — это сам сайт;
 * Java-слой только настраивает WebView и права.
 */
public class MainActivity extends Activity {
    private static final String TAG = "ScheduleApp";
    /** Публичный ключ подписи OTA-манифеста (tools/sign_release.py, signing/). */
    private static final String OTA_PUBLIC_KEY =
            "-----BEGIN PUBLIC KEY-----\n"
            + "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA69PKk1FSw5sZBpIfv3kj\n"
            + "yDEsv1mrPhSO2RwU4Ai0o/Ps8JQcaG1hwOnLIEd7G4pJXiA5YN6wbIsNS7//xQjj\n"
            + "2yJKOTOlcDIp9L/rdn5WqBQeyHAj2zziqdIhLjqMhtqioBUghApjekYFaA6VwLMR\n"
            + "Qm7cW3+joIAQ5RnS8DaGlIG+We5Z68W3GvUSwZiiloqFJ5vnmRJYMe+dNZKNHcTA\n"
            + "Sp0yDSP9PtbRr/a7jl81JcMpTeiNFJfA3ULttdJp8G9dFCC8GXa+w9HgkmwtGdyO\n"
            + "F8QdxmNR8jsP9sJ0RTrdp3QDCGbr4XryhpzdmD7/kD3Vpp5h2NOR6NOcLUueuW6V\n"
            + "awIDAQAB\n"
            + "-----END PUBLIC KEY-----\n";
    private WebView web;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        String url;
        try {
            url = Native.startServer();
        } catch (Throwable t) {
            Log.e(TAG, "не удалось запустить локальный сервер", t);
            Toast.makeText(this, "Не удалось запустить приложение", Toast.LENGTH_LONG).show();
            finish();
            return;
        }

        // Права: геолокация (погода/город) и микрофон (голосовые в чате)
        try {
            if (checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED
                    || checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{
                        android.Manifest.permission.ACCESS_FINE_LOCATION,
                        android.Manifest.permission.RECORD_AUDIO
                }, 1);
            }
        } catch (Throwable ignored) {}

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);                    // localStorage: кошелёк, подписка, чат
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);    // 🎶 песни в режиме фокуса
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                String host = u.getHost() == null ? "" : u.getHost();
                if (host.equals("127.0.0.1") || host.equals("localhost")) {
                    return false; // свой сайт — внутри приложения
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u)); // внешние ссылки → браузер
                } catch (Exception ignored) {}
                return true;
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback cb) {
                boolean granted = checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION)
                        == PackageManager.PERMISSION_GRANTED;
                cb.invoke(origin, granted, false);
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                java.util.ArrayList<String> ok = new java.util.ArrayList<>();
                for (String res : request.getResources()) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)
                            && checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)
                            == PackageManager.PERMISSION_GRANTED) {
                        ok.add(res);
                    }
                }
                if (ok.isEmpty()) request.deny();
                else request.grant(ok.toArray(new String[0]));
            }
        });

        setContentView(web);
        String deep = pickDeepLinkTarget();
        web.loadUrl(deep == null ? url : url.substring(0, url.lastIndexOf('/') + 1) + deep);
        setupAppUpdate();
    }

    /**
     * Deep link schedule://premium.html → "premium.html" (белый список символов).
     * null — открываем главную, как обычно.
     */
    private String pickDeepLinkTarget() {
        try {
            Uri data = getIntent() == null ? null : getIntent().getData();
            if (data == null || !"schedule".equals(data.getScheme())) return null;
            String t = data.getHost();
            if (t == null || t.isEmpty()) {
                String ssp = data.getSchemeSpecificPart();
                t = ssp == null ? "" : ssp.replaceFirst("^//", "");
            }
            if (t != null && t.matches("[A-Za-z0-9._-]{1,64}")) return t;
        } catch (Throwable ignored) {}
        return null;
    }

    // ===== ⬆️ OTA: проверка обновления и установка APK через системный установщик =====

    private int localVersionCode() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    /** Подбирает APK под ABI устройства (иначе — universal). */
    private String pickApkAsset() {
        try {
            for (String abi : android.os.Build.SUPPORTED_ABIS) {
                if ("arm64-v8a".equals(abi)) return "Schedule-arm64-v8a.apk";
                if ("armeabi-v7a".equals(abi)) return "Schedule-armeabi-v7a.apk";
                if ("x86_64".equals(abi)) return "Schedule-x86_64.apk";
            }
        } catch (Throwable ignored) {}
        return "Schedule-universal.apk";
    }

    private String httpGet(String url, int timeoutMs) throws Exception {
        java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
        c.setConnectTimeout(timeoutMs);
        c.setReadTimeout(timeoutMs);
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("User-Agent", "Schedule-OTA");
        try {
            java.io.InputStream in = c.getInputStream();
            try {
                java.io.BufferedReader r = new java.io.BufferedReader(new java.io.InputStreamReader(in, "UTF-8"));
                StringBuilder sb = new StringBuilder();
                String line;
                while ((line = r.readLine()) != null) sb.append(line);
                r.close();
                return sb.toString();
            } finally {
                in.close();
            }
        } finally {
            c.disconnect();
        }
    }

    /** Ключ из PEM → RSA PublicKey (SPKI DER внутри Base64). */
    private java.security.PublicKey otaPublicKey() throws Exception {
        String pem = OTA_PUBLIC_KEY
                .replace("-----BEGIN PUBLIC KEY-----", "")
                .replace("-----END PUBLIC KEY-----", "")
                .replaceAll("\\s", "");
        byte[] der = android.util.Base64.decode(pem, android.util.Base64.DEFAULT);
        return java.security.KeyFactory.getInstance("RSA")
                .generatePublic(new java.security.spec.X509EncodedKeySpec(der));
    }

    /** Каноническая строка подписи — обязана совпадать с tools/sign_release.py и main.rs. */
    private static String otaCanonical(org.json.JSONObject v) throws Exception {
        org.json.JSONObject files = v.getJSONObject("files");
        java.util.ArrayList<String> names = new java.util.ArrayList<>();
        java.util.Iterator<String> it = files.keys();
        while (it.hasNext()) names.add(it.next());
        java.util.Collections.sort(names);
        StringBuilder sb = new StringBuilder("v1\n");
        sb.append(v.getLong("versionCode")).append('\n');
        sb.append(v.getString("versionName")).append('\n');
        sb.append(v.getString("channel")).append('\n');
        for (String n : names) {
            sb.append(n).append(':').append(files.getString(n)).append('\n');
        }
        return sb.toString();
    }

    /** Скачивает version.json и проверяет RSA-SHA256-подпись. Ошибка подписи → GeneralSecurityException. */
    private org.json.JSONObject fetchVerifiedManifest() throws Exception {
        String js = httpGet(
                "https://github.com/Elmortal/Schedule/releases/download/apk-latest/version.json",
                12000);
        org.json.JSONObject v = new org.json.JSONObject(js);
        if (!v.has("sig")) throw new java.security.SignatureException("нет подписи в манифесте");
        java.security.Signature s = java.security.Signature.getInstance("SHA256withRSA");
        s.initVerify(otaPublicKey());
        s.update(otaCanonical(v).getBytes("UTF-8"));
        byte[] sig = android.util.Base64.decode(v.getString("sig"), android.util.Base64.DEFAULT);
        if (!s.verify(sig)) throw new java.security.SignatureException("подпись не прошла");
        return v;
    }

    /** SHA-256 файла, lowercase hex. */
    private static String sha256Hex(java.io.File f) throws Exception {
        java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
        java.io.InputStream in = new java.io.FileInputStream(f);
        try {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
        } finally {
            in.close();
        }
        byte[] d = md.digest();
        StringBuilder sb = new StringBuilder();
        for (byte b : d) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }

    private void reportOtaError(String msg) {
        String m = (msg == null ? "ошибка обновления" : msg).replace("'", "");
        runOnUiThread(() -> web.evaluateJavascript(
                "window.__apkUpdateError&&window.__apkUpdateError('" + m + "')", null));
    }

    private void setupAppUpdate() {
        web.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public int getVersionCode() {
                return localVersionCode();
            }

            @JavascriptInterface
            public void check() {
                new Thread(() -> {
                    try {
                        org.json.JSONObject v = fetchVerifiedManifest();
                        int latest = v.getInt("versionCode");
                        int current = localVersionCode();
                        if (latest > current) {
                            String name = v.optString("versionName", "1.0." + latest).replace("\"", "");
                            String payload = "{\"latest\":" + latest + ",\"current\":" + current
                                    + ",\"versionName\":\"" + name + "\"}";
                            runOnUiThread(() -> web.evaluateJavascript(
                                    "window.__onApkUpdate&&window.__onApkUpdate(" + payload + ")", null));
                        }
                    } catch (java.security.GeneralSecurityException e) {
                        reportOtaError("подпись обновления: " + e.getMessage());
                    } catch (Throwable ignored) {
                    }
                }, "ota-check").start();
            }

            @JavascriptInterface
            public void installLatest() {
                downloadAndInstall();
            }
        }, "AppUpdate");
    }

    private void downloadAndInstall() {
        new Thread(() -> {
            try {
                org.json.JSONObject man = fetchVerifiedManifest();
                String asset = pickApkAsset();
                String expect = man.getJSONObject("files").optString(asset, "");
                if (expect.isEmpty()) throw new Exception("нет хеша для " + asset);
                String url = "https://github.com/Elmortal/Schedule/releases/download/apk-latest/"
                        + asset;
                java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
                c.setConnectTimeout(15000);
                c.setReadTimeout(120000);
                c.setInstanceFollowRedirects(true);
                c.setRequestProperty("User-Agent", "Schedule-OTA");
                java.io.File dir = getExternalFilesDir(android.os.Environment.DIRECTORY_DOWNLOADS);
                if (dir == null) dir = getFilesDir();
                java.io.File out = new java.io.File(dir, "update.apk");
                try {
                    java.io.InputStream in = c.getInputStream();
                    try {
                        java.io.OutputStream os = new java.io.FileOutputStream(out);
                        try {
                            byte[] buf = new byte[65536];
                            int n;
                            while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
                        } finally {
                            os.close();
                        }
                    } finally {
                        in.close();
                    }
                } finally {
                    c.disconnect();
                }
                String actual = sha256Hex(out);
                if (!expect.equalsIgnoreCase(actual)) {
                    throw new Exception("хеш обновления не совпал");
                }
                is2125.schedule.ApkFileProvider.target = out;
                runOnUiThread(() -> {
                    Intent i = new Intent(Intent.ACTION_VIEW);
                    i.setDataAndType(
                            Uri.parse("content://" + getPackageName() + ".apkprovider/update.apk"),
                            "application/vnd.android.package-archive");
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    try {
                        startActivity(i);
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "Не удалось открыть установщик",
                                Toast.LENGTH_LONG).show();
                    }
                });
            } catch (Throwable t) {
                String msg = t.getMessage() == null ? t.getClass().getSimpleName()
                        : t.getMessage().replace("'", "");
                runOnUiThread(() -> web.evaluateJavascript(
                        "window.__apkUpdateError&&window.__apkUpdateError('" + msg + "')", null));
            }
        }, "ota-install").start();
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (web != null) web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
