
import { DurableObject } from "cloudflare:workers";

const json = (data, status = 200) =>
  Response.json(data, { status });

export class DurakRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return json({
        success: true,
        message: "Durak game room is running",
        players: this.ctx.getWebSockets().length
      });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    const playerId = crypto.randomUUID();

    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ playerId });

    server.send(JSON.stringify({
      type: "connected",
      playerId,
      players: this.ctx.getWebSockets().length
    }));

    this.broadcast({
      type: "player_joined",
      playerId,
      players: this.ctx.getWebSockets().length
    }, server);

    return new Response(null, {
      status: 101,
      webSocket: client
    });
  }

  webSocketMessage(ws, message) {
    let data;

    try {
      data = JSON.parse(message);
    } catch {
      ws.send(JSON.stringify({
        type: "error",
        message: "Invalid JSON"
      }));
      return;
    }

    if (data.type === "ping") {
      ws.send(JSON.stringify({ type: "pong" }));
      return;
    }

    if (data.type !== "game_message") {
      ws.send(JSON.stringify({
        type: "error",
        message: "Unknown message type"
      }));
      return;
    }

    const attachment = ws.deserializeAttachment();

    this.broadcast({
      type: "game_message",
      playerId: attachment?.playerId,
      payload: data.payload
    });
  }

  webSocketClose(ws) {
    const attachment = ws.deserializeAttachment();

    this.broadcast({
      type: "player_left",
      playerId: attachment?.playerId,
      players: Math.max(0, this.ctx.getWebSockets().length - 1)
    });
  }

  webSocketError(ws) {
    try {
      ws.close(1011, "Connection error");
    } catch {}
  }

  broadcast(data, excluded = null) {
    const message = JSON.stringify(data);

    for (const socket of this.ctx.getWebSockets()) {
      if (socket === excluded) continue;

      try {
        socket.send(message);
      } catch {}
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return json({
        status: "online",
        service: "schedule-durak"
      });
    }

    if (url.pathname !== "/ws") {
      return json({
        error: "Not found",
        endpoints: ["/health", "/ws?room=ROOM_ID"]
      }, 404);
    }

    if (request.headers.get("Upgrade") !== "websocket") {
      return json({ error: "WebSocket required" }, 426);
    }

    const room = url.searchParams.get("room");

    if (!room || !/^[a-zA-Z0-9_-]{1,40}$/.test(room)) {
      return json({ error: "Invalid room ID" }, 400);
    }

    const id = env.DURAK_ROOMS.idFromName(room);
    const stub = env.DURAK_ROOMS.get(id);

    return stub.fetch(request);
  }
};
