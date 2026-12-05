// Outbound WebSocket client to Erga's /api/agent/bridge endpoint.
// Keeps one persistent connection per connected standalone agent, reconnects
// with backoff, replays document bindings with `reconnect: true`, streams
// chat-native LogEvents, and dispatches incoming prompt/reset/answer/update frames.

import type { LogEvent } from "../../contracts/http/agent-log.ts";
import { parseToBridge, type FromBridge, type ToBridge } from "../../contracts/bridge/protocol.ts";
import { PING, PONG } from "../../contracts/room/socket.ts";
import { BRIDGE_VERSION } from "./updater.ts";

const PING_MS = 15_000;

export interface BridgeBinding {
  label?: string;
  sessionId?: string | null;
  threadId?: string | null;
  cwd?: string | null;
  attached?: boolean;
}

export interface BridgeClientOptions {
  origin: string;
  id: string;
  agent: string;
  label: string;
  version?: string;
  doc?: string | null;
  sessionId?: string | null;
  threadId?: string | null;
  cwd?: string | null;
  model?: string | null;
  attached?: boolean;
  initialReconnect?: boolean;
  token: () => Promise<string>;
  onMessage: (msg: ToBridge) => void;
  onStatus?: (connected: boolean) => void;
  log?: (line: string) => void;
}

export class ErgaBridgeClient {
  private ws: WebSocket | null = null;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private tries = 0;
  private hasConnected = false;
  private closed = false;
  /** Active document bindings replayed automatically on every reconnect. */
  private bindings = new Map<string, BridgeBinding>();

  constructor(private readonly opts: BridgeClientOptions) {}

  get connected(): boolean {
    return this.ws?.readyState == WebSocket.OPEN;
  }

  async start(): Promise<void> {
    if (this.connected) return;
    await this.connect();
  }

  /** Binds a document to this local agent (auto-switches that document's panel to its own thread). */
  bind(doc: string, info: BridgeBinding = {}, opts: { reconnect?: boolean } = {}): void {
    this.bindings.set(doc, info);
    this.send({ type: "bind", doc, ...info, ...(opts.reconnect ? { reconnect: true } : {}) });
  }

  /** Updates cached session/thread/model metadata so subsequent WS reconnects replay the latest values. */
  updateSession(info: { sessionId?: string | null; threadId?: string | null; model?: string | null }, doc?: string | null): void {
    if (info.sessionId !== undefined) this.opts.sessionId = info.sessionId;
    if (info.threadId !== undefined) this.opts.threadId = info.threadId;
    if (info.model !== undefined) this.opts.model = info.model;
    if (doc) {
      const prev = this.bindings.get(doc);
      if (prev) {
        this.bindings.set(doc, {
          ...prev,
          ...(info.sessionId !== undefined ? { sessionId: info.sessionId } : {}),
          ...(info.threadId !== undefined ? { threadId: info.threadId } : {}),
        });
      }
    }
  }

  unbind(doc: string): void {
    this.bindings.delete(doc);
    this.send({ type: "unbind", doc });
  }

  sendEvent(doc: string | null, ev: LogEvent): boolean {
    return this.send({ type: "event", doc, ev });
  }

  turnDone(doc: string | null): boolean {
    return this.send({ type: "turn_done", doc });
  }

  send(msg: FromBridge): boolean {
    if (this.ws?.readyState != WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  stop(): void {
    this.closed = true;
    if (this.pinger) {
      clearInterval(this.pinger);
      this.pinger = null;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    try {
      this.ws?.close(1000, "closed");
    } catch {
      /* ignore */
    }
    this.ws = null;
  }

  private async connect(): Promise<void> {
    if (this.closed) return;
    const token = await this.opts.token();
    if (this.closed) return;
    const wsUrl = `${this.opts.origin.replace(/^http/, "ws")}/api/agent/bridge`;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let opened = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        fn();
      };

      const ws = new (WebSocket as unknown as new (url: string, opts: { headers: Record<string, string> }) => WebSocket)(wsUrl, {
        headers: { Authorization: `Bearer ${token}`, "User-Agent": `erga-bridge/${this.opts.version ?? BRIDGE_VERSION}` },
      });
      this.ws = ws;

      ws.addEventListener("open", () => {
        if (this.closed) {
          ws.close(1000, "closed");
          finish(resolve);
          return;
        }
        opened = true;
        this.tries = 0;
        const reconnect = this.hasConnected || Boolean(this.opts.initialReconnect);
        this.hasConnected = true;
        this.send({
          type: "hello",
          id: this.opts.id,
          agent: this.opts.agent,
          label: this.opts.label,
          version: this.opts.version ?? BRIDGE_VERSION,
          ...(this.opts.doc !== undefined ? { doc: this.opts.doc } : {}),
          ...(this.opts.sessionId !== undefined ? { sessionId: this.opts.sessionId } : {}),
          ...(this.opts.threadId !== undefined ? { threadId: this.opts.threadId } : {}),
          ...(this.opts.cwd !== undefined ? { cwd: this.opts.cwd } : {}),
          ...(this.opts.model !== undefined ? { model: this.opts.model } : {}),
          ...(this.opts.attached ? { attached: true } : {}),
          ...(reconnect ? { reconnect: true } : {}),
        });
        for (const [doc, info] of this.bindings) {
          this.send({ type: "bind", doc, ...info, ...(reconnect ? { reconnect: true } : {}) });
        }
        if (this.pinger) clearInterval(this.pinger);
        this.pinger = setInterval(() => {
          try {
            if (this.ws?.readyState == WebSocket.OPEN) this.ws.send(PING);
          } catch {
            /* closing */
          }
        }, PING_MS);
        this.opts.onStatus?.(true);
        finish(resolve);
      });

      ws.addEventListener("message", (ev) => {
        const raw = String(ev.data);
        if (raw == PING) {
          try {
            ws.send(PONG);
          } catch {
            /* ignore */
          }
          return;
        }
        if (raw == PONG) return;
        const msg = parseToBridge(raw);
        if (msg) this.opts.onMessage(msg);
      });

      ws.addEventListener("close", () => {
        const isCurrent = this.ws === ws;
        if (isCurrent) {
          this.ws = null;
          if (this.pinger) {
            clearInterval(this.pinger);
            this.pinger = null;
          }
          if (opened) this.opts.onStatus?.(false);
        }
        if (!settled) {
          if (this.closed) finish(resolve);
          else finish(() => reject(new Error(`Could not connect to ${wsUrl}`)));
          return;
        }
        if (opened && isCurrent && !this.closed) this.scheduleReconnect();
      });

      ws.addEventListener("error", () => {
        if (!settled) finish(() => reject(new Error(`Could not connect to ${wsUrl}`)));
      });
    });
  }

  private scheduleReconnect(): void {
    if (this.closed || this.timer) return;
    const wait = Math.min(5_000, 300 * 2 ** Math.min(this.tries++, 5));
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.connect().catch((e) => {
        this.opts.log?.(`bridge reconnect failed: ${e instanceof Error ? e.message : e}`);
        this.scheduleReconnect();
      });
    }, wait);
  }
}
