import { DurableObject } from "cloudflare:workers";

const MAX_PLAYERS = 6;
const HAND_SIZE = 6;
const SUITS = ["♠", "♥", "♦", "♣"];
const RANKS = ["6", "7", "8", "9", "10", "J", "Q", "K", "A"];

function makeDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (let i = 0; i < RANKS.length; i++) {
      deck.push({ id: `${suit}-${RANKS[i]}`, suit, rank: RANKS[i], value: i });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function beats(attack, defense, trump) {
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

    if (url.pathname !== "/ws") {
      return new Response("Durak server is running. Connect using /ws?room=CODE&name=NAME", {
        headers: { "content-type": "text/plain; charset=utf-8" }
      });
    }

    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("WebSocket upgrade required", { status: 426 });
    }

    const room = (url.searchParams.get("room") || "").trim().toUpperCase();
    const name = (url.searchParams.get("name") || "Игрок").trim().slice(0, 20) || "Игрок";

    if (!ROOM_RE.test(room)) return new Response("Invalid room code", { status: 400 });

    const id = env.DURAK_ROOMS.idFromName(room);

    const headers = new Headers(request.headers);
    headers.set("x-room-name", room);
    headers.set("x-player-name", name);

    return env.DURAK_ROOMS.get(id).fetch(request, { headers });
  }
};

const ROOM_RE = /^[A-Z0-9_-]{1,8}$/;

export class DurakRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.sockets = new Map();
    this.state = null;

    this.ctx.blockConcurrencyWhile(async () => {
      this.state = await this.ctx.storage.get("game") || this.emptyState();
    });
  }

  emptyState() {
    return {
      room: "",
      players: [],
      deck: [],
      trump: null,
      table: [],
      attackerIndex: 0,
      defenderIndex: 1,
      phase: "waiting",
      attackLimit: 6,
      createdAt: Date.now()
    };
  }

  async fetch(request) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const room = request.headers.get("x-room-name") || "ROOM";
    const name = request.headers.get("x-player-name") || "Игрок";

    server.accept();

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

    this.sendState();

    this.sendTo(player.id, {
      type: "welcome",
      playerId: player.id,
      room,
      state: this.getClientState(player.id)
    });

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

      case "start":
        return this.startGame(playerId);

      case "play":
        return this.playCards(playerId, msg.cards);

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

  async startGame(playerId) {
    if (this.state.phase !== "waiting") {
      return this.sendTo(playerId, {
        type: "error",
        message: "Партия уже началась"
      });
    }

    const players = this.state.players.filter(p => p.connected);

    if (players.length < 2) {
      return this.sendTo(playerId, {
        type: "error",
        message: "Для начала нужны минимум 2 игрока"
      });
    }

    this.state.players = players;
    this.state.deck = makeDeck();
    this.state.table = [];
    this.state.players.forEach(p => { p.hand = []; });

    for (let n = 0; n < HAND_SIZE; n++) {
      for (const p of this.state.players) {
        p.hand.push(this.state.deck.pop());
      }
    }

    this.state.trump = this.state.deck.length
      ? this.state.deck[this.state.deck.length - 1].suit
      : null;

    this.state.attackLimit = HAND_SIZE;
    this.state.phase = "playing";

    let first = 0;
    let lowest = Infinity;

    this.state.players.forEach((p, index) => {
      for (const card of p.hand) {
        if (card.suit === this.state.trump && card.value < lowest) {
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
      if (cards.length !== 1) {
        return this.sendTo(playerId, {
          type: "error",
          message: "Защищаться можно одной картой"
        });
      }

      const open = this.state.table.find(item => !item.defense);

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
        ranksOnTable.add(item.attack.rank);
        if (item.defense) ranksOnTable.add(item.defense.rank);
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

      if (cards.some(card => !ranksOnTable.has(card.rank))) {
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
        state: this.getClientState(player.id)
      });
    }
  }
}
