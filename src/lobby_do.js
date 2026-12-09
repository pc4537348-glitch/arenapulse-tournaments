/**
 * Durable Object: TournamentLobby
 * Ensures atomic slot reservation (zero double-booking race conditions)
 * and WebSocket room-code broadcasting.
 */
export class TournamentLobby {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sessions = new Set();
  }

  async fetch(request) {
    const url = new URL(request.url);

    // WebSocket upgrade for live slot count & room ID/Password drops
    if (request.headers.get("Upgrade") === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.accept();
      this.sessions.add(server);
      server.addEventListener("close", () => this.sessions.delete(server));
      return new Response(null, { status: 101, webSocket: client });
    }

    if (request.method === "POST" && url.pathname === "/reserve") {
      const { maxSlots, currentFilled } = await request.json();
      let filled = await this.state.storage.get("filled_slots");
      if (filled === undefined) filled = currentFilled || 0;

      if (filled >= maxSlots) {
        return Response.json({ ok: false, error: "Lobby is full" }, { status: 409 });
      }

      filled += 1;
      await this.state.storage.put("filled_slots", filled);
      this.broadcast({ type: "SLOT_UPDATE", filled_slots: filled });
      return Response.json({ ok: true, filled_slots: filled });
    }

    if (request.method === "POST" && url.pathname === "/room") {
      const { room_id, room_password } = await request.json();
      this.broadcast({ type: "ROOM_DROP", room_id, room_password });
      return Response.json({ ok: true });
    }

    return new Response("Not found", { status: 404 });
  }

  broadcast(payload) {
    const msg = JSON.stringify(payload);
    for (const ws of this.sessions) {
      try {
        ws.send(msg);
      } catch {
        this.sessions.delete(ws);
      }
    }
  }
}
