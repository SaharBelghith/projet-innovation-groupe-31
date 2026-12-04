import type { ClientMessage, PublicSessionView, ServerMessage } from "@tutor/shared";

let launchOnce: Promise<{ accessToken: string; session: PublicSessionView }> | undefined;

/** Redeems the single-use launch token from the URL fragment (exactly once per page load). */
export function launchFromUrl() {
  if (launchOnce) return launchOnce;
  const token = new URLSearchParams(location.hash.slice(1)).get("launch");
  history.replaceState(null, "", location.pathname); // remove the token from the address bar/history
  launchOnce = (async () => {
    if (!token) throw new Error("This page must be opened from your learning platform.");
    const res = await fetch("/api/v1/launch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ launchToken: token }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error?.message ?? "Could not open the tutor session.");
    return body;
  })();
  return launchOnce;
}

export interface LiveHandlers {
  onMessage(m: ServerMessage): void;
  onState(state: "connecting" | "open" | "reconnecting" | "closed", detail?: string): void;
}

/** WebSocket client with automatic reconnection (session-bound access token kept in memory only). */
export class LiveClient {
  private ws?: WebSocket;
  private attempts = 0;
  private stopped = false;

  constructor(private accessToken: string, private h: LiveHandlers) {}

  connect() {
    this.h.onState(this.attempts ? "reconnecting" : "connecting");
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/v1/live`);
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: "auth", accessToken: this.accessToken } satisfies ClientMessage));
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data) as ServerMessage;
      if (m.type === "ready") {
        this.attempts = 0;
        this.h.onState("open");
      }
      if (m.type === "ended") this.stopped = true;
      this.h.onMessage(m);
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      const fatal = this.stopped || e.code === 1000 || e.code === 4401 || e.code === 4403 || this.attempts >= 5;
      if (fatal) {
        this.h.onState("closed", e.reason);
        return;
      }
      this.attempts++;
      this.h.onState("reconnecting");
      setTimeout(() => this.connect(), Math.min(8000, 500 * 2 ** this.attempts));
    };
  }

  send(m: ClientMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  get open() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  close() {
    this.stopped = true;
    this.ws?.close(1000);
  }
}
