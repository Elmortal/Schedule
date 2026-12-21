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
  try { w.eval(gate); w.eval(app); } catch (e) { w.__evalError = e; }
  return w;
}

(async () => {
  console.log("\n— ⭐ Гейт подписки —");
  check("two script blocks (gate + app)", scripts.length === 2);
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
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
