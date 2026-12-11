// Minimal Asterisk REST Interface (ARI) client: REST calls + event websocket.
import { EventEmitter } from "node:events";
import WebSocket from "ws";

export class Ari extends EventEmitter {
  constructor({ url, user, password, app }) {
    super();
    this.base = url.replace(/\/$/, "");
    this.user = user;
    this.password = password;
    this.app = app;
    this.auth = "Basic " + Buffer.from(`${user}:${password}`).toString("base64");
  }

  async request(method, path, params = {}) {
    const qs = new URLSearchParams(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]),
    );
    const res = await fetch(`${this.base}/ari${path}${qs.size ? "?" + qs : ""}`, {
      method,
      headers: { Authorization: this.auth },
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`ARI ${method} ${path} -> ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  }

  connect() {
    const wsUrl = this.base.replace(/^http/, "ws") +
      `/ari/events?app=${encodeURIComponent(this.app)}&subscribeAll=false`;
    const ws = new WebSocket(wsUrl, { headers: { Authorization: this.auth } });
    ws.on("open", () => this.emit("connected"));
    ws.on("message", (data) => {
      try {
        const event = JSON.parse(data.toString());
        this.emit(event.type, event);
        this.emit("event", event);
      } catch { /* ignore */ }
    });
    ws.on("close", () => {
      this.emit("disconnected");
      setTimeout(() => this.connect(), 3000); // Asterisk may still be starting
    });
    ws.on("error", () => { /* close handler reconnects */ });
    this.ws = ws;
  }

  // Convenience wrappers
  createBridge() { return this.request("POST", "/bridges", { type: "mixing" }); }
  addToBridge(bridgeId, channelId) {
    return this.request("POST", `/bridges/${bridgeId}/addChannel`, { channel: channelId });
  }
  destroyBridge(bridgeId) { return this.request("DELETE", `/bridges/${bridgeId}`).catch(() => {}); }
  hangup(channelId) { return this.request("DELETE", `/channels/${channelId}`).catch(() => {}); }
  answer(channelId) { return this.request("POST", `/channels/${channelId}/answer`); }
  ring(channelId) { return this.request("POST", `/channels/${channelId}/ring`).catch(() => {}); }
  originate(endpoint, appArgs) {
    return this.request("POST", "/channels", { endpoint, app: this.app, appArgs, timeout: 45 });
  }
  externalMedia(externalHost) {
    return this.request("POST", "/channels/externalMedia", {
      app: this.app, external_host: externalHost, format: "ulaw", encapsulation: "rtp", transport: "udp",
    });
  }
  async getVar(channelId, variable) {
    const r = await this.request("GET", `/channels/${channelId}/variable`, { variable });
    return r?.value;
  }
}
