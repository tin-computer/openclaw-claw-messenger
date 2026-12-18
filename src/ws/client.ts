/**
 * WebSocket client with reconnection and request/response correlation.
 * Connects to claw-messenger server with API key auth.
 *
 * Uses the `ws` npm package instead of the native WebSocket to avoid
 * Node 22+ HTTP/2 compatibility issues (native WebSocket silently fails
 * against HTTP/2 servers like Render.com).
 */

import WebSocket from "ws";
import { createRequire } from "node:module";

// Client fingerprint sent on the WS handshake so the server can tell which
// integration (and version) is connecting. Version is read at runtime from
// package.json; falls back to "unknown" in bundled environments without it.
const CLIENT_ID = `openclaw-plugin/${(() => {
  try {
    return createRequire(import.meta.url)("../../package.json").version as string;
  } catch {
    return "unknown";
  }
})()}`;

type MessageHandler = (message: Record<string, unknown>) => void;
type PendingResolve = {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export interface WsClientOptions {
  serverUrl: string;
  apiKey: string;
  onMessage: MessageHandler;
  onConnect?: () => void;
  onDisconnect?: () => void;
  onFatalError?: (code: number, reason: string) => void;
  log?: (msg: string) => void;
  /** Optional overrides for reconnect timing (used in tests). */
  baseReconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  rateLimitReconnectDelayMs?: number;
}

const DEFAULT_BASE_RECONNECT_DELAY_MS = 1_000;
const DEFAULT_MAX_RECONNECT_DELAY_MS = 60_000;
const DEFAULT_RATE_LIMIT_RECONNECT_DELAY_MS = 30_000;
const MAX_DIAGNOSTIC_ENTRIES = 50;

interface DiagnosticEntry {
  ts: string;
  type: "connect" | "disconnect" | "error" | "evicted" | "pong_timeout" | "send_fail";
  code?: number;
  reason?: string;
  detail?: string;
}
const PING_INTERVAL_MS = 30_000;
const REQUEST_TIMEOUT_MS = 30_000;
const PONG_TIMEOUT_MS = 10_000;

/**
 * A server frame announcing the close code it is about to send:
 * `{"type": "error", "message": <reason>, "close_code": <code>}`.
 */
export function closeNoticeOf(
  data: Record<string, unknown>,
): { code: number; reason: string } | null {
  if (data.type !== "error") return null;
  const code = data.close_code;
  if (typeof code !== "number" || !Number.isInteger(code)) return null;
  return { code, reason: typeof data.message === "string" ? data.message : "" };
}

/** Close codes that always indicate the client should NOT reconnect. */
const ALWAYS_FATAL_CLOSE_CODES = new Set([
  4001, // Auth failure: missing/invalid/revoked key, or tenant not found
  4003, // Subscription inactive (cancelled/expired)
]);

/**
 * Returns true when a close code/reason represents a permanent stop rather than
 * a transient disconnect or rate-limit cooldown. Code 1008 is fatal only for
 * connection-limit evictions or replacement; other 1008 closes retry with backoff.
 */
export function isFatalClose(code: number, reason: string): boolean {
  if (ALWAYS_FATAL_CLOSE_CODES.has(code)) return true;
  if (code === 1008) {
    const lower = reason.toLowerCase();
    return lower.includes("connection limit") || lower.includes("replaced");
  }
  return false;
}

export class WsClient {
  private ws: WebSocket | null = null;
  private opts: WsClientOptions;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingRequests = new Map<string, PendingResolve>();
  private stopped = false;
  private correlationCounter = 0;
  private lastPongAt = 0;
  private diagnosticLog: DiagnosticEntry[] = [];
  private errorLog: DiagnosticEntry[] = [];

  constructor(opts: WsClientOptions) {
    this.opts = opts;
  }

  connect(): void {
    this.stopped = false;
    this._connect();
  }

  stop(): void {
    this.stopped = true;
    this._clearTimers();
    if (this.ws) {
      try {
        this.ws.close(1000, "Client stopping");
      } catch {}
      this.ws = null;
    }
    // Reject all pending requests
    for (const [id, pending] of this.pendingRequests) {
      pending.reject(new Error("Client stopped"));
      clearTimeout(pending.timer);
    }
    this.pendingRequests.clear();
  }

  /**
   * Send a message and wait for a correlated response (e.g., send -> send.result).
   */
  async request(message: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = message.id as string ?? this._nextId();
    message.id = id;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`Request ${id} timed out`));
      }, REQUEST_TIMEOUT_MS);

      this.pendingRequests.set(id, { resolve, reject, timer });
      this._send(message);
    });
  }

  /**
   * Send a message without waiting for a response.
   */
  send(message: Record<string, unknown>): void {
    this._send(message);
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /**
   * Get diagnostic data for error reporting.
   */
  getDiagnostics(): { errors: DiagnosticEntry[]; connectionLog: DiagnosticEntry[] } {
    return {
      errors: [...this.errorLog],
      connectionLog: [...this.diagnosticLog],
    };
  }

  private _logDiagnostic(entry: DiagnosticEntry): void {
    this.diagnosticLog.push(entry);
    if (this.diagnosticLog.length > MAX_DIAGNOSTIC_ENTRIES) {
      this.diagnosticLog.shift();
    }
    if (entry.type === "error" || entry.type === "evicted" || entry.type === "send_fail" || entry.type === "pong_timeout") {
      this.errorLog.push(entry);
      if (this.errorLog.length > MAX_DIAGNOSTIC_ENTRIES) {
        this.errorLog.shift();
      }
    }
  }

  // -- Internal --

  private _nextId(): string {
    return `corr-${++this.correlationCounter}-${Date.now()}`;
  }

  private _connect(): void {
    if (this.stopped) return;

    const url = new URL(this.opts.serverUrl);
    // Ensure ws/wss scheme
    if (url.protocol === "https:") url.protocol = "wss:";
    if (url.protocol === "http:") url.protocol = "ws:";
    // Add /ws path if not already there
    if (!url.pathname.endsWith("/ws")) {
      url.pathname = url.pathname.replace(/\/$/, "") + "/ws";
    }
    url.searchParams.set("key", this.opts.apiKey);
    url.searchParams.set("client", CLIENT_ID);

    this.opts.log?.(`Connecting to ${url.origin}${url.pathname}...`);

    // Close the previous socket if it's still open, so we don't leak
    // connections on the server. Set this.ws to null first so the old
    // socket's onclose handler sees it's stale and skips reconnect.
    if (this.ws && this.ws.readyState !== WebSocket.CLOSED) {
      const oldWs = this.ws;
      this.ws = null;
      try { oldWs.close(1000, "Replaced by new connection"); } catch {}
    }

    const ws = new WebSocket(url.toString());
    this.ws = ws;

    // The server announces every close we must act on (bad key, cancelled or
    // past-due account, eviction) with an error frame carrying close_code,
    // because Render's proxy drops the close frame itself: onclose only sees
    // 1005/1006. Remember the announced code for this socket's onclose.
    let announcedClose: { code: number; reason: string } | null = null;

    ws.onopen = () => {
      // Don't reset reconnectAttempt here — reset on first successful
      // message exchange instead, so eviction loops can't keep the
      // counter at 0 and bypass backoff.
      this.lastPongAt = Date.now();
      this.opts.log?.("Connected");
      this._logDiagnostic({ ts: new Date().toISOString(), type: "connect" });

      // Reject stale pending requests from previous connection
      this._rejectPendingRequests("Connection reset");

      this.opts.onConnect?.();
      this._startPing();
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(String(event.data)) as Record<string, unknown>;
        const notice = closeNoticeOf(data);
        if (notice) {
          // Not a sign of a stable connection: skip _handleMessage so the
          // reconnect backoff is not reset by a rejection.
          announcedClose = notice;
          this.opts.onMessage(data);
          return;
        }
        this._handleMessage(data);
      } catch (err) {
        this.opts.log?.(`Failed to parse message: ${err}`);
      }
    };

    ws.onclose = (rawEvent) => {
      const event = announcedClose ?? { code: rawEvent.code, reason: String(rawEvent.reason ?? "") };
      this.opts.log?.(
        announcedClose
          ? `Disconnected (code=${event.code}, announced by server; transport code=${rawEvent.code})`
          : `Disconnected (code=${event.code})`,
      );

      // Only handle close for the CURRENT socket. If this.ws has been
      // replaced by a newer connection (or set to null during replacement),
      // this is a stale socket and we must NOT reconnect.
      if (ws !== this.ws) {
        this.opts.log?.("Stale socket closed — ignoring (newer connection exists)");
        return;
      }

      this._clearTimers();
      this.opts.onDisconnect?.();
      if (this.stopped) return;

      if (isFatalClose(event.code, event.reason)) {
        this.opts.log?.(`Not reconnecting (code=${event.code}: ${event.reason})`);
        this._logDiagnostic({ ts: new Date().toISOString(), type: "evicted", code: event.code, reason: event.reason });
        this.stopped = true;
        this.opts.onFatalError?.(event.code, event.reason);
        return;
      }

      this._logDiagnostic({ ts: new Date().toISOString(), type: "disconnect", code: event.code, reason: event.reason });
      const minDelayMs =
        event.code === 1008
          ? (this.opts.rateLimitReconnectDelayMs ?? DEFAULT_RATE_LIMIT_RECONNECT_DELAY_MS)
          : 0;
      this._scheduleReconnect(minDelayMs);
    };

    ws.onerror = (event) => {
      this.opts.log?.(`WebSocket error`);
      this._logDiagnostic({ ts: new Date().toISOString(), type: "error", detail: "WebSocket error event" });
    };
  }

  private _handleMessage(data: Record<string, unknown>): void {
    // Connection is stable — reset backoff counter
    this.reconnectAttempt = 0;

    // Check if this is a response to a pending request
    const id = data.id as string | undefined;
    if (id && this.pendingRequests.has(id)) {
      const pending = this.pendingRequests.get(id)!;
      this.pendingRequests.delete(id);
      clearTimeout(pending.timer);
      pending.resolve(data);
      return;
    }

    // Server-initiated ping — respond with pong
    if (data.type === "ping") {
      try {
        this._send({ type: "pong" });
      } catch {}
      this.lastPongAt = Date.now();
      return;
    }

    // Pong response to our ping
    if (data.type === "pong") {
      this.lastPongAt = Date.now();
      this._clearPongTimeout();
      return;
    }

    // Pass to handler
    this.opts.onMessage(data);
  }

  private _send(message: Record<string, unknown>): void {
    if (this.ws?.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket not connected");
    }
    this.ws.send(JSON.stringify(message));
  }

  private _startPing(): void {
    this._clearTimers();
    this.pingTimer = setInterval(() => {
      try {
        this._send({ type: "ping" });
        this._schedulePongTimeout();
      } catch {}
    }, PING_INTERVAL_MS);
  }

  private _schedulePongTimeout(): void {
    this._clearPongTimeout();
    this.pongTimeoutTimer = setTimeout(() => {
      this.opts.log?.("Pong timeout — forcing reconnect");
      this._logDiagnostic({ ts: new Date().toISOString(), type: "pong_timeout" });
      // Force-close to trigger reconnect via onclose
      if (this.ws) {
        try {
          this.ws.close(4000, "Pong timeout");
        } catch {}
      }
    }, PONG_TIMEOUT_MS);
  }

  private _clearPongTimeout(): void {
    if (this.pongTimeoutTimer) {
      clearTimeout(this.pongTimeoutTimer);
      this.pongTimeoutTimer = null;
    }
  }

  private _rejectPendingRequests(reason: string): void {
    for (const [id, pending] of this.pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    this.pendingRequests.clear();
  }

  private _scheduleReconnect(minDelayMs = 0): void {
    const baseDelayMs = this.opts.baseReconnectDelayMs ?? DEFAULT_BASE_RECONNECT_DELAY_MS;
    const maxDelayMs = this.opts.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS;
    const expDelay = Math.min(
      baseDelayMs * Math.pow(2, Math.min(this.reconnectAttempt, 20)),
      maxDelayMs,
    );
    const bounded = Math.max(expDelay, minDelayMs);
    const jitterFactor = 0.8 + Math.random() * 0.4;
    const delay = Math.max(0, Math.round(bounded * jitterFactor));
    this.opts.log?.(`Reconnecting in ${delay}ms (attempt ${this.reconnectAttempt + 1})`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectAttempt++;
      this._connect();
    }, delay);
  }

  private _clearTimers(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this._clearPongTimeout();
  }
}
