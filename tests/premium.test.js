/**
 * Smoke-тесты premium.html — гейт подписки, апгрейдер скинов, экономика SFC.
 *
 * Запуск:
 *   npm i jsdom
 *   NODE_PATH=./node_modules node tests/premium.test.js
 */
const fs = require("fs");
const path = require("path");
const { JSDOM, VirtualConsole } = require("jsdom");

const premHtml = fs.readFileSync(path.join(__dirname, "..", "premium.html"), "utf-8");
const scripts = [];
const re = /<script>([\s\S]*?)<\/script>/g;
let m;
while ((m = re.exec(premHtml))) scripts.push(m[1]);
const gate = scripts[0] || "";
const app = scripts[1] || "";

let pass = 0, fail = 0;
function check(name, ok) {
  if (ok) pass++; else fail++;
  console.log((ok ? "  ok  - " : "FAIL- ") + name);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const nbsp = s => String(s).replace(/\u00A0/g, " ");

function stubs(w) {
  const grad = { addColorStop() {} };
  const c = {
    canvas: { width: 300, height: 300 },
    measureText: () => ({ width: 10 }),
    createLinearGradient: () => grad, createRadialGradient: () => grad,
    createPattern: () => ({}),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    putImageData() {}, getLineDash: () => [], setLineDash() {}, drawImage() {},
    save() {}, restore() {}, translate() {}, scale() {}, rotate() {},
    beginPath() {}, closePath() {}, clip() {}, moveTo() {}, lineTo() {},
    arc() {}, rect() {}, ellipse() {}, quadraticCurveTo() {}, bezierCurveTo() {},
    fill() {}, stroke() {}, fillRect() {}, strokeRect() {}, clearRect() {},
    fillText() {}, strokeText() {}
  };
  w.HTMLCanvasElement.prototype.getContext = () => new Proxy(c, {
    get(t, p) { return p in t ? t[p] : (typeof p === "string" ? () => {} : undefined); },
    set(t, p, v) { t[p] = v; return true; }
  });
  w.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  w.requestAnimationFrame = cb => setTimeout(() => cb(Date.now()), 0);
  w.cancelAnimationFrame = id => clearTimeout(id);
  w.fetch = () => Promise.reject(new Error("offline test"));
  w.AudioContext = class {
    constructor() { this.destination = {}; }
    createOscillator() { return { connect() {}, start() {}, stop() {}, frequency: { value: 0 } }; }
    createGain() { return { connect() {}, gain: { value: 1, setValueAtTime() {} } }; }
    get currentTime() { return 0; }
  };
  try { w.navigator.clipboard = { writeText: () => Promise.resolve() }; } catch (e) {}
}

function boot(seed, url) {
  const vc = new VirtualConsole();
  const dom = new JSDOM(premHtml, {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: url || "https://example.com/",
    virtualConsole: vc
  });
  const w = dom.window;
  stubs(w);
  if (seed) for (const [k, v] of Object.entries(seed)) w.localStorage.setItem(k, v);
  try { for (const s of scripts) w.eval(s); } catch (e) { w.__evalError = e; }
  return w;
}

(async () => {
  console.log("\n— ⭐ Гейт подписки —");
  check("three script blocks (gate + app + ota)", scripts.length === 3);
  {
    const w = boot(null);
    check("locked: no eval error", !w.__evalError);
    check("locked: paywall shown", !!w.document.getElementById("premiumGate"));
    check("locked: app NOT booted", w.__wallet === undefined);
    const prices = [...w.document.querySelectorAll(".pw-plan .p")].map(e => nbsp(e.textContent));
    check("locked: prices 10 000/15 000/50 000", prices.join("|") === "10 000 ₽|15 000 ₽|50 000 ₽");
  }

  {
    const w = boot({ "is2125-premium-v1": JSON.stringify({ forever: true }) });
    check("active: app booted (__wallet)", !w.__evalError && w.__wallet !== undefined);
    check("active: no paywall", !w.document.getElementById("premiumGate"));

    console.log("\n— 🎨 Апгрейдер скинов —");
    const skinsBlock = (premHtml.match(/POTATO_SKINS = \[[\s\S]*?\];/) || [""])[0];
    check("15 skins total", (skinsBlock.match(/id: "/g) || []).length === 15);
    check("7 new skins present", ["milky", "glitch", "sakura", "magma", "royal", "void", "prism"].every(id => skinsBlock.includes(`id: "${id}"`)));
    check("chance: old 5-floor formula gone", app.includes("Math.pow(0.6") && !app.includes("Math.max(5, Math.round((f.price"));
    check("chance: fee helper + api exposed", app.includes("function skinUpgradeFee") && !!w._skinUpgradeApi);
    check("sell price cut to 25%", !app.includes("sk.price * 0.75") && (app.match(/sk\.price \* 0\.25/g) || []).length === 2);
    check("admin select lists new skins", ["milky", "glitch", "sakura", "magma", "royal", "void", "prism"].every(id => premHtml.includes(`value="${id}"`)));

    const api = w._skinUpgradeApi;
    check("chance classic→rustic = 52%", api.chance("classic", "rustic") === 52);
    check("chance classic→neon = 7% (not stuck at 5)", api.chance("classic", "neon") === 7);
    check("chance classic→cosmic = 1% floor", api.chance("classic", "cosmic") === 1);
    check("chance reverse direction = 0", api.chance("cosmic", "classic") === 0);
    check("chance adjacent mid = 52%", api.chance("lava", "magma") === 52);
    check("fee cosmic = 4 250 ₽", api.fee("cosmic") === 4250);
    check("fee rustic = 25 ₽ (min)", api.fee("rustic") === 25);
    check("fee prism = 8 750 ₽", api.fee("prism") === 8750);

    const fromSel = w.document.getElementById("skinFromSelect");
    const toSel = w.document.getElementById("skinToSelect");
    check("selectors populated from inventory", !!fromSel && fromSel.options.length >= 1 && !!toSel && toSel.options.length >= 1);

    w._sfcAdmin.setMoney(10);
    const fromSel2 = w.document.getElementById("skinFromSelect");
    const toSel2 = w.document.getElementById("skinToSelect");
    fromSel2.value = "classic";
    toSel2.value = "rustic";
    fromSel2.dispatchEvent(new w.Event("change"));
    toSel2.dispatchEvent(new w.Event("change"));
    const btn = w.document.getElementById("skinUpgradeBtn");
    check("upgrade button disabled when money < fee", !!btn && btn.disabled === true);
    const chanceText = (w.document.getElementById("skinChanceText") || {}).textContent || "";
    check("chance text shows fee", chanceText.includes("Комиссия"));
    check("fee charged on click (source)", app.includes("st.money -= fee"));

    console.log("\n— 💰 Экономика жёстче —");
    check("orders nerfed (45+day*4…)", app.includes("45 + day * 4") && !app.includes("75 + day * 6"));
    check("kitchen batch nerfed (7+stars*3)", app.includes("7 + stars * 3") && !app.includes("13 + stars * 5"));
    check("drinks nerfed (6+stars*3)", app.includes("6 + stars * 3") && !app.includes("11 + stars * 5"));
    check("raw potato sale halved", app.includes("5 * 2 * (WEATHERS") && !app.includes("5 * 4 * (WEATHERS"));
    check("golden potato nerfed (55+uMag*25)", app.includes("55 + uMag * 25") && !app.includes("140 + uMag * 65"));

    console.log("\n— 🌐 Общий реестр (балансы игроков) —");
    check("registry api exported", !!w._sharedRegistry && typeof w._sharedRegistry.encode === "function" && typeof w._sharedRegistry.decode === "function" && typeof w._sharedRegistry.decide === "function");
    check("marker constant present", w._sharedRegistry.marker === "::IS2125REG1::" && premHtml.includes("::IS2125REG1::"));
    const R = w._sharedRegistry;
    const fakeBase = new TextEncoder().encode("PNG-BYTES-PLACEHOLDER");
    const reg1 = { v: 1, balOps: [{ id: "b1", nick: "Вася", op: "set", amount: 5000, ts: 1700000000000 }], songs: [{ id: "g1", title: "Песня Тест", url: "https://x.example/a.mp3", ts: 1 }] };
    const enc1 = R.encode(reg1, fakeBase);
    const dec1 = R.decode(enc1);
    check("registry roundtrip (cyrillic JSON)", !!dec1 && dec1.balOps[0].nick === "Вася" && dec1.songs[0].title === "Песня Тест");
    const enc2 = R.encode({ v: 1, balOps: [], songs: [{ id: "g2", title: "Вторая", url: "https://x.example/b.mp3", ts: 2 }] }, enc1);
    const dec2 = R.decode(enc2);
    check("re-encode strips old tail", !!dec2 && dec2.songs.length === 1 && dec2.songs[0].id === "g2" && dec2.balOps.length === 0);
    const ops = [
      { id: "a", nick: "Вася", op: "set", amount: 100, ts: 100 },
      { id: "b", nick: "ВАСЯ", op: "add", amount: 50, ts: 200 },
      { id: "c", nick: "Петя", op: "set", amount: 999, ts: 300 }
    ];
    check("decide: nick match case-insensitive", R.decide(ops, "вася", {}).length === 2);
    check("decide: applied map blocks old ops", R.decide(ops, "Вася", { "вася": 150 }).length === 1 && R.decide(ops, "Вася", { "вася": 150 })[0].id === "b");
    check("decide: unknown nick → none", R.decide(ops, "Коля", {}).length === 0);
    w.localStorage.setItem("is2125-chat-name-v1", "Вася");
    const opTs = Date.now() + 60000;
    w._applyBalancesFromRegistry({ v: 1, balOps: [{ id: "z1", nick: "Вася", op: "set", amount: 7777, ts: opTs }], songs: [] });
    check("apply: set balance by chat nick", w.__wallet.get() === 7777);
    w.__wallet.add(100);
    w._applyBalancesFromRegistry({ v: 1, balOps: [{ id: "z1", nick: "Вася", op: "set", amount: 7777, ts: opTs }], songs: [] });
    check("apply: applied-once (no re-apply)", w.__wallet.get() === 7877);
    w._applyBalancesFromRegistry({ v: 1, balOps: [{ id: "z2", nick: "Вася", op: "sub", amount: 277, ts: opTs + 1 }], songs: [] });
    check("apply: sub op deducts", w.__wallet.get() === 7600);
    check("admin balance UI present", !!w.document.getElementById("admBalNick") && !!w.document.getElementById("admBalSetBtn") && !!w.document.getElementById("admBalAddBtn") && !!w.document.getElementById("admBalSubBtn") && !!w.document.getElementById("admBalClearBtn") && !!w.document.getElementById("admBalList"));
    check("upload carries registry + delete preserves it", app.includes("encodeSharedRegistry(oldReg, parts.bytes)") && app.includes("keepReg"));
    check("applied-key + save sink statics", premHtml.includes("is2125-bal-applied-v1") && app.includes("balOps.push"));

    console.log("\n— 🎶 Песни (zen/наушники) —");
    check("zen songs UI present", !!w.document.getElementById("zenSongs") && !!w.document.getElementById("zenSongTitle") && !!w.document.getElementById("zenSongUrl") && !!w.document.getElementById("zenSongAddLocal") && !!w.document.getElementById("zenSongAddGlobal") && !!w.document.getElementById("zenAudio"));
    check("global add hidden for non-admin", w.document.getElementById("zenSongAddGlobal").classList.contains("hidden"));
    w.document.getElementById("zenSongTitle").value = "Моя песня";
    w.document.getElementById("zenSongUrl").value = "https://songs.example/moya.mp3";
    w.document.getElementById("zenSongAddLocal").click();
    const localSongs = JSON.parse(w.localStorage.getItem("is2125-zen-songs-local-v1") || "[]");
    check("local song added (id prefix l)", localSongs.length === 1 && localSongs[0].title === "Моя песня" && String(localSongs[0].id).charAt(0) === "l");
    check("song rendered with 📱 badge", w.document.getElementById("zenSongs").innerHTML.includes("📱") && w.document.getElementById("zenSongs").innerHTML.includes("Моя песня"));
    w.document.getElementById("zenSongTitle").value = "Плохая";
    w.document.getElementById("zenSongUrl").value = "ftp://nope";
    w.document.getElementById("zenSongAddLocal").click();
    check("invalid url rejected", JSON.parse(w.localStorage.getItem("is2125-zen-songs-local-v1") || "[]").length === 1);
    check("global song flow statics", app.includes("zenSongDraft(\"g\")") && app.includes("_sharedRegistrySave") && app.includes("Песня добавлена для всех"));

    console.log("\n— 📱 Иконка приложения (реестр → фавиконка + APK) —");
    check("icon api exported", typeof w._applyAppIcon === "function");
    const iconB64 = "data:image/png;base64,iVBORw0KGgo=";
    const regIcon = R.encode({ v: 1, balOps: [], songs: [], icon: iconB64 }, fakeBase);
    const decIcon = R.decode(regIcon);
    check("icon survives encode/decode", !!decIcon && decIcon.icon === iconB64);
    const decBad = R.decode(R.encode({ v: 1, balOps: [], songs: [], icon: "javascript:x" }, fakeBase));
    check("icon dropped unless data:image", !!decBad && decBad.icon === null);
    w._applyAppIcon(iconB64);
    const dynLink = w.document.querySelector('link[data-app-icon="page"]');
    check("dynamic favicon applied", !!dynLink && dynLink.getAttribute("href") === iconB64 && dynLink.getAttribute("rel") === "icon");
    check("apple-touch icon applied", !!w.document.querySelector('link[data-app-icon="apple"]'));
    w._applyAppIcon(null);
    check("icon removed on null", !w.document.querySelector("link[data-app-icon]"));
    check("admin icon UI present", !!w.document.getElementById("admIconInput") && !!w.document.getElementById("admIconRemoveBtn") && !!w.document.getElementById("admIconStatus") && !!w.document.getElementById("admIconPreview"));
    check("save/encode carry icon (source)", app.includes('reg.icon.startsWith("data:image/")') && app.includes('icon: typeof src.icon'));
    const fetchPy = fs.readFileSync(path.join(__dirname, "..", "android", "fetch_icon.py"), "utf-8");
    const buildSh = fs.readFileSync(path.join(__dirname, "..", "android", "build_apk.sh"), "utf-8");
    check("android fetch_icon.py present + same marker", fetchPy.includes("::IS2125REG1::") && premHtml.includes("::IS2125REG1::"));
    check("build script uses registry icon with fallback", buildSh.includes("fetch_icon.py") && buildSh.includes('preview.jpg preview.jpeg') && buildSh.includes('mipmap-'));

    console.log("\n— ⬆️ OTA-обновление APK —");
    check("OTA banner API present", typeof w.__onApkUpdate === "function" && typeof w.__apkUpdateError === "function" && premHtml.includes("AppUpdate.check") && premHtml.includes("__onApkUpdate"));
    w.__onApkUpdate({ latest: 9, current: 4, versionName: "1.0.9" });
    const otaBar = w.document.getElementById("apkUpdateBar");
    check("OTA bar rendered", !!otaBar && otaBar.textContent.indexOf("1.0.9") >= 0);
    w.__onApkUpdate({ latest: 9, current: 4, versionName: "1.0.9" });
    check("OTA bar deduped", w.document.querySelectorAll("#apkUpdateBar").length === 1);
    check("OTA has action buttons", !!otaBar && otaBar.querySelectorAll("button").length === 2);
    otaBar.remove();
    check("OTA error handler safe", (w.__apkUpdateError("x'y"), true));
    const mfest = fs.readFileSync(path.join(__dirname, "..", "android", "AndroidManifest.xml"), "utf-8");
    check("manifest: install permission + provider", mfest.includes("REQUEST_INSTALL_PACKAGES") && mfest.includes("ApkFileProvider") && mfest.includes("apkprovider"));
    const prov = fs.readFileSync(path.join(__dirname, "..", "android", "java", "is2125", "schedule", "ApkFileProvider.java"), "utf-8");
    check("ApkFileProvider serves apk via content://", prov.includes("application/vnd.android.package-archive") && prov.includes("ParcelFileDescriptor") && prov.includes("MODE_READ_ONLY"));
    const mainAct = fs.readFileSync(path.join(__dirname, "..", "android", "java", "is2125", "schedule", "MainActivity.java"), "utf-8");
    check("MainActivity OTA interface", mainAct.includes('"AppUpdate"') && mainAct.includes("__onApkUpdate") && mainAct.includes("installLatest") && mainAct.includes("version.json") && mainAct.includes("pickApkAsset"));
    const wf2 = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "build-apk.yml"), "utf-8");
    check("workflow publishes version.json", wf2.includes("version.json") && wf2.includes("versionCode"));
    const idxHtml = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf-8");
    check("index.html has OTA block too", idxHtml.includes("__onApkUpdate") && idxHtml.includes("AppUpdate.check"));

    console.log("\n— 🔗 Ссылки: приложение ↔ веб —");
    check("public url helper exported", typeof w.__publicUrl === "function" && w.__publicUrl().indexOf("https://") === 0);
    check("shareSchedule attaches public url", premHtml.includes("url: window.__publicUrl"));
    check("gift links escape 127.0.0.1 (source)", idxHtml.includes('if (h === "127.0.0.1" || h === "localhost")') && idxHtml.includes('return "https://elmortal.github.io/Schedule/" + String(pathAndQuery)'));
    check("gift link builder statics", idxHtml.includes("admAbsUrl") && idxHtml.includes("admGiveLink"));
    check("manifest: schedule:// deep link", mfest.includes('android:scheme="schedule"') && mfest.includes("BROWSABLE"));
    check("MainActivity routes deep links", mainAct.includes("pickDeepLinkTarget") && mainAct.includes('"schedule".equals') && mainAct.includes("[A-Za-z0-9._-]{1,64}"));

    console.log("\n— 🔗 Перенос аккаунта (браузер → приложение) —");
    check("xfer UI present", !!w.document.getElementById("xferMakeBtn") && !!w.document.getElementById("xferApplyBtn") && !!w.document.getElementById("xferCodeIn"));
    check("xfer registry fields (source)", premHtml.includes("reg.xfer = { code, ts: Date.now(), data }") && premHtml.includes("xfer: (src.xfer && typeof src.xfer") && premHtml.includes("xfer: (reg?.xfer && typeof reg.xfer"));
    // Экспорт: allowlist — кошелёк попадает, приватное (заметки/оценки/админ-ключ) — нет
    w.localStorage.setItem("is2125-potato-sim-permanent", '{"b":500}');
    w.localStorage.setItem("is2125-premium-v1", '{"plan":1}');
    w.localStorage.setItem("is2125-notes", "ЛИЧНЫЕ ЗАМЕТКИ");
    w.localStorage.setItem("is2125-gpa-grades-v1", "[5,5,4]");
    w.localStorage.setItem("is2125-admin-key-v1", "SECRET");
    let savedReg = null;
    const origSave = w._sharedRegistry.save, origGet = w._sharedRegistry.get;
    w._sharedRegistry.save = async (reg) => { savedReg = reg; };
    w._sharedRegistry.get = async () => ({ v: 1, balOps: [], songs: [], icon: null, xfer: null });
    w.document.getElementById("xferMakeBtn").click();
    await new Promise(r => setTimeout(r, 30));
    check("export creates code + stores xfer", !!savedReg && !!savedReg.xfer && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(savedReg.xfer.code || ""));
    const xdata = (savedReg && savedReg.xfer && savedReg.xfer.data) || {};
    check("export includes wallet + premium", xdata["is2125-potato-sim-permanent"] === '{"b":500}' && xdata["is2125-premium-v1"] === '{"plan":1}');
    check("export EXCLUDES private keys", !("is2125-notes" in xdata) && !("is2125-gpa-grades-v1" in xdata) && !("is2125-admin-key-v1" in xdata));
    check("code shown in UI", w.document.getElementById("xferCode").textContent === savedReg.xfer.code && w.document.getElementById("xferOut").hidden === false);
    // Импорт: код принят, ключи применены, xfer очищен (одноразовый)
    w.localStorage.removeItem("is2125-potato-sim-permanent");
    savedReg = null;
    const xferCodeVal = "ABCD-EFGH";
    w._sharedRegistry.get = async () => ({ v: 1, balOps: [], songs: [], xfer: { code: xferCodeVal, ts: Date.now(), data: { "is2125-potato-sim-permanent": '{"b":777}', "is2125-admin-key-v1": "HACK" } } });
    w.document.getElementById("xferCodeIn").value = "abcd-efgh";
    w.document.getElementById("xferApplyBtn").click();
    await new Promise(r => setTimeout(r, 40));
    check("import applies allowlisted keys", w.localStorage.getItem("is2125-potato-sim-permanent") === '{"b":777}');
    check("import ignores non-allowlist keys in payload", w.localStorage.getItem("is2125-admin-key-v1") !== "HACK");
    check("import clears xfer (one-time)", !!savedReg && savedReg.xfer === null);
    check("import status success", (w.document.getElementById("xferStatus").textContent || "").includes("Привязано"));
    // Истёкший код — не применяется
    w.localStorage.removeItem("is2125-potato-sim-permanent");
    savedReg = null;
    w._sharedRegistry.get = async () => ({ v: 1, balOps: [], songs: [], xfer: { code: "OLD-CODE1", ts: Date.now() - 11 * 60 * 1000, data: { "is2125-potato-sim-permanent": '{"b":1}' } } });
    w.document.getElementById("xferCodeIn").value = "OLD-CODE1";
    w.document.getElementById("xferApplyBtn").click();
    await new Promise(r => setTimeout(r, 40));
    check("expired code rejected", w.localStorage.getItem("is2125-potato-sim-permanent") === null && (w.document.getElementById("xferStatus").textContent || "").includes("истёк"));
    // Неверный формат
    w.document.getElementById("xferCodeIn").value = "12";
    w.document.getElementById("xferApplyBtn").click();
    await new Promise(r => setTimeout(r, 30));
    check("bad format rejected", (w.document.getElementById("xferStatus").textContent || "").includes("Формат"));
    w._sharedRegistry.save = origSave; w._sharedRegistry.get = origGet;
    check("reload gated to app (source)", premHtml.includes("if (window.AppUpdate) setTimeout(() => location.reload()"));
    check("xfer TTL + allowlist statics", premHtml.includes("XFER_TTL_MS = 10 * 60 * 1000") && premHtml.includes('"is2125-potato-sim-permanent", "is2125-premium-v1"'));
    // Находимость: карточка — ПЕРВАЯ в сайдбаре, якорь есть, ссылка с главной
    const firstSide = w.document.querySelector("aside.side .side-card");
    check("account card is FIRST in sidebar", !!firstSide && firstSide.id === "accountSection" && !!firstSide.querySelector("#xferMakeBtn"));
    check("account anchor + hash scroll", premHtml.includes('id="accountSection"') && premHtml.includes('location.hash === "#accountSection"') && premHtml.includes("scrollIntoView"));
    check("index links to account section", idxHtml.includes('href="premium.html#accountSection"'));

    console.log("\n— 🎁 Коды-подарки (деньги/подписки) вместо ссылок —");
    check("admin UI switched to codes", idxHtml.includes('id="admGiveMoneyBtn">Создать код<') && idxHtml.includes('id="admGiveSubBtn">Код подписки<') && idxHtml.includes("Код для получения") && idxHtml.includes("Код-подарок"));
    check("redeem input lives in ⭐ codeSheet", idxHtml.includes('id="codeSheet"') && /id="codeSheet"[\s\S]{0,2000}?id="giftCodeIn"/.test(idxHtml) && idxHtml.includes('id="giftCodeBtn"') && !idxHtml.includes('id="codeRedeem"'));
    check("premiumBtn opens sheet with focus", idxHtml.includes('$("premiumBtn").onclick') && idxHtml.includes('$("codeSheet").hidden = false') && idxHtml.includes("inp.focus()"));
    check("closeSheets covers codeSheet", /function closeSheets\(\) \{[\s\S]{0,240}?codeSheet[\s\S]{0,80}?\}/.test(idxHtml));
    // чистые функции из index.html извлекаем и выполняем напрямую
    const extractFn = (src, name) => {
      const i = src.indexOf("function " + name + "(");
      if (i < 0) return null;
      let depth = 0, started = false, j = i;
      for (; j < src.length; j++) {
        if (src[j] === "{") { depth++; started = true; }
        else if (src[j] === "}") { depth--; if (started && depth === 0) { j++; break; } }
      }
      try { return new Function(src.slice(i, j) + "; return " + name + ";")(); } catch (e) { return null; }
    };
    const sha = extractFn(idxHtml, "sha256Hex");
    check("sha256 vector abc", !!sha && sha("abc") === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    check("sha256 vector empty", !!sha && sha("") === "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    const mk = extractFn(idxHtml, "giveMakeCode");
    const norm = extractFn(idxHtml, "giveCodeNorm");
    const pretty = extractFn(idxHtml, "giveCodePretty");
    const c1 = mk ? mk() : "";
    check("code format 8 chars [a-z0-9]", /^[a-z0-9]{8}$/.test(c1));
    check("pretty/norm roundtrip", !!norm && !!pretty && norm(pretty(c1)) === c1 && norm("ABCD-EFGH") === "abcdefgh");
    check("protocol GIVEX statics", idxHtml.includes('GIVEX:" + sha256Hex(code) + ":money:') && idxHtml.includes('GIVEX:" + sha256Hex(code) + ":sub:'));
    check("claim wiring + one-time GIVE", idxHtml.includes("async function giveClaimCode") && idxHtml.includes("giveRemoteClaim(code)") && idxHtml.includes("giveFetchLine(") && idxHtml.includes("givePostLine("));
    check("claim rollback on used", idxHtml.includes('rv === "used"') && idxHtml.includes("addWallet(-amount, 0)"));
    check("share now shares code text", idxHtml.includes('text: "🎁 Код: " + v'));

    console.log("\n— 🛡 Network security config (Play Protect) —");
    const nsc = fs.readFileSync(path.join(__dirname, "..", "android", "res", "xml", "network_security_config.xml"), "utf-8");
    check("NSC: cleartext only loopback", nsc.includes('cleartextTrafficPermitted="false"') && nsc.includes("127.0.0.1") && nsc.includes("localhost"));
    check("manifest uses NSC, blanket cleartext gone", mfest.includes("networkSecurityConfig") && !mfest.includes('usesCleartextTraffic="true"'));

    console.log("\n— 📱 PWA для iPhone (Добавить на главный экран) —");
    const man = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.webmanifest"), "utf-8"));
    check("manifest basics", man.short_name === "Расписание" && man.start_url === "index.html" && man.display === "standalone" && Array.isArray(man.icons) && man.icons.length >= 2);
    check("index apple PWA metas", idxHtml.includes('apple-mobile-web-app-capable" content="yes"') && idxHtml.includes('apple-mobile-web-app-title" content="Расписание"') && idxHtml.includes('rel="manifest" href="manifest.webmanifest"'));
    check("premium apple touch icon + manifest", premHtml.includes('rel="apple-touch-icon" href="apple-touch-icon.png"') && premHtml.includes('rel="manifest" href="manifest.webmanifest"'));
    const pngMagic = p => { const b = fs.readFileSync(p); return b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47; };
    check("icons on disk (180/192/512)", pngMagic(path.join(__dirname, "..", "apple-touch-icon.png")) && pngMagic(path.join(__dirname, "..", "icons", "icon-192.png")) && pngMagic(path.join(__dirname, "..", "icons", "icon-512.png")));

    console.log("\n— 🖥 Десктоп (Tauri: Windows/Linux) —");
    const deskMain = fs.readFileSync(path.join(__dirname, "..", "desktop", "src-tauri", "src", "main.rs"), "utf-8");
    check("desktop reuses schedule_core + window «Расписание»", deskMain.includes("schedule_core::start_server()") && deskMain.includes('.title("Расписание")') && deskMain.includes("WebviewWindowBuilder"));
    const deskConf = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "desktop", "src-tauri", "tauri.conf.json"), "utf-8"));
    check("tauri conf valid", deskConf.productName === "Schedule" && deskConf.identifier === "is2125.schedule.desktop" && deskConf.bundle && deskConf.bundle.active === true && Array.isArray(deskConf.bundle.icon) && deskConf.bundle.icon.length >= 4);
    const coreRs = fs.readFileSync(path.join(__dirname, "..", "android", "rust", "src", "lib.rs"), "utf-8");
    check("schedule_core shared (rlib + pub start_server)", fs.readFileSync(path.join(__dirname, "..", "android", "rust", "Cargo.toml"), "utf-8").includes('"cdylib", "rlib"') && coreRs.includes("pub fn start_server"));
    const deskWf = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "build-desktop.yml"), "utf-8");
    check("desktop workflow: win+linux → release desktop-latest", deskWf.includes("windows-latest") && deskWf.includes("ubuntu-latest") && deskWf.includes("desktop-latest") && deskWf.includes("npx tauri build") && deskWf.includes("libwebkit2gtk-4.1-dev"));
    check("desktop icons on disk", fs.existsSync(path.join(__dirname, "..", "desktop", "src-tauri", "icons", "icon.ico")) && pngMagic(path.join(__dirname, "..", "desktop", "src-tauri", "icons", "icon.png")));
    // Tauri generate_context! отвергает PNG без альфа-канала (color type 6 = RGBA) — иначе proc macro panic на Linux
    const pngColorType = p => fs.readFileSync(p)[25];
    check("tauri PNG icons are RGBA (color type 6)", pngColorType(path.join(__dirname, "..", "desktop", "src-tauri", "icons", "32x32.png")) === 6 && pngColorType(path.join(__dirname, "..", "desktop", "src-tauri", "icons", "icon.png")) === 6);
    check("assets copied in desktop workflow", deskWf.includes("cp index.html premium.html android/rust/assets/"));

    console.log("\n— ⬆️ OTA для десктопа (Windows/Linux) —");
    check("desktop checks version.json + pushes banner", deskMain.includes('RELEASE_URL') && deskMain.includes("version.json") && deskMain.includes("__onApkUpdate") && deskMain.includes("DESKTOP_BUILD_CODE"));
    check("desktop install command wired", deskMain.includes("fn install_update") && deskMain.includes("generate_handler![install_update]") && deskMain.includes("__TAURI__.core.invoke('install_update')"));
    check("windows silent install + linux appimage/deb paths", deskMain.includes("Schedule_1.0.0_x64-setup.exe") && deskMain.includes("/S") && deskMain.includes("APPIMAGE") && deskMain.includes("pkexec"));
    check("withGlobalTauri enabled", JSON.parse(fs.readFileSync(path.join(__dirname, "..", "desktop", "src-tauri", "tauri.conf.json"), "utf-8")).app.withGlobalTauri === true);
    check("workflow: build code env + version.json published", deskWf.includes("DESKTOP_BUILD_CODE: ${{ github.run_number }}") && deskWf.includes("sign_release.py") && deskWf.includes("--channel desktop"));

    console.log("\n— 🔏 Подпись OTA-обновлений (RSA-SHA256) —");
    const signer = fs.readFileSync(path.join(__dirname, "..", "tools", "sign_release.py"), "utf-8");
    check("signer tool: canonical v1 + openssl + sha256 files", signer.includes("v1\\n") && signer.includes("openssl") && signer.includes("-sha256") && signer.includes("sha256_file"));
    check("APK workflow signs version.json", wf2.includes("sign_release.py") && wf2.includes("--channel apk") && wf2.includes("update-private.pem"));
    check("desktop workflow: manifest job signs all artifacts", deskWf.includes("needs: [build]") && deskWf.includes("sign_release.py") && deskWf.includes("--channel desktop") && deskWf.includes("update-private.pem"));
    check("APK verifies manifest signature (SHA256withRSA + pubkey)", mainAct.includes("SHA256withRSA") && mainAct.includes("OTA_PUBLIC_KEY") && mainAct.includes("BEGIN PUBLIC KEY"));
    check("APK checks payload sha256 before install", mainAct.includes("sha256Hex") && mainAct.includes("хеш обновления не совпал"));
    check("desktop verifies manifest signature", deskMain.includes("BEGIN PUBLIC KEY") && deskMain.includes("verify_manifest") && deskMain.includes("VerifyingKey"));
    check("desktop checks payload sha256 before install", deskMain.includes("fn check_hash") && deskMain.includes("хеш файла не совпал"));
    console.log("\n— 📦 Портативная версия Windows —");
    check("workflow builds portable zip (exe+dll)", deskWf.includes("Schedule_1.0.0_x64-portable.zip") && deskWf.includes("Compress-Archive") && deskWf.includes("*.dll"));
    check("portable zip guards exe presence", deskWf.includes("нет exe в") && deskWf.includes("в портативном zip нет exe"));
    check("portable zip signed in manifest", deskWf.includes("out/Schedule_1.0.0_x64-portable.zip \\") || deskWf.includes("out/Schedule_1.0.0_x64-portable.zip\n") || deskWf.includes("portable.zip \\"));
    check("mainBinaryName = Schedule (relaunch OTA + имя в portable zip)", JSON.parse(fs.readFileSync(path.join(__dirname, "..", "desktop", "src-tauri", "tauri.conf.json"), "utf-8")).mainBinaryName === "Schedule");

    console.log("\n— 📦 Самообновление портативной версии —");
    check("workflow publishes raw exe for portable self-update", deskWf.includes("RAW_EXE") && deskWf.includes("out/Schedule_1.0.0_x64-portable.exe"));
    check("portable exe included in signed manifest", deskWf.includes("out/Schedule_1.0.0_x64-portable.exe \\"));
    check("main.rs self-updates portable (detect + move/replace + relaunch)", deskMain.includes("portable_win") && deskMain.includes("Schedule.new.exe") && deskMain.includes("move /Y") && deskMain.includes("Schedule_1.0.0_x64-portable.exe"));

    console.log("\n— 🪶 Оптимизация размера и памяти —");
    const coreToml = fs.readFileSync(path.join(__dirname, "..", "android", "rust", "Cargo.toml"), "utf-8");
    const deskCargo = fs.readFileSync(path.join(__dirname, "..", "desktop", "src-tauri", "Cargo.toml"), "utf-8");
    const coreLib = fs.readFileSync(path.join(__dirname, "..", "android", "rust", "src", "lib.rs"), "utf-8");
    const apkSh = fs.readFileSync(path.join(__dirname, "..", "android", "build_apk.sh"), "utf-8");
    check("size profiles: opt-z + codegen-units 1 + panic abort (оба)", deskCargo.includes('opt-level = "z"') && deskCargo.includes("codegen-units = 1") && deskCargo.includes('panic = "abort"') && coreToml.includes('opt-level = "z"') && coreToml.includes("codegen-units = 1"));
    check("jni только для Android (нет в десктоп-бинарнике)", coreToml.includes("cfg(target_os = \"android\")") && coreLib.includes("#[cfg(target_os = \"android\")]") && coreLib.includes("Java_is2125_schedule_Native_startServer"));
    check("html вшивается gzip + отдаётся с Content-Encoding", coreLib.includes("index.html.gz") && coreLib.includes("Content-Encoding: gzip") && coreLib.includes("GzDecoder") && coreToml.includes("flate2"));
    check("gzip генерируется в обеих сборках", apkSh.includes("index.html.gz") && apkSh.includes("premium.html.gz") && deskWf.includes("gzip -9 -c index.html"));

    console.log("\n— ⚙️ Настройки заработка действуют везде —");
    check("premium reads shared economy settings", premHtml.includes("function admEconomy") && premHtml.includes("is2125-admin-economy-v1"));
    check("premium gift pays configured base", premHtml.includes("admEconomy().giftBase") && !premHtml.includes("money: Math.min(250 + (s - 1) * 150, 1650)"));
    check("premium snake pays configured amounts", premHtml.includes("admEconomy().snakeApple") && premHtml.includes("admEconomy().snakeGolden"));
    check("index snake game-over earned uses settings", idxHtml.includes("earned += isGolden ? eco.snakeGolden : eco.snakeApple"));

    console.log("\n— 🌍 Глобальные настройки через сервер дурака —");
    const durakSrc = fs.readFileSync(path.join(__dirname, "..", "durak-server", "src", "index.js"), "utf-8");
    check("worker exposes /economy (GET public, POST admin-gated)", durakSrc.includes('url.pathname === "/economy"') && durakSrc.includes("x-economy") && durakSrc.includes("Неверный админ-ключ"));
    check("worker stores economy in DO", durakSrc.includes("handleEconomyFetch") && durakSrc.includes('storage.put("economy"') && durakSrc.includes('storage.get("economy"'));
    check("index pulls + posts global settings", idxHtml.includes("syncEconomyFromServer") && idxHtml.includes('postEconomyToServer') && idxHtml.includes('"x-admin-key": key') && idxHtml.includes('/economy'));
    check("premium pulls global settings + rerenders gift", premHtml.includes("syncEconomyFromServer") && premHtml.includes('base + "/economy"') && premHtml.includes("window._renderGift = renderGift"));
    check("worker logs visits with CF geo (POST /visit public)", durakSrc.includes('url.pathname === "/visit"') && durakSrc.includes("x-visit-country") && durakSrc.includes("request.cf"));
    check("worker serves visits to admin only (GET /visits)", durakSrc.includes('url.pathname === "/visits"') && durakSrc.includes("handleVisitsFetch") && durakSrc.includes("Неверный админ-ключ"));
    check("worker exposes /chess netplay route with room code", durakSrc.includes('url.pathname === "/chess"') && durakSrc.includes("CHESS:") && durakSrc.includes("ROOM_RE.test(room)"));
    check("worker relays free-chess board state in DO storage", durakSrc.includes("handleChessFetch") && durakSrc.includes("x-chess-mode") && durakSrc.includes("chess-state") && durakSrc.includes('"spec"'));
    check("visits stored in DO ring buffer with dedupe", durakSrc.includes("handleVisitFetch") && durakSrc.includes('storage.put("visits"') && durakSrc.includes("list.shift()"));
    check("worker stores visitor IP from CF-Connecting-IP", durakSrc.includes("CF-Connecting-IP") && durakSrc.includes("x-visit-ip") && durakSrc.includes('ip: str(request.headers.get("x-visit-ip")'));
    check("worker stores detailed CF geo on visits", durakSrc.includes("x-visit-lat") && durakSrc.includes("x-visit-asn") && durakSrc.includes("postalCode") && durakSrc.includes("colo"));
    check("worker sanitizes detailed client fields on visits", durakSrc.includes("ua: str(body.ua") && durakSrc.includes("platform: str(body.platform") && durakSrc.includes("referrer: str(body.referrer"));
    check("index beacons visit + device info", idxHtml.includes("function sendVisit") && idxHtml.includes('"/visit"') && idxHtml.includes("keepalive"));
    check("index admin panel shows visits", idxHtml.includes("admVisitsBtn") && idxHtml.includes("function admLoadVisits") && idxHtml.includes('"/visits"') && idxHtml.includes('"x-admin-key": key'));
    check("premium beacons visit too", premHtml.includes("function sendVisit") && premHtml.includes('"/visit"'));
    // Живая проверка: подписываем тестовые файлы, канон пересобираем в JS, проверяем openssl'ом
    try {
      const os = require("os");
      const { execFileSync } = require("child_process");
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sign-"));
      fs.writeFileSync(path.join(tmp, "a.bin"), "exe-bytes");
      fs.writeFileSync(path.join(tmp, "b.bin"), "deb-bytes");
      execFileSync("python3", [
        path.join(__dirname, "..", "tools", "sign_release.py"),
        "--key", path.join(__dirname, "..", "signing", "update-private.pem"),
        "--channel", "desktop", "--version-code", "77", "--version-name", "1.0.77",
        "--out", path.join(tmp, "version.json"),
        path.join(tmp, "a.bin"), path.join(tmp, "b.bin"),
      ], { stdio: "pipe" });
      const man = JSON.parse(fs.readFileSync(path.join(tmp, "version.json"), "utf-8"));
      let canon = `v1\n${man.versionCode}\n${man.versionName}\n${man.channel}\n`;
      Object.keys(man.files).sort().forEach(n => { canon += `${n}:${man.files[n]}\n`; });
      fs.writeFileSync(path.join(tmp, "canon.bin"), canon);
      fs.writeFileSync(path.join(tmp, "sig.bin"), Buffer.from(man.sig, "base64"));
      execFileSync("openssl", ["dgst", "-sha256",
        "-verify", path.join(__dirname, "..", "signing", "update-public.pem"),
        "-signature", path.join(tmp, "sig.bin"), path.join(tmp, "canon.bin")], { stdio: "pipe" });
      fs.rmSync(tmp, { recursive: true, force: true });
      check("signed manifest verifies (python→openssl, JS-canonical)", true);
    } catch (e) {
      if (e && (e.code === "ENOENT")) {
        console.log("    (нет python3/openssl в окружении — только статическая проверка)");
        check("signed manifest verifies (python→openssl, JS-canonical)", signer.includes("openssl dgst"));
      } else {
        console.error("    живая проверка подписи упала:", e.message || e);
        check("signed manifest verifies (python→openssl, JS-canonical)", false);
      }
    }

    console.log("\n— 💾 Данные переживают обновление (стабильный порт) —");
    const libRs = fs.readFileSync(path.join(__dirname, "..", "android", "rust", "src", "lib.rs"), "utf-8");
    check("stable port replaces :0 random", libRs.includes("fn bind_stable") && libRs.includes("47821") && libRs.includes('bind_stable().expect'));
    check("random bind only as last resort", !libRs.includes('TcpListener::bind("127.0.0.1:0").expect'));
    check("port/origin rationale documented", libRs.includes("localStorage"));

    console.log("\n— 📈 Посещения: фильтры, график, экспорт —");
    check("visits panel has period/device/search filters", idxHtml.includes("admVisitsPeriod") && idxHtml.includes("admVisitsDevice") && idxHtml.includes("admVisitsSearch"));
    check("visits renders stats, day chart and show-more", idxHtml.includes("admVisitsStats") && idxHtml.includes("admVisitsChart") && idxHtml.includes("admVisitsMoreBtn") && idxHtml.includes("admDrawVisits"));
    check("visits CSV export is guarded", idxHtml.includes("admVisitsExportBtn") && idxHtml.includes("admExportVisitsCsv") && idxHtml.includes("URL.createObjectURL"));
    check("visits relative time + country flags + path field", idxHtml.includes("admVisitsAgo") && idxHtml.includes("admVisitsFlag") && idxHtml.includes("v.path || v.p"));
    check("index beacon sends detailed device data", idxHtml.includes("hardwareConcurrency") && idxHtml.includes("deviceMemory") && idxHtml.includes("effectiveType") && idxHtml.includes("document.referrer"));
    check("premium beacon sends detailed device data", premHtml.includes("hardwareConcurrency") && premHtml.includes("deviceMemory") && premHtml.includes("effectiveType") && premHtml.includes("document.referrer"));
    check("admin visits shows IP + expandable details", idxHtml.includes("admVisitsDetails") && idxHtml.includes("Подробнее: IP") && idxHtml.includes("v.ip"));
    check("visits CSV includes IP and detailed columns", idxHtml.includes("postalCode") && idxHtml.includes("latitude") && idxHtml.includes("referrer"));

    console.log("\n— ♟ Свободные шахматы в мини-играх —");
    check("free chess switcher button + panel", premHtml.includes('data-game="freechess"') && premHtml.includes('id="gamePanel-freechess"'));
    check("free chess reachable via minigame switcher lists", premHtml.includes('"casino","freechess"') && premHtml.includes('"casino", "freechess"'));
    check("free chess board, tray and tools exist", premHtml.includes('id="fcBoard"') && premHtml.includes('id="fcTray"') && premHtml.includes('id="fcUndoBtn"') && premHtml.includes('id="fcFlipBtn"') && premHtml.includes('id="fcClearBtn"'));
    check("free chess stores position + free tap logic", premHtml.includes("is2125-freechess-v1") && premHtml.includes("function fcTap") && premHtml.includes('tool === "erase"'));
    check("free chess drag & drop from board and tray", premHtml.includes("function fcDragStart") && premHtml.includes("fc-ghost") && premHtml.includes("pointerdown") && premHtml.includes(".fc-cell,.fc-tray-btn{touch-action:none}"));
    check("free chess manual end-turn toggle (moves unrestricted)", premHtml.includes('id="fcEndTurnBtn"') && premHtml.includes("Завершить ход") && premHtml.includes("fcTurn"));
    check("free chess bot mode with styles", premHtml.includes("function fcBotMove") && premHtml.includes('id="fcBotStyle"') && premHtml.includes('"greedy"') && premHtml.includes('"chaos"'));
    check("free chess network mode create/join over WS /chess", premHtml.includes('id="fcCreateBtn"') && premHtml.includes('id="fcJoinBtn"') && premHtml.includes("function fcNetConnect") && premHtml.includes('"/chess"') && premHtml.includes("fcApplyRemote"));
    check("free chess mode switcher sandbox/bot/net", premHtml.includes('id="fcModeBot"') && premHtml.includes('id="fcModeNet"') && premHtml.includes("function fcSetMode") && premHtml.includes("fcAfterAction"));
    check("worker chess: fresh room seeded + hello nick validated", durakSrc.includes('saved = { board: bd, turn: "w" }') && durakSrc.includes("!isForbiddenNick(nm)"));

    // Поведенческие проверки шахмат на живом DOM (регрессии аудита 2026-12)
    w.HTMLElement.prototype.getBoundingClientRect = function () {
      return this.id === "fcBoard"
        ? { left: 0, top: 0, right: 800, bottom: 800, width: 800, height: 800, x: 0, y: 0 }
        : { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
    };
    const fcEv = (t, x, y, pid) => { const e = new w.Event(t, { bubbles: true, cancelable: true }); e.clientX = x; e.clientY = y; e.button = 0; if (pid !== undefined) e.pointerId = pid; return e; };
    const fcCells = () => [...w.document.querySelectorAll(".fc-cell")];
    const fcByAria = a => fcCells().find(c => c.getAttribute("aria-label") === a);
    const fcArr = () => (w.localStorage.getItem("is2125-freechess-v1") || "").split(",");
    const fcTray = code => [...w.document.querySelectorAll(".fc-tray-btn")].find(b => b.dataset && b.dataset.tool === code);
    check("fc: every cell carries dataset.i index", fcCells().length === 64 && fcCells().every((c, idx) => c.dataset.i === String(idx)));
    // drag с доски: раньше dataset.i не выставлялся — ghost вообще не появлялся
    fcCells()[0].dispatchEvent(fcEv("pointerdown", 50, 50, 1));
    const ghostOnDown = !!w.document.querySelector(".fc-ghost");
    w.document.dispatchEvent(fcEv("pointermove", 450, 450, 1));
    w.document.dispatchEvent(fcEv("pointerup", 450, 450, 1));
    check("fc: board drag moves piece and cleans ghost", ghostOnDown && fcArr()[36] === "bR" && fcArr()[0] === "" && !w.document.querySelector(".fc-ghost"));
    // pointercancel — отмена, а не бросок в клетку под пальцем
    fcTray("wN").dispatchEvent(fcEv("pointerdown", 10, 10, 2));
    w.document.dispatchEvent(fcEv("pointercancel", 450, 350, 2));
    check("fc: pointercancel aborts drag without placing", fcArr()[28] === "" && !w.document.querySelector(".fc-ghost"));
    // второй палец во время драга не должен перехватывать/плодить призраков
    fcTray("wN").dispatchEvent(fcEv("pointerdown", 10, 10, 10));
    fcTray("bN").dispatchEvent(fcEv("pointerdown", 20, 20, 11));
    const oneGhost = w.document.querySelectorAll(".fc-ghost").length === 1;
    w.document.dispatchEvent(fcEv("pointerup", 450, 350, 11));
    const stillGhost = !!w.document.querySelector(".fc-ghost");
    w.document.dispatchEvent(fcEv("pointerup", 450, 350, 10));
    check("fc: second pointer ignored during drag", oneGhost && stillGhost && fcArr()[28] === "wN" && !w.document.querySelector(".fc-ghost"));
    // suppress-окно после драга обязано истекать, иначе следующий тап съедается
    await sleep(400);
    const bpBtn = fcTray("bP");
    bpBtn.click();
    const bpSel = bpBtn.classList.contains("sel");
    bpBtn.click();
    check("fc: tap after drag works once suppress window expires", bpSel && !bpBtn.classList.contains("sel"));
    // тап-тап по-прежнему работает
    fcByAria("e5").click(); fcByAria("a4").click();
    check("fc: tap-tap move still works after drags", fcArr()[32] === "wN" && fcArr()[28] === "");
    // undo возвращает не только доску, но и счётчик хода на момент хода
    fcTray("wQ").click(); fcByAria("e6").click();
    w.document.getElementById("fcEndTurnBtn").click();
    w.document.getElementById("fcUndoBtn").click();
    check("fc: undo restores board and turn", fcArr()[20] === "" && (w.document.getElementById("fcSideLabel").textContent || "").includes("ход белых"));
    // сеть: наблюдатель не двигает доску (ни тапом, ни лотком, ни драгом), игрок — двигает
    class FakeWS {
      constructor(url) { this.url = url; this.readyState = 1; this.sent = []; FakeWS.last = this; setTimeout(() => this.onopen && this.onopen(), 0); }
      send(s) { this.sent.push(JSON.parse(s)); }
      close() { this.readyState = 3; }
    }
    w.WebSocket = FakeWS;
    const startArr = new Array(64).fill("");
    ["R", "N", "B", "Q", "K", "B", "N", "R"].forEach((t, c) => { startArr[c] = "b" + t; startArr[8 + c] = "bP"; startArr[48 + c] = "wP"; startArr[56 + c] = "w" + t; });
    w.document.getElementById("fcModeNet").click();
    w.document.getElementById("fcRoomInput").value = "TEST1";
    w.document.getElementById("fcJoinBtn").click();
    await sleep(30);
    FakeWS.last.onmessage({ data: JSON.stringify({ t: "welcome", role: "spec", players: [{ role: "w", name: "A" }, { role: "b", name: "B" }], state: { board: startArr, turn: "w" } }) });
    const specBefore = w.localStorage.getItem("is2125-freechess-v1");
    fcByAria("e2").click(); fcByAria("e4").click();
    fcTray("wQ").click();
    fcByAria("e2").dispatchEvent(fcEv("pointerdown", 450, 650, 5));
    check("fc net: spectator cannot move by tap/tray/drag (no local divergence)", w.localStorage.getItem("is2125-freechess-v1") === specBefore && !fcTray("wQ").classList.contains("sel") && !w.document.querySelector(".fc-ghost") && !FakeWS.last.sent.some(s => s.t === "state"));
    w.document.getElementById("fcLeaveBtn").click();
    w.document.getElementById("fcJoinBtn").click();
    await sleep(30);
    const wsW = FakeWS.last;
    wsW.onmessage({ data: JSON.stringify({ t: "welcome", role: "w", players: [{ role: "w", name: "Me" }], state: { board: startArr, turn: "w" } }) });
    w.document.getElementById("fcUndoBtn").click();
    const undoAfterWelcomeNoop = fcArr().join(",") === startArr.join(",");
    fcByAria("e2").click(); fcByAria("e4").click();
    check("fc net: undo right after welcome is a no-op (history not seeded with local board)", undoAfterWelcomeNoop);
    check("fc net: player move broadcasts state", fcArr()[36] === "wP" && wsW.sent.some(s => s.t === "state" && s.board[36] === "wP"));
    w.document.getElementById("fcModeSandbox").click();
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
