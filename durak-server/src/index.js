import { DurableObject } from "cloudflare:workers";

const MAX_PLAYERS = 6;
const HAND_SIZE = 6;
const SUITS = ["♠", "♥", "♦", "♣"];
const RANKS_24 = ["9", "10", "J", "Q", "K", "A"];
const RANKS_36 = ["6", "7", "8", "9", "10", "J", "Q", "K", "A"];
const RANKS_52 = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
const VALID_DECK_SIZES = [24, 36, 54];
const VALID_MODES = ["throwin", "transfer"];
const DEFAULT_CUSTOM_CHAT_CONFIG = {
  title: " ",
  onlyExactText: true,
  allowedText: " ",
  allowMedia: false
};

function normalizeDeckSize(v) {
  const n = Number(v);
  return VALID_DECK_SIZES.includes(n) ? n : 36;
}

function normalizeMode(v) {
  return VALID_MODES.includes(v) ? v : "throwin";
}

function makeDeck(deckSize = 36) {
  const size = normalizeDeckSize(deckSize);
  const ranks = size === 24 ? RANKS_24 : size === 54 ? RANKS_52 : RANKS_36;
  const deck = [];

  for (const suit of SUITS) {
    for (let i = 0; i < ranks.length; i++) {
      deck.push({ id: `${suit}-${ranks[i]}`, suit, rank: ranks[i], value: i });
    }
  }

  if (size === 54) {
    deck.push({ id: "JOKER-R", suit: "★", rank: "JOKER", value: 99, joker: true, color: "red" });
    deck.push({ id: "JOKER-B", suit: "☆", rank: "JOKER", value: 99, joker: true, color: "black" });
  }

  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function beats(attack, defense, trump) {
  if (defense.joker) return !attack.joker;
  if (attack.joker) return false;
  if (attack.suit === defense.suit) return defense.value > attack.value;
  return defense.suit === trump && attack.suit !== trump;
}

function safePlayer(player, viewerId) {
  return {
    id: player.id,
    name: player.name,
    count: player.hand.length,
    handCount: player.hand.length,
    hand: player.id === viewerId ? player.hand : undefined,
    connected: player.connected
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({ status: "online", service: "schedule-durak" });
    }

    if (url.pathname === "/admin-verify") {
      const cors = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, x-admin-key"
      };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
      const adminKey = String(env.ADMIN_KEY || "").trim();
      if (!adminKey) {
        return Response.json({ ok: false, error: "ADMIN_KEY не задан на сервере (wrangler secret put ADMIN_KEY)" }, { status: 503, headers: cors });
      }
      const provided = String(request.headers.get("x-admin-key") || "").trim();
      if (!provided || provided !== adminKey) {
        return Response.json({ ok: false, error: "Неверный админ-ключ" }, { status: 403, headers: cors });
      }
      return Response.json({ ok: true }, { status: 200, headers: cors });
    }

    // 🌍 Глобальные настройки заработка (змейка/подарок): GET — публичный,
    // POST — только с верным x-admin-key. Хранятся в singleton-DO.
    if (url.pathname === "/economy") {
      const cors = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, x-admin-key"
      };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
      if (request.method === "POST") {
        const adminKey = String(env.ADMIN_KEY || "").trim();
        if (!adminKey) {
          return Response.json({ ok: false, error: "ADMIN_KEY не задан на сервере" }, { status: 503, headers: cors });
        }
        const provided = String(request.headers.get("x-admin-key") || "").trim();
        if (!provided || provided !== adminKey) {
          return Response.json({ ok: false, error: "Неверный админ-ключ" }, { status: 403, headers: cors });
        }
      }
      const id = env.DURAK_ROOMS.idFromName("GLOBAL:ECONOMY");
      const headers = new Headers(request.headers);
      headers.set("x-economy", "1");
      return env.DURAK_ROOMS.get(id).fetch(request, { headers });
    }

    if (url.pathname === "/chat-config") {
      const cors = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, x-admin-key"
      };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
      if (request.method === "POST") {
        const adminKey = String(env.ADMIN_KEY || "").trim();
        if (!adminKey) {
          return Response.json({ ok: false, error: "ADMIN_KEY не задан на сервере" }, { status: 503, headers: cors });
        }
        const provided = String(request.headers.get("x-admin-key") || "").trim();
        if (!provided || provided !== adminKey) {
          return Response.json({ ok: false, error: "Неверный админ-ключ" }, { status: 403, headers: cors });
        }
      }
      const id = env.DURAK_ROOMS.idFromName("CHAT:CUSTOM");
      const headers = new Headers(request.headers);
      headers.set("x-chat-config", "1");
      return env.DURAK_ROOMS.get(id).fetch(request, { headers });
    }

    if (url.pathname === "/leaderboard") {
      const cors = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, x-admin-key"
      };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
      if (request.method === "DELETE") {
        const adminKey = String(env.ADMIN_KEY || "").trim();
        if (!adminKey) {
          return Response.json({ ok: false, error: "ADMIN_KEY не задан на сервере" }, { status: 503, headers: cors });
        }
        const provided = String(request.headers.get("x-admin-key") || "").trim();
        if (!provided || provided !== adminKey) {
          return Response.json({ ok: false, error: "Неверный админ-ключ" }, { status: 403, headers: cors });
        }
      }
      const id = env.DURAK_ROOMS.idFromName("GLOBAL:LEADERBOARD");
      const headers = new Headers(request.headers);
      headers.set("x-global-leaderboard", "1");
      return env.DURAK_ROOMS.get(id).fetch(request, { headers });
    }

    if (url.pathname === "/default-wallpaper") {
      const cors = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, x-admin-key"
      };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
      if (request.method === "POST" || request.method === "DELETE") {
        const adminKey = String(env.ADMIN_KEY || "").trim();
        if (!adminKey) {
          return Response.json({ ok: false, error: "ADMIN_KEY не задан на сервере" }, { status: 503, headers: cors });
        }
        const provided = String(request.headers.get("x-admin-key") || "").trim();
        if (!provided || provided !== adminKey) {
          return Response.json({ ok: false, error: "Неверный админ-ключ" }, { status: 403, headers: cors });
        }
      }
      const id = env.DURAK_ROOMS.idFromName("GLOBAL:WALLPAPER");
      const headers = new Headers(request.headers);
      headers.set("x-default-wallpaper", "1");
      if (url.searchParams.get("raw") === "1") headers.set("x-default-wallpaper-raw", "1");
      return env.DURAK_ROOMS.get(id).fetch(request, { headers });
    }

    if (url.pathname === "/chat-media") {
      const channel = (url.searchParams.get("channel") || "GENERAL").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 16) || "GENERAL";
      const mediaId = (url.searchParams.get("id") || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
      if (!mediaId) return new Response("Missing media id", { status: 400 });
      const id = env.DURAK_ROOMS.idFromName("CHAT:" + channel);
      const headers = new Headers(request.headers);
      headers.set("x-chat-media-id", mediaId);
      return env.DURAK_ROOMS.get(id).fetch(request, { headers });
    }

    if (url.pathname === "/chat") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("WebSocket upgrade required", { status: 426 });
      }
      const channel = (url.searchParams.get("channel") || "GENERAL").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 16) || "GENERAL";
      const rawChatName = (url.searchParams.get("name") || "Студент").trim().slice(0, 20) || "Студент";
      if (isForbiddenNick(rawChatName)) {
        return new Response("Forbidden nickname", { status: 403 });
      }
      const name = rawChatName;
      const id = env.DURAK_ROOMS.idFromName("CHAT:" + channel);
      const headers = new Headers(request.headers);
      headers.set("x-chat-mode", "1");
      headers.set("x-room-name", channel);
      headers.set("x-player-name", name);
      return env.DURAK_ROOMS.get(id).fetch(request, { headers });
    }

    // ♟ Свободные шахматы по сети: WS-комната по коду, DO ретранслирует состояние доски
    if (url.pathname === "/chess") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("WebSocket upgrade required", { status: 426 });
      }
      const room = (url.searchParams.get("room") || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 8);
      if (!ROOM_RE.test(room)) {
        return new Response("Invalid room code", { status: 400 });
      }
      const rawChessName = (url.searchParams.get("name") || "Игрок").trim().slice(0, 20) || "Игрок";
      if (isForbiddenNick(rawChessName)) {
        return new Response("Forbidden nickname", { status: 403 });
      }
      const id = env.DURAK_ROOMS.idFromName("CHESS:" + room);
      const headers = new Headers(request.headers);
      headers.set("x-chess-mode", "1");
      headers.set("x-room-name", room);
      headers.set("x-player-name", rawChessName);
      return env.DURAK_ROOMS.get(id).fetch(request, { headers });
    }

    // 📈 Посещения: публичный beacon с гео из request.cf, чтение — только админ-ключом
    if (url.pathname === "/visit" || url.pathname === "/visits") {
      const cors = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, x-admin-key"
      };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

      const id = env.DURAK_ROOMS.idFromName("GLOBAL:VISITS");
      const fwd = new Headers(request.headers);

      if (url.pathname === "/visit") {
        if (request.method !== "POST") {
          return Response.json({ ok: false, error: "Только POST" }, { status: 405, headers: cors });
        }
        const cf = request.cf || {};
        fwd.set("x-visit", "1");
        fwd.set("x-visit-ip", String(request.headers.get("CF-Connecting-IP") || (request.headers.get("X-Forwarded-For") || "").split(",")[0] || "").trim().slice(0, 64));
        fwd.set("x-visit-ua", String(request.headers.get("User-Agent") || "").slice(0, 240));
        fwd.set("x-visit-country", String(cf.country || "").slice(0, 2));
        fwd.set("x-visit-region", String(cf.region || "").slice(0, 64));
        fwd.set("x-visit-region-code", String(cf.regionCode || "").slice(0, 16));
        fwd.set("x-visit-city", String(cf.city || "").slice(0, 64));
        fwd.set("x-visit-postal", String(cf.postalCode || "").slice(0, 16));
        fwd.set("x-visit-lat", String(cf.latitude || "").slice(0, 24));
        fwd.set("x-visit-lon", String(cf.longitude || "").slice(0, 24));
        fwd.set("x-visit-tz", String(cf.timezone || "").slice(0, 48));
        fwd.set("x-visit-continent", String(cf.continent || "").slice(0, 8));
        fwd.set("x-visit-asn", String(cf.asn || "").slice(0, 24));
        fwd.set("x-visit-colo", String(cf.colo || "").slice(0, 16));
        return env.DURAK_ROOMS.get(id).fetch(request, { headers: fwd });
      }

      if (request.method !== "GET") {
        return Response.json({ ok: false, error: "Только GET" }, { status: 405, headers: cors });
      }
      const adminKey = String(env.ADMIN_KEY || "").trim();
      if (!adminKey) {
        return Response.json({ ok: false, error: "ADMIN_KEY не задан на сервере" }, { status: 503, headers: cors });
      }
      const provided = String(request.headers.get("x-admin-key") || "").trim();
      if (!provided || provided !== adminKey) {
        return Response.json({ ok: false, error: "Неверный админ-ключ" }, { status: 403, headers: cors });
      }
      fwd.set("x-visits", "1");
      return env.DURAK_ROOMS.get(id).fetch(request, { headers: fwd });
    }

    if (url.pathname !== "/ws") {
      return new Response("Durak & Chat server is running. Connect using /ws?room=CODE&name=NAME or /chat?channel=GENERAL&name=NAME", {
        headers: { "content-type": "text/plain; charset=utf-8" }
      });
    }

    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("WebSocket upgrade required", { status: 426 });
    }

    const room = (url.searchParams.get("room") || "").trim().toUpperCase();
    const rawWsName = (url.searchParams.get("name") || "Игрок").trim().slice(0, 20) || "Игрок";
    if (isForbiddenNick(rawWsName)) {
      return new Response("Forbidden nickname", { status: 403 });
    }
    const name = rawWsName;
    const deckSize = url.searchParams.get("deckSize") || "";
    const mode = url.searchParams.get("mode") || "";

    if (!ROOM_RE.test(room)) return new Response("Invalid room code", { status: 400 });

    const id = env.DURAK_ROOMS.idFromName(room);

    const headers = new Headers(request.headers);
    headers.set("x-room-name", room);
    headers.set("x-player-name", name);
    if (deckSize) headers.set("x-deck-size", deckSize);
    if (mode) headers.set("x-game-mode", mode);

    return env.DURAK_ROOMS.get(id).fetch(request, { headers });
  }
};

const FORBIDDEN_NICK_RE = /(эльдар|элдар|eldar|e1dar|3льдар|3лдар|eлдар|эльд[ао]р)/i;
function isForbiddenNick(raw) {
  const s = String(raw || "").toLowerCase().replace(/[^a-zа-яё0-9]/gi, "");
  if (!s) return false;
  const normalized = s
    .replace(/0/g, "о")
    .replace(/1/g, "и")
    .replace(/3/g, "з")
    .replace(/4/g, "а")
    .replace(/6/g, "б")
    .replace(/7/g, "т")
    .replace(/8/g, "в")
    .replace(/9/g, "д");
  return FORBIDDEN_NICK_RE.test(s) || FORBIDDEN_NICK_RE.test(normalized);
}

const ROOM_RE = /^[A-Z0-9_-]{1,8}$/;

export class DurakRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.sockets = new Map();
    this.chatClients = new Map();
    this.chatMessages = null;
    this.chatConfig = null;
    this.chatChannel = "";
    this.state = null;

    this.ctx.blockConcurrencyWhile(async () => {
      this.state = await this.ctx.storage.get("game") || this.emptyState();
      this.state.deckSize = normalizeDeckSize(this.state.deckSize);
      this.state.mode = normalizeMode(this.state.mode);
    });
  }

  emptyState() {
    return {
      room: "",
      players: [],
      deck: [],
      deckSize: 36,
      mode: "throwin",
      trump: null,
      table: [],
      attackerIndex: 0,
      defenderIndex: 1,
      phase: "waiting",
      attackLimit: 6,
      winner: null,
      createdAt: Date.now()
    };
  }

  isPlaceholderNick(name) {
    const n = String(name || "").trim().toLowerCase();
    if (n.length < 2) return true;
    return [
      "игрок", "фермер", "студент", "гость", "аноним",
      "player", "user", "guest", "anon", "anonymous"
    ].includes(n);
  }

  async handleGlobalLeaderboardFetch(request) {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, x-admin-key"
    };
    const base = { potato: [], durak: [], snake: [], soda: [] };
    const saved = (await this.ctx.storage.get("global_lb_v1")) || {};
    const boards = {
      potato: Array.isArray(saved.potato) ? saved.potato : [],
      durak: Array.isArray(saved.durak) ? saved.durak : [],
      snake: Array.isArray(saved.snake) ? saved.snake : [],
      soda: Array.isArray(saved.soda) ? saved.soda : []
    };

    // Clean out placeholder / forbidden nicknames so only real users remain
    let cleaned = false;
    for (const g of Object.keys(base)) {
      const before = boards[g].length;
      boards[g] = boards[g].filter(x => !this.isPlaceholderNick(x?.name) && !isForbiddenNick(x?.name));
      if (boards[g].length !== before) cleaned = true;
    }
    if (cleaned) {
      await this.ctx.storage.put("global_lb_v1", boards);
    }

    if (request.method === "DELETE") {
      let body = {};
      try { body = await request.json(); } catch {}
      const clearAll = Boolean(body.clearAll);
      const targetName = String(body.name || "").trim().toLowerCase();
      const targetGame = String(body.game || "all").trim().toLowerCase();
      if (!clearAll && !targetName) {
        return Response.json({ ok: false, error: "Укажи ник для удаления" }, { status: 400, headers: cors });
      }
      const gamesToClean = targetGame === "all"
        ? Object.keys(base)
        : (Object.prototype.hasOwnProperty.call(base, targetGame) ? [targetGame] : []);
      let removedCount = 0;
      for (const g of gamesToClean) {
        const before = boards[g].length;
        if (clearAll) {
          boards[g] = [];
        } else {
          boards[g] = boards[g].filter(x => String(x.name || "").trim().toLowerCase() !== targetName);
        }
        removedCount += (before - boards[g].length);
      }
      await this.ctx.storage.put("global_lb_v1", boards);
      return Response.json({ ok: true, removedCount, boards }, { status: 200, headers: cors });
    }

    if (request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch {}
      const game = String(body.game || "");
      const score = Number(body.score || 0);
      const rawName = String(body.name || "").trim().slice(0, 18);

      if (!Object.prototype.hasOwnProperty.call(base, game) || !Number.isFinite(score) || score <= 0) {
        return Response.json({ ok: false, error: "Invalid payload" }, { status: 400, headers: cors });
      }
      if (this.isPlaceholderNick(rawName) || isForbiddenNick(rawName)) {
        return Response.json({ ok: false, error: "Нужен реальный ник" }, { status: 400, headers: cors });
      }

      const label = String(body.label || `${score}`).slice(0, 32);
      const meta = String(body.meta || "").slice(0, 32);
      const now = Date.now();

      const idx = boards[game].findIndex(x => String(x.name || "").toLowerCase() === rawName.toLowerCase());
      if (idx >= 0) {
        if (score >= Number(boards[game][idx].score || 0)) {
          boards[game][idx] = { name: rawName, score, label, meta, ts: now };
        }
      } else {
        boards[game].push({ name: rawName, score, label, meta, ts: now });
      }
      boards[game].sort((a, b) => Number(b.score || 0) - Number(a.score || 0) || Number(b.ts || 0) - Number(a.ts || 0));
      boards[game] = boards[game].slice(0, 15);
      await this.ctx.storage.put("global_lb_v1", boards);
      return Response.json({ ok: true, boards }, { status: 200, headers: cors });
    }

    return Response.json({ ok: true, boards }, { status: 200, headers: cors });
  }

  async fetch(request) {
    if (request.headers.get("x-global-leaderboard") === "1") {
      return this.handleGlobalLeaderboardFetch(request);
    }

    if (request.headers.get("x-default-wallpaper") === "1") {
      return this.handleDefaultWallpaperFetch(request);
    }

    if (request.headers.get("x-chat-config") === "1") {
      return this.handleChatConfigFetch(request);
    }

    if (request.headers.get("x-economy") === "1") {
      return this.handleEconomyFetch(request);
    }

    if (request.headers.get("x-visit") === "1") {
      return this.handleVisitFetch(request);
    }

    if (request.headers.get("x-visits") === "1") {
      return this.handleVisitsFetch(request);
    }

    if (request.headers.get("x-chess-mode") === "1") {
      return this.handleChessFetch(request);
    }

    if (request.headers.get("x-chat-media-id")) {
      return this.handleChatMediaFetch(request);
    }

    if (request.headers.get("x-chat-mode") === "1") {
      return this.handleChatFetch(request);
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const room = request.headers.get("x-room-name") || "ROOM";
    const name = request.headers.get("x-player-name") || "Игрок";
    const reqDeckSize = request.headers.get("x-deck-size");
    const reqMode = request.headers.get("x-game-mode");

    server.accept();

    const wasEmpty = this.state.players.filter(p => p.connected).length === 0;
    if (wasEmpty && this.state.phase === "waiting") {
      if (reqDeckSize) this.state.deckSize = normalizeDeckSize(reqDeckSize);
      if (reqMode) this.state.mode = normalizeMode(reqMode);
    }

    const nameTakenByActive = this.state.players.some(
      p => p.connected && p.name.trim().toLowerCase() === name.trim().toLowerCase()
    );
    if (nameTakenByActive) {
      server.send(JSON.stringify({
        type: "error",
        message: "Игрок с таким ником уже есть в комнате"
      }));
      server.close(1008, "Nickname taken");
      return new Response(null, { status: 101, webSocket: client });
    }

    const playerId = crypto.randomUUID();
    const existing = this.state.players.find(
      p => p.name.toLowerCase() === name.toLowerCase() && !p.connected
    );

    const player = existing || {
      id: playerId,
      name,
      hand: [],
      connected: true
    };

    player.connected = true;

    if (!existing) {
      if (this.state.players.length >= MAX_PLAYERS) {
        server.send(JSON.stringify({
          type: "error",
          message: "Комната заполнена (максимум 6 игроков)"
        }));
        server.close(1008, "Room full");
        return new Response(null, { status: 101, webSocket: client });
      }

      this.state.players.push(player);
    }

    this.sockets.set(player.id, server);
    server.serializeAttachment?.({ playerId: player.id });

    server.addEventListener("message", event => {
      this.onMessage(player.id, event.data).catch(() =>
        this.sendTo(player.id, {
          type: "error",
          message: "Не удалось обработать команду"
        })
      );
    });

    server.addEventListener("close", () => this.onDisconnect(player.id));
    server.addEventListener("error", () => this.onDisconnect(player.id));

    this.state.room = room;

    await this.persist();

    this.broadcast({
      type: "player_joined",
      player: { id: player.id, name: player.name }
    });

    this.sendTo(player.id, {
      type: "welcome",
      playerId: player.id,
      room,
      state: this.getClientState(player.id)
    });

    this.sendState();

    return new Response(null, {
      status: 101,
      webSocket: client
    });
  }

  async onDisconnect(playerId) {
    this.sockets.delete(playerId);

    const player = this.state.players.find(p => p.id === playerId);
    if (player) player.connected = false;

    if (this.state.phase !== "waiting" && player) {
      this.state.phase = "waiting";
      this.state.deck = [];
      this.state.trump = null;
      this.state.table = [];
      this.state.winner = null;
      this.state.players.forEach(p => { p.hand = []; });
      this.state.players = this.state.players.filter(p => p.connected);

      this.broadcast({
        type: "error",
        message: "Игрок отключился. Партия сброшена."
      });
    } else {
      this.state.players = this.state.players.filter(p => p.connected);
    }

    await this.persist();
    this.sendState();
  }

  async onMessage(playerId, raw) {
    let msg;

    try {
      msg = typeof raw === "string"
        ? JSON.parse(raw)
        : JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return this.sendTo(playerId, {
        type: "error",
        message: "Некорректный JSON"
      });
    }

    const player = this.state.players.find(p => p.id === playerId);
    if (!player) return;

    switch (msg.type) {
      case "ping":
        return this.sendTo(playerId, { type: "pong" });

      case "settings":
        return this.updateSettings(playerId, msg);

      case "start":
        return this.startGame(playerId, msg);

      case "play":
        return this.playCards(playerId, msg.cards);

      case "transfer":
        return this.transferCards(playerId, msg.cards);

      case "take":
        return this.takeCards(playerId);

      case "pass":
        return this.passRound(playerId);

      default:
        return this.sendTo(playerId, {
          type: "error",
          message: "Неизвестная команда"
        });
    }
  }

  async updateSettings(playerId, msg) {
    if (this.state.phase === "playing") {
      return this.sendTo(playerId, {
        type: "error",
        message: "Нельзя менять правила во время партии"
      });
    }

    if (msg.deckSize !== undefined) {
      this.state.deckSize = normalizeDeckSize(msg.deckSize);
    }
    if (msg.mode !== undefined) {
      this.state.mode = normalizeMode(msg.mode);
    }

    await this.persist();
    this.sendState();
  }

  async startGame(playerId, msg = {}) {
    if (this.state.phase === "playing") {
      return this.sendTo(playerId, {
        type: "error",
        message: "Партия уже началась"
      });
    }

    if (msg.deckSize !== undefined) {
      this.state.deckSize = normalizeDeckSize(msg.deckSize);
    }
    if (msg.mode !== undefined) {
      this.state.mode = normalizeMode(msg.mode);
    }

    const players = this.state.players.filter(p => p.connected);

    if (players.length < 2) {
      return this.sendTo(playerId, {
        type: "error",
        message: "Для начала нужны минимум 2 игрока"
      });
    }

    this.state.players = players;
    this.state.deck = makeDeck(this.state.deckSize);
    this.state.table = [];
    this.state.winner = null;
    this.state.players.forEach(p => { p.hand = []; });

    const initialHandSize = Math.min(HAND_SIZE, Math.floor(this.state.deck.length / this.state.players.length));

    for (let n = 0; n < initialHandSize; n++) {
      for (const p of this.state.players) {
        if (this.state.deck.length) {
          p.hand.push(this.state.deck.pop());
        }
      }
    }

    // Choose trump from remaining deck (skip jokers if possible)
    let trumpSuit = null;
    if (this.state.deck.length) {
      const nonJokerIdx = this.state.deck.findIndex(c => !c.joker);
      if (nonJokerIdx >= 0) {
        trumpSuit = this.state.deck[nonJokerIdx].suit;
      }
    }
    if (!trumpSuit) {
      trumpSuit = SUITS[Math.floor(Math.random() * SUITS.length)];
    }

    this.state.trump = trumpSuit;
    this.state.attackLimit = HAND_SIZE;
    this.state.phase = "playing";

    let first = 0;
    let lowest = Infinity;

    this.state.players.forEach((p, index) => {
      for (const card of p.hand) {
        if (!card.joker && card.suit === this.state.trump && card.value < lowest) {
          lowest = card.value;
          first = index;
        }
      }
    });

    this.state.attackerIndex = first;
    this.state.defenderIndex = (first + 1) % this.state.players.length;

    await this.persist();
    this.sendState();
  }

  nextActiveIndex(fromIndex) {
    const count = this.state.players.length;
    for (let step = 1; step <= count; step++) {
      const idx = (fromIndex + step) % count;
      if (this.state.players[idx].hand.length > 0 || this.state.deck.length > 0) {
        return idx;
      }
    }
    return (fromIndex + 1) % count;
  }

  async transferCards(playerId, cardIds) {
    if (this.state.phase !== "playing" || this.state.table.length === 0) return;

    if (this.state.mode !== "transfer") {
      return this.sendTo(playerId, {
        type: "error",
        message: "Перевод доступен только в режиме «Переводной»"
      });
    }

    if (!Array.isArray(cardIds) || cardIds.length < 1 || cardIds.length > 4) {
      return this.sendTo(playerId, {
        type: "error",
        message: "Выберите карты для перевода"
      });
    }

    const pIndex = this.state.players.findIndex(p => p.id === playerId);
    if (pIndex !== this.state.defenderIndex) {
      return this.sendTo(playerId, {
        type: "error",
        message: "Переводить может только защищающийся"
      });
    }

    if (this.state.table.some(item => item.defense)) {
      return this.sendTo(playerId, {
        type: "error",
        message: "Нельзя перевести после того, как вы уже начали отбиваться"
      });
    }

    const player = this.state.players[pIndex];
    const cards = cardIds.map(id => player.hand.find(c => c.id === id));

    if (cards.some(c => !c) || new Set(cardIds).size !== cardIds.length) {
      return this.sendTo(playerId, {
        type: "error",
        message: "Одна или несколько карт не найдены в руке"
      });
    }

    const targetRank = this.state.table[0].attack.rank;
    if (cards.some(c => c.joker || c.rank !== targetRank)) {
      return this.sendTo(playerId, {
        type: "error",
        message: "Для перевода нужны карты того же достоинства, что на столе"
      });
    }

    const nextDefender = this.nextActiveIndex(this.state.defenderIndex);
    const nextDefenderPlayer = this.state.players[nextDefender];
    const totalAttacks = this.state.table.length + cards.length;

    if (totalAttacks > this.state.attackLimit || totalAttacks > nextDefenderPlayer.hand.length) {
      return this.sendTo(playerId, {
        type: "error",
        message: "У следующего игрока недостаточно карт для перевода"
      });
    }

    this.state.table.push(...cards.map(card => ({
      attack: card,
      defense: null,
      by: playerId
    })));

    const ids = new Set(cards.map(c => c.id));
    player.hand = player.hand.filter(c => !ids.has(c.id));

    this.state.attackerIndex = this.state.defenderIndex;
    this.state.defenderIndex = nextDefender;

    await this.persist();
    this.sendState();
  }

  async playCards(playerId, cardIds) {
    if (this.state.phase !== "playing") return;

    if (!Array.isArray(cardIds) || cardIds.length < 1 || cardIds.length > 6) {
      return this.sendTo(playerId, {
        type: "error",
        message: "Выберите от 1 до 6 карт"
      });
    }

    const pIndex = this.state.players.findIndex(p => p.id === playerId);
    if (pIndex < 0) return;

    const player = this.state.players[pIndex];
    const isAttacker = pIndex === this.state.attackerIndex;
    const isDefender = pIndex === this.state.defenderIndex;
    const defender = this.state.players[this.state.defenderIndex];

    if (!isAttacker && !isDefender) {
      return this.sendTo(playerId, {
        type: "error",
        message: "Сейчас не ваш ход"
      });
    }

    const cards = cardIds.map(id => player.hand.find(c => c.id === id));

    if (cards.some(c => !c) || new Set(cardIds).size !== cardIds.length) {
      return this.sendTo(playerId, {
        type: "error",
        message: "Одна или несколько карт не найдены в руке"
      });
    }

    if (this.state.table.length === 0) {
      if (!isAttacker) {
        return this.sendTo(playerId, {
          type: "error",
          message: "Сейчас ход атакующего"
        });
      }

      if (cards.length > this.state.attackLimit || cards.length > defender.hand.length) {
        return this.sendTo(playerId, {
          type: "error",
          message: "Слишком много карт для атаки"
        });
      }

      const firstRank = cards[0].rank;
      if (cards.some(c => c.rank !== firstRank)) {
        return this.sendTo(playerId, {
          type: "error",
          message: "В первую атаку можно класть карты только одного достоинства"
        });
      }

      this.state.table = cards.map(card => ({
        attack: card,
        defense: null,
        by: playerId
      }));
    } else if (isDefender) {
      const open = this.state.table.find(item => !item.defense);
      const noBeatenYet = this.state.table.every(item => !item.defense);

      // In transfer mode, if defender plays card(s) of matching rank that can't beat (or multiple matching cards), auto-transfer
      if (
        this.state.mode === "transfer" &&
        noBeatenYet &&
        !cards.some(c => c.joker) &&
        cards.every(c => c.rank === this.state.table[0].attack.rank) &&
        (cards.length > 1 || (open && !beats(open.attack, cards[0], this.state.trump)))
      ) {
        return this.transferCards(playerId, cardIds);
      }

      if (cards.length !== 1) {
        return this.sendTo(playerId, {
          type: "error",
          message: "Защищаться можно одной картой"
        });
      }

      if (!open) {
        return this.sendTo(playerId, {
          type: "error",
          message: "Все карты уже отбиты"
        });
      }

      if (!beats(open.attack, cards[0], this.state.trump)) {
        return this.sendTo(playerId, {
          type: "error",
          message: "Эта карта не может побить атакующую"
        });
      }

      open.defense = cards[0];
    } else {
      if (!isAttacker) {
        return this.sendTo(playerId, {
          type: "error",
          message: "Сейчас не ваш ход — подкидывать нельзя"
        });
      }

      const ranksOnTable = new Set();

      for (const item of this.state.table) {
        if (!item.attack.joker) ranksOnTable.add(item.attack.rank);
        if (item.defense && !item.defense.joker) ranksOnTable.add(item.defense.rank);
      }

      const openCount = this.state.table.filter(item => !item.defense).length;
      const maxCanAdd = Math.min(
        this.state.attackLimit - this.state.table.length,
        defender.hand.length - openCount
      );

      if (cards.length > maxCanAdd) {
        return this.sendTo(playerId, {
          type: "error",
          message: "Нельзя подкинуть столько карт"
        });
      }

      if (cards.some(card => !card.joker && !ranksOnTable.has(card.rank))) {
        return this.sendTo(playerId, {
          type: "error",
          message: "Подкидывать можно только карты совпадающего достоинства"
        });
      }

      this.state.table.push(...cards.map(card => ({
        attack: card,
        defense: null,
        by: playerId
      })));
    }

    const ids = new Set(cards.map(c => c.id));
    player.hand = player.hand.filter(c => !ids.has(c.id));

    await this.persist();
    this.sendState();
  }

  async takeCards(playerId) {
    if (this.state.phase !== "playing" || this.state.table.length === 0) return;

    const pIndex = this.state.players.findIndex(p => p.id === playerId);
    if (pIndex !== this.state.defenderIndex) {
      return this.sendTo(playerId, {
        type: "error",
        message: "Взять карты может только защищающийся"
      });
    }

    const defender = this.state.players[this.state.defenderIndex];
    const pile = this.state.table.flatMap(item =>
      item.defense ? [item.attack, item.defense] : [item.attack]
    );

    defender.hand.push(...pile);
    this.state.table = [];

    await this.drawCards();

    const nextAttacker = this.nextActiveIndex(this.state.defenderIndex);
    this.state.attackerIndex = nextAttacker;
    this.state.defenderIndex = this.nextActiveIndex(nextAttacker);

    this.finishIfNeeded();

    await this.persist();
    this.sendState();
  }

  async passRound(playerId) {
    if (this.state.phase !== "playing" || this.state.table.length === 0) return;

    const pIndex = this.state.players.findIndex(p => p.id === playerId);

    if (pIndex !== this.state.attackerIndex) {
      return this.sendTo(playerId, {
        type: "error",
        message: "Завершить раунд «Бито» может только атакующий"
      });
    }

    if (this.state.table.some(item => !item.defense)) {
      return this.sendTo(playerId, {
        type: "error",
        message: "Сначала защищающийся должен отбить все карты или взять их"
      });
    }

    this.state.table = [];

    await this.drawCards();

    const defPlayer = this.state.players[this.state.defenderIndex];
    const nextAttacker =
      defPlayer.hand.length > 0 || this.state.deck.length > 0
        ? this.state.defenderIndex
        : this.nextActiveIndex(this.state.defenderIndex);

    this.state.attackerIndex = nextAttacker;
    this.state.defenderIndex = this.nextActiveIndex(nextAttacker);

    this.finishIfNeeded();

    await this.persist();
    this.sendState();
  }

  async drawCards() {
    const order = [];
    const count = this.state.players.length;

    for (let i = 0; i < count; i++) {
      order.push((this.state.attackerIndex + i) % count);
    }

    for (const index of order) {
      const p = this.state.players[index];

      while (p.hand.length < HAND_SIZE && this.state.deck.length) {
        p.hand.push(this.state.deck.pop());
      }
    }
  }

  finishIfNeeded() {
    if (this.state.deck.length > 0) return;

    const active = this.state.players.filter(p => p.hand.length > 0);

    if (active.length <= 1) {
      this.state.phase = "finished";
      this.state.winner = active.length === 1 ? active[0].id : null;
    }
  }

  async persist() {
    await this.ctx.storage.put("game", this.state);
  }

  sendTo(playerId, payload) {
    const socket = this.sockets.get(playerId);

    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload));
    }
  }

  broadcast(payload) {
    for (const [id] of this.sockets) {
      this.sendTo(id, payload);
    }
  }

  getClientState(playerId) {
    const attackerId =
      this.state.players[this.state.attackerIndex]?.id || null;

    return {
      room: this.state.room,
      phase: this.state.phase,
      status: this.state.phase,
      deckSize: this.state.deckSize || 36,
      mode: this.state.mode || "throwin",
      players: this.state.players.map(p => safePlayer(p, playerId)),
      hand: this.state.players.find(p => p.id === playerId)?.hand || [],
      trump: this.state.trump,
      deckCount: this.state.deck.length,
      table: this.state.table,
      attackerId,
      defenderId:
        this.state.players[this.state.defenderIndex]?.id || null,
      turn: attackerId,
      attackLimit: this.state.attackLimit,
      winnerId: this.state.winner || null
    };
  }

  sendState() {
    for (const player of this.state.players) {
      this.sendTo(player.id, {
        type: "state",
        playerId: player.id,
        state: this.getClientState(player.id)
      });
    }
  }

  async loadChatHistory() {
    if (Array.isArray(this.chatMessages)) return;
    this.chatMessages = (await this.ctx.storage.get("chat_messages")) || [];
  }

  async saveChatMedia(mediaId, dataStr) {
    const CHUNK = 90000;
    const count = Math.ceil(dataStr.length / CHUNK);
    const entries = {};
    entries[`media:${mediaId}:n`] = count;
    for (let i = 0; i < count; i++) {
      entries[`media:${mediaId}:${i}`] = dataStr.slice(i * CHUNK, (i + 1) * CHUNK);
    }
    await this.ctx.storage.put(entries);
  }

  async deleteChatMedia(mediaId) {
    if (!mediaId) return;
    const count = (await this.ctx.storage.get(`media:${mediaId}:n`)) || 0;
    const keys = [`media:${mediaId}:n`];
    for (let i = 0; i < count; i++) keys.push(`media:${mediaId}:${i}`);
    await this.ctx.storage.delete(keys);
  }

  async handleChatMediaFetch(request) {
    const mediaId = request.headers.get("x-chat-media-id");
    const count = (await this.ctx.storage.get(`media:${mediaId}:n`)) || 0;
    if (!count) {
      return new Response("Not found", { status: 404, headers: { "Access-Control-Allow-Origin": "*" } });
    }

    const keys = [];
    for (let i = 0; i < count; i++) keys.push(`media:${mediaId}:${i}`);
    const map = await this.ctx.storage.get(keys);
    let dataUrl = "";
    for (let i = 0; i < count; i++) {
      const part = map.get(`media:${mediaId}:${i}`);
      if (typeof part === "string") dataUrl += part;
    }

    const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!match) {
      return new Response("Corrupt media", { status: 500, headers: { "Access-Control-Allow-Origin": "*" } });
    }

    const mime = match[1];
    const binStr = atob(match[2]);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);

    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": mime,
        "Content-Length": String(bytes.byteLength),
        "Cache-Control": "public, max-age=31536000, immutable",
        "Access-Control-Allow-Origin": "*"
      }
    });
  }

  async persistChatMessages() {
    await this.ctx.storage.put("chat_messages", this.chatMessages || []);
  }

  async loadChatConfig() {
    if (this.chatConfig) return this.chatConfig;
    const saved = await this.ctx.storage.get("chat_config");
    this.chatConfig = {
      title: typeof saved?.title === "string" && saved.title.length > 0 ? saved.title.slice(0, 40) : DEFAULT_CUSTOM_CHAT_CONFIG.title,
      onlyExactText: typeof saved?.onlyExactText === "boolean" ? saved.onlyExactText : DEFAULT_CUSTOM_CHAT_CONFIG.onlyExactText,
      allowedText: typeof saved?.allowedText === "string" ? saved.allowedText.slice(0, 200) : DEFAULT_CUSTOM_CHAT_CONFIG.allowedText,
      allowMedia: typeof saved?.allowMedia === "boolean" ? saved.allowMedia : DEFAULT_CUSTOM_CHAT_CONFIG.allowMedia
    };
    return this.chatConfig;
  }

  async handleDefaultWallpaperFetch(request) {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, x-admin-key"
    };

    if (request.method === "DELETE") {
      await this.deleteChatMedia("global_wp");
      await this.ctx.storage.delete("global_wp_meta");
      return Response.json({ ok: true, hasWallpaper: false, dim: 45, updatedAt: 0 }, { status: 200, headers: cors });
    }

    if (request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch {}
      const data = String(body.wallpaper || "");
      const dim = Math.min(85, Math.max(0, Number(body.dim ?? 45) || 45));
      if (!data.startsWith("data:image/")) {
        return Response.json({ ok: false, error: "Нужно изображение (data:image/...)" }, { status: 400, headers: cors });
      }
      if (data.length > 1400000) {
        return Response.json({ ok: false, error: "Изображение слишком большое после сжатия" }, { status: 413, headers: cors });
      }
      await this.deleteChatMedia("global_wp");
      await this.saveChatMedia("global_wp", data);
      const meta = { hasWallpaper: true, dim, updatedAt: Date.now() };
      await this.ctx.storage.put("global_wp_meta", meta);
      return Response.json({ ok: true, ...meta }, { status: 200, headers: cors });
    }

    const meta = (await this.ctx.storage.get("global_wp_meta")) || { hasWallpaper: false, dim: 45, updatedAt: 0 };
    if (request.headers.get("x-default-wallpaper-raw") === "1") {
      if (!meta.hasWallpaper) {
        return new Response("Not found", { status: 404, headers: cors });
      }
      const headers = new Headers(request.headers);
      headers.set("x-chat-media-id", "global_wp");
      return this.handleChatMediaFetch(new Request(request.url, { headers }));
    }

    return Response.json({ ok: true, ...meta }, { status: 200, headers: cors });
  }

  async handleChatConfigFetch(request) {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, x-admin-key"
    };
    await this.loadChatConfig();
    if (request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch {}
      const next = {
        title: typeof body.title === "string" && body.title.length > 0 ? body.title.slice(0, 40) : " ",
        onlyExactText: Boolean(body.onlyExactText),
        allowedText: typeof body.allowedText === "string" ? body.allowedText.slice(0, 200) : " ",
        allowMedia: Boolean(body.allowMedia)
      };
      if (next.onlyExactText && next.allowedText.length === 0) {
        next.allowedText = " ";
      }
      this.chatConfig = next;
      await this.ctx.storage.put("chat_config", this.chatConfig);
      this.broadcastChat({ type: "chat_config", config: this.chatConfig });
      return Response.json({ ok: true, config: this.chatConfig }, { status: 200, headers: cors });
    }
    return Response.json({ ok: true, config: this.chatConfig }, { status: 200, headers: cors });
  }

  // 🌍 Глобальные настройки заработка: GET отдаёт сохранённые суммы,
  // POST (уже проверен на admin-key в основном fetch) — сохраняет для всех.
  async handleEconomyFetch(request) {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, x-admin-key"
    };
    if (request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch {}
      const prev = (await this.ctx.storage.get("economy")) || {};
      const n = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.min(1000000, Math.round(Number(v))) : d);
      const next = {
        snakeApple: n(body.snakeApple, Number.isFinite(Number(prev.snakeApple)) ? prev.snakeApple : 1),
        snakeGolden: n(body.snakeGolden, Number.isFinite(Number(prev.snakeGolden)) ? prev.snakeGolden : 5),
        giftBase: n(body.giftBase, Number.isFinite(Number(prev.giftBase)) ? prev.giftBase : 250),
        updatedAt: new Date().toISOString()
      };
      await this.ctx.storage.put("economy", next);
      return Response.json({ ok: true, configured: true, settings: next }, { status: 200, headers: cors });
    }
    const saved = await this.ctx.storage.get("economy");
    if (!saved) {
      return Response.json({ ok: true, configured: false }, { status: 200, headers: cors });
    }
    return Response.json({ ok: true, configured: true, settings: saved }, { status: 200, headers: cors });
  }

  // 📈 Посещения: кольцевой буфер последних300 записей, дедупликация120с
  async handleVisitFetch(request) {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "POST") {
      return Response.json({ ok: false }, { status: 405, headers: cors });
    }
    let body = {};
    try { body = await request.json(); } catch {}
    const str = (v, n) => String(v == null ? "" : v).trim().slice(0, n);
    const rec = {
      ts: Date.now(),
      path: str(body.p, 80) || "/",
      os: str(body.os, 40),
      br: str(body.br, 40),
      dt: str(body.dt, 40),
      scr: str(body.scr, 24),
      lang: str(body.lang, 16),
      ip: str(request.headers.get("x-visit-ip"), 64),
      country: str(request.headers.get("x-visit-country"), 2).toUpperCase(),
      region: str(request.headers.get("x-visit-region"), 64),
      regionCode: str(request.headers.get("x-visit-region-code"), 16),
      city: str(request.headers.get("x-visit-city"), 64),
      postalCode: str(request.headers.get("x-visit-postal"), 16),
      latitude: str(request.headers.get("x-visit-lat"), 24),
      longitude: str(request.headers.get("x-visit-lon"), 24),
      timezone: str(request.headers.get("x-visit-tz"), 48),
      continent: str(request.headers.get("x-visit-continent"), 8),
      asn: str(request.headers.get("x-visit-asn"), 24),
      colo: str(request.headers.get("x-visit-colo"), 16),
      ua: str(body.ua || request.headers.get("x-visit-ua"), 240),
      platform: str(body.platform, 60),
      vendor: str(body.vendor, 60),
      languages: str(body.languages, 80),
      inner: str(body.inner, 24),
      dpr: str(body.dpr, 12),
      colorDepth: str(body.colorDepth, 12),
      availScr: str(body.availScr, 24),
      cpu: str(body.cpu, 12),
      mem: str(body.mem, 16),
      touch: str(body.touch, 12),
      conn: str(body.conn, 12),
      downlink: str(body.downlink, 12),
      rtt: str(body.rtt, 12),
      saveData: str(body.saveData, 8),
      tz: str(body.tz, 48),
      referrer: str(body.referrer, 240)
    };
    const list = (await this.ctx.storage.get("visits")) || [];
    const last = list.length ? list[list.length - 1] : null;
    const duplicate = !!last &&
      rec.ts - (Number(last.ts) || 0) < 120000 &&
      String(last.ip || "") === rec.ip &&
      last.os === rec.os && last.br === rec.br && last.dt === rec.dt &&
      last.city === rec.city && last.country === rec.country && last.path === rec.path;
    if (!duplicate) {
      list.push(rec);
      while (list.length > 300) list.shift();
      await this.ctx.storage.put("visits", list);
    }
    return Response.json({ ok: true }, { status: 200, headers: cors });
  }

  async handleVisitsFetch(request) {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "x-admin-key"
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const list = (await this.ctx.storage.get("visits")) || [];
    return Response.json({ ok: true, visits: list }, { status: 200, headers: cors });
  }

  // ♟ Свободные шахматы по сети: роли white/black/spectator, ретрансляция
  // полного состояния доски (64 клетки) между игроками; последнее состояние
  // хранится в storage комнаты и отдаётся поздним подключившимся.
  async handleChessFetch(request) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const room = request.headers.get("x-room-name") || "";
    const name = (request.headers.get("x-player-name") || "Игрок").trim().slice(0, 20) || "Игрок";
    if (!this.chessClients) this.chessClients = new Map();

    server.accept();

    const taken = new Set([...this.chessClients.values()].map(u => u.role));
    const role = !taken.has("w") ? "w" : !taken.has("b") ? "b" : "spec";
    const clientId = crypto.randomUUID();
    const user = { id: clientId, name: name, socket: server, role: role };
    this.chessClients.set(clientId, user);

    const sendTo = (u, payload) => {
      if (u.socket && u.socket.readyState === WebSocket.OPEN) {
        try { u.socket.send(JSON.stringify(payload)); } catch {}
      }
    };
    const playersList = () => [...this.chessClients.values()].map(u => ({ role: u.role, name: u.name }));
    const broadcast = (payload, exceptId) => {
      for (const u of this.chessClients.values()) {
        if (exceptId && u.id === exceptId) continue;
        sendTo(u, payload);
      }
    };

    server.addEventListener("message", async event => {
      let msg;
      try { msg = JSON.parse(typeof event.data === "string" ? event.data : new TextDecoder().decode(event.data)); } catch { return; }
      if (!msg || typeof msg !== "object") return;
      if (msg.t === "hello") {
        const nm = String(msg.name || "").trim().slice(0, 20);
        if (nm && !isForbiddenNick(nm)) user.name = nm;
        broadcast({ t: "players", players: playersList() }, null);
        return;
      }
      if (msg.t === "state" && user.role !== "spec") {
        if (!Array.isArray(msg.board) || msg.board.length !== 64) return;
        const clean = msg.board.map(c => (typeof c === "string" && /^([wb][KQRBNP])?$/.test(c)) ? c : "");
        const st = { board: clean, turn: msg.turn === "b" ? "b" : "w" };
        await this.ctx.storage.put("chess-state", st).catch(() => {});
        broadcast({ t: "state", board: st.board, turn: st.turn, by: user.name }, clientId);
      }
    });

    const onLeave = () => {
      if (this.chessClients.delete(clientId)) {
        broadcast({ t: "players", players: playersList() }, null);
      }
    };
    server.addEventListener("close", onLeave);
    server.addEventListener("error", onLeave);

    let saved = await this.ctx.storage.get("chess-state").catch(() => null);
    if (!saved || !Array.isArray(saved.board) || saved.board.length !== 64) {
      // Свежая комната: сразу стандартная позиция у всех, иначе каждый клиент
      // останется со своей локальной доской до первого хода и они разойдутся.
      const back = ["R", "N", "B", "Q", "K", "B", "N", "R"];
      const bd = new Array(64).fill("");
      for (let c = 0; c < 8; c++) { bd[c] = "b" + back[c]; bd[8 + c] = "bP"; bd[48 + c] = "wP"; bd[56 + c] = "w" + back[c]; }
      saved = { board: bd, turn: "w" };
      await this.ctx.storage.put("chess-state", saved).catch(() => {});
    }
    sendTo(user, { t: "welcome", role: role, room: room, state: saved, players: playersList() });
    broadcast({ t: "players", players: playersList() }, clientId);

    return new Response(null, { status: 101, webSocket: client });
  }

  async handleChatFetch(request) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const channel = request.headers.get("x-room-name") || "GENERAL";
    const name = (request.headers.get("x-player-name") || "Студент").trim().slice(0, 20) || "Студент";
    this.chatChannel = channel;

    server.accept();

    await this.loadChatHistory();
    if (channel === "CUSTOM") {
      await this.loadChatConfig();
    }

    const clientId = crypto.randomUUID();
    let finalChatName = name;
    const existingChatNames = new Set(
      [...this.chatClients.values()].map(u => String(u.name || "").trim().toLowerCase())
    );
    if (existingChatNames.has(finalChatName.toLowerCase())) {
      let suffix = 2;
      while (existingChatNames.has(`${finalChatName.slice(0, 16)}#${suffix}`.toLowerCase())) suffix++;
      finalChatName = `${finalChatName.slice(0, 16)}#${suffix}`;
    }
    const user = { id: clientId, name: finalChatName, socket: server, lastMsgAt: 0, isAdmin: false };
    this.chatClients.set(clientId, user);

    server.addEventListener("message", event => {
      this.onChatMessage(clientId, event.data).catch(() => {});
    });

    const onLeave = () => {
      if (this.chatClients.delete(clientId)) {
        this.broadcastChatUsers();
      }
    };
    server.addEventListener("close", onLeave);
    server.addEventListener("error", onLeave);

    this.sendChatTo(clientId, {
      type: "chat_init",
      clientId,
      channel,
      messages: this.chatMessages,
      users: this.getChatUsers(),
      config: channel === "CUSTOM" ? this.chatConfig : null
    });

    this.broadcastChatUsers();

    return new Response(null, { status: 101, webSocket: client });
  }

  getChatUsers() {
    return [...this.chatClients.values()].map(u => ({ id: u.id, name: u.name }));
  }

  sendChatTo(clientId, payload) {
    const u = this.chatClients.get(clientId);
    if (u && u.socket && u.socket.readyState === WebSocket.OPEN) {
      u.socket.send(JSON.stringify(payload));
    }
  }

  broadcastChat(payload, exceptId = null) {
    const raw = JSON.stringify(payload);
    for (const [id, u] of this.chatClients) {
      if (id === exceptId) continue;
      if (u.socket && u.socket.readyState === WebSocket.OPEN) {
        u.socket.send(raw);
      }
    }
  }

  broadcastChatUsers() {
    this.broadcastChat({ type: "chat_users", users: this.getChatUsers() });
  }

  async onChatMessage(clientId, raw) {
    const user = this.chatClients.get(clientId);
    if (!user) return;

    let msg;
    try {
      msg = typeof raw === "string" ? JSON.parse(raw) : JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return;
    }

    if (msg.type === "ping") {
      return this.sendChatTo(clientId, { type: "pong" });
    }

    if (msg.type === "chat_rename") {
      const nextName = String(msg.name || "").trim().slice(0, 20);
      if (nextName) {
        if (isForbiddenNick(nextName)) {
          return this.sendChatTo(clientId, { type: "chat_error", message: "Этот ник запрещён" });
        }
        const dup = [...this.chatClients.values()].some(
          u => u.id !== clientId && String(u.name || "").trim().toLowerCase() === nextName.toLowerCase()
        );
        if (dup) {
          return this.sendChatTo(clientId, { type: "chat_error", message: "Этот ник уже занят" });
        }
        user.name = nextName;
        this.broadcastChatUsers();
      }
      return;
    }

    if (msg.type === "chat_typing") {
      this.broadcastChat({ type: "chat_typing", clientId, name: user.name }, clientId);
      return;
    }

    if (msg.type === "chat_auth") {
      const adminKey = String(this.env.ADMIN_KEY || "").trim();
      if (!adminKey) {
        return this.sendChatTo(clientId, { type: "chat_error", message: "ADMIN_KEY не настроен на сервере" });
      }
      if (String(msg.key || "").trim() === adminKey) {
        user.isAdmin = true;
        return this.sendChatTo(clientId, { type: "chat_auth_ok", isAdmin: true });
      }
      user.isAdmin = false;
      return this.sendChatTo(clientId, { type: "chat_error", message: "Неверный админ-ключ" });
    }

    if (msg.type === "chat_delete") {
      if (!user.isAdmin) {
        return this.sendChatTo(clientId, { type: "chat_error", message: "Нет прав администратора" });
      }
      const targetId = String(msg.id || "").trim();
      if (!targetId) return;
      await this.loadChatHistory();
      const idx = this.chatMessages.findIndex(m => m.id === targetId);
      if (idx === -1) return;
      const [removed] = this.chatMessages.splice(idx, 1);
      if (removed?.media?.mediaId) {
        await this.deleteChatMedia(removed.media.mediaId);
      }
      await this.persistChatMessages();
      this.broadcastChat({ type: "chat_deleted", id: targetId });
      return;
    }

    if (msg.type === "chat_kick_nick") {
      if (!user.isAdmin) {
        return this.sendChatTo(clientId, { type: "chat_error", message: "Нет прав администратора" });
      }
      const target = String(msg.name || "").trim().toLowerCase();
      if (!target) return;
      let kicked = 0;
      for (const [id, u] of this.chatClients) {
        if (String(u.name || "").trim().toLowerCase() === target) {
          this.sendChatTo(id, { type: "chat_error", message: "Ваш ник удалён администратором" });
          try { u.socket.close(1008, "Nickname removed by admin"); } catch {}
          this.chatClients.delete(id);
          kicked++;
        }
      }
      if (kicked > 0) this.broadcastChatUsers();
      return;
    }

    if (msg.type === "chat_clear") {
      if (!user.isAdmin) {
        return this.sendChatTo(clientId, { type: "chat_error", message: "Нет прав администратора" });
      }
      await this.loadChatHistory();
      for (const m of this.chatMessages) {
        if (m?.media?.mediaId) {
          await this.deleteChatMedia(m.media.mediaId);
        }
      }
      this.chatMessages = [];
      await this.persistChatMessages();
      this.broadcastChat({ type: "chat_cleared" });
      return;
    }

    if (msg.type === "chat_msg") {
      const now = Date.now();
      if (now - user.lastMsgAt < 350) {
        return this.sendChatTo(clientId, { type: "chat_error", message: "Слишком часто — подожди секунду" });
      }
      let text = String(msg.text || "").replace(/\s+/g, " ").trim().slice(0, 500);
      let isCustom = this.chatChannel === "CUSTOM";
      if (isCustom) {
        await this.loadChatConfig();
        if (!this.chatConfig.allowMedia && msg.media) {
          return this.sendChatTo(clientId, { type: "chat_error", message: "В этом чате медиа, стикеры и голосовые отключены" });
        }
        if (this.chatConfig.onlyExactText) {
          const rawText = String(msg.text ?? "").slice(0, 500);
          if (rawText !== this.chatConfig.allowedText) {
            return this.sendChatTo(clientId, {
              type: "chat_error",
              message: `В этом чате можно отправлять только "${this.chatConfig.allowedText}"`
            });
          }
          text = rawText;
        }
      }

      let media = null;
      if (msg.media && typeof msg.media === "object") {
        const kind = String(msg.media.kind || "");
        if (kind === "sticker") {
          const sticker = String(msg.media.sticker || "").slice(0, 12);
          const label = String(msg.media.label || "").slice(0, 30);
          if (sticker) media = { kind: "sticker", sticker, label };
        } else if (kind === "image" || kind === "audio" || kind === "video") {
          const data = String(msg.media.data || "");
          const validPrefix =
            (kind === "image" && data.startsWith("data:image/")) ||
            (kind === "audio" && data.startsWith("data:audio/")) ||
            (kind === "video" && data.startsWith("data:video/"));
          if (!validPrefix) {
            return this.sendChatTo(clientId, { type: "chat_error", message: "Неподдерживаемый формат медиа" });
          }
          if (data.length > 850000) {
            return this.sendChatTo(clientId, { type: "chat_error", message: "Файл слишком большой (макс. ~600 КБ)" });
          }
          const mediaId = crypto.randomUUID();
          await this.saveChatMedia(mediaId, data);
          // Store and broadcast only lightweight metadata; binary is served via /chat-media
          media = {
            kind,
            mediaId,
            duration: Number(msg.media.duration) || 0,
            name: String(msg.media.name || "").slice(0, 60)
          };
        }
      }

      if (!text && !media) return;

      user.lastMsgAt = now;

      let replyTo = null;
      if (msg.replyTo && typeof msg.replyTo === "object" && (msg.replyTo.text || msg.replyTo.name)) {
        replyTo = {
          id: String(msg.replyTo.id || "").slice(0, 40),
          name: String(msg.replyTo.name || "").slice(0, 20),
          text: String(msg.replyTo.text || "Медиа").slice(0, 90)
        };
      }

      const item = {
        id: crypto.randomUUID(),
        clientId,
        name: user.name,
        text,
        media,
        ts: now,
        replyTo
      };

      await this.loadChatHistory();
      this.chatMessages.push(item);
      while (this.chatMessages.length > 60) {
        const removed = this.chatMessages.shift();
        if (removed?.media?.mediaId) {
          await this.deleteChatMedia(removed.media.mediaId);
        }
      }

      await this.persistChatMessages();
      this.broadcastChat({ type: "chat_msg", message: item });
    }
  }
}
